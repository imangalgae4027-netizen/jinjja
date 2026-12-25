"""백본의 중간 단계 정보까지 함께 내는 ONNX 만들기.

지금 백본(CLIP ViT-B/16)은 마지막 층의 요약(무엇이 찍혔는지)만 내요. AI 영상을 가리는 흔적(질감·잡음·뭉개짐)은
중간 층에 더 많이 남아 있어서, 중간 층 정보도 같이 쓰면 진짜처럼 만든 AI 영상을 더 잘 가릴 수 있어요.
가중치와 계산은 그대로이고(8비트, 정수 계산), 중간 층 값을 꺼내 붙이는 작은 계산만 더해요(폰에서 거의 그대로예요).

부분(part) 이름
  final  : 지금 백본의 출력(마지막 층 요약, post_layernorm)
  clsK   : K번째 층(0부터) 뒤의 요약 토큰(CLS)
  meanK  : K번째 층 뒤의 조각 토큰(패치) 평균

build_probe: 시험용. 부분들의 날값을 이어 붙여요(학습 쪽에서 여러 조합을 시험해요).
build_deploy: 폰용. 묶음(block)마다 [이어 붙이기 → (x-평균)/표준편차 → (줄이기 행렬) → 길이 1]을 하고 이어 붙여요.
  학습 쪽 features()와 똑같은 값을 내요(앱은 마지막에 전체 길이를 1로 맞춰요).
"""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np

LAYER_OUT = "/m/encoder/layers.{i}/Add_1_output_0"
WIDTH = 768
INT_MAX = 2**62


def part_names(parts: str | list[str]) -> list[str]:
    out = [p.strip() for p in (parts.split(",") if isinstance(parts, str) else parts) if p.strip()]
    for p in out:
        if p != "final" and not re.fullmatch(r"(cls|mean)\d{1,2}", p):
            raise ValueError(f"모르는 부분 이름이에요: {p}")
    return out


def _load(src):
    import onnx

    m = onnx.load(str(src))
    g = m.graph
    outs = [o.name for o in g.output]
    if outs != ["embeds"]:
        raise ValueError(f"출력이 embeds 하나인 백본만 바꿀 수 있어요: {outs}")
    prod = next((n for n in g.node if "embeds" in n.output), None)
    if prod is None:
        raise ValueError("embeds를 만드는 계산을 못 찾았어요.")
    names = {t for n in g.node for t in n.output}
    return m, prod, names


def _opset(m) -> int:
    return next((o.version for o in m.opset_import if o.domain in ("", "ai.onnx")), 17)


def _part_tensors(m, prod, names, parts: list[str]) -> dict[str, str]:
    """부분 이름 → 그 값을 담은 텐서 이름(모양 [n, 768]). 필요한 계산을 그래프에 더해요."""
    from onnx import TensorProto, helper, numpy_helper

    g = m.graph
    # 지금 출력(embeds)을 'jz_final'로 이름을 바꾸고, 새 embeds는 마지막에 만들어요.
    for i, o in enumerate(prod.output):
        if o == "embeds":
            prod.output[i] = "jz_final"
    del g.output[:]
    if any(p.startswith("cls") for p in parts):
        g.initializer.append(numpy_helper.from_array(np.asarray(0, np.int64), "jz_idx0"))
    if any(p.startswith("mean") for p in parts):
        g.initializer.extend([
            numpy_helper.from_array(np.asarray([1], np.int64), "jz_s1"),
            numpy_helper.from_array(np.asarray([INT_MAX], np.int64), "jz_send"),
            numpy_helper.from_array(np.asarray([1], np.int64), "jz_ax1"),
        ])
    op = _opset(m)
    out: dict[str, str] = {}
    for p in parts:
        if p == "final":
            out[p] = "jz_final"
            continue
        k = int(re.sub(r"\D", "", p))
        src = LAYER_OUT.format(i=k)
        if src not in names:
            raise ValueError(f"{k}번째 층 출력({src})이 없어요.")
        if p.startswith("cls"):
            g.node.append(helper.make_node("Gather", [src, "jz_idx0"], [f"jz_{p}"], axis=1, name=f"jz/{p}"))
        else:
            g.node.append(helper.make_node("Slice", [src, "jz_s1", "jz_send", "jz_ax1"], [f"jz_{p}_tok"], name=f"jz/{p}/slice"))
            if op >= 18:
                g.node.append(helper.make_node("ReduceMean", [f"jz_{p}_tok", "jz_ax1"], [f"jz_{p}"], keepdims=0, name=f"jz/{p}"))
            else:
                g.node.append(helper.make_node("ReduceMean", [f"jz_{p}_tok"], [f"jz_{p}"], axes=[1], keepdims=0, name=f"jz/{p}"))
        out[p] = f"jz_{p}"
    return out


