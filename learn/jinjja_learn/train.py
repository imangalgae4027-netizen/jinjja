"""판정 머리 학습: 로지스틱 회귀 + 확신 보정(온도) + 알림 기준값 + 기준 예시 고르기 + 시험 점수.

기준값은 '진짜 사진을 AI라고 잘못 부르는 비율(오경보율)'로 정해요. 실제 피드에서 AI 비율은 모르니까
그 비율에 흔들리지 않는 방법이에요.
  - sus(노란색 '흔적이 보여요'): 진짜 사진의 10%까지만 넘는 값
  - ai(알림): 진짜 사진의 2%까지만 넘는 값
"""
from __future__ import annotations

import numpy as np


def sigmoid(z):
    return np.where(z >= 0, 1 / (1 + np.exp(-np.abs(z))), np.exp(-np.abs(z)) / (1 + np.exp(-np.abs(z))))


def balanced_weights(y: np.ndarray, w: np.ndarray | None = None) -> np.ndarray:
    w = np.ones(len(y)) if w is None else w.astype(np.float64)
    out = w.copy()
    for c in (0, 1):
        m = y == c
        if m.any():
            out[m] = w[m] / w[m].sum() * (w.sum() / 2)
    return out


BIG_D = 1024  # 요약값이 이보다 길면(여러 층 백본) 32비트로 나눠 계산해요(메모리를 아끼고 빨라요)


def _fit_logreg_big(X: np.ndarray, y: np.ndarray, c: np.ndarray, lam: float, iters: int = 50, chunk: int = 16384) -> np.ndarray:
    """긴 요약값용 뉴턴 방법: 자료는 32비트 그대로, 헤세 행렬은 조각마다 더해 64비트로 모아요. 반환: [w..., b]"""
    X32 = np.asarray(X, np.float32)
    N, D = X32.shape
    theta = np.zeros(D + 1)
    reg = np.ones(D + 1)
    reg[-1] = 0
    C = float(c.sum())
    for _ in range(iters):
        z = (X32 @ theta[:-1].astype(np.float32)).astype(np.float64) + theta[-1]
        p = sigmoid(z)
        r = c * (p - y) / C
        g = np.empty(D + 1)
        g[:-1] = (X32.T @ r.astype(np.float32)).astype(np.float64) + lam * theta[:-1]
        g[-1] = r.sum()
        Wd = c * p * (1 - p) / C
        H = np.zeros((D + 1, D + 1))
        for s in range(0, N, chunk):
            Xc = X32[s:s + chunk]
            wc = Wd[s:s + chunk].astype(np.float32)
            Xw = Xc * wc[:, None]
            H[:D, :D] += (Xw.T @ Xc).astype(np.float64)
            cs = Xw.sum(axis=0, dtype=np.float64)
            H[:D, D] += cs
            H[D, :D] += cs
            H[D, D] += float(wc.sum(dtype=np.float64))
        H[np.diag_indices(D + 1)] += lam * reg + 1e-9
        step = np.linalg.solve(H, g)
        theta -= step
        if np.linalg.norm(step) < 1e-6 * (1 + np.linalg.norm(theta)):
            break
    return theta


def fit_logreg(X: np.ndarray, y: np.ndarray, c: np.ndarray, lam: float, iters: int = 50) -> np.ndarray:
    """뉴턴 방법. 반환: [w..., b] (b에는 벌점 없음)"""
    if X.shape[1] > BIG_D:
        return _fit_logreg_big(X, y, c, lam, iters)
    N, D = X.shape
    Xb = np.hstack([X.astype(np.float64), np.ones((N, 1))])
    theta = np.zeros(D + 1)
    reg = np.ones(D + 1)
    reg[-1] = 0
    C = c.sum()
    for _ in range(iters):
        p = sigmoid(Xb @ theta)
        g = Xb.T @ (c * (p - y)) / C + lam * reg * theta
        Wd = c * p * (1 - p) / C
        H = (Xb.T * Wd) @ Xb + np.diag(lam * reg + 1e-9)
        step = np.linalg.solve(H, g)
        theta -= step
        if np.linalg.norm(step) < 1e-7:
            break
    return theta


def nll(z: np.ndarray, y: np.ndarray, c: np.ndarray | None = None) -> float:
    c = np.ones(len(y)) if c is None else c
    l = np.logaddexp(0, z) - y * z
    return float((c * l).sum() / c.sum())


