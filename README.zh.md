# 任务栏完成提醒

<p align="center">
  <a href="https://github.com/ATimoDo/dsh-taskbar-badge/blob/main/README.md">English</a> · <strong>中文</strong>
</p>

一个 DeepSeekRuntime（DSH）插件包：在 Windows 任务栏图标上显示未读数量，这样在别的窗口里也能看到有会话在后台完成了。

![DeepSeekRuntime 任务栏图标右下角的深色数字角标显示 3，右侧是放大后的角标](docs/preview.svg)

## 行为

- 角标统计的是**未读会话数**：回复在后台完成时给该会话加 1，同一会话再回复一轮仍然只显示 `1`。
- 以下情况不计数：该轮被取消、被拦截、报错或用尽 token；最后一条消息只有工具调用；消息里没有文字、图片或文件。
- 子代理会话不计数，插件加载时也不会补算历史。
- 回复完成时如果它自己的会话正开着并显示在屏幕上，视为已经看过，不增加标记。
- 打开或点击某个会话只清除该会话的标记；`taskbar_badge_mark_all_read` 工具可一次清除全部未读。把鼠标滑过任务栏图标、或窗口仅获得焦点，都不会清除。
- 窗口最小化或切到其他应用时完成，同样会计数。
- 超过 99 显示 `99+`，为 0 时角标完全消失。
- 会话的全部待办完成后，输入框上方的任务列表自动收起；下一轮由原界面恢复。
- 未读会话会保存到 `~/.dsh/taskbar-badge/unread.json`，重启后恢复。
- 拖动或重排任务栏图标时，角标会跟着 DSH 图标移动；角标可见时每秒重新定位约 30 次（先在上一位置附近做局部搜索，失败才扫描整条任务栏），所以拖动或重排会在一两帧内跟上。安装可选的桌面壳补丁后，计数由 Windows 直接画在任务栏按钮上，和图标是一个整体，完全不需要重新定位。

## 环境要求

- Windows 10 或 11，使用系统默认任务栏。
- DeepSeekRuntime `>=0.2.2-rc.5 <0.3.0`。
- `PATH` 中有 `powershell.exe`（Windows 自带）。

在其他系统上插件可以安装和加载，但不会做任何事：Host 端直接返回，客户端模块在判断平台不是 Windows 后退出。

## 安装

1. 在 DeepSeekRuntime 里打开 **插件** → **添加插件**，粘贴 `https://github.com/ATimoDo/dsh-taskbar-badge` 后安装。
2. 安装完成后刷新一次应用页面，让当前窗口开始上报查看状态。

CLI（无界面或自定义 profile）：

```console
dsh plugin --profile <name> add github:ATimoDo/dsh-taskbar-badge
```

也可以直接用包名 `dsh-taskbar-badge` 从 npm 安装（`v1.1.0`）。

在插件管理中停用或卸载即可去掉角标；停用会清理角标并停止辅助进程。

## 角标样式

打开 **插件** → **dsh-taskbar-badge**，里面有 **角标样式** 配置；如果宿主提供“设置 → 插件”入口，同一编辑器也会出现在那里。可调：

- 16×16 覆盖层内的水平和垂直偏移；
- 圆盘大小（6–16 像素）；
- 圆盘背景色与数字颜色。

默认值与 Codex 风格一致：16 px 的 `#26252D` 圆盘居中，白色数字。保存后立即作用于原生任务栏角标。偏移会被限制在 16 px 画布内；把大小减小到 16 以下才有移动空间。

## 实现方式

Host 端负责维护未读会话，并通过标准输入输出与原生辅助进程通信。完成信号取自公开的 `session/event` 事件流：在某条带可读回复、不含工具调用的助手消息之后，出现 `reason.kind === 'completed'` 的 `turn/end`。辅助进程是 `powershell.exe` 运行的 `native-badge.ps1`，它用 `Add-Type` 在内存中编译 `TaskbarBadge.cs`，再用 GDI+ 绘制角标。

- 首选路径（安装了可选的桌面壳补丁时）：客户端把未读数画成 16×16 透明 PNG，调用 `window.dshDesktop.badge.set(image, description)`，由 Electron 主进程的 `BrowserWindow.setOverlayIcon` 交给 Windows 画在任务栏按钮上，因此是图标的一部分，拖动时不会滞后。
- 回退路径（未打补丁的桌面）：角标是一个分层、点击穿透、置顶的小窗口，宽约 16 px，画在 DSH 任务栏图标的右下角。它不会创建额外的任务栏按钮，也不会修改 DSH 窗口的图标。
- 图标位置通过把 DSH 可执行文件图标当作模板、与主屏任务栏（`Shell_TrayWnd`）截图做匹配来确定。只支持主屏；匹配失败时角标保持隐藏，而不是画在猜测的位置。
- 窗口在独立的 STA 线程上运行自己的消息循环并持续重新提交分层表面，因此任务栏预览动画不会把它刷白。
- 客户端在视图变化、15 秒心跳和页面内指针输入时上报存在状态。

不访问网络、不上报遥测；唯一写入的文件是未读缓存 `~/.dsh/taskbar-badge/unread.json`，辅助进程只截取任务栏矩形并绘制自己的窗口。

## 诊断

`taskbar_badge_status` 工具会返回未读数量、已连接的界面数量、被接受的激活次数，以及原生状态（锚点位置、匹配分数、是否找到图标、任务栏是否可见）。`iconFound` 和 `verifiedWindows` 只在显示角标时才有意义，为 0 时通常是 `false` 和 `0`。`taskbar_badge_mark_all_read` 可一次清除全部未读会话。

## 限制

- 仅 Windows，仅主屏。
- 回退角标是覆盖窗口而不是图标本身的一部分，独占全屏的应用会盖住它；安装可选的桌面壳补丁（见 `docs/SHELL-PATCH.md`）即可改用原生、始终同步的计数。
- 计数保存在用户目录的 JSON 文件中，换机器或删除该文件后不会恢复。

## 许可证

MIT
