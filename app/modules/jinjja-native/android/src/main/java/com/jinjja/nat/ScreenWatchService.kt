package com.jinjja.nat

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityService.ScreenshotResult
import android.accessibilityservice.AccessibilityService.TakeScreenshotCallback
import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.provider.Settings
import android.util.Log
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// 항상 살펴보기: 사용자가 휴대폰 설정의 '접근성'에서 켜 두면 계속 돌아가요(잠금을 풀어도, 폰을 다시 켜도).
// 몇 초마다(보통 3초) 화면을 한 장 보고 → 사진·영상이 있는 부분을 찾아 → 새 장면이거나 한참 지났을 때만
// 폰 안 AI로 살펴보고 → 화면 구석 표시를 바꿔요. 강하게 의심되면 알림도 띄워요.
// 다른 앱(유튜브 등)이 느려지지 않게: 낮은 우선순위 스레드 1개, AI는 코어 1개, 같은 영상은 12초에 한 번만,
// 느린 기기·절전 모드·뜨거울 때는 더 천천히 봐요.
// 화면 사진은 메모리에서 바로 버려요. 알림을 띄운 장면만 작은 미리보기를 이 폰에 남겨요(밖으로 안 보내요).
// 다른 앱을 대신 누르거나 조작하지 않아요(그런 기능은 아예 신청하지 않았어요).
class ScreenWatchService : AccessibilityService() {
  companion object {
    const val TAG = "JinjjaWatch"

    @Volatile var instance: ScreenWatchService? = null
    @Volatile var running = false
    @Volatile var reason = ""
    @Volatile var since = 0L
    @Volatile var scans = 0
    @Volatile var alerts = 0

    // 앱이 켜져 있으면 모듈이 여기에 연결해서 자바스크립트로 알려 줘요.
    @Volatile var listener: ((String, Map<String, Any?>) -> Unit)? = null

    fun emit(name: String, body: Map<String, Any?>) {
      try { listener?.invoke(name, body) } catch (ex: Throwable) {}
    }

    // 접근성에서 켜져 있는지 휴대폰 설정 값으로 확인해요.
    fun enabled(ctx: Context): Boolean {
      val me = ComponentName(ctx, ScreenWatchService::class.java)
      val list = Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
      return list.split(':').any { s -> ComponentName.unflattenFromString(s) == me }
    }

    // 홈 화면(런처)을 못 찾을 때를 대비한 이름들
    private val LAUNCHERS = setOf(
      "com.sec.android.app.launcher", "com.google.android.apps.nexuslauncher", "com.android.launcher3",
      "com.lge.launcher3", "com.miui.home", "com.huawei.android.launcher",
    )
    private val SYSTEM = setOf("com.android.settings", "android")
  }

  private val main = Handler(Looper.getMainLooper())
  private var thread: HandlerThread? = null
  private var work: Handler? = null
  private val exec = Executor { r -> work?.post(r) }
  private var badge: Badge? = null
  private var screenReceiver: BroadcastReceiver? = null
  @Volatile private var fg: String? = null // 지금 앞에 떠 있는 앱
  private var home: Set<String> = LAUNCHERS
  private var cfg = Config.parse(null)
  private var cfgStamp = -1L
  private var inFlight = false
  private var shotW = 0
  private var prevGrid: FloatArray? = null
  private var lastApp: String? = null
  private var lastHash = 0L
  private var hasHash = false
  private var ema = -1.0
  private var labelUntil = 0L
  private var lastOcrAt = 0L
  private val recent = ArrayDeque<Pair<Long, Double>>()
  private var lastAlertAt = 0L
  private var shownState = -1
  private var shownText = ""
  private var lastInferAt = 0L   // 마지막으로 AI로 살펴본 때
  private var inferMs = 0L       // AI 한 번에 걸리는 시간(평균) — 느린 기기는 더 천천히 봐요
  private var quiet = 0          // 바뀐 게 없던 횟수
  private var pxBuf: IntArray? = null

