# 截图框选的隔离提示

用户从隔离验证窗口尝试 AI 识图、OCR 翻译或截图框选时，会看到拒绝提示，当前会话历史不应增加。

## Sub-features

- `capture-ai` 从文字识别页尝试 AI 识图并关闭提示。
- `capture-ocr` 从文字识别页尝试 OCR 翻译并关闭提示。
- `capture-menu` 从快捷菜单尝试截图框选，核对菜单内反馈。

## How to get to it (user POV)

- 在“粘贴要理解的文字”下方分别点“AI 识图”和“OCR 翻译”。
- 打开窗口顶部的“更多操作”，选择“截图框选”。

## Driving it with verify-pickgloss

Preconditions:

- 运行 `node .agents/skills/verify-pickgloss/scripts/verify.cjs capture`。必须通过同一实例的隔离目录、进程和空会话检查。

- **AI 识图**　执行 `v.click('AI 识图')`。`blocked-ai.png` 应显示“隔离验证模式不会读取实际屏幕。”。执行 `v.click('关闭提示')`，等提示消失。
- **OCR 翻译**　执行 `v.click('OCR 翻译')`。`blocked-ocr.png` 应独立显示相同提示。再次执行 `v.click('关闭提示')`。
- **快捷菜单**　执行 `v.menu('capture')`。对照 `menu-capture.png` 和 `blocked-menu.png`，菜单的 `.quick-menu-note` 中应出现同一提示。
- **核对副作用**　每次拒绝后都用 `v.targets()` 检查窗口列表，用 `v.stored` 检查会话目录。不得出现采集、翻译或覆盖译文窗口，也不能新增会话目录或其中的 `crop.png`。

## Gotchas

- 菜单是独立窗口，不能只查主面板的提示。第二次点击前必须清除上一次提示，防止复用旧结果。
- 这里只能证明观察到的隔离行为。真实截图框选、图像识别、覆盖译文和对照翻译均不在本路径内。如果任务要求验证这些能力，单列未验证项，不能用本项通过代替。
- 若出现采集窗口立即停止，保留失败记录并核对隔离标记。不要去掉隔离参数重试。
