// index.js — 진짜일까 분석 서버
// 앱이 보낸 장면 사진(JPEG, base64)과 파일 기록 검사 결과를 받아서
// Claude(필수)와 AI 탐지 엔진(선택: Sightengine, Hive)으로 분석한 뒤 합친 결과를 돌려줘요.
// API 키는 이 서버에만 두고, 앱에는 절대 넣지 않아요.
import express from 'express';
import { fileURLToPath } from 'node:url';
import { buildPrompt, normalizeAI } from './prompt.js';
import { ensemble } from './ensemble.js';
import { claudeEngine } from './engines/claude.js';
import { sightengineEngine } from './engines/sightengine.js';
import { hiveEngine } from './engines/hive.js';

const MAX_IMAGES = 10;
const MAX_B64 = 4_000_000; // 장면 한 장에 약 3MB까지

export function defaultEngines() {
  return { claude: claudeEngine(), detectors: [sightengineEngine(), hiveEngine()].filter(Boolean) };
}

// 아주 단순한 사용량 제한: 같은 주소에서 10분에 max번까지
export function rateLimiter({ max = Number(process.env.RATE_MAX) || 30, windowMs = 10 * 60 * 1000 } = {}) {
  const hits = new Map();
  return key => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter(t => now - t < windowMs);
    if (recent.length >= max) { hits.set(key, recent); return false; }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || now - v[v.length - 1] > windowMs) hits.delete(k);
    return true;
  };
}

export function validate(body) {
  const b = body && typeof body === 'object' ? body : {};
  const kind = b.kind === 'video' || b.kind === 'image' ? b.kind : null;
  if (!kind) return { error: 'kind는 image나 video여야 해요.' };
  const images = Array.isArray(b.images) ? b.images : [];
  if (!images.length || images.length > MAX_IMAGES) return { error: `장면 사진은 1~${MAX_IMAGES}장이어야 해요.` };
  for (const im of images) {
    if (!im || typeof im.b64 !== 'string' || !im.b64.length || im.b64.length > MAX_B64 || !/^[A-Za-z0-9+/=\s]+$/.test(im.b64.slice(0, 400))) {
      return { error: '장면 사진 형식이 잘못됐어요.' };
    }
    if (im.mime && !['image/jpeg', 'image/png', 'image/webp'].includes(im.mime)) return { error: '장면 사진은 JPEG, PNG, WebP만 돼요.' };
  }
  const tiles = kind === 'image' ? Math.max(0, Math.min(4, Math.round(Number(b.tiles) || 0))) : 0;
  const times = kind === 'video' ? (Array.isArray(b.times) ? b.times : []).map(Number).filter(Number.isFinite).slice(0, MAX_IMAGES) : [];
  if (kind === 'video' && times.length !== images.length) return { error: '영상 장면 수와 시간 수가 맞지 않아요.' };
  if (kind === 'image' && images.length !== 1 + tiles) return { error: '사진 조각 수가 맞지 않아요.' };
  const duration = Math.max(0, Math.min(86400, Number(b.duration) || 0));
  const items = (Array.isArray(b.meta?.items) ? b.meta.items : [])
    .slice(0, 12)
    .map(i => ({ text: String(i?.text ?? '').slice(0, 300) }))
    .filter(i => i.text);
  return {
    value: {
      kind,
      images: images.map(im => ({ b64: im.b64.replace(/\s/g, ''), mime: im.mime || 'image/jpeg' })),
      tiles, times, duration, meta: { items },
    },
  };
}

// 탐지 엔진은 한 번에 3개씩만 불러요. 하나가 실패해도 나머지 결과로 계속해요.
async function scoreWithEngines(detectors, images, targets, signal, log) {
  const out = images.map(() => null);
  if (!detectors.length) return out;
  const jobs = [];
  for (const i of targets) for (const d of detectors) jobs.push({ i, d });
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const { i, d } = jobs[next++];
      try {
        const s = await d.scoreImage(images[i], signal);
        if (s) { out[i] = out[i] || {}; out[i][d.name] = s; }
      } catch (e) {
        log(`${d.name} 실패: ${e?.message || e}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, jobs.length) }, worker));
  return out;
}

export function createApp({ engines = defaultEngines(), appKey = process.env.APP_KEY, limit = rateLimiter(), log = console.warn } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
  app.use(express.json({ limit: '45mb' }));

  app.get('/health', (req, res) => {
    res.json({ ok: true, claude: !!engines.claude, detectors: engines.detectors.map(d => d.name) });
  });

  app.post('/analyze', async (req, res) => {
    if (appKey && req.get('x-app-key') !== appKey) return res.status(401).json({ error: 'unauthorized' });
    if (!limit(req.ip || 'unknown')) return res.status(429).json({ error: 'rate_limited', message: '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.' });
    const v = validate(req.body);
    if (v.error) return res.status(400).json({ error: 'bad_request', message: v.error });
    if (!engines.claude) return res.status(503).json({ error: 'no_engine', message: 'ANTHROPIC_API_KEY가 설정되지 않았어요.' });

    const { kind, images, tiles, times, duration, meta } = v.value;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 150_000);
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    try {
      const prompt = buildPrompt({ kind, duration, times, tiles, meta });
      const targets = kind === 'video' ? images.map((_, i) => i) : [0]; // 사진은 전체 사진만 엔진에 보내요
      const [raw, engineFrames] = await Promise.all([
        engines.claude.analyze({ prompt, images, signal: ac.signal }),
        scoreWithEngines(engines.detectors, images, targets, ac.signal, log),
      ]);
      const ai = normalizeAI(raw, kind === 'video' ? times.length : 0);
      if (!ai) return res.status(502).json({ error: 'bad_answer', message: '분석 답을 읽지 못했어요.' });
      return res.json({ ai: ensemble(ai, engineFrames, { kind }) });
    } catch (e) {
      if (res.headersSent) return;
      if (ac.signal.aborted) return res.status(504).json({ error: 'timeout', message: '분석이 너무 오래 걸렸어요.' });
      log('분석 실패: ' + (e?.message || e));
      return res.status(502).json({ error: 'engine_error', message: '분석 엔진에 문제가 생겼어요.' });
    } finally {
      clearTimeout(timer);
    }
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8787;
  const engines = defaultEngines();
  createApp({ engines }).listen(port, () => {
    console.log(`진짜일까 분석 서버: http://localhost:${port}`);
    console.log(`Claude: ${engines.claude ? `켜짐(${engines.claude.model})` : '꺼짐 - .env에 ANTHROPIC_API_KEY를 넣어 주세요'}`);
    console.log(`탐지 엔진: ${engines.detectors.map(d => d.name).join(', ') || '없음(선택 사항)'}`);
  });
}
