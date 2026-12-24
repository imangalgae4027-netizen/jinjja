"""배포 파일 만들기: head.json(판정 머리)과 manifest.json(최신 모델 안내서).

형식은 앱의 src/core/head.ts(parseHead), src/core/manifest.ts(parseManifest)와 맞아요.
"""
from __future__ import annotations

import base64
import datetime as dt
import json
from pathlib import Path

import numpy as np

from . import FORMAT


def b64(a: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(a).tobytes()).decode()


def quantize_rows(E: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    m = np.abs(E).max(axis=1)
    s = np.where(m > 0, m / 127, 1).astype(np.float32)
    q = np.clip(np.round(E / s[:, None]), -127, 127).astype(np.int8)
    return q, s


def head_json(res: dict, X: np.ndarray, y: np.ndarray, version: str, backbone_id: str, video: dict | None = None) -> dict:
    """판정 머리 파일. video(영상 머리)가 있으면 'video'에 따로 넣어요(예전 앱은 이 칸을 모르고 사진 머리만 써요)."""
    a = res["anchors"]
    q, s = quantize_rows(np.asarray(X, np.float32)[a])
    extra = {}
    if video is not None:
        extra["video"] = {"w": b64(np.asarray(video["w"], "<f4")), "b": float(video["b"]), "T": float(video["T"]),
                          "thr": video["thr"], "metrics": video["metrics"]}
    return {
        "format": FORMAT,
        "version": version,
        "backbone": backbone_id,
        "dim": int(len(res["w"])),
        "w": b64(np.asarray(res["w"], "<f4")),
        "b": float(res["b"]),
        "T": float(res["T"]),
        "thr": res["thr"],
        "anchors": {"n": int(len(a)), "q": b64(q), "s": b64(s.astype("<f4")), "y": b64(np.asarray(y, np.uint8)[a])},
        "metrics": res["metrics"],
        **extra,
    }


def read_head(path: str | Path) -> dict:
    j = json.loads(Path(path).read_text())
    w = np.frombuffer(base64.b64decode(j["w"]), "<f4").astype(np.float64)
    return {"w": w, "b": float(j["b"]), "T": float(j["T"]), "thr": j["thr"], "version": j.get("version", ""),
            "backbone": j.get("backbone", ""), "metrics": j.get("metrics", {})}


def version_now(now: dt.datetime | None = None) -> str:
    now = now or dt.datetime.now(dt.timezone.utc)
    return now.strftime("%Y.%m.%d.%H%M")


def manifest(version: str, backbone: dict, backbone_url: str, head_url: str, head_sha: str, head_bytes: int, notes: str = "", check: dict | None = None) -> dict:
    m = {
        "format": FORMAT,
        "version": version,
        "created": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "backbone": {
            "id": backbone["id"], "url": backbone_url, "sha256": backbone["sha256"], "bytes": int(backbone["bytes"]),
            "input": backbone["input"], "output": backbone["output"], "size": int(backbone["size"]),
            "mean": backbone["mean"], "std": backbone["std"], "dim": int(backbone["dim"]),
        },
        "head": {"url": head_url, "sha256": head_sha, "bytes": int(head_bytes), "version": version},
        "notes": notes,
    }
    if check:
        m["backbone"]["check"] = check
    return m


def release_url(repo: str, tag: str, file: str) -> str:
    return f"https://github.com/{repo}/releases/download/{tag}/{file}"
