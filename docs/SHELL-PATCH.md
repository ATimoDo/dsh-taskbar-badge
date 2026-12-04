# 桌面壳补丁：让角标成为任务栏按钮的一部分

## 为什么需要补丁

Windows 只允许**拥有任务栏按钮的进程**调用 `ITaskbarList3::SetOverlayIcon` 或 Electron 的 `BrowserWindow.setOverlayIcon`。插件运行在 DSH 的 host/renderer 进程里，跨进程调用 `SetOverlayIcon` 返回 `0x80004005`；同 AUMID 的 helper 窗口只会多出一个任务栏按钮。

因此原生角标必须由 DSH 桌面壳（Electron 主进程）来画。本目录的补丁给 `resources/app.asar` 增加一个 IPC：

- `lib/main.js`：`DESKTOP_IPC.badgeSet = "dsh-desktop:badge-set"`，`ipcMain.handle` 里调用 `BrowserWindow.fromWebContents(event.sender).setOverlayIcon(nativeImage.createFromDataURL(dataUrl), description)`。
- `lib/preload-app.cjs`：`createProductApi()` 暴露 `window.dshDesktop.badge.set(dataUrl, description)`，只对 `dsh-app://app` 主框架可见。

插件客户端检测到 `window.dshDesktop.badge.set` 时使用原生路径；未打补丁的 DSH 自动回退到浮层窗口。

## 已安装状态（2026-12-03）

- 目标：`D:\Apps\DeepSeek Harness\resources\app.asar`
- 原文件备份：`dsh-taskbar-badge/test/local-test/app.asar.orig-backup`（209,083,007 B）
- 已安装版本：210,072,642 B，sha256 `2DF4E759DCA14BD5077D9C702819639730046C4EC1BEE0C07338BAC8944658BA`
- 校验：`node dsh-taskbar-badge/test/verify-installed.cjs` 应输出 `main.js offset=203411599 size=848907`、`preload-app.cjs offset=204260506 size=140728`，并打印 `badgeSet=true`。
- 生效前提：Electron 主进程启动时读取 `app.asar`，所以安装/回滚后必须**完全退出 DSH**（托盘退出或结束所有 `DeepSeek Harness.exe`）再启动；应用内“重启”只重启 host，不会重新加载 asar。

## DSH 升级后重新打补丁

DSH 更新会覆盖 `resources/app.asar`，届时角标会自动回退到浮层方案。重打步骤：

1. 用当前版本的 `app.asar` 重新生成 `test/local-test/main.orig.js` 和 `test/local-test/preload.orig.cjs`（解包脚本 `test/asar-extract.cjs`；注意数据区基址是 `8 + readUInt32LE(4)`，不是 `16 + jsonLen`）。
2. 对这两个文件应用同样的三处修改（`DESKTOP_IPC` 增加 `badgeSet`；main 里加 `ipcMain.handle`；preload 的 `createProductApi()` 加 `badge.set`），保存为 `test/local-test/main.patched.js` / `test/local-test/preload.patched.cjs`。
3. 运行 `node test/patch-app-asar.cjs <原 app.asar> <输出 test/local-test/app.asar.patched>`；脚本要求 JSON 长度不变（header 大小固定），否则拒绝。
4. 确认 `node --check` 通过后，运行 `powershell -File test/install-inplace.ps1` 覆盖安装（先备份）。
5. 完全退出并重启 DSH，打开页面，确认 `taskbar_badge_status` 的 `clients[].shellBadge` 为 `true`，任务栏应出现原生数字角标。

## 回滚

```powershell
Copy-Item "dsh-taskbar-badge/test/local-test/app.asar.orig-backup" "D:\Apps\DeepSeek Harness\resources\app.asar" -Force
```

然后完全退出并重启 DSH。插件会回到浮层模式，功能不受影响。

## 限制与注意

- 仅对当前安装路径 `D:\Apps\DeepSeek Harness` 有效；换安装目录需改脚本里的路径。
- 补丁只改 `lib/main.js` / `lib/preload-app.cjs` 两个条目，并追加在文件尾部，其它 2 万多个条目原样保留。
- Electron fuse `EnableEmbeddedAsarIntegrityValidation` 在当前构建中是关闭的，所以修改 asar 不会触发完整性校验；若未来 DSH 打开该 fuse，本补丁会失效，需要换签名或改用官方接口。
- 升级 DSH 前建议保留 `test/local-test/app.asar.orig-backup` 以便回滚。
