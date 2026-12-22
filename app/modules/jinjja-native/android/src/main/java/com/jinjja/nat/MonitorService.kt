package com.jinjja.nat

import android.app.Activity
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.ServiceCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import kotlin.math.max
import kotlin.math.roundToInt

// 자동 살펴보기: 사용자가 허락한 화면 녹화로 몇 초마다 화면을 한 장 보고,
// 유튜브·인스타그램 같은 대상 앱이 떠 있고 새 장면일 때만 폰 안 AI 모델로 살펴봐요.
// 화면 사진은 메모리에서 바로 버리고, 알림을 띄울 때만 작은 미리보기를 이 폰에 남겨요(밖으로 안 보내요).
class MonitorService : Service() {
  companion object {
    const val TAG = "JinjjaMonitor"
    const val EXTRA_CODE = "code"
    const val EXTRA_DATA = "data"
    const val ACTION_STOP = "com.jinjja.nat.MONITOR_STOP"

    @Volatile var running = false
    @Volatile var reason = ""
    @Volatile var since = 0L
    @Volatile var scans = 0
    @Volatile var alerts = 0
    @Volatile var instance: MonitorService? = null

    // 앱이 켜져 있으면 모듈이 여기에 연결해서 자바스크립트로 알려 줘요.
    @Volatile var listener: ((String, Map<String, Any?>) -> Unit)? = null

    fun emit(name: String, body: Map<String, Any?>) {
      try { listener?.invoke(name, body) } catch (ex: Throwable) {}
    }
  }

