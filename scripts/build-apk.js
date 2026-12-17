#!/usr/bin/env node
// Build Android release APK and auto-copy to APK folder with versioned name

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const projectRoot = path.join(__dirname, '..');
const androidDir = path.join(projectRoot, 'android');
const apkOutputDir = path.resolve(process.env.YAYA_APK_OUTPUT || 'E:/yymsg/APK');
const noCopy = process.argv.includes('--no-copy');
const pkg = require(path.join(projectRoot, 'package.json'));
const appJson = require(path.join(projectRoot, 'app.json'));
const { writeBuildChannel, detectFlavor, channelFile } = require('./write-build-channel');
const requestedFlavor = detectFlavor();
if (!['plus', 'public'].includes(requestedFlavor))
  throw new Error('YAYA_FLAVOR 必须为 plus 或 public');
const FLAVOR = requestedFlavor === 'plus' ? 'plus' : '';
const originalChannel = fs.readFileSync(channelFile, 'utf8');
let channelRestored = false;
const restoreChannel = () => {
  if (channelRestored) return;
  channelRestored = true;
  try {
    fs.writeFileSync(channelFile, originalChannel);
  } catch {}
};
process.on('SIGINT', () => {
  restoreChannel();
  process.exit(130);
});
process.on('SIGTERM', () => {
  restoreChannel();
  process.exit(143);
});
process.on('exit', restoreChannel);

console.log('🔨 Building Android release APK...');
const gradleCmd = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
// 出包铁律：必须 parallel=false（沙箱/部分机器上并行会触发 node_modules 库中间文件锁竞争，随机 AccessDenied）
// 快速验证（只出一个 ABI + 不打包 universal）：
//   YAYA_ABIS=x86_64 YAYA_UNIVERSAL=false node scripts/build-apk.js
//   全量 4 包 + Compose dexing 约 15 分钟；单 ABI 约 1-2 分钟
const abiList = String(process.env.YAYA_ABIS || 'arm64-v8a,x86_64').trim();
const extraProps = [
  `-Pyaya.flavor=${requestedFlavor}`,
  `-Pyaya.abis=${abiList}`,
  process.env.YAYA_UNIVERSAL ? `-Pyaya.universal=${process.env.YAYA_UNIVERSAL}` : '',
]
  .filter(Boolean)
  .join(' ');
const gradleArgs = [
  'assembleRelease',
  '--max-workers=1',
  '-Dorg.gradle.daemon=true',
  '-Dorg.gradle.parallel=false',
  extraProps,
]
  .filter(Boolean)
  .join(' ');
if (extraProps) console.log(`   （附加 gradle 参数：${extraProps}）`);
let buildFailed = false;
try {
  console.log(`   渠道写入 buildChannel.ts ← ${writeBuildChannel(requestedFlavor)}`);
  execSync(`${gradleCmd} ${gradleArgs}`, {
    cwd: androidDir,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: process.env.NODE_ENV || 'production' },
  });
} catch (e) {
  console.error('❌ Build failed');
  buildFailed = true;
} finally {
  restoreChannel();
}
if (buildFailed) process.exit(1);

const version = String(appJson?.expo?.version || pkg.version);
const apkDir = path.join(androidDir, 'app/build/outputs/apk/release');

// 成品名分版：YAYA_FLAVOR=plus → yaya-msg-mobile-plus-v<version>-v8a.apk；
// 不传 → yaya-msg-mobile-v<version>-v8a.apk（普通版）
if (FLAVOR === 'plus') console.warn('\n⚠️  当前产物为 plus 内部构建版，不得公开分发。\n');
const baseName = FLAVOR ? `yaya-msg-mobile-${FLAVOR}` : 'yaya-msg-mobile';
if (FLAVOR) console.log(`   （打包版本：${FLAVOR}）`);

// v2.6.4 起启用 ABI 分包：arm64-v8a / armeabi-v7a / x86_64 / universal(全量)
const abiSplits = abiList
  .split(',')
  .map((abi) => abi.trim())
  .filter(Boolean);
const universalEnabled = String(process.env.YAYA_UNIVERSAL || 'true').toLowerCase() === 'true';

if (noCopy) {
  console.log('✅ Build finished (--no-copy: skipped copying APKs).');
  process.exit(0);
}

// Ensure APK output dir exists
if (!fs.existsSync(apkOutputDir)) {
  fs.mkdirSync(apkOutputDir, { recursive: true });
}

const copied = [];
const missing = [];
const fileExists = (f) => fs.existsSync(f);

for (const abi of abiSplits) {
  const src = path.join(apkDir, `app-${abi}-release.apk`);
  if (!fileExists(src)) {
    missing.push(abi);
    continue;
  }
  const abiTag = abi === 'arm64-v8a' ? 'v8a' : abi === 'x86_64' ? 'x64' : 'v7a';
  const destName = `${baseName}-v${version}-${abiTag}.apk`;
  const destApk = path.join(apkOutputDir, destName);
  fs.copyFileSync(src, destApk);
  copied.push({ abi, file: destApk });
}

const universalSrc = path.join(apkDir, 'app-universal-release.apk');
if (universalEnabled && fileExists(universalSrc)) {
  const destName = `${baseName}-v${version}-universal.apk`;
  const destApk = path.join(apkOutputDir, destName);
  fs.copyFileSync(universalSrc, destApk);
  copied.push({ abi: 'universal', file: destApk });
}

if (missing.length || (universalEnabled && !fileExists(universalSrc))) {
  console.error(
    `❌ Expected APK output missing: ${[...missing, ...(universalEnabled && !fileExists(universalSrc) ? ['universal'] : [])].join(', ')}`,
  );
  process.exit(1);
}

if (copied.length === 0) {
  console.error('❌ No APK found at', apkDir);
  process.exit(1);
}

for (const c of copied) {
  const sizeMB = (fs.statSync(c.file).size / 1024 / 1024).toFixed(1);
  console.log(`✅ [${c.abi}] APK copied to: ${c.file} (${sizeMB} MB)`);
}
