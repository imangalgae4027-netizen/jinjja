package com.jinjja.nat

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// 자바스크립트에서 부르는 기능 (app/modules/jinjja-native/index.ts)
class JinjjaNativeModule : Module() {
  private val ctx: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("JinjjaNative")

    Events("onAlert", "onMonitor", "onFeedback", "onLearn")

    OnCreate {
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

    // model.onnx + model.json을 다시 읽어요.
    AsyncFunction("loadModel") {
      val ok = try { Detector.ensure(Store.dir(ctx), force = true) } catch (ex: Exception) { throw CodedException("model_failed", ex.message, ex) }
      mapOf("ok" to ok, "dim" to Detector.dim())
    }

    // 사진 → 요약값(길이 1). rect: [x, y, w, h] 비율, 없으면 전체 가운데 정사각형
    AsyncFunction("embed") { uri: String, rect: List<Double>? ->
      if (!Detector.ensure(Store.dir(ctx))) throw CodedException("no_model", "AI 모델이 아직 없어요.", null)
      val bmp = Decode.load(ctx, uri)
      try {
        val r = rect?.takeIf { it.size == 4 }?.map { it.toFloat() }?.toFloatArray()
        Detector.embed(Decode.pixels(bmp), bmp.width, bmp.height, r).map { it.toDouble() }
      } finally {
        bmp.recycle()
      }
    }

    // 사진 속 글자(줄 단위)
    AsyncFunction("readText") { uri: String ->
      val bmp = Decode.load(ctx, uri, 2048)
      try { TextReader.lines(bmp) } finally { bmp.recycle() }
    }

    // 항상 살펴보기는 안드로이드 11부터 돼요(접근성으로 화면 한 장 보기).
    Function("monitorSupported") { Build.VERSION.SDK_INT >= 30 }

    // 접근성에서 '진짜일까 자동 살펴보기'가 켜져 있는지
    Function("watchEnabled") { ScreenWatchService.enabled(ctx) }

    // 휴대폰 설정의 접근성 화면을 열어요. 몇몇 휴대폰은 목록에서 진짜일까를 바로 표시해 줘요.
    Function("openWatchSettings") {
      val key = ComponentName(ctx, ScreenWatchService::class.java).flattenToString()
      val args = Bundle()
      args.putString(":settings:fragment_args_key", key)
      val i = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        .putExtra(":settings:fragment_args_key", key)
        .putExtra(":settings:show_fragment_args", args)
      try {
        ctx.startActivity(i)
        true
      } catch (ex: Exception) {
        false
      }
    }

    // 앱에서 끄기: 접근성 서비스가 스스로 꺼져요.
    Function("stopWatch") {
      val s = ScreenWatchService.instance
      if (s != null) {
        s.disableSelf()
        true
      } else {
        false
      }
    }

    Function("monitorState") {
      mapOf(
        "running" to ScreenWatchService.running,
        "enabled" to ScreenWatchService.enabled(ctx),
        "reason" to ScreenWatchService.reason,
        "since" to ScreenWatchService.since.toDouble(),
        "scans" to ScreenWatchService.scans,
        "alerts" to ScreenWatchService.alerts,
      )
    }

    // 알림 기록(JSON 줄 묶음)
    Function("readAlerts") { Store.readLines(ctx, "alerts.jsonl").joinToString("\n") }

    // 항상 살펴보기가 모아 둔 '배울 예시'를 가져오고 비워요.
    Function("takeQueue") { Store.takeText(ctx, "queue.jsonl") }

    AsyncFunction("feedback") { id: String, y: Int -> Feedback.apply(ctx, id, y) }

    Function("clearAlerts") {
      Store.writeLines(ctx, "alerts.jsonl", emptyList())
      Store.file(ctx, "thumbs").listFiles()?.forEach { it.delete() }
      true
    }
  }
}
