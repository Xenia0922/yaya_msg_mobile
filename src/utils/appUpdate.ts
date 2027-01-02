import { parseMaybeJson } from './json';
import { fetchWithTimeout } from './network';
import { isNewerVersion, isSameVersion } from './updateCache';

const REPO = 'Xenia0922/yaya_msg_mobile';
const R2_RELEASES_BASE = 'https://dl.seine48.com/releases';
export const UPDATE_DOWNLOAD_PAGE = 'https://seine48.com/#download';
export const R2_MANIFEST_URLS = [
  'https://dl.seine48.com/latest.json',
  'https://seine48.com/api/latest.json',
] as const;

const VALID_TAG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

let manifestCache: { at: number; data: LatestUpdateManifest } | null = null;
const MANIFEST_CACHE_TTL_MS = 60_000;

export type AbiAssetTag = 'v8a' | 'v7a' | 'x64' | 'universal';

export function resolveAbiAssetTag(abi: string): AbiAssetTag {
  const a = String(abi || '').toLowerCase();
  if (a.includes('arm64')) return 'v8a';
  if (a.includes('x86_64') || a.includes('x86-64') || a.includes('x64')) return 'x64';
  if (a.includes('armeabi') || a.includes('armv7')) return 'v7a';
  return 'universal';
}

export interface ApkAsset {
  primaryUrl: string;

  fallbackUrl: string;

  assetName: string;

  fileName: string;

  abiTag: AbiAssetTag;
}

export interface LatestPackageEntry {
  arch: string;
  name: string;
  url: string;
  githubUrl: string;
  size: number;
  sha256: string;
}

export interface LatestUpdateManifest {
  version: string;
  notes: string;
  packages: LatestPackageEntry[];
}

function isSafeHttpsUrl(raw: unknown): raw is string {
  return typeof raw === 'string' && /^https:\/\/[^\s]+$/i.test(raw.trim());
}

/** 解析 R2 / Cloudflare Pages 发布的 latest.json 清单。 */
export function parseLatestManifest(raw: unknown): LatestUpdateManifest | null {
  const data = typeof raw === 'string' ? parseMaybeJson(raw) : raw;
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  const version = String(obj.version || '').trim();
  if (!VALID_TAG_RE.test(version)) return null;

  let notes = '';
  if (Array.isArray(obj.notes)) {
    notes = obj.notes
      .map((line) => String(line ?? '').trim())
      .filter(Boolean)
      .join('\n');
  } else if (typeof obj.notes === 'string') {
    notes = obj.notes.trim();
  }

  const rawPackages = Array.isArray(obj.packages) ? obj.packages : [];
  const packages: LatestPackageEntry[] = [];
  for (const item of rawPackages) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    packages.push({
      arch: String(rec.arch || '').trim(),
      name: String(rec.name || '').trim(),
      url: isSafeHttpsUrl(rec.url) ? rec.url.trim() : '',
      githubUrl: isSafeHttpsUrl(rec.githubUrl) ? rec.githubUrl.trim() : '',
      size: Number(rec.size) || 0,
      sha256: String(rec.sha256 || '').trim(),
    });
  }

  return { version, notes, packages };
}

const MANIFEST_HEDGE_DELAY_MS = 700;

/** 优先从 Cloudflare R2（及同源 Pages API）获取最新版本清单。
 * 采用对冲竞速：主源先发，若主源失败或 700ms 未响应则并行补发备源，任意源先返回有效清单即立刻收敛。 */
export async function fetchLatestUpdateManifest(
  timeoutMs = 5000,
  options: { bypassCache?: boolean } = {},
): Promise<LatestUpdateManifest | null> {
  if (
    !options.bypassCache &&
    manifestCache &&
    Date.now() - manifestCache.at < MANIFEST_CACHE_TTL_MS
  ) {
    return manifestCache.data;
  }

  const urls: readonly string[] = R2_MANIFEST_URLS;
  if (urls.length === 0) return null;

  const controllers = urls.map(() =>
    typeof AbortController === 'function' ? new AbortController() : null,
  );
  const abortAll = (keepIndex = -1) => {
    for (let i = 0; i < controllers.length; i++) {
      if (i === keepIndex) continue;
      try {
        controllers[i]?.abort();
      } catch {
        // ignore
      }
    }
  };

  const fetchOne = async (index: number): Promise<LatestUpdateManifest | null> => {
    try {
      const res = await fetchWithTimeout(
        urls[index],
        {
          headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
          signal: controllers[index]?.signal,
        },
        timeoutMs,
      );
      const body = await res.text().catch(() => '');
      if (!res.ok || !body) return null;
      return parseLatestManifest(body);
    } catch {
      return null;
    }
  };

  if (urls.length === 1) {
    const single = await fetchOne(0);
    if (single) manifestCache = { at: Date.now(), data: single };
    return single;
  }

  return new Promise<LatestUpdateManifest | null>((resolve) => {
    let settled = false;
    let secondaryStarted = false;
    let completed = 0;
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: LatestUpdateManifest | null, winnerIndex = -1) => {
      if (settled) return;
      settled = true;
      if (hedgeTimer) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
      abortAll(winnerIndex);
      if (result) {
        manifestCache = { at: Date.now(), data: result };
      }
      resolve(result);
    };

    const startSecondary = () => {
      if (settled || secondaryStarted) return;
      secondaryStarted = true;
      if (hedgeTimer) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
      void fetchOne(1).then((parsed) => {
        completed += 1;
        if (parsed) {
          finish(parsed, 1);
          return;
        }
        if (completed >= 2) finish(null);
      });
    };

    hedgeTimer = setTimeout(startSecondary, Math.min(MANIFEST_HEDGE_DELAY_MS, timeoutMs));
    if (typeof (hedgeTimer as any)?.unref === 'function') {
      (hedgeTimer as any).unref();
    }

    void fetchOne(0).then((parsed) => {
      completed += 1;
      if (parsed) {
        finish(parsed, 0);
        return;
      }
      if (!secondaryStarted) {
        startSecondary();
      } else if (completed >= 2) {
        finish(null);
      }
    });
  });
}

