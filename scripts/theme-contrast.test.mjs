import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');

const compiled = ts.transpileModule(readFileSync(join(root, 'src/theme/colors.ts'), 'utf8'), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2020,
    esModuleInterop: true,
  },
}).outputText;

const mod = { exports: {} };
vm.runInNewContext(compiled, {
  module: mod,
  exports: mod.exports,
  require: (id) => (id.includes('useAppTheme') ? { useResolvedTheme: () => 'light' } : {}),
});

const { Palettes } = mod.exports;

function relativeLuminance(hex) {
  const clean = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const channel = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

for (const name of ['light', 'dark']) {
  const p = Palettes[name];
  const bodyPairs = [
    ['label/background', p.label, p.background, 7.0],
    ['label/surface', p.label, p.surface, 7.0],
    ['labelSecondary/background', p.labelSecondary, p.background, 4.5],
    ['labelSecondary/surface', p.labelSecondary, p.surface, 4.5],
  ];

  for (const [label, fg, bg, minRatio] of bodyPairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(
      ratio >= minRatio,
      `${name} ${label}: ${fg} on ${bg} contrast ${ratio.toFixed(2)}:1 is below ${minRatio}:1`,
    );
  }

  for (const key of [
    'tint',
    'tintSoft',
    'tintBorder',
    'onTint',
    'successSoft',
    'warningSoft',
    'dangerSoft',
    'infoSoft',
  ]) {
    assert.ok(p[key], `${name}.${key} should be defined`);
  }
}

assert.equal(Palettes.light.tint.toLowerCase(), '#ff6f91', '浅色模式应保留原版柔和樱花粉');
assert.equal(Palettes.dark.tint.toLowerCase(), '#ff8fa8', '深色模式应保留原版柔和浅樱花粉');
assert.notEqual(Palettes.light.surface.toUpperCase(), '#FFFFFF', '浅色卡片底应避免纯白眩光');

console.log('主题色彩护眼可读性与 Token 完整性测试通过');
