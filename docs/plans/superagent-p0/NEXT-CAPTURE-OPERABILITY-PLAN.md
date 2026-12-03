# Capture 生产可靠性下一轮优化 Plan

> 日期：2026-12-03。状态：两个 P1 已提交、推送、部署并完成生产状态验收；P2 未启动。
> 后续任何代码变更、真实文章回归或人工重试仍需新的 Owner 授权。

## 背景与证据

真实文章 1159 已完成 Result Lane、飞书投递、HTML 预览和移动端闭环，但前置排障暴露了三个系统性问题：

1. Host 曾调用旧目录 Worker，通用文章被旧脚本的 Claude Code 标题断言拒绝。
2. Worker 曾写入默认隔离 vault，Host 却重读生产 artifactPath，成功模型响应最终变成 ENOENT。
3. `cancel_requested` 仍出现在 activeTasks 投影中，Host phase 又长期显示 startup-takeover／sigusr2-refresh，运维人员必须结合多个状态才能判断 lane 是否空闲。

当前修复已上线，本轮应先补机制，避免同类问题依赖人工记忆。

## 目标

1. 用隔离、确定性的集成测试锁定 Host–Worker 参数和产物路径契约。
2. 让 Host 状态直接区分执行中、已取消和已完成，并准确表达 ready。
3. 为确实需要重新收录的失败对象提供显式、幂等、可审计的人工重试路径。

## 非目标

- 不调整文章 HTML 视觉设计。
- 不放宽 Worker 输出或 Result Lane 标准。
- 不自动重跑模型，不处理既有取消对象，除非 Owner 明确指定。
- 不提前触发自然调度 Timer，不处理 22 条翻译降级。
- 不读取生产凭据，不用生产数据库做普通测试。

## 实施步骤

### P1：Host–Worker 隔离集成契约

1. 在测试目录提供确定性的 fake Worker，不调用模型、网络或真实飞书。
2. 通过隔离 Host 配置执行一次 capture，记录 Worker 收到的 source URL、source material、vault root、message／Task／Attempt／run key。
3. fake Worker 在 Host 指定 vault 写入固定合法 Markdown 和证据；Host 必须通过真实 Result Lane 重读同一路径。
4. 分别移除 release-local Worker、vault root 或篡改产物路径，测试必须红灯且不能产生投递。
5. 保留现有纯配置测试，但不再只靠源码正则证明关键写入路径。

验收：正常路径 completed；每个变异场景稳定失败；无模型和外部副作用；完整 gate 通过。

### P1：Host 状态语义

1. activeTasks 只表示仍可执行或等待结算的 Task；cancel_requested 且 native run 已 cancelled 的记录进入 terminal／settled 统计。
2. 启动接管完成且 ready gate 通过后写入 `phase=ready`。
3. SIGUSR2 只更新 observedAt 和 lastRefreshReason，不把生命周期 phase 改成 sigusr2-refresh。
4. 保留 raw Task 历史供审计，不删除事实，不把 cancel_requested 伪装成 completed。

验收：1258／1275／1291／1296 这类历史不再被计为 active；启动后 phase=ready；刷新后仍为 ready；queued、unknown delivery 和 hold 的含义不变。

### P2：显式人工重试

1. 增加需要 Owner 明确发出的重试命令，只允许选择已取消或已失败的 radar 对象。
2. 重试必须重新核对原冻结来源 URL 与 SHA-256，创建新的 Attempt／native run，不复用已取消 Attempt。
3. 同一命令重复投递不得创建多个 Attempt；旧 Attempt 的迟到产物仍必须拒绝。
4. 成功只走现有 Result Lane 和 ordinary reply handover；delivery unknown 先对账，不重发。

验收：没有明确命令时零重试；重复命令幂等；旧产物不能验收；成功最多一条通知；失败再次正确释放 lane。

## 推荐顺序

先实施两个 P1，并用完整 gate 收尾。P2 仅在 Owner 确有重试失败文章的需求时启动，不为少量历史测试对象增加无使用的复杂度。

## 发布边界

先在隔离工作树实现和验证。提交、推送、release、Host 重启及真实飞书验收分别等待 Owner 授权；不能用测试通过自动推导生产部署许可。

## 两个 P1 本地验收（2026-12-03）

