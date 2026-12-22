// 진짜일까 익명 학습 참여 서버 — Cloudflare Workers 무료 등급 + D1(SQLite)
//
// 받는 것: 사진이 아니라, 폰 안 AI 모델이 만든 '요약값'(숫자 768개를 8비트로 줄인 것)과 정답(0/1)뿐이에요.
// 저장하지 않는 것: 사진, IP 주소, 기기 정보, 계정. IP는 하루마다 바뀌는 소금을 섞은 해시로 '하루 상한'에만 써요.
//
//   POST /v1/contribute   앱이 보내요 (익명 학습 참여를 켠 사람만)
//   GET  /v1/export       매주 학습(GitHub Actions)이 가져가요. EXPORT_TOKEN 필요
//   GET  /health
// 매일 한 번(cron) 180일 지난 자료와 지난 상한 기록을 지워요.

const MAX_BODY = 64 * 1024;
const MAX_ITEMS = 20;
const PER_INSTALL_DAY = 200;
const PER_IP_DAY = 1000;
const KEEP_DAYS = 180;
const SOURCES = new Set(['user', 'meta', 'platform', 'camera']);

const json = (status, body) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

function b64len(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(s) || s.length % 4) return -1;
  return (s.length / 4) * 3 - (s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0);
}

async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a, b) {
  // 비밀값 비교는 걸리는 시간이 같게 해요.
  const x = new TextEncoder().encode(String(a));
  const y = new TextEncoder().encode(String(b));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function validate(body) {
  if (!body || typeof body !== 'object' || body.v !== 1) return 'bad_version';
  if (typeof body.install !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(body.install)) return 'bad_install';
  if (typeof body.model !== 'string' || !/^[A-Za-z0-9@._-]{3,64}$/.test(body.model)) return 'bad_model';
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_ITEMS) return 'bad_items';
  let dim = -1;
  for (const it of body.items) {
    if (!it || typeof it !== 'object') return 'bad_item';
    const n = b64len(it.q);
    if (n < 64 || n > 2048) return 'bad_vector';
    if (dim === -1) dim = n;
    if (n !== dim) return 'mixed_dims';
    if (typeof it.s !== 'number' || !(it.s > 0 && it.s < 1)) return 'bad_scale';
    if (it.y !== 0 && it.y !== 1) return 'bad_label';
    if (!SOURCES.has(it.src)) return 'bad_source';
  }
  return null;
}

async function bump(db, key, day, n, limit) {
  const row = await db.prepare('SELECT day, n FROM quota WHERE key = ?').bind(key).first();
  const used = row && row.day === day ? Number(row.n) : 0;
  const allowed = Math.max(0, Math.min(n, limit - used));
  if (allowed > 0) {
    await db.prepare('INSERT INTO quota (key, day, n) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET day = excluded.day, n = excluded.n')
      .bind(key, day, used + allowed).run();
  }
  return allowed;
}

async function contribute(request, env, now) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len > MAX_BODY) return json(413, { error: 'too_large' });
  const text = await request.text();
  if (text.length > MAX_BODY) return json(413, { error: 'too_large' });
  let body;
  try { body = JSON.parse(text); } catch { return json(400, { error: 'bad_json' }); }
  const bad = validate(body);
  if (bad) return json(400, { error: bad });

  const day = today(now);
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const ipKey = 'ip:' + (await sha256hex(`${env.SALT || 'jinjja'}:${day}:${ip}`)).slice(0, 32);
  let n = await bump(env.DB, 'in:' + body.install, day, body.items.length, PER_INSTALL_DAY);
  if (n > 0) n = await bump(env.DB, ipKey, day, n, PER_IP_DAY);
  if (n <= 0) return json(429, { error: 'daily_limit' });

  const stmt = env.DB.prepare('INSERT INTO contributions (day, install, model, src, y, q, s) VALUES (?, ?, ?, ?, ?, ?, ?)');
  await env.DB.batch(body.items.slice(0, n).map(it => stmt.bind(day, body.install, body.model, it.src, it.y, it.q, it.s)));
  return json(200, { ok: true, accepted: n });
}

async function exportRows(url, request, env) {
  const auth = request.headers.get('authorization') || '';
  if (!env.EXPORT_TOKEN || !sameText(auth, `Bearer ${env.EXPORT_TOKEN}`)) return json(401, { error: 'unauthorized' });
  const since = Math.max(0, Number.parseInt(url.searchParams.get('since') || '0', 10) || 0);
  const limit = Math.min(1000, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '500', 10) || 500));
  const { results } = await env.DB.prepare('SELECT id, day, install, model, src, y, q, s FROM contributions WHERE id > ? ORDER BY id LIMIT ?')
    .bind(since, limit).all();
  const items = results ?? [];
  return json(200, { items, next: items.length === limit ? items[items.length - 1].id : null });
}

export async function cleanup(env, now = Date.now()) {
  const cutoff = today(now - KEEP_DAYS * 86400_000);
  await env.DB.prepare('DELETE FROM contributions WHERE day < ?').bind(cutoff).run();
  await env.DB.prepare('DELETE FROM quota WHERE day < ?').bind(today(now)).run();
}

export default {
  async fetch(request, env, _ctx, now = Date.now()) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/health') return json(200, { ok: true });
      if (url.pathname === '/v1/contribute' && request.method === 'POST') return await contribute(request, env, now);
      if (url.pathname === '/v1/export' && request.method === 'GET') return await exportRows(url, request, env);
      return json(404, { error: 'not_found' });
    } catch (e) {
      // 무료 한도를 넘으면 D1이 실패해요. 앱은 나중에 다시 보내요.
      return json(503, { error: 'unavailable' });
    }
  },
  async scheduled(_event, env) {
    await cleanup(env);
  },
};
