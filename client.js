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

          // Codex-style 16x16 overlay. The disc fills its configured size at
          // the configured offset; with the default values this is the same
          // full-canvas #26252D disc Codex uses. The numeral is the
          // regular-weight UI font, auto-sized to the disc and centred by ink
          // bounds instead of the em box.
          const DEFAULT_STYLE = Object.freeze({
            offsetX: 0,
            offsetY: 0,
            size: 16,
            background: '#26252D',
            foreground: '#FFFFFF',
          });
          const STYLE_FIELDS = ['offsetX', 'offsetY', 'size', 'background', 'foreground'];
          const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
          const clampInt = (value, min, max, fallback) => {
            const number = Math.round(Number(value));
            return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
          };
          const color = (value, fallback) =>
            typeof value === 'string' && HEX_COLOR.test(value) ? value.toUpperCase() : fallback;
          const normalizeStyle = input => {
            const size = clampInt(input?.size, 6, 16, DEFAULT_STYLE.size);
            const room = Math.max(0, Math.floor(8 - size / 2));
            return {
              offsetX: clampInt(input?.offsetX, -room, room, 0),
              offsetY: clampInt(input?.offsetY, -room, room, 0),
              size,
              background: color(input?.background, DEFAULT_STYLE.background),
              foreground: color(input?.foreground, DEFAULT_STYLE.foreground),
            };
          };
          const drawBadge = (value, inputStyle) => {
            const style = normalizeStyle(inputStyle);
            const canvas = document.createElement('canvas');
            canvas.width = 16;
            canvas.height = 16;
            const context = canvas.getContext('2d');
            if (!context) return null;
            const label = value > 99 ? '99+' : String(value);
            const centerX = 8 + style.offsetX;
            const centerY = 8 + style.offsetY;
            const radius = style.size / 2;
            const maxBounds = style.size * 10 / 16;
            context.clearRect(0, 0, 16, 16);
            context.fillStyle = style.background;
            context.beginPath();
            context.arc(centerX, centerY, radius, 0, Math.PI * 2);
            context.fill();
            context.fillStyle = style.foreground;
            const family = '"Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';
            context.textAlign = 'center';
            context.textBaseline = 'alphabetic';
            const minSize = Math.max(4, style.size * 0.4375);
            let fontSize = style.size * 1.5;
            let metrics;
            for (;;) {
              context.font = '400 ' + fontSize + 'px ' + family;
              metrics = context.measureText(label);
              const width = metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight;
              const height = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
              if (fontSize <= minSize || (width <= maxBounds && height <= maxBounds)) break;
              fontSize = Math.max(minSize, fontSize - 1);
            }
            const x = centerX - (metrics.actualBoundingBoxRight - metrics.actualBoundingBoxLeft) / 2;
            const y = centerY + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
            context.fillText(label, x, y);
            return canvas.toDataURL('image/png');
          };
          let badgeTimer;
          let shownCount = -1;
          let shownStyle = '';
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
              const style = normalizeStyle(result?.style ?? result?.value?.style);
              const styleKey = JSON.stringify(style);
              const now = Date.now();
              if (count === shownCount && styleKey === shownStyle && now - lastPaintAt < 4000) return;
              shownCount = count;
              shownStyle = styleKey;
              lastPaintAt = now;
              const image = count > 0 ? drawBadge(count, style) : null;
              await shellBadge.set(image, count > 0 ? `${count} 个未读会话` : '');
            } catch {
              // Keep the last painted badge; the next tick retries.
            }
          };
          const refreshStyle = () => {
            shownCount = -1;
            shownStyle = '';
            void syncShellBadge();
          };
          window.addEventListener('dsh-taskbar-badge:style', refreshStyle);

          // The bundle's own configuration page (Plugins -> dsh-taskbar-badge)
          // and the Settings -> Plugins configuration card share this editor.
          const BadgeStyleEditor = props => {
            const state = props?.state;
            const mutate = props?.mutate;
            const ready = state?.status === 'ready' && state.value !== undefined && state.value !== null;
            const [draft, setDraft] = React.useState(() => normalizeStyle(state?.value));
            const [busy, setBusy] = React.useState(false);
            const [message, setMessage] = React.useState('');
            React.useEffect(() => {
              if (ready) setDraft(normalizeStyle(state.value));
            }, [ready, state?.revision]);
            if (props?.view !== 'page') return null;
            const zh = /^zh/i.test(document.documentElement.lang || navigator.language || '');
            const L = zh ? {
              title: '角标样式',
              hint: '默认值与 Codex 一致。位置是 16×16 覆盖层内的偏移；尺寸小于 16 时才有移动空间。',
              x: '水平偏移',
              y: '垂直偏移',
              size: '大小（像素）',
              background: '背景色',
              foreground: '字体色',
              save: '保存',
              reset: '恢复默认',
              saved: '已保存，角标会立即更新。',
              rejected: '保存被拒绝，请重试。',
              unavailable: '当前宿主没有提供这项配置。请从“插件”页面打开 dsh-taskbar-badge 后再试。',
            } : {
              title: 'Badge style',
              hint: 'Defaults match Codex. Position is an offset inside the 16x16 overlay; leave room by reducing the size below 16.',
              x: 'Horizontal offset',
              y: 'Vertical offset',
              size: 'Size (px)',
              background: 'Background',
              foreground: 'Text color',
              save: 'Save',
              reset: 'Reset defaults',
              saved: 'Saved; the badge updates immediately.',
              rejected: 'The save was rejected. Try again.',
              unavailable: 'This host does not expose the configuration form. Open dsh-taskbar-badge from the Plugins page.',
            };
            if (!ready) return React.createElement('div', {
              style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', padding: '2px 0' },
            }, L.unavailable);
            const writable = state.writable !== false;
            const current = normalizeStyle(state.value);
            const next = normalizeStyle(draft);
            const room = Math.max(0, Math.floor(8 - next.size / 2));
            const preview = drawBadge(1, next);
            const set = (key, value) => setDraft(previous => normalizeStyle({ ...previous, [key]: value }));
            const commit = async value => {
              const target = normalizeStyle(value);
              const ops = STYLE_FIELDS.filter(key => String(current[key]) !== String(target[key]))
                .map(key => ({ op: 'set', path: [key], value: target[key] }));
              if (ops.length === 0) { setMessage(L.saved); return; }
              setBusy(true);
              setMessage('');
              try {
                const accepted = await mutate(ops, state.revision);
                setMessage(accepted ? L.saved : L.rejected);
                if (accepted) {
                  setDraft(target);
                  window.dispatchEvent(new Event('dsh-taskbar-badge:style'));
                }
              } catch (error) {
                setMessage(String(error?.message ?? error));
              } finally {
                setBusy(false);
              }
            };
            const labelStyle = { fontSize: 12, color: 'var(--dsw-alias-label-secondary)' };
            const inputStyle = {
              width: 72, height: 28, boxSizing: 'border-box', padding: '2px 7px',
              color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-base)',
              border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, fontSize: 12,
            };
            const buttonStyle = primary => ({
              height: 28, padding: '0 12px', borderRadius: 6, fontSize: 12, cursor: busy || !writable ? 'default' : 'pointer',
              color: primary ? '#fff' : 'var(--dsw-alias-label-primary)',
              background: primary ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-base)',
              border: primary ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l1)',
              opacity: busy || !writable ? 0.55 : 1,
            });
            const number = (key, text, min, max, disabled) => React.createElement('label', {
              style: { display: 'flex', flexDirection: 'column', gap: 6 },
            }, React.createElement('span', { style: labelStyle }, text), React.createElement('input', {
              type: 'number', min, max, step: 1, value: next[key], disabled: !writable || busy || disabled,
              onChange: event => set(key, Number(event.target.value)), style: inputStyle,
            }));
            const swatch = (key, text) => React.createElement('label', {
              style: { display: 'flex', flexDirection: 'column', gap: 6 },
            }, React.createElement('span', { style: labelStyle }, text), React.createElement('span', {
              style: { display: 'flex', alignItems: 'center', gap: 8, height: 28 },
            }, React.createElement('input', {
              type: 'color', value: next[key], disabled: !writable || busy,
              onChange: event => set(key, event.target.value),
              style: { width: 34, height: 28, padding: 2, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6, background: 'var(--dsw-alias-bg-base)' },
            }), React.createElement('code', {
              style: { fontSize: 11, color: 'var(--dsw-alias-label-secondary)' },
            }, next[key])));
            return React.createElement('div', {
              style: { display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 },
            }, [
              React.createElement('div', {
                key: 'head', style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 },
              }, [
                React.createElement('div', { key: 'copy', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                  React.createElement('strong', { style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' } }, L.title),
                  React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5 } }, L.hint)),
                React.createElement('img', {
                  key: 'preview', src: preview, alt: '', width: 48, height: 48,
                  style: { imageRendering: 'pixelated', borderRadius: 8, background: 'var(--dsw-alias-bg-base)', border: '1px solid var(--dsw-alias-border-l1)', flex: 'none' },
                }),
              ]),
              React.createElement('div', {
                key: 'fields', style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 },
              }, [
                number('offsetX', L.x, -room, room, room === 0),
                number('offsetY', L.y, -room, room, room === 0),
                number('size', L.size, 6, 16, false),
              ]),
              React.createElement('div', {
                key: 'colors', style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 },
              }, [swatch('background', L.background), swatch('foreground', L.foreground)]),
              React.createElement('div', {
                key: 'actions', style: { display: 'flex', alignItems: 'center', gap: 8 },
              }, [
                React.createElement('button', {
                  key: 'save', type: 'button', disabled: busy || !writable, onClick: () => void commit(next), style: buttonStyle(true),
                }, L.save),
                React.createElement('button', {
                  key: 'reset', type: 'button', disabled: busy || !writable, onClick: () => void commit(DEFAULT_STYLE), style: buttonStyle(false),
                }, L.reset),
                message === '' ? null : React.createElement('span', {
                  key: 'message', role: 'status',
                  style: { color: message === L.saved ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' },
                }, message),
              ]),
            ]);
          };
          const BadgeStyleSettings = props => React.createElement(BadgeStyleEditor, {
            view: props?.view, state: props?.form?.state, mutate: props?.form?.mutate,
          });
          const ConnectedBadgeStyleSection = ({ configForms }) => {
            const form = configForms.get('dsh-taskbar-badge');
            const state = React.useSyncExternalStore(
              listener => form.subscribe(listener),
              () => form.getSnapshot(),
              () => form.getSnapshot(),
            );
            return React.createElement(BadgeStyleEditor, {
              view: 'page', state, mutate: (ops, revision) => form.mutate(ops, revision),
            });
          };
          const BadgeStyleSection = () => {
            const configForms = typeof ctx.get === 'function' ? ctx.get('configForms') : undefined;
            if (configForms === undefined) {
              return React.createElement(BadgeStyleEditor, { view: 'page', state: undefined, mutate: undefined });
            }
            return React.createElement(ConnectedBadgeStyleSection, { configForms });
          };
          const configDisposers = [];
          const registerConfig = (name, key) => {
            try {
              // Wait for the owner to declare the slot: a client plugin can start
              // before the Plugins page has declared plugins.bundle.config.
              const dispose = ctx.slots.inject(name, () => {
                const unregister = ctx.slots.register({ name, key }, BadgeStyleSettings);
                if (typeof unregister === 'function') configDisposers.push(unregister);
                return unregister;
              });
              if (typeof dispose === 'function') configDisposers.push(dispose);
            } catch (error) {
              console.debug('taskbar-badge: configuration page unavailable', error);
            }
          };
          registerConfig('plugins.bundle.config', 'dsh-taskbar-badge');
          try {
            const dispose = ctx.slots.inject('settings.section', () => {
              const unregister = ctx.slots.register({
                name: 'settings.section',
                id: 'taskbar-badge',
                order: 30,
                label: () => /^zh/i.test(document.documentElement.lang || navigator.language || '')
                  ? '任务栏角标' : 'Taskbar badge',
              }, BadgeStyleSection);
              if (typeof unregister === 'function') configDisposers.push(unregister);
              return unregister;
            });
            if (typeof dispose === 'function') configDisposers.push(dispose);
          } catch (error) {
            console.debug('taskbar-badge: settings section unavailable', error);
          }
          if (shellBadge) {
            void syncShellBadge();
            badgeTimer = setInterval(syncShellBadge, 800);
          }

          return () => {
            disposed = true;
            clearInterval(heartbeat);
            if (badgeTimer) clearInterval(badgeTimer);
            window.removeEventListener('dsh-taskbar-badge:style', refreshStyle);
            for (const dispose of configDisposers.reverse()) {
              try { dispose(); } catch { }
            }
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