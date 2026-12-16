# 粘贴文字与补充上下文

用户可以先保留选定内容，随后补充上下文，也可以一次填好两项。没有配置模型时，材料仍能留在会话历史中。

## Sub-features

- `text-empty` 拦截空的选定内容。
- `text-context` 在原会话补充段落并展开查看。
- `text-new` 从快捷菜单录入另一份材料，再从历史返回空白表单。

## How to get to it (user POV)

- 启动后进入“粘贴要理解的文字”，或在空的“会话历史”里选择“粘贴文字”。
- 在缺少上下文的解释会话中选择“粘贴上下文”。
- 在“更多操作”选择“粘贴文字”，或在“会话历史”右上角选择“新建”。

## Driving it with verify-pickgloss

Preconditions:

- 初始会话数为零，尚未配置文字模型。运行 `node .agents/skills/verify-pickgloss/scripts/verify.cjs text`。

- **空提交**　执行 `v.click('开始解释')`。应提示“请填写选定内容。”，`empty.png` 和会话目录分别证明反馈和零写入。
- **只填原文**　执行 `v.click('会话历史')`、`v.click('粘贴文字')`、`v.fill('paste-text', 'compound')`、`v.click('开始解释')`。`missing-context.png` 显示补充入口，磁盘只有一条无上下文的会话。
- **补充段落**　执行 `v.click('粘贴上下文')`、`v.fill('context-edit', 'Small gains compound over time.')`、`v.click('使用这段上下文')`，再执行 `v.click('已补充的上下文', '.context-disclosure', 'summary')`。`context-saved.png` 应显示原段落和“配置文字模型后继续”。
- **再建一条**　执行 `v.menu('paste')` 和 `paste(v, 'orbit', 'The moon is in orbit.')`。经 `v.click('会话历史')` 打开两条记录，再执行 `v.click('新建', '.history-heading-actions')`。`new-blank.png` 中两框为空，两份材料仍各自保留，问答均为空。

## Gotchas

- “补充上下文”会尝试从原软件划词。本路径使用旁边的“粘贴上下文”。
- 只有小窗中的 `summary` 能展开这份材料。阅读视图里同段文字直接显示，不能仅凭隐藏节点有文本就判通过。
- 检查同一条 `compound` 会话在补充前后的 ID，避免把重复创建当成补充成功。
