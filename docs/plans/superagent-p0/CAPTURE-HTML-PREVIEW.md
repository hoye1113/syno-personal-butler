# 文章解读移动端 HTML 预览（本地纵向切片）

## 背景

Owner 在飞书讨论公开文章时，希望说「生成 HTML 给我看」后获得适合手机阅读的链接。飞书长文排版不舒服，但不同文章、项目和 vault 正文仍必须保持 Object Context 隔离。

现有收录 Worker 已在 Result Lane 验收后的 Markdown 中写入标题、摘要、3–5 个要点、公开原文及来源哈希；现有雷达网站已有密码登录、安全响应头和公网 Tunnel。最小实现不再次调用模型，不新增依赖，也不把文章正文写入雷达日报数据库。

## 目标

1. Root Router 识别「生成 HTML 给我看 / 生成html给我看 / 把文章解读生成 HTML」等明确文章 HTML 意图。
2. Host 只选择同一 chat、同一 Owner 最近一个已完成收录的 capture 对象；找不到时明确提示，不猜测其他对象。
3. 生成前独立重读已通过 Result Lane 的 Markdown，核对最终文件 SHA-256 与来源 SHA-256；文件漂移或结构不完整则拒绝发布。
4. 从该对象单独的标题、摘要、要点和公开原文生成移动优先 HTML；所有文本转义，来源链接只允许 http/https，不执行原文中的 HTML 或脚本。
5. 预览文件放在独立 `article-previews` 根目录，通过既有网站 `/reading/<id>` 提供，沿用同一登录保护、CSP、no-store 和 frame 拒绝策略。
6. 飞书返回登录保护链接；使用现有 ordinary reply handover，不新增第二套投递或重试逻辑。

## 实现步骤

### 1. 纯渲染与存储模块

新增 `experiments/superagent-p0/capture-html-preview.mjs`：

- 解析当前收录 Worker 的确定性格式：frontmatter、`# 标题`、`## 摘要`、`## 要点`、`## 公开原文`。
- 输入必须包含 taskId、contextId、artifactPath、预期 fileVersion、预期 sourceSha256、previewRoot、publicOrigin。
- 重新读取并哈希验收文件，解析失败、哈希不符、URL 非 http/https 时抛错。
- HTML 使用系统字体、65–75ch 正文、暖纸背景、深靛蓝正文、克制旧金焦点、移动 safe-area；原文放在后面的折叠区，摘要是首屏主体。
- 单文件 HTML 可内联 CSS，但不得含 JavaScript、外部资源、原始未转义 HTML、表单或跟踪链接。服务端为该响应使用限制性的 `default-src 'none'; style-src 'unsafe-inline'` CSP。
- preview id 由 contextId 和验收文件哈希派生，不使用不可信标题作路径；同内容幂等，不同对象或版本不共用 URL。
- 原子写入 HTML 与绑定 manifest，文件权限 0600；manifest 记录 taskId、contextId、artifactPath、fileVersion、sourceSha256 和 sourceUrl，供独立复核。

### 2. 对象选择与路由

- `root-router.mjs` 只增加明确 HTML 意图，返回 `domain: "capture", action: "html-preview"`；原始 URL 收录和既有 radar/plugin/decision/memory/knowledge/idea/project 行为不变。
- `native-butler-runtime.mjs` 增加只读 `latestCapture({ chatId, ownerId })`：从共享投影筛选 `kind=task`、`state=completed`、`context_id` 以 `capture:` 开头的记录，通过原事件 detail 绑定 chat/Owner，按原生 run 顺序选择最近一条，返回该对象验收路径、文件哈希、来源哈希及事件信息。不得扫描或拼接其他领域正文。
- `real-feishu-client.mjs` 在 capture 分支处理 `html-preview`，调用纯渲染模块并返回标题、Task 和链接；没有已验收文章或缺少公网 origin 时返回明确错误，不创建假成功通知。
- `real-feishu-config.mjs` 派生独立 `articlePreviewRoot = <localDataRoot>/article-previews`，不读取新凭据。

### 3. 登录保护网站

- `p5-radar/site-server.mjs` 接受可选 `articlePreviewRoot`，环境变量为 `P5_ARTICLE_PREVIEW_ROOT`。
- 仅允许 GET `/reading/<严格格式 id>`；未配置时 404，未登录时沿用现有 302 `/login`，登录后读取 previewRoot 内确定文件。
- 严格防目录穿越；未知 id 404；响应为 HTML、no-store、nosniff、frame-ancestors none，并覆盖为该静态页所需的限制性 CSP。
- 不增加 API、写接口、列表页或雷达对象状态，不修改现有日报页面。

## 允许修改的文件

