-- 진짜일까 익명 학습 참여 자료. 사진·IP·기기 정보는 저장하지 않아요.
CREATE TABLE IF NOT EXISTS contributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,          -- 받은 날(YYYY-MM-DD)만, 시각은 저장하지 않아요
  install TEXT NOT NULL,      -- 앱이 처음 켤 때 만든 무작위 번호(사람과 연결되지 않아요)
  model TEXT NOT NULL,        -- 요약값을 만든 백본 이름
  src TEXT NOT NULL,          -- user / meta / platform / camera
  y INTEGER NOT NULL,         -- 1 = AI로 만든 것
  q TEXT NOT NULL,            -- 요약값(8비트, base64)
  s REAL NOT NULL             -- 요약값 배율
);
CREATE INDEX IF NOT EXISTS contributions_day ON contributions(day);

-- 하루 상한 세기(기기별, IP 해시별)
CREATE TABLE IF NOT EXISTS quota (
  key TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  n INTEGER NOT NULL
);
