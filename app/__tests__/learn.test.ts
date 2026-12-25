// 폰 안 AI 판정·학습 로직 시험: base64, 판정 머리, 스스로 배우기, 사기 문구·AI 표시, 사진 다듬기, 모델 안내서, 결과 합치기
// 실행: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { b64ToBytes, b64ToF32, bytesToB64, dequantize, f32ToB64, quantize } from '../src/core/b64';
import { displayScore, l2norm, parseHead, prob, toNative, type Head } from '../src/core/head';
import { addExamples, deserialize, effective, emptyPersonal, fit, forget, serialize, type Example } from '../src/core/learner';
import { AI_MARKS, findLabels, findMarks, markKey, scamCheck } from '../src/core/scam';
import { prep, squareIn, testPattern } from '../src/core/prep';
import { mb, parseManifest, planUpdate } from '../src/core/manifest';
import { aggregate } from '../src/core/ondevice';
import { combine, tileFracs } from '../src/core/judge';

// 같은 결과가 나오는 난수(테스트를 몇 번 돌려도 같아요)
function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());

test('base64: 바이트·Float32 왕복, 8비트 줄이기 오차', () => {
  const r = rng(1);
  for (const n of [0, 1, 2, 3, 4, 5, 100, 257]) {
    const b = Uint8Array.from({ length: n }, () => Math.floor(r() * 256));
    assert.deepEqual(b64ToBytes(bytesToB64(b)), b);
    assert.equal(bytesToB64(b), Buffer.from(b).toString('base64'));
  }
  const f = Float32Array.from({ length: 50 }, () => gauss(r));
  assert.deepEqual(b64ToF32(f32ToB64(f)), f);
  const { q, s } = quantize(f);
  const back = dequantize(q, s);
  const maxAbs = Math.max(...Array.from(f, Math.abs));
  assert.ok(Array.from(f).every((v, i) => Math.abs(v - back[i]) <= maxAbs / 127 / 2 + 1e-6));
  assert.throws(() => b64ToBytes('ab$d'));
});

// 시험용 전역 판정 머리: 첫 번째 방향(u)이 AI 쪽
const DIM = 32;
const unit = (i: number) => { const v = new Float32Array(DIM); v[i] = 1; return v; };
const near = (dir: Float32Array, r: () => number, noise = 0.25) => l2norm(Array.from(dir, v => v + noise * gauss(r) / Math.sqrt(DIM)));
function makeHead(): Head {
  const r = rng(7);
  const w = new Float32Array(DIM); w[0] = 8;
  const u = unit(0), neg = Float32Array.from(u, v => -v);
  const e: Float32Array[] = [], y: number[] = [];
  for (let k = 0; k < 40; k++) { const ai = k % 2 === 0; e.push(near(ai ? u : neg, r)); y.push(ai ? 1 : 0); }
  return { version: 'g1', backbone: 'test', dim: DIM, w, b: 0, T: 1, thr: { sus: 0.6, ai: 0.85 }, anchors: { e, y }, metrics: {} };
}
const ex = (e: Float32Array, y: 0 | 1, key: string, src: Example['src'] = 'user'): Example => ({ e, y, src, t: 0, key });
const acc = (h: ReturnType<typeof effective>, g: Head) => g.anchors.e.filter((e, i) => (prob(h, e) >= 0.5 ? 1 : 0) === g.anchors.y[i]).length / g.anchors.e.length;

