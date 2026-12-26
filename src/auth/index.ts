import { generatePaPure } from './paSigner';

const PA_CACHE_TTL_MS = 15000;
let _cachedPa: string | null = null;
let _cachedPaAt = 0;
let _lastError = '';

export function getWasmError(): string {
  return _lastError;
}

function hasFreshCachedPa(): boolean {
  if (!_cachedPa) return false;
  const delta = Date.now() - _cachedPaAt;
  return delta >= 0 && delta < PA_CACHE_TTL_MS;
}

export function invalidatePaCache(): void {
  _cachedPa = null;
  _cachedPaAt = 0;
}

export function isWasmReady(): boolean {
  return true;
}

export function initWasm(): Promise<void> {
  return Promise.resolve();
}

export function generatePa(): string | null {
  try {
    const pa = generatePaPure();
    _lastError = '';
    return pa;
  } catch (e: unknown) {
    _lastError = e instanceof Error ? e.message : String(e);
    return null;
  }
}

export async function generatePaAsync(options?: { fresh?: boolean }): Promise<string | null> {
  const cached = !options?.fresh && hasFreshCachedPa() ? _cachedPa : null;
  if (cached) return cached;
  const pa = generatePa();
  if (pa) {
    _cachedPa = pa;
    _cachedPaAt = Date.now();
  }
  return pa;
}

export function WebViewSigner(): null {
  return null;
}

export function WebViewSignerHost(): null {
  return null;
}