def fit_temperature(z: np.ndarray, y: np.ndarray, c: np.ndarray | None = None) -> float:
    grid = np.exp(np.linspace(np.log(0.2), np.log(5), 241))
    losses = [nll(z / t, y, c) for t in grid]
    return float(grid[int(np.argmin(losses))])


def _balanced_rates(p: np.ndarray, y: np.ndarray, t: float):
    """t를 기준으로 나눌 때: AI 중 t 이상인 비율, 진짜 중 t 이상인 비율"""
    ai, real = p[y == 1], p[y == 0]
    tpr = float((ai >= t).mean()) if len(ai) else 0.0
    fpr = float((real >= t).mean()) if len(real) else 0.0
    return tpr, fpr


def thresholds(p: np.ndarray, y: np.ndarray | None = None, fpr_sus: float = 0.10, fpr_ai: float = 0.02,
               precision: float = 0.90) -> dict:
    """확률 기준값 세 개를 정해요(AI와 진짜를 같은 수로 본다고 하고 계산해요).

    ai : 진짜를 AI라고 잘못 부르는 비율이 fpr_ai(2%) 이하 → 알림
    sus: 진짜의 fpr_sus(10%)만 넘고, 이 위로 'AI'라고 답한 것 중 precision(90%) 이상이 실제 AI
    low: 이 아래로 'AI 흔적 적어요'라고 답한 것 중 precision(90%) 이상이 실제 진짜
    low~sus는 '판단이 어려워요'예요. 그래서 '답한 것'은 양쪽 모두 90% 이상 맞도록 맞춰요.
    y가 없으면(예전 방식) p를 진짜 사진의 확률로 보고 ai·sus만 정해요.
    """
    p = np.asarray(p, np.float64)
    if y is None:
        p_real = p
        if len(p_real) < 10:
            return {"sus": 0.6, "ai": 0.85}
        sus = float(np.quantile(p_real, 1 - fpr_sus))
        ai = float(np.quantile(p_real, 1 - fpr_ai))
        sus = min(0.9, max(0.5, sus))
        ai = min(0.99, max(sus + 0.05, ai, 0.7))
        return {"sus": round(sus, 4), "ai": round(ai, 4)}
    y = np.asarray(y, np.float64)
    p_real = p[y == 0]
    if len(p_real) < 10 or (y == 1).sum() < 10:
        return {"sus": 0.6, "ai": 0.85}
    sus = float(np.quantile(p_real, 1 - fpr_sus))
    grid = np.unique(np.round(np.quantile(p, np.linspace(0, 1, 401)), 4))  # 0.25% 간격 후보
    # 'AI'라고 답한 것 중 90% 이상이 AI가 되는 가장 낮은 기준
    for t in grid:
        tpr, fpr = _balanced_rates(p, y, t)
        if tpr + fpr > 0 and tpr / (tpr + fpr) >= precision:
            sus = max(sus, float(t))
            break
    ai = float(np.quantile(p_real, 1 - fpr_ai))
    sus = min(0.9, max(0.5, sus))
    ai = min(0.99, max(sus + 0.05, ai, 0.7))
    # 'AI 흔적 적어요'라고 답한 것 중 90% 이상이 진짜가 되는 가장 높은 기준
    low = None
    for t in grid[::-1]:
        if t >= sus:
            continue
        tpr, fpr = _balanced_rates(p, y, t)
        tnr, fnr = 1 - fpr, 1 - tpr  # t 아래에 있는 진짜, AI 비율
        if tnr > 0 and tnr / (tnr + fnr) >= precision:
            low = float(t)
            break
    out = {"sus": round(sus, 4), "ai": round(ai, 4)}
    if low is not None:
        out["low"] = round(min(max(low, 0.02), sus - 0.02), 4)
    return out


