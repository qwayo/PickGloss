# 用动作目录统一动作与窗口授权

PickGloss 的渲染进程只通过 `pickgloss:action` 一个 IPC 通道请求主进程动作。动作名称、允许窗口和处理器原先分散在三处：`src/main.cjs` 的 `switch`、`src/preload.cjs` 的白名单和 `src/windows/desktop.cjs` 的 `authorize()`。新增动作需要同步修改三份清单，漏改时表现为运行时静默拒绝；窗口授权又混用正负列表，无法一眼看出某个动作允许哪些窗口。

现在 `src/core/action-catalog.cjs` 是唯一来源。每条动作声明名称、允许的窗口和是否仅限桌面内部；`desktop.authorize()` 由目录判断；`main.cjs` 的处理器映射在启动时校验完整性；`preload.cjs` 的白名单由 `scripts/generate-preload-actions.cjs` 生成，因为沙箱预加载脚本不能 `require` 本地模块。

## 后果

- 新增或删除动作必须同时更新目录、处理器和生成的白名单；`npm test` 与生成脚本的 `--check` 会拦住不一致。
- 桌面内部动作（来源窗口失效、来源窗口关闭）保留在目录中并标记 `internal`，不进入渲染进程白名单，解释动作总数与预加载白名单数量的差异。
- 动作允许的窗口以目录为准，不再按窗口维护正负列表；授权矩阵快照在 `tests/fixtures/action-surface-matrix.json` 中固定迁移前的行为。
- 动作仍由 `main.cjs` 的处理器表实现，本次不拆分主进程状态机；动作目录只收敛名称与授权。
