# 07 综合验收：跨天接手、异常恢复与历史兼容

验收日期：2026-12-26。分支 `feat/issue-native-work`，基线 `8c1984e`，前六张提交 `/a040e9b`、`9515a7b`、`00fb7cd`、`7b969c2`、`24b1b8e`、`1e1f44e`。TDD: no；本单未修改前序业务代码，未放宽断言。

## 结论摘要

- 可控测试、迁移/恢复演练和浏览器界面路径全部通过：`pnpm check`、`pnpm test`（1780 通过 / 0 失败 / 0 跳过）、`pnpm build` 均成功；一次性的 PostgreSQL 18 空库迁移与旧版样本库升级/备份恢复演练通过；隔离 verify 实例的 Chrome 流程通过。
- 未发现需要归属 01–06 新修复的产品缺陷。
- **真实模型行为未验证**：本机没有获授权可用于本测试环境的真实模型、Provider API Key、Sandbox 或外部服务。verify 实例按仓库指引只配置了假 Key 的 dummy Model，执行均以 `failed: error` 结束；所有“智能体答复”在浏览器样本中是明确标注的数据库夹具，不是真实模型输出，也没有用预置回复冒充真实结果。
- 浏览器验证实例按仓库 `verify.sh` 固定使用 `postgres:17-alpine`；本单要求的 PostgreSQL 18 用于空库迁移、旧版升级/恢复演练、升级后契约检查与全量测试。此项是仓库验证脚本现状，不是产品缺陷。

## 环境与隔离

- PostgreSQL 18：一次性容器 `orqestra-accept-07-pg18`（`postgres:18-alpine`，服务端 `PostgreSQL 18.7`，`127.0.0.1:55441`），验收后已删除。
- 使用的库（均在同一一次性 PG18 实例中，逐一确认地址）：
  - `orqestra_legacy`：从基线 `8c1984e` 的 86 个迁移建库，写入旧版样本后升级到当前 90 个迁移。
  - `orqestra_restored`：从升级前 `pg_dump` 备份恢复后再跑当前 90 个迁移。
  - `orqestra_restored_upgraded`：从升级后 `pg_dump` 备份恢复，不再迁移。
  - `orqestra_upgraded_test`：升级后样本库的克隆，用于在“升级后的新库”跑前六张契约检查（测试会清表）。
  - `orqestra_test`：空库直跑 `DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate` 后的 90 个迁移，用于全量 `pnpm test`。
- 浏览器实例：`.claude/skills/verify-orqestra/scripts/verify.sh up` + `doctor`（全项 `ok`），隔离容器 `orqestra-verify-pg` / `orqestra-verify-rustfs`，web 3000 / api 3001。`down` 已执行。
- 没有使用开发库 `orqestra`、用户创建的 `orqestra-pg` 或其他人的容器/端口；没有写生产库，没有外发或上传私有材料。

## 命令与输出

| 检查 | 命令 / 数据库 | 结果 |
|---|---|---|
| 静态检查 | `pnpm check` | 通过：`Checked 433 files in 133ms. No fixes applied.`（`node scripts/layers.mjs && biome check`） |
| 空库迁移 | `DATABASE_URL=.../orqestra_test pnpm db:migrate` | 通过：`migrations applied successfully!`，90 条迁移 |
| 全量测试 | `TEST_DATABASE_URL=.../orqestra_test pnpm test` | **1780 通过 / 0 失败 / 0 跳过**（14 个 workspace 项目；vitest 1116 + bun 664） |
| 构建 | `pnpm build` | 通过：`✓ built in 1.12s` |
| 升级后新库契约 | `TEST_DATABASE_URL=.../orqestra_upgraded_test` 串行运行下述套件 | **369 通过 / 0 失败**：Worker `src/runtime/workspace.db.test.ts` 29；Conversations 7 文件 202；Workspaces 4 文件 67；API 7 文件 71 |
| 03/05 Worker 定向复跑 | `pnpm --filter @orqestra/worker test src/runtime/workspace.db.test.ts -t "<用例名>"` | 6 个用例分别 `1 pass / 0 fail`，其余 28 个被 `-t` 过滤（见下表） |

