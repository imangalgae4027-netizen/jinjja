package com.jinjja.nat

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

// 백본 사양(model.json): 앱이 manifest.json의 backbone 부분을 그대로 써 둬요.
// check: 정해진 무늬 사진을 넣었을 때 나와야 하는 요약값(모델을 만든 컴퓨터에서 계산). 휴대폰에서 엔진이 제대로 도는지 볼 때 써요.
class Spec(val input: String, val output: String, val size: Int, val mean: FloatArray, val std: FloatArray, val dim: Int, val check: FloatArray?)

// 판정 머리(head.json): 앱의 src/core/head.ts toNative() 형식
// thrLow 아래: 'AI 흔적 적어요', thrLow~thrSus: '판단이 어려워요', thrSus~thrAi: 'AI 의심', thrAi 이상: 'AI 같아요'
class Head(val version: String, val dim: Int, val w: FloatArray, val b: Double, val t: Double, val thrLow: Double, val thrSus: Double, val thrAi: Double,
           // 영상용 기준값(한 영상의 장면 여러 개를 모아 판단할 때). 예전 모델에는 없어서 보통 기준값과 같아요.
           val thrLowV: Double = thrLow, val thrSusV: Double = thrSus, val thrAiV: Double = thrAi,
           // 영상 머리: AI 영상 장면으로 따로 배운 판정(예전 모델에는 없어요). 없으면 이 머리(사진 머리)를 써요.
           val video: Head? = null) {
  // 장면을 여러 개 모았으면(video) 영상용 기준값을 써요.
  fun low(video: Boolean) = if (video) thrLowV else thrLow
  fun sus(video: Boolean) = if (video) thrSusV else thrSus
  fun ai(video: Boolean) = if (video) thrAiV else thrAi

  fun score(p: Double, video: Boolean): Int = scoreWith(p, sus(video))

  fun prob(e: FloatArray): Double {
    var z = b
    for (i in 0 until dim) z += w[i].toDouble() * e[i].toDouble()
    z /= t
    return if (z >= 0) 1.0 / (1.0 + exp(-z)) else exp(z) / (1.0 + exp(z))
  }

  // 화면 점수(0~100): sus 기준이 60점 (앱의 displayScore와 같아요)
  fun score(p: Double): Int = scoreWith(p, thrSus)

  private fun scoreWith(p: Double, sus: Double): Int {
    val x = min(1.0, max(0.0, p))
    val v = if (x < sus) 60.0 * x / sus else 60.0 + 40.0 * (x - sus) / (1.0 - sus)
    return Math.round(min(100.0, max(0.0, v))).toInt()
  }

  companion object {
    fun parse(j: JSONObject): Head? {
      if (j.optInt("format") != 1) return null
      val dim = j.optInt("dim")
      val arr = j.optJSONArray("w") ?: return null
      if (dim <= 0 || arr.length() != dim) return null
      val w = FloatArray(dim) { arr.getDouble(it).toFloat() }
      val t = j.optDouble("T", 1.0)
      val sus = j.optDouble("thrSus", 0.6)
      val ai = j.optDouble("thrAi", 0.85)
      if (t <= 0 || !(sus > 0 && sus < ai && ai < 1)) return null
      // 예전 판정 머리에는 thrLow가 없어요. 그때는 확률 0.5(반반)와 sus 중 낮은 쪽을 써요.
      val low0 = j.optDouble("thrLow", Double.NaN)
      val low = if (!low0.isNaN() && low0 > 0 && low0 < sus) low0 else min(0.5, sus * 0.8)
      // 영상용 기준값(있을 때만). 이상하면 보통 기준값을 써요.
      val vs = j.optDouble("thrSusV", Double.NaN)
      val va = j.optDouble("thrAiV", Double.NaN)
      val video = !vs.isNaN() && !va.isNaN() && vs > 0 && vs < va && va < 1
      val vl0 = j.optDouble("thrLowV", Double.NaN)
      val vl = if (video && !vl0.isNaN() && vl0 > 0 && vl0 < vs) vl0 else if (video) min(low, vs * 0.8) else low
      // 영상 머리(있을 때만, 같은 크기여야 해요). 이상하면 없는 것으로 봐요.
      val vj = j.optJSONObject("video")
      val vh = if (vj != null) (try { parse(vj) } catch (e: Exception) { null })?.takeIf { it.dim == dim } else null
      return if (video) Head(j.optString("version"), dim, w, j.optDouble("b", 0.0), t, low, sus, ai, vl, vs, va, vh)
      else Head(j.optString("version"), dim, w, j.optDouble("b", 0.0), t, low, sus, ai, video = vh)
    }
  }
}

