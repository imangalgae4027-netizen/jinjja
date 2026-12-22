# (쓰지 않음) 유료 분석 서버

예전 구조에서 쓰던 서버예요. 장면 사진을 Claude와 탐지 엔진(Sightengine, Hive)으로 보내 분석해요. **API 요금이 들어서 지금 앱은 이 서버를 쓰지 않아요.** 나중에 돈을 써서 정확도를 더 높이고 싶을 때 참고용으로 남겨 뒀어요.

```bash
npm install
cp .env.example .env   # ANTHROPIC_API_KEY 등
npm start
npm test               # 시험 15개 (진짜 API를 부르지 않아요)
```
