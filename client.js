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
          let overlayPainted = false;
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
            const focused = document.visibilityState === 'visible' && document.hasFocus();
            const sessionIds = focused && typeof selected === 'string' ? [selected] : [];
            try {
              await ctx.connection.rpc.call('/api', 'taskbar-badge/presence',
                { protocol: 2, clientVersion: 3, clientId, revision: ++revision, desktop, shellBadge: Boolean(shellBadge), focused, activated: activated && focused, sessionIds }, controller.signal);
              // Do not consume an activation that was not actually delivered
              // as a focused click; the next focus/visibility pulse can use it.
              if (activated && focused) activationRequested = false;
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
            // Keyboard navigation (and any other list selection) shows the
            // conversation on screen just like a click does, so it acknowledges
            // the unread mark instead of leaving the badge behind.
            const focused = document.visibilityState === 'visible' && document.hasFocus();
            if (focused) activate();
            else schedule();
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
            size: 16,
            background: '#26252D',
            foreground: '#FFFFFF',
            position: 'bottom-right',
            positionX: 100,
            positionY: 100,
            testBadge: false,
            testCount: 1,
          });
          const POSITIONS = ['bottom-right', 'bottom-left', 'top-right', 'top-left', 'custom'];
          const STYLE_FIELDS = ['size', 'background', 'foreground', 'position', 'positionX', 'positionY', 'testBadge', 'testCount'];
          const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
          const clampInt = (value, min, max, fallback) => {
            const number = Math.round(Number(value));
            return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
          };
          const color = (value, fallback) =>
            typeof value === 'string' && HEX_COLOR.test(value) ? value.toUpperCase() : fallback;
          const normalizeStyle = input => ({
            size: clampInt(input?.size, 6, 16, DEFAULT_STYLE.size),
            background: color(input?.background, DEFAULT_STYLE.background),
            foreground: color(input?.foreground, DEFAULT_STYLE.foreground),
            position: POSITIONS.includes(input?.position) ? input.position : DEFAULT_STYLE.position,
            positionX: clampInt(input?.positionX, 0, 100, DEFAULT_STYLE.positionX),
            positionY: clampInt(input?.positionY, 0, 100, DEFAULT_STYLE.positionY),
            testBadge: input?.testBadge === true,
            testCount: clampInt(input?.testCount, 1, 99, DEFAULT_STYLE.testCount),
          });
          const drawBadge = (value, inputStyle) => {
            const style = normalizeStyle(inputStyle);
            const canvas = document.createElement('canvas');
            canvas.width = 16;
            canvas.height = 16;
            const context = canvas.getContext('2d');
            if (!context) return null;
            const label = value > 99 ? '99+' : String(value);
            const centerX = 8;
            const centerY = 8;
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
          // Overlapping polls can answer out of order: an older reply carrying
          // the pre-clear count must not repaint the badge after a newer reply
          // already removed it.
          let shellSeq = 0;
          const syncShellBadge = async () => {
            if (!shellBadge || disposed) return;
            const seq = ++shellSeq;
            try {
              const focused = document.visibilityState === 'visible' && document.hasFocus();
              const sessionIds = focused && typeof selected === 'string' ? [selected] : [];
              const result = await ctx.connection.rpc.call('/api', 'taskbar-badge/presence',
                { protocol: 2, clientVersion: 3, clientId, revision: ++revision, desktop, shellBadge: Boolean(shellBadge), focused, activated: false, sessionIds }, controller.signal);
              if (seq !== shellSeq || disposed) return;
              const count = Number(result?.count ?? result?.value?.count ?? 0);
              const paint = result?.paint ?? result?.value?.paint;
              if (paint === false) {
                // This view does not own the overlay (another view owns it, or
                // the style moved the badge to the layered-window path).
                if (shownCount !== -2) {
                  shownCount = -2;
                  shownStyle = '';
                  lastPaintAt = Date.now();
                  await shellBadge.set(null, '');
                  overlayPainted = false;
                }
                return;
              }
              if (!Number.isFinite(count)) return;
              const style = normalizeStyle(result?.style ?? result?.value?.style);
              const styleKey = JSON.stringify(style);
              const now = Date.now();
              if (count === shownCount && styleKey === shownStyle && now - lastPaintAt < 4000) return;
              shownCount = count;
              shownStyle = styleKey;
              lastPaintAt = now;
              const image = count > 0 ? drawBadge(count, style) : null;
              const zh = /^zh/i.test(document.documentElement.lang || navigator.language || '');
              await shellBadge.set(image, count > 0
                ? (zh ? `${count} 个未读会话` : `${count} unread conversation${count === 1 ? '' : 's'}`)
                : '');
              if (seq !== shellSeq || disposed) return;
              overlayPainted = count > 0 && image !== null;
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

          const nativeOverlayRequest = async (action, extra) => {
            const result = await ctx.connection.rpc.call('/api', 'taskbar-badge/native-overlay',
              { action, confirm: action !== 'status' && action !== 'auto-restore', ...extra }, controller.signal);
            return result?.value ?? result;
          };
          const NativeOverlayPanel = () => {
            const zh = /^zh/i.test(document.documentElement.lang || navigator.language || '');
            const L = zh ? {
              title: '原生任务栏角标',
              hint: '让角标直接画在 DSH 的任务栏按钮上（需要修改 DSH 的 app.asar，并完全退出重启 DSH）。',
              active: '已启用：当前 DSH 已加载原生角标接口。',
              patched: '补丁已写入。请完全退出 DSH（托盘退出），再重新打开；只刷新页面不会加载新接口。',
              missing: '当前未启用，角标走浮层。',
              confirm: '我知道这会修改 DSH 安装文件，并需要完全重启 DSH。',
              apply: '启用原生角标',
              rollback: '移除补丁',
              refresh: '重新检测',
              working: '处理中…',
              applied: '补丁已写入。请完全退出 DSH 再重新打开。',
              removed: '补丁已移除。请完全退出 DSH 再重新打开。',
              readOnly: 'DSH 安装目录不可写，需要以管理员身份运行 DSH 或手动应用补丁。',
              unavailable: '当前 DSH 桌面壳没有可补丁的 app.asar。',
              checking: '正在检查当前 DSH 安装…',
              noBackup: '补丁已存在但没有可用的自动备份，不能从这里移除；请按 docs/SHELL-PATCH.md 手动恢复 app.asar。',
              stale: 'DSH 已更新，当前补丁来自旧版本，建议移除后重新启用。',
              uninstall: '卸载插件后，下次启动 DSH 会自动还原 app.asar（可在下方关闭）。',
              autoRestore: '卸载插件后自动还原',
              needConfirm: '请先勾选上面的确认项，按钮才会生效。',
              armHint: '勾选确认后，上面的按钮才会激活。',
              backupStale: '备份属于另一个 DSH 版本，已停用恢复操作；请重新安装 DSH 后重新启用原生角标。',
              autoRestoreHint: '关闭后，卸载插件会保留补丁，需要手动恢复。',
              restore: '手动恢复 app.asar',
              restoreHint: '当自动回滚因文件变化被拒绝、或状态记录丢失时，用手动恢复强制写回备份头。',
              restored: '已恢复原始 app.asar。请完全退出 DSH 再重新打开。',
            } : {
              title: 'Native taskbar badge',
              hint: 'Draws the badge directly on the DSH taskbar button. It modifies DSH\'s app.asar and requires a full DSH restart.',
              active: 'Enabled: this DSH run has loaded the native badge API.',
              patched: 'Patch written. Fully quit DSH (tray quit), then reopen it; a page refresh will not load the new API.',
              missing: 'Not enabled; the badge uses the layered fallback.',
              confirm: 'I understand this modifies the DSH installation and requires a full DSH restart.',
              apply: 'Enable native badge',
              rollback: 'Remove patch',
              refresh: 'Check again',
              working: 'Working…',
              applied: 'Patch written. Fully quit DSH and reopen it.',
              removed: 'Patch removed. Fully quit DSH and reopen it.',
              readOnly: 'The DSH installation directory is not writable. Run DSH as administrator or apply the patch manually.',
              unavailable: 'This DSH desktop shell has no patchable app.asar.',
              checking: 'Checking this DSH installation…',
              noBackup: 'The patch is present but has no automatic backup, so it cannot be removed here. Restore app.asar manually as described in docs/SHELL-PATCH.md.',
              stale: 'DSH was updated and this patch is from the previous version. Remove it and enable it again.',
              uninstall: 'After the plugin is uninstalled, DSH restores app.asar on its next start (can be turned off below).',
              autoRestore: 'Restore automatically after uninstall',
              needConfirm: 'Tick the confirmation above first; the buttons stay inactive until you do.',
              armHint: 'The buttons above activate once you tick the confirmation.',
              backupStale: 'The backup belongs to a different DSH build, so restoring it is disabled. Reinstall DSH and enable the native badge again.',
              autoRestoreHint: 'When off, uninstalling leaves the patch in place and needs a manual restore.',
              restore: 'Restore app.asar now',
              restoreHint: 'Use this when the automatic rollback refused because the file changed, or the state record was lost.',
              restored: 'Original app.asar restored. Fully quit DSH and reopen it.',
            };
            const apiActive = Boolean(window.dshDesktop?.badge?.set);
            const [status, setStatus] = React.useState(null);
            const [busy, setBusy] = React.useState(false);
            const [message, setMessage] = React.useState('');
            const [confirmed, setConfirmed] = React.useState(false);
            const load = async () => {
              try {
                setStatus(await nativeOverlayRequest('status'));
              } catch (error) {
                setStatus({ available: false, error: String(error?.message ?? error) });
              }
            };
            React.useEffect(() => { void load(); }, []);
            const run = async action => {
              setBusy(true);
              setMessage(L.working);
              try {
                const value = await nativeOverlayRequest(action);
                setStatus(value);
                if (value?.error) setMessage(String(value.error));
                else if (action === 'apply') setMessage(L.applied);
                else if (action === 'restore') setMessage(value?.forced || value?.patched === false ? L.restored : L.removed);
                else setMessage(L.removed);
              } catch (error) {
                setMessage(String(error?.message ?? error));
              } finally {
                setBusy(false);
              }
            };
            const toggleAutoRestore = async enabled => {
              setBusy(true);
              try {
                const value = await nativeOverlayRequest('auto-restore', { enabled });
                setStatus(previous => ({ ...(previous ?? {}), ...(value ?? {}) }));
              } catch (error) {
                setMessage(String(error?.message ?? error));
              } finally {
                setBusy(false);
              }
            };
            // A destructive button is only armed by the checkbox: dimmed and
            // still clickable while unchecked (clicking explains the link), and
            // highlighted the moment the box is ticked.
            const buttonStyle = (primary, armed = true) => ({
              height: 28, padding: '0 12px', borderRadius: 6, fontSize: 12,
              cursor: busy ? 'default' : 'pointer',
              color: primary && armed ? '#fff' : 'var(--dsw-alias-label-primary)',
              background: primary && armed ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-base)',
              border: primary && armed
                ? '1px solid var(--dsw-alias-brand-primary)'
                : '1px solid var(--dsw-alias-border-l1)',
              opacity: busy ? 0.55 : armed ? 1 : 0.6,
              transition: 'background 120ms ease, border-color 120ms ease, opacity 120ms ease',
            });
            const available = status?.available === true;
            const patched = status?.patched === true;
            const removable = patched && status?.backup !== null && status?.backup !== undefined;
            // Same audience as the checkbox: only the buttons it guards.
            const needsConfirm = !confirmed && Boolean(
              (available && !apiActive && !patched) || removable || status?.recoverable === true);
            const guarded = action => () => {
              if (busy) return;
              if (!confirmed) {
                setMessage(L.needConfirm);
                return;
              }
              setMessage('');
              void run(action);
            };
            return React.createElement('section', {
              style: {
                display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4,
                paddingTop: 12, borderTop: '1px solid var(--dsw-alias-border-l1)',
              },
            }, [
              React.createElement('strong', { key: 'title', style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' } }, L.title),
              React.createElement('span', { key: 'hint', style: { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5 } }, L.hint),
              React.createElement('span', {
                key: 'state',
                style: { color: apiActive ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)', lineHeight: 1.5 },
              }, apiActive ? L.active : status === null ? L.checking : patched ? L.patched : L.missing),
              status?.error ? React.createElement('span', {
                key: 'error', role: 'status', style: { color: 'var(--dsw-alias-state-error-primary)' },
              }, String(status.error)) : null,
              (available && !apiActive && !patched) || removable || status?.recoverable === true ? React.createElement('label', {
                key: 'confirm',
                style: {
                  display: 'flex', alignItems: 'flex-start', gap: 8, lineHeight: 1.5,
                  color: confirmed ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
                  cursor: busy ? 'default' : 'pointer',
                },
              }, [
                React.createElement('input', {
                  key: 'checkbox', type: 'checkbox', checked: confirmed, disabled: busy,
                  onChange: event => {
                    setConfirmed(event.target.checked);
                    if (event.target.checked) setMessage('');
                  },
                }),
                React.createElement('span', {
                  key: 'text',
                  style: confirmed ? { fontWeight: 500 } : undefined,
                }, L.confirm),
              ]) : null,
              React.createElement('div', { key: 'buttons', style: { display: 'flex', flexWrap: 'wrap', gap: 8 } }, [
                available && !apiActive && !patched ? React.createElement('button', {
                  key: 'apply', type: 'button', disabled: busy || status?.writable === false,
                  onClick: guarded('apply'),
                  style: buttonStyle(true, confirmed && !busy && status?.writable !== false),
                  title: confirmed ? undefined : L.needConfirm,
                }, L.apply) : null,
                removable ? React.createElement('button', {
                  key: 'rollback', type: 'button', disabled: busy || status?.writable === false,
                  onClick: guarded('rollback'),
                  style: buttonStyle(false, confirmed && !busy && status?.writable !== false),
                  title: confirmed ? undefined : L.needConfirm,
                }, L.rollback) : null,
                status?.recoverable === true ? React.createElement('button', {
                  key: 'restore', type: 'button', disabled: busy || status?.writable === false,
                  onClick: guarded('restore'),
                  style: buttonStyle(false, confirmed && !busy && status?.writable !== false),
                  title: confirmed ? undefined : L.needConfirm,
                }, L.restore) : null,
                React.createElement('button', {
                  key: 'refresh', type: 'button', disabled: busy, onClick: () => void load(), style: buttonStyle(false),
                }, L.refresh),
              ]),
              needsConfirm ? React.createElement('span', {
                key: 'arm-hint', role: 'status',
                style: { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5, fontSize: 11 },
              }, L.armHint) : null,
              !needsConfirm && status?.recoverable === true ? React.createElement('span', {
                key: 'restore-hint', style: { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5, fontSize: 11 },
              }, L.restoreHint) : null,
              status?.backupStale === true ? React.createElement('span', {
                key: 'backup-stale', role: 'status',
                style: { color: 'var(--dsw-alias-state-warn-primary)', lineHeight: 1.5, fontSize: 11 },
              }, L.backupStale) : null,
              React.createElement('label', {
                key: 'auto', style: { display: 'flex', alignItems: 'flex-start', gap: 8, color: 'var(--dsw-alias-label-primary)', lineHeight: 1.5 },
              }, [
                React.createElement('input', {
                  key: 'checkbox', type: 'checkbox', checked: status?.autoRestore !== false, disabled: busy || status === null,
                  onChange: event => void toggleAutoRestore(event.target.checked),
                }),
                React.createElement('span', { key: 'text' }, [
                  React.createElement('span', { key: 'title' }, L.autoRestore),
                  React.createElement('span', {
                    key: 'hint', style: { display: 'block', color: 'var(--dsw-alias-label-secondary)', fontSize: 11 },
                  }, L.autoRestoreHint),
                ]),
              ]),
              available && status?.writable === false ? React.createElement('span', {
                key: 'readonly', style: { color: 'var(--dsw-alias-state-warn-primary)', lineHeight: 1.5 },
              }, L.readOnly) : null,
              !available && !apiActive && status !== null ? React.createElement('span', {
                key: 'unavailable', style: { color: 'var(--dsw-alias-state-warn-primary)', lineHeight: 1.5 },
              }, L.unavailable) : null,
              patched && !removable ? React.createElement('span', {
                key: 'no-backup', style: { color: 'var(--dsw-alias-state-warn-primary)', lineHeight: 1.5 },
              }, L.noBackup) : null,
              status?.stale === true ? React.createElement('span', {
                key: 'stale', style: { color: 'var(--dsw-alias-state-warn-primary)', lineHeight: 1.5 },
              }, L.stale) : null,
              React.createElement('span', {
                key: 'uninstall', style: { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5, fontSize: 11 },
              }, L.uninstall),
              message === '' ? null : React.createElement('span', {
                key: 'message', role: 'status', style: { color: 'var(--dsw-alias-label-secondary)' },
              }, message),
            ]);
          };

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
              hint: '默认值与 Codex 一致。右下使用原生覆盖角标；其他位置使用可移动的浮层角标。',
              position: '位置',
              bottomRight: '右下',
              bottomLeft: '左下',
              topRight: '右上',
              topLeft: '左上',
              custom: '自定义',
              customX: '水平位置（%）',
              customY: '垂直位置（%）',
              size: '大小（像素）',
              background: '背景色',
              foreground: '字体色',
              test: '显示测试角标',
              testHint: '用于预览位置和颜色，不影响未读计数。',
              testCount: '测试数字',
              save: '保存',
              reset: '恢复默认',
              saved: '已保存，角标会立即更新。',
              rejected: '保存被拒绝，请重试。',
              unavailable: '当前宿主没有提供这项配置。请从“插件”页面打开 dsh-taskbar-badge 后再试。',
            } : {
              title: 'Badge style',
              hint: 'Defaults match Codex. Bottom-right uses the native overlay; the other positions use a movable layered badge.',
              position: 'Position',
              bottomRight: 'Bottom right',
              bottomLeft: 'Bottom left',
              topRight: 'Top right',
              topLeft: 'Top left',
              custom: 'Custom',
              customX: 'Horizontal position (%)',
              customY: 'Vertical position (%)',
              size: 'Size (px)',
              background: 'Background',
              foreground: 'Text color',
              test: 'Show test badge',
              testHint: 'Preview position and colors without changing the unread count.',
              testCount: 'Test number',
              save: 'Save',
              reset: 'Reset defaults',
              saved: 'Saved; the badge updates immediately.',
              rejected: 'The save was rejected. Try again.',
              unavailable: 'This host does not expose the configuration form. Open dsh-taskbar-badge from the Plugins page.',
            };
            if (!ready) return React.createElement('div', {
              style: { fontSize: 12, color: 'var(--dsw-alias-label-secondary)', padding: '2px 0' },
            }, L.unavailable);
            const writable = state != null && state.writable !== false;
            const current = normalizeStyle(state?.value);
            const next = normalizeStyle(draft);
            const previewBadge = drawBadge(next.testBadge ? next.testCount : 1, next);
            let previewLeft = 24;
            let previewTop = 24;
            if (next.position === 'bottom-left') previewLeft = 0;
            if (next.position === 'top-right') previewTop = 0;
            if (next.position === 'top-left') { previewLeft = 0; previewTop = 0; }
            if (next.position === 'custom') {
              previewLeft = Math.max(0, Math.min(36, next.positionX / 100 * 48 - 12));
              previewTop = Math.max(0, Math.min(36, next.positionY / 100 * 48 - 12));
            }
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
                  // Make the Host re-request native state now instead of waiting
                  // for the next presence tick or a taskbar hover.
                  void nativeOverlayRequest('reapply').catch(() => {});
                  setTimeout(() => { void nativeOverlayRequest('reapply').catch(() => {}); }, 250);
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
            const positionButtonStyle = active => ({
              height: 28, padding: '0 10px', borderRadius: 6, fontSize: 12,
              cursor: busy || !writable ? 'default' : 'pointer',
              color: active ? '#fff' : 'var(--dsw-alias-label-primary)',
              background: active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-bg-base)',
              border: active ? '1px solid var(--dsw-alias-brand-primary)' : '1px solid var(--dsw-alias-border-l1)',
              opacity: busy || !writable ? 0.55 : 1,
            });
            const positions = [
              ['bottom-right', L.bottomRight], ['bottom-left', L.bottomLeft],
              ['top-right', L.topRight], ['top-left', L.topLeft], ['custom', L.custom],
            ];
            return React.createElement('div', {
              style: { display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 },
            }, [
              React.createElement('div', {
                key: 'head', style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 },
              }, [
                React.createElement('div', { key: 'copy', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                  React.createElement('strong', { style: { fontSize: 13, color: 'var(--dsw-alias-label-primary)' } }, L.title),
                  React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5 } }, L.hint)),
                React.createElement('div', {
                  key: 'preview',
                  style: {
                    position: 'relative', width: 48, height: 48, flex: 'none', borderRadius: 10,
                    background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l1)',
                  },
                }, React.createElement('img', {
                  src: previewBadge, alt: '', width: 24, height: 24,
                  style: {
                    position: 'absolute', left: previewLeft, top: previewTop, width: 24, height: 24,
                    imageRendering: 'pixelated',
                  },
                })),
              ]),
              React.createElement('div', { key: 'position', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
                React.createElement('span', { key: 'label', style: labelStyle }, L.position),
                React.createElement('div', { key: 'buttons', style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
                  positions.map(([value, label]) => React.createElement('button', {
                    key: value, type: 'button', disabled: busy || !writable,
                    onClick: () => set('position', value), style: positionButtonStyle(next.position === value),
                  }, label))),
              ]),
              next.position !== 'custom' ? null : React.createElement('div', {
                key: 'custom', style: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 },
              }, [
                number('positionX', L.customX, 0, 100, false),
                number('positionY', L.customY, 0, 100, false),
              ]),
              React.createElement('div', {
                key: 'fields', style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 },
              }, [
                number('size', L.size, 6, 16, false),
                swatch('background', L.background),
                swatch('foreground', L.foreground),
              ]),
              React.createElement('div', {
                key: 'test', style: { display: 'grid', gridTemplateColumns: '1fr 140px', gap: 12, alignItems: 'end' },
              }, [
                React.createElement('div', { key: 'toggle', style: { display: 'flex', flexDirection: 'column', gap: 4 } },
                  React.createElement('label', { style: { display: 'flex', alignItems: 'center', gap: 8, color: 'var(--dsw-alias-label-primary)' } }, [
                    React.createElement('input', {
                      key: 'checkbox', type: 'checkbox', checked: next.testBadge,
                      disabled: !writable || busy,
                      onChange: event => set('testBadge', event.target.checked),
                    }),
                    React.createElement('span', { key: 'text' }, L.test),
                  ]),
                  React.createElement('span', { style: { color: 'var(--dsw-alias-label-secondary)', lineHeight: 1.5 } }, L.testHint)),
                number('testCount', L.testCount, 1, 99, !next.testBadge),
              ]),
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
              React.createElement(NativeOverlayPanel, { key: 'native' }),
            ]);
          };
          const BadgeStyleSettings = ({ view, form: ownerForm }) => {
            const configForms = typeof ctx.get === 'function' ? ctx.get('configForms') : undefined;
            const form = configForms?.get('dsh-taskbar-badge') ?? ownerForm;
            if (!form) {
              return React.createElement(BadgeStyleEditor, { view: view ?? 'page', state: undefined, mutate: undefined });
            }
            return React.createElement(FormConnectedBadgeStyleSection, { form, view });
          };
          const FormConnectedBadgeStyleSection = ({ form, view }) => {
            const state = React.useSyncExternalStore(
              listener => form.subscribe(listener),
              () => form.getSnapshot(),
              () => form.getSnapshot(),
            );
            return React.createElement(BadgeStyleEditor, {
              view: view ?? 'page', state, mutate: (ops, revision) => form.mutate(ops, revision),
            });
          };
          const ConnectedBadgeStyleSection = ({ configForms, view }) => {
            const form = configForms.get('dsh-taskbar-badge');
            if (!form) {
              return React.createElement(BadgeStyleEditor, { view: view ?? 'page', state: undefined, mutate: undefined });
            }
            return React.createElement(FormConnectedBadgeStyleSection, { form, view });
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
            if (shellBadge && overlayPainted) {
              overlayPainted = false;
              void shellBadge.set(null, '').catch(() => {});
            }
            // Retire this view: the Host drops it and frees the overlay now
            // instead of keeping a dead renderer as the badge owner for 150 s.
            void ctx.connection.rpc.call('/api', 'taskbar-badge/presence',
              { protocol: 2, clientVersion: 3, clientId, revision: ++revision, desktop, shellBadge: Boolean(shellBadge), focused: false, activated: false, sessionIds: [], retired: true }).catch(() => {});
            controller.abort();
          };
        });
      },
    };
  },
});