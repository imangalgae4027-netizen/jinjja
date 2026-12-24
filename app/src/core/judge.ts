// judge.ts — 파일 기록 검사(detect.ts)와 폰 안 AI 모델의 장면 분석(ondevice.ts)을 합쳐 최종 판정을 만들어요.
// 원칙: 확실한 건 확실하게, 애매하면 애매하다고, "진짜예요"라고는 절대 말하지 않기.
import type { MetaItem, MetaResult } from './detect';

export type Level = 'ai' | 'partial' | 'sus' | 'none';
export type Tone = 'red' | 'amber' | 'grey';

export const LEVELS: Record<Level, { tone: Tone; title: string }> = {
  ai: { tone: 'red', title: 'AI로 만든 기록이 있어요' },
  partial: { tone: 'red', title: '일부를 AI로 만들거나 고친 기록이 있어요' },
  sus: { tone: 'amber', title: 'AI로 만든 흔적이 보여요' },
  none: { tone: 'grey', title: 'AI 흔적을 찾지 못했어요' },
};

export const SCAM_LABELS: Record<string, string> = {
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
const HARD_FLAGS = ['invest', 'money', 'app', 'link', 'loan', 'personal'];

// 장면 분석 결과 (ondevice.ts aggregate가 만들어요)
export interface AIResult {
  frames: { score: number | null; sign: string }[];
  ai_score: number;
  confidence: 'low' | 'medium' | 'high';
  ai_signs: string[];
  real_signs: string[];
  text_seen: string;
  scam: { level: 'none' | 'caution' | 'danger'; flags: string[]; reasons: string[] };
  summary: string;
  labels?: string[];     // 화면에서 찾은 플랫폼 AI 표시('AI 정보' 등)
  model?: boolean;       // 폰 안 AI 모델로 장면을 살펴봤는지(false면 글자만 봤어요)
  modelVersion?: string;
}

export interface Verdict {
  v: 1;
  level: Level;
  tone: Tone;
  title: string;
  sub: string;
  scam: { level: 'danger' | 'caution'; reasons: string[] } | null;
  kind: 'image' | 'video';
  duration: number;
  name: string;
  frames: { t: number; score: number | null; sign: string }[];
  meta: { items: MetaItem[]; tools: string[] };
  ai: Omit<AIResult, 'frames' | 'scam'> | null;
  aiNote: string;
}

export function band(score: number | null | undefined): { key: 'na' | 'lo' | 'mid' | 'hi'; label: string } {
  if (score === null || score === undefined) return { key: 'na', label: '확인 못 함' };
  if (score >= 65) return { key: 'hi', label: '높음' };
  if (score >= 40) return { key: 'mid', label: '중간' };
  return { key: 'lo', label: '낮음' };
}

export function fmtTime(t: number): string {
  const s = Math.max(0, Math.round(Number(t) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// 영상에서 장면을 뽑을 시간(초): 2.5초마다 한 장, 최소 4장(짧은 영상은 1초에 한 장), 최대 max장
export function planTimes(duration: number, max = 10): number[] {
  const d = Number(duration) || 0;
  if (d <= 0) return [0];
  const n = d < 4 ? Math.max(1, Math.ceil(d)) : Math.min(max, Math.max(4, Math.round(d / 2.5)));
  return Array.from({ length: n }, (_, i) => Math.min(Math.max(0, d - 0.15), ((i + 0.5) * d) / n));
}

// 큰 사진은 네 조각(가로세로 55%)으로 나눠 크게 확대해서 함께 보내요.
export function tileRects(width: number, height: number): { originX: number; originY: number; width: number; height: number }[] {
  if (Math.max(width, height) < 1400) return [];
  const tw = Math.round(width * 0.55), th = Math.round(height * 0.55);
  return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => ({ originX: x ? width - tw : 0, originY: y ? height - th : 0, width: tw, height: th }));
}

// 폰 안 모델에 넘길 확대 조각 영역(비율). 순서: 왼쪽 위, 오른쪽 위, 왼쪽 아래, 오른쪽 아래
export function tileFracs(width: number, height: number): { x: number; y: number; w: number; h: number }[] {
  if (Math.max(width, height) < 1400) return [];
  return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => ({ x: x ? 0.45 : 0, y: y ? 0.45 : 0, w: 0.55, h: 0.55 }));
}

export function combine({ meta, ai, aiNote = '', kind = 'image', duration = 0, times = [], name = '' }: {
  meta: MetaResult | null;
  ai: AIResult | null;
  aiNote?: string;
  kind?: 'image' | 'video';
  duration?: number;
  times?: number[];
  name?: string;
}): Verdict {
  const m = meta ?? { level: 'none', items: [], tools: [] };
  const items = m.items ?? [];
  const looked = !!ai && ai.model !== false; // 장면을 실제로 살펴봤는지
  const labels = ai?.labels ?? [];

  let level: Level = 'none';
  let labelled = false;
  if (m.level === 'ai' || m.level === 'partial') level = m.level; // 파일 기록이 가장 확실해요
  else if (labels.length) { level = 'ai'; labelled = true; }   // 플랫폼·만든 사람이 AI라고 표시했어요
  else if (m.level === 'sus' || (looked && ai!.ai_score >= 60)) level = 'sus';

  let sub: string;
  if (labelled) sub = `화면에 "${labels[0]}" 표시가 있어요. 플랫폼이나 만든 사람이 AI 콘텐츠라고 밝힌 거예요.`;
  else if (level === 'ai' || level === 'partial') sub = items.find(i => i.tone === 'red')?.text || '파일 안에 남은 기록으로 확인했어요.';
  else if (level === 'sus') sub = (looked && ai!.ai_score >= 60 && ai!.ai_signs[0]) || items.find(i => i.tone === 'amber')?.text || 'AI가 자주 틀리는 부분이 보여요.';
  else if (ai && ai.model === false) sub = '폰 안 AI 모델을 아직 받지 않아서 장면은 살펴보지 못했어요. 진짜라는 뜻은 아니에요.';
  else if (!ai) sub = '장면 분석을 하지 못해서, AI로 만들었는지는 판단하기 어려워요.';
  else if (ai.ai_score >= 40) sub = 'AI인지 아닌지 가르기 어려운 장면이에요. 진짜라는 뜻은 아니에요. 출처를 한 번 더 확인해 보세요.';
  else sub = '진짜라는 뜻은 아니에요. 요즘 AI는 흔적 없이도 만들 수 있어요.';

  let scam: Verdict['scam'] = null;
  if (ai && (ai.scam.level !== 'none' || ai.scam.flags.length)) {
    const danger = ai.scam.level === 'danger' || ai.scam.flags.some(f => HARD_FLAGS.includes(f));
    const reasons = ai.scam.reasons.length ? ai.scam.reasons : ai.scam.flags.map(f => SCAM_LABELS[f]).filter(Boolean);
    scam = { level: danger ? 'danger' : 'caution', reasons };
  }

  const frames = kind === 'video' && looked
    ? times.map((t, i) => ({ t, score: ai?.frames?.[i]?.score ?? null, sign: ai?.frames?.[i]?.sign ?? '' }))
    : [];

  const unsure = level === 'none' && looked && !!ai && ai.ai_score >= 40;
  const title = labelled ? 'AI로 만들었다는 표시가 보여요'
    : level === 'none' && !looked ? '파일 기록에는 AI 흔적이 없어요'
    : unsure ? '판단이 어려워요'
    : LEVELS[level].title;

  return {
    v: 1,
    level,
    tone: LEVELS[level].tone,
    title,
    sub,
    scam,
    kind,
    duration,
    name: String(name || '').slice(0, 80),
    frames,
    meta: { items, tools: m.tools ?? [] },
    ai: ai ? {
      ai_score: ai.ai_score,
      confidence: ai.confidence,
      ai_signs: ai.ai_signs,
      real_signs: ai.real_signs,
      text_seen: ai.text_seen,
      summary: ai.summary,
      labels,
      model: looked,
      modelVersion: ai.modelVersion ?? '',
    } : null,
    aiNote,
  };
}

export function shareText(r: Verdict): string {
  const L = ['[진짜일까 검사 결과]'];
  if (r.name) L.push('파일: ' + r.name);
  L.push('결과: ' + r.title);
  L.push(r.sub);
  if (r.scam) {
    L.push('', r.scam.level === 'danger' ? '[주의] 돈 얘기가 나와요. 조심하세요.' : '[주의] 조심할 내용이 있어요.');
    r.scam.reasons.forEach(x => L.push('- ' + x));
  }
  if (r.frames.some(f => f.score !== null)) L.push('', '장면별 AI 흔적: ' + r.frames.map(f => `${fmtTime(f.t)} ${band(f.score).label}`).join(', '));
  if (r.ai?.summary) L.push('', r.ai.summary);
  L.push('', 'AI 판별은 100% 정확하지 않아요. 돈을 보내기 전에는 꼭 가족과 상의하세요.');
  return L.join('\n');
}

export function speechText(r: Verdict): string {
  let s = `${r.title}. ${r.sub}`;
  if (r.scam) {
    s += ` ${r.scam.level === 'danger' ? '돈 얘기가 나와요. 조심하세요.' : '조심할 내용이 있어요.'} ${r.scam.reasons.join('. ')}. 돈을 보내거나 앱을 깔기 전에 꼭 가족에게 먼저 물어보세요.`;
  }
  if (r.ai?.summary) s += ` ${r.ai.summary}`;
  return s.replace(/\s+/g, ' ').slice(0, 1900);
}