test('판정 머리: 읽기, 확률, 점수 맞추기, 네이티브 형식', () => {
  const g = makeHead();
  const json = {
    format: 1, version: 'v9', backbone: 'b', dim: DIM, w: f32ToB64(g.w), b: 0.5, T: 2, thr: { sus: 0.6, ai: 0.85 },
    anchors: { n: 2, q: bytesToB64(new Uint8Array(new Int8Array(DIM * 2).fill(3).buffer)), s: f32ToB64(Float32Array.of(0.1, 0.2)), y: bytesToB64(Uint8Array.of(1, 0)) },
    metrics: { auc: 0.9, bad: 'x' },
  };
  const h = parseHead(json);
  assert.equal(h.dim, DIM);
  assert.equal(h.anchors.e.length, 2);
  assert.ok(Math.abs(h.anchors.e[1][0] - 0.6) < 1e-6);
  assert.deepEqual(h.metrics, { auc: 0.9 });
  assert.ok(Math.abs(prob(h, unit(0)) - 1 / (1 + Math.exp(-(8 + 0.5) / 2))) < 1e-9);
  assert.throws(() => parseHead({ ...json, thr: { sus: 0.9, ai: 0.5 } }));
  assert.throws(() => parseHead({ ...json, dim: 31 }));
  assert.throws(() => parseHead({ ...json, format: 2 }));
  assert.equal(displayScore(0.6, h.thr), 60);
  assert.equal(displayScore(0, h.thr), 0);
  assert.equal(displayScore(1, h.thr), 100);
  assert.equal(displayScore(0.85, h.thr), 85);
  assert.ok(displayScore(0.3, h.thr) < 40);
  const n = toNative(h);
  assert.equal(n.w.length, DIM);
  assert.equal(Math.fround(n.w[0]), h.w[0]);
  assert.equal(n.thrAiV, undefined);
  // 영상용 기준값: 맞으면 그대로 넘기고, 이상하면 버려요
  const hv = parseHead({ ...json, thr: { sus: 0.6, ai: 0.85, low: 0.3, vsus: 0.5, vai: 0.7, vlow: 0.25 } });
  assert.deepEqual(hv.thr, { sus: 0.6, ai: 0.85, low: 0.3, vsus: 0.5, vai: 0.7, vlow: 0.25 });
  const nv = toNative(hv);
  assert.equal(nv.thrSusV, 0.5);
  assert.equal(nv.thrAiV, 0.7);
  assert.equal(nv.thrLowV, 0.25);
  const bad = parseHead({ ...json, thr: { sus: 0.6, ai: 0.85, vsus: 0.8, vai: 0.7 } });
  assert.deepEqual(bad.thr, { sus: 0.6, ai: 0.85 });
  // 영상 머리: 맞으면 읽고 네이티브로 넘겨요. 크기가 다르거나 기준값이 이상하면 없는 것으로 봐요.
  const vw = new Float32Array(DIM); vw[1] = 3;
  const withVideo = { ...json, video: { w: f32ToB64(vw), b: -0.2, T: 1.5, thr: { sus: 0.55, ai: 0.8, low: 0.3, vsus: 0.5, vai: 0.7 }, metrics: { auc: 0.97 } } };
  const hh = parseHead(withVideo);
  assert.ok(hh.video);
  assert.equal(hh.video!.thr.vai, 0.7);
  assert.equal(hh.video!.metrics.auc, 0.97);
  const nn = toNative(hh);
  assert.equal(nn.video!.thrAiV, 0.7);
  assert.equal(nn.video!.w[1], 3);
  assert.equal(nn.video!.dim, DIM);
  assert.equal(parseHead({ ...withVideo, video: { ...withVideo.video, w: f32ToB64(new Float32Array(3)) } }).video, undefined);
  assert.equal(parseHead({ ...withVideo, video: { ...withVideo.video, thr: { sus: 0.9, ai: 0.5 } } }).video, undefined);
  assert.equal(parseHead(json).video, undefined);
  // 이 폰에서 배운 차이는 사진 머리에만: 영상 머리는 그대로 넘겨요
  assert.equal(effective(hh, null).video, hh.video);
});

test('스스로 배우기: 새 종류의 AI 장면을 배우고, 기준 예시는 계속 맞혀요', () => {
  const g = makeHead();
  const r = rng(3);
  const v = unit(1);
  const before = prob(g, near(v, r));
  assert.ok(before > 0.3 && before < 0.7, `처음엔 애매해야 해요 ${before}`);
  let p = emptyPersonal(DIM, g.version);
  p = addExamples(p, Array.from({ length: 6 }, (_, i) => ex(near(v, r), 1, `a${i}`)));
  p = fit(g, p);
  const h = effective(g, p);
  const tests = Array.from({ length: 20 }, () => prob(h, near(v, r)));
  assert.ok(tests.every(x => x > 0.8), `배운 뒤에는 AI로 봐야 해요 ${Math.min(...tests)}`);
  assert.ok(acc(h, g) >= 0.95, `기준 예시 정확도 ${acc(h, g)}`);
  assert.match(h.version, /^g1\+p6$/);
});