  override fun onServiceConnected() {
    super.onServiceConnected()
    instance = this
    val t = HandlerThread("jinjja-watch", Process.THREAD_PRIORITY_BACKGROUND)
    t.start()
    thread = t
    work = Handler(t.getLooper())
    home = homeApps() + LAUNCHERS
    reloadConfig()
    badge = Badge(this) { openApp() }
    listenScreen()
    running = true
    reason = ""
    since = System.currentTimeMillis()
    scans = 0
    alerts = 0
    emit("onMonitor", mapOf("running" to true, "reason" to ""))
    schedule(600)
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    val e = event ?: return
    if (e.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
    val pkg = e.getPackageName()?.toString() ?: return
    val cls = e.getClassName()?.toString() ?: ""
    // 알림창·키보드는 그 아래 앱이 그대로예요. 우리 표시 창도 앱이 바뀐 게 아니에요.
    if (pkg == "com.android.systemui" || cls.contains("SoftInputWindow")) return
    if (pkg == getPackageName() && !cls.endsWith("Activity")) return
    if (pkg != fg) {
      fg = pkg
      // 다른 앱으로 옮기면 기다리지 않고 바로 한 번 봐요.
      work?.post { if (!inFlight) schedule(500L) }
    }
  }

  override fun onInterrupt() {}

  override fun onUnbind(intent: Intent?): Boolean {
    shutdown("껐어요.")
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    shutdown("멈췄어요.")
    super.onDestroy()
  }

  private fun shutdown(why: String) {
    val was = running
    running = false
    if (was) reason = why
    work?.removeCallbacksAndMessages(null)
    thread?.quitSafely()
    thread = null
    work = null
    val b = badge
    badge = null
    main.post { b?.hide() }
    screenReceiver?.let { r -> try { unregisterReceiver(r) } catch (ex: Exception) {} }
    screenReceiver = null
    if (instance === this) instance = null
    if (was) emit("onMonitor", mapOf("running" to false, "reason" to why))
  }

  private fun schedule(delay: Long) {
    val h = work ?: return
    h.removeCallbacks(tick)
    h.postDelayed(tick, delay)
  }

  private val tick = Runnable { step() }

  // 사진 한 장이 끝내 안 오면 다시 시작해요.
  private val watchdog = Runnable {
    if (inFlight) {
      inFlight = false
      schedule(cfg.intervalMs)
    }
  }

  private fun reloadConfig() {
    val f = Store.file(this, "config.json")
    val st = Store.stamp(f)
    if (st != cfgStamp) {
      cfg = Config.parse(Store.readJson(this, "config.json"))
      cfgStamp = st
    }
  }

  private fun show(state: Int, text: String) {
    if (state == shownState && text == shownText) return
    shownState = state
    shownText = text
    main.post { badge?.set(state, text) }
  }

  private fun setVisible(on: Boolean) {
    main.post { if (on) badge?.show() else badge?.hide() }
  }

  private fun resting(app: String?): Boolean {
    if (app == null) return false
    if (app == getPackageName() || app in home || app in SYSTEM || app in cfg.exclude) return true
    return !cfg.allApps && app !in cfg.targets
  }

  private fun step() {
    if (!running) return
    if (inFlight) { schedule(cfg.intervalMs); return }
    reloadConfig()
    if (!interactive() || locked()) {
      setVisible(false)
      prevGrid = null
      schedule(cfg.intervalMs * 2)
      return
    }
    setVisible(cfg.badge)
    if (lowBattery() || hot()) {
      show(Badge.REST, "잠시 쉬는 중")
      schedule(cfg.intervalMs * 3)
      return
    }
    val app = fg
    if (resting(app)) {
      show(Badge.REST, "쉬는 중")
      prevGrid = null
      schedule(cfg.intervalMs * 2) // 앱을 바꾸면 바로 깨어나요(onAccessibilityEvent)
      return
    }
    val dir = Store.dir(this)
    if (!Detector.ensure(dir) || Detector.head(dir) == null) {
      show(Badge.REST, "AI 모델을 받아 주세요")
      schedule(cfg.intervalMs * 5)
      return
    }
    inFlight = true
    try {
      takeScreenshot(Display.DEFAULT_DISPLAY, exec, object : TakeScreenshotCallback {
        override fun onSuccess(screenshot: ScreenshotResult) { onShot(screenshot, app) }
        override fun onFailure(errorCode: Int) { onFail(errorCode) }
      })
      work?.postDelayed(watchdog, 8000L)
    } catch (e: Throwable) {
      Log.w(TAG, "takeScreenshot", e)
      inFlight = false
      schedule(cfg.intervalMs)
    }
  }

  private fun onFail(code: Int) {
    work?.removeCallbacks(watchdog)
    inFlight = false
    var next = cfg.intervalMs
    when (code) {
      AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT -> next = 700L
      AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW -> show(Badge.NONE, "볼 수 없는 화면")
    }
    if (running) schedule(next)
  }

  private fun onShot(shot: ScreenshotResult, app: String?) {
    work?.removeCallbacks(watchdog)
    var next = cfg.intervalMs
    try {
      val bmp = toBitmap(shot)
      if (bmp != null) {
        try { next = look(bmp, app) } finally { bmp.recycle() }
      }
    } catch (e: Throwable) {
      Log.w(TAG, "look", e)
    } finally {
      inFlight = false
      if (running) schedule(next)
    }
  }

  // 화면 사진(그래픽 메모리) → 보통 사진, 가로 720픽셀로 줄여요.
  private fun toBitmap(shot: ScreenshotResult): Bitmap? {
    val hb = shot.getHardwareBuffer()
    try {
      val hw = Bitmap.wrapHardwareBuffer(hb, shot.getColorSpace()) ?: return null
      val sw = hw.copy(Bitmap.Config.ARGB_8888, false)
      hw.recycle()
      if (sw == null) return null
      shotW = sw.getWidth()
      if (sw.getWidth() <= 720) return sw
      val h = max(2, (sw.getHeight() * 720.0 / sw.getWidth()).roundToInt())
      val small = Bitmap.createScaledBitmap(sw, 720, h, true)
      if (small !== sw) sw.recycle()
      return small
    } finally {
      hb.close()
    }
  }

  // 우리 표시가 있는 자리(이 사진의 픽셀 기준). 화면을 볼 때 빼요.
  private fun badgeMask(w: Int): IntArray? {
    val b = badge ?: return null
    if (!b.visible || b.width <= 0 || shotW <= 0) return null
    val f = w.toDouble() / shotW
    val pad = 6
    return intArrayOf(
      (b.left * f).roundToInt() - pad, (b.top * f).roundToInt() - pad,
      (b.width * f).roundToInt() + pad * 2, (b.height * f).roundToInt() + pad * 2,
    )
  }

  private fun paint(px: IntArray, w: Int, h: Int, m: IntArray) {
    val x0 = max(0, m[0])
    val y0 = max(0, m[1])
    val x1 = min(w, m[0] + m[2])
    val y1 = min(h, m[1] + m[3])
    for (y in y0 until y1) for (x in x0 until x1) px[y * w + x] = 0xff808080.toInt()
  }

  private fun look(bmp: Bitmap, app: String?): Long {
    val w = bmp.getWidth()
    val h = bmp.getHeight()
    val px = Decode.pixelsInto(bmp, pxBuf)
    pxBuf = px
    val mask = badgeMask(w)
    if (mask != null) paint(px, w, h, mask)
    if (app != lastApp) {
      lastApp = app
      prevGrid = null
      recent.clear()
      hasHash = false
      ema = -1.0
      labelUntil = 0L
      lastInferAt = 0L
    }
    val found = Region.find(px, w, h, prevGrid, mask)
    prevGrid = found.grid
    if (found.kind == Region.NONE) {
      show(Badge.NONE, "사진·영상 없음")
      hasHash = false
      quiet++
      return pace()
    }
    val now = System.currentTimeMillis()
    val hash = Region.dhash(px, w, h, found.rect)
    val dist = if (hasHash) java.lang.Long.bitCount(hash xor lastHash) else 64
    val newScene = dist >= cfg.bigScene // 다음 영상, 장면 전환
    val since = now - lastInferAt
    val moved = dist > cfg.sameScene // 조금이라도 움직였는지(멈춘 사진은 다시 볼 필요가 없어요)
    // 같은 장면은 표시를 그대로 두고, 새 장면이어도 너무 자주는 살펴보지 않아요.
    if (!(newScene && since >= minGap()) && !(moved && since >= recheck())) {
      quiet++
      return pace()
    }
    quiet = 0
    lastHash = hash
    hasHash = true
    val dir = Store.dir(this)
    val head = Detector.head(dir) ?: return cfg.intervalMs * 5
    val t0 = SystemClock.elapsedRealtime()
    val e = Detector.embed(px, w, h, found.rect)
    val took = SystemClock.elapsedRealtime() - t0
    inferMs = if (inferMs == 0L) took else (inferMs * 3 + took) / 4
    lastInferAt = now
    val p = head.prob(e)
    scans++
    if (newScene) labelUntil = 0L // 아주 다른 장면(다음 영상)
    var labels = emptyList<String>()
    var flags = emptyList<String>()
    // 화면 글자 읽기('AI 정보' 표시, 돈 얘기)는 새 장면에서만, 15초에 한 번까지만 해요.
    if (cfg.ocr && newScene && now - lastOcrAt >= cfg.ocrEveryMs) {
      lastOcrAt = now
      val lines = try { TextReader.lines(bmp) } catch (ex: Exception) { emptyList<String>() }
      labels = cfg.findLabels(lines)
      flags = cfg.scamFlags(lines.joinToString("\n"))
      if (labels.isNotEmpty()) labelUntil = now + cfg.recheckMs
    }
    ema = if (ema < 0 || newScene) p else ema * 0.5 + p * 0.5
    when {
      labels.isNotEmpty() || now < labelUntil -> show(Badge.AI, "AI 표시 있어요")
      ema >= head.thrAi -> show(Badge.AI, "AI 같아요 · ${head.score(ema)}점")
      ema >= head.thrSus -> show(Badge.SUS, "AI 의심 · ${head.score(ema)}점")
      else -> show(Badge.LOW, "AI 흔적 적어요")
    }
    if (labels.isNotEmpty()) {
      // 플랫폼이 'AI 정보'라고 표시한 장면은 정답이 확실해서, 앱이 스스로 배우는 재료로 넘겨요.
      Store.appendLine(this, "queue.jsonl", JSONObject()
        .put("t", now).put("e", Detector.b64(e)).put("y", 1).put("src", "platform")
        .put("app", app ?: "").put("key", "plat:" + java.lang.Long.toHexString(hash)).toString())
      emit("onLearn", mapOf("src" to "platform"))
    }
    decide(app ?: "", p, labels, flags, e, bmp, head)
    return pace()
  }

  // 다음에 화면을 볼 때까지 기다리는 시간. 느린 기기·바뀐 게 없을 때·절전·발열 때는 길게.
  private fun pace(): Long {
    var d = max(cfg.intervalMs, inferMs * 3)
    if (quiet >= 3) d = max(d, cfg.intervalMs * 2)
    if (powerSave()) d *= 2
    if (warm()) d *= 2
    return min(d, 15_000L)
  }

  // 같은 장면을 다시 살펴보는 간격, 새 장면이라도 이어서 살펴볼 수 있는 가장 짧은 간격
  private fun recheck(): Long = max(cfg.recheckMs, inferMs * 12)
  private fun minGap(): Long = max(4_000L, inferMs * 4)

  private fun decide(app: String, p: Double, labels: List<String>, flags: List<String>, e: FloatArray, bmp: Bitmap, head: Head) {
    val now = System.currentTimeMillis()
    recent.addLast(now to p)
    while (recent.size > 6 || (recent.isNotEmpty() && now - recent.first().first > 90_000L)) recent.removeFirst()
    val strong = recent.count { it.second >= head.thrAi }
    val danger = cfg.scamDanger(flags)
    val fire = labels.isNotEmpty() || strong >= cfg.consecutive || (p >= head.thrSus && danger)
    if (!fire || now - lastAlertAt < cfg.cooldownMs) return
    lastAlertAt = now
    recent.clear()
    val id = "a" + java.lang.Long.toString(now, 36)
    val score = head.score(p)
    val name = cfg.names[app] ?: "보고 있는 앱"
    val title = if (labels.isNotEmpty()) "AI로 만들었다는 표시가 보여요" else "AI로 만든 영상일 수 있어요"
    val text = buildString {
      append(name)
      if (labels.isNotEmpty()) append(" · 화면에 '").append(labels[0]).append("' 표시가 있어요.")
      else append(" · AI 흔적 ").append(score).append("점")
      if (danger) append(" · 돈 얘기가 나와요. 조심하세요.")
    }
    val thumb = saveThumb(bmp, id)
    val rec = JSONObject()
      .put("id", id).put("t", now).put("app", app).put("name", name).put("p", p).put("score", score)
      .put("labels", JSONArray(labels)).put("scam", JSONArray(flags)).put("danger", danger)
      .put("thumb", thumb).put("e", Detector.b64(e)).put("v", head.version).put("title", title).put("text", text)
    Store.appendLine(this, "alerts.jsonl", rec.toString())
    trimAlerts(now)
    alerts++
    Notifier.alert(this, id, title, text)
    emit("onAlert", mapOf("id" to id))
  }

  private fun saveThumb(bmp: Bitmap, id: String): String {
    return try {
      val s = 320.0 / max(bmp.getWidth(), bmp.getHeight())
      val small = Bitmap.createScaledBitmap(bmp, max(1, (bmp.getWidth() * s).roundToInt()), max(1, (bmp.getHeight() * s).roundToInt()), true)
      val dir = File(Store.dir(this), "thumbs")
      dir.mkdirs()
      FileOutputStream(File(dir, "$id.jpg")).use { small.compress(Bitmap.CompressFormat.JPEG, 70, it) }
      if (small !== bmp) small.recycle()
      "thumbs/$id.jpg"
    } catch (e: Exception) {
      ""
    }
  }

  // 알림 기록은 최근 50개, 14일까지만 남겨요.
  private fun trimAlerts(now: Long) {
    val lines = Store.readLines(this, "alerts.jsonl")
    val keep = lines.filter { l ->
      try { now - JSONObject(l).optLong("t") < 14L * 86_400_000L } catch (ex: Exception) { false }
    }.takeLast(50)
    if (keep.size == lines.size) return
    val kept = keep.mapNotNull { try { JSONObject(it).optString("thumb") } catch (ex: Exception) { null } }.toSet()
    File(Store.dir(this), "thumbs").listFiles()?.forEach { f -> if ("thumbs/${f.getName()}" !in kept) f.delete() }
    Store.writeLines(this, "alerts.jsonl", keep)
  }

  private fun openApp() {
    try {
      val i = Intent(Intent.ACTION_VIEW, Uri.parse("jinjja://monitor")).setPackage(getPackageName())
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val target = if (i.resolveActivity(getPackageManager()) != null) i else getPackageManager().getLaunchIntentForPackage(getPackageName())
      if (target != null) {
        target.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(target)
      }
    } catch (e: Exception) {
      Log.w(TAG, "openApp", e)
    }
  }

  private fun homeApps(): Set<String> {
    return try {
      val i = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
      @Suppress("DEPRECATION")
      getPackageManager().queryIntentActivities(i, PackageManager.MATCH_DEFAULT_ONLY)
        .mapNotNull { it.activityInfo?.packageName }.toSet()
    } catch (e: Exception) {
      emptySet()
    }
  }

  // 화면이 꺼지면 바로 표시를 숨기고, 잠금을 풀면 바로 다시 살펴봐요.
  private fun listenScreen() {
    val r = object : BroadcastReceiver() {
      override fun onReceive(c: Context, i: Intent) {
        when (i.getAction()) {
          Intent.ACTION_SCREEN_OFF -> setVisible(false)
          Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> work?.post { if (!inFlight) schedule(300L) }
        }
      }
    }
    val f = IntentFilter()
    f.addAction(Intent.ACTION_SCREEN_OFF)
    f.addAction(Intent.ACTION_SCREEN_ON)
    f.addAction(Intent.ACTION_USER_PRESENT)
    try {
      if (Build.VERSION.SDK_INT >= 33) registerReceiver(r, f, Context.RECEIVER_NOT_EXPORTED) else registerReceiver(r, f)
      screenReceiver = r
    } catch (e: Exception) {
      Log.w(TAG, "registerReceiver", e)
    }
  }

  private fun interactive(): Boolean {
    val pm = getSystemService(PowerManager::class.java) ?: return true
    return pm.isInteractive()
  }

  private fun locked(): Boolean {
    val km = getSystemService(KeyguardManager::class.java) ?: return false
    return km.isKeyguardLocked()
  }

  private fun lowBattery(): Boolean {
    val bm = getSystemService(BatteryManager::class.java) ?: return false
    val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
    return pct in 0 until cfg.minBattery && !bm.isCharging()
  }

  private fun powerSave(): Boolean {
    val pm = getSystemService(PowerManager::class.java) ?: return false
    return pm.isPowerSaveMode()
  }

  private fun warm(): Boolean {
    if (Build.VERSION.SDK_INT < 29) return false
    val pm = getSystemService(PowerManager::class.java) ?: return false
    return pm.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_MODERATE
  }

  private fun hot(): Boolean {
    if (Build.VERSION.SDK_INT < 29) return false
    val pm = getSystemService(PowerManager::class.java) ?: return false
    return pm.getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_SEVERE
  }
}
