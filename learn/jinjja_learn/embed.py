"""사진 → 요약값(임베딩). 폰과 같은 ONNX 백본과 같은 다듬기 순서를 써요."""
from __future__ import annotations

import numpy as np

from .prep import prep


class Embedder:
    def __init__(self, spec: dict, threads: int = 0, raw: bool = False):
        import onnxruntime as ort

        so = ort.SessionOptions()
        if threads:
            so.intra_op_num_threads = threads
        self.spec = spec
        self.sess = ort.InferenceSession(spec["path"], sess_options=so, providers=["CPUExecutionProvider"])
        self.input = spec["input"]
        self.output = spec["output"]
        self.raw = raw  # True: 길이를 1로 맞추지 않은 날값(시험용 여러 층 백본)

    def tensors(self, images: list[np.ndarray], rects: list[dict | None] | None = None) -> np.ndarray:
        s = self.spec
        rects = rects or [None] * len(images)
        return np.stack([prep(img, s["size"], s["mean"], s["std"], r) for img, r in zip(images, rects)])

    def run(self, x: np.ndarray) -> np.ndarray:
        e = self.sess.run([self.output], {self.input: x.astype(np.float32)})[0].astype(np.float32)
        if self.raw:
            return e
        n = np.linalg.norm(e, axis=1, keepdims=True)
        return e / np.where(n > 0, n, 1)

    def embed(self, images: list[np.ndarray], rects=None, batch: int = 16) -> np.ndarray:
        out = []
        rects = rects or [None] * len(images)
        for i in range(0, len(images), batch):
            out.append(self.run(self.tensors(images[i:i + batch], rects[i:i + batch])))
        return np.concatenate(out) if out else np.zeros((0, self.spec["dim"]), np.float32)
