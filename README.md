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
- Opening a conversation, or clicking inside it, clears only that conversation. The `taskbar_badge_mark_all_read` tool clears every unread conversation at once. Hovering the taskbar icon, or the window merely gaining focus, clears nothing.
- Completions that happen while the window is minimized or in the background still count.
- Counts above 99 render as `99+`; zero removes the badge completely.
- When every todo item of a session is complete, the todo dock above the composer is hidden; the original UI restores it on the next turn.
- Unread conversations are saved to `~/.dsh/taskbar-badge/unread.json` and restored after a restart.
- Rearranging the taskbar carries the badge with the DSH icon; while visible it re-locates the icon about 30 times a second (a local search around the previous hit, with a full-strip scan as fallback), so a drag or reorder is followed within a frame or two. When the optional desktop-shell patch is installed, the counter is drawn by Windows on the taskbar button itself, so it moves with the icon as one piece with no re-location at all.

## Requirements

- Windows 10 or 11 with the standard taskbar.
- DeepSeekRuntime `>=0.2.2-rc.5 <0.3.0`.
- `powershell.exe` on `PATH` (the Windows default).

The bundle installs and loads on other platforms without doing anything: the host plugin returns early and the client module exits when the platform is not Windows.

## Install

1. In DeepSeekRuntime open **Plugins** → **Add plugin**, paste `https://github.com/ATimoDo/dsh-taskbar-badge` and install.
2. Refresh the app page once, so the open window starts sending its view state.

CLI (headless or custom profiles):

```console
dsh plugin --profile <name> add github:ATimoDo/dsh-taskbar-badge
```

The bare name `dsh-taskbar-badge` installs the same bundle from npm (`v1.1.0`).

Disable or uninstall it in Plugin Manager to remove the badge; disabling clears it and stops the helper process.

## Badge style

Open **Plugins** → **dsh-taskbar-badge** for the bundle's **Badge style** section; hosts that expose the Settings plugin item show the same editor there. It edits:

- horizontal and vertical offset inside the 16×16 overlay;
- disc size in pixels (6–16);
- disc background and numeral color.

Defaults reproduce the Codex-style badge: a 16 px `#26252D` disc centred in the overlay with a white numeral. Values apply to the native taskbar overlay immediately after saving. Offsets are clamped so the disc stays inside the 16 px canvas; leave room for movement by reducing the size below 16 px.

## How it works

The host half tracks unread conversations and talks to a native helper over stdin/stdout. Completion is read from the public `session/event` feed: a `turn/end` with `reason.kind === 'completed'` after an assistant message that carries a readable reply and no tool call. The helper is `powershell.exe` running `native-badge.ps1`, which compiles `TaskbarBadge.cs` in memory with `Add-Type` and draws the badge with GDI+.

- Preferred path, when the optional desktop-shell patch is installed: the client draws the count as a 16×16 transparent PNG and calls `window.dshDesktop.badge.set(image, description)`, which reaches `BrowserWindow.setOverlayIcon` in the Electron main process. Windows then paints the badge onto the taskbar button itself, so it is part of the icon and cannot lag behind a drag.
- Fallback path, for an unpatched desktop: the badge is a layered, click-through, topmost window about 16 px wide, placed at the lower-right of the DSH taskbar icon. It does not create a helper taskbar button and does not modify the DSH window icon.
- The icon is located by matching the DSH executable icon as a template against a screenshot of the primary taskbar (`Shell_TrayWnd`). Only the primary monitor is supported; when matching fails the badge stays hidden instead of appearing at a guessed position.
- The window runs its own message loop on a dedicated STA thread and re-poses its layered surface, so taskbar preview animations cannot blank it.
- The client half sends a presence message when the view changes, on a 15 s heartbeat, and on pointer input inside the page.

No network access and no telemetry. The only file written is the unread cache at `~/.dsh/taskbar-badge/unread.json`; the helper only reads a screenshot of the taskbar rectangle and paints its own window.

## Diagnostics

The `taskbar_badge_status` tool reports the unread count, how many views are connected, how many activations were accepted, and the native state (anchor position, match score, whether the icon was found, whether the taskbar is visible). `iconFound` and `verifiedWindows` only carry meaning while a badge is displayed; at zero they are usually `false` and `0`. `taskbar_badge_mark_all_read` clears every unread conversation at once.

## Limitations

- Windows only, primary monitor only.
- The fallback badge is drawn as an overlay, so it is not part of the icon image itself; full-screen exclusive apps cover it. Install the optional desktop-shell patch (see `docs/SHELL-PATCH.md`) to use the native, always-in-sync counter instead.
- The counter lives in a JSON file under the user profile; copying the app to another machine does not carry it over.

## License

MIT
