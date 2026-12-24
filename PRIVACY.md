# 진짜일까 개인정보 처리방침 (Privacy Policy)

- 시행일: 2026년 12월 23일
- 만든 사람(개발자): 여기에-개발자-이름
- 문의: 여기에-이메일

진짜일까는 사진·영상이 AI로 만든 것인지 살펴보는 앱이에요. **사진·영상·화면 분석은 모두 휴대폰 안에서 하고, 사진·영상·화면을 휴대폰 밖으로 보내지 않아요.** 계정, 광고, 위치 기능은 없어요.

## 1. 휴대폰 안에서만 쓰는 정보

| 정보 | 어디에 쓰나요 | 얼마나 남나요 |
|---|---|---|
| 고른 사진·영상, 다른 앱에서 공유한 파일 | AI로 만든 것인지 판별, 파일 속 'AI로 만들었다'는 기록(C2PA 등) 확인 | 앱이 따로 모아 두지 않아요. 분석하면서 생긴 임시 파일은 휴대폰이 정리해요. |
| 화면 (안드로이드에서 '항상 살펴보기'를 켠 동안, 접근성 기능 사용) | 1~2초마다 화면을 한 장 보고, 새 영상이 뜨면 사진·영상이 있는 부분만 AI 판별(한 영상에서 장면 몇 개). 화면 구석 표시와 알림에 결과를 보여 줌. 새 영상마다(6초에 한 번까지) 화면 글자 읽기: 플랫폼 AI 표시, AI 생성기 워터마크, 돈 얘기 | 화면을 녹화하거나 저장하지 않고, 본 화면은 바로 버려요(글자를 읽을 때만 같은 앱의 AI 엔진에 넘기려고 앱 전용 임시 파일에 잠깐 썼다가 읽자마자 지워요). 알림을 띄운 장면만 작은 미리보기 그림으로 알림 기록에 남고, 14일(최근 50개)까지만 남아요. '알림 기록 지우기'로 바로 지울 수 있어요. |
| 화면·사진 속 글자 | 'AI 정보' 같은 플랫폼 표시, 투자·송금 권유 같은 문구 찾기 | 저장하지 않아요. |
| 지금 앞에 떠 있는 앱 이름 (안드로이드 접근성 기능) | 홈 화면·설정·이 앱에서는 쉬기, 알림에 앱 이름 보여 주기 | 알림 기록에만 앱 이름이 남고, 밖으로 보내지 않아요. |
| 스스로 배운 것 (숫자 요약값과 정답) | 이 휴대폰의 판별을 더 정확하게 | '이 폰에서 배운 것 지우기'로 지울 수 있어요. |
| 앱이 갑자기 꺼진 기록 (오류 내용, 기기 종류, 안드로이드 버전, 꺼진 이유, 꺼질 때 쓰던 메모리 양, 안드로이드 12부터는 꺼진 위치인 프로그램 함수 이름) | 다음에 앱을 켰을 때 '지난번에 갑자기 꺼진 적이 있어요'로 알려 주기, AI 엔진이 같은 일로 또 꺼지지 않게 다른 계산 방식 고르기 | 사진·화면은 들어가지 않아요. 사용자가 '원인 보내기'를 직접 눌러 공유할 때만 밖으로 나가고, 그 밖에는 휴대폰 안에만 있어요. |

앱을 지우면 휴대폰 안의 자료도 모두 지워져요.

## 2. 휴대폰 밖으로 나가는 정보

### 2-1. AI 모델 받기 (모든 사용자)
판별 모델과 새 버전을 GitHub(github.com)에서 받아요. 파일을 받을 때 GitHub가 접속 기록(IP 주소 등)을 [GitHub 개인정보 처리방침](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement)에 따라 처리할 수 있어요. 이때 앱은 사진이나 개인정보를 보내지 않아요.

