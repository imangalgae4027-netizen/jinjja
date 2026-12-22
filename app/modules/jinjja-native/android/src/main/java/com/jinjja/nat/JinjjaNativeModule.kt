package com.jinjja.nat

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// 자바스크립트에서 부르는 기능 (app/src/ai/native.ts)
class JinjjaNativeModule : Module() {
  private val requestCode = 7310
  private var pending: Promise? = null

  private val ctx: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("JinjjaNative")

    Events("onAlert", "onMonitor", "onFeedback", "onLearn")

    OnCreate {
      MonitorService.listener = { name, body ->
        try { sendEvent(name, body) } catch (ex: Throwable) {}
      }
    }

    OnDestroy {
      MonitorService.listener = null
    }

    // 앱과 감시 서비스가 함께 쓰는 폴더 (file:// 주소, 끝에 /)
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

    Function("monitorSupported") { Build.VERSION.SDK_INT >= 29 }

    Function("usageAccessGranted") { Apps.hasAccess(ctx) }

    Function("openUsageAccessSettings") {
      val i = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      try {
        i.data = Uri.parse("package:" + ctx.packageName)
        ctx.startActivity(i)
      } catch (ex: Exception) {
        ctx.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
    }

    // 화면 녹화 허락 창을 띄우고, 허락하면 감시 서비스를 켜요. 허락하면 true
    AsyncFunction("startMonitor") { promise: Promise ->
      if (MonitorService.running) {
        promise.resolve(true)
        return@AsyncFunction
      }
      val act = appContext.currentActivity
      if (act == null) {
        promise.reject(CodedException("no_activity", "앱 화면이 보일 때 다시 눌러 주세요.", null))
        return@AsyncFunction
      }
      val mpm = act.getSystemService(MediaProjectionManager::class.java)
      if (mpm == null) {
        promise.reject(CodedException("unsupported", "이 휴대폰은 화면 녹화를 지원하지 않아요.", null))
        return@AsyncFunction
      }
      pending?.resolve(false)
      pending = promise
      act.startActivityForResult(mpm.createScreenCaptureIntent(), requestCode)
    }.runOnQueue(Queues.MAIN)

    Function("stopMonitor") {
      try {
        ctx.startService(Intent(ctx, MonitorService::class.java).setAction(MonitorService.ACTION_STOP))
      } catch (ex: Exception) {
        MonitorService.instance?.stopFromOutside()
      }
      true
    }

    Function("monitorState") {
      mapOf(
        "running" to MonitorService.running,
        "reason" to MonitorService.reason,
        "since" to MonitorService.since.toDouble(),
        "scans" to MonitorService.scans,
        "alerts" to MonitorService.alerts,
      )
    }

    // 알림 기록(JSON 줄 묶음)
    Function("readAlerts") { Store.readLines(ctx, "alerts.jsonl").joinToString("\n") }

    // 감시 서비스가 모아 둔 '배울 예시'를 가져오고 비워요.
    Function("takeQueue") { Store.takeText(ctx, "queue.jsonl") }

    AsyncFunction("feedback") { id: String, y: Int -> Feedback.apply(ctx, id, y) }

    Function("clearAlerts") {
      Store.writeLines(ctx, "alerts.jsonl", emptyList())
      Store.file(ctx, "thumbs").listFiles()?.forEach { it.delete() }
      true
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != requestCode) return@OnActivityResult
      val p = pending ?: return@OnActivityResult
      pending = null
      val data = payload.data
      if (payload.resultCode != Activity.RESULT_OK || data == null) {
        p.resolve(false)
        return@OnActivityResult
      }
      val i = Intent(ctx, MonitorService::class.java)
        .putExtra(MonitorService.EXTRA_CODE, payload.resultCode)
        .putExtra(MonitorService.EXTRA_DATA, data)
      try {
        ContextCompat.startForegroundService(ctx, i)
        p.resolve(true)
      } catch (ex: Exception) {
        p.reject(CodedException("start_failed", ex.message, ex))
      }
    }
  }
}
