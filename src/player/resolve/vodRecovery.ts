export type VodDiagnosisCode =
  | 'HTTP_478_ORIGIN_LOST'
  | 'SEGMENTS_404'
  | 'LEGACY_CDN_DEAD'
  | 'EMPTY_PLAYLIST'
  | 'CLEARTEXT_BLOCKED'
  | 'NETWORK_ERROR'
  | 'GENERIC';

export interface VodDiagnosis {
  code: VodDiagnosisCode;
  terminal: boolean;
  title: string;
  detail: string;
  statusCode?: number;
  allowWebFallback: boolean;
}

export type VodRecoveryOutcome =
  | {
      action: 'switch_url';
      url: string;
      headers?: Record<string, string>;
      reason: string;
    }
  | {
      action: 'healed_m3u8';
      manifestText: string;
      headers?: Record<string, string>;
      reason: string;
    }
  | {
      action: 'diagnose';
      diagnosis: VodDiagnosis;
    };

const VOD_HTTPS_UPGRADE_RE =
  /^http:\/\/([^/]*(?:\.48\.cn|\.sinaimg\.cn|\.yunxinsvr\.com|\.netease\.im|\.netease\.com|\.127\.net|\.163yun\.com))(?=\/|$)/i;

const DEAD_LEGACY_CDN_RE = /^https?:\/\/[^/]*\.xiaoka\.tv(?=\/|$)/i;

const SIBLING_HOST_MAP: Record<string, string> = {
  'idol-vod.48.cn': 'cychengyuan-vod.48.cn',
  'cychengyuan-vod.48.cn': 'idol-vod.48.cn',
};

const PROBE_TIMEOUT_MS = 4500;

export function normalizeVodPlaybackUrl(url: string): string {
  const raw = String(url || '')
    .trim()
    .replace(/\\\//g, '/');
  if (!raw) return '';
  if (raw.startsWith('//')) {
    return normalizeVodPlaybackUrl(`https:${raw}`);
  }
  if (VOD_HTTPS_UPGRADE_RE.test(raw)) {
    return raw.replace(VOD_HTTPS_UPGRADE_RE, 'https://$1');
  }
  return raw;
}

export function extractHttpStatusFromError(detail: string): number | null {
  const text = String(detail || '');
  if (!text) return null;
  const patterns = [
    /Response code:\s*(\d{3})/i,
    /\bHTTP\s+(\d{3})\b/i,
    /\bstatus(?:\s*code)?[:=\s]+(\d{3})\b/i,
    /InvalidResponseCodeException[^0-9]*(\d{3})/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) {
      const code = Number(m[1]);
      if (Number.isFinite(code) && code >= 100 && code <= 599) return code;
    }
  }
  return null;
}

export function getSiblingVodUrl(url: string): string | null {
  const clean = normalizeVodPlaybackUrl(url);
  if (!clean) return null;
  try {
    const u = new URL(clean);
    const siblingHost = SIBLING_HOST_MAP[u.hostname.toLowerCase()];
    if (!siblingHost) return null;
    u.hostname = siblingHost;
    if (u.protocol === 'http:') u.protocol = 'https:';
    return u.toString();
  } catch {
    return null;
  }
}

export function isDeadLegacyCdnUrl(url: string): boolean {
  return DEAD_LEGACY_CDN_RE.test(String(url || '').trim());
}

function resolveAbsoluteSegmentUrl(ref: string, baseUrl: string): string {
  const cleanRef = String(ref || '').trim();
  if (!cleanRef) return '';
  try {
    return normalizeVodPlaybackUrl(new URL(cleanRef, baseUrl).toString());
  } catch {
    return normalizeVodPlaybackUrl(cleanRef);
  }
}

function parseIosNativeErrorJson(rawDetail: string): {
  code?: number;
  domain?: string;
  description?: string;
} | null {
  const text = String(rawDetail || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(text.slice(start, end + 1));
    if (!obj || typeof obj !== 'object') return null;
    const code = Number(obj.code);
    const domain = typeof obj.domain === 'string' ? obj.domain : undefined;
    const description =
      typeof obj.localizedDescription === 'string' && obj.localizedDescription.trim()
        ? obj.localizedDescription.trim()
        : typeof obj.localizedFailureReason === 'string' && obj.localizedFailureReason.trim()
          ? obj.localizedFailureReason.trim()
          : undefined;
    if (!domain && !Number.isFinite(code) && !description) return null;
    return {
      ...(Number.isFinite(code) ? { code } : {}),
      ...(domain ? { domain } : {}),
      ...(description ? { description } : {}),
    };
  } catch {
    return null;
  }
}

