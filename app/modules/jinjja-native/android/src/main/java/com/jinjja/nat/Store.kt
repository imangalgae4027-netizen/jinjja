package com.jinjja.nat

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.channels.FileLock

// 앱과 감시 서비스가 함께 쓰는 파일들 (휴대폰 안 앱 전용 폴더: files/jinjja/)
//   model.onnx  백본 AI 모델            model.json  백본 사양(입력 크기, 평균·표준편차)
//   head.json   판정 머리(전역+이 폰 보정) config.json 감시 설정(대상 앱, 간격, 문구 목록)
//   queue.jsonl 앱이 배울 예시(서비스→앱)  alerts.jsonl 알림 기록   thumbs/ 알림 미리보기 사진
//   watch.json  살펴보기 상태(서비스→앱)  pause.flag 앱에서 끔·쉬는 중(앱→서비스)  crash-*.txt 앱이 멈춘 원인
//   engine.json AI 엔진의 꺼짐 기록과 고른 계산 방식   engine-op.json AI 엔진이 지금 하는 일(꺼지면 남아요)
// 살펴보기(:watch)와 AI 엔진(:engine)은 앱과 다른 프로세스에서 돌아요. 그래서 같은 파일을 고칠 때는 파일 잠금으로 서로 기다려요.
object Store {
  private val lock = Any()

  fun dir(ctx: Context): File = File(ctx.filesDir, "jinjja").apply { mkdirs() }

  fun file(ctx: Context, name: String): File = File(dir(ctx), name)

  fun stamp(f: File): Long = if (f.exists()) f.lastModified() * 31 + f.length() else 0L

  // 이 프로세스 안의 다른 스레드(synchronized)와 다른 프로세스(파일 잠금)를 함께 막아요.
  // 안에서 다시 locked를 부르지 마세요(raw 함수를 쓰세요).
  fun <T> locked(ctx: Context, block: () -> T): T = synchronized(lock) {
    var raf: RandomAccessFile? = null
    var fl: FileLock? = null
    try {
      raf = RandomAccessFile(File(dir(ctx), ".lock"), "rw")
      fl = raf.getChannel().lock()
    } catch (e: Throwable) {
      // 잠그지 못해도 계속해요(이 프로세스 안에서는 synchronized로 막혀 있어요).
    }
    try {
      block()
    } finally {
      try { fl?.release() } catch (e: Throwable) {}
      try { raf?.close() } catch (e: Throwable) {}
    }
  }

  fun readText(ctx: Context, name: String): String? = try {
    val f = file(ctx, name)
    if (f.exists()) f.readText() else null
  } catch (e: Throwable) {
    null
  }

  fun readJson(ctx: Context, name: String): JSONObject? = try {
    val t = readText(ctx, name)
    if (t.isNullOrBlank()) null else JSONObject(t)
  } catch (e: Throwable) {
    null
  }

  // 임시 파일에 다 쓴 뒤 이름을 바꿔요. 읽는 쪽이 반쯤 쓴 파일을 보지 않아요.
  fun rawWriteText(ctx: Context, name: String, text: String) {
    val f = file(ctx, name)
    f.parentFile?.mkdirs()
    val tmp = File(f.parentFile, f.name + ".tmp")
    tmp.writeText(text)
    if (!tmp.renameTo(f)) {
      f.writeText(text)
      tmp.delete()
    }
  }

  fun rawReadLines(ctx: Context, name: String): List<String> {
    val f = file(ctx, name)
    return if (f.exists()) f.readLines().filter { it.isNotBlank() } else emptyList()
  }

  fun rawWriteLines(ctx: Context, name: String, lines: List<String>) {
    rawWriteText(ctx, name, if (lines.isEmpty()) "" else lines.joinToString("\n") + "\n")
  }

  fun rawAppendLine(ctx: Context, name: String, line: String) {
    file(ctx, name).appendText(line.replace("\n", " ") + "\n")
  }

  fun writeText(ctx: Context, name: String, text: String) = locked(ctx) { rawWriteText(ctx, name, text) }

  fun appendLine(ctx: Context, name: String, line: String) = locked(ctx) { rawAppendLine(ctx, name, line) }

  fun readLines(ctx: Context, name: String): List<String> = locked(ctx) { rawReadLines(ctx, name) }

  fun writeLines(ctx: Context, name: String, lines: List<String>) = locked(ctx) { rawWriteLines(ctx, name, lines) }

  // 읽고 비워요(한 줄도 놓치거나 두 번 읽지 않게 잠근 채로)
  fun takeText(ctx: Context, name: String): String = locked(ctx) {
    val f = file(ctx, name)
    if (!f.exists()) return@locked ""
    val text = f.readText()
    f.writeText("")
    text
  }

  fun delete(ctx: Context, name: String) {
    try { file(ctx, name).delete() } catch (e: Throwable) {}
  }
}
