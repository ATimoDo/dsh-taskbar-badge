import { NativeBadge } from '../native-badge.js';

const hostPid = Number(process.argv[2] ?? 0);
const badge = new NativeBadge(hostPid);
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  console.log('show', JSON.stringify(await badge.request(3)));
  for (let i = 0; i < 8; i++) {
    await sleep(500);
    const s = await badge.request();
    console.log('t' + ((i + 1) * 500), JSON.stringify({ iconFound: s.iconFound, anchorX: s.anchorX, anchorY: s.anchorY, score: s.anchorScore, locateCount: s.locateCount }));
  }
  console.log('hide', JSON.stringify(await badge.request(0)));
} finally {
  await badge.dispose();
}