def decisive(y: np.ndarray, p: np.ndarray, thr: dict) -> dict:
    """'AI'(sus 이상) 또는 'AI 흔적 적어요'(low 아래)라고 답한 것만 봤을 때 맞힌 비율과, 답한 비율.
    AI와 진짜를 같은 수로 본다고 하고 계산해요."""
    low = thr.get("low", min(0.5, thr["sus"] * 0.8))
    y = np.asarray(y, np.float64)
    out = {}
    accs, covs = [], []
    for lab in (0, 1):
        m = y == lab
        if not m.any():
            return {"decisive_acc": float("nan"), "coverage": float("nan")}
        said_ai = p[m] >= thr["sus"]
        said_real = p[m] < low
        answered = said_ai | said_real
        right = (said_ai if lab == 1 else said_real)
        covs.append(float(answered.mean()))
        accs.append((float(right.sum()), float(answered.sum()), float(m.sum())))
    # 클래스마다 같은 무게: 정답 수와 답한 수를 각 클래스 크기로 나눠 더해요.
    r = sum(a[0] / a[2] for a in accs)
    n = sum(a[1] / a[2] for a in accs)
    out["decisive_acc"] = round(r / n, 4) if n > 0 else float("nan")
    out["coverage"] = round(sum(covs) / 2, 4)
    return out


def auc(y: np.ndarray, s: np.ndarray) -> float:
    pos, neg = s[y == 1], s[y == 0]
    if not len(pos) or not len(neg):
        return float("nan")
    order = np.argsort(np.concatenate([pos, neg]), kind="mergesort")
    ranks = np.empty(len(order))
    allv = np.concatenate([pos, neg])[order]
    # 같은 점수는 평균 순위
    i = 0
    while i < len(allv):
        j = i
        while j + 1 < len(allv) and allv[j + 1] == allv[i]:
            j += 1
        ranks[order[i:j + 1]] = (i + j) / 2 + 1
        i = j + 1
    rp = ranks[: len(pos)].sum()
    return float((rp - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg)))


def ece(y: np.ndarray, p: np.ndarray, bins: int = 10) -> float:
    edges = np.linspace(0, 1, bins + 1)
    total = 0.0
    for a, b in zip(edges[:-1], edges[1:]):
        m = (p >= a) & ((p < b) if b < 1 else (p <= b))
        if m.any():
            total += m.mean() * abs(p[m].mean() - y[m].mean())
    return float(total)


def metrics(y: np.ndarray, p: np.ndarray, thr: dict) -> dict:
    pos, neg = y == 1, y == 0
    rate = lambda m, t: float((p[m] >= t).mean()) if m.any() else float("nan")
    return {
        "auc": round(auc(y, p), 4),
        "acc": round(float(((p >= 0.5) == (y == 1)).mean()), 4),
        "tpr_sus": round(rate(pos, thr["sus"]), 4),
        "fpr_sus": round(rate(neg, thr["sus"]), 4),
        "tpr_ai": round(rate(pos, thr["ai"]), 4),
        "fpr_ai": round(rate(neg, thr["ai"]), 4),
        "ece": round(ece(y, p), 4),
        "n_test": int(len(y)),
        **decisive(y, p, thr),
    }


def group_report(y, p, groups, thr) -> dict:
    out = {}
    for g in sorted(set(groups)):
        m = np.asarray([x == g for x in groups])
        if m.sum() < 5:
            continue
        lab = int(round(y[m].mean()))
        out[g] = {"n": int(m.sum()), "label": "ai" if lab else "real",
                  "over_ai": round(float((p[m] >= thr["ai"]).mean()), 4),
                  "over_sus": round(float((p[m] >= thr["sus"]).mean()), 4)}
    return out


def pick_anchors(X: np.ndarray, y: np.ndarray, groups: list[str], per_class: int = 100, seed: int = 0) -> np.ndarray:
    """폰 안 학습 때 함께 복습할 기준 예시. 종류(group)가 고루 섞이게 골라요."""
    rng = np.random.default_rng(seed)
    chosen: list[int] = []
    for c in (0, 1):
        idx = np.flatnonzero(y == c)
        if not len(idx):
            continue
        by: dict[str, list[int]] = {}
        for i in rng.permutation(idx):
            by.setdefault(groups[i], []).append(int(i))
        lists = list(by.values())
        take: list[int] = []
        k = 0
        while len(take) < min(per_class, len(idx)):
            for l in lists:
                if k < len(l) and len(take) < per_class:
                    take.append(l[k])
            k += 1
        chosen += take
    return np.asarray(sorted(chosen), dtype=np.int64)


