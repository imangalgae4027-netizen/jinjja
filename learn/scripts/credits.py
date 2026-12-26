"""Open Images(CC BY 2.0) 사진을 학습에 썼을 때 작가 표시 목록을 만들어요: 사진 번호, 작가, 원래 페이지, 라이선스.

  --keys merged.npz    : 실제 학습에 들어간 사진(요약값의 키 'openimages:<번호>')으로 만들어요(학습 때 씀)
  --reproduce N        : 같은 규칙(컴퓨터 N대, 씨앗 0..N-1)으로 고른 사진을 다시 골라 만들어요(지난 학습용)
사용: python learn/scripts/credits.py --sources learn/datasets-big.json --keys work/merged.npz > credits-openimages.csv
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import sys

import numpy as np
import requests


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sources", default="learn/datasets-big.json")
    ap.add_argument("--keys")
    ap.add_argument("--reproduce", type=int, default=0)
    a = ap.parse_args()
    src = next(s for s in json.load(open(a.sources, encoding="utf-8")) if s.get("type") == "csv_urls" and s["name"] == "openimages")
    text = requests.get(src["csv"], timeout=120).text
    rows = [r for r in csv.DictReader(io.StringIO(text)) if all(any(x in (r.get(c) or "") for x in v) for c, v in (src.get("keep") or {}).items())]
    by_id = {r[src["id"]]: r for r in rows}
    if a.keys:
        keys = np.load(a.keys, allow_pickle=True)["key"]
        ids = sorted({str(k).split(":", 1)[1] for k in keys if str(k).startswith("openimages:")})
    else:
        ids, per = [], int(src.get("per_class", 1500))
        m = a.reproduce
        each = -(-per // m)
        for k in range(m):
            part = [r for r in rows if int(hashlib.sha1(r[src["id"]].encode()).hexdigest()[:8], 16) % m == k]
            order = np.random.default_rng(k).permutation(len(part))
            ids += [part[int(t)][src["id"]] for t in order[:each]]
        ids = sorted(set(ids))
    w = csv.writer(sys.stdout)
    w.writerow(["ImageID", "Author", "AuthorProfileURL", "OriginalLandingURL", "License"])
    for i in ids:
        r = by_id.get(i, {})
        w.writerow([i, r.get("Author", ""), r.get("AuthorProfileURL", ""), r.get("OriginalLandingURL", ""), r.get("License", "")])
    print(f"# {len(ids)}장 · Open Images V7 (Google), 사진 CC BY 2.0 각 작가", file=sys.stderr)


if __name__ == "__main__":
    main()