test('스스로 배우기: 사용자가 "진짜예요"라고 고쳐 주면 잘못된 경고가 줄어요', () => {
  const g = makeHead();
  const r = rng(11);
  const fp = l2norm(Array.from(unit(0), (x, i) => x + (i === 2 ? 1 : 0))); // 전역 모델이 AI로 잘못 보는 방향
  assert.ok(prob(g, near(fp, r)) > 0.95);
  let p = addExamples(emptyPersonal(DIM, g.version), Array.from({ length: 5 }, (_, i) => ex(near(fp, r), 0, `f${i}`)));
  p = fit(g, p);
  const h = effective(g, p);
  const after = Array.from({ length: 10 }, () => prob(h, near(fp, r)));
  assert.ok(after.every(x => x < 0.6), `고친 뒤에는 '흔적' 기준 아래로 ${Math.max(...after)}`);
  assert.ok(acc(h, g) >= 0.95);
});

test('스스로 배우기: 예시가 적으면 그대로, 같은 장면 중복·정답 교체, 저장·불러오기, 잊기', () => {
  const g = makeHead();
  const r = rng(5);
  let p = addExamples(emptyPersonal(DIM, g.version), [ex(near(unit(3), r), 1, 'k1'), ex(near(unit(3), r), 1, 'k2')]);
  p = fit(g, p);
  assert.equal(effective(g, p).w, g.w); // 3개 미만이면 전역 그대로
  const same = addExamples(p, [ex(near(unit(3), r), 1, 'k1')]);
  assert.equal(same, p); // 같은 정답이면 무시
  const fixed = addExamples(p, [ex(near(unit(3), r), 0, 'k1')]);
  assert.equal(fixed.buf.length, 2);
  assert.equal(fixed.buf[1].y, 0); // 정답이 바뀌면 교체
  const manual = addExamples(addExamples(p, [ex(near(unit(4), r), 1, 'm1', 'platform')]), [ex(near(unit(4), r), 1, 'm1', 'user')]);
  assert.equal(manual.buf.filter(x => x.key === 'm1').length, 1);
  assert.equal(manual.buf.find(x => x.key === 'm1')!.src, 'user'); // 사용자가 알려 준 게 우선
  let full = p;
  for (let i = 0; i < 5; i++) full = addExamples(full, [ex(near(unit(5), r), 1, `z${i}`)]);
  full = fit(g, full);
  const again = deserialize(JSON.parse(JSON.stringify(serialize(full))), DIM);
  assert.equal(again.buf.length, full.buf.length);
  const e = near(unit(5), r);
  assert.ok(Math.abs(prob(effective(g, again), e) - prob(effective(g, full), e)) < 0.02);
  assert.equal(deserialize({ format: 1, dim: 8 }, DIM).buf.length, 0); // 길이가 다르면 새로 시작
  assert.equal(forget(full).buf.length, 0);
  // 새 전역 모델이 오면 보정값을 다시 맞춰요(재료는 그대로)
  const g2 = { ...makeHead(), version: 'g2' };
  assert.equal(fit(g2, full).base, 'g2');
});

