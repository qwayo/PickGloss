---
name: verify-pickgloss
description: "在 Windows 上启动隔离的 PickGloss Electron 桌面应用，实测文字录入、解释与追问、会话历史、阅读视图和截图入口的隔离行为。用于复现界面问题、验证改动或收集回归证据，提供操作记录、窗口截图、可访问性快照和落盘检查。"
---

# 验证 PickGloss 桌面应用

先读[功能地图](features/README.md)，再读本次要验证的功能文件。默认只跑相关路径。所有命令从 PickGloss 项目根目录的 PowerShell 执行。

## Launch

使用可交互的 Windows x64 桌面、Git 和带内置 `WebSocket` 的 Node.js 22 或更高版本。驱动复用仓库依赖。已有 `node_modules` 和 `build/native` 时直接运行。

```powershell
$verify = '.\.agents\skills\verify-pickgloss\scripts\verify.cjs'
node $verify history
```

每个命令自行启动、检查、操作、取证并退出。看到 `[history] 就绪` 表示真实面板已经可用。最终以进程退出码和报告为准。首次安装按[仓库说明](../../../README.md#安装)准备 .NET Framework 和 Windows SDK 10.0.18362 或更新版本。仅在缺少依赖或需重建原生助手时执行下列准备步骤。

```powershell
$work = Join-Path 'E:\Agent\Temp\PickGloss' ('verify-setup-' + [guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $work)
$oldTemp, $oldTmp = $env:TEMP, $env:TMP
try {
  $env:TEMP = $env:TMP = $work
  if (!(Test-Path -LiteralPath '.\node_modules')) {
    npm ci
    if ($LASTEXITCODE) { throw '依赖安装失败' }
  }
  npm run build:native
  if ($LASTEXITCODE) { throw '原生助手构建失败' }
} finally {
  $env:TEMP, $env:TMP = $oldTemp, $oldTmp
}
```

脚本按仓库的 `electron .` 方式启动，附带 `--verification-data-dir`、`--remote-debugging-address=127.0.0.1` 和 `--remote-debugging-port=0`。子进程的 `TEMP` 和 `TMP` 指向 `E:\Agent\Temp\PickGloss` 下的本次任务目录。应用在这里新建以 `pickgloss-verification-` 开头的唯一子目录，初始化验证标记、设置和空会话库。无需登录、密钥、预置数据或手动运行 `npm start`。

安装版和便携版共用普通数据。不要接管用户窗口、复用旧目录或指定已有调试端口。验证窗口会获得焦点，失焦可能隐藏。驱动通过命名管道阻止两个验证任务争用桌面，`all` 逐项使用全新实例。

## Doctor

```powershell
node .agents/skills/verify-pickgloss/scripts/verify.cjs doctor
```

每个功能都会先在**同一实例**运行这项只读检查。单独运行时创建一次性实例，检查后保留就绪证据并退出。检查本轮标记、`DevToolsActivePort` 对应的主进程 PID、应用与 Electron 版本、当前仓库的 `index.html?window=panel`、完成加载的 `#app[aria-busy="false"]`、可用的两个输入框和“开始解释”，并确认无历史、无文字模型且联网关闭。

遇到异常先看本轮 `report.json`，再单跑 `doctor`。若端口归属、页面、配置或可见性不符，停止该次操作。修复前置条件后从新实例重跑原功能。仅检查通过不能证明该功能通过。

## Drive

```powershell
$verify = '.\.agents\skills\verify-pickgloss\scripts\verify.cjs'
node $verify text
node $verify answers
node $verify history
node $verify reading
node $verify capture
```

可按需选一条，完整回归直接运行 `node $verify all`。覆盖范围以[功能地图](features/README.md)为准。多个入口逐一核验。`answers` 只在模型的 HTTP 接口使用本机固定回答，验证请求与存储。`capture` 只证明隔离提示、窗口和文件状态。真实划词、屏幕采集、OCR、全局快捷键、托盘、悬浮球、第三方服务和发行包仍需分别验收。

## Evidence

在终端打印的 `output\verification\verify-pickgloss-时间-随机值\功能名\` 查看结果。

- 先核对 `report.json` 中的 `command`、`revision`、`doctor` 和 `steps`。`revision` 是当前 Git 提交，实际运行当前工作区的源码。按步骤关联点击、输入、请求、读回的会话字段和同名 `.png`、`.aria.json`。
- 检查动作前后画面和可观察的副作用。修改后从另一个用户入口或磁盘复核。声称某项操作被拦截时，核对窗口列表、会话目录或实际收到的请求数。未观测的外部行为保留为未验证。
- 只有命令退出码为 `0`、目标报告 `passed` 和 `cleanup.evidenceRetained` 都为 `true`，且证据与预期一致，才报告通过。失败时记录具体入口、未满足的前提、`error`、`diagnostic`、可用的 `failure.png` 和证据路径。修复后另起一批，保留原失败记录。

## Cleanup

脚本在成功和失败时都关闭自建服务，向核验过的 Electron 发送 `Browser.close`，等待退出。必要时仅终止自己持有的子进程并判失败。临时目录移到 `E:\Agent\RecycleBin\PickGloss` 下的独立批次，`original-path.txt` 保留原路径，`cleanup.batch` 指向该批次。随后复查证据文件并写出报告。

若外部强制中断，先凭本轮 PID、命令行中的完整隔离路径和 `verification.marker` 确认归属。只处理归属确定的实例与本轮临时目录。禁止按进程名批量关闭或清理证据目录。手动准备的 `$work` 也按项目回收约定处理。

## Helpers

`node .agents/skills/verify-pickgloss/scripts/verify.cjs --help` 列出命令。[命令入口与用户路径](scripts/verify.cjs)调用[窗口驱动](lib/desktop.cjs)，复用[仓库界面驱动](../../../scripts/ui-driver.cjs)。地图里的 `v` 是路径函数收到的对象，`v.click` 按名称和分区唯一点击，`v.fill` 通过 `Input.insertText` 输入，`v.menu` 操作独立快捷菜单，`v.see` 等待可观察状态，`v.snap` 和 `v.stored` 取证。

扩展时优先使用可访问名称、`data-field` 和 `data-menu-command`。通过真实控件创建虚构材料。不要调用内部 IPC、修改页面状态或预写会话来代替用户操作。同步更新功能文件和索引，再运行对应命令。
