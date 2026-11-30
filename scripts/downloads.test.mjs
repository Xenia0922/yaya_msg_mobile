import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');
const transpile = (file) =>
  ts.transpileModule(readFileSync(join(root, file), 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;
const compiled = transpile('src/services/downloads.ts');
const hlsParseObj = { exports: {} };
vm.runInNewContext(transpile('src/utils/hlsParse.ts'), {
  module: hlsParseObj,
  exports: hlsParseObj.exports,
  console,
});

let data = [];
let headers;
let releaseDownload;
let releaseDelete;
let deletionStarted;
const deletionStartedPromise = new Promise((resolve) => {
  deletionStarted = resolve;
});
const deleteGate = new Promise((resolve) => {
  releaseDelete = resolve;
});
const storage = {
  getItem: async () => JSON.stringify(data),
  setItem: async (_key, value) => {
    data = JSON.parse(value);
  },
};
const deletedPaths = [];
let danmakuFiles = new Map();
const filesystem = {
  documentDirectory: 'file:///mock/',
  makeDirectoryAsync: async () => {},
  deleteAsync: async (path) => {
    deletedPaths.push(path);
    deletionStarted();
    await deleteGate;
  },
  getInfoAsync: async () => ({ exists: true, size: 100 }),
  writeAsStringAsync: async (path, content) => {
    danmakuFiles.set(path, content);
  },
  createDownloadResumable: (_url, uri, options) => {
    headers = options.headers;
    return {
      downloadAsync: async () => {
        await new Promise((resolve) => {
          releaseDownload = resolve;
        });
        return { uri };
      },
    };
  },
};
const moduleObject = { exports: {} };
let publicDownloadFails = false;
let hlsDownloadCalls = [];
let hlsResultFactory = async (id) => ({
  uri: `file:///mock/${id}-replay.mp4`,
  sizeBytes: 2048,
  ext: '.mp4',
});
const hlsListeners = new Set();
let cleanupTaskCalls = [];
let pauseDownloadCalls = [];
const mediaCreatedAssets = [];
const existingGalleryIds = new Set();
let nextMediaId = 100;
const mediaLibrary = {
  requestPermissionsAsync: async () => ({ status: 'granted' }),
  createAssetAsync: async (uri) => {
    nextMediaId += 1;
    const id = String(nextMediaId);
    existingGalleryIds.add(id);
    mediaCreatedAssets.push({ id, uri });
    return { id, uri: `file:///DCIM/${id}.jpg` };
  },
  getAssetInfoAsync: async (id) => (existingGalleryIds.has(String(id)) ? { id: String(id) } : null),
};
const imports = {
  '@react-native-async-storage/async-storage': { __esModule: true, default: storage },
  'expo-file-system/legacy': filesystem,
  'expo-media-library': mediaLibrary,
  '../utils/runtimeLog': { logError() {} },
  '../utils/hlsParse': hlsParseObj.exports,
  '../constants': { USER_AGENT: 'test-user-agent' },
  'react-native': {
    Linking: {},
    Platform: { OS: 'android' },
    Alert: {},
    DeviceEventEmitter: {
      addListener: (_event, cb) => {
        hlsListeners.add(cb);
        return {
          remove: () => {
            hlsListeners.delete(cb);
          },
        };
      },
    },
    NativeModules: {
      PublicDownloads: {
        saveToDownloads: async (_uri, name) => {
          if (publicDownloadFails) throw new Error('synthetic export failure');
          return `content://downloads/${name}`;
        },
      },
      HlsDownloader: {
        downloadToMp4: async (id, url, destPath, reqHeaders) => {
          hlsDownloadCalls.push({ id, url, destPath, headers: reqHeaders });
          for (const listener of hlsListeners) {
            listener({
              id,
              progress: 0.45,
              downloadedBytes: 900,
              totalBytes: 2000,
              stage: 'downloading',
            });
          }
          return hlsResultFactory(id, url, destPath, reqHeaders);
        },
        pauseDownload: (id) => {
          pauseDownloadCalls.push(id);
        },
        cleanupTask: (id) => {
          cleanupTaskCalls.push(id);
        },
        cancelDownload: () => {},
      },
    },
  },
};
vm.runInNewContext(compiled, {
  module: moduleObject,
  exports: moduleObject.exports,
  require: (id) =>
    imports[id] ??
    (() => {
      throw new Error(`Unexpected import: ${id}`);
    })(),
  setTimeout,
  clearTimeout,
  console,
});
const api = moduleObject.exports;

data = [
  { id: 'old', url: 'https://example.test/old', status: 'done', localUri: 'file:///mock/old' },
];
const clearing = api.clearFinishedDownloads();
await deletionStartedPromise;
const downloading = api.enqueueDownload({ url: 'https://third-party.example/new', type: 'file' });
releaseDelete();
await clearing;
while (!releaseDownload) await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(headers.token, undefined, '第三方下载不能收到账号凭证');
releaseDownload();
await downloading;
assert.equal(data.length, 1, '清理不能覆盖并发新下载');
assert.equal(data[0].status, 'done');
assert.ok(
  String(data[0].publicUri || '').startsWith('content://downloads/'),
  '下载完成应导出到系统下载目录',
);

// 导出失败只记 exportError，不能把已下载完的文件判成 failed（旧包没有原生模块就会踩到）
data = [];
publicDownloadFails = true;
filesystem.createDownloadResumable = () => ({
  downloadAsync: async () => ({ uri: 'file:///mock/export-failed' }),
});
await api.enqueueDownload({ url: 'https://example.test/export-failure', type: 'file' });
assert.equal(data[0].status, 'done', '导出失败不应导致下载失败');
assert.match(String(data[0].exportError || ''), /synthetic export failure/);
publicDownloadFails = false;

data = [];
filesystem.createDownloadResumable = (_url, _uri, _options, onProgress) => ({
  downloadAsync: async () => {
    onProgress({ totalBytesWritten: 40, totalBytesExpectedToWrite: 100 });
    throw new Error('synthetic failure');
  },
});
await assert.rejects(api.enqueueDownload({ url: 'https://example.test/failure', type: 'file' }));
await new Promise((resolve) => setTimeout(resolve, 450));
assert.equal(data[0].status, 'failed', '延迟进度不能覆盖失败终态');

// 损坏的下载记录：写路径必须 fail-closed，不能把 [] 当基线覆盖整张表
const originalGetItem = storage.getItem;
storage.getItem = async () => '{broken-json';
const beforeCorruptWrite = data;
await assert.rejects(api.clearFinishedDownloads(), /下载记录损坏/);
assert.deepEqual(data, beforeCorruptWrite, '损坏记录不能被空表覆盖');
storage.getItem = originalGetItem;

// HLS m3u8 录播下载：应允许 m3u8，输出 .mp4，并顺带保存弹幕 JSON
data = [];
hlsDownloadCalls = [];
danmakuFiles.clear();
const m3u8Url = 'https://cychengyuan-vod.48.cn/live/20261128/playlist.m3u8?token=abc';
const hlsItem = await api.enqueueDownload({
  url: m3u8Url,
  type: 'replay',
  name: '成员测试录播',
  replayMeta: {
    liveId: 'live-123',
    cover: 'https://cdn.example.com/cover.jpg',
    nickname: '测试成员',
  },
  resolveDanmaku: async () => [
    { time: 12.5, text: '晚上好呀', nick: '粉丝A' },
    { time: 20, text: '唱歌真好听', nick: '粉丝B' },
  ],
});
assert.equal(hlsDownloadCalls.length, 1, 'm3u8 应走原生 HlsDownloader');
assert.equal(hlsDownloadCalls[0].headers['User-Agent'], 'test-user-agent');
assert.equal(hlsDownloadCalls[0].headers.Referer, 'https://h5.48.cn/');
assert.match(hlsDownloadCalls[0].destPath, /成员测试录播\.mp4$/);
assert.equal(hlsItem.status, 'done');
assert.equal(hlsItem.name, '成员测试录播.mp4');
assert.equal(hlsItem.totalBytes, 2048);
assert.equal(hlsItem.cover, 'https://cdn.example.com/cover.jpg');
assert.equal(hlsItem.nickname, '测试成员');
assert.equal(hlsItem.danmakuCount, 2, '应记录随录播保存的弹幕条数');
assert.ok(
  hlsItem.danmakuLocalUri && danmakuFiles.has(hlsItem.danmakuLocalUri),
  '应持久化弹幕本地文件',
);
assert.equal(hlsItem.publicUri, 'content://downloads/成员测试录播.mp4');

// 删除录播项时应连同本地弹幕文件与原生临时分片目录一并清理
await api.deleteDownloadItem(hlsItem.id);
assert.ok(deletedPaths.includes(hlsItem.danmakuLocalUri), '删除录播时应同时清理本地弹幕文件');
assert.ok(cleanupTaskCalls.includes(hlsItem.id), '删除录播时应调用原生 cleanupTask 清理临时分片');

// HLS 回退 .ts 时，文件名和导出名应同步为 .ts
data = [];
hlsResultFactory = async (id) => ({
  uri: `file:///mock/${id}-replay.ts`,
  sizeBytes: 1024,
  ext: '.ts',
});
const tsFallbackItem = await api.enqueueDownload({
  url: 'https://cychengyuan-vod.48.cn/live/20261128/fallback.m3u8',
  type: 'replay',
  name: '特殊编码录播',
});
assert.equal(tsFallbackItem.name, '特殊编码录播.ts');
assert.equal(tsFallbackItem.publicUri, 'content://downloads/特殊编码录播.ts');

// HTTP 暂停/续传 & 重启恢复 & 200 非 Range 回退重下测试
data = [];
deletedPaths.length = 0;
let fileSizes = new Map();
filesystem.getInfoAsync = async (path) => {
  const size = fileSizes.get(path);
  return size !== undefined ? { exists: true, size } : { exists: false };
};
const resumeArgs = [];
let pauseRelease;
let pauseStarted;
const pauseStartedPromise = new Promise((resolve) => {
  pauseStarted = resolve;
});
filesystem.createDownloadResumable = (_url, uri, _opts, onProgress, resumeDataArg) => {
  resumeArgs.push(resumeDataArg ?? null);
  return {
    downloadAsync: async () => {
      if (resumeArgs.length === 1) {
        fileSizes.set(uri, 450);
        onProgress({ totalBytesWritten: 450, totalBytesExpectedToWrite: 1000 });
        pauseStarted();
        await new Promise((resolve) => {
          pauseRelease = resolve;
        });
        return undefined;
      }
      if (resumeArgs.length === 2) {
        // 服务端不支持 Range，带 resumeData 请求却返回 200：应自动删除残留并重新单次完整下载
        return { uri, status: 200 };
      }
      fileSizes.set(uri, 1000);
      return { uri, status: 200 };
    },
    pauseAsync: async () => {
      pauseRelease?.();
      return { resumeData: '450' };
    },
  };
};
const pausedPromise = api.enqueueDownload({ url: 'https://example.test/video.mp4', type: 'video' });
await pauseStartedPromise;
const pausedId = data[0].id;
await api.pauseDownloadItem(pausedId);
const pausedResult = await pausedPromise;
assert.equal(pausedResult.status, 'paused', '暂停下载应返回并持久化 paused 状态');
assert.equal(pausedResult.resumeData, '450', '暂停应记录 resumeData 断点偏移');
assert.ok(!deletedPaths.includes(pausedResult.localUri), '暂停不得删除已下载半截文件');

// 清理完成项时不得误删 paused 任务
data.push({ id: 'done-keep-test', url: 'https://example.test/done', status: 'done' });
await api.clearFinishedDownloads();
assert.equal(data.length, 1);
assert.equal(data[0].id, pausedId, '清理完成项时必须保留 paused 任务');

// 恢复下载应复用同一 id，传入磁盘半截大小作 resumeData，且遇 200 非 Range 时自动重建干净文件
const resumedDone = await api.resumeDownloadItem(pausedId);
assert.equal(resumedDone.id, pausedId, '恢复下载必须复用原任务 id');
assert.equal(resumedDone.status, 'done');
assert.equal(resumeArgs[1], '450', '恢复下载应传入已写字节数 resumeData');
assert.equal(resumeArgs[2], null, '服务端忽略 Range 返回 200 时应清空重下一次');

// App 重启恢复：将中断的 downloading/queued 任务转成 paused 并保留断点偏移
data = [
  {
    id: 'boot-http',
    url: 'https://example.test/partial.mp4',
    name: 'partial.mp4',
    type: 'video',
    status: 'downloading',
    progress: 0.4,
    downloadedBytes: 400,
    totalBytes: 1000,
    localUri: 'file:///mock/boot-http-partial.mp4',
    createdAt: 100,
  },
  {
    id: 'boot-hls',
    url: 'https://cychengyuan-vod.48.cn/live/boot.m3u8',
    name: 'boot.mp4',
    type: 'replay',
    status: 'downloading',
    progress: 0.5,
    downloadedBytes: 500,
    totalBytes: 1000,
    createdAt: 101,
  },
];
fileSizes.set('file:///mock/boot-http-partial.mp4', 600);
await api.recoverInterruptedDownloads();
const recHttp = data.find((i) => i.id === 'boot-http');
const recHls = data.find((i) => i.id === 'boot-hls');
assert.equal(recHttp.status, 'paused', '重启恢复应将中断 HTTP 任务转为 paused');
assert.equal(recHttp.resumeData, '600', '重启恢复应按磁盘文件字节恢复 resumeData');
assert.equal(recHttp.downloadedBytes, 600);
assert.equal(recHls.status, 'paused', '重启恢复应将中断 HLS 任务转为 paused 保留分片目录');

// 相册去重回归：
// 1) replay / video 在成功导出到 Download/牙牙消息 后不得再重复写入系统相册 DCIM；
// 2) publicUri 导出失败时回退写入系统相册一次；
// 3) image 下载完成后保存 galleryUri/galleryAssetId，重复触发“存到相册”不创建第二份，除非相册中已被用户删除。
data = [];
mediaCreatedAssets.length = 0;
existingGalleryIds.clear();
publicDownloadFails = false;
hlsResultFactory = async (id) => ({
  uri: `file:///mock/${id}-replay.mp4`,
  sizeBytes: 4096,
  ext: '.mp4',
});
const replayNoDup = await api.enqueueDownload({
  url: 'https://cychengyuan-vod.48.cn/live/20261129/nodup.m3u8',
  type: 'replay',
  name: '不重复录播',
});
assert.ok(replayNoDup.publicUri, '录播应导出到系统下载目录');
assert.equal(mediaCreatedAssets.length, 0, '成功导出下载目录的录播不得再写一份到相册 DCIM');

filesystem.createDownloadResumable = (_url, uri) => ({
  downloadAsync: async () => ({ uri, status: 200 }),
});
fileSizes.set('file:///mock/img.jpg', 512);
const imgItem = await api.enqueueDownload({
  url: 'https://example.test/photo.jpg',
  type: 'image',
  name: 'photo.jpg',
});
assert.equal(mediaCreatedAssets.length, 1, '图片下载完成后应存相册一次');
assert.ok(imgItem.galleryUri, '图片完成记录应保存 galleryUri');
assert.ok(imgItem.galleryAssetId, '图片完成记录应保存 galleryAssetId');

const savedAgain = await api.saveDownloadItemToGallery(imgItem);
assert.equal(mediaCreatedAssets.length, 1, '相册资源仍存在时再次存相册不得重复创建');
assert.equal(savedAgain.galleryUri, imgItem.galleryUri);

existingGalleryIds.delete(imgItem.galleryAssetId);
const resavedMissing = await api.saveDownloadItemToGallery(imgItem);
assert.equal(mediaCreatedAssets.length, 2, '用户从相册删除后再次点击存相册应补存一份');
assert.notEqual(resavedMissing.galleryUri, imgItem.galleryUri);

publicDownloadFails = true;
const videoFallback = await api.enqueueDownload({
  url: 'https://example.test/fallback.mp4',
  type: 'video',
  name: 'fallback.mp4',
});
assert.equal(videoFallback.publicUri, undefined);
assert.equal(mediaCreatedAssets.length, 3, '下载目录导出失败时视频应回退存相册一次');
assert.ok(videoFallback.galleryUri);
publicDownloadFails = false;

console.log('  ✓ 下载凭证边界、并发清理、断点续传/暂停、重启恢复与相册去重正确');
