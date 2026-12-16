# 阅读视图与追问草稿

用户可以在小窗中写下一半问题，展开阅读视图查看并列的材料与回答，切换解释模式，最后回到原先的小窗和草稿。

## Sub-features

- `reading-expand` 展开后原文、段落和追问草稿仍可见，材料与回答左右并列。
- `reading-drafts` 语境解释与独立释义分别保存追问草稿。
- `reading-return` 收回后恢复小窗尺寸和当前模式草稿。

## How to get to it (user POV)

- 在解释窗口底部“继续追问”中输入草稿，从窗口顶部选择“阅读视图”。
- 点击“独立释义”和“语境解释”切换，最后点顶部的“返回小窗”。

## Driving it with verify-pickgloss

Preconditions:

- 运行 `node .agents/skills/verify-pickgloss/scripts/verify.cjs reading`。需要可见桌面，以及足以显示双栏的工作区。初始为小窗，未配置模型。

- **写草稿**　执行 `paste(v)` 和 `v.fill('question', '这里为什么用这个词？')`。在 `compact.png` 核对小窗、选定内容和问题。
- **展开**　执行 `v.click('阅读视图')`。`reading.png` 应呈现左侧段落和右侧回答区，原问题仍在。报告中的 `layout.sideBySide` 必须为真，窗口宽度应增加。
- **切换模式**　执行 `v.click('独立释义', '.mode-tabs')`。输入框应为空。执行 `v.fill('question', '还有哪些常见词义？')`，检查 `independent.png`。再执行 `v.click('语境解释', '.mode-tabs')`，第一条草稿应恢复。
- **收回**　执行 `v.click('返回小窗')`，检查 `restored.png`。宽高与初始值之差均不超过两个逻辑像素。两条草稿分别出现在会话文件的 `context` 和 `independent` 记录中，消息均为空。

## Gotchas

- 切换期间按钮名称可能先变，等窗口过渡完成再量取两栏位置。只看到“返回小窗”不能证明左右并列。
- Windows 缩放会影响边界取整，比较本次展开前后的实际尺寸。截图的物理像素与布局的逻辑像素不可混用。
- 此处只输入草稿。真实发送与回车行为见[解释与追问](answers.md)。
