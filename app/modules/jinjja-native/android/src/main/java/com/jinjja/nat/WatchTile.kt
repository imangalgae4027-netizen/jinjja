package com.jinjja.nat

import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.annotation.RequiresApi

// 빠른 설정 타일: 화면 위에서 알림창을 내려 '진짜일까'를 누르면 항상 살펴보기를 켜고 꺼요.
// 앱을 열거나 휴대폰 설정에 갈 필요가 없어요(접근성은 켠 채로, 앱의 끄기·켜기와 같은 pause.flag를 써요).
// 접근성이 아직 꺼져 있으면 앱을 열어 켜는 방법을 보여 드려요. 안드로이드 11부터(그 전에는 항상 살펴보기가 없어요).
@RequiresApi(24)
class WatchTile : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    refresh()
  }

  override fun onClick() {
    super.onClick()
    if (Build.VERSION.SDK_INT < 30) return
    if (!ScreenWatchService.enabled(this)) {
      if (isLocked()) unlockAndRun { openApp() } else openApp()
      return
    }
    try {
      if (Store.file(this, ScreenWatchService.PAUSE_FLAG).exists()) Store.delete(this, ScreenWatchService.PAUSE_FLAG)
      else Store.writeText(this, ScreenWatchService.PAUSE_FLAG, System.currentTimeMillis().toString())
    } catch (e: Throwable) {}
    refresh()
  }

  private fun refresh() {
    val t = getQsTile() ?: return
    val on = Build.VERSION.SDK_INT >= 30
    val enabled = on && ScreenWatchService.enabled(this)
    val paused = Store.file(this, ScreenWatchService.PAUSE_FLAG).exists()
    t.setLabel("진짜일까")
    t.setState(if (!on) Tile.STATE_UNAVAILABLE else if (enabled && !paused) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE)
    val sub = when {
      !on -> "안드로이드 11부터"
      !enabled -> "눌러서 켜는 방법 보기"
      paused -> "꺼져 있어요"
      else -> "지켜보는 중"
    }
    if (Build.VERSION.SDK_INT >= 29) t.setSubtitle(sub)
    t.setContentDescription("진짜일까 항상 살펴보기, $sub")
    t.updateTile()
  }

  private fun openApp() {
    val i = Intent(Intent.ACTION_VIEW, Uri.parse("jinjja://monitor")).setPackage(getPackageName())
    val target = (if (i.resolveActivity(getPackageManager()) != null) i else getPackageManager().getLaunchIntentForPackage(getPackageName()))
      ?: return
    target.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (Build.VERSION.SDK_INT >= 34) {
      val pi = PendingIntent.getActivity(this, 7, target, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      startActivityAndCollapse(pi)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(target)
    }
  }
}