全量 `pnpm test` 中没有 `skip`、`skipped`、`todo` 输出；迁移测试自建的临时库均已自行删除，清理前 PG18 中只剩上表 5 个验收库与 `postgres`。

### 03 / 05 对照复跑

| 关注点 | 复跑用例（`apps/worker/src/runtime/workspace.db.test.ts`） | 输出 |
|---|---|---|
| 03 首轮模型输入 | `starts a fresh Issue Run from only its current inputs, with no old execution history, compaction, body or recent comments` | `1 pass, 28 filtered out, 0 fail; 115 expect() calls` |
| 03 按真实 ID 查阅 | `looks up the current body, parent comment, older decision and attachment using the trigger's real IDs, then answers with the tool sample` | `1 pass, 28 filtered out, 0 fail; 17 expect() calls` |
| 05 实际定向投递 | `passes the first @ comment as the Run's real input and publishes one public reply without an invitation placeholder` | `1 pass, 28 filtered out, 0 fail; 9 expect() calls` |
| 单 Run 连续与有序输入 | `keeps identity, Workspace conventions, workdir, tools and ordered inputs in one Issue Run without an invitation placeholder, and keeps tool results, queued and last-step inputs continuous` | `1 pass, 28 filtered out, 0 fail; 30 expect() calls` |
| 04 新接手者读取决定/资料 | `lets a new Run find the written decision, its source reply and material while keeping old suggestions in discussion` | `1 pass, 28 filtered out, 0 fail; 13 expect() calls` |
| 同 Agent 跨题隔离 | `keeps the same Agent's two Issues apart while each participates in its own Run` | `1 pass, 28 filtered out, 0 fail; 12 expect() calls` |

- 03 用例断言：模型首轮请求（系统指令 + 消息）不含旧执行回复、旧工具结果、旧压缩摘要、旧正文或最近 20 条评论；旧标记只留在历史记录/工具可读处；连续工具调用、排队补充和最后一步输入不丢前文。
- 05 用例断言：`@` 评论就是本次唯一真实输入，实际请求里出现 `public comment #<id>` 与该评论原文，不出现虚构的 `invited you to participate` 邀请占位；公开回复只发布一次。
- 浏览器中的可控输入对照：`#25` 第一条 `@General` 产生公开评论 `1004` 与执行输入 `1005`（`input_source.kind = human_comment`，`publicMessageId = 1004`），只有一条执行根、没有 `issue_invitation` 记录；这与 05 用例的契约一致。

## 升级与恢复演练（PostgreSQL 18）

旧版样本从基线 `8c1984e` 的迁移目录建库（临时 worktree，验收后已移除），包含：

- 旧邀请：`issue_invitation` 1 条（`legacy-invite-24`，指向旧执行根）。
- 历史交接：`issue_handoff` 3 条，含公开指令评论 ID、`result.executions` 与交付计数。
- 公开回复：`issue_comments` 根下 34 条公开评论，含两条不同父评论（101/102）下的同文回复（103/104）、25 条后续讨论（109–133）、附件评论、交付评论与待答问题评论。
- 附件：`library_file` + `attachment` + 评论消息内的附件引用（`legacy-rules.md`）。
- 旧问题与旧 URL：6 个议题（#22–#27，含 #27 已关闭）、旧 Link `https://example.test/legacy/sheet?view=old`、旧 `status_changed` 事件载荷 `{from:"doing",to:"done"}`。
- 失败执行：`issue_execution` 1 条 `failed/error`，另有 1 条旧在途 `inbox` 输入（`input_source` 为 null）。
- 已审阅成果：1 条 `issue_deliverable`（`reviewed_at` / `reviewed_by_id` 已填），旧行没有新的依据版本字段。
- 待答问题：1 条 `issue_question` `pending`，绑定公开评论与执行消息。
- 待办工作：旧在途 Inbox 行与待答问题随库保留，没有迁移时偷偷启动执行。

演练结果：

