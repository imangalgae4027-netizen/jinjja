// Sightengine의 AI 생성 이미지 탐지(genai 모델). 키가 없으면 꺼져 있어요.
// 문서: https://www.sightengine.com/docs/ai-generated-image-detection
// 요청: POST /1.0/check.json (multipart) media, models=genai, api_user, api_secret
// 답: type.ai_generated (0~1, 높을수록 AI)
export function sightengineEngine({
  user = process.env.SIGHTENGINE_USER,
  secret = process.env.SIGHTENGINE_SECRET,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!user || !secret) return null;
  return {
    name: 'sightengine',
    async scoreImage({ b64, mime = 'image/jpeg' }, signal) {
      const form = new FormData();
      form.append('media', new Blob([Buffer.from(b64, 'base64')], { type: mime }), 'frame.jpg');
      form.append('models', 'genai');
      form.append('api_user', user);
      form.append('api_secret', secret);
      const r = await fetchImpl('https://api.sightengine.com/1.0/check.json', { method: 'POST', body: form, signal });
      const j = await r.json().catch(() => ({}));
      if (j.status !== 'success') throw new Error('sightengine: ' + (j.error?.message || `HTTP ${r.status}`));
      const ai = Number(j.type?.ai_generated);
      return Number.isFinite(ai) ? { ai } : null;
    },
  };
}
