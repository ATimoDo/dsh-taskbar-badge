import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));

for (const file of manifest.files) await access(new URL(file, root));

assert.equal(manifest.name, 'dsh-taskbar-badge');
assert.equal(manifest.private, undefined, 'a published bundle must not be private');
assert.equal(manifest.license, 'MIT');
assert.ok(manifest.repository?.url, 'repository.url is required by the plugin market');
assert.equal(manifest.engines?.dsh, undefined, 'no DSH version gate: the bundle should load on any runtime');
assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
assert.equal(manifest.dsh.client.immediately, true);
assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'));

const locales = { en: 'docs/DETAIL.md', zh: 'docs/DETAIL.zh.md' };
for (const [language, detail] of Object.entries(locales)) {
  const value = JSON.parse(await readFile(new URL(`locale/${language}.json`, root), 'utf8'));
  assert.ok(value.meta.title && value.meta.description, `locale/${language}.json needs title and description`);
  assert.equal(value.meta.detail, detail);
  const document = (await readFile(new URL(detail, root), 'utf8')).trim();
  const lines = document.split('\n').filter(line => line.trim() !== '');
  assert.equal(lines.length, 1, `${detail} must be exactly one image line`);
  const image = /^!\[[^\]]+\]\(([^)]+)\)$/.exec(lines[0]);
  assert.ok(image, `${detail} must be a markdown image`);
  await access(new URL(`docs/${image[1]}`, root));
}

const patch = await readFile(new URL('cordis.patch.yml', root), 'utf8');
assert.ok(patch.includes(`name: '${manifest.name}'`), 'the patch must insert the published package name');

// Artwork rules: vector only, no lettering, no scripting, no embedded raster.
for (const file of ['icon.svg', 'docs/preview.svg']) {
  const art = await readFile(new URL(file, root), 'utf8');
  for (const banned of ['<text', '<style', '<script', '<foreignObject', '<image', '<animate', 'font-family']) {
    assert.ok(!art.includes(banned), `${file} must not contain ${banned}`);
  }
  assert.ok(art.length < 1024 * 1024, `${file} must stay under 1 MiB`);
  assert.ok(art.includes('viewBox="0 0 36 36"') || art.includes('viewBox="0 0 640 300"'), `${file} has an unexpected canvas`);
}

const client = await readFile(new URL('client.js', root), 'utf8');
assert.ok(client.includes(`id: '${manifest.name}'`), 'the client module id must equal the package name');

const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
for (const file of ['index.js', 'host.js', 'main.js', 'runtime.js', 'client.js', 'completion-state.js', 'native-badge.js', 'shell-patch.js']) {
  const result = spawnSync(process.execPath, ['--check', new URL(file, root).pathname.replace(/^\/(\w:)/, '$1')], { env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || file + ' syntax check failed');
}

console.log('Manifest, packaged files, English/Chinese metadata, detail documents and JavaScript syntax: passed');
