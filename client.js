window.__ModuleLoader__.load({
  id: 'dsh-taskbar-badge',
  factory(require) {
    const React = require('react');
    return {
      inject: ['slots', 'uiSession', 'connection'],
      apply(ctx) {
        // The TodoGate is optional. A slot API mismatch must never prevent the
        // presence/badge client from being applied.
        try {
          ctx.effect(() => {
          const slotName = 'conversation.input.dock';
          let registration = null;
          const install = () => {
            if (registration) return;
            const entry = ctx.slots.entries(slotName).find(item => item?.options?.id === 'todo');
            if (!entry?.component) return;
            const Original = entry.component;
            const TodoGate = props => {
              const todos = props?.useProjection?.('todos');
              if (!todos?.length || todos.every(item => item?.status === 'completed')) return null;
              return React.createElement(Original, props);
            };
            const options = { ...entry.options, name: slotName };
            if (entry.locale !== undefined) options.locale = entry.locale;
            for (const key of ['select', 'inject', 'children', 'store']) {
              if (entry[key] !== undefined) options[key] = entry[key];
            }
            registration = ctx.slots.register(options, TodoGate);
          };
          install();
          const unsubscribe = ctx.slots.subscribe(slotName, install);
          return () => {
            unsubscribe();
            if (registration) {
              registration();
              registration = null;
            }
          };
          });
        } catch (error) {
          console.warn('taskbar-badge: TodoGate unavailable', error);
        }

        if (!/win/i.test(navigator.userAgentData?.platform ?? navigator.platform)) return;

        ctx.effect(() => {
          const clientId = crypto.randomUUID();
          const desktop = location.protocol === 'dsh-app:';
          // Electron's own overlay icon is the only way to make the badge part
          // of the taskbar button (it then moves with the icon, like Codex).
          // Desktop builds before the shell patch simply do not expose it.
          const shellBadge = desktop && window.dshDesktop?.badge
            && typeof window.dshDesktop.badge.set === 'function' ? window.dshDesktop.badge : null;
          const controller = new AbortController();
          const sessionStore = ctx.uiSession.adapter.current;
          let selected = sessionStore.getSnapshot().key;
          let revision = 0;
          let disposed = false;
          let queued = false;
          // Opening/loading this page is itself an acknowledgement. It must
          // not be inferred from window focus, which a taskbar hover preview
          // can briefly trigger.
          let activationRequested = true;

          const publish = async () => {
            if (disposed) return;
            const activated = activationRequested;
            activationRequested = false;
            const focused = document.visibilityState === 'visible' && document.hasFocus();
            const sessionIds = focused && typeof selected === 'string' ? [selected] : [];
            try {
              await ctx.connection.rpc.call('/api', 'taskbar-badge/presence',
                { protocol: 2, clientVersion: 3, clientId, revision: ++revision, desktop, shellBadge: Boolean(shellBadge), focused, activated: activated && focused, sessionIds }, controller.signal);
            } catch {
              // Connection recovery and the heartbeat publish a fresh presence.
            }
          };
          const schedule = () => {
            if (queued || disposed) return;
            queued = true;
            queueMicrotask(() => { queued = false; void publish(); });
          };
          const activate = () => {
            activationRequested = true;
            schedule();
          };
          const unsubscribe = sessionStore.subscribe(() => {
            const next = sessionStore.getSnapshot().key;
            if (next === selected) return;
            selected = next;
            schedule();
          });
          const unsubscribeConnection = ctx.connection.generation.subscribe(schedule);
          // A taskbar hover preview can briefly focus the window. Treat only
          // deliberate input as an acknowledgement: a pointer press inside the
          // page, or the page becoming visible again (restore from the taskbar).
          const onVisibility = () => {
            if (document.visibilityState !== 'visible') {
              schedule();
              return;
            }
            // The visibility change can arrive just before the window regains
            // focus; let the focus settle before publishing the activation.
            setTimeout(() => {
              if (!disposed && document.visibilityState === 'visible') activate();
            }, 300);
          };
          window.addEventListener('focus', schedule);
          window.addEventListener('blur', schedule);
          document.addEventListener('pointerdown', activate, true);
          document.addEventListener('visibilitychange', onVisibility);
          const heartbeat = setInterval(schedule, 15000);
          schedule();

          // Codex-style 16x16 overlay, matching Chromium's Windows taskbar
          // badge: the #26252D disc fills the whole canvas so Windows anchors
          // it flush with the icon's lower-right corner. The numeral uses the
          // regular-weight UI font, is auto-sized to fit a 10px box, and is
          // centred by its ink bounds instead of its em box.
          const drawBadge = value => {
            const canvas = document.createElement('canvas');
            canvas.width = 16;
            canvas.height = 16;
            const context = canvas.getContext('2d');
            if (!context) return null;
            const label = value > 99 ? '99+' : String(value);
            context.clearRect(0, 0, 16, 16);
            context.fillStyle = '#26252D';
            context.beginPath();
            context.arc(8, 8, 8, 0, Math.PI * 2);
            context.fill();
            context.fillStyle = '#FFFFFF';
            const family = '"Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';
            context.textAlign = 'center';
            context.textBaseline = 'alphabetic';
            let fontSize = 24;
            let metrics;
            for (;;) {
              context.font = '400 ' + fontSize + 'px ' + family;
              metrics = context.measureText(label);
              const width = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight;
              const height = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
              if (fontSize <= 7 || (width <= 10 && height <= 10)) break;
              fontSize--;
            }
            const x = 8 - (metrics.actualBoundingBoxRight - metrics.actualBoundingBoxLeft) / 2;
            const y = 8 + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
            context.fillText(label, x, y);
            return canvas.toDataURL('image/png');
          };
          let badgeTimer;
          let shownCount = -1;
          let lastPaintAt = 0;
          const syncShellBadge = async () => {
            if (!shellBadge || disposed) return;
            try {
              const focused = document.visibilityState === 'visible' && document.hasFocus();
              const sessionIds = focused && typeof selected === 'string' ? [selected] : [];
              const result = await ctx.connection.rpc.call('/api', 'taskbar-badge/presence',
                { protocol: 2, clientVersion: 3, clientId, revision: ++revision, desktop, shellBadge: Boolean(shellBadge), focused, activated: false, sessionIds }, controller.signal);
              const count = Number(result?.count ?? result?.value?.count ?? 0);
              const paint = result?.paint ?? result?.value?.paint;
              if (paint === false) return;
              if (!Number.isFinite(count)) return;
              const now = Date.now();
              if (count === shownCount && now - lastPaintAt < 4000) return;
              shownCount = count;
              lastPaintAt = now;
              const image = count > 0 ? drawBadge(count) : null;
              await shellBadge.set(image, count > 0 ? `${count} 个未读会话` : '');
            } catch {
              // Keep the last painted badge; the next tick retries.
            }
          };
          if (shellBadge) {
            void syncShellBadge();
            badgeTimer = setInterval(syncShellBadge, 800);
          }

          return () => {
            disposed = true;
            clearInterval(heartbeat);
            if (badgeTimer) clearInterval(badgeTimer);
            unsubscribe();
            unsubscribeConnection();
            window.removeEventListener('focus', schedule);
            window.removeEventListener('blur', schedule);
            document.removeEventListener('pointerdown', activate, true);
            document.removeEventListener('visibilitychange', onVisibility);
            // Mark this view inactive; revision rejects earlier in-flight messages.
            void ctx.connection.rpc.call('/api', 'taskbar-badge/presence',
              { protocol: 2, clientVersion: 3, clientId, revision: ++revision, desktop, shellBadge: Boolean(shellBadge), focused: false, activated: false, sessionIds: [] }).catch(() => {});
            controller.abort();
          };
        });
      },
    };
  },
});