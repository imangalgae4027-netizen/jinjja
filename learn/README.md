# learn — 무료 학습 파이프라인

GitHub Actions(공개 저장소면 무료)에서 돌아요. 직접 돌릴 때는 무료 Google Colab이나 Kaggle 노트북에서도 돼요.

## 하는 일

1. **백본 내보내기** (`export`): Hugging Face의 DINOv2-small(Apache-2.0)과 CLIP ViT-B/32(MIT)를 ONNX로 바꾸고 8비트로 줄여요. 줄인 모델이 원래 모델과 충분히 같을 때(코사인 0.98 이상)만 줄인 걸 써요.
2. **요약값 만들기** (`embed`): `datasets.json`의 자료를 한 번만 내려받아 후보 백본 모두에 넣어요. 학습용 자료의 절반은 메신저처럼 줄이고 JPEG로 다시 압축해서 넣어요(폰에서 보는 사진과 비슷하게).
3. **판정 머리 학습** (`train`): 로지스틱 회귀(뉴턴 방법) → 확신 보정(온도) → 알림 기준값.
   - 기준값은 진짜 사진을 잘못 부르는 비율로 정해요: 주황 10%, 알림 2%.
   - 폰 안 학습 때 함께 복습할 기준 예시 200개(종류별로 고루)를 골라 head.json에 넣어요.
4. **고르기** (`select`): 시험 점수(AUC)가 높은 백본을 골라요. 같으면 작은 쪽.
5. **배포 관문** (`publish`): 지금 배포된 모델과 **같은 시험 자료**로 비교해서, 나빠지면 배포하지 않아요.
6. **익명 기여 받기** (`contrib`): learn-server에서 요약값을 받아 학습에만 섞어요(무게 절반, 시험에는 안 씀).

## 자료 넣기 (`datasets.json`)

- `type: "hf"`: Hugging Face 데이터셋. 크게 학습(`datasets-big.json`)의 사진은 **상업적으로 써도 되는 자료**만 써요(출처: [DATA-CREDITS.md](DATA-CREDITS.md)).
  - 예전 기본이던 OpenFake(CC-BY-NC-4.0, 비상업)는 2026-12-26에 껐어요(`disabled`).
  - 더 쓸 수 있는 칸: `label_const`(모두 AI/모두 진짜), `only`(한쪽만), `url`(사진 주소 칸), `pairs`(한 줄에 사진 여러 장), `exclude_groups`/`include_groups`(생성기·출처 고르기), `files`(Parquet 무늬: 몇 줄씩 흘려 읽어 메모리를 아껴요), `sample_every`, `drop`, `max_pixels`. 자세한 설명은 `jinjja_learn/data.py`의 `iter_hf`에 있어요.
- `type: "csv_urls"`: 사진 목록(CSV)과 사진 주소 틀(예: Open Images 검증 사진).
- 자료가 실제로 읽히는지는 Actions → '상업용 학습 자료 찾기' → check를 켜고 돌리면 자료마다 16장씩 받아 봐요.
  - 로그인이 필요한 데이터셋은 저장소 Secrets에 `HF_TOKEN`을 넣어요.
  - 아주 큰 데이터셋(OpenFake는 약 3TB)을 다 받지 않아요. 파일 조각을 무작위로 골라 조각마다 조금씩(`per_shard`, 기본은 목표의 1/8) 읽어서 여러 생성기가 고루 섞이게 해요.
  - 큰 섞기 버퍼는 쓰지 않아요. 큰 사진이 많으면 버퍼가 2GB를 넘어 `offset overflow` 오류가 났어요.
  - `id`에 사진마다 다른 값이 든 칸(예: `image_sha256`)을 적으면, 같은 사진은 언제나 같은 묶음(학습·확인·시험)에 들어가요.
- `type: "folder"`: 직접 모은 사진. `data/mine/ai/<종류>/*.jpg`, `data/mine/real/<종류>/*.jpg`
  - 영상은 장면을 캡처해서 사진으로 넣어 주세요.
  - 저장소가 공개라서, 남의 얼굴이 나온 사진은 올리지 마세요. 이럴 때는 Colab에서 직접 돌리세요.

## 직접 돌려 보기

```bash
pip install torch --index-url https://download.pytorch.org/whl/cpu
pip install -r requirements-export.txt -r requirements.txt
python -m jinjja_learn.cli export --names dinov2-small --out work/backbones
python -m jinjja_learn.cli embed --backbone work/backbones/dinov2-small.json --sources datasets.json --out work/embeds/dinov2-small.npz
python -m jinjja_learn.cli train --embeds work/embeds/dinov2-small.npz --backbone work/backbones/dinov2-small.json --out work/heads/dinov2-small
cat work/heads/dinov2-small/report.json   # AUC, 알림 오경보율, 종류별 결과
```

## 시험

```bash
python -m unittest discover -s tests -v
```
작은 시험용 백본(ONNX)과 합성 사진으로 요약값 → 학습 → 고르기 → 배포 관문 → 매달 재학습까지 끝까지 돌려요.
`tests/golden/`에 만든 파일로 앱 테스트가 사진 다듬기와 확률 계산이 파이썬과 같은지 확인해요.
