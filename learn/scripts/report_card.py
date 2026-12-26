"""모델 성적표: 학습 결과(report.json)를 사업계획서·발표에 바로 쓸 수 있는 표로 만들어요(마크다운).

모든 숫자는 학습에 쓰지 않은 시험 자료에서 쟀어요. 'AI 같아요'는 진짜를 AI로 잘못 알리는 비율이 약 2%가 되게 정한 기준이에요.
사용: python learn/scripts/report_card.py report.json [이전 report.json] > report-card.md
"""
from __future__ import annotations

import json
import sys

FAM_ORDER = ["frontier", "Veo", "Sora", "Kling", "Seedance", "Wan(2.5 이상)", "Hailuo", "Vidu", "Gemini", "말하는 사람(Ovi)"]
FAM_NAME = {"frontier": "최신 생성기 전체"}


def pct(x) -> str:
    return "-" if x is None else f"{100 * float(x):.1f}%"


def num(x) -> str:
    return "-" if x is None else f"{float(x):.3f}"


def main() -> None:
    r = json.load(open(sys.argv[1], encoding="utf-8"))
    old = json.load(open(sys.argv[2], encoding="utf-8")) if len(sys.argv) > 2 else None
    p = r.get("parts", {})
    ph, v, vf = p.get("photo") or {}, p.get("video") or {}, p.get("video_frame") or {}
    out = [f"# 진짜일까 AI 판별 모델 성적표 · {r.get('version', '')}", ""]
    out += ["모든 숫자는 학습에 쓰지 않은 시험 자료에서 쟀어요. 'AI 같아요' 기준은 진짜를 AI로 잘못 알리는 비율이 약 2%가 되게 정했어요.", ""]
    out += ["## 한눈에", "", "| 무엇을 | 시험 수 | AUC | 'AI 같아요'로 잡아냄 | 진짜를 잘못 알림 | 'AI 의심' 이상으로 잡아냄 |", "|---|---|---|---|---|---|"]
    for name, m in (("사진", ph), ("영상(장면 여러 개 모아서)", v), ("영상 장면 하나", vf)):
        if m:
            out.append(f"| {name} | {m.get('n_test', '-')} | {num(m.get('auc'))} | {pct(m.get('tpr_ai'))} | {pct(m.get('fpr_ai'))} | {pct(m.get('tpr_sus'))} |")
    if old:
        op, ov = (old.get("parts") or {}).get("photo") or {}, (old.get("parts") or {}).get("video") or {}
        out += ["", f"이전 모델({old.get('version', '')}): 사진 AUC {num(op.get('auc'))}, 영상 AUC {num(ov.get('auc'))}, 영상 잡아냄 {pct(ov.get('tpr_ai'))}."]
    fam = (r.get("big") or {}).get("families_new") or {}
    if fam:
        out += ["", "## 영상 생성기별로 잡아낸 비율", "", "| 생성기 | 시험 영상 수 | 'AI 같아요' | 'AI 의심' 이상 |", "|---|---|---|---|"]
        for k in FAM_ORDER + [k for k in fam if k not in FAM_ORDER and k not in ("hard_real", "all_real")]:
            f = fam.get(k)
            if f:
                out.append(f"| {FAM_NAME.get(k, k)} | {f.get('clips')} | {pct(f.get('over_ai'))} | {pct(f.get('over_sus'))} |")
        ar = fam.get("all_real")
        if ar:
            out += ["", f"진짜 영상 {ar.get('clips')}개 중 'AI 같아요'로 잘못 알린 비율: {pct(ar.get('over_ai'))}, 'AI 의심' 이상: {pct(ar.get('over_sus'))}."]
        hr = fam.get("hard_real")
        if hr:
            out += ["", f"헷갈리기 쉬운 진짜 영상 {hr.get('clips')}개 중 'AI 같아요'로 잘못 알린 비율: {pct(hr.get('over_ai'))}, 'AI 의심' 이상: {pct(hr.get('over_sus'))}."]
    ho = (r.get("big") or {}).get("holdout_new") or {}
    if ho:
        out += ["", "## 처음 보는 생성기(학습에 한 번도 안 쓴 폴더)", "", "| 폴더 | 정답 | 시험 영상 수 | 'AI 같아요' | 'AI 의심' 이상 |", "|---|---|---|---|---|"]
        for k, h in sorted(ho.items()):
            out.append(f"| {k.replace('v:', '')} | {'AI' if h.get('label') == 'ai' else '진짜'} | {h.get('clips')} | {pct(h.get('over_ai'))} | {pct(h.get('over_sus'))} |")
    out += ["", "AUC는 1에 가까울수록 AI와 진짜를 잘 가르는 거예요. 어떤 방법도 100% 맞히지는 못해서, 앱은 '진짜예요'라고 말하지 않아요."]
    print("\n".join(out))


if __name__ == "__main__":
    main()
