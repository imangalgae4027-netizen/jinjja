"""학습 재료 읽기: 공개 데이터셋(Hugging Face), 내 폴더, 그리고 폰처럼 망가뜨리기(압축·축소).

datasets.json 예시는 learn/datasets.json을 보세요. 각 항목은 이런 모양이에요.
  {"type": "hf", "name": "openfake", "path": "ComplexDataLab/OpenFake", "config": "core", "split": "train",
   "image": "image", "label": "label", "fake": ["fake"], "real": ["real"], "group": "model",
   "id": "image_sha256", "per_class": 3000}
  {"type": "folder", "name": "mine", "path": "data/mine"}   # data/mine/ai/*.jpg, data/mine/real/*.jpg

공개 데이터셋은 아주 커서(수 TB) 처음부터 끝까지 받지 않아요. 파일 조각 몇 개를 무작위로 골라
조각마다 조금씩만 읽어서, 여러 생성기와 사진이 고루 섞이게 해요. 커다란 섞기 버퍼는 쓰지 않아요
(큰 사진이 많으면 버퍼가 2GB를 넘어 'offset overflow' 오류가 나요).
"""
from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
from typing import Iterator

import numpy as np

IMG_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
MAX_SIDE = 2048  # 폰 앱도 긴 변을 2048 근처로 줄여서 열어요


def split_of(key: str, test: int = 15, val: int = 15) -> str:
    """같은 사진은 언제나 같은 묶음(학습/확인/시험)으로 가요."""
    h = int(hashlib.sha1(key.encode()).hexdigest()[:8], 16) % 100
    return "test" if h < test else "val" if h < test + val else "train"


def to_rgb(img, max_side: int = MAX_SIDE) -> np.ndarray:
    """사진을 RGB 배열로 열어요. 아주 큰 사진은 긴 변을 max_side로 줄여요(메모리와 시간을 아껴요)."""
    from PIL import Image

    if isinstance(img, np.ndarray):
        return img[..., :3].astype(np.uint8)
    if isinstance(img, dict):
        if img.get("bytes"):
            img = img["bytes"]
        elif img.get("path"):
            img = Image.open(img["path"])
        else:
            raise ValueError("사진 내용이 비어 있어요.")
    if isinstance(img, (bytes, bytearray)):
        img = Image.open(io.BytesIO(img))
    if max(img.size) > max_side:
        try:
            img.draft("RGB", (max_side, max_side))  # JPEG는 처음부터 작게 풀어서 빨라요
        except Exception:
            pass
    img = img.convert("RGB")
    if max(img.size) > max_side:
        img.thumbnail((max_side, max_side), Image.BILINEAR)
    return np.asarray(img)


def phone_like(rgb: np.ndarray, rng: np.random.Generator, p: float = 0.5) -> np.ndarray:
    """메신저·화면 녹화처럼: 긴 변을 줄이고 JPEG로 다시 압축해요(반반 확률)."""
    if rng.random() >= p:
        return rgb
    from PIL import Image

    im = Image.fromarray(rgb)
    long = max(im.size)
    target = int(rng.integers(720, 1281))
    if long > target:
        s = target / long
        im = im.resize((max(1, round(im.size[0] * s)), max(1, round(im.size[1] * s))), Image.BILINEAR)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=int(rng.integers(60, 91)))
    return np.asarray(Image.open(io.BytesIO(buf.getvalue())).convert("RGB"))


def _label(value, fake: list, real: list) -> int | None:
    v = value.lower() if isinstance(value, str) else value
    fk = [f.lower() if isinstance(f, str) else f for f in fake]
    rl = [r.lower() if isinstance(r, str) else r for r in real]
    if v in fk:
        return 1
    if v in rl:
        return 0
    return None


def _open_hf(src: dict):
    """데이터셋을 스트리밍으로 열어요. 필요한 칸만 읽고, 사진은 우리가 직접 풀어요."""
    from datasets import Image as HFImage
    from datasets import load_dataset

    img_col = src.get("image", "image")
    cols = [c for c in dict.fromkeys([img_col, src.get("label", "label"), src.get("group", ""), src.get("id", "")]) if c]
    kw = dict(split=src.get("split", "train"), streaming=True)
    try:
        ds = load_dataset(src["path"], src.get("config"), columns=cols, **kw)
    except (TypeError, ValueError):
        ds = load_dataset(src["path"], src.get("config"), **kw)
        have = set(ds.column_names or cols)
        ds = ds.select_columns([c for c in cols if c in have])
    try:
        # 망가진 사진 하나 때문에 전체가 멈추지 않게, 사진 풀기는 iter_hf에서 하나씩 해요
        ds = ds.cast_column(img_col, HFImage(decode=False))
    except Exception:
        pass
    return ds


