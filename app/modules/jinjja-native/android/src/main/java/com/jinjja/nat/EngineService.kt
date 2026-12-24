package com.jinjja.nat

import android.app.Service
import android.content.Intent
import android.net.Uri
import android.os.Binder
import android.os.IBinder
import android.os.Parcel
import android.os.Process
import android.os.SystemClock
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

// AI 엔진: 따로 떨어진 프로세스(:engine)에서 AI 모델 돌리기, 글자 읽기, 사진 풀기를 해요.
// 앱 화면과 항상 살펴보기가 이 엔진에 일을 맡겨요(Engine.kt). 여기서 무슨 일이 나도 그쪽은 꺼지지 않아요.
// 네이티브 일은 한 번에 하나씩, 스택이 넉넉한 전용 스레드에서 해요. 하기 전에 꺼짐 보호막(Guard)에 적어 둬요.
// 몇 분 동안 일이 없으면 모델을 메모리에서 내려놓아요(휴대폰 메모리를 아껴요).
class EngineService : Service() {
  companion object {
    const val TAG = "JinjjaEngine"
    private const val IDLE_MS = 4 * 60_000L
  }

  private class Fail(val status: Int, message: String) : Exception(message)

  // 네이티브 일을 하는 단 하나의 스레드(스택 16MB)
  private val worker = Executors.newSingleThreadExecutor { r -> Thread(null, r, "jinjja-engine", 16L shl 20) }
  private var timer: ScheduledExecutorService? = null
  @Volatile private var lastUse = 0L

