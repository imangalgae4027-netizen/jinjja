package com.jinjja.nat

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.widget.Toast
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// 자바스크립트에서 부르는 기능 (app/modules/jinjja-native/index.ts)
// 항상 살펴보기는 다른 프로세스(:watch)에서 돌아서, 상태·쉬기는 파일(watch.json, pause.flag)로 주고받아요.
class JinjjaNativeModule : Module() {
  // 앱에서 켜고 끄면 빠른 설정 타일 모양도 바로 맞춰요.
  private fun refreshTile() {
    try { android.service.quicksettings.TileService.requestListeningState(ctx, ComponentName(ctx, WatchTile::class.java)) } catch (e: Throwable) {}
  }

  private val ctx: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val main = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("JinjjaNative")

    Events("onAlert", "onMonitor", "onFeedback", "onLearn")

    OnCreate {
      try { Diag.install(ctx, "app") } catch (ex: Throwable) {}
      ScreenWatchService.listener = { name, body ->
        try { sendEvent(name, body) } catch (ex: Throwable) {}
      }
    }

    OnDestroy {
      ScreenWatchService.listener = null
    }

    // 앱과 항상 살펴보기가 함께 쓰는 폴더 (file:// 주소, 끝에 /)
    Function("dataDir") {
      Uri.fromFile(Store.dir(ctx)).toString().trimEnd('/') + "/"
    }

    // 받아 둔 모델 파일이 제대로 있는지만 봐요. 큰 모델은 처음 검사할 때 메모리에 올려요(앱이 빨리 켜져요).
    AsyncFunction("loadModel") {
      val dim = Detector.check(Store.dir(ctx))
      mapOf("ok" to (dim > 0), "dim" to dim, "error" to Detector.lastError)
    }

    // 사진 → 요약값(길이 1). rect: [x, y, w, h] 비율, 없으면 전체 가운데 정사각형
    // 사진 풀기와 AI 모델 돌리기는 AI 엔진(:engine)이 해요. 엔진에 문제가 생겨도 앱은 꺼지지 않아요.
    AsyncFunction("embed") { uri: String, rect: List<Double>? ->
      try {
        if (Detector.check(Store.dir(ctx)) <= 0) throw CodedException("no_model", "AI 모델을 아직 쓸 수 없어요.", null)
        val r = rect?.takeIf { it.size == 4 }?.map { it.toFloat() }?.toFloatArray()
        Engine.embedUri(ctx, uri, r).map { it.toDouble() }
      } catch (e: CodedException) {
        throw e
      } catch (e: Engine.Err) {
        throw CodedException(e.code, e.message ?: e.code, null)
      } catch (e: Throwable) {
        throw CodedException("embed_failed", e.message ?: e.toString(), null)
      }
    }

    // 검사가 끝나면 엔진이 기억해 둔 사진을 놓아줘요.
    Function("forgetImage") {
      try { Engine.forget(ctx) } catch (e: Throwable) {}
      true
    }

    // 사진 속 글자(줄 단위). 글자 읽기도 AI 엔진이 해요.
    AsyncFunction("readText") { uri: String ->
      try {
        Engine.readTextUri(ctx, uri)
      } catch (e: Throwable) {
        emptyList<String>()
      }
    }

    // AI 엔진 상태: 여러 번 멈춰서 쉬는지, 글자 읽기를 껐는지, 어떤 방식을 쓰는지
    Function("engineState") {
      val g = Guard.peek(ctx)
      val same = g != null && g.optString("app") == Guard.appVersion(ctx) && g.optString("model") == Guard.modelKey(ctx)
      val ev = g?.optJSONArray("events")
      val last = if (ev != null && ev.length() > 0) ev.optJSONObject(ev.length() - 1) else null
      mapOf(
        "broken" to (same && g?.optBoolean("broken", false) == true),
        "ocrOff" to (g?.optBoolean("ocrOff", false) == true && g.optString("app") == Guard.appVersion(ctx)),
        "cfg" to (if (same) g?.optInt("cfg", 0) ?: 0 else 0),
        "fails" to (if (same) g?.optInt("embedFails", 0) ?: 0 else 0),
        "last" to (last?.toString() ?: ""),
      )
    }

