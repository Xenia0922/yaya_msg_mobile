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

function loadTsModule(relPath, mocks = {}) {
  const mod = { exports: {} };
  vm.runInNewContext(transpile(relPath), {
    exports: mod.exports,
    module: mod,
    URL,
    Date,
    Intl,
    require: (id) => {
      if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
      throw new Error(`unexpected require: ${id}`);
    },
  });
  return mod.exports;
}

const membersMod = loadTsModule('src/utils/members.ts');
const socialMod = loadTsModule('src/utils/socialRelations.ts', {
  './data': {
    normalizeUrl: (u) => {
      const s = String(u || '').trim();
      if (!s) return '';
      if (/^https?:\/\//i.test(s)) return s;
      return `https://source.48.cn${s.startsWith('/') ? s : `/${s}`}`;
    },
  },
  './members': membersMod,
});

const {
  parseSelfRelationCounts,
  parseSocialRelationPage,
  mergeSocialRelationPages,
  applyFollowChangeToLists,
  filterSocialRelations,
} = socialMod;

// 1. Parse self following/followers counts
const counts = parseSelfRelationCounts({
  content: {
    userInfo: {
      friends: 42,
      followers: 17,
    },
  },
});
assert.equal(counts.followingCount, 42);
assert.equal(counts.followersCount, 17);

// 2. Parse following list (both idol and fan)
const memberIdSet = new Set(['1001']);
const followingPage = parseSocialRelationPage(
  {
    content: {
      next: 9988,
      list: [
        {
          createAt: 1730000000000,
          myFollower: false,
          userInfo: {
            userId: 1001,
            nickname: 'GNZ48-黄楚茵',
            avatar: '/mediasource/avatar/hcy.jpg',
            isStar: 1,
            userRole: 3,
            level: 10,
          },
        },
        {
          createAt: 1730000001,
          myFollower: true,
          userInfo: {
            userId: 2002,
            nickname: '某位聚聚',
            avatar: 'https://source.48.cn/fan.jpg',
            isStar: 0,
            userRole: 0,
            level: 6,
            signature: '一起看公演',
          },
        },
      ],
    },
  },
  'following',
  memberIdSet,
);
assert.equal(followingPage.nextCursor, '9988');
assert.equal(followingPage.items.length, 2);
assert.equal(followingPage.items[0].isStar, true);
assert.equal(followingPage.items[0].following, true);
assert.equal(followingPage.items[0].mutual, false);
assert.equal(followingPage.items[0].avatar, 'https://source.48.cn/mediasource/avatar/hcy.jpg');
assert.equal(followingPage.items[1].isStar, false);
assert.equal(followingPage.items[1].mutual, true);
assert.equal(followingPage.items[1].createAt, 1730000001000);

// 3. Parse followers list (unfollowed vs mutual)
const followersPage = parseSocialRelationPage(
  {
    content: {
      next: 0,
      list: [
        {
          createAt: 1730000005000,
          myFriend: false,
          userInfo: {
            userId: 3003,
            nickname: '新粉丝聚聚',
            avatar: '',
            isStar: false,
            userRole: 0,
            level: 3,
          },
        },
        {
          createAt: 1730000004000,
          myFriend: true,
          userInfo: {
            userId: 2002,
            nickname: '某位聚聚',
            avatar: 'https://source.48.cn/fan.jpg',
            isStar: false,
            userRole: 0,
            level: 6,
          },
        },
      ],
    },
  },
  'followers',
  memberIdSet,
);
assert.equal(followersPage.nextCursor, '');
assert.equal(followersPage.items[0].following, false);
assert.equal(followersPage.items[0].followedBy, true);
assert.equal(followersPage.items[0].mutual, false);
assert.equal(followersPage.items[1].mutual, true);

// 4. Follow back & unfollow sync across both lists
const afterFollowBack = applyFollowChangeToLists(
  followingPage.items,
  followersPage.items,
  followersPage.items[0],
  true,
);
assert.equal(afterFollowBack.followingList.length, 3);
assert.equal(afterFollowBack.followingList[0].userId, '3003');
assert.equal(afterFollowBack.followingList[0].mutual, true);
assert.equal(afterFollowBack.followersList[0].following, true);
assert.equal(afterFollowBack.followersList[0].mutual, true);

const afterUnfollow = applyFollowChangeToLists(
  afterFollowBack.followingList,
  afterFollowBack.followersList,
  afterFollowBack.followingList[0],
  false,
);
assert.equal(afterUnfollow.followingList.length, 2);
assert.equal(afterUnfollow.followersList[0].following, false);
assert.equal(afterUnfollow.followersList[0].mutual, false);

// 5. Merge pages deduplicates by userId
const merged = mergeSocialRelationPages(followingPage.items, [
  followingPage.items[1],
  followersPage.items[0],
]);
assert.equal(merged.length, 3);

// 6. Filter by role, relation, and pinyin initials
const membersByUserId = new Map([
  [
    '1001',
    {
      id: '1001',
      ownerName: 'GNZ48-黄楚茵',
      pinyin: 'HuangChuYin',
      team: 'TEAM G',
      groupName: 'GNZ48',
    },
  ],
]);
assert.equal(
  filterSocialRelations(followingPage.items, { filter: 'idol', query: '', membersByUserId }).length,
  1,
);
assert.equal(
  filterSocialRelations(followingPage.items, { filter: 'fan', query: '', membersByUserId }).length,
  1,
);
assert.equal(
  filterSocialRelations(followingPage.items, { filter: 'mutual', query: '', membersByUserId })
    .length,
  1,
);
assert.equal(
  filterSocialRelations(followersPage.items, { filter: 'unfollowed', query: '', membersByUserId })
    .length,
  1,
);
assert.equal(
  filterSocialRelations(followingPage.items, { filter: 'all', query: 'hcy', membersByUserId })
    .length,
  1,
  'should match member by pinyin initials',
);

// 7. Contract check: Pocket48 API endpoints & Settings entry
const pocketApiSrc = fs.readFileSync(path.join(root, 'src/api/pocket48.ts'), 'utf8');
assert.ok(pocketApiSrc.includes('/user/api/v1/friendships/friends'));
assert.ok(pocketApiSrc.includes('/user/api/v1/friendships/followers'));
const settingsSrc = fs.readFileSync(path.join(root, 'src/screens/SettingsScreen.tsx'), 'utf8');
assert.ok(settingsSrc.includes('SocialRelationsScreen'));

console.log('✅ social-relations.test.mjs passed');
