"""학습 재료 읽기: 공개 데이터셋(Hugging Face), 내 폴더, 그리고 폰처럼 망가뜨리기(압축·축소).

datasets.json 예시는 learn/datasets.json을 보세요. 각 항목은 이런 모양이에요.
  {"type": "hf", "name": "openfake", "path": "ComplexDataLab/OpenFake", "config": "core", "split": "train",
   "image": "image", "label": "label", "fake": ["fake"], "real": ["real"], "group": "model",
   "id": "image_sha256", "per_class": 3000}
  {"type": "folder", "name": "mine", "path": "data/mine"}   # data/mine/ai/*.jpg, data/mine/real/*.jpg

공개 데이터셋은 아주 커서(수 TB) 처음부터 끝까지 받지 않아요. 파일 조각 몇 개를 무작위로 골라
조각마다 조금씩만 읽어서, 여러 생성기와 사진이 고루 섞이게 해요. 커다란 섞기 버퍼는 쓰지 않아요
(큰 사진이 많으면 버퍼가 2GB를 넘어 'offset overflow' 오류가 나요).

영상 데이터셋(type "video_parquet"): 생성기·출처마다 폴더가 있고, 폴더 안 Parquet 조각에 mp4가 통째로 들어 있어요
(예: nakas/gpttrace-video-v1). 폴더마다 정한 개수만큼만 받아서, 영상마다 장면 1~2장(키프레임)을 꺼내요.
  {"type": "video_parquet", "name": "gpttrace", "repo": "nakas/gpttrace-video-v1", "frames": 2,
   "groups": {"scivb-sora-2-ai": 150, "ytsfv-human": 1000}, "holdout": {"rapid-happyhorse-1-1-ai": 116}}
  - 영상에서 꺼낸 장면의 종류(group)는 "v:폴더"예요. 학습·시험 묶음은 영상 단위로 나눠요(같은 영상의 장면이 갈라지지 않게).
  - holdout 폴더는 학습에 절대 쓰지 않고 시험에만 써요(종류 "holdout:v:폴더"). 처음 보는 생성기를 얼마나 잡는지 재요.
  - "local": "폴더" 를 주면 인터넷 대신 그 폴더의 같은 모양 Parquet을 읽어요(시험용).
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
    """같은 사진은 언제나 같은 묶음(학습/확인/시험)으로 가요. 영상의 장면('영상키#번호')은 영상 단위로 같은 묶음이에요."""
    key = key.split("#", 1)[0]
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


def screen_like(rgb: np.ndarray, rng: np.random.Generator, train: bool) -> np.ndarray:
    """휴대폰으로 영상을 볼 때 '항상 살펴보기'가 보는 모습처럼 만들어요.

    앱은 화면 사진을 가로 720픽셀로 줄여서 봐요. 세로 영상(쇼츠·틱톡)은 화면 가로를 가득 채우고,
    가로 영상은 화면에 작게(가로 405~720픽셀) 나와요. 플랫폼은 영상을 다시 압축해요(JPEG로 비슷하게).
    학습 자료에는 무작위로 자막 글자와 오른쪽 버튼(좋아요·댓글 같은 동그라미)도 얹어요.
    확인·시험 자료는 늘 같은 방법(세로 720, 가로 640, JPEG 85)으로만 줄여요.
    """
    from PIL import Image, ImageDraw

    im = Image.fromarray(np.ascontiguousarray(rgb[..., :3]))
    W, H = im.size
    portrait = H >= W
    if train:
        target = 720 if portrait else int(rng.integers(405, 721))
    else:
        target = 720 if portrait else 640
    if W > target:
        s = target / W
        im = im.resize((target, max(1, round(H * s))), Image.BILINEAR)
    if train and rng.random() < 0.35:
        d = ImageDraw.Draw(im)
        w, h = im.size
        if rng.random() < 0.6:  # 자막·설명 글자
            y = int(h * rng.uniform(0.55, 0.9))
            x = int(w * rng.uniform(0.03, 0.2))
            n = int(rng.integers(6, 28))
            text = "".join(chr(int(c)) for c in rng.integers(65, 91, n))
            for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                d.text((x + dx, y + dy), text, fill=(0, 0, 0))
            d.text((x, y), text, fill=(255, 255, 255))
        if portrait and rng.random() < 0.6:  # 오른쪽 버튼(동그라미)
            r = max(6, int(w * 0.035))
            cx = int(w * 0.92)
            for k in range(int(rng.integers(2, 5))):
                cy = int(h * (0.45 + 0.09 * k))
                d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=(255, 255, 255), width=max(1, r // 4))
    q = int(rng.integers(55, 91)) if train else 85
    buf = io.BytesIO()
    im.convert("RGB").save(buf, format="JPEG", quality=q)
    return np.asarray(Image.open(io.BytesIO(buf.getvalue())).convert("RGB"))


def video_frames(blob: bytes, k: int = 2, max_side: int = 1280) -> list[np.ndarray]:
    """mp4 바이트 → 장면 최대 k장(RGB). 키프레임만 풀어서 빨라요.

    맨 앞 장면은 되도록 빼요(사진으로 영상을 만드는 생성기는 첫 장면이 입력 사진 그대로일 수 있어요).
    키프레임이 맨 앞 하나뿐이면, 영상 가운데쯤 장면 하나를 풀어요. 망가진 영상은 빈 목록이에요.
    """
    import av
    from PIL import Image

    def small(a: np.ndarray) -> np.ndarray:
        if max(a.shape[:2]) <= max_side:
            return a
        im = Image.fromarray(a)
        im.thumbnail((max_side, max_side), Image.BILINEAR)
        return np.asarray(im)

    try:
        c = av.open(io.BytesIO(blob), mode="r")
    except Exception:
        return []
    try:
        vs = next((st for st in c.streams if st.type == "video"), None)
        if vs is None:
            return []
        dur = float(vs.duration * vs.time_base) if vs.duration and vs.time_base else (float(c.duration) / 1e6 if c.duration else 0.0)
        vs.codec_context.skip_frame = "NONKEY"
        keys: list[tuple[float, np.ndarray]] = []
        for fr in c.decode(vs):
            t = float(fr.time) if fr.time is not None else 0.0
            keys.append((t, small(fr.to_ndarray(format="rgb24"))))
            if len(keys) >= 10:
                break
    except Exception:
        keys = []
        dur = 0.0
    finally:
        try:
            c.close()
        except Exception:
            pass
    if dur <= 0 and keys:
        dur = max(t for t, _ in keys) + 1.0
    later = [x for x in keys if x[0] >= 0.15 * dur]
    if later:
        idx = np.linspace(0, len(later) - 1, num=min(k, len(later))).round().astype(int)
        return [later[i][1] for i in sorted(set(idx.tolist()))]
    # 키프레임이 맨 앞뿐: 가운데쯤까지 차례로 풀어요(최대 150장)
    try:
        c = av.open(io.BytesIO(blob), mode="r")
        vs = next((st for st in c.streams if st.type == "video"), None)
        if vs is None:
            return [keys[0][1]] if keys else []
        target = 0.5 * dur
        last = None
        for i, fr in enumerate(c.decode(vs)):
            last = fr
            if (fr.time is not None and float(fr.time) >= target) or i >= 150:
                break
        out = [small(last.to_ndarray(format="rgb24"))] if last is not None else []
        c.close()
        return out or ([keys[0][1]] if keys else [])
    except Exception:
        return [keys[0][1]] if keys else []


VIDEO_LABELS = {"ai": 1, "fake": 1, "human": 0, "real": 0}


def _video_files(src: dict) -> dict[str, list[str]]:
    """폴더(group) → Parquet 조각 경로들"""
    if src.get("local"):
        root = Path(src["local"])
        files = [str(p.relative_to(root)) for p in sorted(root.rglob("*.parquet"))]
    else:
        from huggingface_hub import HfApi

        files = HfApi().list_repo_files(src["repo"], repo_type="dataset")
    by: dict[str, list[str]] = {}
    for f in files:
        parts = f.split("/")
        if len(parts) == 2 and parts[1].endswith(".parquet") and parts[0] != "raw":
            by.setdefault(parts[0], []).append(f)
    return {g: sorted(v) for g, v in by.items()}


def _fetch(src: dict, rel: str, tmp: str, log=print) -> str:
    if src.get("local"):
        return str(Path(src["local"]) / rel)
    import time

    from huggingface_hub import hf_hub_download

    tries = int(src.get("retries", 4))
    for attempt in range(tries):
        try:
            return hf_hub_download(src["repo"], rel, repo_type="dataset", local_dir=tmp)
        except Exception as e:  # 잠깐 끊기거나 429(너무 자주): 조금 쉬었다가 다시(여러 컴퓨터가 한꺼번에 받으면 더 오래 쉬어요)
            log(f"  [{src['name']}] {rel} 받기 다시 시도({attempt + 1}/{tries}): {type(e).__name__}: {str(e)[:160]}")
            time.sleep(min(90, 5 * (attempt + 1) ** 2))
    raise RuntimeError(f"{rel}을 받지 못했어요.")


def iter_video_parquet(src: dict, seed: int = 0, log=print) -> Iterator[tuple[np.ndarray, int, str, str]]:
    import os
    import tempfile

    import pyarrow.parquet as pq

    groups = dict(src.get("groups", {}))
    holdout = dict(src.get("holdout", {}))
    want = {**{g: int(n) for g, n in groups.items()}, **{g: int(n) for g, n in holdout.items()}}
    # part: {폴더: [k, m]} 이면 그 폴더의 조각 중 (정렬한 순서) % m == k 인 것만 써요(여러 컴퓨터가 나눠 받을 때).
    part = {g: (int(v[0]), int(v[1])) for g, v in dict(src.get("part", {})).items()}
    # by_src: 같은 원본 영상(src 칸)에서 나온 영상(창 나누기, 다시 만든 쌍둥이 등)은 학습·확인·시험 중 한 곳에만 가게 해요.
    by_src = bool(src.get("split_by_src", False))
    k = int(src.get("frames", 2))
    files = _video_files(src)
    rng = np.random.default_rng(seed)
    tmp = tempfile.mkdtemp(prefix="jinjja-video-")
    total = {0: 0, 1: 0}
    for g, cap in want.items():
        shards = files.get(g, [])
        if g in part:
            k_, m_ = part[g]
            shards = [f for i, f in enumerate(sorted(shards)) if i % m_ == k_]
        if not shards:
            log(f"  [{src['name']}] 폴더가 없어요: {g}")
            continue
        tag = ("holdout:v:" if g in holdout else "v:") + g
        took, bad = 0, 0
        for si in rng.permutation(len(shards)):
            if took >= cap:
                break
            rel = shards[int(si)]
            try:
                path = _fetch(src, rel, tmp, log)
            except Exception as e:
                log(f"  [{src['name']}] 건너뛰어요: {e}")
                continue
            try:
                pf = pq.ParquetFile(path)
                cols = [c for c in ("id", "label", "video", "src") if c in pf.schema_arrow.names]
                if "video" not in cols or "label" not in cols:
                    log(f"  [{src['name']}] {rel}: video·label 칸이 없어요")
                    continue
                for batch in pf.iter_batches(batch_size=8, columns=cols):
                    rows = batch.to_pylist()
                    for j, row in enumerate(rows):
                        if took >= cap:
                            break
                        y = VIDEO_LABELS.get(str(row.get("label", "")).strip().lower())
                        blob = row.get("video")
                        if isinstance(blob, dict):
                            blob = blob.get("bytes")
                        if y is None or not blob:
                            continue
                        frames = video_frames(blob, k)
                        if not frames:
                            bad += 1
                            continue
                        rid = row.get("id") or f"{rel}:{j}"
                        sv = str(row.get("src") or "").strip()
                        skey = f"{src['name']}:src:{sv}" if by_src and sv else f"{src['name']}:{rid}"
                        took += 1
                        total[y] += 1
                        for fi, rgb in enumerate(frames):
                            if min(rgb.shape[:2]) < 64:
                                continue
                            yield rgb, y, tag, f"{src['name']}:{rid}#{fi}", skey
            finally:
                if not src.get("local"):
                    try:
                        os.remove(path)
                    except OSError:
                        pass
        log(f"  [{src['name']}] {tag}: 영상 {took}/{cap}개" + (f" (못 연 영상 {bad}개)" if bad else ""))
    log(f"  [{src['name']}] 모두: AI 영상 {total[1]}개, 진짜 영상 {total[0]}개")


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
        elif src.get("type") == "video_parquet":
            yield from iter_video_parquet(src, seed)
        else:
            raise ValueError(f"모르는 자료 종류예요: {src.get('type')}")


def load_sources(path: str) -> list[dict]:
    items = json.loads(Path(path).read_text())
    return [s for s in items if not s.get("disabled")]