    // 이 휴대폰에서 AI 엔진 점검. 설치 뒤 한 번, 새 모델이 온 뒤 한 번 불러요(사진·화면은 쓰지 않아요).
    //  1) 정해진 무늬로 AI 모델 계산  2) 앱이 그린 글자 그림으로 글자 읽기  3) 같은 그림 파일로 사진 열기 + AI 모델
    AsyncFunction("checkEngine") {
      val c = Engine.selfCheck(ctx, false)
      var ocr = ""
      var photo = ""
      if (c.ok) {
        val f = java.io.File(ctx.getCacheDir(), "engine-check.png")
        try {
          val bmp = android.graphics.Bitmap.createBitmap(720, 220, android.graphics.Bitmap.Config.ARGB_8888)
          val cv = android.graphics.Canvas(bmp)
          cv.drawColor(android.graphics.Color.WHITE)
          val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
          paint.setColor(android.graphics.Color.BLACK)
          paint.setTextSize(64f)
          cv.drawText("AI 생성 2468", 40f, 140f, paint)
          java.io.FileOutputStream(f).use { out -> bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, out) }
          bmp.recycle()
          ocr = try {
            val lines = Engine.readTextFile(ctx, f.absolutePath, false)
            if (lines.any { it.contains("2468") }) "ok" else "읽은 글자: " + lines.joinToString(" / ").take(80)
          } catch (e: Engine.Err) {
            "${e.code}: ${e.message ?: ""}".take(160)
          }
          photo = try {
            val e = Engine.embedUri(ctx, Uri.fromFile(f).toString(), null)
            if (e.isNotEmpty() && e.all { !it.isNaN() }) "ok" else "계산 결과가 비었어요"
          } catch (e: Engine.Err) {
            "${e.code}: ${e.message ?: ""}".take(160)
          }
        } catch (e: Throwable) {
          if (ocr.isEmpty()) ocr = e.toString().take(160)
          if (photo.isEmpty()) photo = e.toString().take(160)
        } finally {
          try { Engine.forget(ctx) } catch (e: Throwable) {}
          f.delete()
        }
      }
      mapOf("ok" to (c.ok && (photo.isEmpty() || photo == "ok")), "ms" to c.ms.toDouble(), "cos" to (if (c.cos.isNaN()) -1.0 else c.cos),
        "error" to (if (c.ok && photo.isNotEmpty() && photo != "ok") "photo: $photo" else c.error),
        "ocr" to ocr, "photo" to photo, "cfg" to (Guard.peek(ctx)?.optInt("cfg", 0) ?: 0))
    }

    // '다시 해 보기': 엔진 기록을 지우고 처음 방식부터 다시 해요.
    AsyncFunction("resetEngine") {
      try { Engine.reset(ctx) } catch (e: Throwable) {}
      true
    }

    // 항상 살펴보기는 안드로이드 11부터 돼요(접근성으로 화면 한 장 보기).
    Function("monitorSupported") { Build.VERSION.SDK_INT >= 30 }

    // 접근성에서 '진짜일까 자동 살펴보기'가 켜져 있는지
    Function("watchEnabled") { ScreenWatchService.enabled(ctx) }

    // 휴대폰 설정의 접근성 화면을 열어요. 몇몇 휴대폰은 목록에서 진짜일까를 바로 표시해 줘요.
    // guide: 설정 화면 위에 잠깐 띄울 안내 문구(무엇을 누르면 되는지)
    Function("openWatchSettings") { guide: String? ->
      val key = ComponentName(ctx, ScreenWatchService::class.java).flattenToString()
      val args = Bundle()
      args.putString(":settings:fragment_args_key", key)
      val i = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        .putExtra(":settings:fragment_args_key", key)
        .putExtra(":settings:show_fragment_args", args)
      try {
        ctx.startActivity(i)
        toast(guide)
        true
      } catch (ex: Exception) {
        false
      }
    }

    // 앱 정보 화면(⋮ → 제한된 설정 허용)을 열어요.
    Function("openAppInfo") { guide: String? ->
      val i = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + ctx.getPackageName()))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        ctx.startActivity(i)
        toast(guide)
        true
      } catch (ex: Exception) {
        false
      }
    }

    // 앱에서 끄기: 접근성은 켠 채로 두고 살펴보기만 쉬어요(pause.flag). 다시 켤 때 휴대폰 설정에 안 가도 돼요.
    Function("stopWatch") {
      Store.writeText(ctx, ScreenWatchService.PAUSE_FLAG, System.currentTimeMillis().toString())
      Store.delete(ctx, "stop.flag")
      refreshTile()
      true
    }

    // 앱에서 켜기: 쉬던 살펴보기를 깨워요. 접근성이 켜져 있으면 true(그러면 설정에 갈 필요가 없어요).
    Function("startWatch") {
      Store.delete(ctx, ScreenWatchService.PAUSE_FLAG)
      Store.delete(ctx, "stop.flag")
      refreshTile()
      ScreenWatchService.enabled(ctx)
    }

    // 빠른 설정 타일 추가를 휴대폰에 부탁해요(안드로이드 13부터는 '추가할까요?' 창이 떠요).
    // 결과: added(추가됨) · already(이미 있어요) · no(추가 안 함) · manual(직접 추가: 13 미만) · error
    AsyncFunction("addTile") { promise: Promise ->
      if (Build.VERSION.SDK_INT < 33) {
        promise.resolve("manual")
        return@AsyncFunction
      }
      try {
        val sbm = ctx.getSystemService(android.app.StatusBarManager::class.java)
        sbm.requestAddTileService(
          ComponentName(ctx, WatchTile::class.java), "진짜일까",
          android.graphics.drawable.Icon.createWithResource(ctx, R.drawable.jinjja_stat),
          java.util.concurrent.Executor { r -> r.run() },
        ) { code ->
          promise.resolve(when (code) {
            android.app.StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ADDED -> "added"
            android.app.StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_ALREADY_ADDED -> "already"
            android.app.StatusBarManager.TILE_ADD_REQUEST_RESULT_TILE_NOT_ADDED -> "no"
            else -> "error:$code"
          })
        }
      } catch (e: Throwable) {
        promise.resolve("error:" + (e.message ?: e.javaClass.simpleName).take(80))
      }
    }

    Function("monitorState") {
      val enabled = ScreenWatchService.enabled(ctx)
      val j = Store.readJson(ctx, "watch.json")
      val pid = j?.optInt("pid", 0) ?: 0
      val alive = j != null && j.optBoolean("running", false) && Diag.alive(ctx, pid, ctx.getPackageName() + ":watch")
      val paused = Store.file(ctx, ScreenWatchService.PAUSE_FLAG).exists()
      mapOf(
        "running" to (enabled && alive && !paused),
        "enabled" to enabled,
        "paused" to (enabled && paused),
        "reason" to (j?.optString("reason", "") ?: ""),
        "since" to (j?.optLong("since", 0L) ?: 0L).toDouble(),
        "scans" to (j?.optInt("scans", 0) ?: 0),
        "alerts" to (j?.optInt("alerts", 0) ?: 0),
        "model" to (j?.optString("model", "") ?: ""),
        "engine" to (j?.optString("engine", "") ?: ""),
        "inferMs" to (j?.optLong("inferMs", 0L) ?: 0L).toDouble(),
        "sceneMs" to (j?.optLong("sceneMs", 0L) ?: 0L).toDouble(),
      )
    }

    // 어디서 설치했는지(APK로 깔면 안드로이드 13부터 '제한된 설정'이 나와요)
    Function("installInfo") {
      var installer: String? = null
      try {
        installer = if (Build.VERSION.SDK_INT >= 30) {
          ctx.getPackageManager().getInstallSourceInfo(ctx.getPackageName()).getInstallingPackageName()
        } else {
          @Suppress("DEPRECATION")
          ctx.getPackageManager().getInstallerPackageName(ctx.getPackageName())
        }
      } catch (e: Throwable) {
      }
      val stores = setOf("com.android.vending", "com.sec.android.app.samsungapps", "com.google.android.feedback")
      mapOf(
        "installer" to (installer ?: ""),
        "sideloaded" to (installer == null || installer !in stores),
        "sdk" to Build.VERSION.SDK_INT,
        "device" to "${Build.MANUFACTURER} ${Build.MODEL}",
      )
    }

    // since(밀리초) 이후에 앱이나 살펴보기가 문제로 끝난 기록(JSON 배열 글자)
    Function("problems") { since: Double -> Diag.problems(ctx, since.toLong()) }

    // 알림 기록(JSON 줄 묶음)
    Function("readAlerts") { Store.readLines(ctx, "alerts.jsonl").joinToString("\n") }

    // 항상 살펴보기가 모아 둔 '배울 예시'를 가져오고 비워요.
    Function("takeQueue") { Store.takeText(ctx, "queue.jsonl") }

    AsyncFunction("feedback") { id: String, y: Int -> Feedback.apply(ctx, id, y) }

    Function("clearAlerts") {
      Store.locked(ctx) {
        Store.rawWriteLines(ctx, "alerts.jsonl", emptyList())
        Store.file(ctx, "thumbs").listFiles()?.forEach { it.delete() }
      }
      true
    }
  }

  private fun toast(text: String?) {
    if (text.isNullOrBlank()) return
    val app = ctx.getApplicationContext() ?: ctx
    // 설정 화면이 열린 뒤에 보이도록 조금 기다렸다가 띄워요.
    main.postDelayed({ try { Toast.makeText(app, text, Toast.LENGTH_LONG).show() } catch (e: Throwable) {} }, 600L)
  }
}
