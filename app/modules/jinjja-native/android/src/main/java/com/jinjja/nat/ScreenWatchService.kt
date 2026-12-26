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
import androidx.annotation.RequiresApi
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.Executor
import kotlin.math.exp
import kotlin.math.ln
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
// 앱 화면과 다른 프로세스(:watch)에서 돌아요. 앱이 꺼져도 살펴보기는 계속되고, 메모리도 적게 써요.
// 앱과는 파일로 이야기해요: 상태는 watch.json에 쓰고, 앱에서 끄면 pause.flag가 생겨 쉬어요(접근성은 켠 채로).
// AI 모델 돌리기와 글자 읽기는 AI 엔진(:engine)에 맡겨요. 엔진이 휴대폰 사정으로 꺼져도 살펴보기는 꺼지지 않아요.
// 어떤 오류가 나도 서비스가 죽지 않게 모든 일을 try로 감싸요(죽으면 안드로이드가 다시 켜 주지 않아요).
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

    // 앱에서 '끄기'를 누르면 생기는 파일(접근성은 켠 채로 살펴보기만 쉬어요)
    const val PAUSE_FLAG = "pause.flag"
    private const val PAUSE_POLL_MS = 1500L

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
  private var labelUntil = 0L
  private var labelText = ""     // 지금 장면에서 찾은 AI 표시·워터마크
  private var lastOcrAt = 0L
  // 지금 보고 있는 영상(장면) 하나에 대한 기록: 장면 몇 개를 잇달아 보고 그 평균으로 판단해요.
  private val sceneLogits = ArrayList<Double>()
  private var sceneAt = 0L       // 이 장면이 처음 보인 때
  private var sceneId = 0L       // 장면 번호(새 영상마다 하나씩)
  private var alertedScene = -1L // 이미 알린 장면(같은 영상으로 두 번 알리지 않아요)
  private var ocrScene = -1L     // 글자를 읽어 본 장면
  private var sceneMs = 0L       // 새 영상이 보인 뒤 첫 표시까지 걸린 시간(평균)
  private var firstMs = 0L       // 마지막 장면: 처음 알아챈 때부터 첫 판단을 띄울 때까지
  private var lastAlertAt = 0L
  private var shownState = -1
  private var shownText = ""
  private var lastInferAt = 0L   // 마지막으로 AI로 살펴본 때
  private var inferMs = 0L       // AI 한 번에 걸리는 시간(평균) — 느린 기기는 더 천천히 봐요
  private var quiet = 0          // 바뀐 게 없던 횟수
  private var pxBuf: IntArray? = null
  private var lastSave = 0L
  private var engineNote = ""     // AI 엔진에서 마지막으로 생긴 문제(앱 화면에 보여 줘요)
  private var engineFails = 0     // 엔진 문제가 이어진 횟수(늘수록 천천히 다시 해 봐요)
  private var warmed = ""         // 엔진 점검을 끝낸 모델
  private var engineCheck = ""    // 엔진 점검 결과(앱 화면·오류 보고에 보여 줘요)
  // 피드 속 화면 일부(PART)의 첫 장면: 사진인지 영상인지 다음 화면을 보고 정해요(그동안 '살펴보는 중').
  private var pendingScene = -1L
  private var pendingAt = 0L
  private var pendingPhoto = 0.0
  // 앱에서 '끄기'를 누르면 pause.flag가 생겨요. 접근성은 켠 채로 두고 살펴보기만 쉬어요.
  // 그래서 다시 켤 때 휴대폰 설정에 갈 필요가 없어요(처음 한 번만 켜면 돼요). 쉬는 동안은 화면을 보지 않고 표시도 숨겨요.
  private var paused = false

  override fun onCreate() {
    super.onCreate()
    Diag.install(this, "watch")
  }

  override fun onServiceConnected() {
    super.onServiceConnected()
    // 화면 한 장 보기는 안드로이드 11부터 돼요. 그보다 예전이면 아무것도 하지 않고 스스로 꺼요.
    if (Build.VERSION.SDK_INT < 30) {
      try { disableSelf() } catch (e: Throwable) {}
      return
    }
    instance = this
    val t = HandlerThread("jinjja-watch", Process.THREAD_PRIORITY_BACKGROUND)
    t.start()
    thread = t
    work = Handler(t.getLooper())
    try { home = homeApps() + LAUNCHERS } catch (e: Throwable) { home = LAUNCHERS }
    try { reloadConfig() } catch (e: Throwable) {}
    try { badge = Badge(this) { openApp() } } catch (e: Throwable) { badge = null; Log.w(TAG, "badge", e) }
    listenScreen()
    paused = pauseWanted()
    if (!paused) try { Engine.bind(this) } catch (e: Throwable) {}
    running = true
    reason = if (paused) "앱에서 껐어요." else ""
    since = System.currentTimeMillis()
    scans = 0
    alerts = 0
    Store.delete(this, "stop.flag") // 예전(1.4.3까지) 끄기 요청이 남아 있으면 지워요
    saveState(true)
    emit("onMonitor", mapOf("running" to true, "reason" to ""))
    schedule(600)
  }

  // 앱이 읽는 상태(다른 프로세스라서 파일로 알려요). 자주 쓰지 않게 10초에 한 번까지만.
  private fun saveState(force: Boolean = false) {
    val now = System.currentTimeMillis()
    if (!force && now - lastSave < 10_000L) return
    lastSave = now
    try {
      Store.writeText(this, "watch.json", JSONObject()
        .put("running", running).put("pid", Process.myPid()).put("since", since)
        .put("scans", scans).put("alerts", alerts).put("reason", reason).put("beat", now)
        .put("model", engineNote.take(300)).put("engine", engineCheck.take(200))
        .put("inferMs", inferMs).put("sceneMs", sceneMs).put("firstMs", firstMs).put("paused", paused).toString())
    } catch (e: Throwable) {
    }
  }

  private fun pauseWanted(): Boolean = Store.file(this, PAUSE_FLAG).exists()

  // 쉬기 시작: 표시를 숨기고, 장면 기록을 비우고, AI 엔진도 놓아 줘요(메모리·배터리를 아껴요).
  private fun enterPause() {
    paused = true
    setVisible(false)
    shownState = -1
    shownText = ""
    prevGrid = null
    hasHash = false
    sceneLogits.clear()
    pendingScene = -1L
    labelText = ""
    try { Engine.unbind() } catch (e: Throwable) {}
    reason = "앱에서 껐어요."
    saveState(true)
    emit("onMonitor", mapOf("running" to false, "reason" to reason))
  }

  // 다시 켜기: 앱에서 '켜기'를 누르면 pause.flag가 없어지고, 몇 초 안에(다른 앱을 열면 바로) 다시 살펴봐요.
  private fun leavePause() {
    paused = false
    reason = ""
    since = System.currentTimeMillis()
    try { Engine.bind(this) } catch (e: Throwable) {}
    saveState(true)
    emit("onMonitor", mapOf("running" to true, "reason" to ""))
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    try {
      val e = event ?: return
      if (e.getEventType() == AccessibilityEvent.TYPE_VIEW_SCROLLED) {
        // 피드를 넘기거나 다음 영상으로 밀면: 멈춘 뒤 바로(0.35초 뒤) 한 번 봐요. 가만히 있을 때는 천천히 봐서 배터리를 아껴요.
        val sp = e.getPackageName()?.toString() ?: return
        if (sp != getPackageName() && sp != "com.android.systemui") work?.post { hurry(350L) }
        return
      }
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
    } catch (ex: Throwable) {
      Log.w(TAG, "event", ex)
    }
  }

  override fun onInterrupt() {}

  // 화면을 돌리거나(가로·세로) 접는 휴대폰을 펼치면 표시 자리를 다시 맞춰요.
  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
    super.onConfigurationChanged(newConfig)
    main.post { try { badge?.fit() } catch (e: Throwable) {} }
  }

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
    main.post { try { b?.hide() } catch (e: Throwable) {} }
    screenReceiver?.let { r -> try { unregisterReceiver(r) } catch (ex: Exception) {} }
    screenReceiver = null
    if (instance === this) instance = null
    try { Engine.unbind() } catch (e: Throwable) {}
    saveState(true)
    if (was) emit("onMonitor", mapOf("running" to false, "reason" to why))
  }

  private fun schedule(delay: Long) {
    val h = work ?: return
    h.removeCallbacks(tick)
    nextAt = SystemClock.elapsedRealtime() + delay
    h.postDelayed(tick, delay)
  }

  // 화면 한 장 보기 사이의 최소 간격(안드로이드가 정해요: 11은 1초, 12부터는 1/3초)
  private fun minShot(): Long = if (Build.VERSION.SDK_INT >= 31) 340L else 1_010L

  // 다음에 볼 때를 앞당기기만 해요(늦추지 않아요). 스크롤이 이어지는 동안에는 평소 박자로 보고, 멈추면 곧 봐요.
  private fun hurry(delay: Long) {
    if (paused || inFlight || !running) return
    val now = SystemClock.elapsedRealtime()
    val at = max(now + delay, shotAt + minShot())
    if (at < nextAt - 80L) schedule(at - now)
  }

  private val tick = Runnable { step() }
  private var nextAt = 0L        // 다음에 화면을 볼 때(부팅 뒤 시간)
  private var shotAt = 0L        // 마지막으로 화면을 본 때
  private var verdictScene = -1L // 판단을 처음 띄운 장면(속도 기록용)
  private var stillNext = false  // 이번에 '사진인지 보는 중'이 됐어요(다음 볼 때를 stillMs에 맞춰요)
  private var badgeBig = false   // 표시를 크게 보여 주는 중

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
    if (state != Badge.CHECK && state != Badge.REST && state != Badge.NONE && verdictScene != sceneId && sceneAt > 0) {
      verdictScene = sceneId
      val t = System.currentTimeMillis()
      firstMs = t - sceneAt
      Log.i(TAG, "speed scene=$sceneId first=${firstMs}ms at=$t state=$state")
    }
    if (state == shownState && text == shownText) return
    shownState = state
    shownText = text
    main.post { try { badge?.set(state, text) } catch (e: Throwable) {} }
  }

  private fun setVisible(on: Boolean) {
    main.post { try { if (on) badge?.show() else badge?.hide() } catch (e: Throwable) {} }
  }

  private fun resting(app: String?): Boolean {
    if (app == null) return false
    if (app == getPackageName() || app in home || app in SYSTEM || app in cfg.exclude) return true
    return !cfg.allApps && app !in cfg.targets
  }

  private fun step() {
    if (Build.VERSION.SDK_INT < 30) return // 화면 한 장 보기는 안드로이드 11부터(서비스도 그때만 켜져요)
    try {
      stepInner()
    } catch (e: Throwable) {
      Log.w(TAG, "step", e)
      inFlight = false
      try { show(Badge.REST, "잠시 쉬는 중") } catch (x: Throwable) {}
      schedule(cfg.intervalMs * 5)
    }
  }

  @RequiresApi(30)
  private fun stepInner() {
    if (!running) return
    if (pauseWanted()) {
      if (!paused) enterPause()
      saveState()
      schedule(PAUSE_POLL_MS)
      return
    }
    if (paused) leavePause()
    saveState()
    if (inFlight) { schedule(cfg.intervalMs); return }
    reloadConfig()
    if (!interactive() || locked()) {
      setVisible(false)
      prevGrid = null
      schedule(cfg.intervalMs * 2)
      return
    }
    setVisible(cfg.badge)
    if (cfg.badgeBig != badgeBig) {
      badgeBig = cfg.badgeBig
      val big = badgeBig
      main.post { try { badge?.setBig(big) } catch (e: Throwable) {} }
    }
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
    val spec = Detector.specOf(dir)
    if (spec == null || Detector.check(dir) <= 0 || Detector.head(dir, spec.dim) == null) {
      show(Badge.REST, "AI 모델을 받아 주세요")
      schedule(cfg.intervalMs * 5)
      return
    }
    if (engineResting()) {
      // 이 휴대폰에서 AI 엔진이 여러 번 멈췄어요. 앱에서 '다시 해 보기'를 누르거나 새 모델이 오면 다시 해 봐요.
      show(Badge.REST, "AI 엔진 쉬는 중")
      schedule(60_000L)
      return
    }
    val key = Guard.modelKey(this)
    if (warmed != key) {
      // 켜진 뒤(또는 새 모델이 온 뒤) 처음 한 번: 정해진 무늬로 엔진을 점검하면서 모델을 미리 올려 둬요.
      warmed = key
      show(Badge.REST, "준비하는 중")
      val c = Engine.selfCheck(this, true)
      engineCheck = if (c.ok) "ok ${c.ms}ms" + (if (c.cos.isNaN()) "" else " cos=" + String.format(java.util.Locale.US, "%.4f", c.cos)) else c.error
      Log.i(TAG, "engine check: $engineCheck")
      saveState(true)
      if (!c.ok) {
        warmed = "" // 다음에 다시 점검해요
        schedule(if (c.error.startsWith("engine_broken")) 60_000L else min(60_000L, 10_000L * (++engineFails)))
        return
      }
    }
    inFlight = true
    shotAt = SystemClock.elapsedRealtime()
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

  @RequiresApi(30)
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
  @RequiresApi(30)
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
      hasHash = false
      sceneLogits.clear()
      sceneAt = 0L
      labelUntil = 0L
      labelText = ""
      lastInferAt = 0L
      pendingScene = -1L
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
    val frames = sceneLogits.size
    // 새 영상은 바로 살펴보고, 이어서 장면 몇 개(burst)를 더 봐서 모아 판단해요. 그 뒤에는 가끔만 다시 봐요.
    val due = when {
      newScene -> since >= minGap()
      moved && frames < cfg.burst -> since >= burstGap()
      moved -> since >= recheck()
      else -> false
    }
    if (newScene && sceneAt <= lastInferAt) {
      sceneAt = now // 새 영상이 처음 보인 때(첫 표시까지 걸린 시간을 재요)
      labelUntil = 0L
      labelText = ""
    }
    if (!due) {
      if (newScene) {
        show(Badge.CHECK, "살펴보는 중")
        quiet = 0
        // 앞 계산이 끝난 지 얼마 안 됐을 뿐이에요: 평소 박자(1.2초)를 기다리지 않고 계산할 수 있게 되면 바로 봐요.
        return max(150L, min(pace(), minGap() - since + 30L))
      }
      if (pendingScene == sceneId && !moved && now - pendingAt < cfg.stillMs) {
        // 피드 속 사진인지 보는 중: 정해진 시간(stillMs)이 지나자마자 한 번 더 봐요.
        return max(120L, min(pace(), cfg.stillMs - (now - pendingAt) + 40L))
      }
      if (pendingScene == sceneId && !moved && now - pendingAt >= cfg.stillMs) {
        // 다음 화면에서도 그대로예요: 움직이지 않는 사진이라 사진 머리 점수를 보여요.
        pendingScene = -1L
        val dir0 = Store.dir(this)
        val spec0 = Detector.specOf(dir0)
        val head0 = if (spec0 != null) Detector.head(dir0, spec0.dim) else null
        if (head0 != null) showScene(pendingPhoto, false, head0, now)
      }
      quiet++
      return pace()
    }
    quiet = 0
    lastHash = hash
    hasHash = true
    val dir = Store.dir(this)
    val spec = Detector.specOf(dir) ?: return cfg.intervalMs * 5
    val head = Detector.head(dir, spec.dim) ?: return cfg.intervalMs * 5
    if (newScene) show(Badge.CHECK, "살펴보는 중")
    val t0 = SystemClock.elapsedRealtime()
    val rgb = Detector.prepRgb(px, w, h, spec.size, found.rect)
    val e = try {
      Engine.embedRgb(this, spec.size, rgb, true)
    } catch (ex: Engine.Err) {
      hasHash = false // 엔진이 돌아오면 같은 화면도 다시 살펴봐요
      return engineTrouble(ex)
    }
    engineFails = 0
    if (engineNote.isNotEmpty()) {
      engineNote = ""
      saveState(true)
    }
    val took = SystemClock.elapsedRealtime() - t0
    inferMs = if (inferMs == 0L) took else (inferMs * 3 + took) / 4
    lastInferAt = now
    val vh = head.video ?: head // 영상 머리(AI 영상으로 따로 배운 판정). 예전 모델이면 사진 머리
    val pPhoto = head.prob(e)
    val pVideo = vh.prob(e)
    scans++
    if (newScene) {
      sceneLogits.clear()
      sceneId++
    }
    // 장면마다의 영상 머리 점수를 로짓(log-odds)으로 모아 평균을 내요. 한 장면만 이상한 경우에 덜 흔들려요.
    sceneLogits.add(logit(pVideo))
    while (sceneLogits.size > 6) sceneLogits.removeAt(0)
    val pScene = sigmoid(sceneLogits.average())
    val n = sceneLogits.size
    // 어떤 머리로 판단할까: 장면이 2개 이상(움직이는 영상)이면 영상 머리 + 영상 기준값,
    // 첫 장면은 화면을 가득 채운 쇼츠·릴스면 영상 머리, 화면 일부(피드 속 사진일 수 있어요)면 사진 머리.
    // 영상 앱(틱톡·유튜브)이거나 화면을 가득 채웠으면 첫 장면부터 영상 머리예요.
    // 다른 앱의 화면 일부는 사진일 수도 영상일 수도 있어요. 사진 머리는 영상 장면(특히 모자이크·자막을 넣은 편집 영상)에서
    // 점수가 지나치게 높게 나올 수 있어서, 첫 장면에서는 점수를 보여 주지 않고 다음 화면을 봐요:
    // 움직이면 영상(장면 2개 → 영상 머리), stillMs가 지나도 그대로면 사진(사진 머리 점수).
    val clip = n >= 2
    val videoApp = app != null && cfg.videoApps.contains(app)
    val asVideo = clip || found.kind == Region.FULL || videoApp
    val waitStill = !asVideo
    val judge = if (asVideo) vh else head
    val p = if (clip) pScene else if (asVideo) pVideo else min(pPhoto, pVideo)
    val shownAt = System.currentTimeMillis()
    if (n == 1 && sceneAt > 0) {
      val ms = shownAt - sceneAt
      sceneMs = if (sceneMs == 0L) ms else (sceneMs * 3 + ms) / 4
    }
    if (waitStill) {
      pendingScene = sceneId
      pendingAt = now
      pendingPhoto = pPhoto
      show(Badge.CHECK, "살펴보는 중")
      stillNext = true
    } else {
      pendingScene = -1L
      showScene(p, clip, judge, now, oneFrame = !clip)
    }
    var labels = emptyList<String>()
    var flags = emptyList<String>()
    // 화면 글자 읽기(플랫폼 'AI 정보' 표시, 생성기 워터마크, 돈 얘기)는 새 영상의 첫 장면에서, 너무 자주는 하지 않아요.
    // AI 판단 표시를 먼저 띄운 뒤에 읽어서, 표시가 늦어지지 않아요.
    if (cfg.ocr && ocrScene != sceneId && now - lastOcrAt >= cfg.ocrEveryMs) {
      lastOcrAt = now
      ocrScene = sceneId
      // 글자 읽기는 AI 엔진에 맡겨요. 화면 사진을 앱 전용 임시 파일로 넘기고, 다 읽으면 지워요.
      val lines = try {
        val f = File(getCacheDir(), "ocr-watch.jpg")
        FileOutputStream(f).use { out -> bmp.compress(Bitmap.CompressFormat.JPEG, 90, out) }
        try { Engine.readTextFile(this, f.absolutePath, true) } finally { f.delete() }
      } catch (ex: Throwable) {
        emptyList<String>()
      }
      val marks = cfg.findMarks(lines)
      labels = cfg.findLabels(lines) + marks.map { "$it 워터마크" }
      flags = cfg.scamFlags(lines.joinToString("\n"))
      if (labels.isNotEmpty()) {
        labelUntil = now + 120_000L // 같은 영상이 이어지는 동안(새 영상이 뜨면 지워요)
        labelText = if (marks.isNotEmpty()) "AI 워터마크 · ${marks[0]}" else "AI 표시 있어요"
        showScene(p, clip, judge, now, oneFrame = asVideo && !clip)
      }
    }
    if (labels.isNotEmpty()) {
      // 플랫폼이 'AI 정보'라고 표시했거나 생성기 워터마크가 있는 장면은 정답이 확실해서, 앱이 스스로 배우는 재료로 넘겨요.
      Store.appendLine(this, "queue.jsonl", JSONObject()
        .put("t", now).put("e", Detector.b64(e)).put("y", 1).put("src", "platform")
        .put("app", app ?: "").put("key", "plat:" + java.lang.Long.toHexString(hash)).toString())
      emit("onLearn", mapOf("src" to "platform"))
    }
    try { decide(app ?: "", p, n, clip, labels, flags, e, bmp, judge) } catch (ex: Throwable) { Log.w(TAG, "decide", ex) }
    saveState()
    if (stillNext) {
      stillNext = false
      // 글자 읽기에 쓴 시간까지 빼고, stillMs가 지나자마자 다시 봐요.
      val left = cfg.stillMs - (System.currentTimeMillis() - pendingAt)
      return max(120L, min(pace(), left + 40L))
    }
    if (n < cfg.burst && asVideo) return min(pace(), max(minShot(), burstGap()))
    return pace()
  }

  // clip: 이 영상의 장면 여러 개를 모은 점수인지(그러면 영상용 기준값으로 판단해요). head: 판단에 쓰는 머리(사진·영상)
  // oneFrame: 영상의 장면 하나만 본 점수예요. 장면 하나는 잘 흔들려서(편집한 진짜 영상의 모자이크·흐린 장면이 튀어요)
  // 'AI 의심'은 같은 장면을 두 번 이상 봐서 모은 뒤에만 보여요. 장면 하나로도 'AI 같아요' 기준을 넘으면 바로 보여요.
  private fun showScene(pScene: Double, clip: Boolean, head: Head, now: Long, oneFrame: Boolean = false) {
    val v = clip
    when {
      labelText.isNotEmpty() && now < labelUntil -> show(Badge.AI, labelText)
      pScene >= head.ai(v) -> show(Badge.AI, "AI 같아요 · ${head.score(pScene, v)}점")
      oneFrame && pScene >= head.low(v) -> show(Badge.UNSURE, "판단이 어려워요")
      pScene >= head.sus(v) -> show(Badge.SUS, "AI 의심 · ${head.score(pScene, v)}점")
      pScene >= head.low(v) -> show(Badge.UNSURE, "판단이 어려워요")
      else -> show(Badge.LOW, "AI 흔적 적어요")
    }
  }

  private fun logit(p: Double): Double {
    val q = min(1.0 - 1e-4, max(1e-4, p))
    return ln(q / (1.0 - q))
  }

  private fun sigmoid(z: Double): Double = if (z >= 0) 1.0 / (1.0 + exp(-z)) else exp(z) / (1.0 + exp(z))

  // 엔진이 '쉬는 중'(여러 번 멈춤)인지: 같은 앱 버전·같은 모델일 때만이에요.
  private fun engineResting(): Boolean {
    val g = Guard.peek(this) ?: return false
    return g.optBoolean("broken", false) && g.optString("model") == Guard.modelKey(this) && g.optString("app") == Guard.appVersion(this)
  }

  // AI 엔진에 문제가 생겼을 때: 표시를 '쉬는 중'으로 바꾸고, 문제가 이어질수록 천천히 다시 해 봐요.
  // (엔진이 꺼졌다면 안드로이드가 다시 띄우고, 엔진은 다른 방식을 골라요.)
  private fun engineTrouble(ex: Engine.Err): Long {
    engineFails++
    engineNote = "${ex.code}: ${ex.message ?: ""}"
    saveState(true)
    return when (ex.code) {
      "no_model" -> { show(Badge.REST, "AI 모델을 받아 주세요"); cfg.intervalMs * 5 }
      "engine_broken" -> { show(Badge.REST, "AI 엔진 쉬는 중"); 60_000L }
      "bad_input" -> { show(Badge.REST, "잠시 쉬는 중"); cfg.intervalMs * 2 }
      else -> { show(Badge.REST, "잠시 쉬는 중"); min(60_000L, 5_000L * engineFails) }
    }
  }

  // 다음에 화면을 볼 때까지 기다리는 시간. 화면 한 장 보기는 가벼워서 자주 보고(새 영상을 빨리 알아채려고),
  // 무거운 AI 계산은 아래 간격(minGap·burstGap·recheck)으로만 해요. 바뀐 게 없을 때·절전·발열 때는 길게.
  private fun pace(): Long {
    var d = cfg.intervalMs
    if (quiet >= 3) d = max(d, cfg.intervalMs * 2)
    if (quiet >= 12) d = max(d, cfg.intervalMs * 3)
    if (powerSave()) d *= 2
    if (warm()) d *= 2
    return min(d, 15_000L)
  }

  // AI 계산 간격: 새 영상은 바로(앞 계산이 끝난 뒤), 이어 보는 장면은 계산 시간의 1.5배마다,
  // 같은 영상이 이어지면 가끔만. 계산이 느린 휴대폰일수록 사이를 넓혀 휴대폰이 뜨거워지지 않게 해요.
  private fun minGap(): Long = max(800L, inferMs)
  private fun burstGap(): Long = max(1_000L, inferMs * 3 / 2)
  private fun recheck(): Long = max(cfg.recheckMs, inferMs * 8)

  private fun decide(app: String, p: Double, frames: Int, clip: Boolean, labels: List<String>, flags: List<String>, e: FloatArray, bmp: Bitmap, head: Head) {
    val now = System.currentTimeMillis()
    val danger = cfg.scamDanger(flags)
    // 알림: AI 표시·워터마크가 있거나, 한 영상의 장면 여러 개(consecutive개 이상)를 모은 점수가 'AI 같아요'일 때.
    // 돈 얘기(위험 문구)가 함께 나오면 'AI 의심'에서도 알려요. 같은 영상으로는 한 번만 알려요.
    val v = clip
    val strong = frames >= cfg.consecutive && p >= head.ai(v)
    val fire = labels.isNotEmpty() || strong || (p >= head.sus(v) && danger)
    if (!fire || alertedScene == sceneId || now - lastAlertAt < cfg.cooldownMs) return
    lastAlertAt = now
    alertedScene = sceneId
    val id = "a" + java.lang.Long.toString(now, 36)
    val score = head.score(p, v)
    val name = cfg.names[app] ?: "보고 있는 앱"
    val title = if (labels.isNotEmpty()) "AI로 만들었다는 표시가 보여요" else "AI로 만든 영상일 수 있어요"
    val text = buildString {
      append(name)
      if (labels.isNotEmpty()) append(" · 화면에 '").append(labels[0]).append("' 표시가 있어요.")
      else append(" · AI 흔적 ").append(score).append("점")
      if (danger) append(" · 돈 얘기가 나와요. 조심하세요.")
    }
    // 왜 알렸는지 한 줄(알림 목록에 보여 드려요)
    val why = when {
      labels.isNotEmpty() -> "화면에 '${labels[0]}' 표시가 있어요. 만든 곳이 AI라고 밝힌 거예요."
      strong && danger -> "이 영상의 장면 ${frames}개가 모두 AI로 만든 영상과 비슷하고, 돈 얘기도 함께 나와요."
      strong -> "이 영상의 장면 ${frames}개를 모아 봤더니 모두 AI로 만든 영상과 비슷해요."
      else -> "AI로 만든 흔적이 보이고, 투자·송금 같은 돈 얘기가 함께 나와요."
    }
    val thumb = saveThumb(bmp, id)
    val rec = JSONObject()
      .put("id", id).put("t", now).put("app", app).put("name", name).put("p", p).put("score", score)
      .put("labels", JSONArray(labels)).put("scam", JSONArray(flags)).put("danger", danger)
      .put("thumb", thumb).put("e", Detector.b64(e)).put("v", head.version).put("title", title).put("text", text).put("why", why)
    Store.appendLine(this, "alerts.jsonl", rec.toString())
    trimAlerts(now)
    alerts++
    saveState(true)
    try { Notifier.alert(this, id, title, text, why) } catch (ex: Throwable) { Log.w(TAG, "notify", ex) }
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
    Store.locked(this) {
      val lines = Store.rawReadLines(this, "alerts.jsonl")
      val keep = lines.filter { l ->
        try { now - JSONObject(l).optLong("t") < 14L * 86_400_000L } catch (ex: Exception) { false }
      }.takeLast(50)
      if (keep.size != lines.size) {
        val kept = keep.mapNotNull { try { JSONObject(it).optString("thumb") } catch (ex: Exception) { null } }.toSet()
        File(Store.dir(this), "thumbs").listFiles()?.forEach { f -> if ("thumbs/${f.getName()}" !in kept) f.delete() }
        Store.rawWriteLines(this, "alerts.jsonl", keep)
      }
    }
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
        try {
          when (i.getAction()) {
            Intent.ACTION_SCREEN_OFF -> setVisible(false)
            Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT -> work?.post { if (!inFlight) schedule(300L) }
          }
        } catch (e: Throwable) {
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