// 폰 안 AI 모델(ONNX Runtime). AI 엔진 프로세스(:engine)에서만 모델을 메모리에 올려요.
// 앱 화면·항상 살펴보기 프로세스는 이 객체의 '사진 준비(prepRgb)'와 '사양·판정 머리 읽기'만 써요(모델은 안 올려요).
object Detector {
  private val lock = Any()
  // 계산(embed)은 읽기 잠금, 모델 바꾸기(ensure·close)는 쓰기 잠금: 돌고 있는 계산 중에 모델을 닫지 않아요.
  private val rw = java.util.concurrent.locks.ReentrantReadWriteLock()
  private var env: OrtEnvironment? = null
  private var session: OrtSession? = null
  private var spec: Spec? = null
  private var modelStamp = 0L
  private var modelCfg = -1
  private var failKey = ""
  @Volatile var lastError = ""
    private set
  private var head: Head? = null
  private var headStamp = 0L
  private var specCache: Spec? = null
  private var specStamp = 0L

  fun ready(): Boolean = synchronized(lock) { session != null && spec != null }

  fun dim(): Int = synchronized(lock) { spec?.dim ?: 0 }

  private fun readSpec(specFile: File): Spec {
    val j = JSONObject(specFile.readText())
    val mean = j.getJSONArray("mean")
    val std = j.getJSONArray("std")
    val dim = j.getInt("dim")
    // 예전 모델에는 check가 없어요. 그때는 숫자가 정상인지(비어 있지 않은지)만 봐요.
    val check = j.optJSONObject("check")?.let { c ->
      val a = c.optJSONArray("embed")
      if (c.optInt("pattern") != 1 || a == null || a.length() != dim) null
      else FloatArray(dim) { a.getDouble(it).toFloat() }
    }
    val size = j.getInt("size")
    if (size < 16 || size > 1024 || dim <= 0) throw IllegalArgumentException("모델 사양이 이상해요(size=$size, dim=$dim).")
    return Spec(
      j.getString("input"), j.getString("output"), size,
      FloatArray(3) { mean.getDouble(it).toFloat() }, FloatArray(3) { std.getDouble(it).toFloat() }, dim, check,
    )
  }

  // 사양(model.json)만 읽어요. 파일이 바뀌면 다시 읽어요. 없거나 깨졌으면 null
  fun specOf(dir: File): Spec? = synchronized(lock) {
    val f = File(dir, "model.json")
    val st = Store.stamp(f)
    if (st == 0L) {
      specCache = null
      specStamp = 0L
    } else if (st != specStamp) {
      specCache = try { readSpec(f) } catch (e: Throwable) { lastError = e.toString(); null }
      specStamp = st
    }
    specCache
  }

  // 모델 파일이 제대로 있는지만 가볍게 봐요(큰 모델을 메모리에 올리지 않아요).
  fun check(dir: File): Int {
    val model = File(dir, "model.onnx")
    if (!model.exists() || model.length() < 1_000_000L) return 0
    return specOf(dir)?.dim ?: 0
  }

