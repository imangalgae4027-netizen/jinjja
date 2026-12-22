// ensemble.js — 여러 판별 결과 합치기
// Claude의 장면 분석(0~100)과 AI 탐지 엔진 점수(0~1)를 장면마다 합쳐서 덜 틀리게 해요.
// - 엔진이 없으면 Claude 결과를 그대로 써요.
// - 엔진이 있으면 엔진 평균 65% + Claude 35% (가중치는 시험 자료로 다시 맞춰야 해요)
// - 엔진과 Claude가 크게 엇갈리면 확신을 '낮음'으로 내려요. 애매하면 애매하다고 말하기 위해서예요.
// - Hive 딥페이크 점수가 0.9 이상이면 얼굴 바꿔치기 흔적으로 보고 점수를 90 이상으로 올려요.

export const WEIGHTS = { engines: 0.65, claude: 0.35 };

export function ensemble(ai, engineFrames = [], { kind = 'image', weights = WEIGHTS } = {}) {
  const used = new Set();
  const perImage = engineFrames.map(f => {
    if (!f) return null;
    const vals = [];
    let deepfake = null;
    for (const [name, s] of Object.entries(f)) {
      if (s && Number.isFinite(s.ai)) { vals.push(s.ai); used.add(name); }
      if (s && Number.isFinite(s.deepfake)) deepfake = Math.max(deepfake ?? 0, s.deepfake);
    }
    if (!vals.length) return null;
    return { ai: Math.round((100 * vals.reduce((a, b) => a + b, 0)) / vals.length), deepfake };
  });
  if (!used.size) return { ...ai, engines: { used: [], score: null, deepfake: null } };

  const out = structuredClone(ai);
  if (kind === 'video') {
    out.frames = out.frames.map((f, i) => {
      const e = perImage[i];
      if (!e) return f;
      const claude = f.score ?? e.ai;
      return {
        score: Math.round(weights.engines * e.ai + weights.claude * claude),
        sign: f.sign || (e.ai >= 80 ? 'AI 탐지 엔진도 이 장면을 높게 봤어요.' : ''),
      };
    });
  }

  const engineScores = kind === 'video'
    ? perImage.filter(Boolean).map(e => e.ai)
    : perImage[0] ? [perImage[0].ai] : [];
  const engineOverall = engineScores.length ? Math.max(...engineScores) : null;
  if (engineOverall !== null) {
    out.ai_score = Math.round(weights.engines * engineOverall + weights.claude * ai.ai_score);
    const agree = (engineOverall >= 70 && ai.ai_score >= 70) || (engineOverall <= 30 && ai.ai_score <= 30);
    out.confidence = agree ? 'high' : Math.abs(engineOverall - ai.ai_score) >= 50 ? 'low' : 'medium';
    if (engineOverall >= 80) out.ai_signs = [...out.ai_signs, 'AI 탐지 엔진도 AI로 만들었을 가능성이 높다고 봤어요.'].slice(0, 4);
  }

  const dfs = perImage.filter(Boolean).map(e => e.deepfake).filter(v => v !== null);
  const deepfake = dfs.length ? Math.max(...dfs) : null;
  if (deepfake !== null && deepfake >= 0.9) {
    out.ai_score = Math.max(out.ai_score, 90);
    out.ai_signs = ['얼굴을 바꿔치기한(딥페이크) 흔적이 보여요.', ...out.ai_signs].slice(0, 4);
  }

  out.engines = { used: [...used], score: engineOverall, deepfake: deepfake === null ? null : Math.round(deepfake * 100) };
  return out;
}
