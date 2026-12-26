"""크게 몰아서 학습하기: 여러 컴퓨터로 나눠 요약값을 만들고, 한곳에 모아 여러 '보는 방식'을 시험한 뒤 가장 좋은 것으로 학습해요.

1) plan  : 학습 자료 목록(datasets-big.json)을 컴퓨터 N대 몫으로 나눠요(사진은 0번, 영상은 1~N-1번).
2) embed : 컴퓨터마다 시험용 여러 층 백본(layers.build_probe)으로 날값을 만들어요(cli embed --raw).
3) merge : 날값을 한 파일로 모아요.
4) run   : 보는 방식(부분 조합) 후보마다 영상 머리를 배워 '확인' 자료 점수로 고르고,
           고른 방식으로 사진·영상 머리를 배운 뒤, 같은 시험 자료로 지금 배포된 모델과 비교해서 좋아질 때만 배포 파일을 만들어요.
           방식이 바뀌면 폰용 백본(layers.build_deploy)도 만들고, 학습 쪽 값과 똑같이 나오는지 확인해요.
"""
from __future__ import annotations

import json
import math
import re
import sys
import time
from pathlib import Path

import numpy as np

from . import backbones, check, data, layers, pack, train

# 보고서에 따로 보여 줄 '가장 진짜 같은 최신 생성기' 묶음(폴더 이름으로 찾아요)
FAMILIES = {
    "Veo": r"veo", "Sora": r"(?<!open)(?<!open-)sora", "Kling": r"kling-(v?[2-9]|video-4|3|4)|kling-2|kling-v3|kling-4", "Seedance": r"seedance",
    "Wan(2.5 이상)": r"wan-(2-[5-9]|3)", "Hailuo": r"hailuo", "Vidu": r"vidu-q", "Gemini": r"gemini", "말하는 사람(Ovi)": r"ovi-javis",
}
HARD_REAL = r"hardneg|hardreal|physiq|blender|screenrec|dashcam|game"


# ---------------- 1) 나누기 ----------------

