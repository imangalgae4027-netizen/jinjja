"""명령어 모음. GitHub Actions(.github/workflows)가 이 순서로 불러요.

  python -m jinjja_learn.cli export  --names dinov2-small,clip-b32 --out work/backbones
  python -m jinjja_learn.cli embed   --backbone work/backbones/dinov2-small.json --sources datasets.json --out work/embeds/dinov2-small.npz
  python -m jinjja_learn.cli contrib --url $LEARN_URL --token $EXPORT_TOKEN --backbone ... --store work/contrib/dinov2-small.npz
  python -m jinjja_learn.cli train   --embeds work/embeds/dinov2-small.npz --backbone ... [--contrib ...] --out work/heads/dinov2-small
  python -m jinjja_learn.cli select  --heads work/heads --out work/selected.json
  python -m jinjja_learn.cli publish --selected work/selected.json --repo 주인/저장소 --out dist [--current dist-old]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

from . import backbones, big, check, contrib, data, layers, pack, train

CONTRIB_SCALE = 0.5  # 기여 자료 한 장은 공개 데이터 한 장의 절반 무게


def cmd_export(a):
    for name in [n.strip() for n in a.names.split(",") if n.strip()]:
        info = backbones.export(name, a.out, quantize=not a.no_quantize)
        print(f"[내보냄] {info['id']} {info['bytes'] / 1e6:.1f}MB 차원 {info['dim']} 줄인 방법 {info.get('quant', '?')} 일치도 {info['int8_agreement']}")


def cmd_embed(a):
    """자료를 한 번만 내려받아 여러 백본으로 한꺼번에 요약값을 만들어요."""
    from .embed import Embedder

    paths = [p for p in a.backbone.split(",") if p]
    specs = [backbones.spec_from_file(p) for p in paths]
    if len(specs) == 1 and a.out.endswith(".npz"):
        outs = [a.out]
    else:
        outs = [str(Path(a.out) / f"{s['name']}.npz") for s in specs]
    embs = [Embedder(s, threads=a.threads, raw=a.raw) for s in specs]
    sources = data.load_sources(a.sources)
    rng = np.random.default_rng(a.seed)
    X = [[] for _ in specs]
    y, split, group, keys = [], [], [], []
    batch_img, batch_meta = [], []

    def flush():
        if batch_img:
            for i, emb in enumerate(embs):
                X[i].append(emb.embed(batch_img))
            for yy, g, k, sp in batch_meta:
                y.append(yy); group.append(g); keys.append(k); split.append(sp)
            batch_img.clear(); batch_meta.clear()

    import time
    t0 = time.time()
    for item in data.iter_sources(sources, a.seed):
        rgb, yy, g, k = item[:4]
        sk = item[4] if len(item) > 4 else k  # 나누기 기준(영상은 원본 영상 단위일 수 있어요)
        # holdout 종류는 시험에만(처음 보는 생성기), 나머지는 자료 이름으로 학습·확인·시험을 나눠요(영상은 영상 단위).
        sp = "test" if g.startswith("holdout:") else data.split_of(sk)
        if g.startswith("v:") or g.startswith("holdout:v:"):
            # 영상 장면: 휴대폰 화면에서 보는 모습처럼(확인·시험은 장면마다 정해진 무작위라 늘 같아요)
            img = data.screen_like(rgb, rng if sp == "train" else data.key_rng(k), train=(sp == "train"))
        else:
            img = data.phone_like(rgb, rng, a.augment) if sp == "train" else rgb
            if sp == "train" and rng.random() < data.PHOTO_EDIT_P:  # 사진도 가끔 편집(모자이크·흐림·자막·로고)해서 배워요
                from PIL import Image as _I
                img = np.asarray(data.edit_like(_I.fromarray(np.ascontiguousarray(img[..., :3])), rng))
        batch_img.append(img)
        batch_meta.append((yy, g, k, sp))
        if len(batch_img) >= 32:
            flush()
            if len(y) % 512 == 0:
                print(f"  {len(y)}장 ({len(y) / max(1e-9, time.time() - t0):.1f}장/초)")
    flush()
    if not y:
        sys.exit("자료가 하나도 없어요. datasets.json을 확인해 주세요.")
    n1 = int(np.sum(np.asarray(y) == 1))
    for spec, out, xs in zip(specs, outs, X):
        Path(out).parent.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(out, X=np.concatenate(xs).astype(np.float16 if a.raw else np.float32), y=np.asarray(y, np.int8), split=np.asarray(split),
                            group=np.asarray(group), key=np.asarray(keys), backbone=spec["id"], raw=bool(a.raw))
        print(f"[요약값] {spec['id']}: {len(y)}장 (AI {n1}, 진짜 {len(y) - n1}) → {out}")


def cmd_spec(a):
    """지금 배포된 백본(manifest.json + 내려받은 ONNX)으로 사양 파일을 만들어요. 매달 새로 학습할 때 같은 백본을 다시 써요."""
    man = json.loads(Path(a.manifest).read_text())
    b = man["backbone"]
    onnx_path = Path(a.onnx)
    if backbones.sha256(onnx_path) != b["sha256"]:
        sys.exit("내려받은 백본 파일의 확인값이 안내서와 달라요.")
    name = b["id"].split("@")[0]
    info = {**b, "name": name, "path": str(onnx_path), "file": b["url"].rsplit("/", 1)[-1]}
    info.pop("url", None)
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(info, ensure_ascii=False, indent=2))
    print(f"[사양] {b['id']} → {a.out}")


def cmd_accel(a):
    """백본의 계산을 8비트 정수로 바꿔요(가중치는 그대로). 실제 사진에서 원래와 거의 같을 때만 바꾼 백본을 써요."""
    spec = backbones.spec_from_file(a.spec)
    src = Path(spec["path"])
    dst = Path(a.dir) / (Path(spec.get("file") or src.name).stem.replace(".acc4", "") + ".acc4.onnx")
    dst.parent.mkdir(parents=True, exist_ok=True)
    n = backbones.accelerate(src, dst)
    if n == 0:
        print(f"[빠른 계산] {spec['id']}: 바꿀 계산층이 없어요(그대로 써요).")
        Path(a.out).write_text(json.dumps(spec, ensure_ascii=False, indent=2))
        return
    probes = backbones.probe_images(spec["size"], spec["mean"], spec["std"])
    cos = np.sum(backbones._embed(src, probes) * backbones._embed(dst, probes), axis=1)
    if cos.min() < a.min_cos or cos.mean() < a.mean_cos:
        print(f"[빠른 계산] {spec['id']}: 원래와 달라서 쓰지 않아요(닮은 정도 최소 {cos.min():.4f}, 평균 {cos.mean():.4f}).")
        dst.unlink(missing_ok=True)
        Path(a.out).write_text(json.dumps(spec, ensure_ascii=False, indent=2))
        return
    digest = backbones.sha256(dst)
    info = {k: v for k, v in spec.items() if k not in ("check", "url")}
    info.update({"id": f"{spec['name']}@{digest[:8]}", "path": str(dst), "file": dst.name, "sha256": digest,
                 "bytes": dst.stat().st_size, "quant": str(spec.get("quant") or "int8w") + "+int8calc",
                 "compatible_with": spec["id"], "accel_cos": round(float(cos.min()), 4)})
    Path(a.out).write_text(json.dumps(info, ensure_ascii=False, indent=2))
    print(f"[빠른 계산] {spec['id']} → {info['id']}: 계산층 {n}개를 정수 계산으로, 원래와 닮은 정도 최소 {cos.min():.4f}, 평균 {cos.mean():.4f}")


def load_contrib(path: str | None, dim: int):
    if not path or not Path(path).exists():
        return np.zeros((0, dim), np.float32), np.zeros(0), np.zeros(0), []
    z = np.load(path, allow_pickle=False)
    return z["X"], z["y"].astype(np.float64), z["w"].astype(np.float64), list(z["key"])


def cmd_contrib(a):
    """서버에 있는 기여 자료(최근 180일)를 매번 처음부터 모두 받아요.

    받은 자료는 이번 학습에만 쓰고 다른 곳(공개 저장소, 릴리스)에 쌓아 두지 않아요.
    서버가 180일 지난 자료를 지우면, 다음 학습부터는 그 자료도 쓰지 않아요.
    상태 파일에는 숫자(마지막으로 본 번호, 새 자료 수)만 남겨요.
    """
    spec = backbones.spec_from_file(a.backbone)
    state_path = Path(a.store).with_suffix(".state.json")
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    seen = int(state.get("since", 0))
    rows = contrib.fetch(a.url, a.token, since=0)
    X, y, w, keys = contrib.parse_rows(rows, spec["dim"], spec["id"])
    fresh = sum(1 for k in keys if int(k.split(":", 1)[1]) > seen)
    keep = contrib.balance_cap(y)
    Path(a.store).parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(a.store, X=X[keep].astype(np.float32), y=y[keep], w=w[keep], key=np.asarray(keys)[keep] if keys else np.asarray([], dtype=str))
    if rows:
        seen = max(seen, max(int(r.get("id", 0)) for r in rows))
    state_path.write_text(json.dumps({"since": seen, "new_since_publish": int(state.get("new_since_publish", 0)) + fresh}))
    print(f"[기여 자료] 새로 {fresh}개, 이번 학습에 {len(keep)}개")


def cmd_train(a):
    spec = backbones.spec_from_file(a.backbone)
    z = np.load(a.embeds, allow_pickle=False)
    if str(z["backbone"]) != spec["id"]:
        sys.exit(f"요약값({z['backbone']})과 백본({spec['id']})이 달라요.")
    X, y, split, group = z["X"], z["y"].astype(np.float64), z["split"].astype(str), [str(g) for g in z["group"]]
    w = np.ones(len(y))
    Xc, yc, wc, _ = load_contrib(a.contrib, spec["dim"])
    if len(yc):
        X = np.concatenate([X, Xc])
        y = np.concatenate([y, yc])
        split = np.concatenate([split, np.asarray(["train"] * len(yc))])  # 기여 자료는 학습에만, 시험에는 절대 안 써요
        group = group + ["contrib"] * len(yc)
        w = np.concatenate([w, wc * CONTRIB_SCALE])
    keys = [str(k) for k in z["key"]] + [f"contrib:{i}" for i in range(len(yc))]
    # 사진 머리(사진 자료)와 영상 머리(영상 장면)를 따로 배워요. 영상 자료가 없으면 사진 머리 하나예요(예전과 같아요).
    res, res_v, ip, iv = train.train_dual(X, y, split, group, keys, w)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    version = a.version or pack.version_now()
    hj = pack.head_json(res, X[ip], y[ip], version, spec["id"], video=res_v)
    (out / "head.json").write_text(json.dumps(hj, separators=(",", ":")))
    parts = train.breakdown_dual(X, y, split, group, keys, res, res_v)
    report = {"backbone": spec, "metrics": res["metrics"], "thr": res["thr"], "T": res["T"], "lam": res["lam"],
              "groups": res["groups"], "parts": parts, "n_train": int((split == "train").sum()), "n_contrib": int(len(yc)), "version": version}
    if res_v is not None:
        report["video_head"] = {"metrics": res_v["metrics"], "thr": res_v["thr"], "T": res_v["T"], "lam": res_v["lam"], "groups": res_v["groups"]}
    (out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    m = res["metrics"]
    print(f"[학습] {spec['id']} 사진 머리: AUC {m['auc']} 정확도 {m['acc']} 답한 것 정확도 {m.get('decisive_acc')} (답한 비율 {m.get('coverage')}) 알림 기준 {res['thr']['ai']} (오경보 {m['fpr_ai']}, 잡아냄 {m['tpr_ai']})")
    if res_v is not None:
        mv = res_v["metrics"]
        print(f"[학습] {spec['id']} 영상 머리: AUC {mv['auc']} 답한 것 정확도 {mv.get('decisive_acc')} (답한 비율 {mv.get('coverage')}) 기준 {res_v['thr']}")
    for name, label in (("photo", "사진"), ("video_frame", "영상 장면 하나"), ("video", "영상(장면 모아서)")):
        if name in parts:
            q = parts[name]
            print(f"  [{label}] AUC {q['auc']}, 답한 것 정확도 {q.get('decisive_acc')} (답한 비율 {q.get('coverage')}), 알림 오경보 {q['fpr_ai']}, 알림 잡아냄 {q['tpr_ai']}, 의심 이상 잡아냄 {q['tpr_sus']}, 수 {q['n_test']}")
    for gname, q in parts.get("holdout", {}).items():
        print(f"  [처음 보는 생성기 {gname}] 영상 {q['clips']}개 중 알림 {q['over_ai']}, 의심 이상 {q['over_sus']}")


def cmd_select(a):
    """점수(AUC)가 가장 좋은 후보를 고르되, 0.01 안쪽으로 비슷하면 폰에서 가벼운(cost가 작은) 쪽을 골라요."""
    reps = []
    for rep in sorted(Path(a.heads).glob("*/report.json")):
        r = json.loads(rep.read_text())
        reps.append((float(r["metrics"]["auc"]), float(r["backbone"].get("cost", 1.0)), int(r["backbone"]["bytes"]), rep.parent))
    if not reps:
        sys.exit("학습된 머리가 없어요.")
    # 폰이 받기에 너무 큰 모델(8비트로 못 줄인 160MB 넘는 파일)은 다른 후보가 있으면 빼요.
    small = [x for x in reps if x[2] <= 160_000_000]
    if small:
        reps = small
    top = max(x[0] for x in reps)
    near = [x for x in reps if x[0] >= top - 0.01]
    best = min(near, key=lambda x: (x[1], -x[0], x[2]))
    Path(a.out).write_text(json.dumps({"dir": str(best[3])}))
    for x in reps:
        print(f"[후보] {x[3].name}: AUC {x[0]}, 계산량 {x[1]}")
    print(f"[선택] {best[3]}")


def cmd_publish(a):
    sel = Path(json.loads(Path(a.selected).read_text())["dir"])
    report = json.loads((sel / "report.json").read_text())
    spec = report["backbone"]
    new_m = report["metrics"]
    old_m, old_backbone, old_parts = None, None, None
    cur = Path(a.current) if a.current else None
    if cur and (cur / "manifest.json").exists() and (cur / "head.json").exists():
        old_manifest = json.loads((cur / "manifest.json").read_text())
        old_backbone = old_manifest["backbone"]
        old_head = pack.read_head(cur / "head.json")
        # 같은 백본이거나, 같은 가중치에 계산 방식만 바꾼 백본(compatible_with)이면 같은 시험 자료로 지금 모델과 비교해요.
        if old_backbone["id"] in (spec["id"], spec.get("compatible_with")) and a.embeds:
            z = np.load(a.embeds, allow_pickle=False)
            te = z["split"].astype(str) == "test"
            if report.get("video_head"):
                # 새 모델의 기본 점수는 사진 머리의 사진 시험 점수예요. 지금 모델도 같은 사진 시험 자료로 재요(영상은 아래 parts로 따로 비교).
                te = te & ~np.asarray([train.is_video_group(str(g)) for g in z["group"]])
            old_m = train.evaluate_head(old_head, z["X"][te], z["y"][te])
            # 같은 시험 자료를 사진·영상으로 나눠서도 지금 모델과 비교해요
            old_parts = train.breakdown(z["X"], z["y"].astype(np.float64), z["split"].astype(str), [str(g) for g in z["group"]],
                                        [str(k) for k in z["key"]], old_head["w"], old_head["b"], old_head["T"], old_head["thr"])
            # 사진은 지금 모델의 사진 머리가 같은 사진 시험에서 더 좋으면 그대로 두고, 영상 머리만 새로 더해요.
            # (사진을 덜 배운 새 사진 머리 때문에 사진 점수가 조금이라도 떨어지는 일이 없게)
            if report.get("video_head") and old_m and new_m["auc"] < old_m["auc"]:
                hj_new = json.loads((sel / "head.json").read_text())
                hj_old = json.loads((cur / "head.json").read_text())
                if hj_new.get("video") and hj_old.get("dim") == hj_new.get("dim"):
                    merged = {**hj_old, "version": report["version"], "backbone": spec["id"], "metrics": old_m, "video": hj_new["video"]}
                    (sel / "head.json").write_text(json.dumps(merged, separators=(",", ":")))
                    print(f"[사진 머리] 지금 모델 것이 사진 시험에서 더 좋아서 그대로 써요(AUC {old_m['auc']} ≥ 새 {new_m['auc']}). 영상 머리만 새로 더해요.")
                    new_m = old_m
                    report["metrics"] = old_m
                    report["thr"] = hj_old["thr"]
                    report["photo_head"] = "kept"
                    report.setdefault("parts", {})["photo"] = old_parts.get("photo", report.get("parts", {}).get("photo"))
                    (sel / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
        else:
            old_m = old_head["metrics"] or None
    state_new = int(a.new_items)
    smaller = ""
    if old_backbone and old_backbone.get("bytes") and spec.get("bytes") and spec["bytes"] <= 0.8 * old_backbone["bytes"]:
        smaller = f"{old_backbone['bytes'] / 1e6:.0f}MB → {spec['bytes'] / 1e6:.0f}MB"
    # 휴대폰 AI 엔진의 자체 점검 자료(backbone.check): 백본 파일이 있으면 계산하고, 백본이 같으면 지난 값을 그대로 써요.
    chk = None
    old_check = (old_backbone or {}).get("check")
    if old_backbone and old_backbone.get("sha256") == spec["sha256"] and check.valid(old_check, spec["dim"]):
        chk = old_check
    else:
        for p in (spec.get("path"), a.backbone_onnx):
            if p and Path(p).exists() and backbones.sha256(p) == spec["sha256"]:
                try:
                    chk = check.reference(p, spec)
                    break
                except Exception as e:  # 점검 자료가 없어도 모델은 그대로 쓸 수 있어요
                    print(f"[점검 자료] 만들지 못했어요: {type(e).__name__}: {str(e)[:200]}")
    upgrade = ""
    if old_backbone is not None and spec.get("compatible_with") == old_backbone.get("id"):
        upgrade = "AI 계산이 빨라졌어요(가중치는 그대로, 계산을 정수로)."
    if chk and old_backbone is not None and not check.valid(old_check, old_backbone.get("dim", 0)):
        upgrade = " ".join(x for x in (upgrade, "휴대폰이 AI 계산을 스스로 점검할 자료를 더했어요.") if x)
    if cur and (cur / "head.json").exists() and report.get("video_head"):
        try:
            if "video" not in json.loads((cur / "head.json").read_text()):
                upgrade = " ".join(x for x in (upgrade, "영상 머리를 따로 더했어요(AI 영상을 따로 배운 판정).") if x)
        except Exception:
            pass
    if cur and (cur / "head.json").exists() and "vai" in report.get("thr", {}):
        try:
            if "vai" not in json.loads((cur / "head.json").read_text()).get("thr", {}):
                upgrade = " ".join(x for x in (upgrade, "영상용 기준값을 더했어요(장면을 모아 판단할 때 AI를 더 잡아요).") if x)
        except Exception:
            pass
    if cur and (cur / "head.json").exists() and "low" in report.get("thr", {}):
        try:
            if "low" not in json.loads((cur / "head.json").read_text()).get("thr", {}):
                upgrade = " ".join(x for x in ("'판단이 어려워요' 구간을 더했어요(답한 것 중 90% 이상 맞게).", upgrade) if x)
        except Exception:
            pass
    ok, reason = train.gate(old_m, new_m, state_new, smaller=smaller, upgrade=upgrade,
                            old_parts=old_parts, new_parts=report.get("parts"))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    backbone_changed = not old_backbone or old_backbone["sha256"] != spec["sha256"]
    decision = {"publish": ok, "reason": reason, "version": report["version"], "backbone_changed": backbone_changed,
                "old": old_m, "new": new_m, "old_parts": old_parts, "new_parts": report.get("parts"), "backbone_tag": f"backbone-{spec['id'].replace('@', '-')}", "model_tag": f"model-{report['version']}"}
    if ok:
        head_bytes = (sel / "head.json").read_bytes()
        (out / "head.json").write_bytes(head_bytes)
        (out / "report.json").write_text((sel / "report.json").read_text())
        backbone_url = old_backbone["url"] if not backbone_changed else pack.release_url(a.repo, decision["backbone_tag"], spec["file"])
        head_url = pack.release_url(a.repo, decision["model_tag"], "head.json")
        man = pack.manifest(report["version"], spec, backbone_url, head_url, backbones.sha256(sel / "head.json"), len(head_bytes),
                            notes=f"AUC {new_m['auc']}, 답한 것 정확도 {new_m.get('decisive_acc')}, 답한 비율 {new_m.get('coverage')}, 알림 오경보 {new_m['fpr_ai']}, 잡아냄 {new_m['tpr_ai']}"
                            + (f" · 영상 AUC {report['parts']['video']['auc']}, 영상 잡아냄 {report['parts']['video']['tpr_ai']}" if report.get("parts", {}).get("video") else ""),
                            check=chk)
        (out / "manifest.json").write_text(json.dumps(man, ensure_ascii=False, indent=2))
        decision["backbone_path"] = spec["path"] if backbone_changed else None
    (out / "decision.json").write_text(json.dumps(decision, ensure_ascii=False, indent=2))
    print(f"[배포 {'함' if ok else '안 함'}] {reason}")


def cmd_probe(a):
    """시험용 여러 층 백본: 바탕 백본(ONNX)에 중간 층 값을 꺼내 붙여요(가중치·계산은 그대로).

    지금 배포된 백본이 바탕 백본이면 안내서(manifest.json)로 확인해요. 중간 층을 쓰는 폰용 백본이면
    보고서(report.json)의 backbone.from이 바탕 백본이에요(--onnx는 그 바탕 파일): 이름의 확인값 앞 8자리로 확인해요.
    """
    man = json.loads(Path(a.manifest).read_text())
    b = man["backbone"]
    rep = json.loads(Path(a.report).read_text()) if getattr(a, "report", None) and Path(a.report).exists() else {}
    frm = (rep.get("backbone") or {}).get("from")
    digest = backbones.sha256(a.onnx)
    if frm and frm != b["id"]:
        if digest[:8] != frm.split("@")[-1]:
            sys.exit(f"내려받은 바탕 백본 파일의 확인값({digest[:8]})이 {frm}과 달라요.")
        import onnxruntime as ort

        rb = rep["backbone"]
        dim = int(ort.InferenceSession(str(a.onnx), providers=["CPUExecutionProvider"]).get_outputs()[0].shape[1])
        fname = rb.get("base_file") or Path(a.onnx).name
        base = {k: rb[k] for k in ("input", "output", "size", "mean", "std") if k in rb}
        base.update({"id": frm, "name": frm.split("@")[0], "sha256": digest, "bytes": Path(a.onnx).stat().st_size, "dim": dim,
                     "path": str(a.onnx), "file": fname, "license": rb.get("license"), "source": rb.get("source"), "cost": rb.get("cost", 1.0)})
    else:
        if digest != b["sha256"]:
            sys.exit("내려받은 백본 파일의 확인값이 안내서와 달라요.")
        base = {**b, "name": b["id"].split("@")[0], "path": str(a.onnx), "file": b["url"].rsplit("/", 1)[-1]}
        base.pop("url", None)
    parts = layers.part_names(a.parts)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    onnx_path = out / "probe.onnx"
    dim = layers.build_probe(a.onnx, onnx_path, parts)
    digest = backbones.sha256(onnx_path)
    spec = {**{k: v for k, v in base.items() if k != "check"}, "name": "probe", "id": f"probe@{digest[:8]}", "path": str(onnx_path),
            "file": onnx_path.name, "sha256": digest, "bytes": onnx_path.stat().st_size, "dim": dim, "parts": parts, "base": base}
    (out / "probe.json").write_text(json.dumps(spec, ensure_ascii=False, indent=2))
    print(f"[시험용 백본] {spec['id']}: 부분 {parts}, 길이 {dim} (바탕 {base['id']})")


def cmd_plan(a):
    n = big.plan(a.sources, a.jobs, a.out, dry=a.dry, per_class=a.per_class, photo_jobs=a.photo_jobs)
    # --photo-only: 영상 요약값은 이전 실행 것을 쓰고, 이번에는 사진 몫(앞의 photo_jobs대)만 새로 만들어요.
    print(json.dumps(list(range(min(n, a.photo_jobs) if a.photo_only else n))))


def cmd_merge(a):
    import glob

    paths = sorted(set(p for pat in a.inputs.split(",") for p in glob.glob(pat)))
    if not paths:
        sys.exit("모을 요약값 파일이 없어요.")
    big.merge(paths, a.out)


def cmd_big(a):
    ctx = big.run(a)
    dec = big.publish(ctx, a)
    lines = big.summary_lines(ctx["report"], dec)
    print("\n".join(lines))
    if a.summary:
        Path(a.summary).write_text("\n".join(lines) + "\n")


def main(argv=None):
    p = argparse.ArgumentParser(prog="jinjja_learn")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("export"); s.add_argument("--names", default="clip-b32,clip-b16"); s.add_argument("--out", default="work/backbones"); s.add_argument("--no-quantize", action="store_true"); s.set_defaults(f=cmd_export)
    s = sub.add_parser("embed"); s.add_argument("--backbone", required=True); s.add_argument("--sources", default="datasets.json"); s.add_argument("--out", required=True); s.add_argument("--augment", type=float, default=0.5); s.add_argument("--seed", type=int, default=0); s.add_argument("--threads", type=int, default=0); s.add_argument("--raw", action="store_true", help="길이를 1로 맞추지 않은 날값을 16비트로(여러 층 시험용)"); s.set_defaults(f=cmd_embed)
    s = sub.add_parser("spec"); s.add_argument("--manifest", required=True); s.add_argument("--onnx", required=True); s.add_argument("--out", required=True); s.set_defaults(f=cmd_spec)
    s = sub.add_parser("accel"); s.add_argument("--spec", required=True); s.add_argument("--out", required=True); s.add_argument("--dir", default="work/backbones"); s.add_argument("--min-cos", type=float, default=0.98); s.add_argument("--mean-cos", type=float, default=0.995); s.set_defaults(f=cmd_accel)
    s = sub.add_parser("contrib"); s.add_argument("--url", required=True); s.add_argument("--token", required=True); s.add_argument("--backbone", required=True); s.add_argument("--store", required=True); s.set_defaults(f=cmd_contrib)
    s = sub.add_parser("train"); s.add_argument("--embeds", required=True); s.add_argument("--backbone", required=True); s.add_argument("--contrib"); s.add_argument("--out", required=True); s.add_argument("--version"); s.set_defaults(f=cmd_train)
    s = sub.add_parser("select"); s.add_argument("--heads", default="work/heads"); s.add_argument("--out", default="work/selected.json"); s.set_defaults(f=cmd_select)
    s = sub.add_parser("probe"); s.add_argument("--manifest", required=True); s.add_argument("--onnx", required=True); s.add_argument("--report"); s.add_argument("--parts", default="final,cls3,cls5,cls7,cls9,mean5,mean9"); s.add_argument("--out", default="work/probe"); s.set_defaults(f=cmd_probe)
    s = sub.add_parser("plan"); s.add_argument("--sources", default="datasets-big.json"); s.add_argument("--jobs", type=int, default=20); s.add_argument("--out", default="work/plan"); s.add_argument("--dry", action="store_true"); s.add_argument("--per-class", type=int, default=None); s.add_argument("--photo-jobs", type=int, default=1); s.add_argument("--photo-only", action="store_true"); s.set_defaults(f=cmd_plan)
    s = sub.add_parser("merge"); s.add_argument("--inputs", required=True, help="파일 이름 무늬(쉼표로 여러 개)"); s.add_argument("--out", required=True); s.set_defaults(f=cmd_merge)
    s = sub.add_parser("big"); s.add_argument("--embeds", required=True); s.add_argument("--probe-spec", required=True); s.add_argument("--probe-onnx", required=True)
    s.add_argument("--base-onnx", required=True); s.add_argument("--sources", default="datasets-big.json"); s.add_argument("--current"); s.add_argument("--out", default="dist")
    s.add_argument("--work", default="work/big"); s.add_argument("--repo", default="owner/repo"); s.add_argument("--version")
    s.add_argument("--candidates", default="current,final+pca,final+cls7", help="current = 지금 배포된 보는 방식(본체를 다시 받지 않아요)")
    s.add_argument("--current-blocks", help="지금 모델의 보는 방식 값(blocks.npz). 지금 백본이 바탕 백본이면 없어도 돼요")
    s.add_argument("--rebalance", type=float, default=1.0, help="2차 학습에서 약한 폴더 무게를 얼마나 늘릴지(0이면 안 해요)")
    s.add_argument("--force-view", help="이 보는 방식으로 정해서 학습(시험·손으로 고를 때)")
    s.add_argument("--pca", type=int, default=1280); s.add_argument("--sel-lams", type=float, nargs="+", default=[1e-4, 1e-3])
    s.add_argument("--min-gain-tpr", type=float, default=0.02); s.add_argument("--min-gain-auc", type=float, default=0.005)
    s.add_argument("--frontier-weight", type=float, default=1.5); s.add_argument("--hard-weight", type=float, default=1.5)
    s.add_argument("--min-photo", type=int, default=200, help="학습용 사진이 이보다 적으면 사진 머리는 지금 것을 써요")
    s.add_argument("--fresh-photo", default="", help="사진 학습 자료를 바꿨을 때 그 까닭(예: 상업적으로 쓸 수 있는 자료로 바꿈). 예전 사진 머리를 다시 쓰지 않고, 점수가 떨어지지 않으면 내보내요")
    s.add_argument("--no-publish", action="store_true"); s.add_argument("--summary"); s.set_defaults(f=cmd_big)
    s = sub.add_parser("publish"); s.add_argument("--selected", default="work/selected.json"); s.add_argument("--repo", required=True); s.add_argument("--out", default="dist"); s.add_argument("--current"); s.add_argument("--embeds"); s.add_argument("--new-items", default="0"); s.add_argument("--backbone-onnx"); s.set_defaults(f=cmd_publish)
    a = p.parse_args(argv)
    a.f(a)


if __name__ == "__main__":
    main()
