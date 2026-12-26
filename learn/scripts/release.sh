#!/usr/bin/env bash
# 새 모델을 GitHub 릴리스에 올려요. (GitHub Actions 안에서 GH_TOKEN으로 돌아요)
#  - 백본(큰 모델)이 바뀌었으면 'backbone-…' 사전 릴리스에 올려요. 사전 릴리스라 'latest'가 되지 않아요.
#  - 판정 머리와 안내서는 'model-…' 릴리스로 올리고 latest로 표시해요.
#    앱은 https://github.com/<주인>/<저장소>/releases/latest/download/manifest.json 을 읽어요.
set -euo pipefail
D=${1:-dist}
J() { python3 -c "import json,sys;d=json.load(open('$D/decision.json'));v=d$1;print('' if v is None else (str(v).lower() if isinstance(v,bool) else v))"; }

if [ "$(J "['publish']")" != "true" ]; then
  echo "배포하지 않아요: $(J "['reason']")"
  exit 0
fi
VER=$(J "['version']")
MTAG=$(J "['model_tag']")
BTAG=$(J "['backbone_tag']")
if [ "$(J "['backbone_changed']")" = "true" ]; then
  BPATH=$(J "['backbone_path']")
  gh release view "$BTAG" >/dev/null 2>&1 || gh release create "$BTAG" --prerelease --title "백본 $BTAG" \
    --notes "폰에서 도는 AI 모델 본체(ONNX)예요. 앱은 manifest.json을 보고 이 파일을 받아요."
  gh release upload "$BTAG" "$BPATH" --clobber
fi
NOTES="$(J "['reason']") / $(python3 -c "import json;n=json.load(open('$D/decision.json'))['new'];print(f\"AUC {n['auc']}, 알림 오경보 {n['fpr_ai']}, 잡아냄 {n['tpr_ai']}, 시험 {n['n_test']}장\")")"
EXTRA=""; [ -f "$D/blocks.npz" ] && EXTRA="$D/blocks.npz"  # 보는 방식 값(다음 학습이 같은 방식으로 비교해요)
[ -f "$D/report-card.md" ] && EXTRA="$EXTRA $D/report-card.md"  # 성적표(사업계획서·발표용 표)
[ -f "$D/credits-openimages.csv" ] && EXTRA="$EXTRA $D/credits-openimages.csv"  # Open Images 작가 표시(CC BY 2.0)
gh release create "$MTAG" "$D/manifest.json" "$D/head.json" "$D/report.json" $EXTRA --title "AI 판별 모델 $VER" --notes "$NOTES" --latest
echo "배포했어요: $MTAG"
