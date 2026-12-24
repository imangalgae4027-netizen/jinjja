// 진짜일까: 휴대폰용 APK에는 ARM 칩(64비트 arm64-v8a, 32비트 armeabi-v7a)만 넣어요.
// 안드로이드 휴대폰·태블릿은 사실상 모두 ARM이라, x86용(에뮬레이터·일부 크롬북)을 빼면 APK가 절반쯤 작아져요.
// GitHub Actions '안드로이드 점검'은 에뮬레이터에서 돌리려고 -PreactNativeArchitectures로 x86_64도 넣어 따로 빌드해요.
const { withGradleProperties } = require('expo/config-plugins');

const KEY = 'reactNativeArchitectures';
const VALUE = 'armeabi-v7a,arm64-v8a';

module.exports = function withArchitectures(config) {
  return withGradleProperties(config, cfg => {
    const props = cfg.modResults.filter(p => !(p.type === 'property' && p.key === KEY));
    props.push({ type: 'property', key: KEY, value: VALUE });
    cfg.modResults = props;
    return cfg;
  });
};
