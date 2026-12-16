# 语境解释、独立释义与追问

用户可以在已有材料上配置服务、主动解释、通过按钮或回车继续追问，再切换到独立释义。两种模式保留各自的记录。

## Sub-features

- `answers-service` 从提示卡、底栏和快捷菜单进入服务设置，保存并读回文字模型。
- `answers-context` 主动发起语境解释，用两种方式追问。
- `answers-independent` 验证独立释义不携带段落和语境问答，重开不会重复请求。
- `answers-auto` 服务配置就绪后，新建带上下文的会话会自动解释。

## How to get to it (user POV)

- 在解释窗口的提示卡或底栏选择“配置 AI 服务”，也可以选“更多操作 → AI 服务”。
- 在“语境解释”或“独立释义”中点“开始释义”。在“继续追问”输入文字，点击“发送追问”或按 Enter。
- 在“会话历史”重开已有记录，或点“新建”，填入原文和段落，再点“开始解释”。

## Driving it with verify-pickgloss

Preconditions:

- 运行 `node .agents/skills/verify-pickgloss/scripts/verify.cjs answers`。需允许本机回环连接。脚本启动临时兼容服务，以空密钥返回固定流式回答。

- **配置并读回**　执行 `paste(v)`，分别用 `v.click('配置 AI 服务', '.answer-pane .notice')` 和 `v.click('配置 AI 服务', '.panel-footer')` 进入，中间点“返回”。用 `v.fill('text-baseUrl', address)` 和 `v.fill('text-model', '本机验证模型')` 填写本次地址和名称。等待 `settings.json` 自动保存。返回后用 `v.menu('settings')` 重开并核对 `service-reopened.png`。此时服务收到零个请求。
- **主动解释与追问**　执行 `v.click('返回')`、`v.click('开始释义')`。用 `v.fill('question', '请再举个例子。')` 后点 `v.click('发送追问')`，再用 `v.fill('question', '这里是什么词性？')` 后执行 `v.enter()`。前三次请求都带上下文，追问要带上轮回答。检查 `before-button`、`before-enter` 和 `answer-1` 至 `answer-3`。
- **独立释义与重开**　执行 `v.click('独立释义', '.mode-tabs')`、`v.click('开始释义')`。第四次请求只带本次选定内容，不含原段落或语境问答。用 `v.click('会话历史')`、`v.click('打开会话：compound')` 重开，点回“语境解释”并展开“阅读视图”。`reopened.png` 与会话文件应显示三答两问，另有一条独立释义，请求总数仍为四。
- **自动解释**　返回历史，点“新建”，执行 `paste(v, 'orbit', 'The moon is in orbit.')`。第五次请求只使用新材料。`automatic.png` 显示回答，第二条会话单独保存。

## Gotchas

- `address` 为本轮服务实际监听的 `127.0.0.1` 地址。不可换成远程预设、旧端口或真实密钥。
- 设置自动保存。只能在目标字段写入并重新打开核对后判定成功。两个“配置 AI 服务”按钮必须按分区定位。
- 等待回答完成且“发送追问”重新可用。固定回复只能证明请求内容、显示和保存，不能评判外部模型质量。
