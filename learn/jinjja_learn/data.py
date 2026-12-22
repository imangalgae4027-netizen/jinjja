"""학습 재료 읽기: 공개 데이터셋(Hugging Face), 내 폴더, 그리고 폰처럼 망가뜨리기(압축·축소).

datasets.json 예시는 learn/datasets.json을 보세요. 각 항목은 이런 모양이에요.
  {"type": "hf", "name": "openfake", "path": "ComplexDataLab/OpenFake", "split": "train",
   "image": "image", "label": "label", "fake": ["fake"], "real": ["real"], "group": "model",
   "per_class": 3000}
  {"type": "folder", "name": "mine", "path": "data/mine"}   # data/mine/ai/*.jpg, data/mine/real/*.jpg
"""
from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path
from typing import Iterator

import numpy as np

IMG_EXT = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


def split_of(key: str, test: int = 15, val: int = 15) -> str:
    """같은 사진은 언제나 같은 묶음(학습/확인/시험)으로 가요."""
    h = int(hashlib.sha1(key.encode()).hexdigest()[:8], 16) % 100
    return "test" if h < test else "val" if h < test + val else "train"


def to_rgb(img) -> np.ndarray:
    from PIL import Image

    if isinstance(img, np.ndarray):
        return img[..., :3].astype(np.uint8)
    if isinstance(img, (bytes, bytearray)):
        img = Image.open(io.BytesIO(img))
    if isinstance(img, dict) and "bytes" in img:
        img = Image.open(io.BytesIO(img["bytes"]))
    return np.asarray(img.convert("RGB"))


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


def iter_hf(src: dict, seed: int = 0) -> Iterator[tuple[np.ndarray, int, str, str]]:
    from datasets import load_dataset

    ds = load_dataset(src["path"], src.get("config"), split=src.get("split", "train"), streaming=True)
    ds = ds.shuffle(seed=seed, buffer_size=int(src.get("shuffle_buffer", 2000)))
    label_col = src.get("label", "label")
    feat = getattr(ds, "features", None) or {}
    names = getattr(feat.get(label_col), "names", None)  # 정답 칸이 숫자(ClassLabel)면 이름으로 바꿔요
    per = int(src.get("per_class", 1000))
    want = {0: per, 1: per}
    scanned = 0
    limit = int(src.get("max_scan", per * 40))
    for i, row in enumerate(ds):
        scanned += 1
        if scanned > limit or (want[0] <= 0 and want[1] <= 0):
            break
        v = row.get(label_col)
        if names and isinstance(v, int) and 0 <= v < len(names):
            v = names[v]
        y = _label(v, src.get("fake", ["fake", 1]), src.get("real", ["real", 0]))
        if y is None or want[y] <= 0:
            continue
        try:
            rgb = to_rgb(row[src.get("image", "image")])
        except Exception:
            continue
        if min(rgb.shape[:2]) < 64:
            continue
        want[y] -= 1
        group = str(row.get(src.get("group", ""), "") or ("real" if y == 0 else "fake"))
        yield rgb, y, group, f"{src['name']}:{i}"


def iter_folder(src: dict) -> Iterator[tuple[np.ndarray, int, str, str]]:
    from PIL import Image

    root = Path(src["path"])
    for sub, y in (("ai", 1), ("real", 0)):
        if not (root / sub).is_dir():
            continue
        for f in sorted((root / sub).rglob("*")):
            if f.suffix.lower() not in IMG_EXT:
                continue
            try:
                rgb = np.asarray(Image.open(f).convert("RGB"))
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
