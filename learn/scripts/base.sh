#!/usr/bin/env bash
# 지금 배포된 모델(안내서·판정 머리·보고서·보는 방식 값)과 '바탕 백본'을 받아요. (GitHub Actions 안에서 GH_TOKEN으로)
#  - 지금 백본이 중간 층을 쓰는 폰용 백본이면, 보고서(report.json)의 backbone.from이 바탕 백본이에요.
#    시험용 여러 층 백본과 새 폰용 백본은 늘 바탕 백본으로 만들어요.
#  - 결과: current/{manifest,head,report}.json, (있으면) current/blocks.npz, work/base.path(바탕 백본 파일 경로)
set -euo pipefail
mkdir -p current work/basedl
gh release download --pattern manifest.json --pattern head.json --pattern report.json --dir current --clobber
gh release download --pattern blocks.npz --dir current --clobber 2>/dev/null || echo "보는 방식 값(blocks.npz)은 없어요(지금 백본이 바탕 백본이면 괜찮아요)."
CUR=$(python3 -c "import json;print(json.load(open('current/manifest.json'))['backbone']['id'])")
FROM=$(python3 -c "import json;print((json.load(open('current/report.json')).get('backbone') or {}).get('from') or '')" 2>/dev/null || true)
if [ -n "$FROM" ] && [ "$FROM" != "$CUR" ]; then
  TAG="backbone-${FROM/@/-}"
  echo "지금 백본 $CUR 의 바탕 백본: $FROM ($TAG)"
  gh release download "$TAG" --pattern '*.onnx' --dir work/basedl --clobber
else
  URL=$(python3 -c "import json;print(json.load(open('current/manifest.json'))['backbone']['url'])")
  curl -fsSL --retry 3 "$URL" -o "work/basedl/${URL##*/}"
fi
B=$(ls work/basedl/*.onnx | head -1)
echo "$B" > work/base.path
ls -la "$B"
