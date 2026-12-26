"""학습 자료 후보를 자세히 살펴보기: 라이선스 줄, 진짜 사진의 출처, 파일 모양(칸 이름·줄 수), 첫 줄의 작은 칸.

사진 자체는 받지 않아요(Parquet 조각의 맨 끝 정보와 글자 칸만 읽어요).
사용: python learn/scripts/hf_peek.py [저장소 ...]
"""
from __future__ import annotations

import collections
import re
import sys

REPOS = [
    # 진짜 사진 후보(상업적으로 쓸 수 있는 사진)
    "madebyollin/megalith-10m", "Spawning/PD12M", "bitmind/open-image-v7-256",
    # AI 사진 후보
    "OwensLab/CommunityForensics", "OwensLab/CommunityForensics-Small", "Zitacron/real-vs-ai-corpus",
    "FreedomIntelligence/ShareGPT-4o-Image", "BLIP3o/BLIP3o-60k", "Photoroom/midjourney-v6-recap",
    "ProGamerGov/synthetic-dataset-1m-dalle3-high-quality-captions", "jackyhate/text-to-image-2M",
    "bitmind/nano-banana", "Goku-OpenLab/nano-banana-pro-prompts-datasets",
    "Rapidata/Imagen4_t2i_human_preference", "Rapidata/Seedream-3_t2i_human_preference",
    "Rapidata/Flux_SD3_MJ_Dalle_Human_Coherence_Dataset", "ANWERFATEHY/768px-AI-generated-images",
    "JoyCN/ai-generated-ecommerce-images", "InfImagine/FakeImageDataset", "lesc-unifi/dragon",
    # 영상 학습 자료(지금 쓰는 것)의 라이선스 확인
    "nakas/gpttrace-video-v1",
]
WORDS = re.compile(r"licen|commercial|real (image|photo)|source|redistribut|copyright|terms|cc[- ]?by|cc0|public domain|flickr|laion|coco|imagenet", re.I)


def small(v):
    if isinstance(v, (bytes, bytearray)):
        return f"<{len(v)}바이트>"
    if isinstance(v, dict):
        return {k: small(x) for k, x in list(v.items())[:6]}
    if isinstance(v, list):
        return [small(x) for x in v[:3]] + (["…"] if len(v) > 3 else [])
    s = str(v)
    return s if len(s) <= 120 else s[:117] + "…"


def peek(repo: str) -> None:
    from huggingface_hub import HfApi, HfFileSystem, hf_hub_download
    import pyarrow.parquet as pq

    api = HfApi()
    print(f"\n######## {repo}")
    try:
        info = api.dataset_info(repo)
    except Exception as e:
        print(f"  [열 수 없어요] {type(e).__name__}: {str(e)[:200]}")
        return
    card = getattr(info, "card_data", None) or {}
    card = card.to_dict() if hasattr(card, "to_dict") else dict(card)
    print(f"  license={card.get('license')} gated={getattr(info, 'gated', None)} 내려받기={getattr(info, 'downloads', None)}")
    cfgs = card.get("configs") or []
    for c in cfgs[:8]:
        files = c.get("data_files")
        print(f"  config {c.get('config_name')}: {small(files)}")
    files = [s.rfilename for s in (info.siblings or [])]
    ext = collections.Counter((f.rsplit(".", 1)[-1].lower() if "." in f.split("/")[-1] else "(없음)") for f in files)
    tops = collections.Counter(f.split("/")[0] if "/" in f else "." for f in files)
    print(f"  파일 {len(files)}개: {dict(ext.most_common(8))}")
    print(f"  맨 위 폴더: {dict(tops.most_common(12))}")
    try:
        md = open(hf_hub_download(repo, "README.md", repo_type="dataset"), encoding="utf-8", errors="replace").read()
        body = md.split("---", 2)[-1] if md.startswith("---") else md
        hits = [ln.strip() for ln in body.splitlines() if WORDS.search(ln) and len(ln.strip()) > 3]
        for ln in hits[:18]:
            print(f"  | {ln[:260]}")
    except Exception as e:
        print(f"  [안내문 없음] {type(e).__name__}")
    pqs = [f for f in files if f.endswith(".parquet")]
    if pqs:
        fs = HfFileSystem()
        f0 = sorted(pqs)[0]
        try:
            pf = pq.ParquetFile(fs.open(f"datasets/{repo}/{f0}"))
            sch = pf.schema_arrow
            print(f"  Parquet {len(pqs)}개, 첫 파일 {f0}: 줄 {pf.metadata.num_rows}, 묶음 {pf.metadata.num_row_groups}")
            print(f"  칸: {[(n, str(t)[:60]) for n, t in zip(sch.names, sch.types)]}")
            cols = [n for n, t in zip(sch.names, sch.types) if "binary" not in str(t) and "struct" not in str(t) or n in ("label", "model")]
            cols = [c for c in cols if c in sch.names][:14]
            if cols:
                t = pf.read_row_group(0, columns=cols).slice(0, 3).to_pylist()
                for r in t:
                    print(f"  첫 줄: {small(r)}")
        except Exception as e:
            print(f"  [Parquet 읽기 실패] {type(e).__name__}: {str(e)[:200]}")
    tars = [f for f in files if f.endswith((".tar", ".zip", ".tar.gz", ".tgz"))]
    if tars:
        print(f"  묶음 파일 {len(tars)}개 예: {sorted(tars)[:4]}")


