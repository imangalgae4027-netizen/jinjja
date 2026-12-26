"""가상 폰 속도 기록 읽기: 시험 화면 앱이 새 장면을 그린 때(JINJJA_FEED)부터 진짜일까가 첫 판단을 띄운 때(JinjjaWatch speed)까지.

사용: python3 speed.py <logcat 파일>   → 한 줄씩: '첫 판단까지(화면 가득 사진): 중간 1.4초 · 가장 느림 2.1초 · 4/4장면'
"""
import re
import statistics
import sys

NAMES = {"photo": "화면 가득 사진", "part": "피드 속 사진", "video": "화면 가득 영상"}
feed, watch = [], []
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    m = re.search(r"scene (\d+) mode=(\w+) at=(\d+)", line)
    if m:
        feed.append((int(m.group(3)), m.group(2), int(m.group(1))))
        continue
    m = re.search(r"speed scene=(\d+) first=(-?\d+)ms at=(\d+)", line)
    if m:
        watch.append(int(m.group(3)))
feed.sort()
watch.sort()
out = {}
for i, (t, mode, n) in enumerate(feed):
    end = feed[i + 1][0] if i + 1 < len(feed) else t + 60_000
    hit = next((w for w in watch if t < w < end), None)
    out.setdefault(mode, []).append(None if hit is None else (hit - t) / 1000)
for mode in ("photo", "part", "video"):
    v = out.get(mode)
    if not v:
        print(f"첫 판단까지({NAMES[mode]}): 기록 없음")
        continue
    ok = [x for x in v if x is not None]
    if not ok:
        print(f"첫 판단까지({NAMES[mode]}): 판단이 뜨지 않았어요 0/{len(v)}장면")
        continue
    print(f"첫 판단까지({NAMES[mode]}): 중간 {statistics.median(ok):.1f}초 · 가장 느림 {max(ok):.1f}초 · {len(ok)}/{len(v)}장면")
