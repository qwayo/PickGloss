# 会话历史与手动收藏

用户可以用上下文找到一条会话，修改会话标题，将整条会话收藏为知识条目，再从收藏列表重开原文。

## Sub-features

- `history-open` 从底栏和快捷菜单分别进入会话历史。
- `history-search` 检查无匹配、清除搜索、上下文和标题命中。
- `history-rename` 改名后原文和段落保持不变。
- `history-favorite` 从解释窗口和历史列表收藏，取消收藏仍保留会话。

## How to get to it (user POV)

- 解释窗口底栏的星形按钮可收藏当前会话，旁边是“会话历史”。
- “更多操作 → 会话历史”打开同一列表。列表中有搜索框、“全部会话”和“手动收藏”。
- 每条记录都有修改标题和收藏按钮。点击标题可重新打开会话。

## Driving it with verify-pickgloss

Preconditions:

- 运行 `node .agents/skills/verify-pickgloss/scripts/verify.cjs history`。脚本从空历史创建一条带段落的 `compound` 和一条不带段落的 `orbit`。

- **两个入口**　执行 `paste(v)`、`v.click('收藏当前会话', '.panel-footer')`、`v.click('会话历史')`。列表应有一条。点“新建”，执行 `paste(v, 'orbit', '')` 和 `v.menu('history')`。`all-sessions.png` 应有两条。
- **搜索**　执行 `v.fill('history-search', 'no-such-session')`，等“找到 0 个会话”，执行 `v.click('清除搜索')` 恢复两条。再执行 `v.fill('history-search', 'Small gains')`，只应命中 `compound`。
- **改名**　执行 `v.click('修改标题', '.history-item')`，从唯一命中项取得 `data-history-id` 作为 `id`。执行 `v.fill('history-title-' + id, '复利笔记')`、`v.click('保存标题')`。核对 `rename.png` 与“打开会话：复利笔记”。
- **取消与恢复**　执行 `v.click('取消收藏', '.history-item')` 和 `v.click('手动收藏', '.filter-tabs')`，应无匹配。切回“全部会话”仍有一条匹配。执行 `v.click('收藏会话', '.history-item')`、`v.fill('history-search', '复利笔记')`，再点“手动收藏”。`favorite.png` 显示唯一命中。
- **重开**　执行 `v.click('打开会话：复利笔记', '.history-item')`。`reopened.png` 显示 `compound` 和已收藏状态。检查同一 ID 的 `title`、`text`、`context` 和 `saved`，另一条仍未收藏。

## Gotchas

- 搜索与收藏筛选叠加，切换标签不会自动清空搜索词。等待“正在搜索…”结束并核对数量。
- 多条命中时不能点第一个同名按钮。先缩小范围。图标的名称是“修改标题”，打开按钮的名称包含会话标题。