test('워터마크 찾기: 줄 전체가 생성기 이름일 때만, @아이디는 빼고', () => {
  assert.deepEqual(findMarks(['Sora', '@minsu_kim']), ['Sora']);
  assert.deepEqual(findMarks(['Sora @minsu_kim']), ['Sora']);
  assert.deepEqual(findMarks(['KLING AI']), ['Kling']);
  assert.deepEqual(findMarks(['Veo']), ['Veo']);
  assert.deepEqual(findMarks(['Veo 3.1']), ['Veo']);
  assert.deepEqual(findMarks(['Hailuo AI', 'PixVerse']), ['Hailuo', 'PixVerse']);
  // 문장 속 단어, 비슷한 다른 낱말은 세지 않아요
  assert.deepEqual(findMarks(['Lo veo todos los días']), []);
  assert.deepEqual(findMarks(['Sora와 함께하는 여행']), []);
  assert.deepEqual(findMarks(['Pikachu']), []);
  assert.deepEqual(findMarks(['fashion runway week']), []);
  assert.deepEqual(findMarks(['']), []);
  // 안드로이드 쪽 목록(Rules.kt)과 같은 이름·글자예요
  const kt = readFileSync(join(__dirname, '../modules/jinjja-native/android/src/main/java/com/jinjja/nat/Rules.kt'), 'utf8');
  for (const m of AI_MARKS) {
    const line = `"${m.name}" to setOf(${m.keys.map(k => `"${k}"`).join(', ')})`;
    assert.ok(kt.includes(line), `Rules.kt에 없어요: ${line}`);
  }
  assert.equal(markKey('  Sora · @a.b_c  '), 'sora');
});

test('AI 표시 찾기: 짧은 표시 줄만, 띄어쓰기 무시', () => {
  assert.deepEqual(findLabels(['@someone', 'AI 정보', '원본 오디오']), ['AI 정보']);
  assert.deepEqual(findLabels(['AI정보']), ['AI 정보']);
  assert.deepEqual(findLabels(['변경되었거나 합성된 콘텐츠']), ['변경되었거나 합성된 콘텐츠']);
  assert.deepEqual(findLabels(['Made with AI']), ['Made with AI']);
  // 틱톡: 자동 표시와 크리에이터 표시
  assert.deepEqual(findLabels(['@user123', 'AI 생성', '♬ 오리지널 사운드']), ['AI 생성']);
  assert.deepEqual(findLabels(['크리에이터가 AI 생성으로 라벨 지정함']), ['크리에이터가 AI 생성으로 라벨 지정함']);
  assert.deepEqual(findLabels(['AI 생성 이미지를 만드는 방법을 알려 드릴게요 끝까지 보세요']), []);
  assert.deepEqual(findLabels(['이 영상은 AI 정보 보호에 관한 강의입니다 많이 봐주세요']), []);
  assert.deepEqual(findLabels(['']), []);
});

test('돈 노리는 문구: 위험·주의·없음', () => {
  const d = scamCheck('지금 바로 카톡으로 문의 주세요! 수익률 300% 보장');
  assert.equal(d.level, 'danger');
  assert.ok(d.flags.includes('invest') && d.flags.includes('contact') && d.flags.includes('urgent'));
  assert.equal(scamCheck('주민등록번호를 입력하세요').level, 'danger');
  assert.equal(scamCheck('오늘만 특가').level, 'caution');
  assert.equal(scamCheck('고양이가 귀여워요').level, 'none');
  assert.ok(scamCheck('앱을 설치하고 아래 주소로 접속').flags.includes('app'));
  assert.ok(scamCheck('010-1234-5678로 전화 주세요').flags.includes('contact'));
});

