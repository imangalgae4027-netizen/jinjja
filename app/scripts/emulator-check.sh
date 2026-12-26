#!/usr/bin/env bash
# 에뮬레이터(가상 안드로이드 폰)에서 진짜일까 APK를 점검해요. GitHub Actions의 '안드로이드 점검'이 불러요.
#  1) 설치 → 2) AI 모델 준비(와이파이면 앱이 스스로 받고, 아니면 미리 받은 파일을 넣어요)
#  3) 앱의 'AI 엔진 점검'(정해진 무늬 사진, 사진·화면 안 씀) → 4) 안드로이드 11+: 항상 살펴보기 켜고 엔진 점검
#  5) 꺼진 기록(logcat·exit-info)과 화면 사진을 남겨요.
#  6) 안드로이드 11+: 속도 — 시험 화면 앱(사람 사진 없이 사진 같은 무늬)이 새 장면을 그린 때부터 첫 판단이 뜰 때까지
# 사용: emulator-check.sh <apk> <결과 폴더> <모델 파일 폴더> [시험 화면 앱 apk]
set -uo pipefail
APK=$1; OUT=$2; MODEL=$3; FEED_APK=${4:-}
HERE=$(cd "$(dirname "$0")" && pwd)
PKG=io.github.imangalgae4027netizen.jinjja
D=/data/data/$PKG/files/jinjja
mkdir -p "$OUT"
log() { echo "[$(date +%T)] $*"; echo "$*" >> "$OUT/summary.txt"; }
sh_() { timeout 90 adb shell "$@" 2>/dev/null | tr -d '\r'; }
problems=0
# SHOTS=1이면 화면 사진을 작은 JPEG(base64)로 실행 기록에도 남겨요(결과 파일을 못 받아 볼 때 화면 확인용).
shot() {
  adb exec-out screencap -p > "$OUT/$1.png" 2>/dev/null
  [ "${SHOTS:-}" = 1 ] || return 0
  echo "==== 화면 $1 (base64 jpg)"
  python3 -c "
import io, sys, base64
from PIL import Image
im = Image.open(sys.argv[1]).convert('RGB')
im = im.resize((360, round(im.height * 360 / im.width)))
b = io.BytesIO(); im.save(b, 'JPEG', quality=55)
print(base64.b64encode(b.getvalue()).decode())
" "$OUT/$1.png" 2>&1 | head -c 200000
  echo; echo "==== 화면 끝"
}
# 화면에서 그 글자를 찾아 가운데를 눌러요(uiautomator).
tap_text() {
  sh_ "uiautomator dump /sdcard/ui.xml" >/dev/null
  local b; b=$(sh_ "cat /sdcard/ui.xml" | grep -o "text=\"$1\"[^>]*bounds=\"[^\"]*\"" | head -1 | grep -o '\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]' | sed 's/\]\[/,/; s/[][]//g' | tr ',' ' ')
  [ -n "$b" ] || { echo "글자를 못 찾았어요: $1"; return 1; }
  set -- $b
  sh_ input tap $(( ($1 + $3) / 2 )) $(( ($2 + $4) / 2 ))
}

timeout 60 adb root >/dev/null 2>&1; sleep 4; timeout 120 adb wait-for-device
SDK=$(sh_ getprop ro.build.version.sdk)
log "기기: 안드로이드 SDK $SDK · 페이지 크기 $(sh_ getconf PAGE_SIZE) · CPU $(sh_ getprop ro.product.cpu.abi)"
# 화면이 꺼지거나 잠기면 항상 살펴보기가 쉬어요. 켜 두고 잠금을 풀어요.
sh_ settings put system screen_off_timeout 1800000 >/dev/null; sh_ svc power stayon true >/dev/null
sh_ input keyevent KEYCODE_WAKEUP >/dev/null; sh_ wm dismiss-keyguard >/dev/null; sh_ input keyevent 82 >/dev/null

