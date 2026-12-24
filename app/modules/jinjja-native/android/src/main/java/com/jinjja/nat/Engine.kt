package com.jinjja.nat

import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.Uri
import android.os.IBinder
import android.os.Parcel
import android.os.RemoteException
import android.os.SystemClock
import java.io.File
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

// AI 엔진에게 일을 맡기는 쪽(앱 화면 프로세스와 항상 살펴보기 프로세스에서 써요).
// AI 엔진(EngineService)은 따로 떨어진 프로세스(:engine)에서 돌아요. AI 모델 돌리기·글자 읽기·사진 풀기는
// 휴대폰마다 드물게 앱 밖(네이티브)에서 오류가 나 프로세스째 꺼질 수 있는데, 그래도 앱과 살펴보기는 꺼지지 않아요.
// 엔진이 꺼지면 안드로이드가 엔진을 다시 띄워 주고, 엔진은 꺼짐 보호막(Guard)으로 다른 방식을 골라요.
object Engine {
  const val DESC = "com.jinjja.nat.IEngine"
  const val PING = 1
  const val EMBED_RGB = 2
  const val EMBED_URI = 3
  const val TEXT_FILE = 4
  const val TEXT_URI = 5
  const val FORGET = 6 // 답을 기다리지 않아요
  const val WARM = 7   // 답을 기다리지 않아요
  const val RESET = 8

  // 응답의 첫 숫자
  const val OK = 0
  const val E_NO_MODEL = 1
  const val E_BROKEN = 2
  const val E_FAILED = 3
  const val E_BAD_INPUT = 4

  private const val FLAG_ONEWAY = 1 // IBinder.FLAG_ONEWAY

  class Err(val code: String, message: String) : Exception(message)

  fun codeName(st: Int): String = when (st) {
    E_NO_MODEL -> "no_model"
    E_BROKEN -> "engine_broken"
    E_BAD_INPUT -> "bad_input"
    else -> "engine_failed"
  }

  private val lock = Object()
  private var app: Context? = null
  private var bound = false
  private var binder: IBinder? = null
  private var lostAt = 0L
  @Volatile var lastError = ""
    private set

