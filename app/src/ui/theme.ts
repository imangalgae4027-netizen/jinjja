// theme.ts — 밝은 화면과 어두운 화면 두 가지. 차분한 청록을 중심으로, 상태는 색과 글로 함께 알려요.
import { useColorScheme } from 'react-native';

const light = {
  bg: '#f2f4f5', ink: '#111518', sub: '#56626b', rule: '#dde3e6',
  hero: '#0b5d63', acc: '#0b6b70', accSoft: '#e1f0ef', on: '#ffffff', soft: '#e9f2f2', card: '#ffffff',
  red: '#b93b0e', redbg: '#fdebe4', amber: '#965700', amberbg: '#fff2da', grey: '#5c6871', greybg: '#eceff1',
  green: '#0b7a5e', greenbg: '#e0f3ec', blue: '#2f5fa8', bluebg: '#e7eefa',
  lo: '#0e7279', mid: '#c27c0e', hi: '#c43a12', na: '#b4bcc1',
};
const dark: typeof light = {
  bg: '#0b1113', ink: '#e9eff1', sub: '#a3b1b7', rule: '#25333a',
  hero: '#0a3a3e', acc: '#5cc3c9', accSoft: '#123236', on: '#0b1113', soft: '#12262a', card: '#141e22',
  red: '#ff8a63', redbg: '#3b1a10', amber: '#f2b648', amberbg: '#352712', grey: '#a7b4b9', greybg: '#1f2c31',
  green: '#5fd3b0', greenbg: '#10302a', blue: '#8fb4f2', bluebg: '#172438',
  lo: '#4fb7bd', mid: '#e9a73a', hi: '#ff7a50', na: '#4a575d',
};

export type Palette = typeof light;

export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? dark : light;
}

// 카드에 쓰는 은은한 그림자(안드로이드는 elevation)
export const shadow = {
  shadowColor: '#000',
  shadowOpacity: 0.06,
  shadowRadius: 12,
  shadowOffset: { width: 0, height: 4 },
  elevation: 2,
} as const;