- 新增 `/Users/hoye/Documents/workspace/syno-personal-butler-p0-hardening/experiments/superagent-p0/capture-worker-executor.mjs` 作为 Host 实际调用的 Worker 进程边界；`/Users/hoye/Documents/workspace/syno-personal-butler-p0-hardening/tests/fixtures/capture-worker.mjs` 不调用模型、网络或飞书，写入确定性 Markdown、证据和参数记录。
- `/Users/hoye/Documents/workspace/syno-personal-butler-p0-hardening/tests/capture-worker-contract.test.mjs` 通过真实 Result Lane 验收正常路径为 `completed/done`；release-local Worker 缺失、Host vault root 缺失和证据路径篡改均稳定失败，Task 保持 running，delivery 不存在。4 tests／4 pass。
- `/Users/hoye/Documents/workspace/syno-personal-butler-p0-hardening/experiments/superagent-p0/host-operations.mjs` 将 completed 及 native run 已 cancelled 的 cancel_requested Task 计入 `taskCounts.settled`，不再列入 activeTasks；raw Task 状态不改写。`/Users/hoye/Documents/workspace/syno-personal-butler-p0-hardening/tests/superagent-p3-cutover.test.mjs` 同时验证 queued delivery 与 reconciliation 语义不变，13 tests／13 pass。
- Host 启动接管完成后写 `phase=ready`；SIGUSR2 只增加 `lastRefreshReason=sigusr2-refresh` 并刷新 observedAt，生命周期状态由 `createHostStatusState()` 保留。入口接线和状态行为均有测试。
- 三个定向文件合计 32 tests／32 pass。完整 `corepack pnpm run gate` 为 830 tests／824 pass／6 skipped／0 fail；Repository 3611 files、active docs 7 files，`unclassifiedUnreachable=[]`、`staleRetainedModules=[]`，`git diff --check` 通过。完整输出：`/Users/hoye/.claude/projects/-Users-hoye-Documents-workspace/98500275-ae3c-4b4c-8e12-57ec8ef30b2a/tool-results/b5uknmbam.txt`。
- 本轮未读取生产数据库、配置、Inbox 或 vault，未调用真实模型或飞书，未重试 1258／1275／1291／1296，未触碰自然调度 Timer、翻译降级、提交、推送、release 或生产进程。

## 下一轮发布 Plan（已执行）

目标：把已通过 gate 的两个 P1 发布到现有 Host，并验收新状态语义，不自动重试历史失败文章。

1. 精确暂存本 Plan、Worker 执行器、Host／状态实现及对应测试，复核 diff 后提交；经 Owner 授权后 fast-forward 推送 main。
2. 在授权窗口 prepare／activate 新不可变 release，重启唯一 Host；不得并行启动第二个消费者。
3. 只读验收启动后 `phase=ready`，发送一次 SIGUSR2 后仍为 ready 且记录 refresh reason；核对历史已取消 Task 不再计入 active，queued、unknown delivery、pending／hold 与 reconciliation 含义不变。
4. 只有 Owner 明确提供或指定新公开文章时，才追加真实 capture／飞书回归；不得借发布验收自动重跑 1258／1275／1291／1296。

## 生产发布与状态验收（2026-12-03）

- 功能提交 `984eb2dd869d79df68a3cb9f8434ea7dc7b2cecb` 已 fast-forward 推送到 `main`，未强推。prepare 再次得到 830 tests／824 pass／6 skipped／0 fail，完整输出：`/Users/hoye/.claude/projects/-Users-hoye-Documents-workspace/98500275-ae3c-4b4c-8e12-57ec8ef30b2a/tool-results/b22bdn16g.txt`。
- 不可变 release `/Users/hoye/Documents/workspace/syno-personal-butler-releases/20261203T002322620Z-984eb2dd869d` 已激活，`current` 指向该目录。上一 release `/Users/hoye/Documents/workspace/syno-personal-butler-releases/20261202T155119399Z-d51ecd79dbe1` 保留用于回滚。
- 既有 launchd Host 已重启，实际只有一个消费者：PID `63706`、generation `32`，adapter running／available=true。启动后 `phase=ready`。
- 对新 PID 只发送一次 SIGUSR2 后，`phase` 仍为 ready，`lastRefreshReason=sigusr2-refresh`，observedAt 从 `2026-12-03T00:23:54.427Z` 推进到 `2026-12-03T00:24:16.174Z`。
- `taskCounts={active:0,settled:6,completed:2,cancelled:4}`，activeTasks 为空；1258／1275／1291／1296 不再被计为 active，原始 Task 事实没有改写。五领域 queued、unknown delivery、handover pending／hold 均为 0，reconciliation.blocking=false。
- 本轮没有真实 capture 或飞书文章回归，没有重试历史失败对象，没有重启网站或 Tunnel，没有触碰自然调度 Timer 和翻译降级。P2 显式人工重试仍未实施。
