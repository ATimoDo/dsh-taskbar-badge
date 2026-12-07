import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

export class NativeBadge {
  pending = new Map();
  inflight = new Map();
  sequence = 0;
  disposed = false;
  // Successful replies so far. A helper that dies before its first answer is
  // almost certainly misconfigured (AV, policy, broken Add-Type) and must not
  // be respawned in a tight loop; one that answered before is worth retrying.
  successes = 0;
  timeouts = 0;
  last = {
    count: 0, windows: 0, verifiedWindows: 0, foreground: false, ownerPid: 0,
    iconFound: false, taskbarVisible: false, anchorX: 0, anchorY: 0,
    anchorScore: 0, badgeSize: 0, locateCount: 0,
  };
  error = null;

  constructor(hostPid = process.pid) {
    const powershell = join(process.env.SystemRoot || 'C:\Windows',
      'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    this.child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Sta',
      '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./native-badge.ps1', import.meta.url)),
      '-HostProcessId', String(hostPid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.lines = createInterface({ input: this.child.stdout });
    this.lines.on('line', line => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      const waiter = this.pending.get(reply.id);
      if (!waiter) return;
      this.pending.delete(reply.id);
      clearTimeout(waiter.timer);
      if (reply.ok) {
        this.last = reply;
        this.error = null;
        this.successes++;
        waiter.resolve(reply);
      } else {
        this.error = reply.error;
        waiter.reject(new Error(reply.error));
      }
    });
    let stderr = '';
    this.child.stderr.on('data', data => { stderr = (stderr + data.toString()).slice(-3000); });
    const fail = error => {
      this.error = error.message;
      for (const waiter of this.pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      this.pending.clear();
      this.inflight.clear();
    };
    this.child.on('error', fail);
    this.child.stdin.on('error', fail);
    this.closed = new Promise(resolve => this.child.once('close', (code, signal) => {
      if (!this.disposed) fail(new Error(stderr.trim() || `Native badge exited: ${code ?? signal}`));
      resolve();
    }));
  }

  request(count, style) {
    if (this.disposed || this.child.exitCode !== null || this.child.signalCode !== null)
      return Promise.reject(new Error(this.error || 'Native badge is stopped'));
    // Identical requests already in flight share one round trip. Presence and the
    // 700 ms foreground probe can otherwise queue the same status query faster
    // than the helper answers, and every stale reply is wasted work.
    const key = JSON.stringify([count ?? null, style ?? null]);
    const running = this.inflight.get(key);
    if (running) return running;
    const promise = new Promise((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.inflight.delete(key);
        this.timeouts++;
        this.error = 'Windows taskbar did not respond within 10 seconds';
        reject(new Error(this.error));
      }, 10_000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({
        id,
        ...(count === undefined ? {} : { count }),
        ...(style === undefined ? {} : { style }),
      }) + '\n');
    });
    this.inflight.set(key, promise);
    promise.then(
      () => this.inflight.delete(key),
      () => this.inflight.delete(key),
    );
    return promise;
  }

  async dispose() {
    if (this.disposed) return this.closed;
    this.disposed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Native badge disposed'));
    }
    this.pending.clear();
    this.inflight.clear();
    this.child.stdin.end();
    const timer = setTimeout(() => this.child.kill(), 3000);
    try { await this.closed; } finally { clearTimeout(timer); this.lines.close(); }
  }
}
