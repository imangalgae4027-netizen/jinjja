"""공개 영상 데이터셋 살펴보기: 폴더(group)마다 영상 수, 정답, 라이선스, 학습에 써도 되는지, 생성기, 내용 종류.

영상 자체(mp4)는 받지 않아요. 데이터셋 안내문(README)의 표와 Parquet 조각의 작은 칸(gen, domain, meta)만 읽어요.
사용: python learn/scripts/hf_survey.py --repo nakas/gpttrace-video-v1
"""
from __future__ import annotations

import argparse
import collections
import json
import re


def table_rows(md: str) -> list[dict]:
    """README의 마크다운 표에서 줄을 꺼내요. 첫 칸이 폴더 이름인 표만 써요."""
    out, head = [], None
    for line in md.splitlines():
        s = line.strip()
        if not (s.startswith("|") and s.endswith("|")):
            head = None
            continue
        cells = [c.strip().strip("`") for c in s.strip("|").split("|")]
        if all(re.fullmatch(r":?-{2,}:?", c) for c in cells if c):
            continue
        if head is None:
            head = [c.lower() for c in cells]
            continue
        if len(cells) == len(head):
            out.append(dict(zip(head, cells)))
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default="nakas/gpttrace-video-v1")
    ap.add_argument("--peek", type=int, default=100, help="폴더마다 meta를 볼 줄 수")
    a = ap.parse_args()

    from huggingface_hub import HfApi, HfFileSystem, hf_hub_download
    import pyarrow.parquet as pq

    files = HfApi().list_repo_files(a.repo, repo_type="dataset")
    shards: dict[str, list[str]] = collections.defaultdict(list)
    for f in files:
        p = f.split("/")
        if len(p) == 2 and p[1].endswith(".parquet"):
            shards[p[0]].append(f)
    print(f"폴더 {len(shards)}개, 조각 {sum(len(v) for v in shards.values())}개")

    md = open(hf_hub_download(a.repo, "README.md", repo_type="dataset"), encoding="utf-8").read()
    rows = table_rows(md)
    print(f"안내문 표 줄 {len(rows)}개, 칸: {sorted({k for r in rows for k in r})[:30]}")
    by = {}
    for r in rows:
        name = next((v for k, v in r.items() if k in ("group", "folder", "name", "폴더")), None) or next(iter(r.values()))
        by[name.strip("`")] = r

    fs = HfFileSystem()
    print("=== 폴더별 (이름 | 안내문 표 내용 | 조각 수 | gen | domain 상위 | meta 예시 키)")
    for g in sorted(shards):
        info = by.get(g, {})
        gen, dom, keys, res, src_info = "?", "?", "", "", ""
        try:
            path = f"datasets/{a.repo}/{sorted(shards[g])[0]}"
            with fs.open(path, "rb", block_size=1 << 20) as fh:
                pf = pq.ParquetFile(fh)
                cols = [c for c in ("gen", "domain", "meta", "label", "licence", "src", "id") if c in pf.schema_arrow.names]
                t = pf.read_row_group(0, columns=cols).to_pylist()[: a.peek]
            srcs = [str(x.get("src")) for x in t]
            src_info = f"src 서로 다른 값 {len(set(srcs))}/{len(srcs)} 예: {srcs[0][:70] if srcs else ''} | id 예: {str(t[0].get('id'))[:40] if t else ''}"
            gens = collections.Counter(str(x.get("gen")) for x in t)
            doms = collections.Counter(str(x.get("domain")) for x in t)
            gen = ",".join(k for k, _ in gens.most_common(2))
            dom = ",".join(f"{k}:{v}" for k, v in doms.most_common(3))
            m = t[0].get("meta") if t else None
            if isinstance(m, str):
                try:
                    m = json.loads(m)
                except Exception:
                    m = {"raw": m[:60]}
            if isinstance(m, dict):
                keys = ",".join(sorted(m)[:12])
                res = " ".join(f"{k}={m[k]}" for k in ("w", "h", "width", "height", "fps", "dur", "duration", "seconds", "res") if k in m)
        except Exception as e:
            gen = f"(읽기 실패 {type(e).__name__})"
        def pick(*names):
            for k, v in info.items():
                if any(n in k for n in names):
                    return v
            return "?"
        lab = pick("real / ai"); rows_n = pick("rows"); v8 = pick("used to train"); lic = pick("licence class")
        print(f"ROW {g} | {lab} | rows={rows_n} | v8={v8} | lic={lic[:60]} | 조각 {len(shards[g])} | gen={gen} | domain={dom} | {res} | keys={keys} | {src_info}")


if __name__ == "__main__":
    main()
