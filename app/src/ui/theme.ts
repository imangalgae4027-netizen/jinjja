// theme.ts — 시제품과 같은 색. 밝은 화면과 어두운 화면 두 가지예요.
import { useColorScheme } from 'react-native';

const light = {
  bg: '#ffffff', ink: '#14161a', sub: '#4b5661', rule: '#d9dfe3',
  hero: '#0b5d63', acc: '#0b5d63', on: '#ffffff', soft: '#e7f2f2', card: '#ffffff',
  red: '#b8300b', redbg: '#fdebe5', amber: '#8f5400', amberbg: '#fdf1dc', grey: '#56616b', greybg: '#eef1f3',
  lo: '#0e7279', mid: '#c27c0e', hi: '#c43a12', na: '#b4bcc1',
};
const dark: typeof light = {
  bg: '#0d1416', ink: '#e8eef0', sub: '#a7b4b9', rule: '#27353a',
  hero: '#0a3a3e', acc: '#5cc3c9', on: '#0d1416', soft: '#12262a', card: '#152126',
  red: '#ff8a63', redbg: '#3b1a10', amber: '#f2b648', amberbg: '#352712', grey: '#a7b4b9', greybg: '#1f2c31',
  lo: '#4fb7bd', mid: '#e9a73a', hi: '#ff7a50', na: '#4a575d',
};

export type Palette = typeof light;

export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? dark : light;
}