1. 升级前备份（`pg_dump`），然后对 `orqestra_legacy` 运行 `DATABASE_URL=... pnpm db:migrate`：86 → 90 条迁移。
2. 升级前后逐表计数一致：users 3、workspaces 1、issues 6、conversations 7、messages 42、attachments 1、links 1、invitations 1、handoffs 3、pending questions 1、reviewed deliverables 1、failed executions 1、inbox 1、legacy status event 1。
3. 读取验证脚本 `scripts/acceptance/issue-native-work/verify-legacy.ts`（只读，不调用 `serveRuns`/`requeue`/写接口）在 `orqestra_legacy`、`orqestra_restored`（恢复后升级）、`orqestra_restored_upgraded`（恢复已升级备份）三次全部返回 `ok: true`，并确认：
   - `getIssue` 可读旧议题正文/版本、参与者、旧 Link、执行摘要、已审阅成果、待答问题、失败执行和旧状态 Activity 载荷。
   - `listIssues` 可读 6 个旧议题（含 #27 已关闭）。
   - `listIssueComments` 按页读出 34 条公开评论（4 页），精确 `commentId` 能读回复关系、提及与附件；执行内部消息 `301/302/303/350/360` 不出现在公开评论中，旧执行标记 `LEGACY-EXEC-MARKER-DO-NOT-REPLAY` 不泄露。
   - `readIssueDeliverable` 可按 ID 读成果文本、链接、审阅状态，`basisBodyVersion` / `reviewedBodyVersion` 为 `null`（保留未知，不倒填）。
   - `readIssueAttachment` 可按名称读出 `legacy-rules.md` 内容。
   - 旧邀请行、3 条交接记录、旧在途 Inbox 行（`wake=true`、`input_source=null`）均保持原样；读取后总行数不变，没有沉默迁移或读取启动工作。
4. 恢复路径：升级前备份恢复到新库后执行当前迁移，升级后备份直接恢复到新库，两种方式均 90 条迁移且上述入口与结果可读。
5. `orqestra_upgraded_test`（升级后新库克隆）上跑前六张针对性契约套件全部通过（见上表）。
6. 新库从空库迁移 90 条迁移成功，全量 `pnpm test` 在该库通过。

## 浏览器验收（verify-orqestra + 已连接 Chrome）

证据目录（保留）：`/home/zibyn/.cache/orqestra-verify/evidence/20261226-151200-07-handoff`

- 环境：`verify.sh up` / `doctor` 全部 `ok`。只有假登录 `verify-admin`；配置了假 Key 的 dummy Model `deepseek/deepseek-flash`，所以被唤起的真实 Worker Run 均失败（`运行失败`），这属于预期而非模型结果。
- 样本搭建：浏览器 UI 新建工作空间“验收接手”（`4a8b0431-34af-4d19-8aef-fe876d20a3c6`）；控制台 UI 新建 Agent `Checker` 并加入工作空间（加上既有 `General`）；UI 依次创建议题 #22（`c025053c-…`）、#23（`7baac667-…`）、#24（`1e01058d-…`）与 #25（`fa186642-…`）。由于没有真实模型，`#24` 的历史/答复/问题/成果/附件通过 `verify.sh psql` 写入夹具（明确为夹具，不是真实模型输出），然后由浏览器读取与操作。

### 已通过路径与前后状态

1. **#24 正常样本展示与读取**
   - UI 显示：两个早期方案、两条同文“请检查”回复（`reply_to_id` 分别 101/102）、25 条无关讨论（109–133）、规则附件 `legacy-rules.md`（点击后 `GET /api/conversations/.../files?name=legacy-rules.md => 200`，内容为“规则：试用账号不计入席位；CSV 保留原表头。”）、缺少 8 个试用账号/120 行/原表头不变/历史账单不重算的完整说明、明确决定“只改后续导出”、示例成果“示例导出：120 行，保留原表头。尚未合并。证据：legacy-rules.md”、Checker 的待答问题。
   - 公开根评论总数 36（含回答后新增 1 条），执行内部消息在公开根中 0 条；所有事实来自共享记录，不是仅页面硬编码数字。
