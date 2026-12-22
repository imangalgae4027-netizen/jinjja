package com.jinjja.nat

import android.content.Context
import org.json.JSONObject
import java.io.File

// 앱과 감시 서비스가 함께 쓰는 파일들 (휴대폰 안 앱 전용 폴더: files/jinjja/)
//   model.onnx  백본 AI 모델            model.json  백본 사양(입력 크기, 평균·표준편차)
//   head.json   판정 머리(전역+이 폰 보정) config.json 감시 설정(대상 앱, 간격, 문구 목록)
//   queue.jsonl 앱이 배울 예시(서비스→앱)  alerts.jsonl 알림 기록   thumbs/ 알림 미리보기 사진
object Store {
  private val lock = Any()

  fun dir(ctx: Context): File = File(ctx.filesDir, "jinjja").apply { mkdirs() }

  fun file(ctx: Context, name: String): File = File(dir(ctx), name)

  fun stamp(f: File): Long = if (f.exists()) f.lastModified() * 31 + f.length() else 0L

  fun readJson(ctx: Context, name: String): JSONObject? = try {
    val f = file(ctx, name)
    if (f.exists()) JSONObject(f.readText()) else null
  } catch (e: Exception) {
    null
  }

  fun writeText(ctx: Context, name: String, text: String) {
    synchronized(lock) {
      val f = file(ctx, name)
      f.parentFile?.mkdirs()
      val tmp = File(f.parentFile, f.name + ".tmp")
      tmp.writeText(text)
      if (!tmp.renameTo(f)) {
        f.writeText(text)
        tmp.delete()
      }
    }
  }

  fun appendLine(ctx: Context, name: String, line: String) {
    synchronized(lock) { file(ctx, name).appendText(line.replace("\n", " ") + "\n") }
  }

  fun readLines(ctx: Context, name: String): List<String> = synchronized(lock) {
    val f = file(ctx, name)
    if (f.exists()) f.readLines().filter { it.isNotBlank() } else emptyList()
  }

  fun writeLines(ctx: Context, name: String, lines: List<String>) {
    writeText(ctx, name, if (lines.isEmpty()) "" else lines.joinToString("\n") + "\n")
  }

  // 읽고 비워요(한 줄도 놓치거나 두 번 읽지 않게 잠근 채로)
  fun takeText(ctx: Context, name: String): String = synchronized(lock) {
    val f = file(ctx, name)
    if (!f.exists()) return@synchronized ""
    val text = f.readText()
    f.writeText("")
    text
  }
}
