# Taskbar completion badge

<p align="center">
  <strong>English</strong> · <a href="https://github.com/ATimoDo/dsh-taskbar-badge/blob/main/README.zh.md">中文</a>
</p>

A DeepSeekRuntime (DSH) bundle that puts an unread counter on the Windows taskbar icon, so a session that finished while you were in another window is visible without switching back.

![A dark counter reading three on the DeepSeekRuntime taskbar icon, with the counter enlarged](docs/preview.svg)

## Behaviour

- The badge counts **unread conversations**. A conversation gains one mark when a reply finishes while nobody is looking; two answers in the same conversation still show `1`.
- A round does not count when its turn ended cancelled, blocked, errored or out of tokens, when its last message only calls tools, or when that message carries no text, image or file.
- Subagent sessions never count, and loading the bundle does not backfill history.
- A reply that finishes while its own conversation is open and on screen is already seen, so it does not add a mark.
- Opening a conversation, clicking inside it, or restoring the app window to the foreground clears only the conversations that view is showing. The `taskbar_badge_mark_all_read` tool clears every unread conversation at once. Hovering the taskbar icon alone clears nothing.
- Completions that happen while the window is minimized or in the background still count.
- Counts above 99 render as `99+`; zero removes the badge completely.
- When every todo item of a session is complete, the todo dock above the composer is hidden; the original UI restores it on the next turn.
- Unread conversations are saved per profile to `~/.dsh/taskbar-badge/profiles/<profile>/unread.json` (a single-profile install from before 1.2.1 is migrated on first use) and restored after a restart. Two profiles no longer overwrite each other's set.
- A conversation whose live session is unloaded keeps its mark; the mark is dropped only when the session log itself is gone, or when you open, click or mark the conversation read.
- Rearranging the taskbar carries the badge with the DSH icon; while visible it re-locates the icon a few times a second (a local search around the previous hit, with a full-strip scan as fallback) and every frame while a button is being dragged, so a reorder is followed immediately. When the optional desktop-shell patch is installed, the counter is drawn by Windows on the taskbar button itself, so it moves with the icon as one piece with no re-location at all.

## Requirements

- Windows 10 or 11 with the standard taskbar.
- Any DeepSeekRuntime (DSH) version: there is no DSH version gate, upper bound, or `engines.dsh` declaration. If a future DSH release changes the client slot or config APIs the plugin relies on, the plugin may still need an update.
- Windows PowerShell 5.1 (`%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`, present on stock Windows).

The bundle installs and loads on other platforms: the taskbar badge itself returns early outside Windows, while the todo-dock tweak stays active everywhere.

## Install

1. In DeepSeekRuntime open **Plugins** → **Add plugin**, paste `https://github.com/ATimoDo/dsh-taskbar-badge` and install.
2. Refresh the app page once, so the open window starts sending its view state.

CLI (headless or custom profiles):

```console
dsh plugin --profile <name> add github:ATimoDo/dsh-taskbar-badge
```

The bare name `dsh-taskbar-badge` installs the same bundle from npm (`v1.2.2`).

Disable or uninstall it in Plugin Manager to remove the badge; disabling clears it and stops the helper process.

## Badge style

Open **Settings** → **Taskbar badge**, or **Plugins** → **dsh-taskbar-badge** for the bundle's **Badge style** section. It edits:

- corner presets (bottom-right, bottom-left, top-right, top-left) and a custom X/Y percentage;
- disc size in pixels (6–16);
- disc background and numeral color;
- a test badge with a number, shown regardless of the unread count.

Defaults reproduce the Codex-style badge: a 16 px `#26252D` disc in the bottom-right corner with a white numeral. The bottom-right preset uses the native taskbar overlay; the other positions use the tracked layered badge, mirrored across the icon's centre lines. Values apply immediately after saving.

### Native overlay on a new machine

A marketplace install does not carry the optional desktop-shell patch, so a new machine starts with the layered fallback. The same **Taskbar badge** settings page has a **Native taskbar badge** section that can write the patch into this installation:

