"""큰 AI 모델(백본)을 폰에서 돌릴 ONNX 파일로 내보내요.

후보가 여럿이고, 학습 파이프라인이 모두 시험해서 점수가 좋은 쪽을 골라요.
  - dinov2-small: 메타 DINOv2 ViT-S/14 (Apache-2.0). 작아요(8비트로 줄이면 약 25MB).
  - clip-b32: OpenAI CLIP ViT-B/32 (MIT). AI 사진 판별 연구에서 많이 써요(8비트로 줄이면 약 100MB, 원래는 350MB).
  - clip-b16: OpenAI CLIP ViT-B/16 (MIT). 크기는 b32와 비슷하지만 사진을 더 잘게(16픽셀) 봐서
    작은 흔적을 더 잘 잡아요. 대신 폰에서 계산이 약 4배 걸려요.
cost: 폰에서 한 번 살펴보는 데 드는 계산량(clip-b32 = 1). 점수 차이가 작으면 가벼운 쪽을 골라요.

줄이는 방법: 가중치만 8비트로 바꾸고 계산은 그대로 해요(MatMulNBits, onnxruntime 1.24 이상).
실제 사진으로 원래 모델과 비교해서, 거의 같을 때만 줄인 모델을 써요. 아니면 원래 모델을 써요.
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
        "cost": 1.0,
    },
    "clip-b16": {
        "hf": "openai/clip-vit-base-patch16",
        "kind": "clip",
        "size": 224,
        "mean": [0.48145466, 0.4578275, 0.40821073],
        "std": [0.26862954, 0.26130258, 0.27577711],
        "license": "MIT",
        "cost": 4.0,
    },
}
CANDIDATES["dinov2-small"]["cost"] = 1.3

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



PHOTO_NAMES = ("astronaut", "coffee", "chelsea", "rocket", "motorcycle_left", "hubble_deep_field",
               "immunohistochemistry", "retina", "colorwheel", "cat", "brick", "grass", "gravel")


def probe_images(size: int, mean, std, n_synth: int = 6) -> np.ndarray:
    """줄인 모델이 원래 모델과 같은지 볼 시험 사진.

    잡음 그림으로만 비교하면 실제 사진보다 점수가 후하게 나와요(CLIP 8비트: 잡음 0.97, 실제 사진 0.86).
    그래서 scikit-image에 든 실제 사진을 쓰고, 사진과 비슷한 합성 그림을 몇 장 더해요.
    """
    from .prep import prep

    imgs = []
    try:
        from skimage import data as sk

        for n in PHOTO_NAMES:
            try:
                im = np.asarray(getattr(sk, n)())
            except Exception:
                continue
            if im.ndim == 2:
                im = np.stack([im] * 3, -1)
            im = im[..., :3]
            if im.dtype != np.uint8:
                im = np.clip(im * (255.0 if im.max() <= 1.0 else 1.0), 0, 255).astype(np.uint8)
            imgs.append(im)
    except ImportError:
        pass
    rng = np.random.default_rng(0)
    for _ in range(n_synth):  # 부드러운 색 덩어리 + 결 + 약한 잡음
        h, w = 256, 320
        yy, xx = np.mgrid[0:h, 0:w] / max(h, w)
        img = np.zeros((h, w, 3))
        for _ in range(6):
            cx, cy, r = rng.random(), rng.random(), 0.1 + 0.4 * rng.random()
            img += np.exp(-(((xx - cx) ** 2 + (yy - cy) ** 2) / (r * r)))[..., None] * rng.random(3)
        img += 0.15 * np.sin(2 * np.pi * (xx * rng.integers(3, 30) + yy * rng.integers(3, 30)))[..., None]
        img = (img - img.min()) / (img.max() - img.min() + 1e-9)
        img = np.clip(img + rng.normal(0, 0.03, img.shape), 0, 1)
        imgs.append((img * 255).astype(np.uint8))
    return np.stack([prep(im, size, mean, std) for im in imgs]).astype(np.float32)


def _embed(path, x: np.ndarray) -> np.ndarray:
    import onnxruntime as ort

    s = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    out = np.concatenate([s.run([OUTPUT], {INPUT: x[i:i + 8]})[0] for i in range(0, len(x), 8)])
    return out / np.linalg.norm(out, axis=1, keepdims=True)


def _q_weights8(src, dst) -> None:
    """가중치만 8비트(계산은 그대로): 원래 모델과 거의 같아요. 폰의 onnxruntime 1.24 이상에서 돌아요."""
    import onnx
    from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

    q = MatMulNBitsQuantizer(onnx.load(str(src)), bits=8, block_size=128, is_symmetric=True)
    q.process()
    q.model.save_model_to_file(str(dst), use_external_data_format=False)


def _q_dynamic(src, dst) -> None:
    """계산까지 8비트(예전 방식): 더 작지만 원래 모델과 차이가 커질 수 있어요."""
    from onnxruntime.quantization import QuantType, quantize_dynamic

    quantize_dynamic(str(src), str(dst), weight_type=QuantType.QInt8, per_channel=True, op_types_to_quantize=["MatMul", "Gemm"])


SHRINK = (("int8w", _q_weights8), ("int8", _q_dynamic))


def accelerate(src, dst) -> int:
    """가중치(8비트)는 그대로 두고, 계산만 8비트 정수로 해요(MatMulNBits accuracy_level=4).

    요즘 휴대폰 칩(ARMv8.2 이상, 점곱 명령이 있는 칩: 2019년 이후 대부분)에서 AI 계산이 2~3배 빨라져요.
    정수 계산을 못 하는 예전 칩에서는 onnxruntime이 스스로 예전 방식(실수 계산)으로 돌려요(결과는 원래와 같아요).
    파일 크기는 그대로예요. 바꾼 계산층 수를 돌려줘요(0이면 바꿀 게 없어요).
    """
    import onnx
    from onnx import helper

    m = onnx.load(str(src))
    n = 0
    for node in m.graph.node:
        if node.op_type == "MatMulNBits":
            level = next((a.i for a in node.attribute if a.name == "accuracy_level"), 0)
            if level == 4:
                continue  # 이미 정수 계산이에요
            keep = [a for a in node.attribute if a.name != "accuracy_level"]
            del node.attribute[:]
            node.attribute.extend(keep + [helper.make_attribute("accuracy_level", 4)])
            n += 1
    if n:
        onnx.save(m, str(dst))
    return n


def shrink(fp32, name: str, probes: np.ndarray, out_dir, min_cos: float = 0.98, mean_cos: float = 0.995, log=print):
    """모델을 줄여 보고, 실제 사진에서 원래 모델과 거의 같은 첫 번째 방법을 골라요. 없으면 원래 모델."""
    ref = _embed(fp32, probes)
    for tag, fn in SHRINK:
        dst = Path(out_dir) / f"{name}.{tag}.onnx"
        try:
            fn(fp32, dst)
            got = _embed(dst, probes)
        except Exception as e:  # 이 방법을 못 쓰면 다음 방법으로
            log(f"[{name}] {tag} 방법으로 줄이지 못했어요: {type(e).__name__}: {str(e)[:200]}")
            Path(dst).unlink(missing_ok=True)
            continue
        cos = np.sum(ref * got, axis=1)
        log(f"[{name}] {tag}: {Path(dst).stat().st_size / 1e6:.0f}MB, 원래 모델과 닮은 정도 최소 {cos.min():.4f}, 평균 {cos.mean():.4f}")
        if cos.min() >= min_cos and cos.mean() >= mean_cos:
            return Path(dst), float(cos.min()), tag
        Path(dst).unlink(missing_ok=True)
    return Path(fp32), 1.0, "fp32"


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

    final, agree, how = fp32, 1.0, "fp32"
    if quantize:
        probes = probe_images(spec["size"], spec["mean"], spec["std"])
        final, agree, how = shrink(fp32, name, probes, out)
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
        "quant": how,
        "license": spec["license"],
        "source": spec["hf"],
        "cost": spec.get("cost", 1.0),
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
