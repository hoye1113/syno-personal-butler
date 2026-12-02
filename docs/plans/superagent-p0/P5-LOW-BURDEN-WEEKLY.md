# P5 低负担周报改造（2026-12-02）

## 目标

把「每天 50 条主动资讯 + 累计未读」改成：

- 每天 09:30 正常采集、增长榜和 Polymarket 逻辑不变。
- 每天 10:00 生成最多 8 条的网站快照，但只有周一 10:00 发送一次「本周精选」。
- 周报从近 7 天全部候选中重新选择，默认 5 条偏好优先、2 条圈外探索、1 条开源项目或视频。
- 取消「全部未读」推荐入口和补读压力；保留已阅、reaction、收藏、跟进和历史搜索。

## 实现边界

- 修改范围仅限 `experiments/superagent-p0/p5-radar/**` 共享代码、Host 调度、站点静态文件和相关测试。
- `plugins/p5-radar/**` 不可变版本目录未改动。active 插件继续复用共享 `buildDailyDoc`/`buildDocumentAst`。
- 不改 Polymarket、增长榜、邮件、vault、生产配置或认证，不新增依赖。
- 每日静默快照由 Host 以 `maxItems: 8` 调用 active 插件；失败只记录独立重试状态和脱敏日志，不发送飞书。
- 周报通过新增的共享 `weekly-doc.mjs` 生成，复用文章摘要、偏好评分、公开 `why_zh` 和网站发布链路。

## 关键行为

### 调度

`host.mjs` 的时间上下文新增中国时区星期。状态字段：

- `lastDailyDocDate` / `dailyDocRetryAt` / `lastDailyDocError`：非周一的静默快照，同日幂等，失败 10 分钟后有限重试。
- `lastWeeklyDate` / `weeklyRetryAt` / `lastWeeklyError`：周一 10:00 的周报，生成或聊天绑定失败后 10 分钟重试。
- `lastWeeklyDelivery`：`accepted` / `unknown` / `empty`。`unknown` 只记录并对账，不自动重发。

周报成功后同时记录每日快照状态；空周报仍发布空快照，但 runner 返回空字符串，调度器跳过 `readChat` 和 `send`。

### 选择

`preferences.mjs` 新增 `rankWeeklyEntries`，先复用 `rankEntries` 得到完整优先顺序，再按 5+2+1 分桶：

- 偏好优先：按既有评分、主题和来源权重取前 5。
- 圈外探索：从未入选候选中优先选择不同来源，取 2 条。
- Spotlight：`item.kind === "video"` 或原文 URL 主机为 GitHub/GitLab/Codeberg，取最高优先级 1 条。
- 无 spotlight 或候选不足时用普通候选补足，绝不补造。

`daily-doc.mjs` 新增向后兼容选项 `includePreviouslyShown` 和 `selection`。周报启用完整 7 天候选，不受每日 exposure manifest 限制；时间窗口锚定文档日期。

### 文案与站点

- `document-model.mjs` 支持 `edition: "weekly"`、周报标题/说明和 `spotlight` 组名。
- `site-digest.mjs` 在 manifest/digest 保留 `edition`，周报通知使用「本周精选」，空周报不返回可发送文案。
- `site/index.html` / `site/app.js` 移除「全部未读」导航，旧 `view=unread` URL 兼容映射到历史视图；首页改为每日静默、每周一精选、无需补读。
- `summary()` 的 `unreadCount` 字段保持 API 兼容，但 UI 不展示累计未读债务。

## 验证

已运行：

```bash
node --test tests/p5-radar-host.test.mjs tests/p5-radar-weekly.test.mjs tests/p5-plugin-contract.test.mjs tests/p5-radar-follow.test.mjs
```

补充回归：

```bash
node --test tests/preferences.test.mjs tests/p5-radar-site-server.test.mjs tests/p5-radar-site-store.test.mjs
```

覆盖点：非周一静默且不发送、同日幂等、周一只发送一次、7 天候选不受 exposure 限制、5+2+1 构成、候选不足、无 spotlight、空周报、三份编号一致、旧 `ast.items` 冗余不分裂、delivery unknown 不重发、生成失败重试窗口、UI 静态契约。

主 Agent 独立复跑定向测试为 32/32，偏好与网站回归为 21/21；完整 gate 为 805 tests／799 pass／6 skipped／0 fail，仓库 3604 个文件、7 个活动文档、模块入口审计和 `git diff --check` 全部通过。

2026-12-02 已提交并 fast-forward 推送 `main`：`1031c44401938bd5c5c7a84bdb9d0def152c4785`。不可变 release `/Users/hoye/Documents/workspace/syno-personal-butler-releases/20261202T113719629Z-1031c4440193` 已激活；Host PID `12389`、generation `26`，网站 PID `12392`，Tunnel PID `8915` 未重启。adapter running／available=true，active Task、pending Decision、unknown delivery、handover pending／hold 均为空，reconciliation.blocking=false。登录态 UI 与 2026-12-03 非周一静默、2026-12-07 周一真实周报仍按自然调度只读验收，不以 fixture、启动检查或 `accepted` 冒充用户已读。
