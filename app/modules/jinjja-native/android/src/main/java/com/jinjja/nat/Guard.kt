package com.jinjja.nat

import android.app.ActivityManager
import android.content.Context
import android.os.Build
import android.os.Process
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

// AI 엔진(:engine 프로세스)의 '꺼짐 보호막'.
// AI 모델 돌리기·글자 읽기·사진 풀기는 휴대폰마다 드물게 앱 밖(네이티브)에서 오류가 나서 프로세스째 꺼질 수 있어요.
// 그래서 그런 일을 하기 직전에 engine-op.json에 '지금 하는 일'을 적고, 끝나면 지워요.
// 엔진이 다시 켜졌는데 이 파일이 남아 있으면, 지난번에 그 일을 하다 꺼졌다는 뜻이에요.
//  - AI 모델(load·selftest·embed)에서 꺼지면: 다음 방식(cfg 0 → 1 → 2)으로 바꿔요. 셋 다 꺼지면 쉬어요(broken).
//  - 글자 읽기(ocr)에서 두 번 꺼지면: 글자 읽기만 끄고 AI 판단은 계속해요.
//  - 너무 오래 걸려서 앱이 엔진을 끝낸 것(멈춤)은 따로 세요. 느린 휴대폰일 수 있어서 방식을 바꾸지 않고
//    기다리는 시간을 늘려요(slow). 네 번 멈추면 쉬어요.
// 모델이 바뀌거나 앱을 새 버전으로 깔면 처음부터 다시 해 봐요. 기록은 engine.json에 남아요.
object Guard {
  private const val OP = "engine-op.json"
  private const val HANG = "engine-hang.json"
  const val STATE = "engine.json"
  const val MAX_CFG = 2
  private const val OCR_LIMIT = 2
  private const val HANG_LIMIT = 4

  @Volatile private var appVer: String? = null

  // 앱 버전은 프로세스가 사는 동안 바뀌지 않아요(새 버전을 깔면 프로세스가 새로 떠요).
  fun appVersion(ctx: Context): String {
    appVer?.let { return it }
    val v = try {
      val pm = ctx.getPackageManager()
      @Suppress("DEPRECATION")
      val info = pm.getPackageInfo(ctx.getPackageName(), 0)
      @Suppress("DEPRECATION")
      val code = if (Build.VERSION.SDK_INT >= 28) info.getLongVersionCode() else info.versionCode.toLong()
      "${info.versionName}($code)"
    } catch (e: Throwable) {
      return "?"
    }
    appVer = v
    return v
  }

  // 모델 파일이 바뀌었는지 알아보는 표시(크기·시각)
  fun modelKey(ctx: Context): String {
    val dir = Store.dir(ctx)
    return "${Store.stamp(File(dir, "model.onnx"))}:${Store.stamp(File(dir, "model.json"))}"
  }

  private fun fresh(app: String, model: String) = JSONObject()
    .put("app", app).put("model", model)
    .put("cfg", 0).put("embedFails", 0).put("broken", false).put("hangs", 0)
    .put("ocrFails", 0).put("ocrOff", false).put("decodeFails", 0)
    .put("events", JSONArray())

  private class Cur(val s: JSONObject, val changed: Boolean)

  // 앱 버전·모델이 바뀌었으면 기록을 새로 시작해요. 잠금 안에서 불러요.
  private fun load(ctx: Context): Cur {
    val app = appVersion(ctx)
    val model = modelKey(ctx)
    val s = try {
      val t = Store.file(ctx, STATE).takeIf { it.exists() }?.readText()
      if (t.isNullOrBlank()) null else JSONObject(t)
    } catch (e: Throwable) {
      null
    }
    if (s == null || s.optString("app") != app) return Cur(fresh(app, model), true)
    if (s.optString("model") != model) {
      // 새 모델: AI 모델 쪽 기록만 처음부터(글자 읽기 기록은 그대로)
      s.put("model", model).put("cfg", 0).put("embedFails", 0).put("broken", false).put("hangs", 0)
      return Cur(s, true)
    }
    return Cur(s, false)
  }

  private fun current(ctx: Context): JSONObject = load(ctx).s

  private fun save(ctx: Context, s: JSONObject) {
    try { Store.rawWriteText(ctx, STATE, s.toString()) } catch (e: Throwable) {}
  }

  fun state(ctx: Context): JSONObject = try {
    Store.locked(ctx) {
      val c = load(ctx)
      if (c.changed) save(ctx, c.s)
      c.s
    }
  } catch (e: Throwable) {
    fresh("?", "?")
  }

  // 다른 프로세스(앱, 살펴보기)에서 엔진을 부르지 않고 상태만 볼 때
  fun peek(ctx: Context): JSONObject? = Store.readJson(ctx, STATE)

  fun cfg(ctx: Context): Int = state(ctx).optInt("cfg", 0).coerceIn(0, MAX_CFG)

  fun broken(ctx: Context): Boolean = state(ctx).optBoolean("broken", false)

  fun ocrOff(ctx: Context): Boolean = state(ctx).optBoolean("ocrOff", false)

  // 기다리는 시간 배수(1~3): 엔진이 너무 오래 걸려 끝낸 적이 있을수록 더 기다려요. 다른 프로세스에서 읽어요.
  fun slow(ctx: Context): Int {
    val g = peek(ctx) ?: return 1
    if (g.optString("app") != appVersion(ctx)) return 1
    return (1 + g.optInt("hangs", 0)).coerceIn(1, 3)
  }

