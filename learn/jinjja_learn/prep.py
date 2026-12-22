"""사진 다듬기 — 앱의 app/src/core/prep.ts와 똑같은 순서예요.

  1) 영역 고르기(비율 0~1, 없으면 전체)  2) 가운데 정사각형
  3) 상자 평균으로 k배 줄이기, k = max(1, floor(변 / size))
  4) 쌍선형 보간(픽셀 중심 기준)으로 size×size  5) (값/255 - 평균) / 표준편차, CHW
"""
from __future__ import annotations

import math

import numpy as np


def js_round(x: float) -> int:
    """자바스크립트 Math.round와 같은 반올림(0.5는 위로). 파이썬 round()는 짝수 쪽으로 가서 달라요."""
    return int(math.floor(x + 0.5))


def square_in(W: int, H: int, rect: dict | None = None) -> tuple[int, int, int]:
    rx, ry, rw, rh = 0, 0, W, H
    if rect:
        rx = min(W - 1, max(0, js_round(rect["x"] * W)))
        ry = min(H - 1, max(0, js_round(rect["y"] * H)))
        rw = max(1, min(W - rx, js_round(rect["w"] * W)))
        rh = max(1, min(H - ry, js_round(rect["h"] * H)))
    side = min(rw, rh)
    return rx + (rw - side) // 2, ry + (rh - side) // 2, side


def prep(rgb: np.ndarray, size: int, mean, std, rect: dict | None = None) -> np.ndarray:
    """rgb: (H, W, 3) uint8 → (3, size, size) float32"""
    if rgb.ndim != 3 or rgb.shape[2] < 3:
        raise ValueError("RGB 사진이 아니에요.")
    H, W = rgb.shape[:2]
    x0, y0, side = square_in(W, H, rect)
    k = max(1, side // size)
    m = side // k
    crop = rgb[y0:y0 + m * k, x0:x0 + m * k, :3].astype(np.float64)
    red = crop.reshape(m, k, m, k, 3).mean(axis=(1, 3))  # (m, m, 3)

    c = np.clip((np.arange(size) + 0.5) * (m / size) - 0.5, 0, m - 1)
    i1 = np.floor(c).astype(np.int64)
    i2 = np.minimum(i1 + 1, m - 1)
    f = c - i1
    fy = f[:, None, None]
    fx = f[None, :, None]
    a = red[i1][:, i1]
    b = red[i1][:, i2]
    d = red[i2][:, i1]
    e = red[i2][:, i2]
    v = (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy  # (size, size, 3)
    out = (v / 255.0 - np.asarray(mean, dtype=np.float64)) / np.asarray(std, dtype=np.float64)
    return np.ascontiguousarray(out.transpose(2, 0, 1)).astype(np.float32)


def test_pattern(W: int, H: int) -> np.ndarray:
    """앱 테스트(testPattern)와 같은 무늬"""
    y, x = np.mgrid[0:H, 0:W].astype(np.int64)
    r = (x * 7 + y * 13) % 256
    g = ((x * 3) ^ (y * 5)) % 256
    b = (x * y) % 256
    return np.stack([r, g, b], axis=-1).astype(np.uint8)
