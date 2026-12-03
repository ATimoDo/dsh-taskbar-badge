// Patch two files inside an existing app.asar without repacking the whole archive:
// append the new blobs at the end and point the two entries at them.
const fs = require('fs');

const [originalPath, mainPath, preloadPath, outputPath] = process.argv.slice(2);
const buf = fs.readFileSync(originalPath);
const headerSize = buf.readUInt32LE(4); // size of header pickle at offset 8
const jsonLen = buf.readUInt32LE(12);
const header = JSON.parse(buf.slice(16, 16 + jsonLen).toString('utf8'));
const dataBase = 8 + headerSize;
const originalJsonLen = jsonLen;

function findFile(node, parts) {
  let cur = node;
  for (const part of parts) {
    cur = cur.files[part];
    if (!cur) throw new Error('missing ' + parts.join('/'));
  }
  return cur;
}

const targets = [
  { entry: findFile(header, ['lib', 'main.js']), data: fs.readFileSync(mainPath), name: 'lib/main.js' },
  { entry: findFile(header, ['lib', 'preload-app.cjs']), data: fs.readFileSync(preloadPath), name: 'lib/preload-app.cjs' },
];

let appendOffset = buf.length - dataBase;
for (const t of targets) {
  const oldOffset = String(t.entry.offset);
  t.entry.offset = String(appendOffset);
  t.entry.size = t.data.length;
  console.log(`${t.name}: offset ${oldOffset} -> ${t.entry.offset} (${t.entry.offset.length} chars), size ${t.data.length}`);
  appendOffset += t.data.length;
}

const newJson = Buffer.from(JSON.stringify(header), 'utf8');
console.log(`json ${originalJsonLen} -> ${newJson.length} (delta ${newJson.length - originalJsonLen})`);
if (newJson.length > originalJsonLen) throw new Error('header JSON grew; need full repack');
if (newJson.length !== originalJsonLen) throw new Error('header JSON length changed; refusing in-place patch');

const out = fs.openSync(outputPath, 'w');
// size pickle: uint32 4, uint32 headerSize
const sizePickle = Buffer.alloc(8);
sizePickle.writeUInt32LE(4, 0);
sizePickle.writeUInt32LE(headerSize, 4);
fs.writeSync(out, sizePickle);
// header pickle: payload size, string length, json, padding
const payloadSize = headerSize - 4;
const headerBuf = Buffer.alloc(4 + payloadSize);
headerBuf.writeUInt32LE(payloadSize, 0);
headerBuf.writeUInt32LE(newJson.length, 4);
newJson.copy(headerBuf, 8);
fs.writeSync(out, headerBuf);
// original data section untouched
fs.writeSync(out, buf.slice(dataBase));
// appended blobs
for (const t of targets) fs.writeSync(out, t.data);
fs.closeSync(out);
console.log('wrote', outputPath, fs.statSync(outputPath).size, 'bytes (original', buf.length + ')');