  // 앱(또는 살펴보기)이 엔진을 끝내기 직전에 불러요: 다음 엔진이 이걸 보고 '멈춤'으로 세요.
  fun hang(ctx: Context, pid: Int, what: String) {
    try {
      Store.writeText(ctx, HANG, JSONObject().put("pid", pid).put("op", what).put("t", System.currentTimeMillis()).toString())
    } catch (e: Throwable) {
    }
  }

  private fun event(s: JSONObject, kind: String, op: String, detail: String) {
    val ev = s.optJSONArray("events") ?: JSONArray()
    val keep = JSONArray()
    val from = (ev.length() - 9).coerceAtLeast(0)
    for (i in from until ev.length()) keep.put(ev.get(i))
    keep.put(JSONObject().put("t", System.currentTimeMillis()).put("kind", kind).put("op", op)
      .put("cfg", s.optInt("cfg", 0)).put("detail", detail.take(300)))
    s.put("events", keep)
  }

  // 실패를 세고 다음 방식을 골라요. 잠금 안에서 불러요.
  private fun count(s: JSONObject, op: String, kind: String, detail: String) {
    event(s, kind, op, detail)
    when (op) {
      "load", "selftest", "embed" -> {
        val n = s.optInt("embedFails", 0) + 1
        s.put("embedFails", n)
        val next = s.optInt("cfg", 0) + 1
        if (next > MAX_CFG) s.put("broken", true) else s.put("cfg", next)
      }
      "ocr" -> {
        val n = s.optInt("ocrFails", 0) + 1
        s.put("ocrFails", n)
        if (n >= OCR_LIMIT) s.put("ocrOff", true)
      }
      "decode" -> s.put("decodeFails", s.optInt("decodeFails", 0) + 1)
    }
  }

  // 너무 오래 걸려서 끝낸 것: 방식은 그대로 두고 더 기다리게 해요. 여러 번이면 쉬어요.
  private fun countHang(s: JSONObject, op: String, detail: String) {
    event(s, "hang", op, detail)
    val n = s.optInt("hangs", 0) + 1
    s.put("hangs", n)
    if (n >= HANG_LIMIT) s.put("broken", true)
  }

  // 꺼지지는 않았지만 결과가 이상할 때(예: 자체 점검 실패) 다음 방식으로 바꿔요.
  fun fail(ctx: Context, op: String, detail: String) {
    try {
      Store.locked(ctx) {
        val s = current(ctx)
        count(s, op, "fail", detail)
        save(ctx, s)
      }
    } catch (e: Throwable) {
    }
  }

  // 사용자가 '다시 해 보기'를 누르면 처음 방식부터 다시 해요.
  fun reset(ctx: Context) {
    try {
      Store.locked(ctx) {
        val s = fresh(appVersion(ctx), modelKey(ctx))
        save(ctx, s)
      }
    } catch (e: Throwable) {
    }
  }

  fun begin(ctx: Context, op: String, cfg: Int) {
    try {
      Store.writeText(ctx, OP, JSONObject()
        .put("pid", Process.myPid()).put("op", op).put("cfg", cfg)
        .put("app", appVersion(ctx)).put("t", System.currentTimeMillis()).toString())
    } catch (e: Throwable) {
    }
  }

  fun end(ctx: Context) = Store.delete(ctx, OP)

  // 이 pid의 프로세스가 어떻게 끝났는지(안드로이드 11부터). 모르면 null
  private fun exitReason(ctx: Context, pid: Int): Int? {
    if (Build.VERSION.SDK_INT < 30 || pid <= 0) return null
    return try {
      val am = ctx.getSystemService(ActivityManager::class.java) ?: return null
      am.getHistoricalProcessExitReasons(ctx.getPackageName(), pid, 1)?.firstOrNull()?.getReason()
    } catch (e: Throwable) {
      null
    }
  }

  // 엔진이 켜질 때 불러요: 지난번 엔진이 일하던 중에 꺼졌는지 보고 기록해요.
  fun recover(ctx: Context) {
    try {
      Store.locked(ctx) {
        val f = Store.file(ctx, OP)
        val m = try { if (f.exists()) JSONObject(f.readText()) else null } catch (e: Throwable) { null }
        if (m != null && m.optInt("pid") != Process.myPid()) {
          f.delete()
          val s = current(ctx)
          val hf = Store.file(ctx, HANG)
          val h = try { if (hf.exists()) JSONObject(hf.readText()) else null } catch (e: Throwable) { null }
          hf.delete()
          if (m.optString("app") == s.optString("app") && h != null && h.optInt("pid") == m.optInt("pid")) {
            // 앱이 '너무 오래 걸려서' 끝낸 엔진이에요. 꺼짐으로 세지 않아요.
            countHang(s, m.optString("op"), "pid=${m.optInt("pid")} ${h.optString("op")}")
            save(ctx, s)
          } else if (m.optString("app") == s.optString("app")) {
            val r = exitReason(ctx, m.optInt("pid"))
            // 메모리가 모자라 휴대폰이 정리한 것·사용자가 멈춘 것·업데이트는 엔진 탓이 아니에요.
            val notOurs = r != null && r in setOf(3, 10, 11, 14, 15, 16)
            val op = m.optString("op")
            if (!notOurs) {
              val kind = when (r) { 5 -> "crash_native"; 4 -> "crash"; 6 -> "anr"; 2 -> "killed"; else -> "stopped" }
              count(s, op, kind, "pid=${m.optInt("pid")} reason=${r ?: -1}")
            } else {
              event(s, "ignored", op, "reason=$r")
            }
            save(ctx, s)
          }
        }
      }
    } catch (e: Throwable) {
    }
  }
}
