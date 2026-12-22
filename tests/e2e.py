# 시제품 화면 전체 흐름 시험: 진짜 Chrome에서 페이지를 열고, 파일을 올리고, 결과를 확인해요.
# Claude 기능(window.claude)은 가짜로 바꿔 끼워서, 장면 사진이 몇 장 가는지와 화면이 제대로 그려지는지 봐요.
import functools, http.server, json, threading, sys, pathlib
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
PROTO = ROOT / 'prototype'
SAMPLES = ROOT / 'tests' / 'samples'
SHOTS = ROOT / 'tests' / 'shots'
SHOTS.mkdir(exist_ok=True)

handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(PROTO))
handler.log_message = lambda *a: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_port}/index.html'

MOCK = r"""
window.__calls = []; window.__spoken = null;
window.claude = { use: async (name) => {
  await new Promise(r => setTimeout(r, 30));
  if (name === 'sample') {
    const f = async () => ({ text: '' });
    f.limits = async () => ({ maxPromptBytes: 262144, images: { maxCount: 10, maxInputBytes: 20e6, mediaTypes: ['image/jpeg'] } });
    f.json = async (prompt, opts) => {
      const n = (prompt.match(/이미지 (\d+)장은 길이/) || [])[1] | 0;
      window.__calls.push({ prompt, images: opts.images.length, types: opts.images.map(b => b.type), tier: opts.modelTier, signal: !!opts.signal });
      await new Promise(r => setTimeout(r, 600));
      return { frames: Array.from({ length: n }, (_, i) => ({ n: i + 1, score: i === 1 ? 82 : 20, sign: i === 1 ? '손 모양이 이상해요.' : '' })),
               ai_score: n ? 74 : 30, confidence: 'medium', ai_signs: ['장면 사이에 얼굴이 달라져요.'], real_signs: ['흔들림이 자연스러워요.'],
               text_seen: '무료 상담 010-555-0000', scam: { level: 'caution', flags: ['invest', 'contact'], reasons: [] }, summary: '시험용 요약이에요.' };
    };
    return f;
  }
  if (name === 'tts') return { speak: async t => { window.__spoken = t; }, onState: () => {}, stop: () => {} };
  return null;
} };
"""

results = []
def check(name, ok, extra=''):
    results.append(ok)
    print(('OK  ' if ok else 'FAIL'), name, ('| ' + extra) if extra else '')

def wait_result(page):
    page.wait_for_selector('#result .card:not(.work) h2', timeout=60000)
    return page.inner_text('#result .card h2'), page.inner_text('#result .card')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required'])
    errors = []

    # 1) 휴대폰 크기, Claude 기능 있음
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, permissions=['clipboard-read', 'clipboard-write'])
    ctx.add_init_script(MOCK)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and errors.append(m.text))  # 글꼴·favicon 같은 외부 파일 실패는 시험 환경 탓이라 빼요
    page.goto(URL)
    page.wait_for_timeout(800)
    page.screenshot(path=str(SHOTS / 'phone_example.png'), full_page=False)
    page.screenshot(path=str(SHOTS / 'phone_full.png'), full_page=True)
    check('예시 카드가 처음부터 보임', 'AI로 만든 흔적이 보여요' in page.inner_text('#result'))
    check('소리로 듣기 버튼이 켜짐(tts 있음)', page.is_visible('[data-act="listen"]'))

    # 영상
    page.set_input_files('#file', str(SAMPLES / 'real.mp4'))
    page.wait_for_selector('.card.work', timeout=5000)
    page.screenshot(path=str(SHOTS / 'phone_working.png'))
    title, text = wait_result(page)
    calls = page.evaluate('window.__calls')
    c = calls[-1] if calls else {}
    check('6초 영상에서 장면 4장을 보냄', c.get('images') == 4, f"보낸 장수 {c.get('images')}, 종류 {set(c.get('types', []))}, 모델 {c.get('tier')}")
    check('요청문에 장면 시간이 들어감', '4번' in c.get('prompt', '') and '0:06' in c.get('prompt', ''))
    check('장면 점수 82 → 주황 판정', title == 'AI로 만든 흔적이 보여요', title)
    check('사기 주의 상자: 투자 권유는 "위험"으로', '돈 얘기가 나와요' in text)
    check('장면별 막대 4줄 + 미리보기 그림', page.locator('.tl li').count() == 4 and page.locator('.tl img').count() == 4)
    page.screenshot(path=str(SHOTS / 'phone_video_result.png'), full_page=True)

    page.click('[data-act="copy"]')
    page.wait_for_timeout(300)
    clip = page.evaluate('navigator.clipboard.readText()')
    check('결과 복사하기', '[진짜일까 검사 결과]' in clip and '장면별 AI 흔적' in clip, clip.replace('\n', ' / ')[:120])
    page.click('[data-act="listen"]')
    page.wait_for_timeout(200)
    spoken = page.evaluate('window.__spoken') or ''
    check('소리로 듣기에 결과 문장이 들어감', spoken.startswith('AI로 만든 흔적이 보여요'), spoken[:60])

    # AI 그림 설정값이 든 PNG
    page.set_input_files('#file', str(SAMPLES / 'sd.png'))
    title, text = wait_result(page)
    check('Stable Diffusion PNG → 빨강 "AI로 만든 기록"', title == 'AI로 만든 기록이 있어요', title)
    check('작은 사진은 1장만 보냄', page.evaluate('window.__calls.at(-1).images') == 1)

    # 큰 사진 → 네 조각 확대
    page.set_input_files('#file', str(SAMPLES / 'big.jpg'))
    title, text = wait_result(page)
    c = page.evaluate('window.__calls.at(-1)')
    check('큰 사진은 전체 + 네 조각 = 5장', c['images'] == 5 and '2~5번' in c['prompt'], f"{c['images']}장")
    page.screenshot(path=str(SHOTS / 'phone_image_result.png'), full_page=True)

    # 2) Claude 기능 없음(로그인 안 한 화면)
    ctx2 = b.new_context(viewport={'width': 390, 'height': 844})
    page2 = ctx2.new_page()
    page2.on('pageerror', lambda e: errors.append(str(e)))
    page2.goto(URL)
    page2.wait_for_timeout(500)
    check('Claude 없으면 소리 버튼 숨김', not page2.is_visible('[data-act="listen"]'))
    page2.set_input_files('#file', str(SAMPLES / 'camera.jpg'))
    title, text = wait_result(page2)
    check('Claude 없으면 파일 기록만 + 판단 어렵다고 말함', title == '파일 기록에는 AI 흔적이 없어요' and '로그인' in text, title)

    # 3) 넓은 화면·어두운 화면
    ctx3 = b.new_context(viewport={'width': 1280, 'height': 860}, color_scheme='dark')
    ctx3.add_init_script(MOCK)
    page3 = ctx3.new_page()
    page3.goto(URL)
    page3.wait_for_timeout(800)
    page3.screenshot(path=str(SHOTS / 'desktop_dark.png'))
    sw = page3.evaluate('document.documentElement.scrollWidth')
    check('넓은 화면에서 가로 넘침 없음', sw <= 1280, f'scrollWidth {sw}')
    sw2 = page.evaluate('document.documentElement.scrollWidth')
    check('휴대폰 화면에서 가로 넘침 없음', sw2 <= 390, f'scrollWidth {sw2}')

    check('스크립트 오류 없음', not errors, '; '.join(errors)[:300])
    b.close()

srv.shutdown()
print(f"\n{sum(results)}/{len(results)} 통과")
sys.exit(0 if all(results) else 1)
