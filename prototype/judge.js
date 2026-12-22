// judge.js
// 파일 기록 검사 결과(detect.js)와 Claude의 장면 분석 결과를 합쳐서 최종 판정을 만들어요.
// 원칙: 확실한 건 확실하게, 애매하면 애매하다고, "진짜예요"라고는 절대 말하지 않기.
// 브라우저와 Node(테스트) 양쪽에서 돌아가요.

export const LEVELS = {
  ai: { tone: 'red', title: 'AI로 만든 기록이 있어요' },
  partial: { tone: 'red', title: '일부를 AI로 만들거나 고친 기록이 있어요' },
  sus: { tone: 'amber', title: 'AI로 만든 흔적이 보여요' },
  none: { tone: 'grey', title: 'AI 흔적을 찾지 못했어요' },
};

export const SCAM_LABELS = {
  invest: '투자나 주식·코인을 권해요',
  money: '돈을 보내라고 해요',
  app: '앱을 깔라고 해요',
  link: '링크를 누르라고 해요',
  contact: '전화나 카톡으로 연락하라고 해요',
  celebrity: '유명인이 추천하는 것처럼 꾸몄어요',
  urgent: '"오늘만", "선착순"처럼 재촉해요',
  gov: '정부·기관 지원금을 내세워요',
  prize: '당첨·경품을 내세워요',
  loan: '대출을 권해요',
  personal: '개인정보를 달라고 해요',
};

// 돈이 바로 빠져나갈 수 있는 신호는 '위험', 나머지는 '주의'
const HARD_FLAGS = ['invest', 'money', 'app', 'link', 'loan', 'personal'];

// 장면 점수 구간: 막대 색과 글자에 같이 써요.
export function band(score) {
  if (score === null || score === undefined) return { key: 'na', label: '확인 못 함' };
  if (score >= 65) return { key: 'hi', label: '높음' };
  if (score >= 40) return { key: 'mid', label: '중간' };
  return { key: 'lo', label: '낮음' };
}