  // 방식(cfg)마다 엔진 설정이 달라요. 어떤 휴대폰에서 한 방식이 꺼지면 다음 방식을 써요.
  //  0: 가장 빠른 기본 설정  1: 최적화 줄이고 미리 포장·메모리 풀 끄기  2: 최적화 없이 가장 단순하게
  // AI 계산에 쓰는 CPU 코어 수. 코어가 8개 넘는 휴대폰은 4개, 6개면 3개, 4개면 2개를 써서 빨리 끝내고 쉬어요
  // (영상 재생은 따로 있는 영상 칩이 해서 느려지지 않아요). 가장 조심스러운 방식(cfg 2)은 1개만 써요.
  fun threads(cfg: Int = 0): Int {
    if (cfg >= 2) return 1
    val n = try { Runtime.getRuntime().availableProcessors() } catch (e: Throwable) { 1 }
    return when {
      n >= 8 -> 4
      n >= 6 -> 3
      n >= 4 -> 2
      else -> 1
    }
  }

  private fun options(cfg: Int): OrtSession.SessionOptions {
    val opts = OrtSession.SessionOptions()
    opts.setIntraOpNumThreads(threads(cfg))
    opts.setInterOpNumThreads(1)
    // 일이 끝난 뒤 코어를 붙잡고 기다리지(spin) 않게 해요.
    try { opts.addConfigEntry("session.intra_op.allow_spinning", "0") } catch (ex: Exception) {}
    try { opts.addConfigEntry("session.inter_op.allow_spinning", "0") } catch (ex: Exception) {}
    when (cfg) {
      0 -> opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
      1 -> {
        opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.BASIC_OPT)
        try { opts.addConfigEntry("session.disable_prepacking", "1") } catch (ex: Exception) {}
        try { opts.setCPUArenaAllocator(false) } catch (ex: Exception) {}
        try { opts.setMemoryPatternOptimization(false) } catch (ex: Exception) {}
      }
      else -> {
        opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.NO_OPT)
        try { opts.addConfigEntry("session.disable_prepacking", "1") } catch (ex: Exception) {}
        try { opts.setCPUArenaAllocator(false) } catch (ex: Exception) {}
        try { opts.setMemoryPatternOptimization(false) } catch (ex: Exception) {}
      }
    }
    return opts
  }

  // 모델을 메모리에 올리고 자체 점검까지 해요. 준비되면 true. 예외를 밖으로 던지지 않아요.
  // onStep: 지금 하는 일('load', 'selftest')을 꺼짐 보호막에 알려요.
  fun ensure(dir: File, cfg: Int, onStep: (String) -> Unit = {}): Boolean {
    val model = File(dir, "model.onnx")
    val specFile = File(dir, "model.json")
    if (!model.exists() || !specFile.exists()) {
      close()
      lastError = "AI 모델이 아직 없어요."
      return false
    }
    val st = Store.stamp(model) * 7 + Store.stamp(specFile)
    val key = "$st/$cfg"
    synchronized(lock) {
      if (session != null && st == modelStamp && cfg == modelCfg) return true
      if (session == null && key == failKey) return false // 같은 파일·같은 방식으로 또 실패하지 않게
    }
    rw.writeLock().lock()
    try {
      synchronized(lock) {
        if (session != null && st == modelStamp && cfg == modelCfg) return true
        closeLocked()
      }
      var sess: OrtSession? = null
      return try {
        val s = readSpec(specFile)
        val e = OrtEnvironment.getEnvironment()
        onStep("load")
        sess = options(cfg).use { opts -> e.createSession(model.absolutePath, opts) }
        onStep("selftest")
        val bad = selfTest(e, sess, s)
        if (bad != null) throw IllegalStateException("자체 점검 실패: $bad")
        synchronized(lock) {
          session = sess
          env = e
          spec = s
          modelStamp = st
          modelCfg = cfg
          failKey = ""
        }
        lastError = ""
        true
      } catch (t: Throwable) {
        try { sess?.close() } catch (x: Throwable) {}
        synchronized(lock) { failKey = key }
        lastError = t.toString().take(500)
        false
      }
    } finally {
      rw.writeLock().unlock()
    }
  }

  // 사용자가 '다시 해 보기'를 누르면 같은 파일로 실패했던 기억도 지워요.
  fun clearFail() = synchronized(lock) { failKey = "" }

  fun close() {
    rw.writeLock().lock()
    try { synchronized(lock) { closeLocked() } } finally { rw.writeLock().unlock() }
  }

  fun head(dir: File, dim: Int): Head? = synchronized(lock) {
    val f = File(dir, "head.json")
    val st = Store.stamp(f)
    if (st == 0L) {
      head = null
      headStamp = 0L
    } else if (st != headStamp) {
      head = try { Head.parse(JSONObject(f.readText())) } catch (e: Throwable) { null }
      headStamp = st
    }
    head?.takeIf { dim <= 0 || it.dim == dim }
  }

  // 쓰기 잠금과 lock을 잡은 채로 불러요.
  private fun closeLocked() {
    try { session?.close() } catch (ex: Throwable) {}
    session = null
    spec = null
    modelStamp = 0L
    modelCfg = -1
  }

  // 정해진 무늬(무늬 1): 빨강·초록·파랑 판마다 (x·7 + y·13 + c·29) mod 256
  // 모델을 만드는 컴퓨터(learn/jinjja_learn/check.py)와 똑같이 만들어요.
  fun testPattern(size: Int): ByteArray {
    val plane = size * size
    return ByteArray(3 * plane) { i ->
      val c = i / plane
      val p = i % plane
      val y = p / size
      val x = p % size
      ((x * 7 + y * 13 + c * 29) and 0xff).toByte()
    }
  }

  private fun run(e: OrtEnvironment, sess: OrtSession, s: Spec, rgb: ByteArray): FloatArray {
    val input = normalize(rgb, s)
    val tensor = OnnxTensor.createTensor(e, FloatBuffer.wrap(input), longArrayOf(1, 3, s.size.toLong(), s.size.toLong()))
    try {
      sess.run(mapOf(s.input to tensor)).use { res ->
        @Suppress("UNCHECKED_CAST")
        val out = (res.get(0).value as Array<FloatArray>)[0]
        return out.copyOf()
      }
    } finally {
      tensor.close()
    }
  }

  // 휴대폰의 계산 결과가 모델을 만든 컴퓨터와 같은지 봐요. 괜찮으면 null, 아니면 이유
  private fun selfTest(e: OrtEnvironment, sess: OrtSession, s: Spec): String? {
    val out = run(e, sess, s, testPattern(s.size))
    if (out.size != s.dim) return "dim=${out.size}"
    var n = 0.0
    for (v in out) {
      if (v.isNaN() || v.isInfinite()) return "nan"
      n += v.toDouble() * v.toDouble()
    }
    if (n < 1e-12) return "zero"
    val ref = s.check ?: return null
    var dot = 0.0
    var rn = 0.0
    for (i in out.indices) {
      dot += out[i].toDouble() * ref[i].toDouble()
      rn += ref[i].toDouble() * ref[i].toDouble()
    }
    val cos = dot / (sqrt(n) * sqrt(rn).coerceAtLeast(1e-12))
    return if (cos >= 0.98) null else "cos=" + String.format(java.util.Locale.US, "%.3f", cos)
  }

  // 준비된 사진(prepRgb 결과) → 길이 1로 맞춘 요약값
  fun embedRgb(rgb: ByteArray, size: Int): FloatArray {
    rw.readLock().lock()
    try {
      val (s, sess, e) = synchronized(lock) { Triple(spec, session, env) }
      if (s == null || sess == null || e == null) throw IllegalStateException("AI 모델이 아직 준비되지 않았어요.")
      if (size != s.size || rgb.size != 3 * s.size * s.size) throw IllegalArgumentException("사진 크기가 모델과 달라요.")
      val out = run(e, sess, s, rgb)
      var n = 0.0
      for (v in out) n += v.toDouble() * v.toDouble()
      val norm = sqrt(n).takeIf { it > 0 && !it.isNaN() } ?: 1.0
      return FloatArray(out.size) { (out[it] / norm).toFloat() }
    } finally {
      rw.readLock().unlock()
    }
  }

  fun normalize(rgb: ByteArray, s: Spec): FloatArray {
    val plane = s.size * s.size
    val out = FloatArray(3 * plane)
    for (c in 0 until 3) {
      val m = s.mean[c].toDouble()
      val d = s.std[c].toDouble()
      val o = c * plane
      for (i in 0 until plane) out[o + i] = (((rgb[o + i].toInt() and 0xff) / 255.0 - m) / d).toFloat()
    }
    return out
  }

  // ARGB 픽셀 → 모델 입력 크기의 사진(빨강·초록·파랑 판, 0~255). rect는 비율(x, y, w, h), 없으면 전체
  // src/core/prep.ts와 같은 순서: 영역 → 가운데 정사각형 → 상자 평균 k배 → 쌍선형 → 반올림
  fun prepRgb(px: IntArray, width: Int, height: Int, size: Int, rect: FloatArray?): ByteArray {
    var rx = 0
    var ry = 0
    var rw = width
    var rh = height
    if (rect != null && rect.size == 4) {
      rx = min(width - 1, max(0, Math.round(rect[0] * width)))
      ry = min(height - 1, max(0, Math.round(rect[1] * height)))
      rw = max(1, min(width - rx, Math.round(rect[2] * width)))
      rh = max(1, min(height - ry, Math.round(rect[3] * height)))
    }
    val side = min(rw, rh)
    val x0 = rx + (rw - side) / 2
    val y0 = ry + (rh - side) / 2
    val k = max(1, side / size)
    val m = max(1, side / k)
    val red = DoubleArray(m * m * 3)
    val inv = 1.0 / (k * k)
    for (i in 0 until m) {
      for (j in 0 until m) {
        var sr = 0.0
        var sg = 0.0
        var sb = 0.0
        for (dy in 0 until k) {
          var p = (y0 + i * k + dy) * width + (x0 + j * k)
          for (dx in 0 until k) {
            val c = px[p++]
            sr += (c shr 16 and 0xff)
            sg += (c shr 8 and 0xff)
            sb += (c and 0xff)
          }
        }
        val o = (i * m + j) * 3
        red[o] = sr * inv
        red[o + 1] = sg * inv
        red[o + 2] = sb * inv
      }
    }
    val out = ByteArray(3 * size * size)
    val scale = m.toDouble() / size
    val plane = size * size
    for (oy in 0 until size) {
      val sy = min((m - 1).toDouble(), max(0.0, (oy + 0.5) * scale - 0.5))
      val y1 = floor(sy).toInt()
      val y2 = min(y1 + 1, m - 1)
      val fy = sy - y1
      for (ox in 0 until size) {
        val sx = min((m - 1).toDouble(), max(0.0, (ox + 0.5) * scale - 0.5))
        val x1 = floor(sx).toInt()
        val x2 = min(x1 + 1, m - 1)
        val fx = sx - x1
        for (c in 0 until 3) {
          val a = red[(y1 * m + x1) * 3 + c]
          val b = red[(y1 * m + x2) * 3 + c]
          val d = red[(y2 * m + x1) * 3 + c]
          val e = red[(y2 * m + x2) * 3 + c]
          val v = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy
          out[c * plane + oy * size + ox] = Math.round(v).toInt().coerceIn(0, 255).toByte()
        }
      }
    }
    return out
  }

  fun b64(e: FloatArray): String {
    val bb = ByteBuffer.allocate(e.size * 4).order(ByteOrder.LITTLE_ENDIAN)
    for (v in e) bb.putFloat(v)
    return Base64.encodeToString(bb.array(), Base64.NO_WRAP)
  }
}
