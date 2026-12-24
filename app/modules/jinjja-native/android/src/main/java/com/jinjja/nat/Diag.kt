package com.jinjja.nat

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.PrintWriter
import java.io.StringWriter

// 앱이 갑자기 꺼졌을 때 원인을 남겨 두고, 다음에 앱을 켜면 보여 줘요(사용자가 Claude에게 보내 고칠 수 있게).
//  1) 자바·코틀린 오류: 오류 내용을 crash-<프로세스>.txt로 남겨요.
//  2) 그 밖의 이유(메모리 부족, 네이티브 오류, 멈춤): 안드로이드 11부터 휴대폰이 기록해 둔 '앱이 끝난 이유'를 읽어요.
//  3) 네이티브 오류는 안드로이드 12부터 '어디서 꺼졌는지'(tombstone)도 읽어서 짧게 줄여 붙여요.
object Diag {
  @Volatile private var installed = false

  fun install(ctx: Context, tag: String) {
    if (installed) return
    installed = true
    val app = ctx.applicationContext ?: ctx
    val prev = Thread.getDefaultUncaughtExceptionHandler()
    Thread.setDefaultUncaughtExceptionHandler { t, e ->
      try {
        val sw = StringWriter()
        e.printStackTrace(PrintWriter(sw))
        val text = "time=${System.currentTimeMillis()}\nprocess=$tag\nthread=${t.getName()}\n" + device() + "\n" + sw.toString().take(8000)
        File(Store.dir(app), "crash-$tag.txt").writeText(text)
      } catch (x: Throwable) {
      }
      prev?.uncaughtException(t, e)
    }
  }

  fun device(): String = "android=${Build.VERSION.SDK_INT} device=${Build.MANUFACTURER} ${Build.MODEL}"

  private fun reasonName(r: Int): String = when (r) {
    2 -> "signaled"
    3 -> "low_memory"
    4 -> "crash"
    5 -> "crash_native"
    6 -> "anr"
    7 -> "init_failure"
    9 -> "excessive_resource"
    else -> "other_$r"
  }

  // 사용자가 끈 것, 업데이트, 평범한 종료는 빼고 '문제'로 끝난 것만요.
  private val PROBLEMS = setOf(3, 4, 5, 6, 7, 9)

  // since 이후에 생긴 문제들(JSON 배열 글자). 아무것도 없으면 "[]"
  fun problems(ctx: Context, since: Long): String {
    val out = JSONArray()
    try {
      for (tag in listOf("app", "watch", "engine")) {
        val f = File(Store.dir(ctx), "crash-$tag.txt")
        if (f.exists() && f.lastModified() > since) {
          out.put(JSONObject().put("t", f.lastModified()).put("process", tag).put("reason", "crash_log").put("desc", f.readText().take(4000)))
        }
      }
      if (Build.VERSION.SDK_INT >= 30) {
        val am = ctx.getSystemService(ActivityManager::class.java)
        val list = try { am?.getHistoricalProcessExitReasons(ctx.getPackageName(), 0, 12) } catch (e: Throwable) { null }
        var traces = 0 // 꺼진 위치는 최근 네 번까지만 읽어요(화면이 느려지지 않게)
        if (list != null) {
          for (x in list) {
            val r = x.getReason()
            if (x.getTimestamp() <= since || r !in PROBLEMS) continue
            // 뒤에서 쉬던 프로세스를 휴대폰이 메모리 정리로 끝낸 건 평범한 일이라 알리지 않아요(400 = 쉬는 중, 그 위는 더 뒤).
            if (r == 3 && x.getImportance() >= 400) continue
            out.put(JSONObject()
              .put("t", x.getTimestamp())
              .put("process", x.getProcessName() ?: "")
              .put("reason", reasonName(r))
              .put("desc", (x.getDescription() ?: "").take(500))
              .put("importance", x.getImportance())
              .put("pssKb", x.getPss())
              .put("rssKb", x.getRss())
              .put("trace", if (r == 5 && Build.VERSION.SDK_INT >= 31 && traces++ < 4) tombstone(x) else ""))
          }
        }
      }
    } catch (e: Throwable) {
    }
    return out.toString()
  }

  // 네이티브 오류 기록(protobuf, system/core/debuggerd/proto/tombstone.proto)에서
  // 신호, 중단 메시지, 원인, 꺼진 스레드의 맨 위 함수들만 뽑아요. 읽지 못하면 빈 글자.
  private fun tombstone(x: android.app.ApplicationExitInfo): String = try {
    if (Build.VERSION.SDK_INT < 31) throw UnsupportedOperationException("sdk")
    val bytes = x.getTraceInputStream()?.use { input ->
      val out = java.io.ByteArrayOutputStream()
      val buf = ByteArray(16384)
      while (out.size() < 2_000_000) {
        val n = input.read(buf)
        if (n < 0) break
        out.write(buf, 0, n)
      }
      out.toByteArray()
    }
    if (bytes == null || bytes.isEmpty()) "" else Tomb.summary(bytes)
  } catch (e: Throwable) {
    "trace_error=" + e.javaClass.getSimpleName()
  }

  // 이 앱 프로세스 중에 이름이 name이고 번호가 pid인 것이 살아 있는지
  fun alive(ctx: Context, pid: Int, name: String): Boolean {
    if (pid <= 0) return false
    return try {
      val am = ctx.getSystemService(ActivityManager::class.java) ?: return false
      am.getRunningAppProcesses()?.any { it.pid == pid && it.processName == name } ?: false
    } catch (e: Throwable) {
      false
    }
  }
}