export function fmtTime(t) {
  const s = Math.max(0, Math.round(Number(t) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// ---------- Claude에게 보낼 요청문 ----------

export function buildPrompt({ kind, duration = 0, times = [], tiles = 0, meta }) {
  const video = kind === 'video';
  const metaLines = meta && meta.items && meta.items.length
    ? meta.items.map(i => '- ' + i.text).join('\n')
    : '- 확인하지 못했어요.';
  const imgDesc = video
    ? `첨부한 이미지 ${times.length}장은 길이 ${fmtTime(duration)}인 영상에서 일정한 간격으로 뽑은 장면이에요. 순서대로 ${times.map((t, i) => `${i + 1}번 ${fmtTime(t)}`).join(', ')}.`
    : tiles
      ? `첨부한 이미지 1번은 사진 전체이고, 2~${tiles + 1}번은 같은 사진을 네 조각으로 나눠 크게 확대한 것이에요(왼쪽 위, 오른쪽 위, 왼쪽 아래, 오른쪽 아래 순서).`
      : '첨부한 이미지 1장은 사진 전체예요.';
  const framesSpec = video
    ? `"frames": [{"n": 장면 번호, "score": 0부터 100 사이 정수, "sign": "그 장면에서 눈에 띈 점 한 문장, 없으면 빈 문자열"}] 를 1번부터 ${times.length}번까지 모두`
    : '"frames": []';

  return `너는 부모님 세대(60~80대)가 휴대폰에서 본 사진·영상을 살펴 주는 도우미야. 두 가지를 판단해.
(가) AI로 만들었거나 AI로 고친 흔적이 있는지
(나) 돈이나 개인정보를 노리는 내용인지

[자료]
${imgDesc}
파일 안 기록을 앱이 직접 검사한 결과:
${metaLines}

[살펴볼 것]
1. AI 흔적: 손가락·치아·귀·안경 모양 이상, 글자·간판·로고가 뭉개지거나 말이 안 되는 글자, 그림자와 빛 방향이 맞지 않음, 배경이 휘거나 녹아내림, 지나치게 매끈한 피부나 플라스틱 같은 질감, 머리카락·옷 경계가 번짐, 물리적으로 말이 안 되는 모습${video ? ', 장면 사이에 얼굴·옷·물건·글자가 바뀜, 얼굴만 따로 붙인 듯한 경계나 떨림' : ''}.
2. 실제 촬영으로 보이는 근거: 자연스러운 노이즈와 흔들림, 정확한 글자와 상표, 일관된 그림자${video ? ', 장면 사이의 일관성' : ''}.
3. 화면 글자: 자막, 광고 문구, 전화번호, 링크, QR코드, 계좌번호, 카톡 아이디를 읽고 돈을 노리는 신호를 찾아. 예: 투자·주식·코인·리딩방 권유, 원금 보장이나 고수익 약속, 송금·입금 요구, 상품권, 앱 설치나 링크 클릭 유도, 전화·카톡 친구 추가 유도, 정부 지원금·대출, 당첨·경품, "오늘만"·"선착순" 같은 재촉, 유명인·대통령·연예인이 추천하는 것처럼 꾸밈.

[원칙]
- 요즘 AI 사진과 영상은 눈으로 판별하기 어려워. 뚜렷한 흔적이 없으면 점수를 낮게 주고 확신도 낮게 표시해. 과장하지 마.
- 압축이나 화면 녹화 때문에 생긴 뭉개짐, 화면 테두리, 메신저 화면 자체를 AI 흔적으로 착각하지 마.
- 얼굴만 보고 그 사람이 누구인지 추측하지 마. 이름은 화면 글자에 나온 것만 써.
- "진짜다", "안전하다"라고 단정하지 마.
- 모든 설명은 부모님이 바로 이해할 쉬운 존댓말(~해요)로, 한 문장씩 짧게 써.

[답 형식]
아래 키를 가진 JSON 객체 하나만 답해. 다른 글은 쓰지 마.
- ${framesSpec}
- "ai_score": 0부터 100 사이 정수. 전체적으로 AI로 만들었거나 합성했을 가능성
- "confidence": "low", "medium", "high" 중 하나
- "ai_signs": AI로 보이는 이유 문장 배열, 최대 4개
- "real_signs": 실제 촬영으로 보이는 이유 문장 배열, 최대 3개
- "text_seen": 화면에서 읽은 중요한 글자 요약, 없으면 빈 문자열
- "scam": {"level": "none", "caution", "danger" 중 하나, "flags": ${Object.keys(SCAM_LABELS).map(k => `"${k}"`).join(', ')} 중 해당하는 것의 배열, "reasons": 부모님께 보여 줄 짧은 설명 배열, 최대 3개}
- "summary": 부모님께 드리는 두 문장 이내 요약`;
}

// ---------- Claude 답 정리 ----------

export function normalizeAI(raw, n) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clamp = x => {
    if (x === null || x === undefined || x === '') return null;
    const v = Math.round(Number(x));
    return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
  };
  const strs = (a, k, len = 90) =>
    (Array.isArray(a) ? a : []).map(x => String(x ?? '').trim()).filter(Boolean).slice(0, k).map(s => s.slice(0, len));
  const list = Array.isArray(raw.frames) ? raw.frames : [];
  const frames = [];
  for (let i = 0; i < n; i++) {
    const f = list.find(x => x && Number(x.n) === i + 1) ?? list[i] ?? {};
    frames.push({ score: clamp(f.score), sign: String(f.sign ?? '').trim().slice(0, 90) });
  }
  let score = clamp(raw.ai_score);
  if (score === null) {
    const s = frames.map(f => f.score).filter(v => v !== null);
    score = s.length ? Math.max(...s) : 0;
  }
  const confidence = ['low', 'medium', 'high'].includes(raw.confidence) ? raw.confidence : 'low';
  const sc = raw.scam && typeof raw.scam === 'object' ? raw.scam : {};
  const flags = strs(sc.flags, 11, 20).filter(f => Object.prototype.hasOwnProperty.call(SCAM_LABELS, f));
  const level = ['none', 'caution', 'danger'].includes(sc.level) ? sc.level : flags.length ? 'caution' : 'none';
  return {
    frames,
    ai_score: score,
    confidence,
    ai_signs: strs(raw.ai_signs, 4),
    real_signs: strs(raw.real_signs, 3),
    text_seen: String(raw.text_seen ?? '').trim().slice(0, 300),
    scam: { level, flags, reasons: strs(sc.reasons, 3) },
    summary: String(raw.summary ?? '').trim().slice(0, 240),
  };
}

// ---------- 최종 판정 ----------

export function combine({ meta, ai, aiNote = '', kind = 'image', duration = 0, times = [], name = '' }) {
  const m = meta || { level: 'none', items: [], tools: [] };
  const items = m.items || [];

  let level = 'none';
  if (m.level === 'ai' || m.level === 'partial') level = m.level; // 파일 기록이 가장 확실해요
  else if (m.level === 'sus' || (ai && ai.ai_score >= 60)) level = 'sus';

  let sub;
  if (level === 'ai' || level === 'partial') {
    sub = items.find(i => i.tone === 'red')?.text || '파일 안에 남은 기록으로 확인했어요.';
  } else if (level === 'sus') {
    sub = (ai && ai.ai_score >= 60 && ai.ai_signs[0]) || items.find(i => i.tone === 'amber')?.text || 'AI가 자주 틀리는 부분이 보여요.';
  } else if (!ai) {
    sub = '장면 분석을 하지 못해서, AI로 만들었는지는 판단하기 어려워요.';
  } else if (ai.ai_score >= 40) {
    sub = '조금 이상한 점은 있지만 AI라고 하기엔 부족해요. 진짜라는 뜻은 아니에요.';
  } else {
    sub = '진짜라는 뜻은 아니에요. 요즘 AI는 흔적 없이도 만들 수 있어요.';
  }

  let scam = null;
  if (ai && (ai.scam.level !== 'none' || ai.scam.flags.length)) {
    const danger = ai.scam.level === 'danger' || ai.scam.flags.some(f => HARD_FLAGS.includes(f));
    const reasons = ai.scam.reasons.length ? ai.scam.reasons : ai.scam.flags.map(f => SCAM_LABELS[f]);
    scam = { level: danger ? 'danger' : 'caution', reasons };
  }

  const frames = kind === 'video'
    ? times.map((t, i) => ({ t, score: ai?.frames?.[i]?.score ?? null, sign: ai?.frames?.[i]?.sign ?? '' }))
    : [];

  return {
    v: 1,
    level,
    tone: LEVELS[level].tone,
    title: level === 'none' && !ai ? '파일 기록에는 AI 흔적이 없어요' : LEVELS[level].title,
    sub,
    scam,
    kind,
    duration,
    name: String(name || '').slice(0, 80),
    frames,
    meta: { items, tools: m.tools || [] },
    ai: ai ? {
      ai_score: ai.ai_score,
      confidence: ai.confidence,
      ai_signs: ai.ai_signs,
      real_signs: ai.real_signs,
      text_seen: ai.text_seen,
      summary: ai.summary,
    } : null,
    aiNote,
  };
}

// ---------- 가족에게 보낼 글, 소리로 읽을 글 ----------

export function shareText(r) {
  const L = ['[진짜일까 검사 결과]'];
  if (r.name) L.push('파일: ' + r.name);
  L.push('결과: ' + r.title);
  L.push(r.sub);
  if (r.scam) {
    L.push('', r.scam.level === 'danger' ? '[주의] 돈 얘기가 나와요. 조심하세요.' : '[주의] 조심할 내용이 있어요.');
    r.scam.reasons.forEach(x => L.push('- ' + x));
  }
  if (r.frames.some(f => f.score !== null)) {
    L.push('', '장면별 AI 흔적: ' + r.frames.map(f => `${fmtTime(f.t)} ${band(f.score).label}`).join(', '));
  }
  if (r.ai?.summary) L.push('', r.ai.summary);
  L.push('', 'AI 판별은 100% 정확하지 않아요. 돈을 보내기 전에는 꼭 가족과 상의하세요.');
  return L.join('\n');
}

export function speechText(r) {
  let s = `${r.title}. ${r.sub}`;
  if (r.scam) {
    s += ` ${r.scam.level === 'danger' ? '돈 얘기가 나와요. 조심하세요.' : '조심할 내용이 있어요.'} ${r.scam.reasons.join('. ')}. 돈을 보내거나 앱을 깔기 전에 꼭 가족에게 먼저 물어보세요.`;
  }
  if (r.ai?.summary) s += ` ${r.ai.summary}`;
  return s.replace(/\s+/g, ' ').slice(0, 1900);
}
