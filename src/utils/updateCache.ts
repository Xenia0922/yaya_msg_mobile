export interface UpdateCache {
  checkedDate: string;
  checkedAt: number;
  latestTag: string;
  latestUrl: string;
  releaseNotes: string;
}

export function localTodayKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseUpdateCache(raw: string | null): UpdateCache {
  const empty: UpdateCache = {
    checkedDate: '',
    checkedAt: 0,
    latestTag: '',
    latestUrl: '',
    releaseNotes: '',
  };
  if (!raw) return empty;
  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      return {
        checkedDate: String(parsed?.checkedDate || ''),
        checkedAt: Number(parsed?.checkedAt) || 0,
        latestTag: String(parsed?.latestTag || ''),
        latestUrl: String(parsed?.latestUrl || ''),
        releaseNotes: String(parsed?.releaseNotes || ''),
      };
    } catch {
      return empty;
    }
  }
  const legacyTs = Number(raw) || 0;
  return { ...empty, checkedAt: legacyTs };
}

interface ParsedVersion {
  core: number[];
  prerelease: string[];
}

function parseVersion(v: string): ParsedVersion {
  const cleaned = String(v || '')
    .trim()
    .replace(/^v/i, '')
    .split('+')[0]
    .trim();
  if (!cleaned) return { core: [], prerelease: [] };
  const dashIdx = cleaned.indexOf('-');
  const corePart = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const prePart = dashIdx >= 0 ? cleaned.slice(dashIdx + 1) : '';
  const core = corePart
    .split('.')
    .map((seg) => (/^\d+$/.test(seg) ? parseInt(seg, 10) : NaN))
    .filter((n) => !Number.isNaN(n));
  const prerelease = prePart
    ? prePart
        .split('.')
        .map((seg) => seg.trim())
        .filter(Boolean)
    : [];
  return { core, prerelease };
}

function comparePreSegment(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const na = parseInt(a, 10);
    const nb = parseInt(b, 10);
    return na === nb ? 0 : na > nb ? 1 : -1;
  }
  if (aNum !== bNum) {
    return aNum ? -1 : 1;
  }
  if (a === b) return 0;
  return a > b ? 1 : -1;
}

function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  const coreLen = Math.max(a.core.length, b.core.length);
  for (let i = 0; i < coreLen; i += 1) {
    const x = a.core[i] || 0;
    const y = b.core[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (!aPre.length && !bPre.length) return 0;
  if (!aPre.length) return 1;
  if (!bPre.length) return -1;
  const preLen = Math.min(aPre.length, bPre.length);
  for (let i = 0; i < preLen; i += 1) {
    const diff = comparePreSegment(aPre[i], bPre[i]);
    if (diff !== 0) return diff;
  }
  if (aPre.length === bPre.length) return 0;
  return aPre.length > bPre.length ? 1 : -1;
}

export function isSameVersion(aVersion: string, bVersion: string): boolean {
  const a = parseVersion(aVersion);
  const b = parseVersion(bVersion);
  if (!a.core.length || !b.core.length) return false;
  return compareVersions(a, b) === 0;
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  if (!a.core.length) return false;
  return compareVersions(a, b) > 0;
}

export function formatReleaseNotesForDisplay(notes: string): string {
  const trimmed = String(notes || '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/^#+\s+[^\n]*(?:\r?\n)+/, '').trim();
}

export function shouldPromptDailyUpdate({
  hasUpdate,
  force,
  promptedDate,
  today,
}: {
  hasUpdate: boolean;
  force: boolean;
  promptedDate: string;
  today: string;
}): boolean {
  return !force && hasUpdate && promptedDate !== today;
}

export function evaluateUpdateFromCache(
  cached: UpdateCache,
  currentVersion: string,
  promptedDate: string,
  today: string,
  defaultUrl: string,
) {
  const hasUpdate = !!cached.latestTag && isNewerVersion(cached.latestTag, currentVersion);
  return {
    hasUpdate,
    latestVersion: hasUpdate ? cached.latestTag : '',
    latestUrl: hasUpdate ? cached.latestUrl || defaultUrl : '',
    releaseNotes: hasUpdate ? cached.releaseNotes : '',
    pendingDailyPrompt: shouldPromptDailyUpdate({ hasUpdate, force: false, promptedDate, today }),
  };
}
