# 任务栏完成提醒

<p align="center">
  <a href="https://github.com/ATimoDo/dsh-taskbar-badge/blob/main/README.md">English</a> · <strong>中文</strong>
</p>

一个 DeepSeekRuntime（DSH）插件包：在 Windows 任务栏图标上显示未读数量，这样在别的窗口里也能看到有会话在后台完成了。

![DeepSeekRuntime 任务栏图标右下角的深色数字角标显示 3，右侧是放大后的角标](docs/preview.svg)

## 行为

- 每个根会话贡献一个未读标记，会话内部的子代理不单独计数。
- 打开页面或在页面内点击时清除计数；把鼠标滑过任务栏图标、或窗口仅获得焦点，都不会清除。
- 窗口最小化或切到其他应用时完成，同样会计数。
- 超过 99 显示 `99+`，为 0 时角标完全消失。
- 同一会话再次运行或被移除时，清除它原来的标记。
- 会话的全部待办完成后，输入框上方的任务列表自动收起；下一轮由原界面恢复。
- 未读状态只存在于当前应用进程的内存中，重启后不恢复。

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

发布到 npm 之后，也可以直接用包名 `dsh-taskbar-badge` 安装。

在插件管理中停用或卸载即可去掉角标；停用会清理角标并停止辅助进程。

## 实现方式

Host 端负责统计完成情况，并通过标准输入输出与原生辅助进程通信。辅助进程是 `powershell.exe` 运行的 `native-badge.ps1`，它用 `Add-Type` 在内存中编译 `TaskbarBadge.cs`，再用 GDI+ 绘制角标。

- 角标是一个分层、点击穿透、置顶的小窗口，宽约 18 px，画在 DSH 任务栏图标的右下角。它不会创建额外的任务栏按钮，也不会修改 DSH 窗口的图标。
- 图标位置通过把 DSH 可执行文件图标当作模板、与主屏任务栏（`Shell_TrayWnd`）截图做匹配来确定。只支持主屏；匹配失败时角标保持隐藏，而不是画在猜测的位置。
- 窗口在独立的 STA 线程上运行自己的消息循环并持续重新提交分层表面，因此任务栏预览动画不会把它刷白。
- 客户端在视图变化、15 秒心跳和页面内指针输入时上报存在状态。

不访问网络、不上报遥测、不写文件：辅助进程只截取任务栏矩形并绘制自己的窗口。

## 诊断

`taskbar_badge_status` 工具会返回未读数量、已连接的界面数量、被接受的激活次数，以及原生状态（锚点位置、匹配分数、是否找到图标、任务栏是否可见）。`iconFound` 和 `verifiedWindows` 只在显示角标时才有意义，为 0 时通常是 `false` 和 `0`。

## 限制

- 仅 Windows，仅主屏。
- 角标是覆盖窗口而不是图标本身的一部分，独占全屏的应用会盖住它。
- 计数按应用进程计，重启 DSH 后清零。

## 许可证

MIT
