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
6. 验收证据写回本文件；任何 delivery unknown 先对账，不盲目重发。以上步骤均未执行，需 Owner 明确授权后才能启动。