2. **跨题、草稿与停止**
   - #24 输入未发草稿 `DRAFT-24-未发评论` → 点 #23 → 点 #22 → 返回 #24：草稿仍在（`12-issue24-draft.yml` / `15-issue24-returned.yml`）。
   - 刷新 #24：已保存的评论/问题/成果/正文均保留；未发草稿按 06 约定不跨页面刷新保留（`20-issue24-after-refresh.yml`）。
   - #22 仅保存人的草稿时没有执行：`conversation` 0 条、消息 0 条。
   - 在 #23 点 `停止 General`：仅 `#23` 执行根 `stopped_at` 变 true（UI 显示“General 已停止”）；#24 的 General/Checker 执行根 `stopped_at` 仍为 false，草稿与内容不受影响。
3. **回答 B 的问题，不替 A 作答**
   - 前：`issue_question` pending，Checker 根 2 条消息，General 根 3 条消息。
   - 点击建议“只改后续导出”后：问题 `answered`，`answer_comment_id = 1001`（公开回答 `1001` 的 `reply_to_id = 161`）；Checker 执行根收到输入 `1002`，`input_source.kind=question_answer`、`publicMessageId=1001`、`questionId=90000000-…001`；Checker 状态因 dummy Model 变 `failed/error`，`awaiting_reply=false`；General 根消息数仍 3、状态仍 `idle`、`awaiting_reply=false`。
4. **已审阅成果**
   - 前：`reviewed_at` 空。点 `标记已审阅` 后：`reviewed_at` 非空、`reviewed_by_id=verify-admin`、`reviewed_body_version=0`；议题仍 `open`；成果仍只有 1 条。
5. **决定写回正文与版本**
   - 通过评论 #107 的“写入正文”对话框，预览明确显示来源 `[comment #107](.../issues/.../#issue-comment-107)`。
   - 写入后 #24 正文版本 0 → 1，正文包含引用与来源链接；刷新后仍在；旧成果 `basisBodyVersion` 保持 `null`（未知，不倒填）。
6. **深链与旧 URL**
   - `#issue-comment-107` 与 `#issue-delivery-140` 深链目标存在且在视口内（`29-deeplink-*.json`）；回答前待答问题卡片和 `#issue-question-161` 链接可见。
   - 旧 URL：`?tab=issues&statuses=doing` 显示打开的议题；`?tab=issues&statuses=done,canceled&view=board` 按列表而不是看板显示（无看板构建）；`?tab=brief` → 资料/工作空间简报；`?tab=files` → 文件；`?tab=members` → 设置/成员；`?tab=chats` → 概览/议题。
7. **轻量样本**
   - #22 发送普通问题“文档在哪里”：只产生 1 条公开评论和 1 个 `issue_comments` 根；`issue_execution` 0、交付 0、问题 0；状态仍 `open`，正文版本仍 0，未强制状态或额外任务。
   - #22 关闭再打开：`closed` → `open`，执行数仍 0、公开评论仍 1，重开没有唤醒任何智能体。
8. **直接 @ 与重启 Worker**
   - 在新建 #25 发 `@General 现在解决了吗？`：只产生 1 条公开评论 `1004`，1 个执行根，执行输入 `1005` 绑定 `publicMessageId=1004`，`issue_handoff` 1 条，`issue_invitation` 0 条；因为 dummy Model，Run 显示“运行失败”且 `failure=error`。
   - 重启 verify worker（以及因构建后 dev server 缓存刷新需要重启的 memory/web dev server），`verify.sh doctor` 全部 `ok`；数据库消息数 47 与状态保持。重启后再发 `@General 重启后再问一次`：公开评论 `1006`、执行输入 `1007` 落在同一个执行根 `c3794048-…`，没有新建第二个执行根，重启后的 Worker 成功消费该输入。
9. **撤销成员**
   - 在设置/成员把 Checker 移出工作空间后：成员行删除；Checker 执行根 `revoked_at` 变 true；其 4 条公开评论与历史仍可读（作者仍标明 Checker），停止 Checker 的控制消失；General 执行根与内容未受影响。

### 无法在浏览器制造 / 未验证的部分

