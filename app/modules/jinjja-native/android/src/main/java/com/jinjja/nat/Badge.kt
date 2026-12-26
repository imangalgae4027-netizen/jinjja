package com.jinjja.nat

import android.content.Context
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// 화면 구석의 작은 표시. 접근성 서비스가 띄우는 창이라 '다른 앱 위에 표시' 권한이 따로 필요 없어요.
// 손가락으로 끌어 옮길 수 있고, 누르면 진짜일까 앱이 열려요. 모든 함수는 메인 스레드에서 불러요.
class Badge(private val ctx: Context, private val onTap: () -> Unit) {
  companion object {
    const val REST = 0 // 쉬는 중, 모델 없음
    const val NONE = 1 // 사진·영상 없음, 볼 수 없는 화면
    const val LOW = 2  // AI 흔적 적어요
    const val SUS = 3  // AI 의심
    const val AI = 4   // AI 같아요, AI 표시 있어요
    const val UNSURE = 5 // 판단이 어려워요
    const val CHECK = 6  // 살펴보는 중(새 영상이 떠서 AI가 계산하는 동안)
  }

  private val wm: WindowManager? = ctx.getSystemService(WindowManager::class.java)
  private val prefs = ctx.getSharedPreferences("jinjja_badge", Context.MODE_PRIVATE)
  private val density = ctx.resources.displayMetrics.density
  private var root: LinearLayout? = null
  private var dot: View? = null
  private var label: TextView? = null
  private var attached = false
  private var state = -1
  private var text = ""
  private val lp = WindowManager.LayoutParams(
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.WRAP_CONTENT,
    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
      WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
    PixelFormat.TRANSLUCENT,
  )

  // 화면에서 표시가 차지하는 자리(픽셀). 화면을 볼 때 이 자리는 빼고 봐요.
  @Volatile var left = 0
  @Volatile var top = 0
  @Volatile var width = 0
  @Volatile var height = 0
  @Volatile var visible = false

  init {
    lp.gravity = Gravity.TOP or Gravity.START
    lp.x = prefs.getInt("x", dp(12))
    lp.y = prefs.getInt("y", (screenH() * 0.2).roundToInt())
  }

  private fun dp(v: Int): Int = (v * density).roundToInt()
  private fun dpk(v: Int): Int = (v * density * k).roundToInt()

  // 크게 보기(글씨·점·여백 1.35배). 눈이 불편한 분을 위해 앱 설정에서 켜요.
  private var k = 1f
  fun setBig(on: Boolean) {
    val nk = if (on) 1.35f else 1f
    if (nk == k) return
    k = nk
    sizeUp()
  }

