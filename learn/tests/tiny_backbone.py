"""시험용 작은 '백본' ONNX를 만들어요(진짜 AI 모델 대신). 입력·출력 이름과 모양은 진짜와 같아요.
  색 평균 3개 + 고주파(라플라시안) 세기 3개 + 16배 줄인 모습을 무작위로 섞은 값 → 길이 dim
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

from jinjja_learn.backbones import sha256


def build(path: Path, dim: int = 64, size: int = 224) -> dict:
    rng = np.random.default_rng(42)
    lap = np.array([[0, 1, 0], [1, -4, 1], [0, 1, 0]], np.float32)
    W_lap = np.stack([lap[None]] * 3).astype(np.float32)  # (3,1,3,3) 채널별
    cells = (size // 16) ** 2 * 3
    R = (rng.normal(0, 1, (cells, dim - 6)) / np.sqrt(cells)).astype(np.float32)
    nodes = [
        helper.make_node("GlobalAveragePool", ["pixel_values"], ["gap"]),
        helper.make_node("Flatten", ["gap"], ["f_mean"]),
        helper.make_node("Conv", ["pixel_values", "W_lap"], ["lap"], group=3, pads=[1, 1, 1, 1]),
        helper.make_node("Abs", ["lap"], ["lap_abs"]),
        helper.make_node("GlobalAveragePool", ["lap_abs"], ["lap_gap"]),
        helper.make_node("Flatten", ["lap_gap"], ["f_hf0"]),
        helper.make_node("Mul", ["f_hf0", "k_hf"], ["f_hf"]),
        helper.make_node("AveragePool", ["pixel_values"], ["pool"], kernel_shape=[16, 16], strides=[16, 16]),
        helper.make_node("Flatten", ["pool"], ["f_pool"]),
        helper.make_node("MatMul", ["f_pool", "R"], ["proj"]),
        helper.make_node("Tanh", ["proj"], ["f_proj"]),
        helper.make_node("Concat", ["f_mean", "f_hf", "f_proj"], ["embeds"], axis=1),
    ]
    graph = helper.make_graph(
        nodes, "tiny",
        [helper.make_tensor_value_info("pixel_values", TensorProto.FLOAT, ["n", 3, size, size])],
        [helper.make_tensor_value_info("embeds", TensorProto.FLOAT, ["n", dim])],
        [numpy_helper.from_array(W_lap, "W_lap"), numpy_helper.from_array(R, "R"), numpy_helper.from_array(np.array([8.0], np.float32), "k_hf")],
    )
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    onnx.checker.check_model(model)
    path.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, str(path))
    digest = sha256(path)
    info = {"name": path.stem, "id": f"{path.stem}@{digest[:8]}", "path": str(path), "file": path.name, "sha256": digest,
            "bytes": path.stat().st_size, "input": "pixel_values", "output": "embeds", "size": size,
            "mean": [0.485, 0.456, 0.406], "std": [0.229, 0.224, 0.225], "dim": dim, "license": "test", "source": "test"}
    path.with_suffix(".json").write_text(json.dumps(info))
    return info


def synth_images(root: Path, n: int = 80, seed: int = 0):
    """진짜: 부드러운 무늬 + 작은 잡음 / AI: 같은 무늬 + 생성기 흔적(촘촘한 격자 또는 줄무늬)"""
    from PIL import Image

    rng = np.random.default_rng(seed)
    for sub, kinds in (("real", ["cam1", "cam2"]), ("ai", ["genA", "genB"])):
        for kind in kinds:
            d = root / sub / kind
            d.mkdir(parents=True, exist_ok=True)
            for i in range(n):
                H, W = int(rng.integers(220, 320)), int(rng.integers(220, 320))
                low = rng.normal(128, 40, (H // 32 + 2, W // 32 + 2, 3))
                img = np.asarray(Image.fromarray(np.clip(low, 0, 255).astype(np.uint8)).resize((W, H), Image.BICUBIC)).astype(np.float64)
                img += rng.normal(0, 2, img.shape)
                if sub == "ai":
                    yy, xx = np.mgrid[0:H, 0:W]
                    pat = ((xx + yy) % 2 * 2 - 1) if kind == "genA" else ((xx // 2) % 2 * 2 - 1)
                    img += 7 * pat[..., None]
                Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).save(d / f"{i:03d}.png")


def build_layered(path: Path, size: int = 32, tokens: int = 5, n_layers: int = 10) -> dict:
    """진짜 CLIP처럼 층 이름이 있는 작은 백본(층마다 [n, tokens, 768]). 여러 층 백본(layers.py) 시험용.

    마지막 출력 embeds = 마지막 층의 첫 토큰(CLS) → LayerNormalization (진짜 CLIP의 post_layernorm과 같은 모양)
    """
    W = 768
    rng = np.random.default_rng(7)
    cells = 3 * 4 * 4
    inits = [numpy_helper.from_array((rng.normal(0, 1, (cells, tokens * W)) / np.sqrt(cells)).astype(np.float32), "W0"),
             numpy_helper.from_array(np.asarray([0, tokens, W], np.int64), "shape3"),
             numpy_helper.from_array(np.asarray(0, np.int64), "idx0"),
             numpy_helper.from_array(np.ones(W, np.float32), "ln_w"), numpy_helper.from_array(np.zeros(W, np.float32), "ln_b")]
    k = size // 4
    nodes = [helper.make_node("Conv", ["pixel_values", "W_hp"], ["hp"], group=3, pads=[1, 1, 1, 1]),
             helper.make_node("Abs", ["hp"], ["hpa"]),
             helper.make_node("Add", ["pixel_values", "hpa"], ["mix"]),
             helper.make_node("AveragePool", ["mix"], ["pool"], kernel_shape=[k, k], strides=[k, k]),
             helper.make_node("Flatten", ["pool"], ["flat"]),
             helper.make_node("MatMul", ["flat", "W0"], ["tok0"]),
             helper.make_node("Reshape", ["tok0", "shape3"], ["/m/encoder/layers.0/Add_1_output_0"])]
    lap = np.array([[0, 1, 0], [1, -4, 1], [0, 1, 0]], np.float32)
    inits.append(numpy_helper.from_array(np.stack([lap[None]] * 3).astype(np.float32), "W_hp"))
    prev = "/m/encoder/layers.0/Add_1_output_0"
    for i in range(1, n_layers):
        c = numpy_helper.from_array(np.asarray([0.9 + 0.05 * i], np.float32), f"c{i}")
        mix = numpy_helper.from_array((np.eye(W) + rng.normal(0, 0.02, (W, W))).astype(np.float32), f"M{i}")
        inits += [c, mix]
        nodes += [helper.make_node("MatMul", [prev, f"M{i}"], [f"m{i}"]),
                  helper.make_node("Mul", [f"m{i}", f"c{i}"], [f"s{i}"]),
                  helper.make_node("Tanh", [f"s{i}"], [f"t{i}"]),
                  helper.make_node("Add", [prev, f"t{i}"], [f"/m/encoder/layers.{i}/Add_1_output_0"])]
        prev = f"/m/encoder/layers.{i}/Add_1_output_0"
    nodes += [helper.make_node("Gather", [prev, "idx0"], ["/m/Gather_output_0"], axis=1),
              helper.make_node("LayerNormalization", ["/m/Gather_output_0", "ln_w", "ln_b"], ["embeds"], axis=-1, epsilon=1e-5)]
    graph = helper.make_graph(nodes, "tiny-layered",
                              [helper.make_tensor_value_info("pixel_values", TensorProto.FLOAT, ["n", 3, size, size])],
                              [helper.make_tensor_value_info("embeds", TensorProto.FLOAT, ["n", W])], inits)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    onnx.checker.check_model(model)
    path.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, str(path))
    digest = sha256(path)
    info = {"name": "tinyclip", "id": f"tinyclip@{digest[:8]}", "path": str(path), "file": path.name, "sha256": digest,
            "bytes": path.stat().st_size, "input": "pixel_values", "output": "embeds", "size": size,
            "mean": [0.48145466, 0.4578275, 0.40821073], "std": [0.26862954, 0.26130258, 0.27577711], "dim": W}
    path.with_suffix(".json").write_text(json.dumps(info))
    return info