export function buildApkAsset(
  tag: string,
  abi: string,
  flavor: 'public' | 'plus' = 'public',
): ApkAsset {
  const t = String(tag || '')
    .replace(/^\/+/, '')
    .trim();

  if (!VALID_TAG_RE.test(t)) {
    throw new Error(`非法的版本标签：${t}`);
  }
  const abiTag = resolveAbiAssetTag(abi);
  const prefix = flavor === 'plus' ? 'yaya-msg-mobile-plus' : 'yaya-msg-mobile';
  const r2UrlOf = (suffix: AbiAssetTag) => `${R2_RELEASES_BASE}/${t}/${prefix}-${t}-${suffix}.apk`;
  const githubBase = `https://github.com/${REPO}/releases/download/${t}`;
  const githubUrlOf = (suffix: AbiAssetTag) => `${githubBase}/${prefix}-${t}-${suffix}.apk`;

  if (flavor === 'public') {
    return {
      primaryUrl: r2UrlOf(abiTag),
      fallbackUrl: githubUrlOf(abiTag),
      assetName: `${prefix}-${t}-${abiTag}.apk`,
      fileName: `update-${t.replace(/^v/i, '')}-${abiTag}.apk`,
      abiTag,
    };
  }

  return {
    primaryUrl: githubUrlOf(abiTag),
    fallbackUrl: githubUrlOf('universal'),
    assetName: `${prefix}-${t}-${abiTag}.apk`,
    fileName: `update-${t.replace(/^v/i, '')}-${abiTag}-plus.apk`,
    abiTag,
  };
}

/** 根据实时 R2 清单与目标版本号决定最终主备 APK 下载地址。
 * - public 版优先走 R2 直链，并以 GitHub Release 同架构（或通用包）作为兜底；
 * - 若设备为 v7a 等不在 R2 清单中的 ABI，自动改用清单内 R2 universal 包避免 404；
 * - 若 R2 清单版本仍落后于目标版本（GitHub 先行发布场景），直接走 GitHub 下载以免误下旧包；
 * - plus 私有构建不走公开 R2 源。 */
export function resolveApkDownloadUrlsFromManifest(
  asset: ApkAsset,
  tag: string,
  manifest: LatestUpdateManifest | null,
  flavor: 'public' | 'plus' = 'public',
): { primaryUrl: string; fallbackUrl: string } {
  if (flavor === 'plus') {
    return { primaryUrl: asset.primaryUrl, fallbackUrl: asset.fallbackUrl };
  }
  const cleanTag = String(tag || '')
    .replace(/^\/+/, '')
    .trim();
  const githubBase = `https://github.com/${REPO}/releases/download/${cleanTag}`;
  const ghUniversal = `${githubBase}/yaya-msg-mobile-${cleanTag}-universal.apk`;

  if (!manifest) {
    return { primaryUrl: asset.primaryUrl, fallbackUrl: asset.fallbackUrl };
  }

  if (isNewerVersion(cleanTag, manifest.version)) {
    return {
      primaryUrl: asset.fallbackUrl || ghUniversal,
      fallbackUrl: asset.fallbackUrl === ghUniversal ? '' : ghUniversal,
    };
  }

  if (!isSameVersion(manifest.version, cleanTag)) {
    return { primaryUrl: asset.primaryUrl, fallbackUrl: asset.fallbackUrl };
  }

  const exact = manifest.packages.find(
    (p) => p.name === asset.assetName || (p.arch && p.arch === asset.abiTag),
  );
  const universal = manifest.packages.find((p) => p.arch === 'universal');

  if (exact && (exact.url || exact.githubUrl)) {
    const primaryUrl = exact.url || exact.githubUrl;
    const fallback =
      (exact.githubUrl && exact.githubUrl !== primaryUrl ? exact.githubUrl : '') ||
      (universal?.url && universal.url !== primaryUrl ? universal.url : '') ||
      asset.fallbackUrl;
    return { primaryUrl, fallbackUrl: fallback };
  }

  if (universal?.url) {
    return {
      primaryUrl: universal.url,
      fallbackUrl:
        (universal.githubUrl && universal.githubUrl !== universal.url ? universal.githubUrl : '') ||
        ghUniversal,
    };
  }

  return { primaryUrl: asset.primaryUrl, fallbackUrl: asset.fallbackUrl };
}

export async function resolveApkDownloadUrls(
  asset: ApkAsset,
  tag: string,
  flavor: 'public' | 'plus' = 'public',
): Promise<{ primaryUrl: string; fallbackUrl: string }> {
  if (flavor === 'plus') {
    return { primaryUrl: asset.primaryUrl, fallbackUrl: asset.fallbackUrl };
  }
  const manifest = await fetchLatestUpdateManifest(3000);
  return resolveApkDownloadUrlsFromManifest(asset, tag, manifest, flavor);
}
