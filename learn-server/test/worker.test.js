// 익명 학습 참여 서버 시험. 진짜 D1 대신 노드에 들어 있는 SQLite로 같은 SQL을 돌려요.
// 실행: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { cleanup, validate } from '../src/index.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

class Stmt {
  constructor(db, sql, args = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...a) { return new Stmt(this.db, this.sql, a); }
  async first() { const r = this.db.prepare(this.sql).get(...this.args); return r ? { ...r } : null; }
  async run() { const r = this.db.prepare(this.sql).run(...this.args); return { success: true, meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } }; }
  async all() { return { results: this.db.prepare(this.sql).all(...this.args).map(r => ({ ...r })) }; }
}
class FakeD1 {
  constructor() { this.db = new DatabaseSync(':memory:'); this.db.exec(schema); }
  prepare(sql) { return new Stmt(this.db, sql); }
  async batch(stmts) {
    this.db.exec('BEGIN');
    try { const out = []; for (const s of stmts) out.push(await s.run()); this.db.exec('COMMIT'); return out; } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
}

const env = () => ({ DB: new FakeD1(), EXPORT_TOKEN: 'secret-token-123', SALT: 'salt' });
const vec = (dim = 768, fill = 5) => Buffer.from(new Int8Array(dim).fill(fill).buffer).toString('base64');
const item = (over = {}) => ({ q: vec(), s: 0.005, y: 1, src: 'platform', ...over });
const body = (over = {}) => ({ v: 1, install: 'abcdefghijklmnop1234', model: 'dinov2-small@ab12cd34', items: [item(), item({ y: 0, src: 'user' })], ...over });
const post = (e, b, ip = '1.2.3.4', now) => worker.fetch(new Request('https://x/v1/contribute', { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b), headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip } }), e, {}, now);
const get = (e, path, token) => worker.fetch(new Request(`https://x${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} }), e, {});

test('상태 확인과 없는 주소', async () => {
  const e = env();
  assert.equal((await get(e, '/health')).status, 200);
  assert.equal((await get(e, '/nope')).status, 404);
});

test('기여 받기 → 학습용으로 내보내기 (토큰 필요)', async () => {
  const e = env();
  const r = await post(e, body());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, accepted: 2 });
  assert.equal((await get(e, '/v1/export')).status, 401);
  assert.equal((await get(e, '/v1/export', 'wrong')).status, 401);
  const x = await (await get(e, '/v1/export', 'secret-token-123')).json();
  assert.equal(x.items.length, 2);
  assert.equal(x.next, null);
  assert.deepEqual(Object.keys(x.items[0]).sort(), ['day', 'id', 'install', 'model', 'q', 's', 'src', 'y']);
  assert.equal(x.items[1].src, 'user');
  // IP는 어디에도 저장하지 않아요
  const all = JSON.stringify(e.DB.db.prepare('SELECT * FROM contributions').all()) + JSON.stringify(e.DB.db.prepare('SELECT * FROM quota').all());
  assert.ok(!all.includes('1.2.3.4'));
});

test('이상한 자료는 거절해요', async () => {
  assert.equal(validate(body({ install: 'short' })), 'bad_install');
  assert.equal(validate(body({ model: 'a b' })), 'bad_model');
  assert.equal(validate(body({ items: [] })), 'bad_items');
  assert.equal(validate(body({ items: Array.from({ length: 21 }, () => item()) })), 'bad_items');
  assert.equal(validate(body({ items: [item(), item({ q: vec(512) })] })), 'mixed_dims');
  assert.equal(validate(body({ items: [item({ q: vec(32) })] })), 'bad_vector');
  assert.equal(validate(body({ items: [item({ q: 'not base64!' })] })), 'bad_vector');
  assert.equal(validate(body({ items: [item({ y: 2 })] })), 'bad_label');
  assert.equal(validate(body({ items: [item({ src: 'hacker' })] })), 'bad_source');
  assert.equal(validate(body({ items: [item({ s: 5 })] })), 'bad_scale');
  assert.equal(validate(body({ v: 2 })), 'bad_version');
  const e = env();
  assert.equal((await post(e, '{not json')).status, 400);
  assert.equal((await post(e, body({ items: [item({ y: 3 })] }))).status, 400);
  assert.equal((await post(e, 'x'.repeat(70 * 1024))).status, 413);
});

test('하루 상한: 기기마다 200개, 같은 IP는 1000개', async () => {
  const e = env();
  const twenty = Array.from({ length: 20 }, () => item());
  let total = 0;
  for (let i = 0; i < 10; i++) total += (await (await post(e, body({ items: twenty }))).json()).accepted;
  assert.equal(total, 200);
  assert.equal((await post(e, body({ items: twenty }))).status, 429);
  // 다른 기기는 따로 세요
  assert.equal((await post(e, body({ install: 'zzzzzzzzzzzzzzzz0000', items: twenty }))).status, 200);
  // 다음 날은 다시 받아요
  const tomorrow = Date.now() + 86400_000;
  assert.equal((await post(e, body({ items: twenty }), '1.2.3.4', tomorrow)).status, 200);
  // 같은 IP에서 여러 기기로 1000개를 넘기면 막아요
  const e2 = env();
  let n = 0;
  for (let d = 0; d < 6; d++) for (let i = 0; i < 10; i++) {
    const r = await post(e2, body({ install: `device${String(d).padStart(12, '0')}`, items: twenty }), '9.9.9.9');
    if (r.status === 200) n += (await r.json()).accepted;
  }
  assert.equal(n, 1000);
});

test('내보내기 나눠 받기와 오래된 자료 지우기', async () => {
  const e = env();
  const old = Date.now() - 200 * 86400_000;
  await post(e, body(), '1.1.1.1', old);
  await post(e, body());
  const p1 = await (await get(e, '/v1/export?limit=2', 'secret-token-123')).json();
  assert.equal(p1.items.length, 2);
  assert.equal(p1.next, p1.items[1].id);
  const p2 = await (await get(e, `/v1/export?since=${p1.next}&limit=2`, 'secret-token-123')).json();
  assert.equal(p2.items.length, 2);
  await cleanup(e);
  const left = await (await get(e, '/v1/export', 'secret-token-123')).json();
  assert.equal(left.items.length, 2); // 200일 지난 2개는 지워졌어요
});

test('데이터베이스가 멈추면(무료 한도 초과 등) 503', async () => {
  const e = { ...env(), DB: { prepare() { throw new Error('D1_ERROR: limit'); } } };
  assert.equal((await post(e, body())).status, 503);
});
