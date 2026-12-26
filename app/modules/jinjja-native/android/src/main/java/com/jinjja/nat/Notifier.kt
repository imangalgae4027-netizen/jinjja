package com.jinjja.nat

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

object Notifier {
  private const val CH_ALERT = "jinjja_alert"

  private fun channels(ctx: Context) {
    if (Build.VERSION.SDK_INT < 26) return
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    // 예전 버전(화면 녹화 방식)이 쓰던 알림 종류는 지워요.
    try { nm.deleteNotificationChannel("jinjja_monitor"); nm.deleteNotificationChannel("jinjja_restart") } catch (ex: Exception) {}
    nm.createNotificationChannel(NotificationChannel(CH_ALERT, "AI 영상 알림", NotificationManager.IMPORTANCE_HIGH).apply {
      description = "AI로 만든 것 같은 영상이나 돈 얘기가 보이면 알려 드려요."
    })
  }

  private fun flags() = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

  // 앱 열기(jinjja:// 주소로 열어서 어느 화면인지 알려 줘요)
  fun openApp(ctx: Context, path: String, code: Int): PendingIntent {
    val i = Intent(Intent.ACTION_VIEW, Uri.parse("jinjja://$path")).setPackage(ctx.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    val target = if (i.resolveActivity(ctx.packageManager) != null) i else (ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: i)
    return PendingIntent.getActivity(ctx, code, target, flags())
  }

  private fun action(ctx: Context, action: String, id: String, y: Int, code: Int): PendingIntent {
    val i = Intent(ctx, ActionReceiver::class.java).setAction(action).putExtra("id", id).putExtra("y", y)
    return PendingIntent.getBroadcast(ctx, code, i, flags())
  }

  fun alert(ctx: Context, id: String, title: String, text: String, why: String = "") {
    channels(ctx)
    val base = (id.hashCode() and 0xffff) * 4 + 100
    val n = NotificationCompat.Builder(ctx, CH_ALERT)
      .setSmallIcon(R.drawable.jinjja_stat)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text + (if (why.isNotEmpty()) "\n왜: $why" else "") + "\n돈을 보내거나 앱을 깔기 전에 꼭 가족에게 물어보세요."))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
      .setAutoCancel(true)
      .setContentIntent(openApp(ctx, "alert/$id", base))
      .addAction(0, "AI 맞아요", action(ctx, ActionReceiver.FEEDBACK, id, 1, base + 1))
      .addAction(0, "아니에요", action(ctx, ActionReceiver.FEEDBACK, id, 0, base + 2))
      .build()
    try { NotificationManagerCompat.from(ctx).notify(id.hashCode(), n) } catch (ex: SecurityException) {}
  }

  fun cancel(ctx: Context, id: String) {
    NotificationManagerCompat.from(ctx).cancel(id.hashCode())
  }
}
