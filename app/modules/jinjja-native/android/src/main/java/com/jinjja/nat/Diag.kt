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
      for (tag in listOf("app", "watch")) {
        val f = File(Store.dir(ctx), "crash-$tag.txt")
        if (f.exists() && f.lastModified() > since) {
          out.put(JSONObject().put("t", f.lastModified()).put("process", tag).put("reason", "crash_log").put("desc", f.readText().take(4000)))
        }
      }
      if (Build.VERSION.SDK_INT >= 30) {
        val am = ctx.getSystemService(ActivityManager::class.java)
        val list = try { am?.getHistoricalProcessExitReasons(ctx.getPackageName(), 0, 12) } catch (e: Throwable) { null }
        if (list != null) {
          for (x in list) {
            val r = x.getReason()
            if (x.getTimestamp() <= since || r !in PROBLEMS) continue
            out.put(JSONObject()
              .put("t", x.getTimestamp())
              .put("process", x.getProcessName() ?: "")
              .put("reason", reasonName(r))
              .put("desc", (x.getDescription() ?: "").take(500))
              .put("importance", x.getImportance())
              .put("pssKb", x.getPss())
              .put("rssKb", x.getRss()))
          }
        }
      }
    } catch (e: Throwable) {
    }
    return out.toString()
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