def video_thresholds(p_va: np.ndarray, y_va: np.ndarray, groups_va: list[str], keys_va: list[str]) -> dict:
    """영상용 기준값: 확인 자료의 영상 장면을 영상 하나로 모아(로짓 평균, 앱의 항상 살펴보기와 같은 방법) 정해요.

    장면을 모으면 진짜 영상의 점수가 덜 흔들려서, 같은 오경보율(2%)에서 더 낮은 기준으로도 돼요. 그만큼 AI를 더 잡아요.
    영상 자료가 적으면(영상 40개 미만) 빈 dict예요. 돌려주는 이름: vsus, vai, vlow
    """
    vid = np.asarray([g.startswith("v:") for g in groups_va])
    if vid.sum() < 40:
        return {}
    yc, pc = _clip_scores(p_va[vid], y_va[vid], [keys_va[i] for i in np.flatnonzero(vid)])
    if len(yc) < 40 or len(set(yc)) < 2:
        return {}
    t = thresholds(pc, yc)
    out = {"vsus": t["sus"], "vai": t["ai"]}
    if "low" in t:
        out["vlow"] = t["low"]
    return out


def video_thr(thr: dict) -> dict:
    """영상용 기준값이 있으면 그것으로 {sus, ai, low}를 만들어요(없으면 보통 기준값)."""
    if "vsus" in thr and "vai" in thr:
        out = {"sus": thr["vsus"], "ai": thr["vai"]}
        if "vlow" in thr:
            out["low"] = thr["vlow"]
        return out
    return thr


def train_head(X, y, split, groups, w=None, lams=(1e-4, 1e-3, 1e-2, 1e-1), anchors_per_class=100, keys=None, fpr_ai: float = 0.02):
    """X: (N, D) 길이 1 요약값, y: 0/1, split: 'train'/'val'/'test', w: 자료별 무게(기여 자료는 낮게)
    keys: 자료 이름(영상 장면은 '영상키#번호'). 있으면 영상용 기준값(vsus·vai·vlow)도 정해요."""
    X = np.asarray(X, np.float64 if np.shape(X)[1] <= BIG_D else np.float32)
    y = np.asarray(y, np.float64)
    split = np.asarray(split)
    w = np.ones(len(y)) if w is None else np.asarray(w, np.float64)
    tr, va, te = split == "train", split == "val", split == "test"
    if tr.sum() < 10 or va.sum() < 4 or te.sum() < 4:
        raise ValueError("학습·확인·시험 자료가 너무 적어요.")
    if len(set(y[tr])) < 2:
        raise ValueError("학습 자료에 AI와 진짜가 모두 있어야 해요.")
    c_tr = balanced_weights(y[tr], w[tr])
    c_va = balanced_weights(y[va], w[va])
    best = None
    for lam in lams:
        th = fit_logreg(X[tr], y[tr], c_tr, lam)
        loss = nll(X[va] @ th[:-1] + th[-1], y[va], c_va)
        if best is None or loss < best[0]:
            best = (loss, lam, th)
    _, lam, theta = best
    # 확인 자료로 확신 보정 → 기준값
    z_va = X[va] @ theta[:-1] + theta[-1]
    T = fit_temperature(z_va, y[va], c_va)
    p_va = sigmoid(z_va / T)
    thr = thresholds(p_va, y[va], fpr_ai=fpr_ai)
    if keys is not None:
        kv = [str(k) for k, m in zip(keys, va) if m]
        gv = [g for g, m in zip(groups, va) if m]
        thr.update(video_thresholds(p_va, y[va], gv, kv))
    # 시험 자료로 점수
    p_te = sigmoid((X[te] @ theta[:-1] + theta[-1]) / T)
    m = metrics(y[te], p_te, thr)
    report = group_report(y[te], p_te, [g for g, s in zip(groups, split) if s == "test"], thr)
    # 기준 예시는 믿을 수 있는 공개 자료에서만 골라요(익명 기여 자료는 빼요).
    tr_idx = np.flatnonzero(tr & np.asarray([g != "contrib" for g in groups]))
    a_local = pick_anchors(X[tr_idx], y[tr_idx], [groups[i] for i in tr_idx], anchors_per_class)
    anchors = tr_idx[a_local]
    return {"w": theta[:-1].astype(np.float32), "b": float(theta[-1]), "T": T, "thr": thr, "lam": lam,
            "metrics": m, "groups": report, "anchors": anchors}


