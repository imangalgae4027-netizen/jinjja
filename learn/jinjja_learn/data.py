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


_FONTS: dict[int, object] = {}
FONT_PATHS = ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", "/usr/share/fonts/opentype/noto/NotoSansCJK-Black.ttc",
              "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
              "/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")


def _font(size: int):
    """한글 글꼴(없으면 기본 글꼴). 크기마다 한 번만 열어요."""
    from PIL import ImageFont

    size = max(8, int(size))
    if size not in _FONTS:
        f = None
        for path in FONT_PATHS:
            try:
                f = ImageFont.truetype(path, size)
                break
            except Exception:
                continue
        _FONTS[size] = f or ImageFont.load_default()
    return _FONTS[size]


def _hangul_words(rng: np.random.Generator, n: int) -> str:
    return " ".join("".join(chr(0xAC00 + int(rng.integers(0, 11172))) for _ in range(int(rng.integers(2, 5)))) for _ in range(n))


def edit_like(im, rng: np.random.Generator):
    """뉴스·쇼츠 편집처럼: 모자이크·흐림 상자, 위아래 흐린 띠, 한글 자막, 작은 글자 상자, 방송사 로고 글자, 위아래 제목 띠(검은 여백).

    AI 영상과 진짜 영상 모두에 똑같이 넣어요. 그래서 편집 자체는 AI 판단에 쓰지 않게 배워요.
    (모자이크·흐림은 생성 AI의 뭉개진 결과와 비슷해 보여서, 편집한 진짜 영상을 AI로 오해하는 일이 있었어요.)
    """
    from PIL import Image, ImageDraw, ImageFilter

    im = im.convert("RGB")
    w, h = im.size
    if rng.random() < 0.6:  # 모자이크·흐림 상자(얼굴·번호판·간판 가리기)
        for _ in range(int(rng.integers(1, 4))):
            bw, bh = int(w * rng.uniform(0.06, 0.3)), int(h * rng.uniform(0.05, 0.25))
            x0, y0 = int(rng.integers(0, max(1, w - bw))), int(rng.integers(0, max(1, h - bh)))
            box = im.crop((x0, y0, x0 + bw, y0 + bh))
            if rng.random() < 0.5:
                k = max(4, int(min(bw, bh) / rng.uniform(3, 9)))
                box = box.resize((max(1, bw // k), max(1, bh // k)), Image.BILINEAR).resize((bw, bh), Image.NEAREST)
            else:
                box = box.filter(ImageFilter.GaussianBlur(float(rng.uniform(4, 14))))
            im.paste(box, (x0, y0))
    if rng.random() < 0.25:  # 위나 아래 넓은 흐린 띠(배경 가리기)
        bh = int(h * rng.uniform(0.12, 0.35))
        y0 = 0 if rng.random() < 0.5 else h - bh
        im.paste(im.crop((0, y0, w, y0 + bh)).filter(ImageFilter.GaussianBlur(float(rng.uniform(6, 18)))), (0, y0))
    d = ImageDraw.Draw(im)
    if rng.random() < 0.5:  # 한글 자막(흰 글자 + 검은 테두리, 가끔 노란 글자)
        f = _font(h * rng.uniform(0.045, 0.075))
        text = _hangul_words(rng, int(rng.integers(2, 6)))
        tw = d.textlength(text, font=f) if hasattr(d, "textlength") else len(text) * f.size
        x = max(2, int((w - tw) / 2 + w * rng.uniform(-0.05, 0.05)))
        y = int(h * rng.uniform(0.7, 0.88))
        fill = (255, 230, 60) if rng.random() < 0.2 else (255, 255, 255)
        d.text((x, y), text, font=f, fill=fill, stroke_width=int(rng.integers(2, 5)), stroke_fill=(0, 0, 0))
    if rng.random() < 0.25:  # 작은 글자 상자(흰 바탕 검은 글자)
        f = _font(h * rng.uniform(0.03, 0.045))
        text = _hangul_words(rng, int(rng.integers(1, 4)))
        x, y = int(w * rng.uniform(0.03, 0.3)), int(h * rng.uniform(0.55, 0.8))
        tw = d.textlength(text, font=f) if hasattr(d, "textlength") else len(text) * f.size
        d.rectangle((x - 4, y - 3, x + tw + 4, y + f.size + 6), fill=(255, 255, 255))
        d.text((x, y), text, font=f, fill=(0, 0, 0))
    if rng.random() < 0.4:  # 방송사·채널 로고 글자(오른쪽·왼쪽 위)
        f = _font(h * rng.uniform(0.03, 0.05))
        logo = "".join(chr(int(c)) for c in rng.integers(97, 123, int(rng.integers(3, 6))))
        if rng.random() < 0.4:
            logo += " news"
        x = int(w * (rng.uniform(0.75, 0.88) if rng.random() < 0.6 else rng.uniform(0.03, 0.1)))
        d.text((x, int(h * rng.uniform(0.03, 0.08))), logo, font=f, fill=(255, 255, 255), stroke_width=1, stroke_fill=(90, 90, 90))
    if rng.random() < 0.12:  # 위아래 제목 띠(쇼츠 편집: 가로 영상을 세로 화면 가운데에)
        H2 = int(w * 16 / 9)
        if H2 > h:
            bg = tuple(int(v) for v in (rng.integers(0, 40, 3) if rng.random() < 0.5 else rng.integers(0, 120, 3)))
            canvas = Image.new("RGB", (w, H2), bg)
            top = int((H2 - h) * rng.uniform(0.35, 0.6))
            canvas.paste(im, (0, top))
            dc = ImageDraw.Draw(canvas)
            f = _font(w * rng.uniform(0.05, 0.075))
            for li in range(2):
                text = _hangul_words(rng, int(rng.integers(2, 4)))
                dc.text((int(w * 0.06), int(top * (0.35 + 0.28 * li))), text, font=f,
                        fill=(255, 255, 255) if li == 0 else (255, 210, 40), stroke_width=1, stroke_fill=(0, 0, 0))
            im = canvas
    return im


# 편집(모자이크·흐림·자막·로고)을 학습 장면에 넣을 확률. 2026-12-25에 0.4(영상)·0.25(사진)로 크게 학습해 봤더니
# 생성기 대부분은 더 잘 잡았지만 전체 시험 점수(영상 AUC 0.954 → 0.946)와 말하는 사람(Ovi) 잡기가 떨어지고,
# 진짜 영상의 '의심 이상'도 7.5% → 8.8%로 늘어서 배포하지 않았어요. 그래서 기본은 꺼 둬요(시험해 볼 때만 켜요).
EDIT_P = 0.0
PHOTO_EDIT_P = 0.0


def screen_like(rgb: np.ndarray, rng: np.random.Generator, train: bool) -> np.ndarray:
    """휴대폰으로 영상을 볼 때 '항상 살펴보기'가 보는 모습처럼 만들어요.

    앱은 화면 사진을 가로 720픽셀로 줄여서 봐요. 세로 영상(쇼츠·틱톡)은 화면 가로를 가득 채우고,
    가로 영상은 화면에 작게(가로 405~720픽셀) 나와요. 플랫폼은 영상을 다시 압축해요(JPEG로 비슷하게).
    그 위에 앱 화면처럼: 자막·아이디 글자, 오른쪽 버튼(동그라미), 아래쪽 어두운 그라데이션, 위쪽 상태 표시줄,
    재생 막대, 밝기·대비·색 변화(화면 설정·HDR), 선명하게 만들기, 두 번 압축(다시 올린 영상)을 무작위로 얹어요.
    train=False(확인·시험)는 rng를 자료마다 정해진 값으로 주면 같은 분포로 늘 같은 결과가 나와요.
    """
    from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

    im = Image.fromarray(np.ascontiguousarray(rgb[..., :3]))
    W, H = im.size
    portrait = H >= W
    target = 720 if portrait else int(rng.integers(405, 721))
    if W > target:
        s = target / W
        im = im.resize((target, max(1, round(H * s))), Image.BILINEAR)
    if rng.random() < EDIT_P:  # 뉴스·쇼츠 편집(AI·진짜 양쪽에 똑같이)
        im = edit_like(im, rng)
    w, h = im.size
    if rng.random() < 0.5:  # 밝기·대비·색(화면 밝기, 블루라이트 필터, HDR 톤)
        im = ImageEnhance.Brightness(im).enhance(float(rng.uniform(0.88, 1.12)))
        im = ImageEnhance.Contrast(im).enhance(float(rng.uniform(0.88, 1.12)))
        im = ImageEnhance.Color(im).enhance(float(rng.uniform(0.85, 1.15)))
    if rng.random() < 0.2:  # 플랫폼의 선명하게 만들기
        im = im.filter(ImageFilter.UnsharpMask(radius=float(rng.uniform(0.8, 1.6)), percent=int(rng.integers(40, 120)), threshold=2))
    if rng.random() < 0.4:  # 아래쪽 어두운 그라데이션(설명 글자 뒤)
        g = int(h * rng.uniform(0.2, 0.35))
        a = np.zeros((h, 1), np.float32)
        a[h - g:, 0] = np.linspace(0, float(rng.uniform(0.35, 0.6)), g)
        arr = np.asarray(im).astype(np.float32) * (1 - a[..., None])
        im = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(im)
    if rng.random() < 0.45:  # 자막·설명 글자
        y = int(h * rng.uniform(0.55, 0.9))
        x = int(w * rng.uniform(0.03, 0.2))
        n = int(rng.integers(6, 28))
        text = "".join(chr(int(c)) for c in rng.integers(65, 91, n))
        for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            d.text((x + dx, y + dy), text, fill=(0, 0, 0))
        d.text((x, y), text, fill=(255, 255, 255))
    if rng.random() < 0.3:  # 아이디(@…)
        n = int(rng.integers(5, 14))
        d.text((int(w * 0.04), int(h * rng.uniform(0.78, 0.9))), "@" + "".join(chr(int(c)) for c in rng.integers(97, 123, n)), fill=(255, 255, 255))
    if portrait and rng.random() < 0.45:  # 오른쪽 버튼(동그라미)
        r = max(6, int(w * 0.035))
        cx = int(w * 0.92)
        for k in range(int(rng.integers(2, 5))):
            cy = int(h * (0.45 + 0.09 * k))
            d.ellipse((cx - r, cy - r, cx + r, cy + r), outline=(255, 255, 255), width=max(1, r // 4))
    if rng.random() < 0.25:  # 위쪽 상태 표시줄(시간·배터리)
        bh = max(8, int(h * 0.03))
        if rng.random() < 0.5:
            d.rectangle((0, 0, w, bh), fill=(0, 0, 0))
        d.text((int(w * 0.05), max(0, bh // 2 - 5)), f"{int(rng.integers(1, 13))}:{int(rng.integers(0, 60)):02d}", fill=(255, 255, 255))
        d.rectangle((int(w * 0.86), bh // 3, int(w * 0.93), bh - bh // 3), outline=(255, 255, 255))
    if rng.random() < 0.25:  # 재생 막대
        yb = int(h * rng.uniform(0.93, 0.985))
        d.line((0, yb, w, yb), fill=(150, 150, 150), width=2)
        d.line((0, yb, int(w * rng.uniform(0.05, 0.95)), yb), fill=(255, 255, 255) if rng.random() < 0.5 else (255, 40, 80), width=2)
    if rng.random() < 0.3:  # 두 번 압축(다시 올린 영상): 한 번 줄였다가 키우고 압축
        q0 = int(rng.integers(50, 80))
        buf0 = io.BytesIO()
        small_ = im.convert("RGB").resize((max(1, int(w * 0.7)), max(1, int(h * 0.7))), Image.BILINEAR)
        small_.save(buf0, format="JPEG", quality=q0)
        im = Image.open(io.BytesIO(buf0.getvalue())).convert("RGB").resize((w, h), Image.BILINEAR)
    q = int(rng.integers(55, 91))
    buf = io.BytesIO()
    im.convert("RGB").save(buf, format="JPEG", quality=q)
    return np.asarray(Image.open(io.BytesIO(buf.getvalue())).convert("RGB"))


def key_rng(key: str) -> np.random.Generator:
    """확인·시험 자료의 화면 흉내는 자료 이름마다 정해진 무작위(늘 같은 결과)."""
    return np.random.default_rng(int(hashlib.sha1(key.encode()).hexdigest()[:12], 16))


def video_frames_spread(blob: bytes, fracs=(0.3, 0.5, 0.7), max_side: int = 1280) -> list[np.ndarray]:
    """영상 길이의 정한 지점(기본 30·50·70%)마다 장면 하나씩. 앱이 영상 하나에서 장면 여러 장을 모아 보는 것과 같게.

    처음부터 차례로 풀다가 마지막 지점을 지나면 멈춰요(키프레임이 적은 영상도 장면을 여러 장 얻어요).
    한 장면이 여러 지점에 걸리면(아주 짧은 영상) 한 번만 넣어요. 길이를 모르면 키프레임 방식(video_frames)으로 해요.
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
    out: list[np.ndarray] = []
    try:
        vs = next((st for st in c.streams if st.type == "video"), None)
        if vs is None:
            return []
        dur = float(vs.duration * vs.time_base) if vs.duration and vs.time_base else (float(c.duration) / 1e6 if c.duration else 0.0)
        if dur <= 0:
            c.close()
            return video_frames(blob, len(fracs), max_side)
        targets = sorted(float(f) * dur for f in fracs)
        i = 0
        last = None
        for fr in c.decode(vs):
            last = fr
            if fr.time is None:
                continue
            t = float(fr.time)
            if i < len(targets) and t >= targets[i]:
                out.append(small(fr.to_ndarray(format="rgb24")))
                while i < len(targets) and t >= targets[i]:
                    i += 1
            if i >= len(targets):
                break
        if not out and last is not None:
            out.append(small(last.to_ndarray(format="rgb24")))
    except Exception:
        pass
    finally:
        try:
            c.close()
        except Exception:
            pass
    return out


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
    # frames_mode "spread": 영상 길이의 여러 지점에서 장면을 하나씩(키프레임이 적은 영상도 k장)
    spread = src.get("frames_mode") == "spread"
    fracs = tuple(src.get("fracs") or np.linspace(0.3, 0.7, k).round(3).tolist())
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
                        frames = video_frames_spread(blob, fracs) if spread else video_frames(blob, k)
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

    img_cols = _img_cols(src)
    extra = [src.get("label", "label") if src.get("label_const") is None else "", src.get("group", ""), src.get("id", ""),
             src.get("width", ""), src.get("height", "")] + [g for _, g in (src.get("pairs") or [])] + list((src.get("drop") or {}).keys())
    cols = [c for c in dict.fromkeys(img_cols + extra) if c]
    kw = dict(split=src.get("split", "train"), streaming=True)
    if src.get("data_files"):
        kw["data_files"] = src["data_files"]
    try:
        ds = load_dataset(src["path"], src.get("config"), columns=cols, **kw)
    except (TypeError, ValueError):
        ds = load_dataset(src["path"], src.get("config"), **kw)
        have = set(ds.column_names or cols)
        ds = ds.select_columns([c for c in cols if c in have])
    if not src.get("url"):
        for c in img_cols:
            try:
                # 망가진 사진 하나 때문에 전체가 멈추지 않게, 사진 풀기는 iter_hf에서 하나씩 해요
                ds = ds.cast_column(c, HFImage(decode=False))
            except Exception:
                pass
    return ds


def _parquet_files(src: dict) -> list[str]:
    """files(무늬, 예: "data/manual/*.parquet")에 맞는 Parquet 조각 이름들(정렬)."""
    import fnmatch

    pats = src["files"] if isinstance(src["files"], list) else [src["files"]]
    if src.get("local"):  # 시험용: 내 폴더의 같은 모양 Parquet
        root = Path(src["local"])
        names = [str(q.relative_to(root)) for q in root.rglob("*.parquet")]
    else:
        from huggingface_hub import HfApi

        names = HfApi().list_repo_files(src["path"], repo_type="dataset")
    return sorted(n for n in names if n.endswith(".parquet") and any(fnmatch.fnmatch(n, p) for p in pats))


def _parquet_rows(src: dict, name: str, cols: list[str], batch: int = 4):
    """Parquet 조각 하나를 몇 줄씩 흘려 읽어요. 사진이 큰 자료는 묶음(row group) 하나가 몇 GB라서,
    한꺼번에 올리지 않고 쪽(page) 단위로 받아요(메모리가 넘치지 않게)."""
    import pyarrow.parquet as pq

    def hf_open():
        from huggingface_hub import HfFileSystem

        return HfFileSystem().open(f"datasets/{src['path']}/{name}", "rb", block_size=4 << 20)

    opener = (lambda: open(Path(src["local"]) / name, "rb")) if src.get("local") else hf_open
    with opener() as f:
        pf = pq.ParquetFile(f, pre_buffer=False, buffer_size=4 << 20)
        have = set(pf.schema_arrow.names)
        use = [c for c in cols if c in have]
        for b in pf.iter_batches(batch_size=batch, columns=use, use_threads=False):
            yield from b.to_pylist()


def _img_cols(src: dict) -> list[str]:
    """사진이 든 칸들. pairs([[사진 칸, 생성기 칸], ...])가 있으면 한 줄에 사진이 여러 장이에요(예: 두 생성기 비교 자료)."""
    if src.get("pairs"):
        return [c for c, _ in src["pairs"]]
    return [src.get("url") or src.get("image", "image")]


_SESSION = None


def _get(url: str, timeout: float = 20.0) -> bytes | None:
    """사진 주소에서 내용을 받아요. 실패하면 None(죽은 주소가 꽤 있어요)."""
    global _SESSION
    import requests

    if _SESSION is None:
        _SESSION = requests.Session()
        _SESSION.headers["User-Agent"] = "jinjja-learn/1.0 (AI image detector training; github.com/imangalgae4027-netizen/jinjja)"
    for _ in range(2):
        try:
            r = _SESSION.get(url, timeout=timeout)
            if r.status_code == 200 and len(r.content) > 2000:
                return r.content
            if r.status_code in (404, 410, 403):
                return None
        except Exception:
            pass
    return None


def _get_many(urls: list[str], workers: int = 16) -> list[bytes | None]:
    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=workers) as ex:
        return list(ex.map(_get, urls))


def _skip_group(group: str, src: dict) -> bool:
    g = group.lower()
    if any(x.lower() in g for x in src.get("exclude_groups", [])):
        return True
    inc = src.get("include_groups")
    return bool(inc) and not any(x.lower() in g for x in inc)


def iter_hf(src: dict, seed: int = 0, log=print) -> Iterator[tuple[np.ndarray, int, str, str]]:
    """공개 데이터셋에서 AI·진짜 사진을 고루 꺼내요.

    더 쓸 수 있는 칸(모두 골라 써요):
      label_const: 0|1  — 정답 칸 없이 모두 진짜(0) 또는 모두 AI(1)인 자료
      only: 0|1         — 정답 칸은 있지만 한쪽만 모아요(예: AI 사진만 있는 자료)
      url: "칸"          — 사진 대신 사진 주소가 든 칸(여러 개를 한꺼번에 받아요)
      pairs: [[사진 칸, 생성기 칸], ...] — 한 줄에 사진이 여러 장(두 생성기 비교 자료)
      exclude_groups / include_groups: 생성기 이름(일부만 맞아도)으로 빼거나 고르기
      width/height + max_pixels: 너무 큰 사진은 받지 않아요(받는 시간을 아껴요)
      group_name: 종류 칸이 없을 때 쓸 종류 이름
      same_id: true — 같은 id의 사진(같은 프롬프트로 만든 여러 장)은 같은 묶음(학습·확인·시험)으로
      sample_every: k — 조각 안에서 k줄마다 한 줄만(줄이 주인·생성기 순서로 모여 있을 때)
      drop: {"칸": [값, ...]} — 그 값인 줄은 빼요(예: {"nsfw_flag": ["True"]})
    """
    files = _parquet_files(src) if src.get("files") else None
    ds = None if files is not None else _open_hf(src)
    label_col = src.get("label", "label")
    group_col = src.get("group", "")
    id_col = src.get("id", "")
    const = src.get("label_const")
    only = int(const) if const is not None else (int(src["only"]) if src.get("only") is not None else None)
    pairs = src.get("pairs") or [[_img_cols(src)[0], group_col]]
    feat = (getattr(ds, "features", None) or {}) if ds is not None else {}
    names = getattr(feat.get(label_col), "names", None) if const is None else None  # 정답 칸이 숫자(ClassLabel)면 이름으로 바꿔요
    per = int(src.get("per_class", 1000))
    want = {0: per, 1: per}
    if only is not None:
        want[1 - only] = 0
    if files is not None:
        n_shards = max(1, len(files))
        cols = [c for c in dict.fromkeys(_img_cols(src) + [label_col if const is None else "", group_col, id_col, src.get("width", ""),
                                                           src.get("height", "")] + [g for _, g in (src.get("pairs") or [])]
                                         + list((src.get("drop") or {}).keys())) if c]
    else:
        n_shards = max(1, int(getattr(ds, "num_shards", 1) or 1))
    # 한 조각에서 너무 많이 가져오지 않아야 여러 생성기와 사진이 고루 섞여요
    cap = per if n_shards == 1 else int(src.get("per_shard", max(50, per // 8)))
    # sample_every k: 조각 안에서 k줄마다 한 줄만 봐요(줄이 사진 주인·생성기 순서로 모여 있을 때 고루 섞으려고요. 주소만 있는 자료는 줄 읽기가 싸요)
    every = max(1, int(src.get("sample_every", 1) or 1))
    shard_scan = (per * 40 if n_shards == 1 else int(src.get("shard_scan", cap * 6))) * every
    limit = int(src.get("max_scan", per * 40)) * every
    max_px = int(src.get("max_pixels", 0) or 0)
    order = np.random.default_rng(seed).permutation(n_shards)
    # part [k, m]: 여러 컴퓨터가 나눠 읽을 때 조각 번호 % m == k 인 조각만 읽어요(서로 겹치지 않게)
    if src.get("part") and n_shards > 1:
        k_, m_ = int(src["part"][0]), int(src["part"][1])
        order = np.asarray([si for si in order if int(si) % m_ == k_], dtype=int)
    scanned, errors, used, dead = 0, 0, 0, 0
    batch: list[tuple[int, str, str, str]] = []  # 주소로 받을 것들(정답, 종류, 키, 주소)

    def flush(took):
        nonlocal dead
        if not batch:
            return
        got = _get_many([u for *_, u in batch])
        for (y, group, key, _), blob in zip(batch, got):
            if blob is None:
                dead += 1
                continue
            if want[y] <= 0 or took[y] >= cap:
                continue
            try:
                rgb = to_rgb(blob)
            except Exception:
                continue
            if min(rgb.shape[:2]) < 64:
                continue
            want[y] -= 1
            took[y] += 1
            yield rgb, y, group, key
        batch.clear()

    for si in order:
        if (want[0] <= 0 and want[1] <= 0) or scanned >= limit:
            break
        if files is not None:
            if not files:
                break
            part = _parquet_rows(src, files[int(si)], cols, batch=int(src.get("read_batch", 4)))
        else:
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
                if every > 1 and (j + int(si)) % every:
                    continue
                if any(str(row.get(c)) in {str(x) for x in vals} for c, vals in (src.get("drop") or {}).items()):
                    continue  # 예: 선정적인 사진 표시(nsfw_flag)가 있는 줄은 빼요
                if const is not None:
                    y = int(const)
                else:
                    v = row.get(label_col)
                    if names and isinstance(v, int) and 0 <= v < len(names):
                        v = names[v]
                    y = _label(v, src.get("fake", ["fake", 1]), src.get("real", ["real", 0]))
                if y is None or want[y] <= 0 or took[y] >= cap:
                    continue
                if max_px and src.get("width") and src.get("height"):
                    try:
                        if int(row.get(src["width"]) or 0) * int(row.get(src["height"]) or 0) > max_px:
                            continue
                    except (TypeError, ValueError):
                        pass
                rid = row.get(id_col) if id_col else None
                for k, (ic, gc) in enumerate(pairs):
                    if want[y] <= 0 or took[y] >= cap:
                        break
                    gv = row.get(gc) if gc else None
                    group = str(gv or src.get("group_name") or ("real" if y == 0 else "fake"))
                    if _skip_group(group, src):
                        continue
                    base = f"{src['name']}:{rid}" if rid not in (None, "") else f"{src['name']}:{int(si)}-{j}"
                    if len(pairs) > 1:
                        key = f"{base}#{k}"  # 같은 줄의 사진들은 같은 묶음(학습·확인·시험)으로 가요
                    elif src.get("same_id") and rid not in (None, ""):
                        key = f"{base}#{int(si)}-{j}"
                    else:
                        key = base
                    if src.get("url"):
                        u = row.get(ic)
                        if isinstance(u, str) and u.startswith("http"):
                            batch.append((y, group, key, u))
                            if len(batch) >= int(src.get("fetch_batch", 48)):
                                yield from flush(took)
                        continue
                    try:
                        rgb = to_rgb(row[ic])
                    except Exception:
                        continue
                    if min(rgb.shape[:2]) < 64:
                        continue
                    want[y] -= 1
                    took[y] += 1
                    yield rgb, y, group, key
            yield from flush(took)
        except Exception as e:  # 네트워크가 잠깐 끊기는 등: 이 조각은 건너뛰고 다음 조각을 읽어요
            batch.clear()
            errors += 1
            hint = " (HF_TOKEN을 넣으면 나아질 수 있어요)" if "429" in str(e) else ""
            log(f"  [{src['name']}] 조각 {int(si)}을 읽다 멈춰서 건너뛰어요: {type(e).__name__}: {str(e)[:200]}{hint}")
            if errors >= 5:
                raise
        used += 1
        log(f"  [{src['name']}] 조각 {used}개 읽음: AI {per - max(want[1], 0) if only != 0 else '-'}/{per}, "
            f"진짜 {per - max(want[0], 0) if only != 1 else '-'}/{per}" + (f", 못 받은 주소 {dead}개" if dead else ""))
    short = [n for c, n in ((1, "AI"), (0, "진짜")) if want[c] > 0 and only in (None, c)]
    if short:
        log(f"  [{src['name']}] 목표보다 적게 모였어요: " + ", ".join(f"{n} {per - max(want[c], 0)}/{per}" for c, n in ((1, "AI"), (0, "진짜")) if only in (None, c)))


def iter_csv_urls(src: dict, seed: int = 0, log=print) -> Iterator[tuple[np.ndarray, int, str, str]]:
    """사진 목록(CSV) + 사진 주소 틀로 사진을 받아요(예: Open Images 검증 사진, CC BY 2.0).

    {"type": "csv_urls", "name": "openimages", "csv": "https://…/validation-images-with-rotation.csv",
     "url": "https://…/validation/{ImageID}.jpg", "id": "ImageID", "label_const": 0, "per_class": 1500,
     "keep": {"License": ["by/2.0"]}}
    """
    import csv
    import tempfile

    import requests

    y = int(src.get("label_const", 0))
    per = int(src.get("per_class", 1000))
    try:
        with tempfile.NamedTemporaryFile(suffix=".csv") as tf:
            with requests.get(src["csv"], stream=True, timeout=60) as r:
                r.raise_for_status()
                for chunk in r.iter_content(1 << 20):
                    tf.write(chunk)
            tf.flush()
            with open(tf.name, newline="", encoding="utf-8", errors="replace") as f:
                rows = list(csv.DictReader(f))
    except Exception as e:  # 목록을 못 받으면 이 자료만 빼고 나머지로 해요
        log(f"  [{src['name']}] 사진 목록을 받지 못해서 건너뛰어요: {type(e).__name__}: {str(e)[:200]}")
        return
    keep = src.get("keep") or {}
    rows = [r for r in rows if all(any(x in (r.get(c) or "") for x in vals) for c, vals in keep.items())]
    id_col = src.get("id", "id")
    if src.get("part"):
        k_, m_ = int(src["part"][0]), int(src["part"][1])
        rows = [r for r in rows if int(hashlib.sha1(r[id_col].encode()).hexdigest()[:8], 16) % m_ == k_]
    order = np.random.default_rng(seed).permutation(len(rows))
    log(f"  [{src['name']}] 목록 {len(rows)}줄에서 {per}장을 받아요")
    got_n, dead, i = 0, 0, 0
    step = int(src.get("fetch_batch", 48))
    while got_n < per and i < len(order):
        chunk = [rows[int(t)] for t in order[i:i + step]]
        i += step
        blobs = _get_many([src["url"].format(**r) for r in chunk])
        for r, blob in zip(chunk, blobs):
            if got_n >= per:
                break
            if blob is None:
                dead += 1
                continue
            try:
                rgb = to_rgb(blob)
            except Exception:
                continue
            if min(rgb.shape[:2]) < 64:
                continue
            got_n += 1
            yield rgb, y, str(src.get("group_name") or src["name"]), f"{src['name']}:{r[id_col]}"
    log(f"  [{src['name']}] {got_n}장 받음(못 받은 주소 {dead}개)")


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
        elif src.get("type") == "csv_urls":
            yield from iter_csv_urls(src, seed)
        elif src.get("type") == "folder":
            yield from iter_folder(src)
        elif src.get("type") == "video_parquet":
            yield from iter_video_parquet(src, seed)
        else:
            raise ValueError(f"모르는 자료 종류예요: {src.get('type')}")


def load_sources(path: str) -> list[dict]:
    items = json.loads(Path(path).read_text())
    return [s for s in items if not s.get("disabled")]
