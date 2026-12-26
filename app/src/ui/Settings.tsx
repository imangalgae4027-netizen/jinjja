// Settings.tsx — 첫 화면 아래 '설정과 정보'(눌러서 펼쳐요): 화면 구석 표시, AI 모델, 어떻게 판단하는지, 도움 전화
import { useState } from 'react';
import { Linking, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { addQuickTile, badgeBig, badgeOn, setBadge, setBadgeBig } from '../ai/monitor';
import type { ModelState } from '../ai/models';
import { ModelCard } from './ModelCard';
import { shadow, type Palette } from './theme';

const WAYS: [string, string][] = [
  ['파일 기록', "파일 안에 'AI로 만들었다'는 기록(C2PA 등)이 있는지 봐요. 있으면 가장 확실해요."],
  ['폰 안 AI 모델', '휴대폰 안의 AI 판별 모델이 장면이 AI로 만든 것과 얼마나 비슷한지 봐요.'],
  ['AI 표시 찾기', "화면에 'AI 생성', 'AI 정보'처럼 플랫폼이 붙인 표시가 있는지 글자를 읽어 확인해요."],
  ['돈 얘기 확인', '투자, 송금, 앱 설치 권유가 보이면 AI인지와 상관없이 알려 드려요.'],
  ['애매하면 애매하다고', "AI인지 아닌지 가르기 어려운 장면은 '판단이 어려워요'라고 따로 알려 드려요."],
  ['스스로 배우기', '정답이 확실한 장면이 생길 때마다 이 폰의 AI가 배우고, 매주 새로 학습한 모델도 받아요.'],
];

export function Settings({ p, model, onChanged, monitor, privacyUrl }: {
  p: Palette; model: ModelState; onChanged: () => void; monitor: boolean; privacyUrl: string;
}) {
  const [open, setOpen] = useState(false);
  const [badge, setBadgeState] = useState(badgeOn());
  const [big, setBigState] = useState(badgeBig());
  const [tile, setTile] = useState('');
  return (
    <View style={s.wrap}>
      <Pressable
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [s.head, shadow, { backgroundColor: p.card }, pressed && s.pressed]}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text style={[s.headText, { color: p.ink }]}>설정과 정보</Text>
        <Text style={[s.headSub, { color: p.acc }]}>{open ? '접기' : '펼치기'}</Text>
      </Pressable>
      {open ? (
        <>
          {monitor ? (
            <View style={[s.card, shadow, { backgroundColor: p.card }]}>
              <View style={s.row}>
                <View style={s.flex}>
                  <Text style={[s.h3, { color: p.ink }]}>화면 구석 표시</Text>
                  <Text style={[s.small, { color: p.sub }]}>손가락으로 끌어서 옮길 수 있고, 누르면 이 앱이 열려요.</Text>
                </View>
                <Switch
                  value={badge}
                  onValueChange={v => { setBadgeState(v); setBadge(v); }}
                  trackColor={{ true: p.acc, false: p.rule }}
                  accessibilityLabel="화면 구석 표시"
                />
              </View>
              <View style={[s.row, s.rowGap]}>
                <View style={s.flex}>
                  <Text style={[s.h3, { color: p.ink }]}>표시 크게 보기</Text>
                  <Text style={[s.small, { color: p.sub }]}>화면 구석 표시의 글씨를 더 크게 보여 드려요.</Text>
                </View>
                <Switch
                  value={big}
                  onValueChange={v => { setBigState(v); setBadgeBig(v); }}
                  trackColor={{ true: p.acc, false: p.rule }}
                  accessibilityLabel="표시 크게 보기"
                />
              </View>
              <View style={s.rowGap}>
                <Text style={[s.h3, { color: p.ink }]}>알림창에서 켜고 끄기</Text>
                <Text style={[s.small, { color: p.sub }]}>알림창(빠른 설정)에 '진짜일까' 단추를 두면 앱을 열지 않고 켜고 끌 수 있어요.</Text>
                <Pressable
                  onPress={() => { addQuickTile().then(r => setTile(r.text)).catch(() => {}); }}
                  style={({ pressed }) => [s.btn, { borderColor: p.acc }, pressed && s.pressed]}
                  accessibilityRole="button"
                >
                  <Text style={[s.btnText, { color: p.acc }]}>알림창에 추가하기</Text>
                </Pressable>
                {tile ? <Text style={[s.small, s.li, { color: p.ink }]} accessibilityLiveRegion="polite">{tile}</Text> : null}
              </View>
            </View>
          ) : null}
          <ModelCard p={p} m={model} onChanged={onChanged} />
          <View style={[s.card, shadow, { backgroundColor: p.card }]}>
            <Text style={[s.h3, { color: p.ink }]}>이렇게 살펴봐요</Text>
            {WAYS.map(([t, d]) => (
              <View key={t} style={s.way}>
                <Text style={[s.wayTitle, { color: p.ink }]}>{t}</Text>
                <Text style={[s.small, { color: p.sub }]}>{d}</Text>
              </View>
            ))}
            <Text style={[s.honest, { color: p.acc }]}>어떤 방법도 100% 맞히지는 못해요. 그래서 진짜일까는 "진짜예요"라고 말하지 않아요.</Text>
          </View>
          <View style={[s.card, shadow, { backgroundColor: p.card }]}>
            <Text style={[s.h3, { color: p.ink }]}>알아 두세요</Text>
            {[
              '사진과 영상은 휴대폰 밖으로 나가지 않아요. 분석은 모두 휴대폰 안에서 해요.',
              '링크는 아직 검사할 수 없어요. 영상은 화면 녹화를, 사진은 캡처를 해서 골라 주세요.',
              '목소리가 AI인지는 아직 살펴보지 못해요.',
              '사기가 의심되면 112(경찰), 1332(금융감독원), 118(한국인터넷진흥원)에 전화하세요.',
            ].map(x => <Text key={x} style={[s.small, s.li, { color: p.ink }]}>• {x}</Text>)}
            {privacyUrl ? (
              <Pressable onPress={() => { Linking.openURL(privacyUrl).catch(() => {}); }} accessibilityRole="link" style={s.link}>
                <Text style={[s.linkText, { color: p.acc }]}>개인정보 처리방침 보기</Text>
              </Pressable>
            ) : null}
          </View>
        </>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginTop: 16 },
  flex: { flex: 1 },
  head: { borderRadius: 20, minHeight: 60, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headText: { fontSize: 19, fontWeight: '800' },
  headSub: { fontSize: 16, fontWeight: '700' },
  pressed: { opacity: 0.85 },
  card: { borderRadius: 24, padding: 18, marginTop: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowGap: { marginTop: 16 },
  btn: { marginTop: 10, minHeight: 48, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  btnText: { fontSize: 17, fontWeight: '800' },
  h3: { fontSize: 19, fontWeight: '800', marginBottom: 4 },
  small: { fontSize: 15, lineHeight: 22 },
  li: { marginTop: 8 },
  way: { marginTop: 12 },
  wayTitle: { fontSize: 17, fontWeight: '800', marginBottom: 2 },
  honest: { fontSize: 17, lineHeight: 25, fontWeight: '800', marginTop: 16 },
  link: { marginTop: 14, minHeight: 44, justifyContent: 'center' },
  linkText: { fontSize: 16, fontWeight: '700', textDecorationLine: 'underline' },
});
