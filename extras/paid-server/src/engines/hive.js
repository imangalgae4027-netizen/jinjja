// Hive의 AI 생성·딥페이크 탐지. 키가 없으면 꺼져 있어요.
// 문서: https://docs.thehive.ai/docs/ai-generated-and-deepfake-content-detection-playground
// 요청: POST /api/v3/hive/ai-generated-and-deepfake-content-detection
//       authorization: Bearer <키>, { input: [{ media_base64: "data:<mime>;base64,..." }] }
// 답: output[0].classes 안의 ai_generated, deepfake (0~1). Hive 권장 기준은 0.9 이상
export function hiveEngine({
  key = process.env.HIVE_API_KEY,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!key) return null;
  return {
    name: 'hive',
    async scoreImage({ b64, mime = 'image/jpeg' }, signal) {
      const r = await fetchImpl('https://api.thehive.ai/api/v3/hive/ai-generated-and-deepfake-content-detection', {
        method: 'POST',
        signal,
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ input: [{ media_base64: `data:${mime};base64,${b64}` }] }),
      });
      if (!r.ok) throw new Error(`hive: HTTP ${r.status}`);
      const j = await r.json();
      const classes = j.output?.[0]?.classes || [];
      const get = name => Number(classes.find(c => c.class === name)?.value);
      const ai = get('ai_generated');
      const deepfake = get('deepfake');
      return Number.isFinite(ai) ? { ai, deepfake: Number.isFinite(deepfake) ? deepfake : null } : null;
    },
  };
}
