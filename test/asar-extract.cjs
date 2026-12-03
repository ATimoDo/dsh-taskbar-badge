const fs = require('fs');
const file = process.argv[2];
const out = process.argv[3];
const buf = fs.readFileSync(file);
const jsonLen = buf.readUInt32LE(12);
const header = JSON.parse(buf.slice(16, 16 + jsonLen).toString('utf8'));
const base = 16 + jsonLen;
function get(node, parts) {
  let cur = node;
  for (const p of parts) { cur = cur.files[p]; if (!cur) return null; }
  return cur;
}
const parts = process.argv[4].split('/');
const entry = get(header, parts);
if (!entry) { console.error('not found'); process.exit(1); }
if (entry.unpacked) { console.error('unpacked'); process.exit(2); }
const data = buf.slice(base + Number(entry.offset), base + Number(entry.offset) + entry.size);
fs.writeFileSync(out, data);
console.log('wrote', out, data.length);
