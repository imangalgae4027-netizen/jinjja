"""진짜일까 무료 학습 파이프라인.

폰 안에서 도는 AI 판별 모델을 만들고, 매주 스스로 다시 학습시켜 배포해요.
  - prep: 사진 다듬기 (앱의 src/core/prep.ts, 안드로이드·아이폰 코드와 같은 순서)
  - backbones: 큰 AI 모델(백본)을 ONNX 파일로 내보내기
  - embed: 사진 → 요약값(임베딩)
  - data: 공개 데이터셋·내 폴더·익명 기여 자료 읽기
  - train: 판정 머리 학습, 확신 보정, 기준값, 기준 예시
  - pack: head.json, manifest.json 만들기
  - contrib: 익명 학습 참여 서버에서 자료 받기
"""

FORMAT = 1