- `experiments/superagent-p0/capture-html-preview.mjs`（新增）
- `experiments/superagent-p0/root-router.mjs`
- `experiments/superagent-p0/native-butler-runtime.mjs`
- `experiments/superagent-p0/real-feishu-client.mjs`
- `experiments/superagent-p0/real-feishu-config.mjs`
- `experiments/superagent-p0/p5-radar/site-server.mjs`
- `tests/capture-html-preview.test.mjs`（新增）
- `tests/superagent-p3-runtime.test.mjs`
- `tests/superagent-p4-real-feishu-config.test.mjs`
- `tests/p5-radar-site-server.test.mjs`
- 本计划文件（仅主 Agent 记录验收证据）

不得修改生产 plist、release、active 插件、vault 正文、生产数据、认证文件或其他模块。

## 验收标准

先写失败测试，再最小实现，至少覆盖：

1. HTML 意图大小写与常见措辞可路由，普通项目／想法文本不被误吞。
2. 同一 chat/Owner 选择最近已验收 capture；其他 chat、其他 Owner、running Task 不可见；Runtime 重启后仍可选中。
3. 两个 capture 对象生成不同 URL，HTML 不混入另一对象文本。
4. 文件哈希或来源哈希被篡改时拒绝生成；非 http/https 来源拒绝生成。
5. 标题、摘要、要点、原文中的 `<script>`、属性和 HTML 均被转义；生成页无脚本和外部资源。
6. 移动端 viewport、安全区、系统字体、正文宽度、摘要与要点层级存在；原文默认折叠。
7. 匿名访问预览跳转登录；正确登录后 200；未知 id、路径穿越和非 GET 请求失败；响应 CSP、no-store、nosniff 正确。
8. 相同输入重复生成保持同 URL 和同内容；已有不同内容不得被静默覆盖。
9. 定向测试及完整 `corepack pnpm run gate` 通过。

## 本轮边界

- 只做本地开发、测试和只读 diff 审查。
- 不提交、不推送、不构建或激活 release，不重启 Host／网站／Tunnel，不修改生产配置。
- 不调用真实模型，不读取生产 vault、数据库、Inbox、认证文件或 `.env`。
- 不用 Worker 自报成功代替主 Agent 独立验收；真实飞书链接和登录态移动端 UI 留待后续单独授权窗口。

## 主 Agent 独立验收（2026-12-02）

### 审查与返工

- 第一版主 Agent 定向复跑为 34/34 通过，但 Standards／Spec 审查发现 3 个 P1：同一 run 多事件时 Task 误取首个事件、hex 色彩及 3px 彩色侧条违反 `DESIGN.md`、飞书「仅本人登录可见」超过共享密码登录的实际保证。
- 第一版副本留存于 `/private/tmp/syno-capture-html-review-r1.WF4qTl/pre-rework.tar.gz`。
- OpenCode 第 1 轮返工后，主 Agent 复核确认：Task 通过 `task-<messageId>` 精确绑定同 run 的原事件；共享 run 回归测试使用真实 Runtime 公共接口构造两个不同 chat／Owner 的事件并选中正确对象；色彩全部改为 OKLCH，摘要改为完整 1px 边框；回复改为「沿用雷达站登录密码；页面需登录后访问」。本回合 diff 未发现剩余 P0／P1。

### 主 Agent 独立运行证据

- `git diff --check`：通过。
- `node --test tests/capture-html-preview.test.mjs tests/superagent-p3-runtime.test.mjs tests/superagent-p4-real-feishu-config.test.mjs tests/p5-radar-site-server.test.mjs`：36 tests，36 pass，0 fail。
- `corepack pnpm run gate`：816 tests，810 pass，6 skipped，0 fail；Repository verification passed（3607 files），Active documentation check passed，`unclassifiedUnreachable: []`，`staleRetainedModules: []`。完整输出：`/private/tmp/claude-501/-Users-hoye-Documents-workspace/98500275-ae3c-4b4c-8e12-57ec8ef30b2a/tasks/b33xcq9tz.output`。
- 使用隔离 Markdown fixture 启动 `127.0.0.1` 临时网站，通过 BrowserSkill 的 iPhone 14（390×844）视口实际打开 `/reading/<id>`：标题、摘要、3 个要点、来源链接与默认折叠原文均可见，截图未见横向溢出；原文正文未在首屏展开。截图：`/private/tmp/syno-capture-html-mobile.png`。临时网站与 BrowserSkill Session 均已停止。
- 登录保护、匿名 302、登录后 200、CSP／no-store／nosniff／frame deny、未知 ID、路径穿越、非 GET 和符号链接逃逸由隔离 HTTP 测试覆盖；本次移动视觉 fixture 未启用认证，不把该截图当作生产登录态证据。

### 验收结论与未覆盖边界