  private fun sizeUp() {
    val r = root ?: return
    r.setPadding(dpk(12), dpk(7), dpk(14), dpk(7))
    val dl = LinearLayout.LayoutParams(dpk(11), dpk(11))
    dl.setMarginEnd(dpk(8))
    dot?.setLayoutParams(dl)
    label?.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f * k)
    if (state >= 0) { val s0 = state; val t0 = text; state = -1; set(s0, t0) }
    r.post { remember(); fit() }
  }
  private fun screenW(): Int = ctx.resources.displayMetrics.widthPixels
  private fun screenH(): Int = ctx.resources.displayMetrics.heightPixels

  private fun pill(color: Int): GradientDrawable {
    val g = GradientDrawable()
    g.setShape(GradientDrawable.RECTANGLE)
    g.setCornerRadius(dpk(20).toFloat())
    g.setColor(color)
    return g
  }

  private fun circle(color: Int): GradientDrawable {
    val g = GradientDrawable()
    g.setShape(GradientDrawable.OVAL)
    g.setColor(color)
    return g
  }

  private fun build(): LinearLayout {
    val r = LinearLayout(ctx)
    r.setOrientation(LinearLayout.HORIZONTAL)
    r.setGravity(Gravity.CENTER_VERTICAL)
    r.setPadding(dpk(12), dpk(7), dpk(14), dpk(7))
    val d = View(ctx)
    val dl = LinearLayout.LayoutParams(dpk(11), dpk(11))
    dl.setMarginEnd(dpk(8))
    r.addView(d, dl)
    val t = TextView(ctx)
    t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f * k)
    t.setTypeface(Typeface.DEFAULT_BOLD)
    t.setMaxLines(1)
    r.addView(t, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT))
    r.setOnTouchListener(Drag())
    root = r
    dot = d
    label = t
    return r
  }

  fun show() {
    if (attached) return
    val r = root ?: build()
    if (state < 0) set(REST, "살펴보는 중…")
    try {
      wm?.addView(r, lp)
      attached = true
      visible = true
    } catch (e: Exception) {
      attached = false
      visible = false
    }
    r.post { remember() }
  }

  fun hide() {
    if (!attached) return
    try { wm?.removeView(root) } catch (e: Exception) {}
    attached = false
    visible = false
  }

  fun set(s: Int, t: String) {
    if (root == null) build()
    if (s == state && t == text) return
    state = s
    text = t
    val bg: Int
    val fg: Int
    val dc: Int
    when (s) {
      AI -> { bg = 0xEEDC2626.toInt(); fg = 0xFFFFFFFF.toInt(); dc = 0xFFFFFFFF.toInt() }
      SUS -> { bg = 0xEEF59E0B.toInt(); fg = 0xFF1F1300.toInt(); dc = 0xFF1F1300.toInt() }
      LOW -> { bg = 0xDD0F2A2E.toInt(); fg = 0xFFFFFFFF.toInt(); dc = 0xFF5EEAD4.toInt() }
      NONE -> { bg = 0xB3000000.toInt(); fg = 0xFFE5E7EB.toInt(); dc = 0xFF9CA3AF.toInt() }
      UNSURE -> { bg = 0xDD1E293B.toInt(); fg = 0xFFFFFFFF.toInt(); dc = 0xFF93C5FD.toInt() }
      CHECK -> { bg = 0xB3000000.toInt(); fg = 0xFFFFFFFF.toInt(); dc = 0xFF60A5FA.toInt() }
      else -> { bg = 0x99000000.toInt(); fg = 0xFFD1D5DB.toInt(); dc = 0xFF6B7280.toInt() }
    }
    root?.setBackground(pill(bg))
    dot?.setBackground(circle(dc))
    label?.setTextColor(fg)
    label?.setText(t)
    root?.setContentDescription("진짜일까: $t")
    root?.post { remember() }
  }

  private fun remember() {
    val r = root ?: return
    if (!attached) return
    val loc = IntArray(2)
    r.getLocationOnScreen(loc)
    left = loc[0]
    top = loc[1]
    width = r.getWidth()
    height = r.getHeight()
  }

  // 화면을 돌리거나 크기가 바뀌면 표시가 화면 밖으로 나가지 않게 다시 맞춰요.
  fun fit() {
    if (attached) place()
  }

  private fun place() {
    val r = root ?: return
    lp.x = min(max(0, lp.x), max(0, screenW() - r.getWidth()))
    lp.y = min(max(0, lp.y), max(0, screenH() - r.getHeight()))
    if (attached) {
      try { wm?.updateViewLayout(r, lp) } catch (e: Exception) {}
    }
    r.post { remember() }
  }

  // 끌면 옮기고, 살짝 누르면 앱을 열어요.
  private inner class Drag : View.OnTouchListener {
    private var downX = 0f
    private var downY = 0f
    private var startX = 0
    private var startY = 0
    private var moved = false
    private val slop = ViewConfiguration.get(ctx).getScaledTouchSlop()

    override fun onTouch(v: View, e: MotionEvent): Boolean {
      try {
        touch(v, e)
      } catch (ex: Throwable) {
      }
      return true
    }

    private fun touch(v: View, e: MotionEvent) {
      when (e.getActionMasked()) {
        MotionEvent.ACTION_DOWN -> {
          downX = e.getRawX()
          downY = e.getRawY()
          startX = lp.x
          startY = lp.y
          moved = false
        }
        MotionEvent.ACTION_MOVE -> {
          val dx = e.getRawX() - downX
          val dy = e.getRawY() - downY
          if (!moved && (abs(dx) > slop || abs(dy) > slop)) moved = true
          if (moved) {
            lp.x = startX + dx.roundToInt()
            lp.y = startY + dy.roundToInt()
            place()
          }
        }
        MotionEvent.ACTION_UP -> {
          if (moved) {
            prefs.edit().putInt("x", lp.x).putInt("y", lp.y).apply()
          } else {
            v.performClick()
            onTap()
          }
        }
      }
    }
  }
}