def plan(sources_path: str, jobs: int, out_dir: str, dry: bool = False, per_class: int | None = None, piece_clips: int = 600,
         photo_jobs: int = 1, log=print) -> int:
    """자료 목록을 jobs개로 나눠 out_dir/job-<i>.json 으로 써요. 돌려주는 값: 실제로 만든 파일 수.

    사진(hf)은 photo_jobs대가 조각을 나눠 읽어요(조각 번호 % photo_jobs). 폴더 사진은 첫 사진 몫에만 넣어요.
    """
    src = data.load_sources(sources_path)
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    photo_src = [dict(s) for s in src if s.get("type") != "video_parquet"]
    pj = max(1, int(photo_jobs)) if photo_src else 0
    photo_jobs_cfg: list[list[dict]] = [[] for _ in range(pj)]
    for s in photo_src:
        if s.get("type") in ("hf", "csv_urls"):
            # 자료마다 정한 개수(per_class)가 먼저예요. 없을 때만 --per-class를 써요.
            total = 100 if dry else int(s.get("per_class") or per_class or 3000)
            each = max(1, math.ceil(total / pj))
            for k in range(pj):
                t = dict(s)
                t["per_class"] = each
                if pj > 1:
                    t["part"] = [k, pj]
                    t.setdefault("per_shard", max(50, each // 3))
                photo_jobs_cfg[k].append(t)
        elif photo_jobs_cfg:
            photo_jobs_cfg[0].append(s)
    photo = [c for c in photo_jobs_cfg if c]
    videos = [s for s in src if s.get("type") == "video_parquet"]
    nvj = max(1, jobs - len(photo))
    pieces = []  # (부하, 원본 번호, 폴더, 개수, 조각 나누기, holdout 여부)
    for si, s in enumerate(videos):
        files = data._video_files(s)
        for kind in ("groups", "holdout"):
            for g, cap in dict(s.get(kind, {})).items():
                cap = min(int(cap), 4) if dry else int(cap)
                nsh = len(files.get(g, []))
                if nsh == 0:
                    log(f"[나누기] 폴더가 없어서 빼요: {g}")
                    continue
                k = max(1, min(nsh, math.ceil(cap / piece_clips), nvj))
                each = math.ceil(cap / k)
                for j in range(k):
                    pieces.append((each * int(s.get("frames", 2)), si, g, each, (j, k), kind == "holdout"))
    pieces.sort(key=lambda p: -p[0])
    load = [0] * nvj
    per_job: list[dict[int, dict]] = [dict() for _ in range(nvj)]
    for w, si, g, each, part, hold in pieces:
        j = int(np.argmin(load))
        load[j] += w
        s = per_job[j].setdefault(si, {k: v for k, v in videos[si].items() if k not in ("groups", "holdout", "part")} | {"groups": {}, "holdout": {}, "part": {}})
        # 같은 폴더의 다른 조각이 같은 컴퓨터에 오면(드물어요) 개수를 더하고 조각 나누기는 없애요(폴더 전체에서 골라요).
        key = "holdout" if hold else "groups"
        if g in s[key]:
            s[key][g] += each
            s["part"].pop(g, None)
        else:
            s[key][g] = each
            if part[1] > 1:
                s["part"][g] = list(part)
    n = 0
    for cfg in photo:
        (out / f"job-{n}.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=1))
        n += 1
    for j in range(nvj):
        items = [v for _, v in sorted(per_job[j].items())]
        if not items:
            continue
        (out / f"job-{n}.json").write_text(json.dumps(items, ensure_ascii=False, indent=1))
        n += 1
    log(f"[나누기] 컴퓨터 {n}대: 사진 {len(photo)}대, 영상 {n - len(photo)}대, 영상 장면 몫(장) {sorted(load)[:3]}…{sorted(load)[-3:]}")
    return n


# ---------------- 3) 모으기 ----------------

def merge(paths: list[str], out: str, log=print) -> dict:
    Xs, ys, sps, gs, ks = [], [], [], [], []
    bid = None
    for p in sorted(paths):
        z = np.load(p, allow_pickle=False)
        b = str(z["backbone"])
        if bid is None:
            bid = b
        elif b != bid:
            raise ValueError(f"백본이 다른 요약값이 섞였어요: {bid} / {b} ({p})")
        Xs.append(z["X"].astype(np.float16))
        ys.append(z["y"]); sps.append(z["split"]); gs.append(z["group"]); ks.append(z["key"])
        log(f"[모으기] {Path(p).name}: {len(z['y'])}장")
    X = np.concatenate(Xs)
    np.savez(out, X=X, y=np.concatenate(ys), split=np.concatenate(sps), group=np.concatenate(gs), key=np.concatenate(ks),
             backbone=bid, raw=True)
    log(f"[모으기] 모두 {len(X)}장, 길이 {X.shape[1]} → {out}")
    return {"n": int(len(X)), "dim": int(X.shape[1]), "backbone": bid}


# ---------------- 4) 학습 ----------------

def _cand(name: str, probe_parts: list[str], pca: int) -> list[dict]:
    """후보 이름 → 묶음 설명. 'final', 'final+cls5', 'final+pca'(중간 층 모두를 pca개로 줄이기)"""
    ps = name.split("+")
    if ps[0] != "final":
        raise ValueError("후보는 final로 시작해요(지금 모델과 같은 부분).")
    blocks = [{"parts": ["final"], "pca": 0}]
    rest = ps[1:]
    if rest == ["pca"]:
        blocks.append({"parts": [p for p in probe_parts if p != "final"], "pca": pca})
    else:
        for p in rest:
            blocks.append({"parts": [p], "pca": 0})
    return blocks


def _weights(groups: list[str], frontier_w: float, hard_w: float, frontier: set[str]) -> np.ndarray:
    w = np.ones(len(groups))
    for i, g in enumerate(groups):
        name = g.split(":", 1)[1] if g.startswith("v:") else g
        if name in frontier:
            w[i] = frontier_w
        elif re.search(HARD_REAL, name):
            w[i] = hard_w
    return w


def _val_scores(res: dict, F, y, split, keys) -> dict:
    va = split == "val"
    p = train.sigmoid((np.asarray(F[va], np.float64) @ np.asarray(res["w"], np.float64) + res["b"]) / res["T"])
    yc, pc = train._clip_scores(p, y[va], [keys[i] for i in np.flatnonzero(va)])
    thr = train.video_thr(res["thr"])
    real = pc[yc == 0]
    # 같은 오경보율(2%)에서 AI 영상을 얼마나 잡는지(확인 자료 안에서 기준을 다시 잡아요)
    t2 = float(np.quantile(real, 0.98)) if len(real) else 1.0
    return {"auc": round(train.auc(y[va], p), 4), "clip_auc": round(train.auc(yc, pc), 4),
            "clip_tpr_at2": round(float((pc[yc == 1] > t2).mean()), 4) if (yc == 1).any() else float("nan"),
            "clip_tpr_ai": round(float((pc[yc == 1] >= thr["ai"]).mean()), 4) if (yc == 1).any() else float("nan")}


def families(y, p, groups, keys, thr_clip: dict, frontier: set[str]) -> dict:
    """시험 자료를 생성기 묶음별로: 영상(장면 모아서) 기준 알림·의심 이상 비율. 진짜는 오경보."""
    groups = np.asarray(groups)
    keys = np.asarray(keys)
    out = {}
    names = np.asarray([g.split(":")[-1] for g in groups])

    def clip_rates(m):
        if m.sum() == 0:
            return None
        yc, pc = train._clip_scores(p[m], y[m], list(keys[m]))
        return {"clips": int(len(yc)), "over_ai": round(float((pc >= thr_clip["ai"]).mean()), 4),
                "over_sus": round(float((pc >= thr_clip["sus"]).mean()), 4)}

    fr = np.asarray([n in frontier for n in names]) & (y == 1)
    out["frontier"] = clip_rates(fr)
    for fam, pat in FAMILIES.items():
        m = np.asarray([bool(re.search(pat, n)) for n in names]) & (y == 1) & ~np.asarray([g.startswith("holdout:") for g in groups])
        r = clip_rates(m)
        if r:
            out[fam] = r
    hr = np.asarray([bool(re.search(HARD_REAL, n)) for n in names]) & (y == 0)
    out["hard_real"] = clip_rates(hr)
    allr = (y == 0) & ~np.asarray([g.startswith("holdout:") for g in groups])
    out["all_real"] = clip_rates(allr)
    return out


def _eval_head(head: dict, F, y, groups, keys, split, frontier) -> dict:
    """머리 하나를 시험 자료로: 영상 장면, 영상(장면 모아서), holdout, 생성기 묶음별"""
    te = split == "test"
    out = train.breakdown(F, y, split, groups, keys, head["w"], head["b"], head["T"], head["thr"])
    p = train.sigmoid((np.asarray(F[te], np.float64) @ np.asarray(head["w"], np.float64) + head["b"]) / head["T"])
    out["families"] = families(y[te], p, [groups[i] for i in np.flatnonzero(te)], [keys[i] for i in np.flatnonzero(te)],
                               train.video_thr(head["thr"]), frontier)
    return out


def a_min_photo(a) -> int:
    return int(getattr(a, "min_photo", 200) or 200)


def _family_of(name: str) -> str | None:
    for fam, pat in FAMILIES.items():
        if re.search(pat, name):
            return fam
    return None


def _val_groups(res: dict, F, y, split, groups, keys) -> dict:
    """확인 자료의 폴더별 영상(장면 모아서) 결과: AI 폴더는 놓친 비율, 진짜 폴더는 잘못 알린 비율(오경보 2% 기준)."""
    va = np.flatnonzero(split == "val")
    p = train.sigmoid((np.asarray(F[va], np.float64) @ np.asarray(res["w"], np.float64) + res["b"]) / res["T"])
    gk = {}
    for i, j in enumerate(va):
        c = keys[j].split("#", 1)[0]
        gk.setdefault(c, [groups[j], y[j], []])[2].append(p[i])
    z = {c: (g, yy, float(np.mean(np.log(np.clip(v, 1e-4, 1 - 1e-4) / (1 - np.clip(v, 1e-4, 1 - 1e-4)))))) for c, (g, yy, v) in gk.items()}
    real = np.asarray([v[2] for v in z.values() if v[1] == 0])
    t2 = float(np.quantile(real, 0.98)) if len(real) else 0.0
    out: dict[str, dict] = {}
    for g, yy, zz in z.values():
        d = out.setdefault(g, {"label": int(yy), "n": 0, "bad": 0})
        d["n"] += 1
        d["bad"] += int((zz <= t2) if yy == 1 else (zz > t2))
    for d in out.values():
        d["rate"] = d["bad"] / max(1, d["n"])
    return out


def _worst_family(vg: dict, min_clips: int = 20) -> tuple[float, str]:
    """확인 자료에서 생성기 묶음별 잡아낸 비율 중 가장 낮은 것."""
    fam: dict[str, list[int]] = {}
    for g, d in vg.items():
        if d["label"] != 1:
            continue
        f = _family_of(g.split(":")[-1])
        if f:
            a = fam.setdefault(f, [0, 0])
            a[0] += d["n"] - d["bad"]
            a[1] += d["n"]
    rates = {f: a[0] / a[1] for f, a in fam.items() if a[1] >= min_clips}
    if not rates:
        return 1.0, "-"
    f = min(rates, key=rates.get)
    return round(rates[f], 4), f


def rebalance_weights(w: np.ndarray, groups: list[str], vg: dict, alpha: float = 1.0, cap: float = 3.0, min_clips: int = 10) -> np.ndarray:
    """확인 자료에서 많이 놓친 AI 폴더와 많이 잘못 알린 진짜 폴더의 무게를 늘려요(평균보다 나쁜 만큼, 최대 cap배)."""
    out = np.asarray(w, np.float64).copy()
    for lab in (0, 1):
        rs = [d["rate"] for d in vg.values() if d["label"] == lab and d["n"] >= min_clips]
        if not rs:
            continue
        mean = max(1e-6, float(np.mean(rs)))
        fac = {g: min(cap, max(1.0, 1.0 + alpha * (d["rate"] / mean - 1.0))) for g, d in vg.items() if d["label"] == lab and d["n"] >= min_clips}
        for i, g in enumerate(groups):
            if g in fac:
                out[i] *= fac[g]
    return out


def run(a, log=print) -> dict:
    t0 = time.time()
    probe = json.loads(Path(a.probe_spec).read_text())
    probe_parts = probe["parts"]
    z = np.load(a.embeds, allow_pickle=False)
    if str(z["backbone"]) != probe["id"]:
        sys.exit(f"요약값({z['backbone']})과 시험용 백본({probe['id']})이 달라요.")
    Xraw = z["X"]
    y = z["y"].astype(np.float64)
    split = z["split"].astype(str)
    groups = [str(g) for g in z["group"]]
    keys = [str(k) for k in z["key"]]
    vid = np.asarray([train.is_video_group(g) for g in groups])
    log(f"[자료] {len(y)}장(영상 장면 {int(vid.sum())}, 사진 {int((~vid).sum())}), 길이 {Xraw.shape[1]}, 부분 {probe_parts}")
    cfg = json.loads(Path(a.sources).read_text()) if a.sources else []
    frontier = set()
    for s in cfg:
        if s.get("role") == "frontier":
            frontier |= set(s.get("groups", {}))
    w_all = _weights(groups, a.frontier_weight, a.hard_weight, frontier)
    tr = split == "train"

    # 지금 배포된 모델의 보는 방식(current): 바탕 백본 그대로면 [final], 중간 층을 쓰는 방식이면 그 묶음 값(blocks.npz)
    cur = Path(a.current) if a.current else None
    cur_manifest = json.loads((cur / "manifest.json").read_text()) if cur and (cur / "manifest.json").exists() else None
    cur_id = (cur_manifest or {}).get("backbone", {}).get("id")
    base_id = probe["base"]["id"]
    blocks_cur = None
    if cur_id is None or cur_id == base_id:
        blocks_cur = [{"parts": ["final"], "mu": None, "inv": None, "pca": None}]
    elif getattr(a, "current_blocks", None) and Path(a.current_blocks).exists():
        blocks_cur = layers.load_blocks(a.current_blocks)
        missing = [p for b in blocks_cur for p in b["parts"] if p not in probe_parts]
        if missing:
            sys.exit(f"지금 모델의 보는 방식에 필요한 부분이 시험용 백본에 없어요: {missing}")
    else:
        sys.exit(f"지금 모델({cur_id})의 보는 방식 값(blocks.npz)이 없어서 같은 시험으로 비교할 수 없어요.")
    F_cur = layers.features(Xraw, probe_parts, blocks_cur)
    old = {}
    old_head_json = None
    if cur and (cur / "head.json").exists():
        old_head_json = json.loads((cur / "head.json").read_text())
        if int(old_head_json.get("dim", 0)) != F_cur.shape[1]:
            sys.exit(f"지금 판정 머리 길이({old_head_json.get('dim')})와 지금 보는 방식 길이({F_cur.shape[1]})가 달라요.")
        ph = pack.read_head(cur / "head.json")
        ip0 = np.flatnonzero(~vid)
        te_p = (split[ip0] == "test")
        if te_p.sum() >= 20:
            old["photo"] = train.evaluate_head(ph, F_cur[ip0][te_p], y[ip0][te_p])
        vh = ph
        if old_head_json.get("video"):
            v = old_head_json["video"]
            import base64
            vh = {"w": np.frombuffer(base64.b64decode(v["w"]), "<f4").astype(np.float64), "b": float(v["b"]), "T": float(v["T"]), "thr": v["thr"]}
        iv0 = np.flatnonzero(vid)
        old["video"] = _eval_head(vh, F_cur[iv0], y[iv0], [groups[i] for i in iv0], [keys[i] for i in iv0], split[iv0], frontier)
        log(f"[지금 모델] 사진 AUC {old.get('photo', {}).get('auc')} · 영상(장면 모아서) {old['video'].get('video')}")

    # 보는 방식 후보마다 영상 머리를 배워 '확인' 자료로 비교해요. current = 지금 방식(본체를 다시 받지 않아요).
    iv = np.flatnonzero(vid)
    yv, sv, gv, kv, wv = y[iv], split[iv], [groups[i] for i in iv], [keys[i] for i in iv], w_all[iv]
    cands = [c.strip() for c in a.candidates.split(",") if c.strip()]
    if "current" not in cands:
        cands = ["current"] + cands
    tried = {}
    blocks_by = {}
    for c in cands:
        t1 = time.time()
        if c == "current":
            blocks = blocks_cur
        else:
            try:
                spec_blocks = _cand(c, probe_parts, a.pca)
            except ValueError as e:
                log(f"[후보 {c}] 건너뛰어요: {e}")
                continue
            blocks = [layers.fit_block(Xraw, probe_parts, b["parts"], tr, pca=b["pca"]) for b in spec_blocks]
        Fv = F_cur[iv] if c == "current" else layers.features(Xraw, probe_parts, blocks, rows=iv)
        res = train.train_head(Fv, yv, sv, gv, wv, lams=tuple(a.sel_lams), keys=kv)
        sc = _val_scores(res, Fv, yv, sv, kv)
        tried[c] = {"val": sc, "dim": int(Fv.shape[1]), "lam": res["lam"], "secs": round(time.time() - t1, 1)}
        blocks_by[c] = blocks
        log(f"[후보 {c}] 길이 {Fv.shape[1]} · 확인: 장면 AUC {sc['auc']}, 영상 AUC {sc['clip_auc']}, 오경보 2%에서 잡아냄 {sc['clip_tpr_at2']} ({tried[c]['secs']}초)")
        del Fv
    base = tried["current"]
    best = max(tried, key=lambda c: (tried[c]["val"]["clip_tpr_at2"], tried[c]["val"]["auc"]))
    chosen = "current"
    if best != "current":
        gain_tpr = tried[best]["val"]["clip_tpr_at2"] - base["val"]["clip_tpr_at2"]
        gain_auc = tried[best]["val"]["auc"] - base["val"]["auc"]
        if gain_tpr >= a.min_gain_tpr or gain_auc >= a.min_gain_auc:
            chosen = best
        log(f"[고르기] 가장 좋은 후보 {best}: 확인 자료에서 잡아냄 {gain_tpr:+.4f}, AUC {gain_auc:+.4f} → {'바꿔요' if chosen == best else '지금 방식 그대로(본체를 다시 받지 않아요)'}")
    n_photo_tr0 = int(((~vid) & (split == "train")).sum())
    if chosen != "current" and n_photo_tr0 < a_min_photo(a) and not _is_final_only(blocks_cur):
        log("[고르기] 사진 자료가 모자라 사진 머리를 새로 배울 수 없어서, 보는 방식은 지금 그대로 둬요.")
        chosen = "current"
    force = getattr(a, "force_view", None)
    if force:
        if force not in tried:
            sys.exit(f"고르라고 한 방식({force})이 후보에 없어요.")
        chosen = force
    log(f"[고르기] 쓸 방식: {chosen}")
    blocks = blocks_by[chosen]

    # 고른 방식으로 사진 머리·영상 머리를 배워요(λ 후보 모두).
    F = F_cur if chosen == "current" else layers.features(Xraw, probe_parts, blocks)
    n_photo_tr = int(((~vid) & (split == "train")).sum())
    res_p, ip = None, iv
    if n_photo_tr >= a_min_photo(a):
        ip = np.flatnonzero(~vid)
        res_p = train.train_head(F[ip], y[ip], split[ip], [groups[i] for i in ip], w_all[ip], fpr_ai=train.PHOTO_FPR_AI)
    else:
        # 사진 자료를 못 받았으면(사진 몫 실패 등) 사진 머리는 지금 것을 그대로(새 방식이면 옮겨서) 써요.
        log(f"[사진] 학습용 사진이 {n_photo_tr}장뿐이라 사진 머리는 지금 것을 써요.")
    res_v = train.train_head(F[iv], yv, sv, gv, wv, keys=kv)
    # 2차: 확인 자료에서 많이 놓친 생성기·많이 헷갈린 진짜 영상에 무게를 더 줘서 다시 배워요. 더 나을 때만 써요.
    rebal = {}
    if getattr(a, "rebalance", 0) and a.rebalance > 0:
        vg1 = _val_groups(res_v, F[iv], yv, sv, gv, kv)
        s1 = _val_scores(res_v, F[iv], yv, sv, kv)
        wf1 = _worst_family(vg1)
        w2 = rebalance_weights(wv, gv, vg1, alpha=a.rebalance)
        res_v2 = train.train_head(F[iv], yv, sv, gv, w2, keys=kv)
        vg2 = _val_groups(res_v2, F[iv], yv, sv, gv, kv)
        s2 = _val_scores(res_v2, F[iv], yv, sv, kv)
        wf2 = _worst_family(vg2)
        use2 = (s2["clip_tpr_at2"] >= s1["clip_tpr_at2"] - 0.005) and (wf2[0] > wf1[0] + 0.01 or s2["clip_tpr_at2"] > s1["clip_tpr_at2"] + 0.005)
        rebal = {"first": {"val": s1, "worst": wf1}, "second": {"val": s2, "worst": wf2}, "used": bool(use2)}
        log(f"[무게 다시] 1차: 잡아냄 {s1['clip_tpr_at2']}, 가장 약한 {wf1[1]} {wf1[0]} → 2차: 잡아냄 {s2['clip_tpr_at2']}, 가장 약한 {wf2[1]} {wf2[0]} → {'2차를 써요' if use2 else '1차를 써요'}")
        if use2:
            res_v = res_v2
    new_parts = {}
    if res_p is not None:
        new_parts = train.breakdown_dual(F, y, split, groups, keys, res_p, res_v)
    else:
        bv = train.breakdown(F, y, split, groups, keys, res_v["w"], res_v["b"], res_v["T"], res_v["thr"])
        new_parts = {k: bv[k] for k in ("video_frame", "video", "holdout") if k in bv}
        if old.get("photo"):
            new_parts["photo"] = old["photo"]
    new_video = _eval_head(res_v, F[iv], y[iv], gv, kv, split[iv], frontier)
    log(f"[새 모델] 사진 {new_parts.get('photo', {}).get('auc')} · 영상(장면 모아서) {new_parts.get('video')}")

    report = {"chosen": chosen, "candidates": tried, "old": old, "new": {"parts": new_parts, "video": new_video}, "rebalance": rebal,
              "n": int(len(y)), "n_video": int(vid.sum()), "secs": round(time.time() - t0)}
    work = Path(a.work)
    work.mkdir(parents=True, exist_ok=True)
    layers.save_blocks(blocks, work / "blocks.npz")
    (work / "big-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, default=float))
    return {"report": report, "F": F, "y": y, "split": split, "groups": groups, "keys": keys, "res_p": res_p, "res_v": res_v,
            "ip": ip, "blocks": blocks, "chosen": chosen, "old_head_json": old_head_json, "F0": F_cur, "vid": vid,
            "blocks_cur": blocks_cur, "cur_manifest": cur_manifest}


# ---------------- 5) 배포 파일 ----------------

def deploy_backbone(base_onnx: str, base_spec: dict, blocks: list[dict], chosen: str, out_dir: str, probe_onnx: str,
                    probe_parts: list[str], log=print) -> dict:
    """고른 방식의 폰용 백본을 만들고, 학습 쪽 계산(시험용 백본 날값 → features)과 똑같이 나오는지 확인해요."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    tmp = out / "deploy.tmp.onnx"
    dim = layers.build_deploy(base_onnx, tmp, blocks)
    digest = backbones.sha256(tmp)
    name = base_spec.get("name") or base_spec["id"].split("@")[0]
    final = out / f"{name}.{chosen.replace('+', '-')}.{digest[:8]}.onnx"
    tmp.replace(final)
    x = backbones.probe_images(int(base_spec["size"]), base_spec["mean"], base_spec["std"])
    import onnxruntime as ort

    sp = ort.InferenceSession(str(probe_onnx), providers=["CPUExecutionProvider"])
    sd = ort.InferenceSession(str(final), providers=["CPUExecutionProvider"])
    raw = np.concatenate([sp.run(["embeds"], {"pixel_values": x[i:i + 6]})[0] for i in range(0, len(x), 6)])
    want = layers.features(raw, probe_parts, blocks)
    got = layers.l2(np.concatenate([sd.run(["embeds"], {"pixel_values": x[i:i + 6]})[0] for i in range(0, len(x), 6)]))
    cos = np.sum(want * got, axis=1)
    if cos.min() < 0.9999:
        raise RuntimeError(f"폰용 백본이 학습 쪽과 다르게 계산해요(닮은 정도 최소 {cos.min():.6f}).")
    spec = {k: v for k, v in base_spec.items() if k not in ("check", "url", "compatible_with", "accel_cos")}
    spec.update({"id": f"{name}@{digest[:8]}", "path": str(final), "file": final.name, "sha256": digest, "bytes": final.stat().st_size,
                 "dim": int(dim), "features": chosen, "parts": [b["parts"] for b in blocks], "from": base_spec["id"]})
    (out / "deploy.json").write_text(json.dumps(spec, ensure_ascii=False, indent=2))
    log(f"[폰용 백본] {spec['id']}: 길이 {dim}, {spec['bytes'] / 1e6:.1f}MB, 학습 쪽과 닮은 정도 최소 {cos.min():.6f}")
    return spec


def _is_final_only(blocks: list[dict]) -> bool:
    return len(blocks) == 1 and layers.part_names(blocks[0]["parts"]) == ["final"]


def _current_spec(ctx: dict, base_spec: dict, a) -> dict:
    """지금 배포된 백본의 사양(안내서 값 + 파일 이름). 바탕 백본 그대로면 바탕 사양이에요."""
    cm = ctx.get("cur_manifest")
    if not cm or cm["backbone"]["id"] == base_spec["id"]:
        return dict(base_spec)
    b = cm["backbone"]
    spec = {**{k: v for k, v in b.items() if k not in ("url", "check")}, "name": b["id"].split("@")[0],
            "file": b["url"].rsplit("/", 1)[-1], "path": b["url"].rsplit("/", 1)[-1], "url": b["url"]}
    return spec


def publish(ctx: dict, a, log=print) -> dict:
    rep = ctx["report"]
    chosen = ctx["chosen"]
    probe = json.loads(Path(a.probe_spec).read_text())
    base_spec = probe["base"]
    old = rep["old"]
    new_parts = rep["new"]["parts"]
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    version = a.version or pack.version_now()
    res_p, res_v, F, y, ip = ctx["res_p"], ctx["res_v"], ctx["F"], ctx["y"], ctx["ip"]
    if res_v is None:
        sys.exit("영상 자료가 모자라서 영상 머리를 배우지 못했어요.")
    same_view = chosen == "current"  # 지금 보는 방식 그대로: 본체(백본)는 그대로, 판정 머리만 새로
    # fresh: 사진 학습 자료를 바꾼 실행(예: 상업적으로 쓸 수 있는 자료로). 예전 사진 머리(예전 자료로 배운 것)를 다시 쓰지 않아요.
    fresh = bool(getattr(a, "fresh_photo", ""))
    cur_final_only = _is_final_only(ctx["blocks_cur"])
    photo_from_old = res_p is None
    if photo_from_old:
        # 사진 자료가 없던 실행: 지금 사진 머리를 그대로(같은 방식) 또는 새 방식 자리로 옮겨 써요. 기준 예시는 영상 장면에서 골라요.
        if not (a.current and (Path(a.current) / "head.json").exists()):
            sys.exit("사진 자료도 없고 지금 사진 머리도 없어서 배포 파일을 만들 수 없어요.")
        if not same_view and not cur_final_only:
            sys.exit("사진 자료가 없는데 보는 방식까지 바뀌면 지금 사진 머리를 옮길 수 없어요.")
        ph = pack.read_head(Path(a.current) / "head.json")
        if same_view:
            w = np.asarray(ph["w"], np.float64)
        else:
            w = np.zeros(F.shape[1])
            w[:layers.WIDTH] = ph["w"] * math.sqrt(len(ctx["blocks"]))
        res_p = {"w": w.astype(np.float32), "b": ph["b"], "T": ph["T"], "thr": ph["thr"], "anchors": res_v["anchors"],
                 "metrics": old.get("photo") or ph.get("metrics") or {}}

    photo_kept = photo_from_old
    oh = ctx["old_head_json"]
    if same_view:
        spec = _current_spec(ctx, base_spec, a)
        hj = pack.head_json(res_p, F[ip], y[ip], version, spec["id"], video=res_v)
        # 지금 사진 머리가 같은 사진 시험에서 더 좋으면 그대로 두고 영상 머리만 바꿔요(같은 방식이라 그대로 쓸 수 있어요).
        if not fresh and not photo_from_old and oh and old.get("photo") and new_parts.get("photo") and new_parts["photo"]["auc"] < old["photo"]["auc"] and oh.get("dim") == hj["dim"]:
            hj = {**oh, "version": version, "backbone": spec["id"], "metrics": old["photo"], "video": hj["video"]}
            new_parts = {**new_parts, "photo": old["photo"]}
            photo_kept = True
            log(f"[사진 머리] 지금 것이 더 좋아서 그대로 써요(AUC {old['photo']['auc']}).")
    else:
        spec = deploy_backbone(a.base_onnx, base_spec, ctx["blocks"], chosen, a.work, a.probe_onnx, probe["parts"], log)
        hj = pack.head_json(res_p, F[ip], y[ip], version, spec["id"], video=res_v)
        if not fresh and not photo_from_old and cur_final_only and oh and old.get("photo") and new_parts.get("photo") and new_parts["photo"]["auc"] < old["photo"]["auc"]:
            # 지금 방식이 [final]이면: 새 방식의 첫 묶음이 같고 앱이 전체를 길이 1로 맞추면 묶음마다 1/√k배가 돼요.
            # 그래서 지금 사진 머리의 무게를 √k배 해서 첫 묶음 자리에 넣고 나머지를 0으로 두면, 사진 판단이 지금과 똑같아요.
            k = len(ctx["blocks"])
            ph = pack.read_head(Path(a.current) / "head.json")
            w = np.zeros(F.shape[1])
            w[:layers.WIDTH] = ph["w"] * math.sqrt(k)
            te = np.flatnonzero(np.asarray(ctx["split"])[ip] == "test")
            p_old = train.sigmoid((ctx["F0"][ip][te].astype(np.float64) @ ph["w"] + ph["b"]) / ph["T"])
            p_new = train.sigmoid((F[ip][te].astype(np.float64) @ w + ph["b"]) / ph["T"])
            diff = float(np.abs(p_old - p_new).max()) if len(te) else 0.0
            if diff < 1e-3:
                hj = {**hj, "w": pack.b64(w.astype("<f4")), "b": ph["b"], "T": ph["T"], "thr": ph["thr"], "metrics": old["photo"]}
                new_parts = {**new_parts, "photo": old["photo"]}
                photo_kept = True
                log(f"[사진 머리] 지금 것이 더 좋아서 새 방식으로 옮겨 그대로 써요(AUC {old['photo']['auc']}, 차이 {diff:.2e}).")
            else:
                log(f"[사진 머리] 지금 것을 옮기지 못했어요(차이 {diff:.2e}).")

    # 관문: 이번 학습의 목표인 영상(장면 모아서)을 기본 점수로, 사진은 떨어지지 않았는지 봐요.
    old_parts = {k: v for k, v in (("photo", old.get("photo")), ("video", (old.get("video") or {}).get("video"))) if v}
    old_m, new_m = old_parts.get("video"), new_parts.get("video")
    upgrade = "" if same_view else "AI가 중간 단계의 미세한 흔적까지 보도록 바꿨어요."
    # 사진 자료를 바꾼 실행은 점수가 떨어지지만 않으면 내보내요(바꾼 까닭이 점수가 아니라 자료의 쓰임새라서요).
    ok, reason = train.gate(old_m, new_m, 0, upgrade=(a.fresh_photo if fresh else ""), old_parts=old_parts, new_parts=new_parts)
    po, pn = old_parts.get("photo"), new_parts.get("photo")
    if ok and po and pn and pn["fpr_ai"] > max(0.03, po["fpr_ai"] + 0.005):
        ok, reason = False, f"사진에서 진짜를 AI로 잘못 알리는 비율이 늘었어요: {po['fpr_ai']} → {pn['fpr_ai']}"
    if ok and old_m is None:
        reason = "첫 영상 모델이에요."
    if a.no_publish:
        ok, reason = False, f"배포하지 않기로 한 실행이에요(관문 결과: {reason})."
    chk = None
    if same_view and ctx.get("cur_manifest") and check.valid(ctx["cur_manifest"]["backbone"].get("check"), spec["dim"]):
        chk = ctx["cur_manifest"]["backbone"]["check"]  # 같은 백본이라 점검 자료도 그대로
    else:
        try:
            chk = check.reference(a.base_onnx if same_view else spec["path"], spec)
        except Exception as e:
            log(f"[점검 자료] 만들지 못했어요: {type(e).__name__}: {str(e)[:200]}")
    backbone_changed = not same_view
    # 관문을 못 넘어도 살펴볼 수 있게 후보 판정 머리는 작업 폴더에 남겨요(배포 파일은 아니에요).
    Path(a.work).mkdir(parents=True, exist_ok=True)
    (Path(a.work) / "head-candidate.json").write_text(json.dumps(hj, separators=(",", ":")))
    decision = {"publish": ok, "reason": reason, "version": version, "backbone_changed": backbone_changed, "chosen": chosen, "fresh_photo": fresh,
                "photo_kept": photo_kept, "old": old_m, "new": new_m, "old_parts": old_parts, "new_parts": new_parts,
                "backbone_tag": f"backbone-{spec['id'].replace('@', '-')}", "model_tag": f"model-{version}",
                "backbone_path": spec["path"] if backbone_changed else None, "upgrade": upgrade, "rebalance": rep.get("rebalance")}
    head_bytes = json.dumps(hj, separators=(",", ":")).encode()
    spec_out = {**spec, "from": spec.get("from") or (base_spec["id"] if spec["id"] != base_spec["id"] else None),
                "base_file": base_spec.get("file")}
    if backbone_changed:
        backbone_url = pack.release_url(a.repo, decision["backbone_tag"], spec["file"])
    elif ctx.get("cur_manifest"):
        backbone_url = ctx["cur_manifest"]["backbone"]["url"]
    else:
        backbone_url = pack.release_url(a.repo, decision["backbone_tag"], spec["file"])
    head_url = pack.release_url(a.repo, decision["model_tag"], "head.json")
    import hashlib

    v = new_parts.get("video", {})
    notes = (f"영상 AUC {v.get('auc')}, 영상 잡아냄 {v.get('tpr_ai')}, 영상 오경보 {v.get('fpr_ai')}, 의심 이상 {v.get('tpr_sus')}"
             f" · 사진 AUC {(new_parts.get('photo') or {}).get('auc')} · 방식 {chosen if not same_view else '지금 그대로'}")
    man = pack.manifest(version, spec, backbone_url, head_url, hashlib.sha256(head_bytes).hexdigest(), len(head_bytes), notes=notes, check=chk)
    (Path(a.work) / "manifest-candidate.json").write_text(json.dumps(man, ensure_ascii=False, indent=2))
    if ok:
        (out / "head.json").write_bytes(head_bytes)
        # 다음 학습이 같은 보는 방식으로 비교할 수 있게 묶음 값(blocks.npz)도 모델과 함께 올려요.
        layers.save_blocks(ctx["blocks"], out / "blocks.npz")
        rep_out = {"backbone": spec_out, "metrics": new_parts.get("photo"), "thr": hj["thr"], "parts": new_parts, "version": version,
                   "video_head": {"metrics": res_v["metrics"], "thr": res_v["thr"], "T": res_v["T"], "lam": res_v["lam"], "groups": res_v["groups"]},
                   "big": {"chosen": chosen, "candidates": rep["candidates"], "families_new": rep["new"]["video"].get("families"),
                           "families_old": (old.get("video") or {}).get("families"), "holdout_new": new_parts.get("holdout"),
                           "holdout_old": (old.get("video") or {}).get("holdout"), "rebalance": rep.get("rebalance")}}
        (out / "report.json").write_text(json.dumps(rep_out, ensure_ascii=False, indent=2, default=float))
        (out / "manifest.json").write_text(json.dumps(man, ensure_ascii=False, indent=2))
        bj = {k: v for k, v in spec_out.items()}
        bj["path"] = spec["file"]
        work = Path(a.work)
        (work / "backbone-chosen.json").write_text(json.dumps(bj, ensure_ascii=False, indent=2))
        # 매주 학습(익명 기여 자료)이 같은 방식으로 다시 배울 수 있게 고른 방식의 요약값을 남겨요(16비트).
        np.savez(work / "embeds-chosen.npz", X=ctx["F"].astype(np.float16), y=ctx["y"].astype(np.int8), split=np.asarray(ctx["split"]),
                 group=np.asarray(ctx["groups"]), key=np.asarray(ctx["keys"]), backbone=spec["id"])
    (out / "decision.json").write_text(json.dumps(decision, ensure_ascii=False, indent=2, default=float))
    log(f"[배포 {'함' if ok else '안 함'}] {reason}")
    return decision


def summary_lines(rep: dict, decision: dict) -> list[str]:
    """사람이 읽는 요약(실행 화면의 '학습 결과')"""
    L = []
    o, n = rep["old"], rep["new"]

    def pct(x):
        return "-" if x is None else f"{100 * x:.1f}%"

    ov, nv = (o.get("video") or {}).get("video"), n["parts"].get("video")
    if nv:
        L.append(f"- 영상(장면 모아서): AI 알림 {pct((ov or {}).get('tpr_ai'))} → {pct(nv['tpr_ai'])}, 의심 이상 {pct((ov or {}).get('tpr_sus'))} → {pct(nv['tpr_sus'])}, "
                 f"진짜 잘못 알림 {pct((ov or {}).get('fpr_ai'))} → {pct(nv['fpr_ai'])}, AUC {(ov or {}).get('auc')} → {nv['auc']}")
    op, np_ = o.get("photo"), n["parts"].get("photo")
    if np_:
        L.append(f"- 사진: AUC {(op or {}).get('auc')} → {np_['auc']}, 알림 {pct((op or {}).get('tpr_ai'))} → {pct(np_['tpr_ai'])}, 잘못 알림 {pct((op or {}).get('fpr_ai'))} → {pct(np_['fpr_ai'])}")
    fo, fn = (o.get("video") or {}).get("families", {}), (n.get("video") or {}).get("families", {})
    for k, v in fn.items():
        if not v:
            continue
        ov_ = fo.get(k) or {}
        L.append(f"  - {k}: 영상 {v['clips']}개, 알림 {pct(ov_.get('over_ai'))} → {pct(v['over_ai'])}, 의심 이상 {pct(ov_.get('over_sus'))} → {pct(v['over_sus'])}")
    ho, hn = (o.get("video") or {}).get("holdout", {}), n["parts"].get("holdout", {})
    for k, v in hn.items():
        ov_ = ho.get(k) or {}
        L.append(f"  - 처음 보는 {k} ({v['label']}): 영상 {v['clips']}개, 알림 {pct(ov_.get('over_ai'))} → {pct(v['over_ai'])}, 의심 이상 {pct(ov_.get('over_sus'))} → {pct(v['over_sus'])}")
    L.append(f"- 보는 방식: {rep['chosen']} (후보: " + ", ".join(f"{c} {v['val']['clip_tpr_at2']}" for c, v in rep["candidates"].items()) + ")")
    rb = rep.get("rebalance") or {}
    if rb:
        L.append(f"- 약한 생성기 무게 다시: {'썼어요' if rb.get('used') else '안 썼어요'} (가장 약한 묶음 {rb['first']['worst'][1]} {rb['first']['worst'][0]} → {rb['second']['worst'][1]} {rb['second']['worst'][0]})")
    L.append(f"- 배포: {'함' if decision['publish'] else '안 함'} ({decision['reason']})")
    return L