function isLikelyLiveStreamUrl(url: string): boolean {
  const lower = String(url || '').toLowerCase();
  return (
    lower.startsWith('rtmp://') ||
    lower.startsWith('rtmps://') ||
    lower.includes('.flv') ||
    lower.includes('cyflv.48.cn') ||
    lower.includes('/playlist.m3u8')
  );
}

function cleanVerbosePlayerError(rawDetail: string): string {
  const iosErr = parseIosNativeErrorJson(rawDetail);
  if (iosErr?.description) {
    const codeSuffix = iosErr.code !== undefined ? `（${iosErr.code}）` : '';
    return `${iosErr.description}${codeSuffix}`.slice(0, 140);
  }
  const clean = String(rawDetail || '')
    .replace(/^原生播放器失败：/, '')
    .replace(/^\[(\d+)\]\s*/, '[$1] ')
    .replace(/androidx\.media3\.datasource\.[A-Za-z0-9$._]+:\s*/g, '')
    .replace(/com\.google\.android\.exoplayer2\.[A-Za-z0-9$._]+:\s*/g, '')
    .trim();
  return clean ? clean.slice(0, 140) : '请检查网络后重试，或切换网页播放器。';
}

export function classifyVodError(rawDetail: string, url: string): VodDiagnosis {
  const iosErr = parseIosNativeErrorJson(rawDetail);
  const statusCode =
    extractHttpStatusFromError(rawDetail) ??
    (iosErr?.domain === 'NSURLErrorDomain' && iosErr.code === -1100 ? 404 : null);
  const likelyLive = isLikelyLiveStreamUrl(url);
  if (isDeadLegacyCdnUrl(url)) {
    return {
      code: 'LEGACY_CDN_DEAD',
      terminal: true,
      title: '该早期录播源域名已停服',
      detail: '历史托管域名（小咖秀/一直播）已下线，官方源已永久失效。',
      ...(statusCode ? { statusCode } : {}),
      allowWebFallback: false,
    };
  }
  if (statusCode === 478) {
    return {
      code: 'HTTP_478_ORIGIN_LOST',
      terminal: true,
      title: '该录播分片已失效（HTTP 478）',
      detail:
        '口袋48官方服务器回源失败，该场录播分片可能已被清理或暂不可用，非客户端或本机网络问题。',
      statusCode: 478,
      allowWebFallback: true,
    };
  }
  if (statusCode === 404) {
    if (likelyLive) {
      return {
        code: 'SEGMENTS_404',
        terminal: false,
        title: '直播流暂未就绪或已结束',
        detail: '官方服务器暂未找到当前直播画面（404），可能尚未开推或短暂断流，请稍后点击重试。',
        statusCode: 404,
        allowWebFallback: true,
      };
    }
    return {
      code: 'SEGMENTS_404',
      terminal: true,
      title: '该录播资源不存在（HTTP 404）',
      detail: '官方服务器未找到该录播视频或分片，可能已被下架或清理。',
      statusCode: 404,
      allowWebFallback: true,
    };
  }
  if (
    iosErr?.domain === 'NSURLErrorDomain' &&
    iosErr.code !== undefined &&
    [-1001, -1003, -1004, -1005, -1009].includes(iosErr.code)
  ) {
    return {
      code: 'NETWORK_ERROR',
      terminal: false,
      title: '网络连接异常',
      detail: cleanVerbosePlayerError(rawDetail),
      allowWebFallback: true,
    };
  }
  if (/CLEARTEXT/i.test(rawDetail)) {
    return {
      code: 'CLEARTEXT_BLOCKED',
      terminal: false,
      title: '明文播放地址被系统拦截',
      detail: '请点击重试切换加密连接，或尝试网页播放器。',
      allowWebFallback: true,
    };
  }
  if (
    /UnknownHost|SocketTimeout|ConnectException|NetworkError|Unable to resolve host|timeout|timed out|网络/i.test(
      rawDetail,
    )
  ) {
    return {
      code: 'NETWORK_ERROR',
      terminal: false,
      title: '网络连接异常',
      detail: cleanVerbosePlayerError(rawDetail),
      allowWebFallback: true,
    };
  }
  return {
    code: 'GENERIC',
    terminal: false,
    title: '视频播放失败',
    detail: cleanVerbosePlayerError(rawDetail),
    ...(statusCode ? { statusCode } : {}),
    allowWebFallback: true,
  };
}

