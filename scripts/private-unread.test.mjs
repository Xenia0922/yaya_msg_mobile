import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const source = readFileSync(new URL('../src/utils/privateUnread.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const module = { exports: {} };
vm.runInNewContext(code, { module, exports: module.exports });
const { privateUnreadCount, sumPrivateConversationUnread, resolvePrivateUnreadCount } =
  module.exports;
assert.equal(privateUnreadCount({ content: { noreadNum: 7 } }), 7);
assert.equal(privateUnreadCount({ content: { unreadNum: '3' } }), 3);
assert.equal(privateUnreadCount({ content: { userMessageNum: 4 } }), 4);
assert.equal(
  privateUnreadCount({ content: { userMessageList: [{ noreadNum: 2 }, { unreadNum: '3' }] } }),
  5,
);
assert.equal(
  sumPrivateConversationUnread([{ noreadNum: 1 }, { noreadNum: '2' }, { noreadNum: -1 }]),
  3,
);
assert.equal(privateUnreadCount({ content: 0 }), 0);
assert.equal(privateUnreadCount({ data: '5' }), 5);
assert.equal(privateUnreadCount({ content: { messageNum: 9 } }), 9);
assert.equal(privateUnreadCount({ content: { unreadMessageNum: '2' } }), 2);
assert.equal(privateUnreadCount({ content: {} }), null);
assert.equal(privateUnreadCount({ content: { unreadNum: -1 } }), null);
assert.equal(
  privateUnreadCount({ content: { atme: 3, comment: 2, notice: 1, user: 4 } }),
  4,
  '官方 MsgBoxUnRead.user 应作为私信未读数优先读取',
);
assert.equal(
  privateUnreadCount({ content: { atme: 3, user: 0 } }),
  0,
  '官方 MsgBoxUnRead.user 为 0 时不得回退其他字段',
);
assert.equal(
  privateUnreadCount({ content: { user: { id: 'u1' }, num: 5 } }),
  5,
  'content.user 为对象时不得被当作未读数字段',
);

// resolvePrivateUnreadCount
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, success: true, content: { userMessageList: [] } },
    { status: 200, success: true, content: { unreadNum: 3 } },
  ),
  3,
  '空列表不得覆盖正数 getUnreadMessageCount()',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, success: true, content: { userMessageList: [] } },
    { status: 200, success: true, content: { atme: 3, comment: 2, notice: 1, user: 4 } },
  ),
  4,
  '显式 user 字段应覆盖空列表',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, success: true, content: { userMessageList: [] } },
    { status: 200, success: true, content: { num: 9 } },
  ),
  0,
  '泛化回退字段不得覆盖有效空私信列表 (listUnread === 0)',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, success: true, content: { userMessageList: [] } },
    { status: 200, success: true, content: { messageNum: 6, total: 8 } },
  ),
  0,
  'messageNum/total 等非私信专属字段不得在有效空列表上制造红点',
);
assert.equal(
  resolvePrivateUnreadCount({ status: 200, content: {} }, { status: 200, content: { num: 7 } }),
  7,
  '列表缺少数组字段 (listUnread === null) 时仍可使用泛化回退字段',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 500, success: false, content: { userMessageList: [{ noreadNum: 9 }] } },
    { status: 200, content: { unreadNum: 4 } },
  ),
  4,
  '失败的列表响应应忽略并采用有效计数响应',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, content: {} },
    { status: 200, content: { userMessageNum: 6 } },
  ),
  6,
  '缺少数组字段的列表响应不得被当成 0',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, content: { userMessageList: [{ noreadNum: 2 }, { unreadNum: 3 }] } },
    { status: 200, content: { unreadNum: 2 } },
  ),
  5,
  '两者都有效时应取较大值（列表大于计数）',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, content: { list: [{ noreadNum: 1 }] } },
    { status: 200, content: { unreadNum: 7 } },
  ),
  7,
  '两者都有效时应取较大值（计数大于列表）',
);
assert.equal(
  resolvePrivateUnreadCount(
    { content: { data: [{ unreadCount: 2 }] } },
    { status: 502, success: false, content: { unreadNum: 9 } },
  ),
  2,
  '计数失败时应返回有效列表未读数',
);
assert.equal(
  resolvePrivateUnreadCount(
    { status: 200, content: { userMessageList: [] } },
    { status: 200, content: { unreadNum: 0 } },
  ),
  0,
);
assert.equal(
  resolvePrivateUnreadCount({ success: false }, { status: 401, content: { unreadNum: 5 } }),
  null,
  '两者都失败时应返回 null',
);
assert.equal(resolvePrivateUnreadCount(null, undefined), null);
console.log('私信未读数解析测试通过');