def _clip_scores(p: np.ndarray, y: np.ndarray, keys: list[str]) -> tuple[np.ndarray, np.ndarray]:
    """영상 장면들('영상키#번호')을 영상 하나로 모아요: 로짓 평균(앱의 항상 살펴보기와 같은 방법)."""
    q = np.clip(np.asarray(p, np.float64), 1e-4, 1 - 1e-4)
    z = np.log(q / (1 - q))
    by: dict[str, list] = {}
    for zz, yy, k in zip(z, y, keys):
        c = k.split("#", 1)[0]
        if c not in by:
            by[c] = [yy, []]
        by[c][1].append(zz)
    yc = np.asarray([v[0] for v in by.values()], np.float64)
    pc = sigmoid(np.asarray([np.mean(v[1]) for v in by.values()]))
    return yc, pc


def breakdown(X, y, split, groups, keys, theta_w, b: float, T: float, thr: dict) -> dict:
    """시험 자료를 나눠서 점수를 봐요: 사진, 영상 장면, 영상 하나(장면 모아서), 처음 보는 생성기(holdout)."""
    X = np.asarray(X, np.float64 if np.shape(X)[1] <= BIG_D else np.float32)
    y = np.asarray(y, np.float64)
    split = np.asarray(split)
    te = split == "test"
    g = np.asarray(groups)
    keys = np.asarray(keys)
    p = sigmoid((X[te] @ np.asarray(theta_w, np.float64) + b) / T)
    gt, yt, kt = g[te], y[te], keys[te]
    is_hold = np.asarray([x.startswith("holdout:") for x in gt])
    is_vid = np.asarray([x.startswith("v:") for x in gt])
    out: dict = {}
    photo = ~is_vid & ~is_hold
    if photo.sum() >= 20 and len(set(yt[photo])) == 2:
        out["photo"] = metrics(yt[photo], p[photo], thr)
    if is_vid.sum() >= 20 and len(set(yt[is_vid])) == 2:
        out["video_frame"] = metrics(yt[is_vid], p[is_vid], thr)
        yc, pc = _clip_scores(p[is_vid], yt[is_vid], list(kt[is_vid]))
        if len(yc) >= 20 and len(set(yc)) == 2:
            out["video"] = metrics(yc, pc, video_thr(thr))  # 앱의 항상 살펴보기처럼: 장면 모아서, 영상용 기준값
    if is_hold.any():
        hold = {}
        for name in sorted(set(gt[is_hold])):
            m = gt == name
            yc, pc = _clip_scores(p[m], yt[m], list(kt[m]))
            lab = int(round(float(yc.mean()))) if len(yc) else 0
            tv = video_thr(thr)
            hold[name.split(":", 1)[1]] = {"label": "ai" if lab else "real", "clips": int(len(yc)),
                                           "over_ai": round(float((pc >= tv["ai"]).mean()), 4) if len(pc) else None,
                                           "over_sus": round(float((pc >= tv["sus"]).mean()), 4) if len(pc) else None}
        out["holdout"] = hold
    return out


def is_video_group(g: str) -> bool:
    return g.startswith("v:") or g.startswith("holdout:v:")


PHOTO_FPR_AI = 0.015  # 사진 알림: 확인 자료에서 진짜 사진의 1.5%만 넘게(시험에서 2% 안쪽이 되게, 사진 확인 자료가 적어 흔들려요)


def train_dual(X, y, split, groups, keys, w=None, min_video_train: int = 200, photo_fpr_ai: float = PHOTO_FPR_AI):
    """사진 머리와 영상 머리를 따로 배워요.

    하나의 머리로 사진(OpenFake)과 영상 장면을 함께 배우면, 영상은 좋아져도 사진이 나빠졌어요(AUC 0.947 → 0.875).
    그래서 사진 머리는 사진 자료로만, 영상 머리는 영상 장면으로만 배워요(익명 기여 자료는 어느 쪽인지 몰라서 둘 다에).
    돌려주는 것: (사진 결과, 영상 결과 또는 None, 사진 자료 위치, 영상 자료 위치)
    """
    X = np.asarray(X)
    y = np.asarray(y, np.float64)
    split = np.asarray(split)
    groups = [str(g) for g in groups]
    keys = [str(k) for k in keys]
    w = np.ones(len(y)) if w is None else np.asarray(w, np.float64)
    vid = np.asarray([is_video_group(g) for g in groups])
    contrib = np.asarray([g == "contrib" for g in groups])
    ip = np.flatnonzero(~vid)
    iv = np.flatnonzero(vid | contrib)
    res_p = train_head(X[ip], y[ip], split[ip], [groups[i] for i in ip], w[ip], fpr_ai=photo_fpr_ai)
    res_v = None
    if ((split[iv] == "train") & vid[iv]).sum() >= min_video_train:
        res_v = train_head(X[iv], y[iv], split[iv], [groups[i] for i in iv], w[iv], keys=[keys[i] for i in iv])
    return res_p, res_v, ip, iv