- 本地最小纵向切片满足本计划 9 条验收标准，主 Agent 独立验收通过。
- 未提交、未推送、未构建或激活 release，未修改生产 plist 或 `P5_ARTICLE_PREVIEW_ROOT`，未重启 Host／网站／Tunnel，未使用真实飞书或生产数据验收。

## 下一轮生产发布计划（待单独授权）

目标：把已验收的本地切片发布到现有 Host 与雷达站，并由 Owner 在真实飞书和手机登录态下验收。

1. 精确暂存本计划声明的源码、测试和文档，复核 diff 后提交并以 fast-forward 方式推送主分支。
2. prepare／activate 不可变 release；为 Host 与网站配置同一个 `article-previews` 绝对路径，网站设置 `P5_ARTICLE_PREVIEW_ROOT`，不读取或在聊天中输出凭据。
3. 按既有运行手册重启 Host 与网站，核对单实例、current release、健康状态和错误日志；Tunnel 仅在既有验收要求时核对，不无故重启。
4. Owner 在真实飞书对一篇已完成收录的文章发送「生成 HTML 给我看」；核对 ordinary reply handover、Task／contextId、预览 manifest 与文件哈希，确认没有跨 chat／Owner／文章正文混合。
5. 匿名访问应跳登录；Owner 登录后在手机视口检查摘要、要点、来源和折叠原文。另用另一篇隔离文章验证 URL 与正文均不同。
6. 验收证据写回本文件；任何 delivery unknown 先对账，不盲目重发。以上步骤在 Owner 明确回复「推送部署」后执行，结果见下节。

## 生产发布与真实验收（2026-12-02）

### 已完成并有证据

- 功能提交为 `8039a5df6ed3035a64dd256a918645b0ebaefdf2`，已 fast-forward 推送到 `main`，未强推。
- 不可变 release 为 `/Users/hoye/Documents/workspace/syno-personal-butler-releases/20261202T125251134Z-8039a5df6ed3`，`current` 已指向该目录。prepare 完整 gate 为 816 tests／810 pass／6 skipped／0 fail。
- Host 为 PID `82298`、generation `27`；网站为 PID `82296`；Tunnel 为 PID `8915`，未重启。三者均只有一个 launchd 实例。
- 网站已通过 bootout／bootstrap 注入 `P5_ARTICLE_PREVIEW_ROOT=/Users/hoye/Documents/workspace/syno-personal-butler/.local-data/article-previews`；修改前 plist 备份为 `/Users/hoye/Documents/workspace/syno-personal-butler/.local-data/launchd-backups/20261202T125341Z-8039a5df/com.syno.butler.radar.plist`。
- 本地 `127.0.0.1:61210/login` 与公网 `/login` 均返回 200；本地和公网匿名访问 `/reading/000000000000000000000000` 均返回 302 并跳转 `/login`，证明生产 preview root 与登录保护已接线。
- 真实飞书在没有已验收 capture 时发送「生成 HTML 给我看」，20:59 返回「没有找到本 Chat 中由你最近完成并通过验收的公开文章收录，未生成 HTML。请先发送公开文章链接完成收录。」对应 ordinary reply handover 为 accepted，没有 unknown delivery 或 hold。送达不表示 Owner 已读。

### 正向验收阻塞，不得记为通过

1. 21:03 对 2026-12-02 第 3 条执行一次「跟进 2026-12-02 3」。精确消息事实和 accepted 回复证明 handler 已执行，结果是「雷达操作失败：来源抓取超时」；失败发生在公开来源快照准备阶段，未创建 Task，未调用 Worker。该命令没有重发。
2. 随后改用第 4 条 OpenRouter 公开文章，创建 `task-radar1275`（native run `2`）。Worker 已调用，但返回标题／摘要未达到既有契约，Host 记录 `no-success-receipt`，未通过 Result Lane；雷达跟进状态为 `failed`，Task 保持 `running`，没有自动重跑模型。
3. 最后一次改用第 8 条 vLLM 公开文章时，前一失败 Task 仍占用 capture 原生 lane。事件 `radar1291` 只形成 queued native run `3`，未创建 Task，也未再次调用 Worker。Host 领域 Task／queued 快照为空，但统一事实库中该 native run 仍为 queued；本轮未取消、重放或修改生产事实。
4. 因同一 chat／Owner 没有新的 completed 且 verification passed 的 capture，本轮没有再发送「生成 HTML 给我看」，没有生成真实预览 URL 或 manifest，也没有生产登录态移动端正向截图。不能用失败产物、其他 chat 的对象或手工放置 HTML 冒充验收。
5. 收尾时 Host 无 active domain Task、pending Decision、unknown delivery、handover pending／hold，reconciliation.blocking=false；上述失败 Task 与 queued native run 是后续单独对账项。BrowserSkill 验收 Session 已停止，既有 daemon 保持单实例运行。

