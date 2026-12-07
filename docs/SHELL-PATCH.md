# 桌面壳补丁：让角标成为任务栏按钮的一部分

> 一般不需要手动操作：插件设置页的 **任务栏角标 → 原生任务栏角标** 会完成备份、写入、校验和回滚。本文说明原理、崩溃恢复和维护方式。

## 为什么需要补丁

Windows 只允许**拥有任务栏按钮的进程**调用 `ITaskbarList3::SetOverlayIcon` 或 Electron 的 `BrowserWindow.setOverlayIcon`。插件运行在 DSH 的 host/renderer 进程里，跨进程调用 `SetOverlayIcon` 返回 `0x80004005`；同 AUMID 的 helper 窗口只会多出一个任务栏按钮。

因此原生角标必须由 DSH 桌面壳（Electron 主进程）来画。补丁给 `resources/app.asar` 增加一个 IPC：

- `lib/main.js`：`DESKTOP_IPC.badgeSet = "dsh-desktop:badge-set"`，`ipcMain.handle` 里调用 `BrowserWindow.fromWebContents(event.sender).setOverlayIcon(nativeImage.createFromDataURL(dataUrl), description)`。
- `lib/preload-app.cjs`：`createProductApi()` 暴露 `window.dshDesktop.badge.set(dataUrl, description)`，只对 `dsh-app://app` 主框架可见。

插件客户端检测到 `window.dshDesktop.badge.set` 时使用原生路径；未打补丁的 DSH 自动回退到浮层窗口。

## 补丁怎么写、怎么恢复

补丁只改 `lib/main.js` / `lib/preload-app.cjs` 两个条目：把新内容追加到数据区末尾，再把两个条目的 `offset/size` 指过去，并重算这两个条目的 asar integrity 记录。其余条目原样保留。

写入顺序保证可恢复：

1. 把原始 asar 头（含目录）写入 `~/.dsh/taskbar-badge/shell-patch/header.bin` 并 fsync。
2. 写入 `backup.json`（恢复记录：原始尺寸、头哈希、appAsar 路径）并 fsync。
3. 写入 `journal.json`（记录原始/补丁后的尺寸和头哈希）并 fsync。
4. 才修改 `app.asar`：先追加数据，最后写头，全程 fsync。
5. 成功后写 `state.json`、删除 journal。

任何一步断电或崩溃，下次插件加载时都会读 journal：

- 文件仍是原始的 → 什么都没发生，删除 journal。
- 文件已是补丁状态 → 补全 `state.json`，视为成功。
- 头只写了一半 → 用 `header.bin` 还原并截断回原长度。

## 生效前提

Electron 主进程只在启动时读取 `app.asar`，所以启用/移除后都**必须完全退出 DSH**（托盘退出，或结束所有 `DeepSeek Harness.exe`）再启动。应用内“重启”只重启 host，不会重新加载 asar。

## 卸载插件后

补丁自带一段启动引导：每次 DSH 启动时，`lib/main.js` 会检查 `~/.dsh/profiles/*/node_modules/dsh-taskbar-badge` 是否还存在。如果所有 profile 里都没有这个包，说明插件已被卸载，就在窗口加载前自动把 `app.asar` 还原。设置页有 **“卸载插件后自动还原”** 开关（默认开启），关闭后卸载会保留补丁。

首次启用补丁的启动会先被判定为“已安装”而跳过，所以正常使用、禁用、退出都不会误还原。

如果自动还原被关闭、`state.json` 丢失，或者 DSH 更新后需要强制写回，用设置页的 **手动恢复 app.asar** 按钮；它只校验备份头本身的哈希，不看当前文件状态。完全退出 DSH 后也可以直接跑包内脚本：

```powershell
# 先完全退出 DSH
powershell -ExecutionPolicy Bypass -File restore-native-overlay.ps1
# 安装目录不在默认位置时
powershell -ExecutionPolicy Bypass -File restore-native-overlay.ps1 -AppAsar "D:\Apps\DeepSeek Harness\resources\app.asar"
```

脚本从 `~/.dsh/taskbar-badge/shell-patch/` 读回 `header.bin` 和 `state.json`，写回原头并截断。

## DSH 升级后

DSH 更新会整体替换 `resources/app.asar`，补丁随之消失，角标自动回退到浮层。设置页会读当前 DSH 版本并与补丁记录的版本比较，不一致时提示“DSH 已更新，建议移除后重新启用”。

升级后重打：完全退出 DSH → 打开设置页 → 勾选确认 → **启用原生角标** → 再次完全退出并启动。

## 限制与注意

- Electron fuse `EnableEmbeddedAsarIntegrityValidation` 在当前构建中是关闭的。补丁会重算 integrity 记录，但若未来 DSH 打开该 fuse 并做签名校验，仍需改用官方接口。
- 写入过程会同步读写 asar 头和两个条目的内容（约 1 MB），不读取 210 MB 数据区；写入期间不要强行结束 DSH。
- 安装目录必须可写；Program Files 下的安装通常需要以管理员身份启动 DSH，或使用可写安装位置。
- `state.json` 丢失后无法自动回滚，只能从 DSH 安装包重新释放 `app.asar`。
