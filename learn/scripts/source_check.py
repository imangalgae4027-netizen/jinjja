"""사진 학습 자료가 실제로 읽히는지 빠르게 확인해요(요약값은 만들지 않아요).

자료마다 사진 몇 장(기본 16장)만 받아서: 몇 장 받았는지, 종류(생성기·출처)별 개수, 사진 크기, 걸린 시간을 보여 줘요.
사용: cd learn && python scripts/source_check.py [--n 16] [이름 ...]
"""
from __future__ import annotations

import argparse
import collections
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from jinjja_learn import data  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sources", default="datasets-big.json")
    ap.add_argument("--n", type=int, default=16)
    ap.add_argument("names", nargs="*")
    a = ap.parse_args()
    bad = 0
    for src in data.load_sources(a.sources):
        if src.get("type") == "video_parquet" or (a.names and src["name"] not in a.names):
            continue
        s = dict(src)
        s["per_class"] = a.n
        s["per_shard"] = max(4, a.n // 2)
        t0 = time.time()
        got, groups, sizes, ys = 0, collections.Counter(), [], collections.Counter()
        try:
            it = data.iter_hf(s, seed=3) if s["type"] == "hf" else data.iter_csv_urls(s, seed=3)
            for rgb, y, g, key in it:
                got += 1
                groups[g] += 1
                ys[y] += 1
                sizes.append(f"{rgb.shape[1]}x{rgb.shape[0]}")
        except Exception as e:
            print(f"[실패] {src['name']}: {type(e).__name__}: {str(e)[:300]}")
            bad += 1
            continue
        dt = time.time() - t0
        print(f"[{'통과' if got else '없음'}] {src['name']}: {got}장 {dict(ys)} · {dt:.1f}초 · 크기 예 {sizes[:4]}")
        print(f"        종류: {dict(groups.most_common(12))}")
        bad += 0 if got else 1
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
