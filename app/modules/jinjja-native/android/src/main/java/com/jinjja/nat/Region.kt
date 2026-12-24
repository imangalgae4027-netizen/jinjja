package com.jinjja.nat

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

// 화면에서 사진·영상이 있는 부분 찾기.
// 글자·버튼·단색 배경은 빼고, 밝기가 다양한 칸(사진)이나 지난번과 달라진 칸(영상)을 모아
// 가장 큰 덩어리를 골라요. 안드로이드 기능을 쓰지 않아서 컴퓨터에서도 시험할 수 있어요.
object Region {
  const val NONE = 0 // 사진·영상이 없어요
  const val PART = 1 // 화면 일부에 있어요
  const val FULL = 2 // 화면 대부분이 사진·영상이에요(쇼츠·릴스)

  // rect: 비율(x, y, w, h). grid: 칸마다 밝기 평균(다음번에 움직임을 비교해요). share: 사진·영상 칸 비율
  class Found(val kind: Int, val rect: FloatArray?, val grid: FloatArray, val cols: Int, val rows: Int, val share: Double, val media: BooleanArray)

  private fun lum(c: Int): Int = ((c shr 16 and 0xff) * 299 + (c shr 8 and 0xff) * 587 + (c and 0xff) * 114) / 1000

  private fun overlaps(x: Int, y: Int, cell: Int, m: IntArray): Boolean =
    x < m[0] + m[2] && x + cell > m[0] && y < m[1] + m[3] && y + cell > m[1]

  // px: 화면(가로 720픽셀쯤). prev: 지난번 grid(같은 앱일 때만). mask: 빼고 볼 자리 [x, y, w, h](픽셀)
  // 칸(24픽셀)마다 밝기를 보고 이렇게 나눠요.
  //  · 단색·그러데이션: 밝기 폭이 좁아요 → 아니에요
  //  · 글자·아이콘: 배경과 글자 두 가지 밝기에 몰리고 중간 밝기가 적어요 → 아니에요
  //  · 사진·영상: 중간 밝기가 고르게 많아요 → 맞아요(어두운 장면도 폭에 맞춰 봐서 잡혀요)
  //  · 지난번보다 밝기가 달라졌고 중간 밝기도 있으면 움직이는 영상으로 봐요
  fun find(px: IntArray, w: Int, h: Int, prev: FloatArray?, mask: IntArray? = null, cell: Int = 24): Found {
    val cols = max(1, w / cell)
    val rows = max(1, h / cell)
    val n = cols * rows
    val grid = FloatArray(n)
    val media = BooleanArray(n)
    val hist = IntArray(64)
    val old = if (prev != null && prev.size == n) prev else null
    val m = cell * cell
    val lowCut = m * 5 / 100
    val highCut = m - lowCut
    for (cy in 0 until rows) {
      for (cx in 0 until cols) {
        val i = cy * cols + cx
        java.util.Arrays.fill(hist, 0)
        var sum = 0L
        for (y in cy * cell until (cy + 1) * cell) {
          var p = y * w + cx * cell
          for (x in 0 until cell) {
            val l = lum(px[p++])
            sum += l
            hist[l shr 2]++
          }
        }
        val mean = sum.toDouble() / m
        grid[i] = mean.toFloat()
        if (mask != null && overlaps(cx * cell, cy * cell, cell, mask)) {
          if (old != null) grid[i] = old[i]
          continue
        }
        // 밝기 아래 5%, 위 5% 자리(64칸 눈금)
        var acc = 0
        var lo = 0
        while (lo < 63 && acc + hist[lo] <= lowCut) { acc += hist[lo]; lo++ }
        acc = 0
        var hi = 63
        while (hi > 0 && acc + hist[hi] <= m - highCut) { acc += hist[hi]; hi-- }
        val range = (hi - lo) * 4
        // 지난번과 비교해 이 칸의 밝기가 달라졌는지(어두운 장면은 작은 변화도 봐요)
        val moved = old != null && abs(mean - old[i]) >= max(3.0, 0.08 * max(mean, old[i].toDouble()))
        if (range < 12) {
          media[i] = moved && range >= 6
          continue
        }
        // 폭의 가운데 절반에 든 비율
        val a = lo + (hi - lo + 2) / 4
        val b = hi - (hi - lo + 2) / 4
        var mid = 0
        for (k in a..b) mid += hist[k]
        val midShare = mid.toDouble() / m
        val photo = midShare >= 0.35
        val moving = moved && midShare >= 0.22
        media[i] = photo || moving
      }
    }
    // 사진 속 하늘처럼 고른 부분이 끊기지 않게 한 칸씩 넓혀서 덩어리를 이어요.
    val grown = BooleanArray(n)
    for (cy in 0 until rows) {
      for (cx in 0 until cols) {
        if (!media[cy * cols + cx]) continue
        for (dy in -1..1) {
          for (dx in -1..1) {
            val x = cx + dx
            val y = cy + dy
            if (x in 0 until cols && y in 0 until rows) grown[y * cols + x] = true
          }
        }
      }
    }
    // 가장 큰 덩어리(위아래·옆으로 이어진 칸). 크기는 원래 사진·영상 칸 수로 재요.
    val seen = BooleanArray(n)
    val stack = IntArray(n)
    var best = 0
    var bx0 = 0
    var by0 = 0
    var bx1 = -1
    var by1 = -1
    for (s in 0 until n) {
      if (!grown[s] || seen[s]) continue
      var top = 0
      stack[top++] = s
      seen[s] = true
      var med = 0
      var x0 = cols
      var y0 = rows
      var x1 = -1
      var y1 = -1
      while (top > 0) {
        val i = stack[--top]
        val x = i % cols
        val y = i / cols
        if (media[i]) {
          med++
          x0 = min(x0, x)
          y0 = min(y0, y)
          x1 = max(x1, x)
          y1 = max(y1, y)
        }
        if (x > 0 && grown[i - 1] && !seen[i - 1]) { seen[i - 1] = true; stack[top++] = i - 1 }
        if (x < cols - 1 && grown[i + 1] && !seen[i + 1]) { seen[i + 1] = true; stack[top++] = i + 1 }
        if (y > 0 && grown[i - cols] && !seen[i - cols]) { seen[i - cols] = true; stack[top++] = i - cols }
        if (y < rows - 1 && grown[i + cols] && !seen[i + cols]) { seen[i + cols] = true; stack[top++] = i + cols }
      }
      if (med > best) {
        best = med
        bx0 = x0
        by0 = y0
        bx1 = x1
        by1 = y1
      }
    }
    val share = best.toDouble() / n
    if (bx1 < 0) return Found(NONE, null, grid, cols, rows, 0.0, media)
    val bw = bx1 - bx0 + 1
    val bh = by1 - by0 + 1
    val area = (bw * bh).toDouble() / n
    // 너무 작거나(아이콘·이모티콘) 듬성듬성하면 사진·영상으로 보지 않아요.
    if (share < 0.05 || area < 0.08 || best < 0.2 * bw * bh) return Found(NONE, null, grid, cols, rows, share, media)
    val rect = floatArrayOf(
      (bx0 * cell).toFloat() / w,
      (by0 * cell).toFloat() / h,
      min(w - bx0 * cell, bw * cell).toFloat() / w,
      min(h - by0 * cell, bh * cell).toFloat() / h,
    )
    return Found(if (area >= 0.7) FULL else PART, rect, grid, cols, rows, share, media)
  }