test('사진 다듬기: 가운데 정사각형, 크기·정규화', () => {
  assert.deepEqual(squareIn(300, 500), { x0: 0, y0: 100, side: 300 });
  assert.deepEqual(squareIn(1000, 600, { x: 0.45, y: 0, w: 0.55, h: 0.55 }), { x0: 450 + Math.floor((550 - 330) / 2), y0: 0, side: 330 });
  const img = new Uint8Array(4 * 4 * 4).fill(255);
  const t = prep(img, 4, 4, 2, [0.5, 0.5, 0.5], [0.5, 0.5, 0.5]);
  assert.equal(t.length, 12);
  assert.ok(t.every(v => Math.abs(v - 1) < 1e-6));
  const big = testPattern(301, 517);
  const x = prep(big, 301, 517, 224, [0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
  assert.equal(x.length, 3 * 224 * 224);
  assert.ok(x.every(Number.isFinite));
});

test('사진 다듬기: 파이썬 학습 파이프라인과 같은 값', { skip: !existsSync(join(__dirname, '../../learn/tests/golden/prep.json')) }, () => {
  const gold = JSON.parse(readFileSync(join(__dirname, '../../learn/tests/golden/prep.json'), 'utf8'));
  for (const c of gold.cases) {
    const x = prep(testPattern(c.W, c.H), c.W, c.H, c.size, c.mean, c.std, c.rect);
    assert.equal(x.length, c.len);
    const sum = x.reduce((a, b) => a + b, 0);
    const sq = x.reduce((a, b) => a + b * b, 0);
    assert.ok(Math.abs(sum - c.sum) < 1e-3 * Math.max(1, Math.abs(c.sum)), `합계 ${sum} vs ${c.sum}`);
    assert.ok(Math.abs(sq - c.sq) < 1e-3 * c.sq, `제곱합 ${sq} vs ${c.sq}`);
    c.idx.forEach((i: number, k: number) => assert.ok(Math.abs(x[i] - c.vals[k]) < 1e-4, `${i}번 값 ${x[i]} vs ${c.vals[k]}`));
  }
});

test('판정 머리: 파이썬이 만든 head.json으로 같은 확률', { skip: !existsSync(join(__dirname, '../../learn/tests/golden/head.json')) }, () => {
  const h = parseHead(JSON.parse(readFileSync(join(__dirname, '../../learn/tests/golden/head.json'), 'utf8')));
  const cases = JSON.parse(readFileSync(join(__dirname, '../../learn/tests/golden/head_cases.json'), 'utf8'));
  for (const c of cases) assert.ok(Math.abs(prob(h, l2norm(c.e)) - c.p) < 1e-5, `${prob(h, l2norm(c.e))} vs ${c.p}`);
  assert.ok(h.anchors.e.length > 0);
});

test('모델 안내서: 파이썬이 만든 manifest.json을 앱이 읽어요', { skip: !existsSync(join(__dirname, '../../learn/tests/golden/manifest.json')) }, () => {
  const m = parseManifest(JSON.parse(readFileSync(join(__dirname, '../../learn/tests/golden/manifest.json'), 'utf8')));
  assert.equal(m.backbone.input, 'pixel_values');
  assert.match(m.head.url, /^https:\/\/github\.com\/me\/jinjja\/releases\/download\/model-/);
  // 휴대폰 AI 엔진 자체 점검 자료가 그대로 넘어와요(엔진이 model.json에서 읽어요).
  assert.equal(m.backbone.check?.pattern, 1);
  assert.equal(m.backbone.check?.embed.length, m.backbone.dim);
});

const SHA = 'a'.repeat(64);
const manifest = {
  format: 1, version: '2026.12.22.0315', created: '2026-12-22T03:15:00Z',
  backbone: { id: 'dinov2-small@abcd', url: 'https://github.com/o/r/releases/download/b/backbone.onnx', sha256: SHA, bytes: 23_000_000, input: 'pixel_values', output: 'embeds', size: 224, mean: [0.485, 0.456, 0.406], std: [0.229, 0.224, 0.225], dim: 768 },
  head: { url: 'https://github.com/o/r/releases/download/m/head.json', sha256: 'b'.repeat(64), bytes: 300_000, version: '2026.12.22.0315' },
};

test('모델 안내서: 검사와 업데이트 계획', () => {
  const m = parseManifest(manifest);
  assert.equal(m.backbone.dim, 768);
  assert.throws(() => parseManifest({ ...manifest, backbone: { ...manifest.backbone, url: 'http://insecure' } }));
  assert.throws(() => parseManifest({ ...manifest, backbone: { ...manifest.backbone, sha256: 'xyz' } }));
  assert.throws(() => parseManifest({ ...manifest, head: { ...manifest.head, bytes: 0 } }));
  assert.deepEqual(planUpdate(null, m), { backbone: true, head: true });
  assert.deepEqual(planUpdate(m, m), { backbone: false, head: false });
  const newer = parseManifest({ ...manifest, head: { ...manifest.head, sha256: 'c'.repeat(64) } });
  assert.deepEqual(planUpdate(m, newer), { backbone: false, head: true });
  assert.equal(mb(23_000_000), '23MB');
  // 점검 자료: 없어도 되고, 있으면 길이·숫자가 맞을 때만 받아요(이상하면 버리고 모델은 그대로 써요).
  assert.equal(m.backbone.check, undefined);
  const good = parseManifest({ ...manifest, backbone: { ...manifest.backbone, check: { pattern: 1, embed: Array(768).fill(0.036) } } });
  assert.equal(good.backbone.check?.embed.length, 768);
  const short = parseManifest({ ...manifest, backbone: { ...manifest.backbone, check: { pattern: 1, embed: [1, 2] } } });
  assert.equal(short.backbone.check, undefined);
  const nan = parseManifest({ ...manifest, backbone: { ...manifest.backbone, check: { pattern: 2, embed: Array(768).fill(0) } } });
  assert.equal(nan.backbone.check, undefined);
});

const thr = { sus: 0.6, ai: 0.85 };

test('결과 합치기: 영상 장면, 사진 조각, AI 표시, 모델 없음', () => {
  const v = aggregate({ kind: 'video', shots: [0.9, 0.95, 0.8, 0.4].map((p, i) => ({ t: i * 2, tile: 0, p })), thr, lines: [], model: true });
  assert.equal(v.ai_score, 84);
  assert.equal(v.frames.length, 4);
  assert.equal(v.frames[3].score, displayScore(0.4, thr));
  assert.ok(v.ai_signs.some(s => s.includes('4개 장면 중 3개')));
  const r = combine({ meta: null, ai: v, kind: 'video', times: [0, 2, 4, 6], duration: 8 });
  assert.equal(r.level, 'sus');
  assert.equal(r.frames.length, 4);

  const img = aggregate({ kind: 'image', shots: [{ t: null, tile: 0, p: 0.3 }, { t: null, tile: 1, p: 0.2 }, { t: null, tile: 2, p: 0.9 }], thr, lines: [], model: true });
  assert.equal(img.ai_score, displayScore(0.81, thr));
  assert.ok(img.ai_signs.some(s => s.includes('오른쪽 위')));

  const lab = aggregate({ kind: 'image', shots: [{ t: null, tile: 0, p: 0.1 }], thr, lines: ['@user', 'AI 정보'], model: true });
  const lr = combine({ meta: null, ai: lab });
  assert.equal(lr.level, 'ai');
  assert.equal(lr.title, 'AI로 만들었다는 표시가 보여요');
  assert.match(lr.sub, /AI 정보/);

  const none = aggregate({ kind: 'video', shots: [{ t: 0, tile: 0, p: null }], thr, lines: ['수익률 보장, 카톡 문의'], model: false });
  const nr = combine({ meta: null, ai: none, kind: 'video', times: [0], duration: 3 });
  assert.equal(nr.title, '파일 기록에는 AI 흔적이 없어요');
  assert.match(nr.sub, /모델을 아직 받지 않아서/);
  assert.equal(nr.frames.length, 0);
  assert.equal(nr.scam?.level, 'danger');
  assert.ok(!/진짜예요|안전해요/.test(nr.title + nr.sub));

  assert.equal(tileFracs(1000, 900).length, 0);
  assert.deepEqual(tileFracs(3000, 2000)[3], { x: 0.45, y: 0.45, w: 0.55, h: 0.55 });
});

test('영상 앱 목록: monitor.ts(VIDEO_APPS)와 Rules.kt(DEFAULT_VIDEO_APPS)가 같아요', () => {
  const kt = readFileSync(join(__dirname, '../modules/jinjja-native/android/src/main/java/com/jinjja/nat/Rules.kt'), 'utf8');
  const ts = readFileSync(join(__dirname, '../src/ai/monitor.ts'), 'utf8');
  const tsList = [...(ts.match(/VIDEO_APPS = \[([\s\S]*?)\]/)![1].matchAll(/'([^']+)'/g))].map(m => m[1]).sort();
  const ktList = [...(kt.match(/DEFAULT_VIDEO_APPS = setOf\(([\s\S]*?)\n    \)/)![1].matchAll(/"([^"]+)"/g))].map(m => m[1]).sort();
  assert.ok(tsList.length >= 3);
  assert.deepEqual(tsList, ktList);
});