def _finish(m, last: str, dim: int, dst) -> None:
    import onnx
    from onnx import TensorProto, helper

    g = m.graph
    g.node.append(helper.make_node("Identity", [last], ["embeds"], name="jz/out"))
    vi = helper.make_tensor_value_info("embeds", TensorProto.FLOAT, ["n", dim])
    g.output.append(vi)
    onnx.save(m, str(dst))


def build_probe(src, dst, parts) -> int:
    """부분들의 날값을 이어 붙인 시험용 백본. 돌려주는 값: 출력 길이."""
    from onnx import helper

    parts = part_names(parts)
    m, prod, names = _load(src)
    t = _part_tensors(m, prod, names, parts)
    m.graph.node.append(helper.make_node("Concat", [t[p] for p in parts], ["jz_cat"], axis=1, name="jz/cat"))
    dim = WIDTH * len(parts)
    _finish(m, "jz_cat", dim, dst)
    return dim


def build_deploy(src, dst, blocks: list[dict]) -> int:
    """폰용 백본. blocks: [{"parts": [...], "mu": 배열|None, "inv": 배열|None, "pca": (Din, Dout) 배열|None}, ...]

    묶음마다: 이어 붙이기 → (x - mu) * inv → (pca 곱하기) → 길이 1(LpNormalization), 그리고 묶음들을 이어 붙여요.
    돌려주는 값: 출력 길이.
    """
    from onnx import helper, numpy_helper

    allp = []
    for b in blocks:
        for p in part_names(b["parts"]):
            if p not in allp:
                allp.append(p)
    m, prod, names = _load(src)
    t = _part_tensors(m, prod, names, allp)
    g = m.graph
    outs, dim = [], 0
    for bi, b in enumerate(blocks):
        ps = part_names(b["parts"])
        x = t[ps[0]]
        if len(ps) > 1:
            g.node.append(helper.make_node("Concat", [t[p] for p in ps], [f"jz_b{bi}_cat"], axis=1, name=f"jz/b{bi}/cat"))
            x = f"jz_b{bi}_cat"
        d = WIDTH * len(ps)
        if b.get("mu") is not None:
            mu = np.asarray(b["mu"], np.float32).reshape(1, d)
            inv = np.asarray(b["inv"], np.float32).reshape(1, d)
            g.initializer.extend([numpy_helper.from_array(mu, f"jz_b{bi}_mu"), numpy_helper.from_array(inv, f"jz_b{bi}_inv")])
            g.node.append(helper.make_node("Sub", [x, f"jz_b{bi}_mu"], [f"jz_b{bi}_c"], name=f"jz/b{bi}/sub"))
            g.node.append(helper.make_node("Mul", [f"jz_b{bi}_c", f"jz_b{bi}_inv"], [f"jz_b{bi}_z"], name=f"jz/b{bi}/mul"))
            x = f"jz_b{bi}_z"
        if b.get("pca") is not None:
            W = np.asarray(b["pca"], np.float32)
            if W.shape[0] != d:
                raise ValueError(f"줄이기 행렬 크기가 맞지 않아요: {W.shape} (입력 {d})")
            g.initializer.append(numpy_helper.from_array(W, f"jz_b{bi}_pca"))
            g.node.append(helper.make_node("MatMul", [x, f"jz_b{bi}_pca"], [f"jz_b{bi}_p"], name=f"jz/b{bi}/pca"))
            x = f"jz_b{bi}_p"
            d = W.shape[1]
        g.node.append(helper.make_node("LpNormalization", [x], [f"jz_b{bi}_n"], axis=1, p=2, name=f"jz/b{bi}/norm"))
        outs.append(f"jz_b{bi}_n")
        dim += d
    last = outs[0]
    if len(outs) > 1:
        g.node.append(helper.make_node("Concat", outs, ["jz_out"], axis=1, name="jz/out_cat"))
        last = "jz_out"
    _finish(m, last, dim, dst)
    return dim