  // 장면 지문(64비트): 영역을 가로 9 × 세로 8칸으로 줄여 옆 칸과 밝기를 비교해요.
  fun dhash(px: IntArray, w: Int, h: Int, rect: FloatArray?): Long {
    var rx = 0
    var ry = 0
    var rw = w
    var rh = h
    if (rect != null && rect.size == 4) {
      rx = min(w - 1, max(0, Math.round(rect[0] * w)))
      ry = min(h - 1, max(0, Math.round(rect[1] * h)))
      rw = max(9, min(w - rx, Math.round(rect[2] * w)))
      rh = max(8, min(h - ry, Math.round(rect[3] * h)))
      rw = min(rw, w - rx)
      rh = min(rh, h - ry)
    }
    val v = DoubleArray(72)
    for (gy in 0 until 8) {
      val y0 = ry + gy * rh / 8
      val y1 = max(y0 + 1, ry + (gy + 1) * rh / 8)
      val sy = max(1, (y1 - y0) / 6)
      for (gx in 0 until 9) {
        val x0 = rx + gx * rw / 9
        val x1 = max(x0 + 1, rx + (gx + 1) * rw / 9)
        val sx = max(1, (x1 - x0) / 6)
        var s = 0.0
        var c = 0
        var y = y0
        while (y < y1 && y < h) {
          var x = x0
          while (x < x1 && x < w) {
            s += lum(px[y * w + x])
            c++
            x += sx
          }
          y += sy
        }
        v[gy * 9 + gx] = if (c > 0) s / c else 0.0
      }
    }
    var bits = 0L
    var k = 0
    for (gy in 0 until 8) {
      for (gx in 0 until 8) {
        if (v[gy * 9 + gx] > v[gy * 9 + gx + 1]) bits = bits or (1L shl k)
        k++
      }
    }
    return bits
  }
}
