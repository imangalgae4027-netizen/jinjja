"""큰 AI 모델(백본)을 폰에서 돌릴 ONNX 파일로 내보내요.

후보는 둘이고, 학습 파이프라인이 둘 다 시험해서 점수가 좋은 쪽을 골라요.
  - dinov2-small: 메타 DINOv2 ViT-S/14 (Apache-2.0). 작아요(8비트로 줄이면 약 25MB).
  - clip-b32: OpenAI CLIP ViT-B/32 (MIT). AI 사진 판별 연구에서 많이 써요(약 90MB).
출력 'embeds'는 길이 768인 요약값이에요. 앱과 학습 쪽 모두 길이를 1로 맞춰서 써요.

이 파일은 torch와 transformers가 필요해요(requirements-export.txt). GitHub Actions에서 돌아요.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

import numpy as np

CANDIDATES: dict[str, dict] = {
    "dinov2-small": {
        "hf": "facebook/dinov2-small",
        "kind": "dinov2",
        "size": 224,
        "mean": [0.485, 0.456, 0.406],
        "std": [0.229, 0.224, 0.225],
        "license": "Apache-2.0",
    },
    "clip-b32": {
        "hf": "openai/clip-vit-base-patch32",
        "kind": "clip",
        "size": 224,
        "mean": [0.48145466, 0.4578275, 0.40821073],
        "std": [0.26862954, 0.26130258, 0.27577711],
        "license": "MIT",
    },
}

INPUT = "pixel_values"
OUTPUT = "embeds"


def sha256(path: str | os.PathLike) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _wrap(name: str):
    import torch

    spec = CANDIDATES[name]
    if spec["kind"] == "dinov2":
        from transformers import AutoModel

        model = AutoModel.from_pretrained(spec["hf"])

        class Wrap(torch.nn.Module):
            def __init__(self, m):
                super().__init__()
                self.m = m

            def forward(self, pixel_values):
                h = self.m(pixel_values=pixel_values).last_hidden_state  # (n, 1+패치, 384)
                return torch.cat([h[:, 0], h[:, 1:].mean(dim=1)], dim=1)  # 요약 + 패치 평균 = 768

    else:
        from transformers import CLIPVisionModel

        model = CLIPVisionModel.from_pretrained(spec["hf"])

        class Wrap(torch.nn.Module):
            def __init__(self, m):
                super().__init__()
                self.m = m

            def forward(self, pixel_values):
                return self.m(pixel_values=pixel_values).pooler_output  # (n, 768)

    return Wrap(model.eval()).eval()


def export(name: str, out_dir: str | os.PathLike, quantize: bool = True) -> dict:
    """백본을 내보내고 사양(json)을 돌려줘요. 8비트로 줄인 모델이 원래 모델과 충분히 같을 때만 줄인 걸 써요."""
    import onnxruntime as ort
    import torch

    spec = CANDIDATES[name]
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    fp32 = out / f"{name}.fp32.onnx"
    wrap = _wrap(name)
    dummy = torch.zeros(1, 3, spec["size"], spec["size"])
    kw = dict(input_names=[INPUT], output_names=[OUTPUT], dynamic_axes={INPUT: {0: "n"}, OUTPUT: {0: "n"}}, opset_version=17, do_constant_folding=True)
    with torch.no_grad():
        try:
            torch.onnx.export(wrap, (dummy,), str(fp32), dynamo=False, **kw)
        except TypeError:  # 예전 torch에는 dynamo 옵션이 없어요
            torch.onnx.export(wrap, (dummy,), str(fp32), **kw)

    final = fp32
    agree = 1.0
    if quantize:
        from onnxruntime.quantization import QuantType, quantize_dynamic

        q8 = out / f"{name}.int8.onnx"
        quantize_dynamic(str(fp32), str(q8), weight_type=QuantType.QInt8)
        rng = np.random.default_rng(0)
        x = rng.normal(0, 1, size=(4, 3, spec["size"], spec["size"])).astype(np.float32)
        a = ort.InferenceSession(str(fp32), providers=["CPUExecutionProvider"]).run([OUTPUT], {INPUT: x})[0]
        b = ort.InferenceSession(str(q8), providers=["CPUExecutionProvider"]).run([OUTPUT], {INPUT: x})[0]
        a /= np.linalg.norm(a, axis=1, keepdims=True)
        b /= np.linalg.norm(b, axis=1, keepdims=True)
        agree = float(np.min(np.sum(a * b, axis=1)))
        if agree >= 0.98:
            final = q8
    dim = int(ort.InferenceSession(str(final), providers=["CPUExecutionProvider"]).get_outputs()[0].shape[1])
    digest = sha256(final)
    info = {
        "name": name,
        "id": f"{name}@{digest[:8]}",
        "path": str(final),
        "file": final.name,
        "sha256": digest,
        "bytes": final.stat().st_size,
        "input": INPUT,
        "output": OUTPUT,
        "size": spec["size"],
        "mean": spec["mean"],
        "std": spec["std"],
        "dim": dim,
        "int8_agreement": round(agree, 4),
        "license": spec["license"],
        "source": spec["hf"],
    }
    (out / f"{name}.json").write_text(json.dumps(info, ensure_ascii=False, indent=2))
    return info


def spec_from_file(path: str | os.PathLike) -> dict:
    """내보낸 백본 사양(json)이나, 시험용 ONNX의 사양을 읽어요."""
    info = json.loads(Path(path).read_text())
    for k in ("id", "path", "sha256", "bytes", "input", "output", "size", "mean", "std", "dim"):
        if k not in info:
            raise ValueError(f"백본 사양에 {k}가 없어요.")
    return info