function rewriteTagUri(line: string, baseUrl: string): string {
  return line.replace(/URI="([^"]+)"/i, (_all, rawUri: string) => {
    const abs = resolveAbsoluteSegmentUrl(rawUri, baseUrl);
    return `URI="${abs}"`;
  });
}

export function rewriteM3u8SkippingDeadSegments(
  manifestText: string,
  baseUrl: string,
  skipUrls: Set<string>,
): { text: string; keptCount: number } {
  const normalizedBase = normalizeVodPlaybackUrl(baseUrl);
  const rawLines = String(manifestText || '').split(/\r?\n/);
  const outLines: string[] = [];
  let pendingSegmentTags: string[] = [];
  let activeKeyTag = '';
  let emittedKeyTag = '';
  let keptCount = 0;

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('#')) {
      if (/^#EXT-X-(?:MAP|KEY):/i.test(trimmed)) {
        const rewrittenTag = rewriteTagUri(trimmed, normalizedBase);
        if (/^#EXT-X-KEY:/i.test(trimmed)) {
          activeKeyTag = rewrittenTag;
        } else {
          outLines.push(rewrittenTag);
        }
      } else if (/^#(?:EXTINF|EXT-X-BYTERANGE):/i.test(trimmed)) {
        pendingSegmentTags.push(trimmed);
      } else if (/^#EXT-X-ENDLIST$/i.test(trimmed)) {
        pendingSegmentTags = [];
        outLines.push(trimmed);
      } else {
        if (pendingSegmentTags.length > 0 && keptCount === 0) {
          outLines.push(...pendingSegmentTags);
        }
        pendingSegmentTags = [];
        outLines.push(trimmed);
      }
      continue;
    }

    const absUrl = resolveAbsoluteSegmentUrl(trimmed, normalizedBase);
    const shouldSkip = skipUrls.has(absUrl) || skipUrls.has(trimmed);
    if (shouldSkip) {
      pendingSegmentTags = [];
      continue;
    }

    if (activeKeyTag && activeKeyTag !== emittedKeyTag) {
      outLines.push(activeKeyTag);
      emittedKeyTag = activeKeyTag;
    }
    if (pendingSegmentTags.length > 0) {
      outLines.push(...pendingSegmentTags);
      pendingSegmentTags = [];
    }
    outLines.push(absUrl);
    keptCount += 1;
  }

  return {
    text: `${outLines.join('\n')}\n`,
    keptCount,
  };
}

