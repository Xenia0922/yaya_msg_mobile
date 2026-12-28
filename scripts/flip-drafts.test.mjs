import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);

function compileTs(relPath) {
  const source = fs.readFileSync(path.resolve(relPath), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

const memStore = new Map();
const fakeAsyncStorage = {
  getItem: async (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: async (k, v) => {
    memStore.set(k, String(v));
  },
};

function runModule(code, extraRequire = {}) {
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id in extraRequire) return extraRequire[id];
      return require(id);
    },
  };
  vm.runInNewContext(code, sandbox);
  return /** @type {any} */ (mod.exports);
}

const tokenHashMod = runModule(compileTs('src/utils/tokenHash.ts'));
const flipDraftsMod = runModule(compileTs('src/services/flipDrafts.ts'), {
  '@react-native-async-storage/async-storage': fakeAsyncStorage,
  '../utils/tokenHash': tokenHashMod,
});

const formatMod = runModule(compileTs('src/utils/format.ts'));
const flipDeadlineMod = runModule(compileTs('src/utils/flipDeadline.ts'), {
  './format': formatMod,
});
const flipReminderMod = runModule(compileTs('src/services/flipReminder.ts'), {
  '../utils/flipDeadline': flipDeadlineMod,
  '../utils/notifications': { ensureNotificationPermission: async () => true },
  '../native/LocalReminder': {
    cancelAllLocalReminders: async () => true,
    scheduleLocalReminder: async () => true,
  },
});

const {
  restoreFlipSelection,
  upsertFlipDraft,
  removeFlipDraft,
  getFlipDraft,
  pruneFlipDrafts,
  loadFlipDrafts,
  saveFlipDrafts,
} = flipDraftsMod;
const { planFlipDeadlineReminders } = flipReminderMod;

// 1. Draft upsert / get / remove
let drafts = {};
drafts = upsertFlipDraft(drafts, {
  memberId: '1001',
  content: '今天公演开心吗',
  answerType: 2,
  privacyType: '1',
  cost: '60',
  updatedAt: 1000,
});
assert.equal(getFlipDraft(drafts, '1001')?.content, '今天公演开心吗');

const draft = getFlipDraft(drafts, '1001');
const tiers = [
  { answerType: 1, normalCost: 10, privateCost: 0, anonymityCost: 15 },
  { answerType: 2, normalCost: 40, privateCost: 55, anonymityCost: 65 },
];
assert.equal(restoreFlipSelection(draft, tiers).answerType, 2);
assert.equal(restoreFlipSelection(draft, tiers).cost, '60');
assert.equal(restoreFlipSelection({ ...draft, cost: '20' }, tiers).cost, '20');
assert.equal(
  restoreFlipSelection({ ...draft, answerType: 1, privacyType: '2' }, tiers).answerType,
  null,
);
assert.equal(restoreFlipSelection({ ...draft, answerType: 3 }, tiers).answerType, null);
assert.equal(restoreFlipSelection(null, tiers).cost, '10');
assert.equal(restoreFlipSelection(null, []).answerType, null);
assert.equal(
  getFlipDraft(pruneFlipDrafts({ ...drafts, bad: { content: null } }), '1001').content,
  draft.content,
);

// Whitespace content removes draft
drafts = upsertFlipDraft(drafts, {
  memberId: '1001',
  content: '   ',
  answerType: 2,
  privacyType: '1',
  cost: '60',
});
assert.equal(getFlipDraft(drafts, '1001'), null);

// 2. LRU cap at 50 entries
let many = {};
for (let i = 1; i <= 55; i += 1) {
  many = upsertFlipDraft(
    many,
    {
      memberId: String(i),
      content: `draft-${i}`,
      answerType: 1,
      privacyType: '1',
      cost: '18',
      updatedAt: i * 100,
    },
    50,
  );
}
const pruned = pruneFlipDrafts(many, 50);
assert.equal(Object.keys(pruned).length, 50);
assert.equal(getFlipDraft(pruned, '1'), null);
assert.equal(getFlipDraft(pruned, '55')?.content, 'draft-55');
const afterRemove = removeFlipDraft(pruned, '55');
assert.equal(getFlipDraft(afterRemove, '55'), null);

// AsyncStorage roundtrip
await saveFlipDrafts('tok_abc', afterRemove);
const loaded = await loadFlipDrafts('tok_abc');
assert.equal(getFlipDraft(loaded, '54')?.content, 'draft-54');

// 3. Deadline reminder planning (only status=1 unanswered flips, 24h & 3h alarms, max 20)
const nowMs = Date.UTC(2026, 10, 5, 10, 0, 0);
const qTimePending = Date.UTC(2026, 10, 1, 6, 0, 0); // deadline is 2026-11-08 16:00 UTC (Nov 9 00:00 +08)
const planned = planFlipDeadlineReminders(
  [
    { questionId: 'q_wait', memberName: '小王', status: 1, timestamp: qTimePending },
    { questionId: 'q_done', memberName: '小李', status: 2, timestamp: qTimePending },
    { questionId: 'q_refund', memberName: '小张', status: 3, timestamp: qTimePending },
    {
      questionId: 'q_expired',
      memberName: '小赵',
      status: 1,
      timestamp: Date.UTC(2026, 9, 1, 0, 0, 0),
    },
  ],
  nowMs,
);
assert.equal(planned.length, 2);
assert.equal(planned[0].id, 'flip_q_wait_24h');
assert.equal(planned[1].id, 'flip_q_wait_3h');
assert.ok(planned[0].triggerAtMs < planned[1].triggerAtMs);

console.log('翻牌草稿箱与七天到期提醒测试通过');
