package com.jinjja.testfeed;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.RadialGradient;
import android.graphics.Shader;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import java.util.Random;

/**
 * 속도 재기용 시험 화면(가상 폰 점검에서만 써요). 사람 사진 없이 사진처럼 보이는 무늬를 그려요.
 *  mode=photo: 화면 가득 멈춘 사진 · part: 글자 사이에 사진(피드처럼) · video: 화면 가득 움직이는 장면
 *  every 밀리초마다 새 장면, scenes개를 보여 준 뒤 글자만 있는 화면으로 끝나요.
 *  장면이 처음 그려진 때를 logcat(JINJJA_FEED)에 남겨요: "scene 3 mode=video at=1735200000000"
 */
public class Feed extends Activity {
  static final String TAG = "JINJJA_FEED";
  final Handler h = new Handler(Looper.getMainLooper());
  String mode = "photo";
  long every = 7000;
  int scenes = 4;
  boolean scroll = false;
  int scene = 0;
  int frame = 0;
  int drawnScene = -1;
  Bitmap pic;
  V view;

  @Override
  protected void onCreate(Bundle b) {
    super.onCreate(b);
    requestWindowFeature(Window.FEATURE_NO_TITLE);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    view = new V();
    setContentView(view);
    read(getIntent());
  }

  @Override
  protected void onNewIntent(Intent i) {
    super.onNewIntent(i);
    read(i);
  }

  void read(Intent i) {
    String m = i.getStringExtra("mode");
    mode = m != null ? m : "photo";
    every = i.getLongExtra("every", 7000L);
    scenes = i.getIntExtra("scenes", 4);
    scroll = i.getBooleanExtra("scroll", false);
    h.removeCallbacksAndMessages(null);
    scene = 0;
    h.postDelayed(next, 300L);
  }

  final Runnable next = new Runnable() {
    @Override
    public void run() {
      if (scene >= scenes) {
        pic = null;
        mode = "done";
        view.invalidate();
        Log.i(TAG, "done at=" + System.currentTimeMillis());
        return;
      }
      scene++;
      frame = 0;
      int w = Math.max(1, view.getWidth()), hh = Math.max(1, view.getHeight());
      boolean part = "part".equals(mode);
      boolean video = "video".equals(mode);
      pic = make(scene * 7919 + mode.length() * 31, video ? w + 400 : w, part ? hh * 2 / 5 : (video ? hh + 400 : hh));
      // scroll: 사람이 피드를 넘길 때처럼 살짝 밀어요(휴대폰이 '화면을 넘겼다'는 신호를 보내요)
      if (scroll) view.scrollTo(0, (scene % 2) * 2);
      view.invalidate();
      h.postDelayed(next, every);
      if (video) h.postDelayed(anim, 66L);
    }
  };

  final Runnable anim = new Runnable() {
    @Override
    public void run() {
      if (!"video".equals(mode) || pic == null) return;
      frame++;
      view.invalidate();
      h.postDelayed(anim, 66L);
    }
  };

  /** 사진처럼 보이는 무늬: 하늘·땅 같은 그러데이션 + 부드러운 덩어리 + 잔무늬(칸마다 중간 밝기가 고르게 있게). */
  static Bitmap make(int seed, int w, int h) {
    Random r = new Random(seed);
    Bitmap b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
    Canvas c = new Canvas(b);
    Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
    p.setShader(new LinearGradient(0, 0, 0, h, hsv(r, 0.35f, 0.85f), hsv(r, 0.5f, 0.45f), Shader.TileMode.CLAMP));
    c.drawRect(0, 0, w, h, p);
    for (int i = 0; i < 26; i++) {
      float x = r.nextFloat() * w, y = r.nextFloat() * h, rad = (0.05f + r.nextFloat() * 0.25f) * Math.max(w, h);
      int col = hsv(r, 0.3f + r.nextFloat() * 0.5f, 0.3f + r.nextFloat() * 0.6f);
      p.setShader(new RadialGradient(x, y, rad, (col & 0x00ffffff) | 0xb0000000, col & 0x00ffffff, Shader.TileMode.CLAMP));
      c.drawCircle(x, y, rad, p);
    }
    int t = 96;
    int[] n = new int[t * t];
    for (int i = 0; i < n.length; i++) {
      int v = 128 + (int) (r.nextGaussian() * 40);
      v = Math.max(0, Math.min(255, v));
      n[i] = Color.argb(70, v, v, v);
    }
    Bitmap tile = Bitmap.createBitmap(n, t, t, Bitmap.Config.ARGB_8888);
    p.setShader(new BitmapShader(tile, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT));
    c.drawRect(0, 0, w, h, p);
    tile.recycle();
    return b;
  }

  static int hsv(Random r, float s, float v) {
    return Color.HSVToColor(new float[] {r.nextFloat() * 360f, s, v});
  }

  class V extends View {
    final Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
    final Paint blob = new Paint(Paint.ANTI_ALIAS_FLAG);

    V() {
      super(Feed.this);
      text.setColor(0xff333333);
      text.setTextSize(44f);
      blob.setColor(0x99ffffff);
    }

    @Override
    protected void onDraw(Canvas c) {
      int w = getWidth(), hh = getHeight();
      if (pic == null) {
        c.drawColor(Color.WHITE);
        for (int i = 0; i < 8; i++) c.drawText("진짜일까 속도 시험 화면 · 글자만 있어요", 40f, 160f + i * 90f, text);
        return;
      }
      if ("part".equals(mode)) {
        c.drawColor(Color.WHITE);
        for (int i = 0; i < 3; i++) c.drawText("피드 글 " + scene + " · 시험 화면이에요", 40f, 120f + i * 70f, text);
        int top = hh / 4;
        c.drawBitmap(pic, 0, top, null);
        for (int i = 0; i < 3; i++) c.drawText("좋아요 · 댓글 · 공유", 40f, top + pic.getHeight() + 90f + i * 70f, text);
      } else if ("video".equals(mode)) {
        int dx = (frame * 5) % 400, dy = (frame * 3) % 400;
        c.drawBitmap(pic, -dx, -dy, null);
        float bx = (float) (w * (0.5 + 0.35 * Math.sin(frame / 9.0))), by = (float) (hh * (0.5 + 0.3 * Math.cos(frame / 13.0)));
        c.drawCircle(bx, by, 90f, blob);
      } else {
        c.drawBitmap(pic, 0, 0, null);
      }
      if (drawnScene != scene) {
        drawnScene = scene;
        Log.i(TAG, "scene " + scene + " mode=" + mode + " at=" + System.currentTimeMillis());
      }
    }
  }
}
