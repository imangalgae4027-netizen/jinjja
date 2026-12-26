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
  val recheckMs: Long = 8_000L,         // 같은 장면이 이어지면 이 간격으로만 다시 살펴봐요
  val ocrEveryMs: Long = 6_000L,        // 화면 글자 읽기는 새 장면일 때, 이 간격보다 자주 하지 않아요
  val burst: Int = 3,                   // 새 영상은 장면 몇 개를 잇달아 보고 모아서 판단해요
  val marks: List<Pair<String, Set<String>>> = DEFAULT_MARKS, // AI 생성기 워터마크(이름, 맞춰 볼 글자들)
  val videoApps: Set<String> = DEFAULT_VIDEO_APPS, // 영상만 나오는 앱(틱톡·유튜브): 첫 장면부터 영상 머리로 봐요
  val stillMs: Long = 900L,             // 피드 속 화면 일부: 이만큼 지나도 그대로면 사진으로 보고 사진 머리 점수를 보여요
  val badgeBig: Boolean = false,        // 화면 구석 표시를 크게(글씨 1.35배)
) {
  companion object {
    private fun squash(s: String) = s.replace(Regex("\\s+"), "").lowercase()

    // 영상만 나오는 앱. 화면 일부(위아래 제목 띠가 있는 편집 영상)여도 첫 장면부터 영상 머리로 판단해요.
    val DEFAULT_VIDEO_APPS = setOf(
      "com.zhiliaoapp.musically", "com.ss.android.ugc.trill", "com.zhiliaoapp.musically.go", // 틱톡, 틱톡 라이트
      "com.google.android.youtube", "com.google.android.apps.youtube.kids", // 유튜브, 유튜브 키즈
    )

    // AI 영상·사진 생성기가 화면에 남기는 워터마크 글자. 앱의 src/core/scam.ts AI_MARKS와 같아요.
    // 한 줄이 워터마크 글자'만'일 때만 맞다고 봐요(@아이디는 빼고 봐요). 긴 문장 속 단어는 세지 않아요.
    val DEFAULT_MARKS: List<Pair<String, Set<String>>> = listOf(
      "Sora" to setOf("sora", "sora2", "openaisora"),
      "Veo" to setOf("veo", "veo2", "veo3", "veo31", "googleveo"),
      "Kling" to setOf("kling", "klingai", "可灵", "可灵ai"),
      "Hailuo" to setOf("hailuo", "hailuoai", "海螺ai"),
      "Vidu" to setOf("vidu", "viduai"),
      "PixVerse" to setOf("pixverse", "pixverseai"),
      "Pika" to setOf("pika", "pikaart"),
      "Jimeng" to setOf("jimeng", "jimengai", "即梦", "即梦ai", "dreamina"),
      "Runway" to setOf("runwayml", "runwaygen3", "runwaygen4"),
      "Luma" to setOf("lumaai", "dreammachine", "lumadreammachine"),
      "HeyGen" to setOf("heygen"),
      "Synthesia" to setOf("synthesia"),
      "Hedra" to setOf("hedra"),
      "Grok Imagine" to setOf("grokimagine"),
    )
    private val HANDLE = Regex("@[A-Za-z0-9_.]+")
    private val MARK_SEP = Regex("[|·•:\\-–—_*#©®™.,]")
    fun markKey(line: String): String = squash(MARK_SEP.replace(HANDLE.replace(line, " "), " "))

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
      val marks = ArrayList<Pair<String, Set<String>>>()
      o.optJSONArray("aiMarks")?.let { a ->
        for (i in 0 until a.length()) {
          val m = a.optJSONObject(i) ?: continue
          val keys = HashSet<String>()
          m.optJSONArray("keys")?.let { k -> for (x in 0 until k.length()) keys.add(k.getString(x)) }
          if (m.optString("name").isNotEmpty() && keys.isNotEmpty()) marks.add(m.optString("name") to keys)
        }
      }
      val hard = HashSet<String>()
      o.optJSONArray("hard")?.let { a -> for (i in 0 until a.length()) hard.add(a.getString(i)) }
      val exclude = HashSet<String>()
      o.optJSONArray("exclude")?.let { a -> for (i in 0 until a.length()) exclude.add(a.getString(i)) }
      val videoApps = HashSet<String>()
      o.optJSONArray("videoApps")?.let { a -> for (i in 0 until a.length()) videoApps.add(a.getString(i)) }
      return Config(
        targets, names,
        o.optLong("intervalMs", 1200L).coerceIn(800L, 60_000L),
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
        o.optLong("recheckMs", 8_000L).coerceIn(4_000L, 120_000L),
        o.optLong("ocrEveryMs", 6_000L).coerceIn(3_000L, 300_000L),
        o.optInt("burst", 3).coerceIn(1, 6),
        if (marks.isEmpty()) DEFAULT_MARKS else marks,
        if (videoApps.isEmpty()) DEFAULT_VIDEO_APPS else videoApps,
        o.optLong("stillMs", 900L).coerceIn(300L, 5_000L),
        o.optBoolean("badgeBig", false),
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

  // 워터마크: 줄 전체가 생성기 이름(과 @아이디)일 때만. 예: 'Sora @minsu', 'KLING AI', 'Veo'
  fun findMarks(lines: List<String>): List<String> {
    val out = ArrayList<String>()
    for (raw in lines) {
      val k = markKey(raw)
      if (k.isEmpty() || k.length > 24) continue
      for ((name, keys) in marks) if (k in keys && name !in out) out.add(name)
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
