// Claude로 장면을 보고 AI 흔적과 사기 신호를 판단해요. (필수 엔진)
import Anthropic from '@anthropic-ai/sdk';
import { parseJSON } from '../prompt.js';

export function claudeEngine({
  apiKey = process.env.ANTHROPIC_API_KEY,
  model = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5',
  client,
} = {}) {
  if (!apiKey && !client) return null;
  const c = client || new Anthropic({ apiKey });
  return {
    name: 'claude',
    model,
    async analyze({ prompt, images, signal }) {
      const content = [
        ...images.map(im => ({ type: 'image', source: { type: 'base64', media_type: im.mime || 'image/jpeg', data: im.b64 } })),
        { type: 'text', text: prompt },
      ];
      const res = await c.messages.create(
        { model, max_tokens: 2000, messages: [{ role: 'user', content }] },
        { signal },
      );
      const text = (res.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
      return parseJSON(text);
    },
  };
}