def breakdown_dual(X, y, split, groups, keys, res_p: dict, res_v: dict | None) -> dict:
    """앱처럼 나눠서 점수를 봐요: 사진은 사진 머리로, 영상은 영상 머리로(없으면 사진 머리로)."""
    out = {}
    bp = breakdown(X, y, split, groups, keys, res_p["w"], res_p["b"], res_p["T"], res_p["thr"])
    if "photo" in bp:
        out["photo"] = bp["photo"]
    src = bp
    if res_v is not None:
        src = breakdown(X, y, split, groups, keys, res_v["w"], res_v["b"], res_v["T"], res_v["thr"])
    for k in ("video_frame", "video", "holdout"):
        if k in src:
            out[k] = src[k]
    return out


def evaluate_head(head: dict, X, y) -> dict:
    p = sigmoid((np.asarray(X, np.float64) @ np.asarray(head["w"], np.float64) + head["b"]) / head["T"])
    return metrics(np.asarray(y, np.float64), p, head["thr"])


def gate(old: dict | None, new: dict, new_items: int, min_new: int = 20, smaller: str = "", upgrade: str = "",
         old_parts: dict | None = None, new_parts: dict | None = None) -> tuple[bool, str]:
    """새 모델을 내보낼지 정해요. 믿을 수 있는 시험 자료에서 나빠지면 절대 내보내지 않아요.

    smaller: 백본이 크게 줄었으면 그 설명(예: "350MB → 98MB"). 점수가 그대로여도 내보내요.
    upgrade: 판정 방식이 좋아졌으면 그 설명(예: '판단이 어려워요' 구간 추가). 점수가 그대로여도 내보내요.
    old_parts/new_parts: 같은 시험 자료를 사진·영상으로 나눈 점수(breakdown). 영상이 좋아져도
    사진이 눈에 띄게 나빠지면(AUC 0.01 넘게) 내보내지 않아요.
    """
    if old is None:
        return True, "첫 모델이에요."
    for name, label in (("photo", "사진"), ("video", "영상")):
        o, n = (old_parts or {}).get(name), (new_parts or {}).get(name)
        if o and n and n["auc"] < o["auc"] - 0.01:
            return False, f"{label} 시험 점수(AUC)가 떨어졌어요: {o['auc']} → {n['auc']}"
    if new["auc"] < old["auc"] - 0.002:
        return False, f"시험 점수(AUC)가 떨어졌어요: {old['auc']} → {new['auc']}"
    if new["fpr_ai"] > max(0.03, old["fpr_ai"] + 0.005):
        return False, f"진짜를 AI로 잘못 알리는 비율이 늘었어요: {old['fpr_ai']} → {new['fpr_ai']}"
    if new["tpr_ai"] < old["tpr_ai"] - 0.02:
        return False, f"AI를 잡아내는 비율이 줄었어요: {old['tpr_ai']} → {new['tpr_ai']}"
    better = new["auc"] > old["auc"] + 0.001 or new["tpr_ai"] > old["tpr_ai"] + 0.01
    ov, nv = (old_parts or {}).get("video"), (new_parts or {}).get("video")
    if ov and nv and (nv["auc"] > ov["auc"] + 0.005 or nv["tpr_ai"] > ov["tpr_ai"] + 0.02):
        better = True  # 영상 점수가 좋아졌어요(사진은 위에서 떨어지지 않았는지 봤어요)
    if not better and smaller:
        return True, f"점수는 그대로이고 모델 크기가 줄었어요({smaller})."
    if not better and upgrade:
        return True, f"점수는 그대로이고 {upgrade}"
    if not better and new_items < min_new:
        return False, f"새 자료가 {new_items}개뿐이고 점수도 그대로예요."
    return True, "시험 점수가 유지되거나 좋아졌어요."
