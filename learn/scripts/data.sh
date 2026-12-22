#!/usr/bin/env bash
# 학습 자료(요약값·기여 자료)를 'learn-data' 사전 릴리스에 보관하고 꺼내요. 사진은 없어요.
#   bash scripts/data.sh get                       → work/embeds.npz, work/backbone.json, work/contrib.npz …
#   bash scripts/data.sh put-base <embeds.npz> <backbone.json>
#   bash scripts/data.sh put-contrib               → 배포했으면 '새 자료 수'를 0으로 돌려요
set -euo pipefail
TAG=learn-data
ensure() { gh release view "$TAG" >/dev/null 2>&1 || gh release create "$TAG" --prerelease --title "학습 자료(요약값)" --notes "매주 학습에 쓰는 요약값이에요. 사진은 없어요."; }

case "${1:-}" in
  get)
    mkdir -p work current
    gh release download "$TAG" --dir work --clobber || echo "아직 학습 자료가 없어요."
    gh release download --pattern manifest.json --pattern head.json --dir current --clobber || echo "아직 배포된 모델이 없어요."
    ;;
  put-base)
    ensure
    mkdir -p work/upload
    cp "$2" work/upload/embeds.npz
    cp "$3" work/upload/backbone.json
    gh release upload "$TAG" work/upload/embeds.npz work/upload/backbone.json --clobber
    ;;
  put-contrib)
    ensure
    [ -f work/contrib.npz ] || exit 0
    if [ -f dist/decision.json ] && python3 -c "import json,sys;sys.exit(0 if json.load(open('dist/decision.json'))['publish'] else 1)"; then
      python3 -c "import json;p='work/contrib.state.json';s=json.load(open(p));s['new_since_publish']=0;json.dump(s,open(p,'w'))"
    fi
    gh release upload "$TAG" work/contrib.npz work/contrib.state.json --clobber
    ;;
  *) echo "사용법: data.sh get | put-base <embeds> <backbone> | put-contrib"; exit 1 ;;
esac