  private var projection: MediaProjection? = null
  private var display: VirtualDisplay? = null
  private var reader: ImageReader? = null
  private var thread: HandlerThread? = null
  private var handler: Handler? = null
  @Volatile private var visible = true
  private var lastHash = 0L
  private var hasHash = false
  private val recent = ArrayDeque<Pair<Long, Double>>()
  private var lastApp: String? = null
  private var lastAlertAt = 0L
  private var cfg = Config.parse(null)
  private var cfgStamp = -1L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    instance = this
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (intent?.action == ACTION_STOP) {
      finish("껐어요.", restart = false)
      return START_NOT_STICKY
    }
    val code = intent?.getIntExtra(EXTRA_CODE, 0) ?: 0
    val data: Intent? = if (Build.VERSION.SDK_INT >= 33) {
      intent?.getParcelableExtra(EXTRA_DATA, Intent::class.java)
    } else {
      @Suppress("DEPRECATION") intent?.getParcelableExtra(EXTRA_DATA)
    }
    // 허락을 받은 뒤 바로 앞쪽 서비스로 올려야 해요(안드로이드 14부터 순서가 정해져 있어요).
    try {
      val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION else 0
      ServiceCompat.startForeground(this, Notifier.ONGOING_ID, Notifier.ongoing(this, "유튜브·인스타그램을 볼 때 AI 영상을 살펴보고 있어요. 화면은 저장하지 않아요."), type)
    } catch (e: Exception) {
      Log.w(TAG, "startForeground", e)
      finish("시작하지 못했어요.", restart = false)
      return START_NOT_STICKY
    }
    if (running) return START_NOT_STICKY
    if (code != Activity.RESULT_OK || data == null) {
      finish("화면 녹화 허락을 받지 못했어요.", restart = false)
      return START_NOT_STICKY
    }
    begin(code, data)
    return START_NOT_STICKY
  }

  private fun begin(code: Int, data: Intent) {
    val mpm = getSystemService(MediaProjectionManager::class.java)
    val mp = try { mpm?.getMediaProjection(code, data) } catch (e: Exception) { null }
    if (mp == null) {
      finish("화면 녹화 허락을 받지 못했어요.", restart = false)
      return
    }
    val t = HandlerThread("jinjja-monitor").apply { start() }
    val h = Handler(t.looper)
    thread = t
    handler = h
    projection = mp
    // 안드로이드 14부터는 화면을 만들기 전에 콜백을 꼭 등록해야 해요.
    mp.registerCallback(object : MediaProjection.Callback() {
      override fun onStop() {
        if (running) h.post { finish(if (screenOff()) "화면을 잠가서 멈췄어요." else "화면 녹화가 끝났어요.", restart = true) }
      }

      override fun onCapturedContentVisibilityChanged(isVisible: Boolean) {
        visible = isVisible
      }

      override fun onCapturedContentResize(width: Int, height: Int) {
        // 크기가 바뀌어도 같은 판에 맞춰 그려져요.
      }
    }, h)
    val dm = resources.displayMetrics
    val w0 = dm.widthPixels
    val h0 = dm.heightPixels
    val scale = if (w0 > 720) 720.0 / w0 else 1.0
    val w = max(2, (w0 * scale).roundToInt() / 2 * 2)
    val hh = max(2, (h0 * scale).roundToInt() / 2 * 2)
    val r = ImageReader.newInstance(w, hh, PixelFormat.RGBA_8888, 2)
    reader = r
    try {
      display = mp.createVirtualDisplay("jinjja", w, hh, dm.densityDpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, r.surface, null, h)
    } catch (e: Exception) {
      Log.w(TAG, "createVirtualDisplay", e)
      finish("화면 녹화를 시작하지 못했어요.", restart = false)
      return
    }
    running = true
    reason = ""
    since = System.currentTimeMillis()
    Apps.reset()
    Notifier.clearRestart(this)
    emit("onMonitor", mapOf("running" to true, "reason" to ""))
    h.postDelayed(tick, 1500)
  }

  private val tick = object : Runnable {
    override fun run() {
      if (!running) return
      var delay = cfg.intervalMs
      try {
        delay = step()
      } catch (e: Throwable) {
        Log.w(TAG, "step", e)
      }
      if (running) handler?.postDelayed(this, delay)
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

  private fun drain(r: ImageReader) {
    try { r.acquireLatestImage()?.close() } catch (ex: Exception) {}
  }

  private fun step(): Long {
    reloadConfig()
    val r = reader ?: return cfg.intervalMs
    if (!visible || screenOff()) { drain(r); return cfg.intervalMs }
    if (lowBattery() || hot()) { drain(r); return cfg.intervalMs * 3 }
    val app = Apps.foreground(this)
    if (app == null || app !in cfg.targets) {
      drain(r)
      recent.clear()
      return cfg.intervalMs
    }
    if (app != lastApp) { recent.clear(); hasHash = false; lastApp = app }
    val img = r.acquireLatestImage() ?: return cfg.intervalMs
    val bmp = try { toBitmap(img) } finally { img.close() }
    try {
      val hash = dhash(bmp)
      if (hasHash && java.lang.Long.bitCount(hash xor lastHash) <= cfg.sameScene) return cfg.intervalMs // 같은 장면
      lastHash = hash
      hasHash = true
      val dir = Store.dir(this)
      if (!Detector.ensure(dir)) return cfg.intervalMs * 5
      val head = Detector.head(dir) ?: return cfg.intervalMs * 5
      val e = Detector.embed(Decode.pixels(bmp), bmp.width, bmp.height, null)
      val p = head.prob(e)
      scans++
      val lines = if (cfg.ocr) try { TextReader.lines(bmp) } catch (ex: Exception) { emptyList<String>() } else emptyList<String>()
      val labels = cfg.findLabels(lines)
      val flags = cfg.scamFlags(lines.joinToString("\n"))
      if (labels.isNotEmpty()) {
        // 플랫폼이 'AI 정보'라고 표시한 장면은 정답이 확실해서, 앱이 스스로 배우는 재료로 넘겨요.
        Store.appendLine(this, "queue.jsonl", JSONObject()
          .put("t", System.currentTimeMillis()).put("e", Detector.b64(e)).put("y", 1).put("src", "platform")
          .put("app", app).put("key", "plat:" + java.lang.Long.toHexString(hash)).toString())
        emit("onLearn", mapOf("src" to "platform"))
      }
      decide(app, p, labels, flags, e, bmp, head)
    } finally {
      bmp.recycle()
    }
    return cfg.intervalMs
  }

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
      val s = 320.0 / max(bmp.width, bmp.height)
      val small = Bitmap.createScaledBitmap(bmp, max(1, (bmp.width * s).roundToInt()), max(1, (bmp.height * s).roundToInt()), true)
      val dir = File(Store.dir(this), "thumbs").apply { mkdirs() }
      FileOutputStream(File(dir, "$id.jpg")).use { small.compress(Bitmap.CompressFormat.JPEG, 70, it) }
      if (small != bmp) small.recycle()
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
    File(Store.dir(this), "thumbs").listFiles()?.forEach { f -> if ("thumbs/${f.name}" !in kept) f.delete() }
    Store.writeLines(this, "alerts.jsonl", keep)
  }

  private fun toBitmap(img: android.media.Image): Bitmap {
    val plane = img.planes[0]
    val pixelStride = plane.pixelStride
    val rowPadding = plane.rowStride - pixelStride * img.width
    val full = Bitmap.createBitmap(img.width + rowPadding / pixelStride, img.height, Bitmap.Config.ARGB_8888)
    full.copyPixelsFromBuffer(plane.buffer)
    if (rowPadding == 0) return full
    val cut = Bitmap.createBitmap(full, 0, 0, img.width, img.height)
    full.recycle()
    return cut
  }

  // 장면이 바뀌었는지 보는 64비트 지문(가로 9 × 세로 8로 줄여 옆 칸과 밝기 비교)
  private fun dhash(bmp: Bitmap): Long {
    val small = Bitmap.createScaledBitmap(bmp, 9, 8, true)
    var bits = 0L
    var k = 0
    for (y in 0 until 8) {
      for (x in 0 until 8) {
        val a = small.getPixel(x, y)
        val b = small.getPixel(x + 1, y)
        val la = Color.red(a) * 299 + Color.green(a) * 587 + Color.blue(a) * 114
        val lb = Color.red(b) * 299 + Color.green(b) * 587 + Color.blue(b) * 114
        if (la > lb) bits = bits or (1L shl k)
        k++
      }
    }
    if (small != bmp) small.recycle()
    return bits
  }

  private fun screenOff(): Boolean {
    val pm = getSystemService(PowerManager::class.java) ?: return false
    return !pm.isInteractive
  }

  private fun lowBattery(): Boolean {
    val bm = getSystemService(BatteryManager::class.java) ?: return false
    val pct = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
    return pct in 0 until cfg.minBattery && !bm.isCharging
  }

  private fun hot(): Boolean {
    if (Build.VERSION.SDK_INT < 29) return false
    val pm = getSystemService(PowerManager::class.java) ?: return false
    return pm.currentThermalStatus >= PowerManager.THERMAL_STATUS_SEVERE
  }

  fun stopFromOutside() {
    val h = handler
    if (h != null) h.post { finish("껐어요.", restart = false) } else finish("껐어요.", restart = false)
  }

  private fun finish(why: String, restart: Boolean) {
    val wasRunning = running
    running = false
    reason = why
    handler?.removeCallbacksAndMessages(null)
    try { display?.release() } catch (ex: Exception) {}
    display = null
    try { reader?.close() } catch (ex: Exception) {}
    reader = null
    val mp = projection
    projection = null
    try { mp?.stop() } catch (ex: Exception) {}
    thread?.quitSafely()
    thread = null
    handler = null
    if (wasRunning) emit("onMonitor", mapOf("running" to false, "reason" to why))
    if (wasRunning && restart) Notifier.restart(this, why)
    try { ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE) } catch (ex: Exception) {}
    stopSelf()
  }

  override fun onDestroy() {
    if (running) finish("멈췄어요.", restart = true)
    instance = null
    super.onDestroy()
  }
}
