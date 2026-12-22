// links.ts — 앱 밖으로 여는 주소

// 개인정보 처리방침 주소. 스토어 규칙상 앱 안에서도 열 수 있어야 해요.
// 따로 정하지 않으면 모델 주소(https://github.com/아이디/저장소/…)에서 저장소의 PRIVACY.md 주소를 만들어요.
// 아이디를 아직 바꾸지 않았으면(여기에-GitHub-아이디) 빈 값을 돌려줘서 링크를 숨겨요.
export function privacyUrl(own: string | undefined, modelUrl: string): string {
  const mine = (own ?? '').trim();
  if (/^https:\/\/\S+$/.test(mine)) return mine;
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\//.exec(modelUrl.trim());
  return m ? `https://github.com/${m[1]}/${m[2]}/blob/main/PRIVACY.md` : '';
}