// 아주 작은 protobuf 읽기(필요한 칸만). 칸 번호는 tombstone.proto 그대로예요.
object Tomb {
  private class R(val b: ByteArray, var i: Int, val end: Int) {
    fun more() = i < end
    fun varint(): Long {
      var r = 0L
      var s = 0
      while (true) {
        if (i >= end) throw IllegalStateException("eof")
        val x = b[i++].toInt() and 0xff
        r = r or ((x and 0x7f).toLong() shl s)
        if (x < 0x80) return r
        s += 7
        if (s > 63) throw IllegalStateException("varint")
      }
    }
    fun sub(): R {
      val n = varint().toInt()
      if (n < 0 || i + n > end) throw IllegalStateException("len")
      val r = R(b, i, i + n)
      i += n
      return r
    }
    fun str(): String {
      val r = sub()
      return String(b, r.i, r.end - r.i, Charsets.UTF_8)
    }
    fun skip(wt: Int) {
      when (wt) {
        0 -> varint()
        1 -> i += 8
        2 -> sub()
        5 -> i += 4
        else -> throw IllegalStateException("wt$wt")
      }
    }
  }

  private class Frame(val file: String, val fn: String, val off: Long, val pc: Long)
  private class Th(val id: Long, val name: String, val frames: List<Frame>)

  private fun frame(r: R): Frame {
    var file = ""
    var fn = ""
    var off = 0L
    var pc = 0L
    while (r.more()) {
      val k = r.varint()
      val f = (k ushr 3).toInt()
      val wt = (k and 7).toInt()
      when {
        f == 1 && wt == 0 -> pc = r.varint()
        f == 4 && wt == 2 -> fn = r.str()
        f == 5 && wt == 0 -> off = r.varint()
        f == 6 && wt == 2 -> file = r.str()
        else -> r.skip(wt)
      }
    }
    return Frame(file, fn, off, pc)
  }

  private fun thread(r: R): Th {
    var id = 0L
    var name = ""
    val frames = ArrayList<Frame>()
    while (r.more()) {
      val k = r.varint()
      val f = (k ushr 3).toInt()
      val wt = (k and 7).toInt()
      when {
        f == 1 && wt == 0 -> id = r.varint()
        f == 2 && wt == 2 -> name = r.str()
        f == 4 && wt == 2 -> if (frames.size < 40) frames.add(frame(r.sub())) else r.skip(wt)
        else -> r.skip(wt)
      }
    }
    return Th(id, name, frames)
  }

  fun summary(b: ByteArray): String {
    val r = R(b, 0, b.size)
    var tid = 0L
    var sig = ""
    var abort = ""
    val causes = ArrayList<String>()
    val threads = ArrayList<Th>()
    var cmd = ""
    while (r.more()) {
      val k = r.varint()
      val f = (k ushr 3).toInt()
      val wt = (k and 7).toInt()
      when {
        f == 6 && wt == 0 -> tid = r.varint()
        f == 9 && wt == 2 -> { val c = r.str(); if (cmd.isEmpty()) cmd = c }
        f == 10 && wt == 2 -> {
          val s = r.sub()
          var name = ""
          var code = ""
          var addr = -1L
          while (s.more()) {
            val k2 = s.varint()
            val f2 = (k2 ushr 3).toInt()
            val w2 = (k2 and 7).toInt()
            when {
              f2 == 2 && w2 == 2 -> name = s.str()
              f2 == 4 && w2 == 2 -> code = s.str()
              f2 == 9 && w2 == 0 -> addr = s.varint()
              else -> s.skip(w2)
            }
          }
          sig = "$name $code" + if (addr >= 0) " addr=0x" + java.lang.Long.toHexString(addr) else ""
        }
        f == 14 && wt == 2 -> abort = r.str()
        f == 15 && wt == 2 -> {
          val s = r.sub()
          while (s.more()) {
            val k2 = s.varint()
            if ((k2 ushr 3).toInt() == 1 && (k2 and 7).toInt() == 2) causes.add(s.str()) else s.skip((k2 and 7).toInt())
          }
        }
        f == 16 && wt == 2 -> {
          // map<uint32, Thread>: 칸 1 = 번호, 칸 2 = 스레드
          val e = r.sub()
          while (e.more()) {
            val k2 = e.varint()
            if ((k2 ushr 3).toInt() == 2 && (k2 and 7).toInt() == 2) threads.add(thread(e.sub())) else e.skip((k2 and 7).toInt())
          }
        }
        else -> r.skip(wt)
      }
    }
    val crashed = threads.firstOrNull { it.id == tid } ?: threads.firstOrNull()
    val sb = StringBuilder()
    sb.append(sig.trim())
    if (cmd.isNotEmpty()) sb.append(" · ").append(cmd)
    if (crashed != null) sb.append(" · thread ").append(crashed.name)
    if (abort.isNotEmpty()) sb.append("\nabort: ").append(abort.take(300))
    for (c in causes.take(2)) sb.append("\ncause: ").append(c.take(200))
    crashed?.frames?.take(14)?.forEachIndexed { n, fr ->
      val file = fr.file.substringAfterLast('/')
      val fn = if (fr.fn.isNotEmpty()) " (" + fr.fn.take(90) + "+" + fr.off + ")" else ""
      sb.append("\n#").append(n).append(' ').append(file).append(fn).append(" pc=").append(java.lang.Long.toHexString(fr.pc))
    }
    return sb.toString().take(2500)
  }
}
