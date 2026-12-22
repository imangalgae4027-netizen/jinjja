package com.jinjja.nat

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.os.Build
import android.os.Process
import org.json.JSONObject

// 감시 설정(config.json). 앱이 src/monitor/config.ts에서 만들어 써 둬요.
class Config(
  val targets: Set<String>,
  val names: Map<String, String>,
  val intervalMs: Long,
  val sameScene: Int,
  val consecutive: Int,
  val cooldownMs: Long,
  val minBattery: Int,
  val ocr: Boolean,
  val labels: List<Pair<String, String>>, // (원래 문구, 띄어쓰기 없앤 소문자)
  val scam: List<Pair<String, Regex>>,
  val hard: Set<String>,
) {
  companion object {
    private fun squash(s: String) = s.replace(Regex("\\s+"), "").lowercase()

    fun parse(j: JSONObject?): Config {
      val o = j ?: JSONObject()
      val targets = HashSet<String>()
      o.optJSONArray("targets")?.let { a -> for (i in 0 until a.length()) targets.add(a.getString(i)) }
      if (targets.isEmpty()) targets.addAll(listOf("com.google.android.youtube", "com.instagram.android"))
      val names = HashMap<String, String>()
      o.optJSONObject("names")?.let { n -> n.keys().forEach { k -> names[k] = n.optString(k) } }
      val labels = ArrayList<Pair<String, String>>()
      o.optJSONArray("aiLabels")?.let { a -> for (i in 0 until a.length()) a.getString(i).let { labels.add(it to squash(it)) } }
      val scam = ArrayList<Pair<String, Regex>>()
      o.optJSONObject("scam")?.let { s ->
        s.keys().forEach { k -> try { scam.add(k to Regex(s.getString(k), RegexOption.IGNORE_CASE)) } catch (ex: Exception) {} }
      }
      val hard = HashSet<String>()
      o.optJSONArray("hard")?.let { a -> for (i in 0 until a.length()) hard.add(a.getString(i)) }
      return Config(
        targets, names,
        o.optLong("intervalMs", 3000L).coerceIn(1000L, 60_000L),
        o.optInt("sameScene", 10).coerceIn(0, 40),
        o.optInt("consecutive", 2).coerceIn(1, 6),
        o.optLong("cooldownMs", 90_000L).coerceIn(10_000L, 3_600_000L),
        o.optInt("minBattery", 20).coerceIn(0, 100),
        o.optBoolean("ocr", true),
        labels, scam, hard,
      )
    }
  }

  // 앱의 findLabels와 같은 규칙: 짧은 줄에 표시 문구가 들어 있을 때만
  fun findLabels(lines: List<String>): List<String> {
    val out = ArrayList<String>()
    for (raw in lines) {
      val line = squash(raw)
      if (line.isEmpty()) continue
      for ((text, key) in labels) {
        val slack = if (key.length < 8) 6 else 14
        if (line.contains(key) && line.length <= key.length + slack && text !in out) out.add(text)
      }
    }
    return out
  }

  fun scamFlags(text: String): List<String> = scam.filter { it.second.containsMatchIn(text) }.map { it.first }

  // 앱의 scamCheck와 같은 '위험' 기준
  fun scamDanger(flags: List<String>): Boolean {
    if (flags.isEmpty()) return false
    val isHard = flags.any { it in hard }
    return "personal" in flags || (isHard && flags.size >= 2) || ("invest" in flags && "contact" in flags)
  }
}

// 지금 화면에 떠 있는 앱 알아내기 (사용자가 '사용 정보 접근'을 켜야 해요)
object Apps {
  private var last: String? = null
  private var lastQuery = 0L

  fun hasAccess(ctx: Context): Boolean {
    val ops = ctx.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
    val mode = if (Build.VERSION.SDK_INT >= 29) {
      ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
    } else {
      @Suppress("DEPRECATION")
      ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
    }
    return mode == AppOpsManager.MODE_ALLOWED
  }

  fun foreground(ctx: Context): String? {
    val usm = ctx.getSystemService(Context.USAGE_STATS_SERVICE) as? UsageStatsManager ?: return null
    val now = System.currentTimeMillis()
    val from = if (lastQuery == 0L) now - 10 * 60_000L else lastQuery - 1_000L
    val resumed = if (Build.VERSION.SDK_INT >= 29) UsageEvents.Event.ACTIVITY_RESUMED else 1
    try {
      val events = usm.queryEvents(from, now)
      val ev = UsageEvents.Event()
      while (events.hasNextEvent()) {
        events.getNextEvent(ev)
        if (ev.eventType == resumed) last = ev.packageName
      }
    } catch (ex: Exception) {
      return last
    }
    lastQuery = now
    return last
  }

  fun reset() {
    last = null
    lastQuery = 0L
  }
}
