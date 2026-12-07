import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// The style limits live in four places by necessity: the Host schema, the
// renderer, the PowerShell protocol check and the C# renderer. Nothing at
// runtime can share them across those languages, so this test fails the moment
// one copy drifts.
const root = join(fileURLToPath(new URL('../', import.meta.url)));
const files = {
  runtime: readFileSync(join(root, 'runtime.js'), 'utf8'),
  client: readFileSync(join(root, 'client.js'), 'utf8'),
  powershell: readFileSync(join(root, 'native-badge.ps1'), 'utf8'),
  csharp: readFileSync(join(root, 'TaskbarBadge.cs'), 'utf8'),
};

const EXPECTED = {
  sizeMin: '6',
  sizeMax: '16',
  countMin: '1',
  countMax: '99',
  positionPercentMax: '100',
  positions: ['bottom-right', 'bottom-left', 'top-right', 'top-left', 'custom'],
};

test('host schema uses the shared style limits', () => {
  assert.match(files.runtime, /size: z\.natural\(\)\.min\(6\)\.max\(16\)/);
  assert.match(files.runtime, /testCount: z\.natural\(\)\.min\(1\)\.max\(99\)/);
  assert.match(files.runtime, /position: z\.string\(\)\.pattern\(\/\^\(bottom-right\|bottom-left\|top-right\|top-left\|custom\)\$\/\)/);
});

test('renderer clamps with the same limits', () => {
  assert.match(files.client, /size: clampInt\(input\?\.size, 6, 16,/);
  assert.match(files.client, /testCount: clampInt\(input\?\.testCount, 1, 99,/);
  for (const position of EXPECTED.positions) {
    assert.ok(files.client.includes(`'${position}'`), `renderer is missing position ${position}`);
  }
});

test('PowerShell protocol accepts the same limits', () => {
  assert.match(files.powershell, /\$style\.size -lt 6 -or \$style\.size -gt 16/);
  assert.match(files.powershell, /\$style\.positionX -lt 0 -or \$style\.positionX -gt 100/);
  assert.match(files.powershell, /\$style\.positionY -lt 0 -or \$style\.positionY -gt 100/);
  assert.ok(files.powershell.includes("@('bottom-right','bottom-left','top-right','top-left','custom')"));
});

test('C# clamps with the same limits', () => {
  assert.match(files.csharp, /Math\.Max\(6, Math\.Min\(16, badgeStyleSize\.Value\)\)/);
  assert.match(files.csharp, /Math\.Max\(0, Math\.Min\(100, positionX\.Value\)\)/);
  assert.match(files.csharp, /Math\.Max\(0, Math\.Min\(100, positionY\.Value\)\)/);
  for (const position of EXPECTED.positions) {
    assert.ok(files.csharp.includes(`"${position}"`), `C# is missing position ${position}`);
  }
});

test('the badge disc is drawn at the native small-icon size', () => {
  // The native overlay is painted by Windows at SM_CXSMICON; the layered window
  // must use the same physical size or the two paths look different.
  assert.match(files.csharp, /GetSystemMetrics\(49\)/);
  assert.match(files.csharp, /overlay \* styleSize \/ 16\.0/);
});
