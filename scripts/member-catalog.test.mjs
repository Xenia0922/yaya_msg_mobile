import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(import.meta.dirname, '..');

function transpile(relPath) {
  const source = fs.readFileSync(path.join(root, relPath), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

const membersMod = { exports: {} };
vm.runInNewContext(transpile('src/utils/members.ts'), {
  exports: membersMod.exports,
  module: membersMod,
  require: () => {
    throw new Error('unexpected require');
  },
});

const catalogMod = { exports: {} };
vm.runInNewContext(transpile('src/utils/memberCatalog.ts'), {
  exports: catalogMod.exports,
  module: catalogMod,
  Intl,
  require: (id) => {
    if (id === './members') return membersMod.exports;
    throw new Error(`unexpected require: ${id}`);
  },
});

const {
  filterMembersByScope,
  summarizeMemberGroups,
  summarizeMemberTeams,
  filterCatalogMembers,
  searchUnfollowedCatalogMembers,
} = catalogMod.exports;

const fixtureMembers = [
  {
    id: '101',
    ownerName: '柏欣妤',
    groupName: 'SNH48',
    team: 'TEAM SII',
    pinyin: 'baixinyu',
    isInGroup: true,
    channelId: '5001',
  },
  {
    id: '102',
    ownerName: '芦馨怡',
    groupName: 'SNH48',
    team: 'TEAM NII',
    pinyin: 'luxinyi',
    isInGroup: true,
    channelId: '5002',
  },
  {
    id: '103',
    ownerName: '张语格',
    groupName: 'SNH48',
    team: '荣誉毕业生',
    pinyin: 'zhangyuge',
    isInGroup: false,
    channelId: '1360997',
  },
  {
    id: '201',
    ownerName: '曾艾佳',
    groupName: 'GNZ48',
    team: 'TEAM G',
    pinyin: 'zengaijia',
    isInGroup: true,
    channelId: '6001',
  },
  {
    id: '301',
    ownerName: '袁一琦',
    groupName: '明星殿堂',
    team: '明星殿堂',
    pinyin: 'yuanyiqi',
    isInGroup: false,
    channelId: '1345320',
  },
  {
    id: '999',
    ownerName: '牙口栗子',
    groupName: '作者',
    team: '',
    isInGroup: false,
  },
];

const plain = (v) => JSON.parse(JSON.stringify(v));

// 1. 仅区分「在团 / 全部」，并过滤掉作者署名元数据
const inScope = filterMembersByScope(fixtureMembers, 'in');
assert.deepEqual(plain(inScope.map((m) => m.id)), ['101', '102', '201']);
const allScope = filterMembersByScope(fixtureMembers, 'all');
assert.deepEqual(plain(allScope.map((m) => m.id)), ['101', '102', '103', '201', '301']);

// 2. 分团与队伍层级统计随在团/全部切换即时变化
assert.deepEqual(plain(summarizeMemberGroups(fixtureMembers, 'in')), [
  { group: 'SNH48', count: 2 },
  { group: 'GNZ48', count: 1 },
]);
assert.deepEqual(plain(summarizeMemberGroups(fixtureMembers, 'all')), [
  { group: 'SNH48', count: 3 },
  { group: 'GNZ48', count: 1 },
  { group: '明星殿堂', count: 1 },
]);
assert.deepEqual(plain(summarizeMemberTeams(fixtureMembers, 'in', 'SNH48')), [
  { team: 'TEAM SII', count: 1 },
  { team: 'TEAM NII', count: 1 },
]);
assert.deepEqual(plain(summarizeMemberTeams(fixtureMembers, 'all', 'SNH48')), [
  { team: 'TEAM SII', count: 1 },
  { team: 'TEAM NII', count: 1 },
  { team: '荣誉毕业生', count: 1 },
]);

// 3. 联动过滤（分团 + 队伍 + 仅看未关注 + 关键字）
const followedIds = new Set(['101']);
const unfollowedSnh = filterCatalogMembers(fixtureMembers, {
  scope: 'in',
  group: 'SNH48',
  team: 'ALL',
  unfollowedOnly: true,
  followedIds,
});
assert.deepEqual(plain(unfollowedSnh.map((m) => m.id)), ['102']);

// 4. 数据库热更新后，新增分团与新成员立即出现在统计与筛选结果中
const updatedMembers = [
  ...fixtureMembers,
  {
    id: '401',
    ownerName: '新人测试',
    groupName: 'CGT48',
    team: 'TEAM CII',
    pinyin: 'xinrenceshi',
    isInGroup: true,
    channelId: '7001',
  },
];
assert.deepEqual(plain(summarizeMemberGroups(updatedMembers, 'in')), [
  { group: 'SNH48', count: 2 },
  { group: 'GNZ48', count: 1 },
  { group: 'CGT48', count: 1 },
]);
assert.deepEqual(
  plain(
    filterCatalogMembers(updatedMembers, {
      scope: 'in',
      group: 'CGT48',
      team: 'TEAM CII',
    }).map((m) => m.id),
  ),
  ['401'],
);

// 5. 快速搜索未关注库结果优先返回在团成员，并包含全部匹配项
const searchHits = searchUnfollowedCatalogMembers(updatedMembers, 'y', followedIds);
assert.deepEqual(plain(searchHits.map((m) => m.id)), ['102', '103', '301']);

// 6. 对真实全量 members.json 验证无异常分类崩溃
const realMembers = JSON.parse(fs.readFileSync(path.join(root, 'assets/members.json'), 'utf8'));
const realInGroups = summarizeMemberGroups(realMembers, 'in');
assert.ok(realInGroups.some((g) => g.group === 'SNH48' && g.count > 0));
assert.ok(!realInGroups.some((g) => g.group === '作者'));
assert.ok(!summarizeMemberGroups(realMembers, 'all').some((g) => g.group === '作者'));

// 7. 拼音首字母匹配（兼容驼峰与空格拼音，并校验实时推送页使用 memberSearchText）
const { pinyinInitials, memberSearchText } = membersMod.exports;
assert.equal(pinyinInitials('ZhangYuGe'), 'zyg');
assert.equal(pinyinInitials('zhang yu ge'), 'zyg');
assert.equal(pinyinInitials('Bao-Yu-Xin'), 'byx');
assert.ok(
  memberSearchText({
    id: '1',
    ownerName: 'GNZ48-黄楚茵',
    pinyin: 'HuangChuYin',
    team: 'TEAM G',
    groupName: 'GNZ48',
  }).includes('hcy'),
);
assert.ok(
  memberSearchText({
    id: '2',
    ownerName: 'SNH48-张语格',
    pinyin: 'zhang yu ge',
    team: 'TEAM SII',
    groupName: 'SNH48',
  }).includes('zyg'),
);
const realtimeNotifySrc = fs.readFileSync(
  path.join(root, 'src/screens/RealtimeNotifyScreen.tsx'),
  'utf8',
);
assert.ok(
  realtimeNotifySrc.includes('memberSearchText(m)'),
  'RealtimeNotifyScreen should search members with memberSearchText for pinyin initials support',
);

console.log('成员数据库分级筛选与热更新同步测试通过');
