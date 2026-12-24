"""휴대폰 AI 엔진의 '자체 점검' 자료를 만들어요.

정해진 무늬 사진(무늬 1)을 백본에 넣었을 때 나오는 요약값을 manifest.json의 backbone.check에 적어 둬요.
앱의 AI 엔진(app/modules/jinjja-native/.../Detector.kt)은 모델을 올릴 때 같은 무늬를 넣어 보고,
결과가 이 값과 많이 다르면(코사인 0.98 미만) 계산 방식을 바꿔요. 휴대폰마다 다른 계산 오류를 잡아내요.

무늬 1: 빨강·초록·파랑 판(c = 0, 1, 2)마다 값 = (x·7 + y·13 + c·29) mod 256 (x: 가로, y: 세로)
"""
from __future__ import annotations

import os

import numpy as np

PATTERN = 1


def pattern(size: int) -> np.ndarray:
    """(3, size, size) uint8 무늬. Detector.testPattern과 똑같아요."""
    c, y, x = np.meshgrid(np.arange(3), np.arange(size), np.arange(size), indexing="ij")
    return ((x * 7 + y * 13 + c * 29) % 256).astype(np.uint8)


def normalize(rgb: np.ndarray, mean, std) -> np.ndarray:
    """0~255 → 모델 입력(Detector.normalize와 같게 64비트로 계산한 뒤 32비트로)."""
    v = rgb.astype(np.float64) / 255.0
    m = np.asarray(mean, np.float64).reshape(3, 1, 1)
    s = np.asarray(std, np.float64).reshape(3, 1, 1)
    return ((v - m) / s).astype(np.float32)


def reference(onnx_path: str | os.PathLike, spec: dict) -> dict:
    """이 백본으로 무늬 1의 요약값(길이 1)을 계산해요."""
    import onnxruntime as ort

    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    x = normalize(pattern(int(spec["size"])), spec["mean"], spec["std"])[None]
    out = sess.run([spec["output"]], {spec["input"]: x})[0][0].astype(np.float64)
    n = float(np.linalg.norm(out))
    if not np.isfinite(n) or n <= 0:
        raise ValueError("점검 무늬의 요약값이 비었어요.")
    out = out / n
    return {"pattern": PATTERN, "embed": [round(float(v), 6) for v in out]}


def valid(check, dim: int) -> bool:
    return (isinstance(check, dict) and check.get("pattern") == PATTERN and isinstance(check.get("embed"), list)
            and len(check["embed"]) == int(dim) and all(isinstance(v, (int, float)) and np.isfinite(v) for v in check["embed"]))