def readme(repo: str, lines: int = 400) -> None:
    """안내문 전체(앞에서 lines줄)를 보여 줘요."""
    from huggingface_hub import hf_hub_download

    print(f"\n######## 안내문 {repo}")
    md = open(hf_hub_download(repo, "README.md", repo_type="dataset"), encoding="utf-8", errors="replace").read()
    for ln in md.splitlines()[:lines]:
        print(f"  | {ln[:300]}")


def count(repo: str, col: str, files: int = 400) -> None:
    """Parquet 조각마다 한 칸만 읽어서 값별 개수를 세요(사진은 읽지 않아요)."""
    from huggingface_hub import HfApi, HfFileSystem
    import pyarrow.parquet as pq

    fs = HfFileSystem()
    info = HfApi().dataset_info(repo)
    pqs = sorted(s.rfilename for s in (info.siblings or []) if s.rfilename.endswith(".parquet"))
    step = max(1, len(pqs) // files)
    pick = pqs[::step][:files]
    c = collections.Counter()
    rows = 0
    for f in pick:
        try:
            t = pq.read_table(fs.open(f"datasets/{repo}/{f}"), columns=[col])
            vals = t.column(0).to_pylist()
            rows += len(vals)
            c.update(str(v)[:80] for v in vals)
        except Exception as e:
            print(f"  [못 읽음] {f}: {type(e).__name__}: {str(e)[:120]}")
    print(f"\n######## {repo} · {col}: 조각 {len(pick)}/{len(pqs)}개, 줄 {rows}개 (전체 추정 ×{len(pqs) / max(1, len(pick)):.1f})")
    for v, n in c.most_common(60):
        print(f"  {n:8d}  {v}")


def main() -> None:
    from huggingface_hub import HfApi

    args = sys.argv[1:]
    if args and args[0] in ("--readme", "--count"):
        # --readme 저장소 [저장소 ...] / --count 저장소:칸 [저장소:칸 ...]
        for x in args[1:]:
            try:
                if args[0] == "--readme":
                    readme(x)
                else:
                    parts = x.split(":")
                    count(parts[0], parts[1], int(parts[2]) if len(parts) > 2 else 400)
            except Exception as e:
                print(f"  [멈춤] {x}: {type(e).__name__}: {str(e)[:200]}")
        return
    repos = args or REPOS
    for r in repos:
        try:
            peek(r)
        except Exception as e:
            print(f"  [멈춤] {r}: {type(e).__name__}: {str(e)[:200]}")
    if len(sys.argv) == 1:
        api = HfApi()
        print("\n######## Rapidata의 그림 생성 자료(라이선스·크기)")
        try:
            for d in api.list_datasets(author="Rapidata", limit=400, full=True):
                n = d.id.lower()
                if not any(k in n for k in ("t2i", "image", "preference", "coherence", "alignment")):
                    continue
                if any(k in n for k in ("video", "t2v", "audio", "speech", "text-2-video")):
                    continue
                tags = [t for t in (d.tags or []) if t.startswith(("license:", "size_categories:"))]
                print(f"  {d.id} {tags} 내려받기={d.downloads}")
        except Exception as e:
            print(f"  [목록 실패] {type(e).__name__}: {str(e)[:200]}")
        print("\n######## 진짜 사진 자료 더 찾기(검색)")
        seen = set()
        for q in ("megalith", "open-images", "openimages", "unsplash", "pexels", "wikimedia", "public-domain", "cc0", "flickr", "pd12m"):
            try:
                for d in api.list_datasets(search=q, limit=25, sort="downloads", full=True):
                    if d.id in seen:
                        continue
                    seen.add(d.id)
                    tags = [t for t in (d.tags or []) if t.startswith(("license:", "size_categories:", "task_categories:"))]
                    print(f"  [{q}] {d.id} {tags} 내려받기={d.downloads}")
            except Exception as e:
                print(f"  [검색 실패 {q}] {type(e).__name__}")


if __name__ == "__main__":
    main()