# 시험용 가상 폰이라 adb 설치 검사(Play 프로텍트 확인 창)를 꺼요. 실제 휴대폰에서는 하지 않아요.
sh_ settings put global verifier_verify_adb_installs 0 >/dev/null; sh_ settings put global package_verifier_enable 0 >/dev/null
# 설치 관리자가 준비될 때까지 기다려요(부팅이 끝났다고 나와도 조금 늦을 때가 있어요).
for i in $(seq 1 30); do sh_ pm path android | grep -q '^package:' && break; sleep 4; done
# 설치 방법 세 가지: 보통(adb가 고름) · 파일을 먼저 올리고 설치(--no-streaming) · 직접 pm install.
# 안드로이드 7(SDK 24~25)에서는 보통 방법(흘려 보내며 설치)이 가끔 멈춰요. 그래서 7에서는 파일을 먼저 올리는 방법부터 써요.
inst_std() { timeout 240 adb install -r -g "$APK" > "$OUT/install.txt" 2>&1; }
inst_push() { timeout 240 adb install --no-streaming -r -g "$APK" > "$OUT/install.txt" 2>&1; }
inst_pm() {
  timeout 120 adb push "$APK" /data/local/tmp/app.apk > "$OUT/install.txt" 2>&1 || return 1
  timeout 240 adb shell pm install -r -g /data/local/tmp/app.apk 2>&1 | tr -d '\r' >> "$OUT/install.txt"
  grep -q '^Success' "$OUT/install.txt"
}
if [ "${SDK:-30}" -le 25 ] 2>/dev/null; then ways="inst_push inst_std inst_pm"; else ways="inst_std inst_push inst_pm"; fi
ok=0; n=0
for way in $ways; do
  n=$((n + 1)); t0=$SECONDS
  if $way; then ok=1; break; fi
  log "설치 ${n}번째($way) 실패($((SECONDS - t0))초): $(tail -3 "$OUT/install.txt" | tr '\n' ' ')"
  echo "---- 설치 중이던 일"; sh_ "ps -A 2>/dev/null || ps" | grep -E " (pm|installd|dex2oat|app_process)" | head -8
  timeout 30 adb kill-server >/dev/null 2>&1; timeout 30 adb start-server >/dev/null 2>&1; timeout 120 adb wait-for-device
  timeout 60 adb root >/dev/null 2>&1; sleep 4; timeout 120 adb wait-for-device
done
if [ "$ok" != 1 ]; then
  log "설치 실패: 세 가지 방법 모두 안 됐어요"
  echo "---- 설치 기록"; tail -20 "$OUT/install.txt"
  echo "---- 가상 폰 기록(PackageManager)"; timeout 30 adb logcat -d 2>/dev/null | grep -E "PackageManager|installd|dex2oat|PackageInstaller" | tail -40
  exit 1
fi
log "설치 성공($way, $((SECONDS - t0))초)"
adb logcat -c

# 2) 처음 켜기: 와이파이로 보이면 앱이 스스로 AI 모델(약 90MB)을 받아요.
sh_ am start -W -n $PKG/.MainActivity >/dev/null
for i in $(seq 1 25); do sleep 4; [ -n "$(sh_ "ls $D/manifest.json")" ] && [ -n "$(sh_ "ls $D/model.onnx")" ] && break; done
if [ -n "$(sh_ "ls $D/manifest.json")" ] && [ -n "$(sh_ "ls $D/model.onnx")" ]; then
  log "AI 모델: 앱이 스스로 받았어요"
else
  log "AI 모델: 앱이 받지 않아서(와이파이 아님) 미리 받은 파일을 넣었어요"
  sh_ am force-stop $PKG
  U=$(sh_ "stat -c %u /data/data/$PKG")
  sh_ "mkdir -p $D && chown $U:$U $D"
  for f in model.onnx model.json manifest.json global-head.json; do
    adb push "$MODEL/$f" /data/local/tmp/$f >/dev/null
    sh_ "cp /data/local/tmp/$f $D/$f && chown $U:$U $D/$f && chmod 600 $D/$f"
  done
  # root로 넣은 파일은 SELinux 표시가 앱 것과 달라서 앱이 못 열어요(안드로이드 7에서 확인). 앱 폴더와 같은 표시로 맞춰요.
  sh_ "restorecon -R /data/data/$PKG/files" >/dev/null
  CTX=$(sh_ "ls -Zd /data/data/$PKG/files" | grep -o 'u:object_r:[^ ]*' | head -1)
  [ -n "$CTX" ] && sh_ "chcon -R $CTX $D" >/dev/null
  log "넣은 파일 표시: $(sh_ "ls -Z $D/manifest.json" | grep -o 'u:object_r:[^ ]*') (앱 폴더: ${CTX:-?})"
  sh_ "ls -lZ $D" > "$OUT/files.txt"
  sh_ am start -W -n $PKG/.MainActivity >/dev/null
