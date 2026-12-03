const fs = require('fs');
const p = 'D:/Apps/DeepSeek Harness/resources/app.asar';
const fd = fs.openSync(p, 'r');
const b = Buffer.alloc(16);
fs.readSync(fd, b, 0, 16, 0);
const headerSize = b.readUInt32LE(4);
const jsonLen = b.readUInt32LE(12);
const jb = Buffer.alloc(jsonLen);
fs.readSync(fd, jb, 0, jsonLen, 16);
const json = JSON.parse(jb.toString('utf8'));
const base = 8 + headerSize;
function find(node, path) {
  if (!node.files) return null;
  for (const [k, v] of Object.entries(node.files)) {
    const np = path ? path + '/' + k : k;
    if (v.files) { const r = find(v, np); if (r) return r; }
    else if (np === 'lib/main.js' || np === 'lib/preload-app.cjs') return { path: np, ...v };
  }
  return null;
}
for (const name of ['lib/main.js', 'lib/preload-app.cjs']) {
  const e = find(json, '');
  // traverse directly
  let n = json;
  for (const part of name.split('/')) n = n.files[part];
  const off = Number(n.offset), size = Number(n.size);
  const buf = Buffer.alloc(Math.min(300000, size));
  fs.readSync(fd, buf, 0, buf.length, base + off);
  const text = buf.toString('utf8');
  console.log(name, 'offset=' + off, 'size=' + size, 'head=' + JSON.stringify(text.slice(0, 30)), 'badgeSet=' + text.includes('badgeSet'));
}
fs.closeSync(fd);
