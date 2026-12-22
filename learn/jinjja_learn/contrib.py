"""익명 학습 참여 자료 받기 (learn-server의 /v1/export).

한 줄 = 사진 한 장의 요약값(8비트로 줄인 768개 숫자 + 배율)과 정답(0/1), 출처(user/meta/platform/camera).
사진 자체는 서버에 없어요. 같은 기기가 같은 요약값을 여러 번 보낸 건 하나로 쳐요.
"""
from __future__ import annotations

import base64
import json
import urllib.request

import numpy as np

SOURCE_WEIGHT = {"user": 0.6, "meta": 0.8, "platform": 0.6, "camera": 0.2}  # 서버 학습에서는 사용자 답을 조금 낮게 봐요


def parse_rows(rows: list[dict], dim: int, model: str) -> tuple[np.ndarray, np.ndarray, np.ndarray, list[str]]:
    X, y, w, keys = [], [], [], []
    seen = set()
    for r in rows:
        if r.get("model") != model or r.get("src") not in SOURCE_WEIGHT or r.get("y") not in (0, 1):
            continue
        try:
            q = np.frombuffer(base64.b64decode(r["q"]), np.int8)
        except Exception:
            continue
        if len(q) != dim:
            continue
        e = q.astype(np.float32) * float(r.get("s", 0) or 0)
        n = np.linalg.norm(e)
        if not np.isfinite(n) or n == 0:
            continue
        key = f"{r.get('install', '')}:{base64.b64encode(q[:32].tobytes()).decode()}"
        if key in seen:
            continue
        seen.add(key)
        X.append(e / n)
        y.append(int(r["y"]))
        w.append(SOURCE_WEIGHT[r["src"]])
        keys.append(f"contrib:{r.get('id', len(keys))}")
    if not X:
        return np.zeros((0, dim), np.float32), np.zeros(0), np.zeros(0), []
    return np.stack(X), np.asarray(y, np.float64), np.asarray(w, np.float64), keys


def fetch(url: str, token: str, since: int = 0, limit: int = 1000, max_pages: int = 200) -> list[dict]:
    rows: list[dict] = []
    cursor = since
    for _ in range(max_pages):
        req = urllib.request.Request(f"{url.rstrip('/')}/v1/export?since={cursor}&limit={limit}",
                                     headers={"authorization": f"Bearer {token}", "user-agent": "jinjja-learn"})
        with urllib.request.urlopen(req, timeout=60) as r:
            page = json.loads(r.read().decode())
        items = page.get("items", [])
        rows += items
        if not items or page.get("next") is None:
            break
        cursor = int(page["next"])
    return rows


def balance_cap(y: np.ndarray, frac: float = 0.8) -> np.ndarray:
    """기여 자료가 한쪽 정답으로만 몰리면(장난·공격) 영향이 커지지 않게, 많은 쪽을 줄여요."""
    idx = np.arange(len(y))
    if not len(y):
        return idx
    n1 = int((y == 1).sum())
    n0 = len(y) - n1
    hi, lo = (1, n0) if n1 > n0 else (0, n1)
    cap = max(lo, int(round(lo * frac / (1 - frac)))) if lo else min(50, len(y))
    keep_hi = idx[y == hi][:cap]
    return np.sort(np.concatenate([idx[y != hi], keep_hi]))
