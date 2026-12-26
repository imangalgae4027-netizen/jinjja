"""상업적으로 쓸 수 있는 AI·진짜 사진 자료 찾기.

Hugging Face에서 검색어로 데이터셋을 찾고, 라이선스 표시·크기·내려받기 수·안내문 첫 줄을 보여 줘요.
사진 자체는 받지 않아요. 결과는 사람이 읽고 고르는 용도예요(라이선스는 안내문 원문으로 다시 확인해요).
사용: python learn/scripts/hf_find.py
"""
from __future__ import annotations

import argparse
import re

# 상업적으로 쓸 수 있는 편인 라이선스(그래도 안내문과 생성기 약관은 따로 확인해요)
OPEN = {"cc0-1.0", "cc-by-4.0", "cc-by-3.0", "cc-by-2.0", "cc-by-sa-4.0", "cc-by-sa-3.0", "mit", "apache-2.0",
        "odc-by", "odbl", "pddl", "cdla-permissive-2.0", "cdla-permissive-1.0", "bsd-3-clause", "bsd-2-clause",
        "unlicense", "openrail", "openrail++", "creativeml-openrail-m", "llama2", "llama3"}
QUERIES = [
    "ai generated images", "ai generated image detection", "synthetic image detection", "fake image detection",
    "deepfake detection", "real vs fake images", "ai vs real", "midjourney", "dalle", "flux generated",
    "gpt-4o image", "imagen", "nano banana", "seedream", "text-to-image human preference", "diffusion generated",
    "public domain images", "photos commercial use", "real photographs", "ai image detector",
]
MUST = [  # 이름으로 꼭 확인할 후보
    "Spawning/PD12M", "poloclub/diffusiondb", "elsaEU/ELSA_D3", "OwensLab/CommunityForensics",
    "ComplexDataLab/OpenFake", "Rapidata/Imagen4_t2i_human_preference", "Rapidata/text-2-image-Rich-Human-Feedback",
    "Rapidata/Flux_SD3_MJ_Dalle_Human_Alignment_Dataset", "jackyhate/text-to-image-2M",
    "FreedomIntelligence/ShareGPT-4o-Image", "BLIP3o/BLIP3o-60k", "ProGamerGov/synthetic-dataset-1m-dalle3-high-quality-captions",
    "lesc-unifi/dragon", "InfImagine/FakeImageDataset", "unsplash/unsplash-lite", "bitmind/AFHQ", "bitmind/open-image-v7-256",
]


def lic_of(d) -> list[str]:
    tags = [t.split(":", 1)[1] for t in (d.tags or []) if t.startswith("license:")]
    cd = getattr(d, "card_data", None) or getattr(d, "cardData", None)
    if cd:
        v = cd.get("license") if isinstance(cd, dict) else getattr(cd, "license", None)
        if isinstance(v, str):
            tags.append(v)
        elif isinstance(v, list):
            tags += [str(x) for x in v]
    return sorted({t.lower() for t in tags})


def size_of(d) -> str:
    s = [t.split(":", 1)[1] for t in (d.tags or []) if t.startswith("size_categories:")]
    return s[0] if s else "?"


def first_line(api, repo: str) -> str:
    try:
        from huggingface_hub import hf_hub_download
        p = hf_hub_download(repo, "README.md", repo_type="dataset")
        txt = open(p, encoding="utf-8", errors="ignore").read()
        txt = re.sub(r"^---.*?---", "", txt, flags=re.S)
        lines = [l.strip() for l in txt.splitlines() if l.strip() and not l.strip().startswith(("#", "!", "<", "|", "[", "```"))]
        lic = re.findall(r"(?i)(license[^\n]{0,160})", txt)
        return (lines[0][:220] if lines else "") + ("  ⟨" + lic[0][:160] + "⟩" if lic else "")
    except Exception as e:  # noqa: BLE001
        return f"(안내문 못 읽음: {type(e).__name__})"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--per", type=int, default=25, help="검색어마다 볼 개수")
    ap.add_argument("--all", action="store_true", help="라이선스가 열려 있지 않아도 보여 줘요")
    a = ap.parse_args()
    from huggingface_hub import HfApi
    api = HfApi()
    seen: dict[str, object] = {}
    for q in QUERIES:
        try:
            for d in api.list_datasets(search=q, sort="downloads", limit=a.per, full=True):
                seen.setdefault(d.id, d)
        except Exception as e:  # noqa: BLE001
            print(f"[검색 실패] {q}: {e}")
    for r in MUST:
        try:
            seen.setdefault(r, api.dataset_info(r))
        except Exception as e:  # noqa: BLE001
            print(f"[없음] {r}: {type(e).__name__}")
    rows = []
    for rid, d in seen.items():
        lic = lic_of(d)
        ok = any(l in OPEN for l in lic)
        if not ok and not a.all and rid not in MUST:
            continue
        rows.append((ok, getattr(d, "downloads", 0) or 0, rid, lic, size_of(d), d))
    rows.sort(key=lambda r: (not r[0], -r[1]))
    print(f"=== 후보 {len(rows)}개 (열린 라이선스 먼저, 내려받기 많은 순)")
    for ok, dl, rid, lic, size, d in rows:
        print(f"{'O' if ok else 'X'} | {rid} | {','.join(lic) or '(표시 없음)'} | {size} | 내려받기 {dl} | 수정 {str(getattr(d, 'last_modified', ''))[:10]}")
        print(f"    {first_line(api, rid)}")


if __name__ == "__main__":
    main()
