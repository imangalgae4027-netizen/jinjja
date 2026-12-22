import { inspect } from '../prototype/detect.js';
import { readFileSync } from 'node:fs';
for (const [f, want] of [['real.mp4','none'],['camera.jpg','none'],['sd.png','ai']]) {
  const b = new Uint8Array(readFileSync('tests/samples/' + f));
  const r = await inspect(async (s, e) => b.subarray(s, Math.min(e, b.length)), b.length);
  console.log((r.level === want ? 'OK  ' : 'FAIL'), f, '->', r.level, '| 구역', r.segments, '|', r.items.map(i => i.text).join(' / '));
}