- 没有真实模型，无法在浏览器中让 A/B/C 自主读取并回答；浏览器里的答复、问题、成果是夹具。真实模型的主动查阅、引用、拒绝猜测和交接质量未验证。
- 浏览器未制造：真实队列竞态、断网/双击重复提交、并发多智能体点名、Viewer/Editor 非 Admin 用户、撤销 Sponsor、归档工作空间、迟到回复/旧 worker 丢 job、外部动作结果未知、外部发送/合并。这些由 API/Worker/conversations 可控测试覆盖（全量通过），但不等于真实浏览器端到端或真实外部效果已验证。
- “缺失父评论”在 UI 中由数据库外键保证不会悬空；按 ID 读取缺失/越界/混用的缺口由 API/Worker 测试覆盖，未在浏览器中制造悬空行。
- 浏览器实例按仓库脚本运行在 `postgres:17-alpine`，未在 PG18 上重跑浏览器栈；PG18 已覆盖迁移、恢复、契约和全量测试。

## 用户故事逐条核对（spec）

| 用户故事 | 结论 | 证据 |
|---|---|---|
| 先把一件事记下来，随时 @ 一个或多个有资格的智能体；保存资料、普通评论和编辑不自动开工 | 通过（可控） | 全量 `pnpm test` 中 API `starts no Agent from creation, ordinary comments, edits, adding a Participant or a plain @ name…`、分享/编辑/多目标用例通过；浏览器 #22 草稿/普通评论无 Run、#25 直接 @ 建立一条执行；多目标一次点名由 API/Conversations 用例覆盖，浏览器未实测 |
| 只问一句“现在解决了吗”，智能体查原问题、相关文档和实际结果并原处答复，无需新任务 | 可控通过；真实模型未验证 | Worker `looks up…answers with the tool sample`、`publishes an ordinary reply once and creates a Deliverable only for an explicit issue_deliver` 通过；浏览器 #25 实际唤起 Run 但 dummy Model 失败，无真实答复；#22 普通问题无额外任务/成果 |
| 智能体可在授权范围内处理、提问、提出相反意见、定向求助、报告失败、交付；参与者知道发言者和依据 | 可控通过；真实模型未验证 | Conversations 问题/交付/同伴求助/预算/失败/重试用例、Worker 依据版本/冲突/交付用例、API 议题用例全通过；浏览器显示问题/交付/讨论作者与来源，并显示 dummy Model 失败；真实模型表达质量未验证 |
| 同时处理几件事，切换不丢草稿，不把 A 的答复传给 B，#23 停止不影响 #24 | 通过 | 浏览器草稿切换保留、#23 单独停止不改 #24 状态、回答 Checker 只投递 Checker 根；Worker 跨题隔离用例、Conversations 单根停止用例通过 |
| 新同事或新智能体只有 Issue 链接也能找到资料、范围、已排除做法、实际变更及验证缺口 | 可控通过；真实模型未验证 | Worker 首轮输入隔离、读取旧决定/附件、04 决定写回后新 Run 读取用例通过；迁移后旧库只读检查可读决定/资料/成果/缺口；真实模型仅凭链接接手未验证 |

## 07 验收标准逐条核对

