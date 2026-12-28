import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/**
 * @param {string} relPath
 * @param {Record<string, any>} [mocks]
 * @returns {any}
 */
function loadTs(relPath, mocks = {}) {
  const source = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText;
  /** @type {{ exports: Record<string, any> }} */
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (/** @type {string} */ id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`unexpected import: ${id}`);
    },
    console,
    Date,
    Math,
    Uint8Array,
    globalThis,
  });
  return module.exports;
}

const paSigner = loadTs('../src/auth/paSigner.ts');
const auth = loadTs('../src/auth/index.ts', { './paSigner': paSigner });

// 1. md5AsciiHex matches Node crypto MD5
for (const sample of [
  '',
  'abc',
  '179830773189065ee4d0935e848a6b3825c820a47899b' + 'ejrw9u345h32u@#&%^#G',
]) {
  const expected = crypto.createHash('md5').update(sample, 'utf8').digest('hex');
  assert.equal(paSigner.md5AsciiHex(sample), expected);
}

// 2. Pure JS generatePaPure matches assets/2.wasm byte-for-byte for the same (ts, rand32)
/** @type {any} */
const wasmGlue = require(fileURLToPath(new URL('../src/auth/wasm.js', import.meta.url)));
const initWasmBinary = wasmGlue.default || wasmGlue;
await initWasmBinary(readFileSync(new URL('../assets/2.wasm', import.meta.url)));

for (let i = 0; i < 5; i += 1) {
  const wasmPa = wasmGlue.__x6c2adf8__();
  const decoded = Buffer.from(wasmPa, 'base64').toString('utf8');
  assert.equal(wasmPa.length, 116);
  assert.equal(decoded.length, 87);
  assert.match(decoded, /^\d{13}[0-9a-f]{32}[0-9a-f]{32}2021060901$/);

  const tsMs = Number(decoded.slice(0, 13));
  const rand32 = decoded.slice(13, 45);
  const purePa = paSigner.generatePaPure(tsMs, rand32);
  assert.equal(purePa, wasmPa);
}

// 3. auth/index.ts exports, shape, UUIDv4 bits, and cache semantics
await auth.initWasm();
assert.equal(auth.isWasmReady(), true);
assert.equal(auth.getWasmError(), '');
assert.equal(auth.WebViewSigner(), null);
assert.equal(auth.WebViewSignerHost(), null);

const pa1 = await auth.generatePaAsync({ fresh: true });
assert.equal(typeof pa1, 'string');
assert.equal(pa1.length, 116);
const decoded1 = Buffer.from(pa1, 'base64').toString('utf8');
assert.match(decoded1, /^\d{13}[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}[0-9a-f]{32}2021060901$/);

const paCached = await auth.generatePaAsync();
assert.equal(paCached, pa1);

auth.invalidatePaCache();
const pa2 = await auth.generatePaAsync();
assert.notEqual(pa2, pa1);

console.log('✅ pa-signer.test.mjs passed');
