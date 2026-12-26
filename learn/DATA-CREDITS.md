# 학습 자료 출처와 라이선스

진짜일까의 AI 판별 모델이 배운 공개 자료예요. 2026-12-26부터 사진 판정은 **상업적으로 써도 되는 자료**로만 배워요.
사진·영상 자체는 다시 나눠 주지 않아요(학습할 때 받아서 요약값만 만들고 버려요).

## 사진: AI로 만든 사진

| 자료 | 라이선스 | 들어 있는 것 | 표시할 저작자 |
|---|---|---|---|
| [Rapidata/Imagen4_t2i_human_preference](https://huggingface.co/datasets/Rapidata/Imagen4_t2i_human_preference) | CDLA-Permissive-2.0 | Imagen 4 Ultra와 GPT-4o·Imagen 3·DALL-E 3·Midjourney 5.2·Ideogram·Recraft·HiDream 등 | Rapidata |
| [Rapidata/Seedream-3_t2i_human_preference](https://huggingface.co/datasets/Rapidata/Seedream-3_t2i_human_preference) | CDLA-Permissive-2.0 | Seedream 3와 비교 생성기 | Rapidata |
| [bitmind/nano-banana](https://huggingface.co/datasets/bitmind/nano-banana) | MIT | Gemini 2.5 Flash Image(나노 바나나) | BitMind (MIT 저작권 표시 유지) |
| [Photoroom/midjourney-v6-recap](https://huggingface.co/datasets/Photoroom/midjourney-v6-recap) | MIT | Midjourney v6 | Photoroom (MIT 저작권 표시 유지) |
| [OwensLab/CommunityForensics](https://huggingface.co/datasets/OwensLab/CommunityForensics) | CC BY 4.0 | GAN·확산 모델 등 수천 개 생성기(Manual·Systematic) | Jeongsoo Park, Andrew Owens, "Community Forensics: Using Thousands of Generators to Train Fake Image Detectors", CVPR 2025 |

빼는 생성기: 생성기·서비스 약관 때문에 Grok/Aurora(xAI), FLUX API·FLUX-dev(Black Forest Labs), Luma, MiniMax(Hailuo), Hunyuan 사진은 쓰지 않아요.
선정적이라고 표시된 사진(`nsfw_flag`)도 빼요.

## 사진: 진짜 사진

| 자료 | 라이선스 | 들어 있는 것 | 표시할 저작자 |
|---|---|---|---|
| [madebyollin/megalith-10m](https://huggingface.co/datasets/madebyollin/megalith-10m) | 목록 MIT · 사진 CC0·퍼블릭 도메인·"알려진 저작권 제한 없음"·미국 정부 저작물 | Flickr 사진 | 목록: Ollin Boer Bohan |
| [Spawning/PD12M](https://huggingface.co/datasets/Spawning/PD12M) | CDLA-Permissive-2.0 · 사진 퍼블릭 도메인·CC0 | 위키미디어 공용·iNaturalist 사진만 | Spawning (Source.Plus) |
| [Open Images V7](https://storage.googleapis.com/openimages/web/index.html) 검증 사진 | 사진 CC BY 2.0(각 Flickr 작가) · 목록 CC BY 4.0(Google) | 사람이 나오는 요즘 사진 등 | 각 사진의 작가: 학습에 쓴 사진 번호·작가·원래 페이지 목록을 공개해요([2026.12.26.1017 모델](reports/credits-openimages-2026.12.26.1017.csv), 다음 모델부터는 릴리스의 `credits-openimages.csv`) |

## 영상

[nakas/gpttrace-video-v1](https://huggingface.co/datasets/nakas/gpttrace-video-v1)의 폴더마다 라이선스가 달라요. 안내문 표에서 학습에 써도 된다고 한 폴더만 쓰고,
약관 때문에 빠진 폴더(no-licence-drop)는 학습·시험 모두 쓰지 않아요. 평가 전용 폴더는 시험에만 써요. 영상 생성 모델을 만드는 데 쓰지 않아요(판별에만 써요).

## 더 이상 쓰지 않는 자료

- [ComplexDataLab/OpenFake](https://huggingface.co/datasets/ComplexDataLab/OpenFake) (CC BY-NC 4.0, 비상업): 2026-12-25 모델까지 사진 판정에 썼어요. 2026-12-26부터 위 자료로 바꿨어요.

## 알아 두세요

- 라이선스는 각 자료를 올린 곳이 밝힌 내용이에요. AI 생성기로 만든 사진은 생성기 회사 약관도 함께 적용될 수 있어요(대부분 "결과물로 경쟁 생성 모델을 만들지 말 것"이고, 판별 모델은 생성 모델이 아니에요).
- 사업을 시작하기 전에 전문가(창업 지원 프로그램의 법률 자문 등)에게 한 번 확인받는 것을 권해요.
