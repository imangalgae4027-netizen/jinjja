package com.jinjja.nat

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONObject

// 알림 버튼: [AI 맞아요] [아니에요] [끄기]
class ActionReceiver : BroadcastReceiver() {
  companion object {
    const val FEEDBACK = "com.jinjja.nat.FEEDBACK"
    const val STOP = "com.jinjja.nat.STOP"
  }

  override fun onReceive(ctx: Context, intent: Intent) {
    when (intent.action) {
      FEEDBACK -> {
        val id = intent.getStringExtra("id") ?: return
        Feedback.apply(ctx, id, intent.getIntExtra("y", -1))
        Notifier.cancel(ctx, id)
      }
      STOP -> {
        try {
          ctx.startService(Intent(ctx, MonitorService::class.java).setAction(MonitorService.ACTION_STOP))
        } catch (ex: Exception) {
          MonitorService.instance?.stopFromOutside()
        }
      }
    }
  }
}

// 사용자가 알려 준 정답을 알림 기록에 적고, 앱이 배울 예시(queue.jsonl)로 넘겨요.
object Feedback {
  fun apply(ctx: Context, id: String, y: Int): Boolean {
    if (y != 0 && y != 1) return false
    val lines = Store.readLines(ctx, "alerts.jsonl")
    var found: JSONObject? = null
    val out = lines.map { line ->
      try {
        val j = JSONObject(line)
        if (j.optString("id") == id) {
          j.put("fb", y)
          found = j
        }
        j.toString()
      } catch (e: Exception) {
        line
      }
    }
    val rec = found ?: return false
    Store.writeLines(ctx, "alerts.jsonl", out)
    val e = rec.optString("e")
    if (e.isNotEmpty()) {
      Store.appendLine(ctx, "queue.jsonl", JSONObject()
        .put("t", System.currentTimeMillis()).put("e", e).put("y", y).put("src", "user")
        .put("app", rec.optString("app")).put("key", "alert:$id").toString())
    }
    MonitorService.emit("onFeedback", mapOf("id" to id, "y" to y))
    return true
  }
}
