import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');

function transpile(relPath) {
  return ts.transpileModule(readFileSync(join(root, relPath), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
}

const createZustand = (init) => {
  let state;
  const listeners = new Set();
  const get = () => state;
  const set = (update) => {
    const patch = typeof update === 'function' ? update(state) : update;
    if (patch && patch !== state) {
      state = { ...state, ...patch };
      for (const listener of listeners) listener(state);
    }
  };
  state = init(set, get);
  return {
    getState: () => state,
    setState: (patch) => set(patch),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
};

// =========================================================================
// 1. onMicRecordStore tests
// =========================================================================
{
  const mod = { exports: {} };
  vm.runInNewContext(transpile('src/store/onMicRecordStore.ts'), {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id === 'zustand') return { create: createZustand };
      throw new Error(`Unexpected require ${id}`);
    },
  });
  const { useOnMicRecordStore, isRecordingForMember } = mod.exports;
  const m = {
    id: '42',
    userId: '42',
    memberId: '42',
    ownerName: 'MemberA',
    serverId: 's1',
    channelId: 'c1',
    yklzId: '',
    team: 'SII',
    pinyin: 'a',
    isInGroup: true,
    avatar: 'https://img/a.jpg',
    groupName: 'SNH48',
    teamId: '1',
  };

  useOnMicRecordStore.getState().beginSession({
    sessionId: 'rec_1',
    member: m,
    mode: 'small',
    streamUrl: 'rtmp://live/a',
    startedAt: 1000,
  });
  assert.equal(useOnMicRecordStore.getState().status, 'connecting');
  assert.equal(isRecordingForMember(useOnMicRecordStore.getState(), '42', 'small'), true);
  assert.equal(isRecordingForMember(useOnMicRecordStore.getState(), '42', 'big'), false);

  useOnMicRecordStore.getState().applyNativeState({
    status: 'recording',
    sessionId: 'rec_1',
    memberId: '42',
    memberName: 'MemberA',
    avatar: '',
    mode: 'small',
    startedAt: 1000,
    elapsedMs: 12500,
    bytesWritten: 65536,
    reconnectCount: 1,
  });
  assert.equal(useOnMicRecordStore.getState().status, 'recording');
  assert.equal(useOnMicRecordStore.getState().elapsedMs, 12500);
  assert.equal(useOnMicRecordStore.getState().bytesWritten, 65536);

  useOnMicRecordStore.getState().applyNativeState({
    status: 'idle',
    sessionId: '',
    memberId: '',
    memberName: '',
    avatar: '',
    mode: 'big',
    startedAt: 0,
    elapsedMs: 0,
    bytesWritten: 0,
    reconnectCount: 0,
  });
  assert.equal(useOnMicRecordStore.getState().status, 'idle');
  assert.equal(isRecordingForMember(useOnMicRecordStore.getState(), '42'), false);
}

// =========================================================================
// 2. registerRecordedAudioDownload & pinned enforceCacheQuota preservation
// =========================================================================
{
  let storageData = [
    {
      id: 'old-replay',
      url: 'https://vod/1.m3u8',
      name: 'old-replay.mp4',
      type: 'replay',
      status: 'done',
      progress: 1,
      localUri: 'file:///mock/downloads/old-replay.mp4',
      createdAt: 1000,
      totalBytes: 3000,
    },
  ];
  const deletedFiles = [];
  const exportedCalls = [];
  const hlsParseObj = { exports: {} };
  vm.runInNewContext(transpile('src/utils/hlsParse.ts'), {
    module: hlsParseObj,
    exports: hlsParseObj.exports,
    console,
  });

  const dlMod = { exports: {} };
  vm.runInNewContext(transpile('src/services/downloads.ts'), {
    module: dlMod,
    exports: dlMod.exports,
    console,
    setTimeout,
    clearTimeout,
    require: (id) => {
      if (id === '@react-native-async-storage/async-storage') {
        return {
          __esModule: true,
          default: {
            getItem: async () => JSON.stringify(storageData),
            setItem: async (_k, v) => {
              storageData = JSON.parse(v);
            },
          },
        };
      }
      if (id === 'expo-file-system/legacy') {
        return {
          documentDirectory: 'file:///mock/',
          makeDirectoryAsync: async () => {},
          getInfoAsync: async () => ({ exists: true, size: 1000 }),
          deleteAsync: async (p) => {
            deletedFiles.push(p);
          },
        };
      }
      if (id === 'expo-media-library') return {};
      if (id === '../utils/runtimeLog') return { logError() {} };
      if (id === '../utils/hlsParse') return hlsParseObj.exports;
      if (id === '../constants') return { USER_AGENT: 'ua' };
      if (id === 'react-native') {
        return {
          Linking: {},
          Platform: { OS: 'android', Version: 33 },
          Alert: {},
          DeviceEventEmitter: { addListener: () => ({ remove() {} }) },
          NativeModules: {
            PublicDownloads: {
              saveToDownloads: async (uri, name, mime) => {
                exportedCalls.push({ uri, name, mime });
                return `content://media/external/downloads/${name}`;
              },
            },
          },
        };
      }
      throw new Error(`Unexpected require ${id}`);
    },
  });

  const saved = await dlMod.exports.registerRecordedAudioDownload({
    name: 'MemberA_上麦_大房间_20261129_154000.m4a',
    localUri: 'file:///mock/downloads/onmic_1.m4a',
    sizeBytes: 5000,
    durationSec: 124,
    nickname: 'MemberA',
    avatar: 'https://img/a.jpg',
    hostUserId: '42',
    startTime: 2000,
    streamMode: 'big',
    pinned: true,
  });

  assert.equal(saved.type, 'audio');
  assert.equal(saved.pinned, true);
  assert.equal(saved.durationSec, 124);
  assert.equal(exportedCalls.length, 1);
  assert.equal(exportedCalls[0].mime, 'audio/mp4');

  // Force cache quota to 1000 bytes: pinned audio must survive even though its size (5000) exceeds quota!
  await dlMod.exports.enforceCacheQuota(1000);
  assert.ok(deletedFiles.includes('file:///mock/downloads/old-replay.mp4'));
  assert.ok(!deletedFiles.includes('file:///mock/downloads/onmic_1.m4a'));
  assert.equal(
    storageData.some((i) => i.id === saved.id),
    true,
  );
  // 3) 下载页分类校验：上麦录制独立成栏，且默认优先选中首项有记录的固定顺序分类
  const catMod = { exports: {} };
  vm.runInNewContext(transpile('src/utils/downloadCategories.ts'), {
    exports: catMod.exports,
    module: catMod,
  });
  const {
    DOWNLOAD_CATEGORY_ORDER,
    isOnMicDownloadItem,
    downloadCategoryOfItem,
    pickDefaultDownloadCategory,
  } = catMod.exports;

  assert.deepEqual([...DOWNLOAD_CATEGORY_ORDER], ['replay', 'onmic', 'video', 'image', 'other']);
  assert.equal(isOnMicDownloadItem(saved), true);
  assert.equal(downloadCategoryOfItem(saved), 'onmic');
  assert.equal(
    downloadCategoryOfItem({ id: 'legacy-1', type: 'audio', url: 'https://cdn/1.m4a' }),
    'onmic',
  );
  assert.equal(
    downloadCategoryOfItem({ id: 'voice-flip-1', type: 'voice', url: 'https://cdn/flip.mp3' }),
    'other',
  );
  assert.equal(
    downloadCategoryOfItem({ id: 'doc-1', type: 'file', url: 'https://cdn/1.bin' }),
    'other',
  );
  assert.equal(
    downloadCategoryOfItem({ id: 'rep-1', type: 'replay', url: 'https://cdn/1.mp4' }),
    'replay',
  );
  assert.equal(
    downloadCategoryOfItem({ id: 'vid-1', type: 'video', url: 'https://cdn/2.mp4' }),
    'video',
  );
  assert.equal(
    downloadCategoryOfItem({ id: 'img-1', type: 'image', url: 'https://cdn/1.jpg' }),
    'image',
  );
  assert.equal(pickDefaultDownloadCategory([]), 'replay');
  assert.equal(pickDefaultDownloadCategory([saved]), 'onmic');
  assert.equal(
    pickDefaultDownloadCategory([{ id: 'img-1', type: 'image', url: 'https://cdn/1.jpg' }, saved]),
    'onmic',
  );
}

console.log('上麦录制状态与下载入库测试通过');