结论：生产代码、release、登录保护和负向飞书分支已验收；真实 capture → 正向 HTML 链接 → manifest／hash → 登录态移动端页面仍未完成。下一步必须先单独处理 capture Worker 失败及 lane 对账，再恢复本计划的正向验收。

## Runtime 修复与最终正向闭环（2026-12-02）

### 失败结算与版本契约修复

- `fcc0ccbfccd7b73a5cf5b923cc95565d83416b14` 修复失败结算、迟到产物拒绝、queued 冻结来源恢复及共享 native run 多事件丢失。生产 run2／run3 分别以 `cancel_requested`／`cancelled` 结算，`failureSettlementError=null`，没有自动重跑模型。
- `07d33bd6769f60dd8080f476b2f81b6e1006979d` 让公开来源准备在没有环境代理时读取既有雷达运行配置。此前 1258 在创建 Task 前直连超时；修复后同一来源成功冻结并创建 run4。
- `233b11810626b00fb399f94eef68ae705db89187` 将 Worker 路径绑定到 Host 自己所在的 release。此前生产误调旧目录 Worker，其标题断言写死 Claude Code，导致 1275、1291、1258 的通用文章均在 Worker 自断言失败。
- `d51ecd79dbe113183493b6fad6ac7928ddb90845` 显式向 Worker 传 Host vault 根目录。此前 1296 的模型与证据已成功，但 Markdown 写到隔离测试 vault，Host 重读生产 artifactPath 得到 ENOENT；run5 同样以 `cancel_requested`／`cancelled` 结算，旧产物没有复活或进入生产验收。
- 最终完整 gate 为 823 tests／817 pass／6 skipped／0 fail，Repository 3607 files、active docs 7 files、模块入口审计及 `git diff --check` 全部通过。当前 release 为 `/Users/hoye/Documents/workspace/syno-personal-butler-releases/20261202T155119399Z-d51ecd79dbe1`，上述代码提交均已 fast-forward 推送 main。

### 真实文章与 HTML 证据

- 新对象 `itemId=1159` 只执行一次「跟进 2026-12-01 4」。`task-radar1159`／native run6 最终为 `completed`／`done`，Result Lane 为 passed，ordinary capture delivery 为 accepted；雷达跟进状态为 `captured`。送达不表示 Owner 已读。
- 已验收 Markdown 为 `/Users/hoye/Documents/workspace/syno-personal-butler/vault/02-Resources/capture-6ba9387df26a5417105aac57-radar1159.md`。独立重读 SHA-256 为 `33a61245cd6fc8c3669959b941171826398b218b3169254f1341d66baaef0393`，与 fileVersion 完全一致；来源 SHA-256 为 `6ba9387df26a5417105aac57b0e58c3668d8e9a91ae52887d8ead521cb33b30d`，标题、摘要、要点和公开原文结构完整。
- 同一 chat／Owner 只发送一次「生成 HTML 给我看」，收到真实链接 `https://radar.hoyework.online/reading/a956a3778b8e951f1614feb4`，标题与 `task-radar1159` 正确。`capture-html-preview-created` 事件绑定 contextId `capture:6ba9387df26a5417`；ordinary reply 最终 `sending=0`、`hold=0`，没有 unknown delivery。
- manifest 为 `/Users/hoye/Documents/workspace/syno-personal-butler/.local-data/article-previews/a956a3778b8e951f1614feb4.json`，HTML 为同目录 `.html`。manifest 的 taskId、contextId、artifactPath、fileVersion、sourceSha256、sourceUrl 全部与 1159 一致；预览 ID 与 `sha256(contextId + "\n" + fileVersion).slice(0, 24)` 独立计算结果一致。HTML SHA-256 为 `e70ae79cf6ada0f2582fd804bf23247c4badc1a6222fbd870a0cc48a8d28e47b`，无 script，唯一外部 URL 是预期公开原文链接。
- 公网匿名 GET 返回 `302` 且 `Location: /login`。同一浏览器既有登录态下，以 iPhone 14 的 390×844 CSS 视口打开公网链接，实际看到正确标题、摘要、5 个要点、来源链接及默认折叠的公开原文；截图未见横向溢出。截图为 `/tmp/syno-capture-html-production-mobile.png`，BrowserSkill Session 已停止。
- 收尾时 Host 为 PID `46822`、generation `31`，capture queued、delivery unknown、handover pending／hold 均为 0，reconciliation.blocking=false。1258、1275、1291、1296 的 `cancel_requested` 是已结算历史，不代表 native lane 仍占用。网站 PID `82296` 与 Tunnel PID `8915` 保持单实例，本轮未重启；自然调度 Timer 与翻译降级未触碰。
