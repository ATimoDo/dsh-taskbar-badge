import { NativeBadge } from '../native-badge.js';

const hostPid = Number(process.argv[2] ?? process.env.DSH_HOST_PID ?? 0);
const badge = new NativeBadge(hostPid);
try {
  console.log('status', JSON.stringify(await badge.request()));
  console.log('show', JSON.stringify(await badge.request(3)));
  await new Promise(resolve => setTimeout(resolve, 1200));
  console.log('hide', JSON.stringify(await badge.request(0)));
} finally {
  await badge.dispose();
}