async function fetchWithAbort(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit = {},
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<Response> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: ac.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function probeResourceStatus(
  fetchImpl: typeof fetch,
  url: string,
  headers?: Record<string, string>,
): Promise<number> {
  try {
    const r = await fetchWithAbort(fetchImpl, url, {
      method: 'HEAD',
      ...(headers && Object.keys(headers).length ? { headers } : {}),
    });
    if (r.status === 405 || r.status === 501) {
      const gr = await fetchWithAbort(fetchImpl, url, {
        method: 'GET',
        headers: {
          ...(headers || {}),
          Range: 'bytes=0-63',
        },
      });
      return gr.status;
    }
    return r.status;
  } catch {
    return 0;
  }
}

function isOkMediaStatus(status: number): boolean {
  return status === 200 || status === 206;
}

function isM3u8Candidate(url: string): boolean {
  const lower = String(url || '').toLowerCase();
  return /\.m3u8(\?|$)/i.test(lower) || lower.includes('format=hls');
}

function extractM3u8Segments(manifestText: string): string[] {
  return String(manifestText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

export async function probeVodRecovery(params: {
  url: string;
  headers?: Record<string, string>;
  errorDetail: string;
  fetchImpl?: typeof fetch;
}): Promise<VodRecoveryOutcome> {
  const rawUrl = String(params.url || '').trim();
  const fetchImpl = params.fetchImpl ?? fetch;
  const headers = params.headers;

  if (!rawUrl || isDeadLegacyCdnUrl(rawUrl)) {
    return { action: 'diagnose', diagnosis: classifyVodError(params.errorDetail, rawUrl) };
  }

  const normalizedUrl = normalizeVodPlaybackUrl(rawUrl);
  if (/^http:\/\//i.test(rawUrl) && normalizedUrl !== rawUrl) {
    return {
      action: 'switch_url',
      url: normalizedUrl,
      headers,
      reason: 'https-upgrade',
    };
  }

  const targetUrl = normalizedUrl || rawUrl;

  if (isM3u8Candidate(targetUrl)) {
    let manifestRes: Response | null = null;
    try {
      manifestRes = await fetchWithAbort(fetchImpl, targetUrl, {
        method: 'GET',
        ...(headers && Object.keys(headers).length ? { headers } : {}),
      });
    } catch {
      manifestRes = null;
    }

    if (
      manifestRes &&
      (manifestRes.status === 401 || manifestRes.status === 403) &&
      headers &&
      Object.keys(headers).length > 0
    ) {
      try {
        const headerlessRes = await fetchWithAbort(fetchImpl, targetUrl, { method: 'GET' });
        if (headerlessRes.ok) {
          const text = await headerlessRes.text();
          const segs = extractM3u8Segments(text);
          if (segs.length > 0) {
            const firstSegUrl = resolveAbsoluteSegmentUrl(segs[0], targetUrl);
            const segStatus = await probeResourceStatus(fetchImpl, firstSegUrl);
            if (isOkMediaStatus(segStatus)) {
              return {
                action: 'switch_url',
                url: targetUrl,
                headers: {},
                reason: 'headerless-retry',
              };
            }
          }
        }
      } catch {}
    }

    if (!manifestRes || !manifestRes.ok) {
      const siblingManifestUrl = getSiblingVodUrl(targetUrl);
      if (siblingManifestUrl) {
        try {
          const sibRes = await fetchWithAbort(fetchImpl, siblingManifestUrl, {
            method: 'GET',
            ...(headers && Object.keys(headers).length ? { headers } : {}),
          });
          if (sibRes.ok) {
            const sibText = await sibRes.text();
            const sibSegs = extractM3u8Segments(sibText);
            if (sibSegs.length > 0) {
              const sibSeg0 = resolveAbsoluteSegmentUrl(sibSegs[0], siblingManifestUrl);
              const sibSegStatus = await probeResourceStatus(fetchImpl, sibSeg0, headers);
              if (isOkMediaStatus(sibSegStatus)) {
                return {
                  action: 'switch_url',
                  url: siblingManifestUrl,
                  headers,
                  reason: 'sibling-host',
                };
              }
            }
          }
        } catch {}
      }

      if (manifestRes && manifestRes.status >= 400) {
        return {
          action: 'diagnose',
          diagnosis: classifyVodError(`HTTP ${manifestRes.status}`, targetUrl),
        };
      }
      return { action: 'diagnose', diagnosis: classifyVodError(params.errorDetail, targetUrl) };
    }

    const manifestText = await manifestRes.text();
    const segs = extractM3u8Segments(manifestText);
    if (segs.length === 0) {
      return {
        action: 'diagnose',
        diagnosis: {
          code: 'EMPTY_PLAYLIST',
          terminal: true,
          title: '该录播无有效视频分片',
          detail: '官方返回的索引文件为空，暂无可播放内容。',
          allowWebFallback: false,
        },
      };
    }

    const seg0Url = resolveAbsoluteSegmentUrl(segs[0], targetUrl);
    const seg0Status = await probeResourceStatus(fetchImpl, seg0Url, headers);

    if (!isOkMediaStatus(seg0Status)) {
      if (
        (seg0Status === 401 || seg0Status === 403) &&
        headers &&
        Object.keys(headers).length > 0
      ) {
        const headerlessSeg0Status = await probeResourceStatus(fetchImpl, seg0Url);
        if (isOkMediaStatus(headerlessSeg0Status)) {
          return {
            action: 'switch_url',
            url: targetUrl,
            headers: {},
            reason: 'headerless-retry',
          };
        }
      }

      const siblingManifestUrl = getSiblingVodUrl(targetUrl);
      if (siblingManifestUrl) {
        const sibSeg0Url = resolveAbsoluteSegmentUrl(segs[0], siblingManifestUrl);
        const sibSeg0Status = await probeResourceStatus(fetchImpl, sibSeg0Url, headers);
        if (isOkMediaStatus(sibSeg0Status)) {
          const sibManifestStatus = await probeResourceStatus(
            fetchImpl,
            siblingManifestUrl,
            headers,
          );
          if (isOkMediaStatus(sibManifestStatus)) {
            return {
              action: 'switch_url',
              url: siblingManifestUrl,
              headers,
              reason: 'sibling-host',
            };
          }
        }
      }

      const sampleIndices = Array.from(
        new Set(
          [0, 1, 2, Math.floor(segs.length / 2), segs.length - 1].filter(
            (idx) => idx >= 0 && idx < segs.length,
          ),
        ),
      );
      const sampledStatuses: number[] = [seg0Status];
      let hasAliveSegment = false;

      for (const idx of sampleIndices) {
        if (idx === 0) continue;
        const u = resolveAbsoluteSegmentUrl(segs[idx], targetUrl);
        const st = await probeResourceStatus(fetchImpl, u, headers);
        sampledStatuses.push(st);
        if (isOkMediaStatus(st)) {
          hasAliveSegment = true;
          break;
        }
      }

      if (hasAliveSegment) {
        const skipUrls = new Set<string>([seg0Url]);
        const leadingLimit = Math.min(8, segs.length);
        for (let i = 1; i < leadingLimit; i += 1) {
          const u = resolveAbsoluteSegmentUrl(segs[i], targetUrl);
          const st = await probeResourceStatus(fetchImpl, u, headers);
          if (isOkMediaStatus(st)) break;
          skipUrls.add(u);
        }
        const rewritten = rewriteM3u8SkippingDeadSegments(manifestText, targetUrl, skipUrls);
        if (rewritten.keptCount > 0) {
          return {
            action: 'healed_m3u8',
            manifestText: rewritten.text,
            headers,
            reason: 'skip-dead-leading-segments',
          };
        }
      }

      if (sampledStatuses.length > 0 && sampledStatuses.every((st) => st === 478)) {
        return {
          action: 'diagnose',
          diagnosis: classifyVodError('Response code: 478', targetUrl),
        };
      }
      if (sampledStatuses.length > 0 && sampledStatuses.every((st) => st === 404)) {
        return {
          action: 'diagnose',
          diagnosis: classifyVodError('Response code: 404', targetUrl),
        };
      }
    }

    return { action: 'diagnose', diagnosis: classifyVodError(params.errorDetail, targetUrl) };
  }

  // Non-HLS direct video (.mp4 / direct stream)
  if (headers && Object.keys(headers).length > 0) {
    const errStatus = extractHttpStatusFromError(params.errorDetail);
    const directStatus = errStatus ?? (await probeResourceStatus(fetchImpl, targetUrl, headers));
    if (directStatus === 401 || directStatus === 403) {
      const headerlessStatus = await probeResourceStatus(fetchImpl, targetUrl);
      if (isOkMediaStatus(headerlessStatus)) {
        return {
          action: 'switch_url',
          url: targetUrl,
          headers: {},
          reason: 'headerless-retry',
        };
      }
    }
  }

  const siblingDirect = getSiblingVodUrl(targetUrl);
  if (siblingDirect) {
    const siblingStatus = await probeResourceStatus(fetchImpl, siblingDirect, headers);
    if (isOkMediaStatus(siblingStatus)) {
      return {
        action: 'switch_url',
        url: siblingDirect,
        headers,
        reason: 'sibling-host',
      };
    }
  }

  return { action: 'diagnose', diagnosis: classifyVodError(params.errorDetail, targetUrl) };
}