1. Read the warning and tick the confirmation.
2. Choose **Enable native badge**. The plugin backs up the original asar header under `~/.dsh/taskbar-badge/shell-patch/` and appends a tiny IPC to `lib/main.js` / `lib/preload-app.cjs`.
3. **Fully quit DSH** (tray exit) and reopen it. A page refresh is not enough; Electron reads `app.asar` at process start.
4. The same section offers **Remove patch** for rollback, also followed by a full restart.

The patch only exposes `window.dshDesktop.badge.set` to the `dsh-app://app` main frame. It needs the installation directory to be writable; a read-only installation shows a warning. The write is journaled: if DSH crashes mid-write, the next load restores the original header automatically. After a DSH update the patch is gone and the settings page says so.

Uninstalling the plugin no longer leaves the patch behind: on each start DSH checks whether the plugin still exists in any profile and, if it is gone, restores `app.asar` automatically. That auto-restore can be turned off in the same settings section. A **Restore app.asar now** button (and the bundled `restore-native-overlay.ps1`) force the rollback when the automatic one refuses because the file changed or the state record was lost.

## How it works

The host half tracks unread conversations and talks to a native helper over stdin/stdout. Completion is read from the public `session/event` feed: a `turn/end` with `reason.kind === 'completed'` after an assistant message that carries a readable reply and no tool call. The helper is `powershell.exe` running `native-badge.ps1`, which compiles `TaskbarBadge.cs` in memory with `Add-Type` and draws the badge with GDI+.

- Preferred path, when the optional desktop-shell patch is installed: the client draws the count as a 16×16 transparent PNG and calls `window.dshDesktop.badge.set(image, description)`, which reaches `BrowserWindow.setOverlayIcon` in the Electron main process. Windows then paints the badge onto the taskbar button itself, so it is part of the icon and cannot lag behind a drag.
- Fallback path, for an unpatched desktop: the badge is a layered, click-through, topmost window at the system small-icon size (20 px at 125% DPI), placed at the lower-right of the DSH taskbar icon. It does not create a helper taskbar button and does not modify the DSH window icon.
- The icon is located by matching the DSH executable icon as a template against a screenshot of the primary taskbar (`Shell_TrayWnd`). Top, bottom and vertical taskbars are recognised; multiple scales are tried because Windows uses 16/20/24 px buttons. Only the primary monitor is supported. An auto-hidden taskbar hides the badge, and it reappears as soon as the bar comes back. A transient match miss keeps the last matched position while the DSH window is still visible; the badge is hidden when the window or taskbar disappears.
- The window runs its own message loop on a dedicated STA thread and re-poses its layered surface, so taskbar preview animations cannot blank it.
- The client half sends a presence message when the view changes, on a 15 s heartbeat, and on pointer input inside the page.

No network access and no telemetry. By default the only file written is the per-profile unread cache; the helper only reads a screenshot of the taskbar rectangle and paints its own window. The optional native-badge enabler also writes the DSH `app.asar` and its backup under `~/.dsh/taskbar-badge/shell-patch/` after an explicit confirmation. A backup is tied to one DSH build: after an upgrade the size and version no longer match, so the restore controls disable themselves instead of writing an old directory over the new archive.

## Diagnostics

The `taskbar_badge_status` tool reports the unread count, how many views are connected, how many activations were accepted, and the native state (anchor position, match score, whether the icon was found, whether the taskbar is visible). `iconFound` is only refreshed by a count update, so a status-only probe can report the previous value; `verifiedWindows` counts the owner process's visible main windows while a badge is shown. `taskbar_badge_mark_all_read` clears every unread conversation at once.

## Limitations

- Windows only, primary monitor only.
- The fallback badge is drawn as an overlay, so it is not part of the icon image itself; full-screen exclusive apps cover it. Use **Settings → Taskbar badge → Native taskbar badge** (recommended; it applies the patch and asks for a full DSH restart), or follow `docs/SHELL-PATCH.md` manually.
- The counter lives in a JSON file under the user profile; copying the app to another machine does not carry it over.

## License

MIT