  private val conn = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
      synchronized(lock) {
        binder = service
        lostAt = 0L
        lock.notifyAll()
      }
    }

    override fun onServiceDisconnected(name: ComponentName?) {
      // 엔진 프로세스가 꺼졌어요. 연결은 그대로라서 안드로이드가 엔진을 다시 띄우면 onServiceConnected가 다시 와요.
      synchronized(lock) {
        binder = null
        lostAt = SystemClock.elapsedRealtime()
      }
    }

    override fun onBindingDied(name: ComponentName?) {
      // 연결 자체가 끊겼어요(앱 업데이트 등). 다음에 부를 때 새로 연결해요.
      synchronized(lock) {
        binder = null
        dropLocked()
      }
    }

    override fun onNullBinding(name: ComponentName?) {}
  }

  // 일을 맡기는 스레드(엔진이 멈추면 이 스레드만 기다리고, 부른 쪽은 시간이 지나면 돌아가요)
  private val pool = Executors.newCachedThreadPool { r -> Thread(r, "jinjja-engine-call").apply { setDaemon(true) } }

  private fun dropLocked() {
    if (bound) {
      try { app?.unbindService(conn) } catch (e: Throwable) {}
    }
    bound = false
    binder = null
  }

  fun bind(ctx: Context) {
    synchronized(lock) {
      if (bound) return
      val a = ctx.getApplicationContext() ?: ctx
      app = a
      bound = try {
        a.bindService(Intent(a, EngineService::class.java), conn, Context.BIND_AUTO_CREATE)
      } catch (e: Throwable) {
        lastError = e.toString()
        false
      }
    }
  }

  fun unbind() {
    synchronized(lock) { dropLocked() }
  }

  // 엔진과 연결될 때까지 기다려요. 오래 끊겨 있으면 새로 연결해요.
  private fun await(ctx: Context, ms: Long): IBinder? {
    bind(ctx)
    val end = SystemClock.elapsedRealtime() + ms
    synchronized(lock) {
      while (true) {
        val b = binder
        if (b != null && b.isBinderAlive()) return b
        val now = SystemClock.elapsedRealtime()
        if (bound && lostAt > 0 && now - lostAt > 20_000L) {
          // 안드로이드가 엔진을 다시 띄우지 않으면 새로 연결해요.
          dropLocked()
          lostAt = 0L
        }
        if (!bound) {
          val a = app ?: return null
          bound = try { a.bindService(Intent(a, EngineService::class.java), conn, Context.BIND_AUTO_CREATE) } catch (e: Throwable) { false }
          if (!bound) return null
        }
        val left = end - now
        if (left <= 0) return null
        lock.wait(minOf(left, 1000L))
      }
    }
  }

  private fun forgetBinder(b: IBinder) {
    synchronized(lock) {
      if (binder === b) {
        binder = null
        if (lostAt == 0L) lostAt = SystemClock.elapsedRealtime()
      }
    }
  }

  // 엔진이 너무 오래 대답이 없으면(멈춤) 엔진 프로세스를 끝내요. 안드로이드가 새로 띄워 줘요.
  // 끝내기 전에 '멈춤'이라고 적어 둬요. 다음 엔진은 그걸 보고 계산 방식은 그대로 두고 더 오래 기다려요(느린 휴대폰).
  private fun killEngine(ctx: Context, what: String) {
    try {
      val am = ctx.getSystemService(ActivityManager::class.java) ?: return
      val name = ctx.getPackageName() + ":engine"
      am.getRunningAppProcesses()?.firstOrNull { it.processName == name }?.let { p ->
        Guard.hang(ctx, p.pid, what)
        android.os.Process.killProcess(p.pid)
      }
    } catch (e: Throwable) {
    }
  }

  private fun <T> call(ctx: Context, code: Int, timeoutMs: Long, write: (Parcel) -> Unit, read: (Parcel) -> T): T {
    val b = await(ctx, 15_000L) ?: throw Err("engine_unavailable", "AI 엔진을 켜지 못했어요. ${lastError}".trim())
    val fut = pool.submit<T> {
      val data = Parcel.obtain()
      val reply = Parcel.obtain()
      try {
        data.writeInterfaceToken(DESC)
        write(data)
        if (!b.transact(code, data, reply, 0)) throw Err("engine_failed", "AI 엔진이 이 일을 모르는 버전이에요.")
        val st = reply.readInt()
        val msg = reply.readString() ?: ""
        if (st != OK) throw Err(codeName(st), msg)
        read(reply)
      } finally {
        data.recycle()
        reply.recycle()
      }
    }
    try {
      // 느린 휴대폰: 엔진이 멈춘 적이 있으면 더 오래 기다려요(최대 3배).
      return fut.get(timeoutMs * Guard.slow(ctx), TimeUnit.MILLISECONDS)
    } catch (e: TimeoutException) {
      fut.cancel(true)
      killEngine(ctx, "code=$code")
      forgetBinder(b)
      throw Err("engine_hang", "AI 엔진이 너무 오래 걸려서 다시 켜요.")
    } catch (e: ExecutionException) {
      val c = e.cause
      if (c is Err) throw c
      if (c is android.os.DeadObjectException) {
        // 엔진 프로세스가 일하다 꺼졌어요. 안드로이드가 엔진을 다시 띄워요.
        forgetBinder(b)
        throw Err("engine_died", "AI 엔진이 멈춰서 다시 켜요.")
      }
      if (c is RemoteException) throw Err("engine_failed", c.toString())
      throw Err("engine_failed", c?.toString() ?: e.toString())
    } catch (e: InterruptedException) {
      fut.cancel(true)
      throw Err("engine_failed", "기다리다 멈췄어요.")
    }
  }

  // 엔진이 꺼져서 다시 켜졌을 때는 한 번 더 해 봐요(그때는 엔진이 다른 방식을 써요).
  private fun <T> again(block: () -> T): T = try {
    block()
  } catch (e: Err) {
    if (e.code != "engine_died") throw e
    block()
  }

  private fun oneway(ctx: Context, code: Int) {
    val b = synchronized(lock) { binder } ?: return
    val data = Parcel.obtain()
    try {
      data.writeInterfaceToken(DESC)
      b.transact(code, data, null, FLAG_ONEWAY)
    } catch (e: Throwable) {
    } finally {
      data.recycle()
    }
  }

  // ── 일 맡기기 ────────────────────────────────────────────────────────────────
  // bg: 항상 살펴보기가 부를 때 true(엔진이 낮은 우선순위로 해요)

  // 기다리는 시간: 처음 한 번은 모델 올리기(수 초)와 자체 점검까지 해서, 느린 휴대폰에서는 1분이 넘을 수 있어요.
  fun embedRgb(ctx: Context, size: Int, rgb: ByteArray, bg: Boolean): FloatArray =
    call(ctx, EMBED_RGB, 180_000L, { p ->
      p.writeInt(if (bg) 1 else 0)
      p.writeInt(size)
      p.writeByteArray(rgb)
    }) { r -> r.createFloatArray() ?: throw Err("engine_failed", "빈 결과") }

  fun embedUri(ctx: Context, uri: String, rect: FloatArray?): FloatArray = again {
    val path = local(ctx, uri)
    call(ctx, EMBED_URI, 240_000L, { p ->
      p.writeInt(0)
      p.writeString(path)
      if (rect != null && rect.size == 4) {
        p.writeInt(1)
        p.writeFloatArray(rect)
      } else {
        p.writeInt(0)
      }
    }) { r -> r.createFloatArray() ?: throw Err("engine_failed", "빈 결과") }
  }

  fun readTextFile(ctx: Context, path: String, bg: Boolean): List<String> =
    call(ctx, TEXT_FILE, 120_000L, { p ->
      p.writeInt(if (bg) 1 else 0)
      p.writeString(path)
    }) { r -> r.createStringArrayList() ?: emptyList<String>() }

  fun readTextUri(ctx: Context, uri: String): List<String> = again {
    val path = local(ctx, uri)
    call(ctx, TEXT_URI, 120_000L, { p ->
      p.writeInt(0)
      p.writeString(path)
    }) { r -> r.createStringArrayList() ?: emptyList<String>() }
  }

  fun ping(ctx: Context): Int = call(ctx, PING, 10_000L, {}) { r -> r.readInt() }

  class Check(val ok: Boolean, val ms: Long, val cos: Double, val error: String)

  // 이 휴대폰에서 AI 엔진 점검: 정해진 무늬 사진을 엔진에 넣어 보고, 모델을 만든 컴퓨터 값과 비교해요.
  // 사진이나 화면은 쓰지 않아요. 앱(설치 뒤 한 번)과 항상 살펴보기(켜질 때)가 불러요.
  fun selfCheck(ctx: Context, bg: Boolean): Check {
    val spec = Detector.specOf(Store.dir(ctx)) ?: return Check(false, 0, Double.NaN, "no_model: AI 모델이 아직 없어요.")
    val t0 = SystemClock.elapsedRealtime()
    return try {
      val e = embedRgb(ctx, spec.size, Detector.testPattern(spec.size), bg)
      val ms = SystemClock.elapsedRealtime() - t0
      val ref = spec.check
      var cos = Double.NaN
      if (ref != null && ref.size == e.size) {
        var d = 0.0
        var n = 0.0
        for (i in e.indices) { d += e[i].toDouble() * ref[i].toDouble(); n += ref[i].toDouble() * ref[i].toDouble() }
        cos = d / Math.sqrt(n).coerceAtLeast(1e-12)
      }
      val good = cos.isNaN() || cos >= 0.98
      Check(good, ms, cos, if (good) "" else "check: 계산 결과가 달라요(cos=$cos)")
    } catch (x: Err) {
      Check(false, SystemClock.elapsedRealtime() - t0, Double.NaN, "${x.code}: ${x.message ?: ""}")
    }
  }

  fun reset(ctx: Context) {
    Guard.reset(ctx)
    try { call(ctx, RESET, 15_000L, {}) { _ -> Unit } } catch (e: Throwable) {}
  }

  // 미리 모델을 메모리에 올려 둬요(항상 살펴보기가 켜질 때). 답을 기다리지 않아요.
  fun warm(ctx: Context) {
    bind(ctx)
    pool.execute {
      if (await(ctx, 15_000L) != null) oneway(ctx, WARM)
    }
  }

  fun forget(ctx: Context) {
    oneway(ctx, FORGET)
    clearLocal(ctx)
  }

  // ── 사진 파일 건네기 ──────────────────────────────────────────────────────────
  // 엔진은 같은 앱이라 앱 폴더의 파일을 읽을 수 있어요. content:// 주소는 앱 폴더로 한 번 복사해서 넘겨요
  // (복사는 사진을 풀지 않아서 안전해요).
  private val localLock = Any()
  private var localUri: String? = null
  private var localPath: String? = null

  private fun local(ctx: Context, uri: String): String {
    val u = Uri.parse(uri)
    if (u.scheme == null || u.scheme == "file") return u.path ?: uri
    synchronized(localLock) {
      val have = localPath
      if (uri == localUri && have != null && File(have).exists()) return have
      clearLocalLocked(ctx)
      val dir = File(ctx.getCacheDir(), "engine-in").apply { mkdirs() }
      val f = File(dir, "in-" + Integer.toHexString(uri.hashCode()) + "-" + SystemClock.elapsedRealtime())
      val input = ctx.getContentResolver().openInputStream(u) ?: throw Err("bad_input", "파일을 열 수 없어요.")
      input.use { i -> f.outputStream().use { o -> i.copyTo(o) } }
      localUri = uri
      localPath = f.absolutePath
      return f.absolutePath
    }
  }

  private fun clearLocalLocked(ctx: Context) {
    localUri = null
    localPath = null
    try { File(ctx.getCacheDir(), "engine-in").listFiles()?.forEach { it.delete() } } catch (e: Throwable) {}
  }

  private fun clearLocal(ctx: Context) = synchronized(localLock) { clearLocalLocked(ctx) }
}