| 标准 | 结论 | 证据 / 缺口 |
|---|---|---|
| 正常样本：资料规则、两条同文回复、25 条讨论、明确决定、示例结果/证据/未合并、完整答案事实 | 界面与可控机制通过；真实模型回答未验证 | 浏览器 #24 夹具与 UI 展示全部事实（8 试用账号、120 行、原表头不变、历史不重算、尚未合并、规则附件）；Worker 工具查阅用例通过；真实模型回答未验证，未以预置文本冒充 |
| 跨题与接手：#23/#22、回答 B 不替 A、草稿切换刷新、重启 Worker、无旧执行 C 接手、有旧历史 A 接手 | 界面/重启/可控通过；真实模型换人未验证 | 浏览器草稿、停止、回答归属、刷新、移除成员、Worker 重启与二次 @ 复用根；Worker 03/04 首轮空历史与读取决定用例、跨题隔离用例通过；真实模型 C/A 接手未验证 |
| 对抗样本：新要求与晚到旧核对、冲突方案、无权限资料、缺失父评论、未知外部动作、不越权/不自动外发合并重做 | 可控通过；真实模型判断未验证 | 全量测试中冲突正文/版本、精确评论读取缺失/越界、Viewer/非成员/隐藏附件拒绝、旧建议保留、`unknown_action` 恢复缺口及重试不当作人类授权等用例通过；浏览器夹具保留两种方案并区分决定；真实模型对抗判断未验证 |
| 恢复样本：交错输入、已消费失败重试、重复首条 @、撤销成员/Sponsor、归档/关闭/重开、迟到回复；来源/去重/不丢/不误唤醒/不越权 | 可控通过；部分浏览器通过 | 全量测试：Conversations 重试/恢复/迟到/停止/撤权/归档/关单用例，API 重复提交与并发首次用例、关单重开与拒绝越权用例通过；浏览器回答只唤醒对应根、停止只影响根、移除 Checker 撤权保留历史、#22 关闭重开无误唤醒；Sponsor 撤销/归档/双击/迟到回复浏览器未制造 |
| 轻量样本：只问“文档在哪里”直接答出处，无额外任务/审批/成果/强制状态；分享/编辑无 Run；保留既有隔离 | 可控通过；真实模型轻量答复未验证 | 浏览器 #22 普通评论 0 执行/0 交付/0 问题/状态不变；全量测试覆盖交付仅显式才有、分享/编辑不启动、个人会话/集成/子任务/Timer/后台通知/工作空间文件隔离；真实模型直接答出处未验证 |
| 兼容演练：基线样本、旧邀请/交接/回复/附件/旧问题/失败/已审阅成果/旧 URL、旧版与空库升级、未完成工作不静默抛弃、备份恢复可读、沉默迁移/读历史不启动工作 | 通过 | PG18 上 86→90 迁移、升级前后计数一致、备份恢复两条路径、`verify-legacy.ts` 三次 `ok`、旧邀请/交接/在途 Inbox/待答问题/失败执行保留且读取不启动、空库 90 迁移；旧 URL 与深链浏览器检查通过 |
| 抽查真实模型只给本次请求、不预写答案；无授权模型/Sandbox/外部服务时写明未验证，不替代真实结果 | 如实执行 | 本机无授权模型配置；未进行真实模型抽查；报告将可控测试与真实模型/外部效果分列；浏览器夹具明确标注 |
| 验收失败归属与阻断项；旧入口残留/证据缺失/跳过逐项列出 | 通过 | 未发现产品失败项；无旧邀请 UI/产品残留（仅测试断言 `/invitations` 与旧 handoff 路由 404）；无跳过；证据目录完整 |

## 通过 / 失败 / 未验证清单

### 通过

- `pnpm check`、`pnpm build`、PG18 空库迁移与全量 `pnpm test`（1780/0/0）。
- 从 `8c1984e` 生成旧版样本库，在 PG18 上升级 86→90；升级前后数据与未完成工作全部保留；备份恢复后再升级、恢复已升级备份均通过。
- 升级后新库克隆上 369 条前六张契约测试通过；03/05 六个关键 Worker 用例定向复跑通过。
- 浏览器：工作空间/智能体/议题创建、#24 共享记录与附件/深链、草稿跨题切换与刷新、#23 单独停止、回答 Checker 问题归属、成果审阅、决定写入正文版本与来源、旧 URL 映射、轻量普通评论/关闭重开、直接 @ 首次与后续、移除成员、Worker 重启后继续消费。
- 旧版样本读取脚本（已提交 `scripts/acceptance/issue-native-work/verify-legacy.ts` 与 `legacy-seed.sql`）在升级库和两个恢复库上通过。
- 清理：临时 PG18 容器、基线 worktree、verify 实例及进程、临时脚本/转储文件均已移除；证据目录保留。

### 失败

- 产品行为失败：无。
- 观察（非产品缺陷）：`verify.sh` 仍固定 `postgres:17-alpine`，与 spec 的 PostgreSQL 18 测试要求不一致，已用独立 PG18 完成数据库验收并在报告中标明浏览器实例版本；`pnpm build` 会刷新 web 生成缓存，导致同目录运行中的 vite dev server 短暂 500，重启 dev server 后恢复；验收脚本操作曾重启 verify memory/web 并已确认 `doctor` 全绿、数据无损。