def iter_hf(src: dict, seed: int = 0, log=print) -> Iterator[tuple[np.ndarray, int, str, str]]:
    ds = _open_hf(src)
    img_col = src.get("image", "image")
    label_col = src.get("label", "label")
    group_col = src.get("group", "")
    id_col = src.get("id", "")
    feat = getattr(ds, "features", None) or {}
    names = getattr(feat.get(label_col), "names", None)  # 정답 칸이 숫자(ClassLabel)면 이름으로 바꿔요
    per = int(src.get("per_class", 1000))
    want = {0: per, 1: per}
    n_shards = max(1, int(getattr(ds, "num_shards", 1) or 1))
    # 한 조각에서 너무 많이 가져오지 않아야 여러 생성기와 사진이 고루 섞여요
    cap = per if n_shards == 1 else int(src.get("per_shard", max(50, per // 8)))
    shard_scan = per * 40 if n_shards == 1 else int(src.get("shard_scan", cap * 6))
    limit = int(src.get("max_scan", per * 40))
    order = np.random.default_rng(seed).permutation(n_shards)
    scanned, errors, used = 0, 0, 0
    for si in order:
        if (want[0] <= 0 and want[1] <= 0) or scanned >= limit:
            break
        part = ds if n_shards == 1 else ds.shard(num_shards=n_shards, index=int(si))
        took = {0: 0, 1: 0}
        rows = 0
        try:
            for j, row in enumerate(part):
                scanned += 1
                rows += 1
                if scanned > limit or rows > shard_scan:
                    break
                if all(want[c] <= 0 or took[c] >= cap for c in (0, 1)):
                    break
                v = row.get(label_col)
                if names and isinstance(v, int) and 0 <= v < len(names):
                    v = names[v]
                y = _label(v, src.get("fake", ["fake", 1]), src.get("real", ["real", 0]))
                if y is None or want[y] <= 0 or took[y] >= cap:
                    continue
                try:
                    rgb = to_rgb(row[img_col])
                except Exception:
                    continue
                if min(rgb.shape[:2]) < 64:
                    continue
                want[y] -= 1
                took[y] += 1
                group = str(row.get(group_col, "") or ("real" if y == 0 else "fake")) if group_col else ("real" if y == 0 else "fake")
                rid = row.get(id_col) if id_col else None
                key = f"{src['name']}:{rid}" if rid else f"{src['name']}:{int(si)}-{j}"
                yield rgb, y, group, key
        except Exception as e:  # 네트워크가 잠깐 끊기는 등: 이 조각은 건너뛰고 다음 조각을 읽어요
            errors += 1
            hint = " (HF_TOKEN을 넣으면 나아질 수 있어요)" if "429" in str(e) else ""
            log(f"  [{src['name']}] 조각 {int(si)}을 읽다 멈춰서 건너뛰어요: {type(e).__name__}: {str(e)[:200]}{hint}")
            if errors >= 5:
                raise
        used += 1
        log(f"  [{src['name']}] 조각 {used}개 읽음: AI {per - max(want[1], 0)}/{per}, 진짜 {per - max(want[0], 0)}/{per}")
    if want[0] > 0 or want[1] > 0:
        log(f"  [{src['name']}] 목표보다 적게 모였어요: AI {per - max(want[1], 0)}, 진짜 {per - max(want[0], 0)}")


def iter_folder(src: dict) -> Iterator[tuple[np.ndarray, int, str, str]]:
    root = Path(src["path"])
    for sub, y in (("ai", 1), ("real", 0)):
        if not (root / sub).is_dir():
            continue
        for f in sorted((root / sub).rglob("*")):
            if f.suffix.lower() not in IMG_EXT:
                continue
            try:
                rgb = to_rgb(f.read_bytes())
            except Exception:
                continue
            group = f.parent.name if f.parent != root / sub else sub
            yield rgb, y, group, f"{src['name']}:{f.relative_to(root)}"


def iter_sources(sources: list[dict], seed: int = 0):
    for src in sources:
        if src.get("type") == "hf":
            yield from iter_hf(src, seed)
        elif src.get("type") == "folder":
            yield from iter_folder(src)
        else:
            raise ValueError(f"모르는 자료 종류예요: {src.get('type')}")


def load_sources(path: str) -> list[dict]:
    items = json.loads(Path(path).read_text())
    return [s for s in items if not s.get("disabled")]