# ---- 학습 쪽: 시험용 백본의 날값(부분들) → 폰용 백본과 같은 값 ----

def l2(x: np.ndarray) -> np.ndarray:
    n = np.linalg.norm(x, axis=1, keepdims=True)
    return x / np.where(n > 0, n, 1)


def part_slice(probe_parts: list[str], p: str) -> slice:
    j = probe_parts.index(p)
    return slice(j * WIDTH, (j + 1) * WIDTH)


def fit_block(Xraw: np.ndarray, probe_parts: list[str], parts: list[str], train_mask: np.ndarray, pca: int = 0,
              seed: int = 0, max_rows: int = 60000) -> dict:
    """묶음 하나의 표준화 값(평균·표준편차)과 줄이기 행렬(PCA)을 학습 자료로 정해요. 'final'만 있는 묶음은 길이 1만 해요."""
    parts = part_names(parts)
    if parts == ["final"]:
        return {"parts": parts, "mu": None, "inv": None, "pca": None}
    cols = np.concatenate([np.arange(WIDTH * probe_parts.index(p), WIDTH * (probe_parts.index(p) + 1)) for p in parts])
    idx = np.flatnonzero(train_mask)
    rng = np.random.default_rng(seed)
    if len(idx) > max_rows:
        idx = np.sort(rng.choice(idx, max_rows, replace=False))
    Z = np.asarray(Xraw[idx][:, cols], np.float32)
    mu = Z.mean(axis=0, dtype=np.float64)
    sd = Z.std(axis=0, dtype=np.float64)
    inv = 1.0 / np.maximum(sd, 1e-6)
    out = {"parts": parts, "mu": mu.astype(np.float32), "inv": inv.astype(np.float32), "pca": None}
    if pca and pca < Z.shape[1]:
        Z -= mu.astype(np.float32)
        Z *= inv.astype(np.float32)
        C = (Z.T @ Z).astype(np.float64) / max(1, len(Z) - 1)
        vals, vecs = np.linalg.eigh(C)
        order = np.argsort(vals)[::-1][:pca]
        out["pca"] = vecs[:, order].astype(np.float32)
        out["pca_var"] = float(vals[order].sum() / max(1e-12, vals.sum()))
    return out


def block_features(Xraw: np.ndarray, probe_parts: list[str], block: dict, rows=None, chunk: int = 20000) -> np.ndarray:
    parts = part_names(block["parts"])
    cols = np.concatenate([np.arange(WIDTH * probe_parts.index(p), WIDTH * (probe_parts.index(p) + 1)) for p in parts])
    rows = np.arange(len(Xraw)) if rows is None else np.asarray(rows)
    d = block["pca"].shape[1] if block.get("pca") is not None else len(cols)
    out = np.empty((len(rows), d), np.float32)
    for s in range(0, len(rows), chunk):
        r = rows[s:s + chunk]
        Z = np.asarray(Xraw[r][:, cols], np.float32)
        if block.get("mu") is not None:
            Z = (Z - block["mu"]) * block["inv"]
        if block.get("pca") is not None:
            Z = Z @ block["pca"]
        out[s:s + len(r)] = l2(Z)
    return out


def features(Xraw: np.ndarray, probe_parts: list[str], blocks: list[dict], rows=None) -> np.ndarray:
    """묶음들을 이어 붙이고 전체 길이를 1로(앱과 같아요)."""
    F = np.concatenate([block_features(Xraw, probe_parts, b, rows) for b in blocks], axis=1)
    return l2(F)


def save_blocks(blocks: list[dict], path) -> None:
    arrays, meta = {}, []
    for i, b in enumerate(blocks):
        meta.append({"parts": part_names(b["parts"]), "pca_var": b.get("pca_var")})
        for k in ("mu", "inv", "pca"):
            if b.get(k) is not None:
                arrays[f"b{i}_{k}"] = np.asarray(b[k], np.float32)
    import json

    np.savez_compressed(path, meta=json.dumps(meta), **arrays)


def load_blocks(path) -> list[dict]:
    import json

    z = np.load(path, allow_pickle=False)
    out = []
    for i, mt in enumerate(json.loads(str(z["meta"]))):
        b = {"parts": mt["parts"], "pca_var": mt.get("pca_var")}
        for k in ("mu", "inv", "pca"):
            b[k] = z[f"b{i}_{k}"] if f"b{i}_{k}" in z.files else None
        out.append(b)
    return out
