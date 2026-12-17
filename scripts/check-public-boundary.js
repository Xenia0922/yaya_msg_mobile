#!/usr/bin/env node
/**
 * 公开分支（public）边界守卫（check 门禁的一部分）：
 *   1. 校验 src/constants/buildChannel.ts 处于默认 public 渠道（BUILD_CHANNEL='public'、BUILD_TAG=''），
 *      防止权限版临时编译标记残留后误提交或误发布。
 *   2. 当位于 public 分支时，禁止任何权限版专属文件被 git 跟踪（ls-files）或暂存（diff --cached），
 *      避免 `git add -A` 误将 plus 专属实现带入公开仓库；
 *      若这些文件仅以未跟踪形式保留在本地工作区（用于本地打 plus 包），仅打印提示并放行。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const allowPlusChannel = process.argv.includes('--allow-plus-channel');

const PLUS_ONLY_PATHS = [
  'src/screens/PresenceProbeScreen.tsx',
  'src/native/PocketNimPresenceProbe.ts',
  'src/services/presenceProbeApi.ts',
  'android/app/src/main/java/com/yk1z/yayamsg/nim/PocketNimPresenceProbeModule.kt',
];

const fail = (msg) => {
  console.error(`❌ [check-public-boundary] ${msg}`);
  process.exit(1);
};

/** @param {string[]} args */
function runGit(args) {
  const res = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (res.error || res.status !== 0) return null;
  return String(res.stdout || '').trim();
}

// 1. 校验 buildChannel.ts 处于干净的 public 默认态
const buildChannelPath = path.join(root, 'src/constants/buildChannel.ts');
if (!fs.existsSync(buildChannelPath)) {
  fail('缺少 src/constants/buildChannel.ts');
}
const channelSrc = fs.readFileSync(buildChannelPath, 'utf8');
const chMatch = channelSrc.match(/BUILD_CHANNEL[^=]*=\s*'([^']*)'/);
const tagMatch = channelSrc.match(/BUILD_TAG[^=]*=\s*'([^']*)'/);
const channel = chMatch ? chMatch[1] : '';
const tag = tagMatch ? tagMatch[1] : '';

if (!allowPlusChannel && (channel !== 'public' || tag !== '')) {
  fail(
    `buildChannel.ts 当前为 channel='${channel || '(empty)'}', tag='${tag}'，公版工作区必须保持 channel='public', tag=''`,
  );
}

// 2. 在非 plus/ci-build 分支（含 public、PR detached HEAD、ios-build-test）检查 plus 专属文件是否被跟踪或暂存
const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
if (!allowPlusChannel && branch !== 'plus' && branch !== 'ci-build') {
  const trackedRaw = runGit(['ls-files', '--', ...PLUS_ONLY_PATHS]) || '';
  const stagedRaw = runGit(['diff', '--cached', '--name-only', '--', ...PLUS_ONLY_PATHS]) || '';
  const tracked = trackedRaw ? trackedRaw.split(/\r?\n/).filter(Boolean) : [];
  const staged = stagedRaw ? stagedRaw.split(/\r?\n/).filter(Boolean) : [];
  const violations = Array.from(new Set([...tracked, ...staged]));
  if (violations.length > 0) {
    fail(
      `public 分支检测到权限版专属文件已被跟踪或暂存，禁止提交至公开分支:\n  - ${violations.join('\n  - ')}`,
    );
  }
  const untrackedLocal = PLUS_ONLY_PATHS.filter((p) => fs.existsSync(path.join(root, p)));
  if (untrackedLocal.length > 0) {
    console.log(
      `ℹ️  [check-public-boundary] 本地保留 ${untrackedLocal.length} 个未跟踪的 plus 专属文件（仅用于本地构建，请勿 git add）`,
    );
  }
}

console.log(
  `✅ [check-public-boundary] 边界校验通过 (branch=${branch || 'unknown'}, channel=${channel}, tag=${tag || '(empty)'})`,
);
