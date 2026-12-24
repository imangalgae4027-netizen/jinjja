// 진짜일까: 항상 살펴보기(:watch)와 AI 엔진(:engine)은 앱 화면과 다른 프로세스에서 돌아요.
// 안드로이드는 프로세스마다 MainApplication.onCreate()를 부르는데, 그 프로세스들에는 React Native가 필요 없어요.
// 그래서 앱 화면 프로세스가 아니면 React Native를 켜지 않게 한 줄을 넣어요(메모리를 덜 쓰고, 켜질 때 생길 문제도 줄어요).
// 프로세스 이름은 안드로이드 9(API 28)부터는 getProcessName()으로, 그보다 예전 휴대폰에서는 /proc/self/cmdline에서 읽어요.
// 이름을 못 읽으면 예전처럼 다 켜요(앱 화면이 안 뜨는 일이 없게).
const { withMainApplication } = require('expo/config-plugins');

const MARK = 'jinjja-process-guard';
const NAME = String.raw`(if (android.os.Build.VERSION.SDK_INT >= 28) android.app.Application.getProcessName() else try { String(java.io.FileInputStream("/proc/self/cmdline").use { it.readBytes() }).substringBefore('\u0000').trim() } catch (e: Throwable) { "" })`;
const GUARD = `if (${NAME}.let { it.isNotEmpty() && it != packageName }) return`;

function addGuard(src) {
  if (src.includes(MARK)) return src;
  let out = src.replace(
    /(override fun onCreate\(\)\s*\{\s*\n(\s*)super\.onCreate\(\)[^\n]*\n)/,
    (all, head, indent) => `${head}${indent}// ${MARK}: 앱 화면 프로세스에서만 React Native를 켜요\n${indent}${GUARD}\n`,
  );
  out = out.replace(
    /(override fun onConfigurationChanged\(newConfig: Configuration\)\s*\{\s*\n(\s*)super\.onConfigurationChanged\(newConfig\)[^\n]*\n)/,
    (all, head, indent) => `${head}${indent}${GUARD}\n`,
  );
  return out;
}

const withProcessGuard = config =>
  withMainApplication(config, cfg => {
    if (cfg.modResults.language === 'kt') cfg.modResults.contents = addGuard(cfg.modResults.contents);
    return cfg;
  });

module.exports = withProcessGuard;
module.exports.addGuard = addGuard;
module.exports.GUARD = GUARD;
