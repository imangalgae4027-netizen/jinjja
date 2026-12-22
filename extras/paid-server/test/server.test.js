// 서버 시험: 진짜 API를 부르지 않고 가짜 엔진으로 흐름 전체를 확인해요.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, parseJSON, normalizeAI } from '../src/prompt.js';
import { ensemble } from '../src/ensemble.js';
import { createApp, validate, rateLimiter } from '../src/index.js';
import { sightengineEngine } from '../src/engines/sightengine.js';
import { hiveEngine } from '../src/engines/hive.js';
import { claudeEngine } from '../src/engines/claude.js';

const B64 = Buffer.from('fake-jpeg-bytes').toString('base64');
const quiet = () => {};

// ---------- 요청문과 답 정리 ----------

test('요청문: 영상은 장면 시간, 사진은 조각 설명이 들어가요', () => {
  const v = buildPrompt({ kind: 'video', duration: 30, times: [3, 9, 15], meta: { items: [{ text: '기록 없음' }] } });
  assert.match(v, /3번 0:15/);
  assert.match(v, /- 기록 없음/);
  const i = buildPrompt({ kind: 'image', tiles: 4 });
  assert.match(i, /2~5번/);
  assert.match(i, /"frames": \[\]/);
});

test('JSON 꺼내기: 코드 블록, 앞뒤 문장, 실패', () => {
  assert.deepEqual(parseJSON('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJSON('결과는 다음과 같아요. {"a":2} 감사합니다.'), { a: 2 });
  assert.equal(parseJSON('JSON 없음'), null);
});

test('답 정리: 범위 밖 점수와 모르는 값을 바로잡아요', () => {
  const n = normalizeAI({ frames: [{ n: 1, score: 300 }], ai_score: -5, confidence: 'x', scam: { flags: ['invest', 'hack'] } }, 2);
  assert.equal(n.frames[0].score, 100);
  assert.equal(n.frames[1].score, null);
  assert.equal(n.ai_score, 0);
  assert.equal(n.confidence, 'low');
  assert.deepEqual(n.scam.flags, ['invest']);
  assert.equal(n.scam.level, 'caution');
});

// ---------- 결과 합치기 ----------

const base = (score, frames = []) => normalizeAI({ ai_score: score, confidence: 'medium', frames, ai_signs: [] }, frames.length);

test('엔진이 없으면 Claude 결과 그대로', () => {
  const out = ensemble(base(40), [null]);
  assert.equal(out.ai_score, 40);
  assert.deepEqual(out.engines.used, []);
});

test('엔진과 Claude가 둘 다 높으면 확신 높음', () => {
  const out = ensemble(base(80), [{ sightengine: { ai: 0.95 }, hive: { ai: 0.9 } }]);
  assert.equal(out.ai_score, Math.round(0.65 * 93 + 0.35 * 80));
  assert.equal(out.confidence, 'high');
  assert.ok(out.ai_signs.some(s => s.includes('탐지 엔진')));
});

test('엔진과 Claude가 크게 엇갈리면 확신 낮음', () => {
  const out = ensemble(base(10), [{ sightengine: { ai: 0.9 } }]);
  assert.equal(out.confidence, 'low');
});

test('딥페이크 점수 0.9 이상이면 90점 이상 + 이유 추가', () => {
  const out = ensemble(base(20), [{ hive: { ai: 0.1, deepfake: 0.95 } }]);
  assert.ok(out.ai_score >= 90);
  assert.match(out.ai_signs[0], /딥페이크/);
});

test('영상은 장면마다 섞어요', () => {
  const ai = base(30, [{ n: 1, score: 20 }, { n: 2, score: 30 }]);
  const out = ensemble(ai, [{ hive: { ai: 0.1 } }, { hive: { ai: 0.9 } }], { kind: 'video' });
  assert.equal(out.frames[0].score, Math.round(0.65 * 10 + 0.35 * 20));
  assert.equal(out.frames[1].score, Math.round(0.65 * 90 + 0.35 * 30));
  assert.match(out.frames[1].sign, /탐지 엔진/);
});

// ---------- 입력 검사 ----------

test('입력 검사', () => {
  assert.ok(validate({ kind: 'x' }).error);
  assert.ok(validate({ kind: 'image', images: [] }).error);
  assert.ok(validate({ kind: 'video', images: [{ b64: B64 }], times: [] }).error);
  assert.ok(validate({ kind: 'image', images: [{ b64: B64 }], tiles: 4 }).error);
  assert.ok(validate({ kind: 'image', images: [{ b64: '<script>' }] }).error);
  const ok = validate({ kind: 'image', images: [{ b64: B64 }], meta: { items: [{ text: 'a'.repeat(999) }] } });
  assert.equal(ok.value.meta.items[0].text.length, 300);
});

test('사용량 제한', () => {
  const lim = rateLimiter({ max: 2, windowMs: 1000 });
  assert.equal(lim('a'), true);
  assert.equal(lim('a'), true);
  assert.equal(lim('a'), false);
  assert.equal(lim('b'), true);
});

// ---------- 서버 전체 흐름 ----------

async function withServer(opts, fn) {
  const app = createApp({ log: quiet, limit: () => true, ...opts });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const url = `http://127.0.0.1:${srv.address().port}`;
  try { await fn(url); } finally { srv.close(); }
}
const post = (url, body, headers = {}) =>
  fetch(url + '/analyze', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

const fakeClaude = answer => ({ name: 'claude', analyze: async ({ prompt, images }) => { fakeClaude.last = { prompt, n: images.length }; return answer; } });

test('정상 분석: Claude + 엔진 하나가 실패해도 나머지로 결과', async () => {
  const detectors = [
    { name: 'sightengine', scoreImage: async () => ({ ai: 0.9 }) },
    { name: 'hive', scoreImage: async () => { throw new Error('키 오류'); } },
  ];
  const claude = fakeClaude({ frames: [{ n: 1, score: 70 }, { n: 2, score: 20 }], ai_score: 70, confidence: 'medium', scam: { level: 'danger', flags: ['money'], reasons: ['돈을 보내라고 해요'] }, summary: '조심하세요.' });
  await withServer({ engines: { claude, detectors }, appKey: 'k' }, async url => {
    const bad = await post(url, { kind: 'video', images: [{ b64: B64 }], times: [1] }, { 'x-app-key': 'wrong' });
    assert.equal(bad.status, 401);
    const r = await post(url, { kind: 'video', duration: 10, times: [2.5, 7.5], images: [{ b64: B64 }, { b64: B64 }], meta: { items: [{ text: '기록 없음' }] } }, { 'x-app-key': 'k' });
    assert.equal(r.status, 200);
    const { ai } = await r.json();
    assert.equal(fakeClaude.last.n, 2);
    assert.match(fakeClaude.last.prompt, /2번 0:08/);
    assert.deepEqual(ai.engines.used, ['sightengine']);
    assert.equal(ai.frames[0].score, Math.round(0.65 * 90 + 0.35 * 70));
    assert.equal(ai.scam.level, 'danger');
  });
});

test('Claude 키가 없으면 503, 답이 이상하면 502, 잘못된 입력은 400', async () => {
  await withServer({ engines: { claude: null, detectors: [] }, appKey: '' }, async url => {
    assert.equal((await post(url, { kind: 'image', images: [{ b64: B64 }] })).status, 503);
    const h = await (await fetch(url + '/health')).json();
    assert.equal(h.claude, false);
  });
  await withServer({ engines: { claude: fakeClaude(null), detectors: [] }, appKey: '' }, async url => {
    assert.equal((await post(url, { kind: 'image', images: [{ b64: B64 }] })).status, 502);
    assert.equal((await post(url, { kind: 'image', images: 'x' })).status, 400);
  });
});

// ---------- 엔진 연결 코드(가짜 응답으로) ----------

test('Sightengine 응답 읽기', async () => {
  let sent;
  const e = sightengineEngine({ user: 'u', secret: 's', fetchImpl: async (u, o) => { sent = { u, o }; return { status: 200, json: async () => ({ status: 'success', type: { ai_generated: 0.97 } }) }; } });
  assert.deepEqual(await e.scoreImage({ b64: B64 }), { ai: 0.97 });
  assert.match(sent.u, /1\.0\/check\.json$/);
  assert.equal(sent.o.body.get('models'), 'genai');
  const bad = sightengineEngine({ user: 'u', secret: 's', fetchImpl: async () => ({ status: 401, json: async () => ({ status: 'failure', error: { message: 'bad key' } }) }) });
  await assert.rejects(bad.scoreImage({ b64: B64 }), /bad key/);
  assert.equal(sightengineEngine({ user: '', secret: '' }), null);
});

test('Hive 응답 읽기', async () => {
  let sent;
  const e = hiveEngine({ key: 'k', fetchImpl: async (u, o) => { sent = { u, o }; return { ok: true, json: async () => ({ output: [{ classes: [{ class: 'not_ai_generated', value: 0.1 }, { class: 'ai_generated', value: 0.9 }, { class: 'deepfake', value: 0.2 }] }] }) }; } });
  assert.deepEqual(await e.scoreImage({ b64: B64 }), { ai: 0.9, deepfake: 0.2 });
  assert.equal(sent.o.headers.authorization, 'Bearer k');
  assert.match(JSON.parse(sent.o.body).input[0].media_base64, /^data:image\/jpeg;base64,/);
  assert.equal(hiveEngine({ key: '' }), null);
});

test('Claude 연결 코드: 이미지 블록 + 글 블록, JSON 꺼내기', async () => {
  let params;
  const client = { messages: { create: async p => { params = p; return { content: [{ type: 'text', text: '```json\n{"ai_score": 12}\n```' }] }; } } };
  const e = claudeEngine({ client, model: 'test-model' });
  const out = await e.analyze({ prompt: '질문', images: [{ b64: B64, mime: 'image/jpeg' }] });
  assert.deepEqual(out, { ai_score: 12 });
  assert.equal(params.model, 'test-model');
  assert.equal(params.messages[0].content[0].type, 'image');
  assert.equal(params.messages[0].content[1].text, '질문');
});
