// Minimal ASAR packer for local patching experiments.
// Layout: [uint32 4][uint32 headerSize] [uint32 payloadSize][uint32 stringSize][json][pad] [files...]
const fs = require('fs');
const path = require('path');

const source = process.argv[2];
const output = process.argv[3];

function walk(dir, root, files, entries) {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = path.posix.join(root, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      const child = { files: {} };
      entries[rel] = child;
      walk(full, rel, files, child.files);
    } else {
      const data = fs.readFileSync(full);
      const entry = { size: data.length, offset: null };
      files.push({ rel, data, entry });
      entries[rel] = entry;
    }
  }
}

const files = [];
const tree = { files: {} };
walk(source, '', files, tree.files);

const headerString = Buffer.from(JSON.stringify(tree), 'utf8');
let headerPayloadSize = 4 + headerString.length;
while (headerPayloadSize % 4 !== 0) headerPayloadSize++;
const header = Buffer.alloc(4 + headerPayloadSize);
header.writeUInt32LE(headerPayloadSize, 0);
header.writeUInt32LE(headerString.length, 4);
headerString.copy(header, 8);
const dataBase = 8 + 4 + headerPayloadSize;

let cursor = 0;
function setOffsets(node, prefix) {
  for (const [name, value] of Object.entries(node)) {
    const rel = prefix ? `${prefix}/${name}` : name;
    if (value.files) { setOffsets(value.files, rel); continue; }
    const item = files.find((f) => f.rel === rel);
    item.entry.offset = String(cursor);
    cursor += item.data.length;
  }
}
setOffsets(tree.files, '');

// Rebuild header after offsets were filled (JSON string changed length).
const headerString2 = Buffer.from(JSON.stringify(tree), 'utf8');
let payload2 = 4 + headerString2.length;
while (payload2 % 4 !== 0) payload2++;
const header2 = Buffer.alloc(4 + payload2);
header2.writeUInt32LE(payload2, 0);
header2.writeUInt32LE(headerString2.length, 4);
headerString2.copy(header2, 8);
const dataBase2 = 8 + 4 + payload2;

const out = fs.openSync(output, 'w');
fs.writeSync(out, Buffer.from([4, 0, 0, 0]));
const sizeBuf = Buffer.alloc(4);
sizeBuf.writeUInt32LE(4 + payload2, 0);
fs.writeSync(out, sizeBuf);
fs.writeSync(out, header2);
for (const f of files) fs.writeSync(out, f.data);
fs.closeSync(out);
console.log(`packed ${files.length} files, header=${4 + payload2}, dataBase=${dataBase2}, total=${fs.statSync(output).size}`);
