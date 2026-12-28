import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const source = readFileSync(new URL('../src/utils/announcement.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;

const mod = { exports: {} };
vm.runInNewContext(code, { module: mod, exports: mod.exports });

const {
  NOTICE_DEVICE_ID_KEY,
  compareVersions,
  buildAnnouncementSeenKey,
  resolveMaxShows,
  sanitizeHttpUrl,
  parseAnnouncementSeenStorage,
  evaluateAnnouncement,
  normalizeAnnouncementModal,
  isValidNoticeDeviceId,
  generateNoticeDeviceId,
  readNoticeDeviceId,
} = mod.exports;

// 1. compareVersions
assert.equal(compareVersions('2.13', '2.13.0'), 0);
assert.equal(compareVersions('v2.13.3', '2.13.1'), 1);
assert.equal(compareVersions('2.9.9', '2.10.0'), -1);
assert.equal(compareVersions('2.13.3-beta.1', '2.13.3'), 0);
assert.equal(compareVersions('2.13.3', 'invalid'), 0);

// 2. show=false or empty id never shows
assert.equal(
  evaluateAnnouncement({ show: false, id: 'a1' }, { appVersion: '2.13.3' }).shouldShow,
  false,
);
assert.equal(
  evaluateAnnouncement({ show: true, id: '' }, { appVersion: '2.13.3' }).shouldShow,
  false,
);

// 3. maxShows=1 (default) shows once then stops
{
  const notice = {
    show: true,
    id: 'n1',
    title: '公告标题',
    maxShows: 1,
    updatedAt: '2026-12-22T00:00:00.000Z',
  };
  const first = evaluateAnnouncement(notice, { appVersion: '2.13.3', seenCounts: {}, seenIds: [] });
  assert.equal(first.shouldShow, true);
  assert.equal(first.maxShows, 1);
  assert.equal(first.shownCount, 0);
  assert.equal(first.seenKey, 'n1@2026-12-22T00:00:00.000Z');

  const second = evaluateAnnouncement(notice, {
    appVersion: '2.13.3',
    seenCounts: { [first.seenKey]: 1 },
    seenIds: [first.seenKey],
  });
  assert.equal(second.shouldShow, false);
  assert.equal(second.shownCount, 1);
}

// 4. maxShows=3 shows exactly 3 times then stops
{
  const notice = { show: true, id: 'n3', title: '三次公告', maxShows: 3 };
  const seenCounts = {};
  for (let i = 1; i <= 3; i += 1) {
    const d = evaluateAnnouncement(notice, { appVersion: '2.13.3', seenCounts, seenIds: [] });
    assert.equal(d.shouldShow, true, `expected show on attempt ${i}`);
    assert.equal(d.shownCount, i - 1);
    seenCounts[d.seenKey] = (seenCounts[d.seenKey] || 0) + 1;
  }
  const fourth = evaluateAnnouncement(notice, { appVersion: '2.13.3', seenCounts, seenIds: [] });
  assert.equal(fourth.shouldShow, false);
  assert.equal(fourth.shownCount, 3);
}

// 5. maxShows=0 and legacy force=true always show regardless of seen counts
{
  const nZero = { show: true, id: 'nz', title: '常驻公告', maxShows: 0 };
  const dZero = evaluateAnnouncement(nZero, {
    appVersion: '2.13.3',
    seenCounts: { nz: 10 },
    seenIds: ['nz'],
  });
  assert.equal(dZero.shouldShow, true);
  assert.equal(dZero.maxShows, 0);

  const nForce = { show: true, id: 'nf', title: '强制公告', force: true };
  assert.equal(resolveMaxShows(nForce), 0);
  const dForce = evaluateAnnouncement(nForce, {
    appVersion: '2.13.3',
    seenCounts: { nf: 5 },
    seenIds: ['nf'],
  });
  assert.equal(dForce.shouldShow, true);
  assert.equal(dForce.maxShows, 0);

  // maxShows > 99 clamped to 99
  assert.equal(resolveMaxShows({ maxShows: 500 }), 99);
}

// 6. updatedAt reset restarts counter for same id
{
  const oldNotice = {
    show: true,
    id: 'same-id',
    title: '旧公告',
    maxShows: 1,
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const newNotice = {
    show: true,
    id: 'same-id',
    title: '新公告',
    maxShows: 1,
    updatedAt: '2026-12-22T00:00:00.000Z',
  };
  const oldKey = buildAnnouncementSeenKey(oldNotice);
  assert.equal(
    evaluateAnnouncement(oldNotice, { appVersion: '2.13.3', seenCounts: { [oldKey]: 1 } })
      .shouldShow,
    false,
  );
  const reset = evaluateAnnouncement(newNotice, {
    appVersion: '2.13.3',
    seenCounts: { [oldKey]: 1 },
  });
  assert.equal(reset.shouldShow, true);
  assert.equal(reset.shownCount, 0);
}

// 7. minVersion / maxVersion inclusive filtering
{
  const targeted = {
    show: true,
    id: 'ver-target',
    title: '定向版本公告',
    minVersion: '2.12.0',
    maxVersion: '2.13.1',
  };
  assert.equal(evaluateAnnouncement(targeted, { appVersion: '2.11.9' }).shouldShow, false);
  assert.equal(evaluateAnnouncement(targeted, { appVersion: '2.12.0' }).shouldShow, true);
  assert.equal(evaluateAnnouncement(targeted, { appVersion: '2.13.0' }).shouldShow, true);
  assert.equal(evaluateAnnouncement(targeted, { appVersion: '2.13.1' }).shouldShow, true);
  assert.equal(evaluateAnnouncement(targeted, { appVersion: '2.13.2' }).shouldShow, false);
  assert.equal(evaluateAnnouncement(targeted, { appVersion: '2.13.3' }).shouldShow, false);
}

// 8. Legacy seenIds migration
{
  const migrated = parseAnnouncementSeenStorage(
    JSON.stringify(['legacy-a', 'legacy-b@2026-01-01']),
  );
  assert.deepEqual([...migrated.seenIds], ['legacy-a', 'legacy-b@2026-01-01']);
  assert.deepEqual({ ...migrated.seenCounts }, { 'legacy-a': 1, 'legacy-b@2026-01-01': 1 });

  const dLegacy = evaluateAnnouncement(
    { show: true, id: 'legacy-a', title: '迁移公告', maxShows: 1 },
    { appVersion: '2.13.3', seenCounts: migrated.seenCounts, seenIds: migrated.seenIds },
  );
  assert.equal(dLegacy.shouldShow, false);
  assert.equal(dLegacy.shownCount, 1);

  const dLegacyMax2 = evaluateAnnouncement(
    { show: true, id: 'legacy-a', title: '迁移公告', maxShows: 2 },
    { appVersion: '2.13.3', seenCounts: migrated.seenCounts, seenIds: migrated.seenIds },
  );
  assert.equal(dLegacyMax2.shouldShow, true);
  assert.equal(dLegacyMax2.shownCount, 1);

  const v2 = parseAnnouncementSeenStorage(
    JSON.stringify({ version: 2, seenIds: ['x'], seenCounts: { x: 3, y: 2 } }),
  );
  assert.equal(v2.seenCounts.x, 3);
  assert.equal(v2.seenCounts.y, 2);
  assert.equal(v2.seenIds.includes('y'), true);

  const corrupt = parseAnnouncementSeenStorage('{not-json');
  assert.deepEqual([...corrupt.seenIds], []);
  assert.deepEqual({ ...corrupt.seenCounts }, {});
}

// 9. normalizeAnnouncementModal & URL sanitization
{
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeHttpUrl('https://seine48.com/#download'), 'https://seine48.com/#download');
  const modal = normalizeAnnouncementModal({
    show: true,
    id: 'm1',
    header: '维护通知',
    title: '重要提醒',
    fullContent: '第一行\\n第二行',
    imageUrl: 'javascript:evil',
    link: 'https://seine48.com/',
    tone: 'warning',
    maxShows: 0,
  });
  assert.equal(modal.content, '第一行\n第二行');
  assert.equal(modal.imageUrl, '');
  assert.equal(modal.link, 'https://seine48.com/');
  assert.equal(modal.linkLabel, '查看详情');
  assert.equal(modal.tone, 'warning');
  assert.equal(modal.force, true);
  assert.equal(modal.maxShows, 0);
}

// 10. startAt / endAt scheduling window, empty-content guard, and CRLF normalization
{
  const startMs = Date.parse('2026-12-22T10:00:00.000Z');
  const endMs = Date.parse('2026-12-23T10:00:00.000Z');
  const scheduled = {
    show: true,
    id: 'sched-1',
    title: '限时公告',
    startAt: '2026-12-22T10:00:00.000Z',
    endAt: '2026-12-23T10:00:00.000Z',
  };
  assert.equal(
    evaluateAnnouncement(scheduled, { appVersion: '2.13.3', nowMs: startMs - 1 }).shouldShow,
    false,
  );
  assert.equal(
    evaluateAnnouncement(scheduled, { appVersion: '2.13.3', nowMs: startMs }).shouldShow,
    true,
  );
  assert.equal(
    evaluateAnnouncement(scheduled, { appVersion: '2.13.3', nowMs: endMs }).shouldShow,
    true,
  );
  assert.equal(
    evaluateAnnouncement(scheduled, { appVersion: '2.13.3', nowMs: endMs + 1 }).shouldShow,
    false,
  );
  assert.equal(
    evaluateAnnouncement(
      { show: true, id: 'sched-bad', title: '无效时间', startAt: 'not-a-date', endAt: 'bad' },
      { appVersion: '2.13.3', nowMs: startMs },
    ).shouldShow,
    true,
  );

  // empty-content guard (including whitespace-only and sanitized invalid URLs)
  assert.equal(
    evaluateAnnouncement({ show: true, id: 'empty-1' }, { appVersion: '2.13.3' }).shouldShow,
    false,
  );
  assert.equal(
    evaluateAnnouncement(
      {
        show: true,
        id: 'empty-2',
        title: '   ',
        fullContent: '\r\n  \r',
        imageUrl: 'javascript:evil()',
        link: 'ftp://invalid',
      },
      { appVersion: '2.13.3' },
    ).shouldShow,
    false,
  );

  // CRLF / CR normalization & trimming
  const crlfModal = normalizeAnnouncementModal({
    show: true,
    id: 'crlf-1',
    fullContent: '  第一行\r\n第二行\r第三行\\r\\n第四行  ',
  });
  assert.equal(crlfModal.content, '第一行\n第二行\n第三行\n第四行');
}

// 9. anonymous notice device id generation & validation
{
  assert.equal(NOTICE_DEVICE_ID_KEY, '@yaya_notice_device_id');
  const id1 = generateNoticeDeviceId();
  const id2 = generateNoticeDeviceId();
  assert.equal(isValidNoticeDeviceId(id1), true);
  assert.equal(isValidNoticeDeviceId(id2), true);
  assert.notEqual(id1, id2);
  assert.equal(isValidNoticeDeviceId('short'), false);
  assert.equal(isValidNoticeDeviceId('bad id with spaces'), false);
  assert.equal(isValidNoticeDeviceId(null), false);
}

let writes = 0;
let stored = null;
const storage = {
  async getItem() {
    return stored;
  },
  async setItem(key, value) {
    assert.equal(key, NOTICE_DEVICE_ID_KEY);
    writes++;
    stored = value;
  },
};
const first = await readNoticeDeviceId(storage);
assert.ok(isValidNoticeDeviceId(first));
assert.equal(
  await readNoticeDeviceId({
    ...storage,
    async getItem() {
      throw new Error();
    },
  }),
  '',
);
assert.equal(await readNoticeDeviceId(storage), first);
assert.equal(writes, 1);
console.log('announcement.test.mjs: ALL TESTS PASSED');