### 2-2. 글자 읽기 도구의 진단 정보 (안드로이드)
안드로이드에서 글자를 읽는 Google ML Kit은 글자와 화면을 휴대폰 안에서 처리해요. 다만 기능이 잘 돌아가는지 보려고 기기 종류, 운영체제 버전, 앱 버전, 처리 시간, 오류 코드, 설치마다 만든 식별값 같은 진단 정보를 Google에 보낼 수 있어요([Google 안내](https://developers.google.com/ml-kit/android-data-disclosure)). 전송은 암호화(HTTPS)돼요. 아이폰은 애플 기기 안의 글자 인식을 써요.

### 2-3. 모두와 함께 배우기 (켠 사람만, 처음에는 꺼져 있어요)
켜면 아래만 보내요.

- **요약값**: 사진이나 장면을 숫자 768개로 바꾼 값이에요. 이 값으로는 원래 사진을 볼 수 없어요.
- **정답**: AI로 만든 것인지 아닌지, 그리고 정답을 어떻게 알았는지(직접 알려 주심, 파일 기록, 플랫폼 표시, 카메라 기록)
- **모델 이름과 받은 날짜**
- **무작위 번호**: 앱이 처음 켜질 때 만든 번호예요. 같은 자료가 여러 번 들어가는 것을 막고, 하루에 보내는 양을 제한하는 데만 써요.

보내지 않는 것: 사진·영상·화면, 이름, 전화번호, 위치, 연락처, 계정 정보.

- **받는 곳**: Cloudflare(클라우드플레어)의 서버
- **IP 주소**: 저장하지 않아요. 하루 보내는 양을 제한하려고, 매일 바뀌는 값을 섞어 알아볼 수 없게 바꾼 값(해시)을 그날 하루만 써요.
- **쓰는 곳**: 매주 판별 모델을 다시 학습하는 데만 써요. 학습할 때 받아서 쓰고, 다른 곳에 따로 쌓아 두지 않아요. 학습 결과인 판별 모델은 누구나 받을 수 있게 공개돼요.
- **보관 기간**: 받은 날부터 180일이 지나면 자동으로 지워요.
- **끄기**: 앱에서 '모두와 함께 배우기'를 끄면 그 뒤로는 보내지 않아요.
- **지우기 요청**: 보낸 자료에는 무작위 번호만 있어서 누가 보낸 자료인지 알 수 없어요. 그래서 사람별로 골라 지우기 어렵고, 180일이 지나면 자동으로 지워져요.

## 3. 다른 곳에 주거나 팔지 않아요
개인정보를 팔거나, 광고에 쓰거나, 다른 회사에 넘기지 않아요. 위에 적은 GitHub, Google ML Kit, Cloudflare는 앱이 돌아가도록 파일을 전달하거나 처리하는 곳이에요.

## 4. 앱이 요청하는 권한

- **사진 고르기**: 검사할 사진·영상을 고를 때만 써요.
- **알림**: AI로 보이는 장면이나 돈 얘기가 보일 때 알려 드려요.
- **접근성 (안드로이드, 항상 살펴보기)**: 휴대폰 설정 → 접근성에서 직접 켜야 해요. 켜기 전에 앱에서 무엇을 보는지 알려 드리고 동의를 받아요. 이 기능으로 하는 일은 두 가지뿐이에요. ① 화면을 한 장씩 보기(사진·영상의 AI 흔적 판별) ② 지금 앞에 떠 있는 앱 이름 알기. 화면의 글자 구조를 읽거나, 다른 앱을 대신 누르거나 조작하는 기능은 신청하지 않았어요. 앱의 '끄기'나 휴대폰 설정에서 언제든 끌 수 있어요.

## 5. 어린이
어린이를 위해 만든 앱이 아니고, 어린이의 개인정보를 일부러 모으지 않아요.

## 6. 안전하게 지키기
밖으로 보내는 자료는 모두 암호화(HTTPS)해서 보내요. 서버에 모인 자료는 비밀 열쇠가 있어야만 꺼낼 수 있어요.

## 7. 바뀌면
이 방침이 바뀌면 이 페이지에 바뀐 날짜와 내용을 적어요.

## 8. 문의
여기에-이메일

---

## Privacy Policy (English summary)

- Effective: December 22, 2026 · Developer: 여기에-개발자-이름 · Contact: 여기에-이메일
- **On-device analysis.** Photos, videos and screen content are analyzed on the device and are never uploaded. There are no accounts, ads or location features.
- **Always-on screen check (Android, optional, uses the Accessibility API).** Only after the user reads an in-app disclosure and turns on the app's accessibility service in system settings, the app takes a screenshot every few seconds (usually 3), finds photo or video areas, and checks them for signs of AI generation on the device. Results are shown in a small on-screen badge and, for strong signals, a notification. Screenshots are processed on the device and discarded; nothing is recorded or uploaded. (For text reading, a screenshot is briefly written to a temporary file in the app's private storage so the app's own on-device AI engine process can read it, and is deleted right after.) The service also reads which app is in the foreground (to pause on the home screen, settings and this app, and to name the app in alerts). It does not read the screen's text structure (window content) and does not perform any actions or gestures in other apps. Small preview images of alerted scenes are kept on the device for up to 14 days (50 items) and can be deleted in the app. The user can turn the service off in the app or in system settings at any time.
- **Model downloads.** Model files are downloaded from GitHub, which may process connection data (such as IP addresses) under its own privacy statement.
- **Google ML Kit (Android).** Text recognition runs on the device; ML Kit may send diagnostic data (device model, OS and app version, latency, error codes, per-installation identifiers) to Google over HTTPS.
- **"Learn together" (optional, off by default).** If turned on, the app sends numeric summaries (768-number embeddings that cannot show the original photo), labels and their source, the model name, the date, and a random app-generated ID to a Cloudflare server. IP addresses are not stored; a salted daily hash is used only for that day's rate limit. Data is used only to retrain the public detection model, is not stored elsewhere, and is deleted automatically after 180 days. Because the data carries only a random ID, individual deletion requests cannot be matched; data expires after 180 days.
- **Crash diagnostics (on device).** If the app, the screen check or the on-device AI engine stops unexpectedly, the error text, device model, Android version, the system's exit reason, memory use at that moment and (Android 12+) the names of the program functions where it stopped are kept on the device so the app can show them next time and avoid the same failure. They contain no photos or screen content and leave the device only if the user taps "send cause" and shares them.
- **No selling or sharing** of personal data. Not directed to children. All transfers use HTTPS.