  override fun onCreate() {
    super.onCreate()
    try { Diag.install(this, "engine") } catch (e: Throwable) {}
    // 지난번 엔진이 일하다 꺼졌는지 보고, 그랬다면 다른 방식을 골라 둬요.
    try { Guard.recover(this) } catch (e: Throwable) {}
    try {
      val g = Guard.state(this)
      Log.i(TAG, "start pid=${Process.myPid()} sdk=${android.os.Build.VERSION.SDK_INT} cfg=${g.optInt("cfg")} broken=${g.optBoolean("broken")} hangs=${g.optInt("hangs")}")
    } catch (e: Throwable) {
    }
    // 글자 읽기(ML Kit)는 보통 앱 화면 프로세스에서만 저절로 준비돼요. 이 프로세스에서도 준비해요.
    try { com.google.mlkit.common.MlKit.initialize(this) } catch (e: Throwable) { Log.w(TAG, "mlkit init", e) }
    val t = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "jinjja-engine-idle").apply { setDaemon(true) } }
    t.scheduleWithFixedDelay({ idleCheck() }, 60L, 60L, TimeUnit.SECONDS)
    timer = t
  }

  override fun onDestroy() {
    try { timer?.shutdownNow() } catch (e: Throwable) {}
    try { worker.execute { Detector.close() } } catch (e: Throwable) {}
    try { worker.shutdown() } catch (e: Throwable) {}
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder = binder

  private fun idleCheck() {
    if (lastUse > 0 && SystemClock.elapsedRealtime() - lastUse > IDLE_MS && Detector.ready()) {
      try { worker.execute { if (SystemClock.elapsedRealtime() - lastUse > IDLE_MS) Detector.close() } } catch (e: Throwable) {}
    }
  }

  // 일을 전용 스레드에 넘기고 끝날 때까지 기다려요(부른 쪽의 바인더 스레드에서).
  private fun <T> onWorker(bg: Boolean, job: () -> T): T {
    lastUse = SystemClock.elapsedRealtime()
    val f = worker.submit(Callable {
      try {
        Process.setThreadPriority(if (bg) Process.THREAD_PRIORITY_BACKGROUND else Process.THREAD_PRIORITY_DEFAULT)
      } catch (e: Throwable) {
      }
      try { job() } finally { lastUse = SystemClock.elapsedRealtime() }
    })
    try {
      return f.get()
    } catch (e: ExecutionException) {
      throw e.cause ?: e
    }
  }

  // AI 모델을 준비해요. 실패하면 꺼짐 보호막이 고른 다음 방식으로 바로 다시 해 봐요. 돌려주는 값: 쓴 방식
  private fun prepare(): Int {
    val dir = Store.dir(this)
    if (Detector.check(dir) <= 0) throw Fail(Engine.E_NO_MODEL, "AI 모델이 아직 없어요.")
    var tries = 0
    while (true) {
      val st = Guard.state(this)
      if (st.optBoolean("broken", false)) throw Fail(Engine.E_BROKEN, "이 휴대폰에서 AI 엔진이 여러 번 멈춰서 쉬고 있어요.")
      val cfg = st.optInt("cfg", 0).coerceIn(0, Guard.MAX_CFG)
      val loaded = Detector.ready()
      val t0 = SystemClock.elapsedRealtime()
      var step = "load"
      val ok = try {
        Detector.ensure(dir, cfg) { s ->
          step = s
          Guard.begin(this, s, cfg)
        }
      } finally {
        Guard.end(this)
      }
      if (ok) {
        if (!loaded) Log.i(TAG, "model ready cfg=$cfg threads=${Detector.threads(cfg)} in ${SystemClock.elapsedRealtime() - t0}ms")
        return cfg
      }
      Log.w(TAG, "model not ready cfg=$cfg step=$step: ${Detector.lastError}")
      if (Detector.check(dir) <= 0) throw Fail(Engine.E_NO_MODEL, "AI 모델이 아직 없어요.")
      // 꺼지지는 않았지만 실패했어요(예: 자체 점검에서 계산이 이상함). 다음 방식으로 바꿔서 다시 해 봐요.
      Guard.fail(this, step, Detector.lastError)
      if (++tries > Guard.MAX_CFG + 1) throw Fail(Engine.E_FAILED, Detector.lastError)
    }
  }

  private fun embedRgb(bg: Boolean, size: Int, rgb: ByteArray): FloatArray = onWorker(bg) {
    val cfg = prepare()
    Guard.begin(this, "embed", cfg)
    try {
      Detector.embedRgb(rgb, size)
    } catch (e: IllegalArgumentException) {
      throw Fail(Engine.E_BAD_INPUT, e.message ?: "사진 크기가 달라요.")
    } catch (e: Throwable) {
      if (e is Fail) throw e
      Guard.fail(this, "embed", e.toString())
      Detector.close()
      throw Fail(Engine.E_FAILED, e.toString())
    } finally {
      Guard.end(this)
    }
  }

  private fun embedUri(bg: Boolean, path: String, rect: FloatArray?): FloatArray = onWorker(bg) {
    val cfg = prepare()
    val spec = Detector.specOf(Store.dir(this)) ?: throw Fail(Engine.E_NO_MODEL, "AI 모델 사양이 없어요.")
    Guard.begin(this, "decode", cfg)
    val (px, w, h) = try {
      Decode.pixelsOf(this, Uri.fromFile(File(path)).toString())
    } catch (e: OutOfMemoryError) {
      Decode.forget()
      throw Fail(Engine.E_BAD_INPUT, "사진이 너무 커서 메모리가 모자라요.")
    } catch (e: Throwable) {
      throw Fail(Engine.E_BAD_INPUT, e.message ?: "사진을 읽을 수 없어요.")
    } finally {
      Guard.end(this)
    }
    val rgb = Detector.prepRgb(px, w, h, spec.size, rect)
    Guard.begin(this, "embed", cfg)
    try {
      Detector.embedRgb(rgb, spec.size)
    } catch (e: Throwable) {
      Guard.fail(this, "embed", e.toString())
      Detector.close()
      throw Fail(Engine.E_FAILED, e.toString())
    } finally {
      Guard.end(this)
    }
  }

  private fun readText(bg: Boolean, path: String): List<String> = onWorker(bg) {
    if (Guard.ocrOff(this)) return@onWorker emptyList<String>()
    Guard.begin(this, "decode", 0)
    val bmp = try {
      Decode.load(this, Uri.fromFile(File(path)).toString(), 1600)
    } catch (e: Throwable) {
      throw Fail(Engine.E_BAD_INPUT, e.message ?: "사진을 읽을 수 없어요.")
    } finally {
      Guard.end(this)
    }
    Guard.begin(this, "ocr", 0)
    try {
      // 읽은 사진은 지우지 않아요(recycle 금지, TextReader 설명). 쓰고 나면 자바가 치워요.
      TextReader.lines(bmp)
    } catch (e: java.util.concurrent.TimeoutException) {
      Guard.fail(this, "ocr", "timeout")
      emptyList<String>()
    } catch (e: Throwable) {
      // 글자를 못 읽은 이유를 남겨요(앱의 점검과 오류 보고에 나와요).
      Log.w(TAG, "ocr failed", e)
      val c = if (e is java.util.concurrent.ExecutionException && e.cause != null) e.cause!! else e
      throw Fail(Engine.E_FAILED, "ocr: " + c.toString().take(300))
    } finally {
      Guard.end(this)
    }
  }

  private fun status(): String = try {
    val s = Guard.state(this)
    JSONObject().put("pid", Process.myPid()).put("ready", Detector.ready()).put("cfg", s.optInt("cfg"))
      .put("broken", s.optBoolean("broken")).put("ocrOff", s.optBoolean("ocrOff"))
      .put("error", Detector.lastError.take(300)).toString()
  } catch (e: Throwable) {
    "{}"
  }

  private val binder = object : Binder() {
    override fun onTransact(code: Int, data: Parcel, reply: Parcel?, flags: Int): Boolean {
      if (code < Engine.PING || code > Engine.RESET) return super.onTransact(code, data, reply, flags)
      try {
        data.enforceInterface(Engine.DESC)
      } catch (e: Throwable) {
        return false
      }
      try {
        when (code) {
          Engine.PING -> {
            ok(reply)
            reply?.writeInt(Process.myPid())
            reply?.writeString(status())
          }
          Engine.EMBED_RGB -> {
            val bg = data.readInt() == 1
            val size = data.readInt()
            val rgb = data.createByteArray() ?: throw Fail(Engine.E_BAD_INPUT, "사진이 비었어요.")
            val e = embedRgb(bg, size, rgb)
            ok(reply)
            reply?.writeFloatArray(e)
          }
          Engine.EMBED_URI -> {
            val bg = data.readInt() == 1
            val path = data.readString() ?: throw Fail(Engine.E_BAD_INPUT, "파일이 없어요.")
            val rect = if (data.readInt() == 1) data.createFloatArray() else null
            val e = embedUri(bg, path, rect)
            ok(reply)
            reply?.writeFloatArray(e)
          }
          Engine.TEXT_FILE, Engine.TEXT_URI -> {
            val bg = data.readInt() == 1
            val path = data.readString() ?: throw Fail(Engine.E_BAD_INPUT, "파일이 없어요.")
            val lines = readText(bg, path)
            ok(reply)
            reply?.writeStringList(lines)
          }
          Engine.FORGET -> {
            try { Decode.forget() } catch (e: Throwable) {}
            ok(reply)
          }
          Engine.WARM -> {
            lastUse = SystemClock.elapsedRealtime() // 미리 올려 둔 모델도 몇 분 동안 안 쓰면 내려놓아요
            try { worker.execute { try { Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND); prepare() } catch (e: Throwable) {} } } catch (e: Throwable) {}
            ok(reply)
          }
          Engine.RESET -> {
            onWorker(false) { Detector.close(); Detector.clearFail() }
            ok(reply)
          }
        }
      } catch (e: Fail) {
        fail(reply, e.status, e.message ?: "")
      } catch (e: Throwable) {
        Log.w(TAG, "transact $code", e)
        fail(reply, Engine.E_FAILED, e.toString())
      }
      return true
    }
  }

  private fun ok(reply: Parcel?) {
    reply?.writeInt(Engine.OK)
    reply?.writeString("")
  }

  private fun fail(reply: Parcel?, st: Int, msg: String) {
    reply?.writeInt(st)
    reply?.writeString(msg.take(500))
  }
}