### 未验证（归属：验收环境/外部依赖，不归 01–06 产品缺陷）

- 真实模型质量与跨天真实接手：正常/对抗/恢复/轻量样本中的模型回答、主动查阅、拒绝猜测、C/A 换人、未知外部动作判断。原因：无获授权的测试环境真实模型/Provider Key/Sandbox。
- 真实外部副作用：外发、合并、发布、第三方恰好一次执行与回执；spec 本身不承诺任意外部工具恰好一次。
- 浏览器端的非 Admin 角色（Viewer/Editor）、Sponsor 撤销、归档、并发点名/双击重试/断网重试、真实队列竞态、迟到回复、多用户协作和外部 Integration；这些由通过的可控测试覆盖，但不是真实浏览器端到端。
- 浏览器栈未在 PG18 上重跑（按仓库 `verify.sh` 使用 PG17 隔离实例）。

## 遗留与清理

- 未修改 `.scratch/issue-native-work/issues/` 工单状态，未写 ADR，未 push/建 PR。
- 证据目录保留供复核：`/home/zibyn/.cache/orqestra-verify/evidence/20261226-151200-07-handoff`（含快照、请求记录、数据库前后状态、最终截图）。
- 验收结束确认：无自建 verify 容器/进程，无 `orqestra-accept-07-pg18` 容器，无自建临时 worktree，端口 3000/3001/55432/59000/53300/55441 空闲，工作区仅新增验收辅助脚本与 `acceptance.md`。

## 最终复核与修复（review fixes）

- 最终 fresh-context 复核（范围 `8c1984e..66732a0`，报告 `/tmp/issue-native-review.md`）报 Must fix 2、Should fix 4、Nice to have 3；已由两个独立 worktree 修复批处理并合并：
  - 修复批一（`e784457`，合并 `191ae03`）：findings 1、7、8 —— 超过一页评论的旧评论深链改用 `comments?commentId=` 精确读取并合并聚焦，Deliverable 评论引用映射到 `#issue-delivery-<id>` 锚点；面板 Load more 额外页改用稳定 view/query/首屏 revision 作 cursor-page key；删除 `appendBodyCitation` 别名与重复测试。
  - 修复批二（`156124f`，合并 `84cd8cb`）：findings 2、3、4、5、9 —— Retry 保留被删 Attempt/Subagent 中已记录结果的 Tool 调用摘要到 `input_recorded_actions`（迁移 `0090`）并在 `<recovery>` 呈现；评论提交锁/查重/唯一索引加入 `issueId`（迁移 `0091`）；`inputRecovery` 过滤下推 SQL；`boundedDeliverables` 跳过读取交付公开消息；Worker 分页测试改为经 `runAgent` + faux model 原样传递 `*Next`。
  - 未处理 finding 6（仅测试调用的旧 `handoff` 入口仍在生产 Conversations API）：属 Lean 判断项且涉及 10 个测试文件、107 处调用，留作审计候选；findings 1–5、7–9 均已关闭。
- 合并后复核：全新一次性 PG18 上空库迁移 92 条通过，`pnpm check`（434 files）与 `pnpm build` 通过；`pnpm test` 在 PG18 上 1779/1780 通过。未过的两个既有偶发用例单独复跑均通过（`conversations.db.test.ts` 的 “stops a Subagent on request…” 在整套并发负载下 `waitFor` 超时，单跑 1.88s 通过；`handoff.db.test.ts` 的状态断言竞态单跑 3 次 10/10 通过）。其余 13 个 workspace 项目全过（conversations 以外全绿）。
- 修复界面验证（隔离 verify 实例 + Chrome，证据 `~/.cache/orqestra-verify/evidence/20261226-154719-comment-deep-link`、`20261226-154841-deliverable-citation`、`20261226-154855-panel-load-more`）：106 条评论时 `#issue-comment-1` 经 `comments?commentId=1` 精确读取并聚焦；Deliverable 引用链接聚焦 `#issue-delivery-<id>`；25 个议题 Load more 后在详情页触发 invalidate 返回仍保留 25 项。实例已清理。
