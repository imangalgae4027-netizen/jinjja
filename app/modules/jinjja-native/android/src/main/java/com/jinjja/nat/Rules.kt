package com.jinjja.nat

import org.json.JSONObject

// 항상 살펴보기 설정(config.json). 앱이 src/ai/monitor.ts에서 만들어 써 둬요.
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
  val allApps: Boolean = true,          // 모든 앱에서 살펴보기(아니면 targets만)
  val exclude: Set<String> = emptySet(), // 쉬는 앱
  val badge: Boolean = true,            // 화면 구석 표시 보이기
  val bigScene: Int = 20,               // 장면 지문이 이만큼(64비트 중) 달라지면 새 장면으로 보고 바로 다시 살펴봐요
  val recheckMs: Long = 12_000L,        // 같은 장면이 이어지면 이 간격으로만 다시 살펴봐요
  val ocrEveryMs: Long = 15_000L,       // 화면 글자 읽기는 새 장면일 때, 이 간격보다 자주 하지 않아요
) {
  companion object {
    private fun squash(s: String) = s.replace(Regex("\\s+"), "").lowercase()

    fun parse(j: JSONObject?): Config {
      val o = j ?: JSONObject()
      val targets = HashSet<String>()
      o.optJSONArray("targets")?.let { a -> for (i in 0 until a.length()) targets.add(a.getString(i)) }
      if (targets.isEmpty()) targets.addAll(listOf(
        "com.google.android.youtube", "com.instagram.android",
        "com.zhiliaoapp.musically", "com.ss.android.ugc.trill", "com.zhiliaoapp.musically.go", // 틱톡, 틱톡 라이트
      ))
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
      val exclude = HashSet<String>()
      o.optJSONArray("exclude")?.let { a -> for (i in 0 until a.length()) exclude.add(a.getString(i)) }
      return Config(
        targets, names,
        o.optLong("intervalMs", 3000L).coerceIn(1500L, 60_000L),
        o.optInt("sameScene", 10).coerceIn(0, 40),
        o.optInt("consecutive", 2).coerceIn(1, 6),
        o.optLong("cooldownMs", 90_000L).coerceIn(10_000L, 3_600_000L),
        o.optInt("minBattery", 20).coerceIn(0, 100),
        o.optBoolean("ocr", true),
        labels, scam, hard,
        o.optBoolean("allApps", true),
        exclude,
        o.optBoolean("badge", true),
        o.optInt("bigScene", 20).coerceIn(8, 48),
        o.optLong("recheckMs", 12_000L).coerceIn(4_000L, 120_000L),
        o.optLong("ocrEveryMs", 15_000L).coerceIn(5_000L, 300_000L),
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
