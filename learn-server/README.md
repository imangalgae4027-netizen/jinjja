# learn-server — 익명 학습 참여 서버 (Cloudflare 무료 등급)

앱에서 '모두와 함께 배우기(익명)'를 켠 사람만 자료를 보내요.

## 받는 것과 저장하지 않는 것

- 받는 것: 폰 안 AI 모델이 만든 **요약값**(숫자 768개를 8비트로 줄인 것), 정답(AI/진짜), 출처(사용자 답·파일 기록·플랫폼 표시·카메라 기록), 앱이 만든 무작위 기기 번호.
- 저장하지 않는 것: 사진, IP 주소, 기기 정보, 계정, 정확한 시각(날짜만).
- IP는 하루마다 바뀌는 소금을 섞어 해시한 값으로 '하루 상한'에만 써요.
- 180일 지난 자료는 매일 자동으로 지워요.
- 하루 상한: 기기마다 200개, 같은 IP는 1,000개.

## 올리기

```bash
cd learn-server
npx wrangler login
npx wrangler d1 create jinjja-learn                 # 나온 database_id를 wrangler.toml에 붙여 넣기
npx wrangler d1 execute jinjja-learn --remote --file=schema.sql
npx wrangler secret put EXPORT_TOKEN                # 긴 무작위 글자. GitHub Secrets의 LEARN_EXPORT_TOKEN과 같게
npx wrangler secret put SALT                        # 아무 긴 무작위 글자
npx wrangler deploy                                 # https://jinjja-learn.<계정>.workers.dev
```

그다음 앱 `eas.json`의 `EXPO_PUBLIC_LEARN_URL`, GitHub 저장소 Variables의 `LEARN_URL`에 이 주소를 넣어요.

## 무료 한도

Workers 무료 등급은 하루 요청 10만 번, D1 무료 등급은 하루 쓰기 10만 줄·저장 5GB예요. 2026년 9월부터는 한도를 넘으면 그날은 쿼리가 실패하고 요금은 붙지 않아요. 앱은 실패하면 나중에 다시 보내요.

## 시험

```bash
npm test   # 노드에 들어 있는 SQLite로 같은 SQL을 돌려요
```
