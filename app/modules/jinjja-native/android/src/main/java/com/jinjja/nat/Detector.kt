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
class Spec(val input: String, val output: String, val size: Int, val mean: FloatArray, val std: FloatArray, val dim: Int)

// 판정 머리(head.json): 앱의 src/core/head.ts toNative() 형식
// thrLow 아래: 'AI 흔적 적어요', thrLow~thrSus: '판단이 어려워요', thrSus~thrAi: 'AI 의심', thrAi 이상: 'AI 같아요'
class Head(val version: String, val dim: Int, val w: FloatArray, val b: Double, val t: Double, val thrLow: Double, val thrSus: Double, val thrAi: Double) {
  fun prob(e: FloatArray): Double {
    var z = b
    for (i in 0 until dim) z += w[i].toDouble() * e[i].toDouble()
    z /= t
    return if (z >= 0) 1.0 / (1.0 + exp(-z)) else exp(z) / (1.0 + exp(z))
  }

  // 화면 점수(0~100): sus 기준이 60점 (앱의 displayScore와 같아요)
  fun score(p: Double): Int {
    val x = min(1.0, max(0.0, p))
    val v = if (x < thrSus) 60.0 * x / thrSus else 60.0 + 40.0 * (x - thrSus) / (1.0 - thrSus)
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
      return Head(j.optString("version"), dim, w, j.optDouble("b", 0.0), t, low, sus, ai)
    }
  }
}

object Detector {
  private val lock = Any()
  // 계산(embed)은 읽기 잠금, 모델 바꾸기(ensure·close)는 쓰기 잠금: 돌고 있는 계산 중에 모델을 닫지 않아요.
  private val rw = java.util.concurrent.locks.ReentrantReadWriteLock()
  private var env: OrtEnvironment? = null
  private var session: OrtSession? = null
  private var spec: Spec? = null
  private var modelStamp = 0L
  private var failStamp = 0L
  @Volatile var lastError = ""
    private set
  private var head: Head? = null
  private var headStamp = 0L

  fun ready(): Boolean = synchronized(lock) { session != null && spec != null }

  fun dim(): Int = synchronized(lock) { spec?.dim ?: 0 }

  private fun readSpec(specFile: File): Spec {
    val j = JSONObject(specFile.readText())
    val mean = j.getJSONArray("mean")
    val std = j.getJSONArray("std")
    return Spec(
      j.getString("input"), j.getString("output"), j.getInt("size"),
      FloatArray(3) { mean.getDouble(it).toFloat() }, FloatArray(3) { std.getDouble(it).toFloat() }, j.getInt("dim"),
    )
  }

  // 모델 파일이 제대로 있는지만 가볍게 봐요(큰 모델을 메모리에 올리지 않아요). 앱이 켜질 때 써요.
  fun check(dir: File): Int {
    val model = File(dir, "model.onnx")
    val specFile = File(dir, "model.json")
    if (!model.exists() || !specFile.exists() || model.length() < 1_000_000L) return 0
    return try { readSpec(specFile).dim } catch (e: Throwable) { lastError = e.toString(); 0 }
  }

  // 모델 파일이 바뀌었으면 다시 읽어요. 준비되면 true. 실패해도 앱이 꺼지지 않게 예외를 밖으로 던지지 않아요.
  fun ensure(dir: File, force: Boolean = false): Boolean {
    val model = File(dir, "model.onnx")
    val specFile = File(dir, "model.json")
    if (!model.exists() || !specFile.exists()) {
      rw.writeLock().lock()
      try { synchronized(lock) { closeLocked() } } finally { rw.writeLock().unlock() }
      return false
    }
    val st = Store.stamp(model) * 7 + Store.stamp(specFile)
    synchronized(lock) {
      if (!force && session != null && st == modelStamp) return true
      if (!force && session == null && st == failStamp) return false // 같은 파일로 또 실패하지 않게
    }
    rw.writeLock().lock()
    try {
      synchronized(lock) {
        if (!force && session != null && st == modelStamp) return true
        closeLocked()
      }
      return try {
        val s = readSpec(specFile)
        val e = OrtEnvironment.getEnvironment()
        val opts = OrtSession.SessionOptions()
        // 한 개의 코어만 써요. 항상 살펴보기가 유튜브 같은 앱을 느리게 하지 않게(낮은 우선순위 스레드에서 돌아요).
        opts.setIntraOpNumThreads(1)
        opts.setInterOpNumThreads(1)
        // 일이 끝난 뒤 코어를 붙잡고 기다리지(spin) 않게 해요.
        try { opts.addConfigEntry("session.intra_op.allow_spinning", "0") } catch (ex: Exception) {}
        try { opts.addConfigEntry("session.inter_op.allow_spinning", "0") } catch (ex: Exception) {}
        opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
        val sess = e.createSession(model.absolutePath, opts)
        synchronized(lock) {
          session = sess
          env = e
          spec = s
          modelStamp = st
          failStamp = 0L
        }
        lastError = ""
        true
      } catch (t: Throwable) {
        synchronized(lock) { failStamp = st }
        lastError = t.toString()
        false
      }
    } finally {
      rw.writeLock().unlock()
    }
  }

  fun head(dir: File): Head? = synchronized(lock) {
    val f = File(dir, "head.json")
    val st = Store.stamp(f)
    if (st == 0L) {
      head = null
      headStamp = 0L
    } else if (st != headStamp) {
      head = try { Head.parse(JSONObject(f.readText())) } catch (e: Throwable) { null }
      headStamp = st
    }
    head?.takeIf { it.dim == (spec?.dim ?: it.dim) }
  }

  // 쓰기 잠금과 lock을 잡은 채로 불러요.
  private fun closeLocked() {
    try { session?.close() } catch (ex: Throwable) {}
    session = null
    spec = null
    modelStamp = 0L
  }

  // ARGB 픽셀 → 길이 1로 맞춘 요약값. rect는 비율(x, y, w, h), 없으면 전체
  fun embed(px: IntArray, width: Int, height: Int, rect: FloatArray?): FloatArray {
    rw.readLock().lock()
    try {
      val (s, sess, e) = synchronized(lock) { Triple(spec, session, env) }
      if (s == null || sess == null || e == null) throw IllegalStateException("AI 모델이 아직 준비되지 않았어요.")
      val input = prep(px, width, height, s, rect)
      val tensor = OnnxTensor.createTensor(e, FloatBuffer.wrap(input), longArrayOf(1, 3, s.size.toLong(), s.size.toLong()))
      try {
        sess.run(mapOf(s.input to tensor)).use { res ->
          @Suppress("UNCHECKED_CAST")
          val out = (res.get(0).value as Array<FloatArray>)[0]
          var n = 0.0
          for (v in out) n += v.toDouble() * v.toDouble()
          val norm = sqrt(n).takeIf { it > 0 } ?: 1.0
          return FloatArray(out.size) { (out[it] / norm).toFloat() }
        }
      } finally {
        tensor.close()
      }
    } finally {
      rw.readLock().unlock()
    }
  }

  // src/core/prep.ts와 같은 순서: 영역 → 가운데 정사각형 → 상자 평균 k배 → 쌍선형 → 정규화(CHW)
  fun prep(px: IntArray, width: Int, height: Int, s: Spec, rect: FloatArray?): FloatArray {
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
    val size = s.size
    val k = max(1, side / size)
    val m = side / k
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
    val out = FloatArray(3 * size * size)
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
          out[c * plane + oy * size + ox] = ((v / 255.0 - s.mean[c]) / s.std[c]).toFloat()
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
