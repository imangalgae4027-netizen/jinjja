package com.jinjja.nat

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.util.concurrent.TimeUnit
import kotlin.math.max

// 사진 파일 열기(회전 정보 반영, 너무 크면 줄여서)
object Decode {
  private fun open(ctx: Context, uri: Uri): InputStream =
    if (uri.scheme == null || uri.scheme == "file") FileInputStream(File(uri.path ?: throw IllegalArgumentException("파일 경로가 없어요.")))
    else ctx.contentResolver.openInputStream(uri) ?: throw IllegalArgumentException("파일을 열 수 없어요.")

  fun load(ctx: Context, uriString: String, maxSide: Int = 2048): Bitmap {
    val uri = Uri.parse(uriString)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    open(ctx, uri).use { BitmapFactory.decodeStream(it, null, bounds) }
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw IllegalArgumentException("사진을 읽을 수 없어요.")
    // 긴 변이 maxSide 이하가 되도록 2배씩 줄여서 풀어요(큰 사진도 메모리를 적게 써요).
    var sample = 1
    while (max(bounds.outWidth, bounds.outHeight) / sample > maxSide) sample *= 2
    val opts = BitmapFactory.Options().apply {
      inSampleSize = sample
      inPreferredConfig = Bitmap.Config.ARGB_8888
    }
    var bmp = open(ctx, uri).use { BitmapFactory.decodeStream(it, null, opts) } ?: throw IllegalArgumentException("사진을 읽을 수 없어요.")
    val orientation = try {
      open(ctx, uri).use { ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL) }
    } catch (e: Exception) {
      ExifInterface.ORIENTATION_NORMAL
    }
    val m = Matrix()
    when (orientation) {
      ExifInterface.ORIENTATION_ROTATE_90 -> m.postRotate(90f)
      ExifInterface.ORIENTATION_ROTATE_180 -> m.postRotate(180f)
      ExifInterface.ORIENTATION_ROTATE_270 -> m.postRotate(270f)
      ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> m.postScale(-1f, 1f)
      ExifInterface.ORIENTATION_FLIP_VERTICAL -> m.postScale(1f, -1f)
      ExifInterface.ORIENTATION_TRANSPOSE -> { m.postRotate(90f); m.postScale(-1f, 1f) }
      ExifInterface.ORIENTATION_TRANSVERSE -> { m.postRotate(270f); m.postScale(-1f, 1f) }
    }
    if (!m.isIdentity) {
      val rotated = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
      if (rotated != bmp) bmp.recycle()
      bmp = rotated
    }
    return bmp
  }

  fun pixels(bmp: Bitmap): IntArray {
    val px = IntArray(bmp.width * bmp.height)
    bmp.getPixels(px, 0, bmp.width, 0, 0, bmp.width, bmp.height)
    return px
  }

  // 같은 사진을 조각마다 다시 풀지 않게, 마지막으로 푼 사진 한 장을 기억해요.
  private val cacheLock = Any()
  private var cacheUri: String? = null
  private var cachePx: IntArray? = null
  private var cacheW = 0
  private var cacheH = 0

  fun pixelsOf(ctx: Context, uriString: String, maxSide: Int = 2048): Triple<IntArray, Int, Int> = synchronized(cacheLock) {
    val px = cachePx
    if (uriString == cacheUri && px != null) return@synchronized Triple(px, cacheW, cacheH)
    cacheUri = null
    cachePx = null
    val bmp = load(ctx, uriString, maxSide)
    try {
      val p = pixels(bmp)
      cacheUri = uriString
      cachePx = p
      cacheW = bmp.width
      cacheH = bmp.height
      Triple(p, bmp.width, bmp.height)
    } finally {
      bmp.recycle()
    }
  }

  fun forget() = synchronized(cacheLock) {
    cacheUri = null
    cachePx = null
  }

  // 같은 크기면 지난번 배열을 다시 써요(몇 초마다 큰 배열을 새로 만들지 않게).
  fun pixelsInto(bmp: Bitmap, buf: IntArray?): IntArray {
    val n = bmp.width * bmp.height
    val px = if (buf != null && buf.size == n) buf else IntArray(n)
    bmp.getPixels(px, 0, bmp.width, 0, 0, bmp.width, bmp.height)
    return px
  }
}

// 화면 글자 읽기: 구글 ML Kit 한국어(영어도 함께 읽어요). 휴대폰 안에서만 돌아요. AI 엔진 프로세스(:engine)에서 써요.
object TextReader {
  private val client by lazy { TextRecognition.getClient(KoreanTextRecognizerOptions.Builder().build()) }

  // 너무 큰 사진은 줄여서 읽어요(큰 사진은 느리고 메모리를 많이 써요). 글자를 읽기에는 1600픽셀이면 충분해요.
  private fun shrink(src: Bitmap, maxSide: Int): Bitmap {
    val w = src.getWidth()
    val h = src.getHeight()
    val big = max(w, h)
    if (big <= maxSide) return src
    val f = maxSide.toDouble() / big
    return Bitmap.createScaledBitmap(src, max(1, (w * f).toInt()), max(1, (h * f).toInt()), true)
  }

  // 메인 스레드에서 부르면 안 돼요(기다리는 함수라서).
  // 넘긴 사진은 이 함수가 끝난 뒤에도 지우지(recycle) 마세요. 시간이 넘어 먼저 돌아와도 ML Kit는 그 사진을 계속 읽고 있을 수 있어요.
  fun lines(src: Bitmap, maxSide: Int = 1600, timeoutSec: Long = 20L): List<String> {
    val bmp = shrink(src, maxSide)
    val text = Tasks.await(client.process(InputImage.fromBitmap(bmp, 0)), timeoutSec, TimeUnit.SECONDS)
    val out = ArrayList<String>()
    for (block in text.textBlocks) for (line in block.lines) out.add(line.text)
    return out
  }
}