fi

# 3) 앱의 AI 엔진 점검 결과(engine-check.json)
chk=""
for i in $(seq 1 60); do sleep 4; chk=$(sh_ "cat $D/engine-check.json"); [ -n "$chk" ] && break; done
echo "$chk" > "$OUT/engine-check.json"
engine_fail=0
if echo "$chk" | grep -q '"ok":true'; then log "앱 AI 엔진 점검: 통과 $chk"; else log "앱 AI 엔진 점검: 실패 ${chk:-'(결과 없음)'}"; problems=$((problems+1)); engine_fail=1; fi
if [ "$engine_fail" = 1 ]; then
  # 결과가 없을 때: 앱이 켜져 있는지, 화면에 무엇이 보이는지 남겨요.
  sh_ "ps -A 2>/dev/null | grep -i jinjja; ps 2>/dev/null | grep -i jinjja" | sort -u > "$OUT/ps.txt"
  sh_ "dumpsys window windows" | grep -E "mCurrentFocus|mFocusedApp" | head -3 > "$OUT/focus.txt"
  sh_ "uiautomator dump /sdcard/ui.xml" >/dev/null; sh_ "cat /sdcard/ui.xml" | grep -o 'text="[^"]\+"' | head -25 > "$OUT/ui.txt"
fi
if echo "$chk" | grep -q '"photo":"ok"'; then log "사진 열기 + AI 모델: 통과"; else log "사진 열기 + AI 모델: 실패"; problems=$((problems+1)); fi
if echo "$chk" | grep -q '"ocr":"ok"'; then log "글자 읽기(ML Kit): 통과"; else log "글자 읽기(ML Kit): 실패 $(echo "$chk" | grep -o '"ocr":"[^"]*"')"; problems=$((problems+1)); fi
sleep 3
shot app
# 설정 화면(펼친 모습)도 남겨요
if [ "${SHOTS:-}" = 1 ]; then
  sh_ input swipe 540 1900 540 500 400; sleep 1; sh_ input swipe 540 1900 540 500 400; sleep 1
  tap_text "설정과 정보" && sleep 2 && shot settings && sh_ input swipe 540 1800 540 600 400 && sleep 1 && shot settings2
  sh_ am start -W -n $PKG/.MainActivity >/dev/null
fi

# 4) 항상 살펴보기(안드로이드 11+)
if [ "$SDK" -ge 30 ]; then
  sh_ settings put secure enabled_accessibility_services $PKG/com.jinjja.nat.ScreenWatchService >/dev/null
  sh_ settings put secure accessibility_enabled 1 >/dev/null
  sleep 6
  # 사진이 없는 평범한 앱(전화 앱)을 열면 살펴보기가 쉬지 않고, 처음 한 번 엔진을 점검해요.
  sh_ am start -a android.intent.action.DIAL >/dev/null
  w=""
  for i in $(seq 1 60); do sleep 4; w=$(sh_ "cat $D/watch.json"); echo "$w" | grep -q '"engine":"ok' && break; echo "$w" | grep -q '"engine":"[a-z_]*:' && break; done
  echo "$w" > "$OUT/watch.json"
  if echo "$w" | grep -q '"engine":"ok'; then log "항상 살펴보기 엔진 점검: 통과 $(echo "$w" | grep -o '"engine":"[^"]*"')"
  else log "항상 살펴보기 엔진 점검: 실패 ${w:-'(watch.json 없음)'}"; problems=$((problems+1)); fi
  # 앱에서 끄기(1.4.4부터): 접근성 스위치는 켠 채로 살펴보기만 쉬고, 다시 켜면 설정에 가지 않고 바로 돌아야 해요.
  sh_ "echo $(date +%s)000 > $D/pause.flag"
  sh_ am start -a android.intent.action.DIAL >/dev/null
  for i in $(seq 1 10); do sleep 2; w=$(sh_ "cat $D/watch.json"); echo "$w" | grep -q '"paused":true' && break; done
  en=$(sh_ settings get secure enabled_accessibility_services)
  if echo "$w" | grep -q '"paused":true' && echo "$en" | grep -q ScreenWatchService; then log "앱에서 끄기(쉬기): 통과(접근성은 켜진 채)"
  else log "앱에서 끄기(쉬기): 실패 ${w:-'(watch.json 없음)'} / 접근성: $en"; problems=$((problems+1)); fi
  sh_ "rm -f $D/pause.flag"
  sh_ am start -a android.intent.action.DIAL >/dev/null
  for i in $(seq 1 10); do sleep 2; w=$(sh_ "cat $D/watch.json"); echo "$w" | grep -q '"paused":false' && break; done
  if echo "$w" | grep -q '"paused":false' && echo "$w" | grep -q '"running":true'; then log "앱에서 다시 켜기(설정 없이): 통과"
  else log "앱에서 다시 켜기(설정 없이): 실패 ${w:-'(watch.json 없음)'}"; problems=$((problems+1)); fi
  # 빠른 설정 타일(1.4.5부터): 추가하고 누르면 쉬고, 다시 누르면 다시 켜져야 해요(안드로이드 13+에서 셸로 눌러 봐요).
  if [ "$SDK" -ge 33 ]; then
    TILE=$PKG/com.jinjja.nat.WatchTile
    sh_ cmd statusbar add-tile $TILE >/dev/null; sleep 2
    sh_ am start -a android.intent.action.DIAL >/dev/null
    sh_ cmd statusbar click-tile $TILE >/dev/null
    for i in $(seq 1 8); do sleep 2; w=$(sh_ "cat $D/watch.json"); echo "$w" | grep -q '"paused":true' && break; done
    p1=$(echo "$w" | grep -o '"paused":[a-z]*')
    sh_ cmd statusbar click-tile $TILE >/dev/null
    for i in $(seq 1 8); do sleep 2; w=$(sh_ "cat $D/watch.json"); echo "$w" | grep -q '"paused":false' && break; done
    p2=$(echo "$w" | grep -o '"paused":[a-z]*')
    sh_ cmd statusbar collapse >/dev/null
    if [ "$p1" = '"paused":true' ] && [ "$p2" = '"paused":false' ]; then log "빠른 설정 타일(끄기·켜기): 통과"
    else log "빠른 설정 타일(끄기·켜기): 실패 (${p1:-?} → ${p2:-?})"; problems=$((problems+1)); fi
  fi
  # 속도: 화면 가득 사진 · 피드 속 사진 · 화면 가득 영상을 7초마다 새로 보여 주고(각 4장면), 첫 판단까지 걸린 시간을 재요.
  if [ -n "$FEED_APK" ] && [ -f "$FEED_APK" ] && timeout 120 adb install -r "$FEED_APK" > "$OUT/feed-install.txt" 2>&1; then
    adb logcat -c 2>/dev/null
    # 피드 속 사진은 사람이 넘길 때처럼 화면을 살짝 밀어요(스크롤 신호). 나머지는 저절로 바뀌는 화면이에요.
    for mode in photo part video; do
      sc=false; [ "$mode" = part ] && sc=true
      sh_ am start -n com.jinjja.testfeed/.Feed --es mode $mode --el every 7000 --ei scenes 4 --ez scroll $sc >/dev/null
      sleep 31
    done
    shot feed
    sh_ am start -a android.intent.action.DIAL >/dev/null
    adb logcat -d -s JINJJA_FEED:I JinjjaWatch:I > "$OUT/speed-log.txt" 2>/dev/null
    python3 "$HERE/speed.py" "$OUT/speed-log.txt" > "$OUT/speed.txt" 2>&1
    while IFS= read -r line; do log "$line"; done < "$OUT/speed.txt"
    w=$(sh_ "cat $D/watch.json")
    log "AI 계산 한 번(평균): $(echo "$w" | grep -o '"inferMs":[0-9]*' | cut -d: -f2)ms · 알아챈 뒤 첫 판단(평균): $(echo "$w" | grep -o '"sceneMs":[0-9]*' | cut -d: -f2)ms"
    grep -q "판단이 뜨지 않았어요" "$OUT/speed.txt" && problems=$((problems+1))
  else
    log "속도 재기: 시험 화면 앱이 없어서 건너뛰었어요"
  fi
  sleep 8
  shot watch
  sh_ "dumpsys activity exit-info $PKG" > "$OUT/exit-info.txt"
else
  log "항상 살펴보기: 안드로이드 11 미만이라 없음(정상). 접근성 목록에 보이는지: $(sh_ "dumpsys accessibility" | grep -c ScreenWatchService)"
fi

# 5) 꺼진 기록
sh_ "cat $D/engine.json" > "$OUT/engine.json"
adb logcat -d > "$OUT/logcat.txt" 2>/dev/null
grep -E "JinjjaEngine|JinjjaWatch" "$OUT/logcat.txt" | tail -40 > "$OUT/engine-log.txt"
crash=$(grep -cE "Process: $PKG|Fatal signal.*jinjja|>>> $PKG" "$OUT/logcat.txt")
if [ "$crash" -gt 0 ]; then
  log "꺼짐 기록: ${crash}줄 (logcat.txt 참고)"
  grep -n -B2 -A25 -E "Process: $PKG|Fatal signal.*jinjja|>>> $PKG" "$OUT/logcat.txt" | head -160 > "$OUT/crash.txt"
  problems=$((problems+1))
else
  log "꺼짐 기록: 없음"
fi
log "엔진 상태: $(cat "$OUT/engine.json" | head -c 300)"
log "AI 계산: $(grep -o 'model ready cfg=[0-9] threads=[0-9]* in [0-9]*ms' "$OUT/logcat.txt" | tail -1) · CPU $(sh_ "nproc" || echo ?)개"
# 결과 파일을 못 받아 볼 때를 위해, 꺼진 곳과 엔진 기록을 실행 기록에도 남겨요.
echo "==== 엔진·살펴보기 기록"; cat "$OUT/engine-log.txt" 2>/dev/null | tail -40
echo "==== 꺼진 곳(logcat)"; [ -f "$OUT/crash.txt" ] && head -150 "$OUT/crash.txt"
echo "==== 글자 읽기·엔진 경고(logcat)"; grep -E " [WEF] JinjjaEngine|ocr failed|mlkit init|MlKit|mlkit|TextRecogn|ocr_pipeline|AndroidRuntime" "$OUT/logcat.txt" | grep -v "^--" | tail -40
if [ "${engine_fail:-0}" = 1 ]; then
  echo "==== 앱 프로세스"; cat "$OUT/ps.txt"
  echo "==== 앞에 보이는 화면"; cat "$OUT/focus.txt"
  echo "==== 화면 글자"; cat "$OUT/ui.txt"
  echo "==== 앱 기록(logcat)"; grep -E "ReactNativeJS|ReactNative|SoLoader|Hermes|hermes|jinjja|Jinjja|FATAL|DEBUG +:|UnsatisfiedLink|ActivityManager: (Start proc|Process .*jinjja)" "$OUT/logcat.txt" | grep -v "VM exiting" | tail -70
fi
T=$(sh_ "ls -t /data/tombstones/ 2>/dev/null" | grep -v '\.pb$' | head -1)
if [ -n "$T" ]; then echo "==== tombstone $T"; sh_ "cat /data/tombstones/$T" | head -90 | tee "$OUT/tombstone.txt"; fi
[ "$problems" -eq 0 ] && log "결과: 통과" || log "결과: 문제 ${problems}개"
exit "$problems"
