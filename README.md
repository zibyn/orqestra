# Orqestra

[![CI](https://github.com/zibyn/orqestra/actions/workflows/ci.yml/badge.svg)](https://github.com/zibyn/orqestra/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/zibyn/orqestra)](https://github.com/zibyn/orqestra/releases)

Orqestra 是一个自托管平台：登录的 User 与 AI Agent 对话，身份交给外部的身份提供方 Polaris 管理。

## 功能

- **Agent**：Admin 在控制台定义 Agent（指令、Skill，以及可选的 Tool 收窄；Tool 默认是所有已启用的能力），User 选一个开始对话。
- **Subagent**：Agent 可以把任务交给后台运行的 Subagent，完成后结果自动交回。
- **Provider 与 Model**：内置 pi 的 Provider 目录，填 API Key 即可启用；密钥在数据库中加密保存。
- **Tool**：Search / Scrape（Tavily、Firecrawl、DeepSeek）、平台 MCP Server，以及普通用户在「我的工具」添加的个人远程 MCP Server。
- **Integration**：Admin 把 Orqestra 作为应用安装到 Linear、GitHub、飞书、企微或邮箱；在那里指派 issue、在文档评论里 @、在群里 @ 或写信给它，就会开一个 Conversation，Run 的回复、提问或失败回到原处。共享位置只发固定状态和私有链接，不发 Agent 正文。
- **Skill**：遵循 Agent Skills 标准，平台 Skill 由 Admin 管理，普通用户可在「我的工具」上传自己的个人 Skill；脚本在 [orrery](https://github.com/zibyn/orrery) 的 Sandbox 里执行，个人 Skill 的脚本只在独立且无出站的临时 Sandbox 中运行。
- **我的工具**：普通用户管理自己的 Skill、远程 MCP Server 和操作授权；个人工具只在本人主动发起的普通个人对话中、按智能体的个人工具开关取交集使用，写入、外发、删除或风险不明的已选操作每次调用由本人在对话内确认一次。
- **Workspace**：User 与 Agent 的协作空间：Issue 带评论，Issue 的 Run 共享 Workspace 的持久 Sandbox，User 还可以有私有的工作空间对话，见 [Workspace 与协作](#workspace-与协作)。
- **配置热加载**：控制台保存后 api 与 worker 自动重新加载，无需重启。

## Workspace 与协作

Workspace 是一个协作空间：成员、Brief、Files、Issues、评论、Activity 和 Attention 都属于它。每个 Issue 有一条按需创建的共享评论对话，每位在这里工作的 Agent Member 有自己的顶层执行对话；User 还可以围绕 Workspace 开多条私有对话，把选中的片段和文件分享进 Issue。Workspace 没有状态更新对象、看板或手动进度维护；Issues 页的列表布局、分组、筛选和显示选项只是 URL 中的展示状态，不保存为命名视图。

- **Member**：Workspace 的成员，是 User 或 Agent，角色为 Owner、Editor 或 Viewer。Owner 恰好一个且必须是 User；Agent Member 有一个 Sponsor（同 Workspace 的 Owner 或 Editor），用 Sponsor 的 Spending Limit 与 Connections 运行，但身份、消息作者和 Activity actor 都是 Agent 自己。同角色同权。
- **Issue**：一件事的长期记录：编号、标题、正文、open/closed 状态、创建者、Participants、Links、Activity、共享评论对话，以及每位在这里工作的 Agent Member 的独立执行对话。可以先建草稿，也可以把选中的资料分享进现有 Issue 或随标题和描述新建 Issue；想让智能体参与时，直接在评论中 `@` 它：首次与后续相同，评论就是请求，回答它的提问即可继续。没有 Issue Type、自定义字段、模板、关联或父子层级；删除 Issue 会删除它的评论和执行对话，但保留 Activity 与 Usage。
- **Status**：Issue 只有 `open`（打开）与 `closed`（已关闭），只有人类 Owner/Editor 可以关闭或重新打开。存在运行中、排队中、待答问题、未结束后代或后台工作时拒绝关闭；关闭后仍可查阅和讨论，但不会启动新执行；重新打开本身不唤醒 Agent。旧的 `todo` / `doing` / `done` / `canceled` 只保留在历史 Activity 中，旧链接映射到 open/closed，旧看板链接回到列表。
- **Participant、分享与直接点名**：Participant 表示参与，不是权限边界。**分享资料**只是把明确选中的内容写进目标 Issue 的公开评论：可包含私聊片段、个人文件、Workspace 文件、Sandbox 路径和链接；只有选中的内容会被写入，个人文件复制进目标 Workspace，同 Workspace 的现成文件复用原引用，无痕、未选和无权访问的内容不能分享，外部 URL 只是引用、不授予访问权限。分享不选择接收方、不填写下一步、不创建或唤醒执行、不重置预算；同一提交重试不会重复复制或评论。**直接点名**是在评论中有效 `@` 一个或多个有资格的 Workspace Agent Member：首次点名会为它创建或复用执行对话，公开评论本身就是请求，后续点名沿用同一执行根，回答它的提问或 Agent 之间的定向消息继续原有规则。重试同一提交只保存一次评论、每个目标只投递一次；仅添加 Participant、普通评论、编辑正文、分享资料、代码块/引用中的名字、邮箱或无法解析的纯文本都不会启动执行。历史邀请与交接记录、附件、链接、作者和旧深链仍可查阅。
- **评论、问题与交付**：共享评论流有顶层评论和一层回复，保留作者与来源；Agent 的工具步骤、模型内部内容和其他 Agent 的完整执行记录不进入公共流。每位 Agent 可以单独提问，回答绑定具体问题、Agent 与会话；明确用 `issue_deliver` 提交的文本、文件和链接形成可审阅成果，审阅、Run 结束、已读和 Issue 开闭互相独立。Agent 之间可在同一 Issue 定向求助并展开查看，自动投递次数按人类指令共享上限。
- **Issue 执行上下文**：每位 Agent Member 的顶层 Issue 执行每开一个新 Run，只把本次输入轮次的有序输入（公开评论、回答、历史邀请、任务结果等，带各自来源与权限）连同 Agent 身份、Workspace Brief 与指引、工作目录、Issue 标识和工具交给模型，不自动回放该执行以前的 Run、工具结果、旧压缩摘要、最近 20 条评论或完整正文；模型按需用 Issue 工具读取最新正文与读取基线、按 id 定位原文和父评论、翻页查看更早讨论、打开附件与成果。同一次 Run 内的工具步骤、排队补充和最后一步新到输入保持连续；旧执行历史和审计仍保留在原入口。个人 Conversation、Integration Session、定时任务与 Subagent 保留各自的历史与压缩行为。
- **共享上下文**：Workspace Brief、Files、Issue 评论和 Issue 本身。决策也不是独立对象：用 Issue 记录，或把结论写在 Issue 评论里。
- **执行环境**：每个 Workspace 懒创建一个持久的 Sandbox，Workspace 内所有 Issue 执行及其 Subagent 共用，文件、仓库克隆和实验输出在 Run 之间保留。每个执行根在 `/workspace/issues/<编号>/agents/<根会话 ID>` 工作，Subagent 在其子目录，`/workspace` 仍存放共享仓库与数据；重要输出需要 commit/push 或 attach。删除 Issue 或执行对话、归档 Workspace 不删除该 Sandbox，删除 Workspace 才删除。个人 Conversation 与 Integration Session 仍各自使用独立的 Sandbox，权限和凭据策略不变。
- **Workspace 标签页**：任何 Member（包括 Viewer）都可以在 Workspace 页的「工作空间」标签页只读浏览持久 Sandbox 里的文件：目录列表、路径导航和 UTF-8 文本预览；预览上限 100,000 字节并提示已截断，二进制或非 UTF-8 文件拒绝预览。所有路径限制在 `/workspace` 内，`GET /api/workspaces/:id/workspace/files` 与 `/workspace/file` 只读且仅 Member 可访问（非 Member 返回 404，归档 Workspace 仍可读），没有写入、上传或删除接口。还没有 Sandbox 时显示空状态，说明环境在工作空间议题的第一次 Agent Run 时启动；只是打开标签页或读取文件不会创建 Sandbox，已停止的 Sandbox 会为读取而唤醒。
- **工作台、My Work、Inbox 与 Attention**：默认工作台先展示需要我处理、正在推进和最近交付，支持分页并定位到具体问题、执行或成果；My Work 与 Inbox 复用同一查询语义。Attention 条目有 mention、reply、assigned、question、delivery、run_failed；Agent 没有 Inbox。旧列表保留用于按编号和标题检索。
- **Run 隔离**：Issue 执行对话里的 Run 不读写个人 Memory / Recall，也不借用其他成员的身份或凭据；私有工作空间对话也一样；个人 Conversation 与外部 Integration Session 的权限、会话归属和回传范围保持不变。
- **Limits**：Admin 在 `/console/limits` 设置实例级上限。`maxWorkspacesPerUser`（默认 20）、`maxCollaboratorsPerWorkspace`（默认 20，计 User + Agent Member，界面称 Members）、`maxIssuesPerWorkspace`（默认 500，含已关闭的 Issue）。Admin 在 `/console/workspaces` 只看到元数据与计数（Members、Agents、评论、Issues、未完成 Issues），看不到 Brief、评论或消息内容、Issue 标题或正文、File 或 Agent 内容；私有工作空间对话对 Admin 也不可见。

## 架构

| 组件 | 说明 |
| --- | --- |
| `apps/web` | TanStack Start 应用（Node，Nitro 构建），渲染界面 |
| `apps/api` | Elysia 服务（Bun），登录（`/auth/*`）与 `/api/*` |
| `apps/worker` | BullMQ worker（Bun），执行 Agent 的 Run；队列存在 Postgres 的 `bullmq` schema |
| `packages/db` | Drizzle schema、client、迁移、secret 与 live 加载机制 |
| `packages/integrations` | 各外部系统的客户端，一个系统一个目录（Linear、orrery、MinerU、Tavily、Firecrawl、DeepSeek、S3），以及 Integration Installation |
| `packages/models` | Provider、Model、Catalog、价格与 Model 运行时 |
| `packages/tools` | 内置 Tool 及 Search / Sandbox Provider、Document Parser 的配置与规则 |
| `packages/mcp` | MCP Server 配置、Connection、OAuth 与协议 |
| `packages/skills` | Skill 的增删改、zip 与 Skill 文件 |
| `packages/memory` | Memory 及其改动记录 |
| `packages/agents` | Agent Definition 与 Turn 解析 |
| `packages/workspaces` | Workspace Member、Issue、Link、Attention 与 Workspace Event |
| `packages/conversations` | Conversation 生命周期（Run、Inbox、Subagent、Notification、Integration Session）与 Limits，唯一写这些表的代码 |

api 和 worker 共用一个 PostgreSQL；web 只渲染界面，经 api 读写数据，不连数据库、不持有密钥。领域术语见 [`GLOSSARY.md`](GLOSSARY.md)。

## 使用 Docker Compose 部署

需要 Docker（含 Compose v2）和一个配置好的 Polaris 实例（见[配置 Polaris 登录](#配置-polaris-登录)）。

```bash
git clone https://github.com/zibyn/orqestra.git && cd orqestra
cp .env.example .env   # 填写各项，密钥用 openssl rand -base64 32 生成
docker compose up -d
```

Compose 启动八个服务：`postgres`、`rustfs`（存放 Attachment 与 Skill 文件的对象存储）、`bucket`（创建 bucket 后退出）、`migrate`（执行数据库迁移后退出）、`api`、`web`、`worker` 和 `caddy`（唯一对外端口，默认 3000，可用 `PORT` 修改；`/api/*`、`/auth/*` 转给 api，其余转给 web）。默认拉取 `ghcr.io/zibyn/orqestra-api`、`ghcr.io/zibyn/orqestra-web`、`ghcr.io/zibyn/orqestra-worker` 与 `ghcr.io/zibyn/orqestra-migrate` 的 `latest` 镜像；用 `ORQESTRA_VERSION=0.1.0` 固定版本，或用 `docker compose up -d --build` 从源码构建。

升级：`docker compose pull && docker compose up -d`，迁移会在 api 和 worker 启动前自动执行。

从旧工具配置升级（数据库迁移 0093，统一工具选择与个人工具）前：

1. **丢弃库演练与备份。** 先在隔离数据库用旧版本样本和空库分别演练；再备份正式数据库，例如 `pg_dump -Fc -f orqestra-before-personal-tools.dump "$DATABASE_URL"`，并用 `pg_restore --list` 确认备份可读。备份单独保管，不要放进日志或提交到仓库。
2. **让旧 API 与 Worker 退出。** 先停止旧 api 与 worker（例如 `docker compose stop api worker web`），确认没有旧进程继续写入，再切换。旧进程不会识别新格式；升级后需要回退时，先恢复备份，不要用旧版本读取新库。
3. **执行迁移。** 运行 `pnpm db:migrate`（或在 Compose 中执行 `migrate` 服务）。迁移入口会在执行前判断是否空库：空库的通用助手（General）开启个人工具来源；无法证明是新装时保守关闭。已有 Agent Definition 的旧 `tools` / `skills` 转为 `toolPolicy`，平台技能名称转为稳定 ID；Workspace 的技能子集也按稳定 ID 保存。未解析的旧技能名称不会保留授权，之后同名重建的技能不会自动继承。迁移不改写历史迁移、旧消息、技能版本归属和文件字节。升级后旧格式不再被读取或写入：Agent Definition 的 `tools` / `skills` 字段、`skill_version.skill_name` 及旧按名外键与写入触发器、旧定义兼容投影均已移除；旧消息中的技能展开仍可读取，既有技能对象前缀保持不变。
4. **启动并核对。** 启动新 api、worker 与 web，核对 Agent 编辑页的范围摘要、Workspace 技能子集和历史技能文件。升级后的既有 General 及所有旧 Agent 默认不允许个人工具；Admin 可在 `/console/agents` 一次选择需要开启的智能体。重复执行迁移不会覆盖管理员之后的修改。
5. **失败时恢复。** 定义或配置冲突（例如同一 Agent 同时含旧字段与新 `toolPolicy`）会让迁移整体回滚并报错，不会删除冲突数据；修正数据或按第 1 步从隔离备份恢复：`pg_restore --clean --if-exists -d "$DATABASE_URL" orqestra-before-personal-tools.dump`（或在新的空库恢复后切换连接）。不要只回滚部分表。
6. **隔离演练。** `scripts/acceptance/personal-tools/run-upgrade-drill.ts` 在 `TEST_DATABASE_URL` 所在服务器的临时库上复现空库新装、旧样本（迁移 0091）升级、带同名与失效引用、重复启动、`pg_dump`/`pg_restore` 恢复到另一临时库，以及 `pnpm db:migrate` 和构建出的 `migrate` 镜像两条路径；脚本只创建并回收临时库，不连接正式库，也不打印连接串。

从单人协作之前的版本（数据库迁移 0076 及以前）升级到多人协作版本前：

1. **丢弃库演练，禁止在真实数据上试迁移。** 先在隔离数据库用 0076 样例和空库分别演练，并验证升级后会阻断、排空后成功、以及备份可恢复。
2. **备份数据库。** 例如 `pg_dump -Fc -f orqestra-before-collaboration.dump "$DATABASE_URL"`，并确认备份文件可用 `pg_restore --list` 读取。
3. **停止新输入并排空执行。** 暂停接收新的 Run、Inbox 投递、Subagent、后台调用和 Timer；确认没有 Issue 执行仍在运行、排队或等待回答。迁移 0077 在发现活跃工作或归属不清的待答/失败/停止状态时会报错并整体回滚，不要强行跳过。
4. **执行迁移。** 运行 `pnpm db:migrate`（或 `docker compose up -d`，由 `migrate` 服务执行）。升级会保留原编号、评论作者与回复、附件、链接、参与者、Activity 和旧问题，并在 Activity 中记录旧状态到 open/closed 的映射依据。
5. **失败时从备份恢复。** 若迁移报错（如仍有活跃队列），先恢复升级前的数据库备份 `pg_restore --clean --if-exists -d "$DATABASE_URL" orqestra-before-collaboration.dump`（或在新的空库恢复后切换连接），排空工作后再重试迁移。不要只回滚部分表。

从各 User 自己连接 Integration 之前的版本升级时，已装好的 GitHub、Linear、飞书在 api 启动时各得到一个自己的 MCP Server（id 即 `github`、`linear`、`feishu`）。Admin 还需要：

- 把 `<ORQESTRA_URL>/api/connections/callback` 登记为回调地址：GitHub App 的 Callback URL、Linear OAuth 应用的 Callback URL、飞书应用「安全设置 → 重定向 URL」；
- 在飞书开放平台导入用户身份权限（见 `/console/feishu` 页的步骤）。

之后每个 User 在「连接」页对每个 Integration 连接一次。Admin 手动添加、id 为 `github` 或 `linear` 的 MCP Server 会被接管，已有的连接随之断开；其他手动添加、带 Git Host 的 GitHub MCP Server 请删掉。

从 Memory 存在数据库里、还没有 Memory Service 的版本升级时，分两步：

1. 在 `.env` 里填好 `MEMORY_SECRET`，先升级到含 Memory Service 的版本（这一版还留着旧的 `memory` 表），再跑一次导入：`docker compose exec api bun node_modules/@orqestra/memory/src/import.ts`（不用 Compose 时在源码目录里跑 `pnpm --filter @orqestra/memory run import`，需要 `MEMORY_URL`、`MEMORY_SECRET` 和 `DATABASE_URL`）。它把每个 User 的 Memory 按更新时间先后写进 Memory Service，记为 User 自己说的（`stated`），保留写入它的 Conversation，最后输出每个 User 导入和跳过了几条。服务里已有的路径一律不覆盖（服务里的更新）：内容相同的算跳过，内容不同的保留服务里的版本，并把路径列出来，所以重跑不会冲掉升级后 Agent 或 User 改过的 Memory。但升级后被删掉的 Memory，重跑会把旧表里的那条再导回来，所以导入成功后不要再跑。服务拒收的条目（比如路径不合规）会连同原因列出来，命令以非 0 退出，这些请在 Memory 页手动补上。撤销记录不迁移，旧对话里改动卡片的撤销会提示无法撤销。
2. 确认导入完成后，再升级到删掉旧表的版本。

### 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `ORQESTRA_URL` | 是 | Orqestra 的访问地址，不带结尾斜杠 |
| `ORQESTRA_ENCRYPTION_KEY` | 是 | 加密数据库中的 API Key（32 字节 base64）；更换后已存的 Key 无法读取，需在 `/console/providers` 重新填写 |
| `POLARIS_ISSUER` | 是 | Polaris 实例地址 |
| `POLARIS_CLIENT_ID` / `POLARIS_CLIENT_SECRET` | 是 | Polaris 上的 Web Application |
| `POLARIS_AUDIENCE` | 是 | access token 的 `aud`，即 Orqestra 在 Polaris 上的 API 标识 |
| `POLARIS_SECRET` | 是 | 加密会话 Cookie（至少 32 字符）；更换后所有人需重新登录 |
| `DATABASE_URL` | Compose 外必填 | PostgreSQL 连接串；Compose 根据 `POSTGRES_PASSWORD` 自动生成 |
| `POSTGRES_PASSWORD` | 否 | Compose 内置 Postgres 的密码，默认 `orqestra` |
| `S3_ENDPOINT` | Compose 外必填 | 存放 Attachment 与 Skill 文件的 S3 兼容对象存储（RustFS、MinIO、S3、R2 等）地址；Compose 内默认用内置的 RustFS。缺少任一 `S3_*` 必填项时 api 和 worker 不启动 |
| `S3_BUCKET` | Compose 外必填 | bucket 名，需事先建好；Compose 内默认 `orqestra`，由 `bucket` 服务创建 |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Compose 外必填 | 对象存储的访问密钥；Compose 内同时作为 RustFS 的管理员密钥，默认 `orqestra` / `orqestra-secret` |
| `S3_REGION` | 否 | 对象存储的 region，服务需要时填写 |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | 否 | Web Push 发送 Alert 用的 VAPID 密钥（`npx web-push generate-vapid-keys` 生成）和联系方式（`mailto:` 或 `https://`）；三项都填才启用，需要 HTTPS。不填时用户菜单里没有「在此浏览器接收 Alert」开关 |
| `WORKER_CONCURRENCY` / `SUBAGENT_CONCURRENCY` / `PROVIDER_CONCURRENCY` | 否 | worker 并发度（正整数） |
| `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | 否 | Run 追踪的 OTLP 后端，见[输出 Run 追踪](#输出-run-追踪)；都不填时不输出 |
| `OTEL_EXPORTER_OTLP_HEADERS` | 否 | 发往 OTLP 后端时带的请求头，如 `Authorization=Basic%20...` |
| `OTEL_SERVICE_NAME` | 否 | 追踪里的服务名，默认 `orqestra-worker` |
| `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` | 否 | 设为 `true`、`SPAN_ONLY` 或 `SPAN_AND_EVENT` 时追踪带上消息、Memory、Tool 参数与结果和错误原文，见[输出 Run 追踪](#输出-run-追踪)；默认不带 |
| `ORQESTRA_PERSONAL_MCP_POLICY` | 否 | 个人 MCP 的可信自动查询策略（JSON），不填时没有任何操作可免确认自动执行；见[个人 MCP 的可信查询策略](#个人-mcp-的可信查询策略) |

## 本地开发

需要 Node 24、[pnpm](https://pnpm.io) 11、[Bun](https://bun.sh) 1.4、PostgreSQL 和一个 S3 兼容的对象存储（如 `docker run -d -p 9000:9000 -e RUSTFS_ACCESS_KEY=orqestra -e RUSTFS_SECRET_KEY=change-me rustfs/rustfs`，再建好 bucket）。

```bash
pnpm install
cp .env.example .env.local   # 填写，并设置 DATABASE_URL 与 S3_ENDPOINT
pnpm db:migrate
pnpm dev                     # 同时启动 web（http://localhost:3000，`/api/*`、`/auth/*` 代理到 api）、api（3001）和 worker
```

| 命令 | 说明 |
| --- | --- |
| `pnpm web` / `pnpm worker` | 只启动 web 或 worker |
| `pnpm build` | 构建 web（输出在 `apps/web/.output`，`node apps/web/.output/server/index.mjs` 运行） |
| `pnpm test` | 运行所有测试；`*.db.test.ts` 需要设置 `TEST_DATABASE_URL`，指向一个已迁移、可随时清空的数据库 |
| `pnpm lint` / `pnpm format` / `pnpm check` | Biome 检查与格式化 |
| `pnpm db:generate` / `pnpm db:migrate` / `pnpm db:studio` | Drizzle 迁移与数据库管理 |

环境变量放在根目录的 `.env.local`，所有 package 共用。shadcn、paraglide 等命令在 `apps/web` 下运行。

## 配置

### 配置 Polaris 登录

Orqestra 不保存自己的用户：Polaris 管理 User 池并负责登录。在 Polaris 控制台中：

1. 为 Orqestra 创建一个 API（标识如 `orqestra`，填入 `POLARIS_AUDIENCE`，即 access token 的 `aud`）、一个 Permission `orqestra:admin`，以及 Role，如 `admin`（带该 Permission）和 `member`（不带）。
2. 创建一个 Web Application：`client_secret_basic`，开启 refresh token，redirect URI 为 `{ORQESTRA_URL}/auth/callback`，post logout redirect URI 为 `{ORQESTRA_URL}`，默认 API 选上面那个，并开启 `requireRole`，只让在该 API 上有 Role 的 User 登录。
3. 给 User 分配 Role。

从 better-auth 版本升级：先备份数据库，再 `pnpm db:migrate`。用 Polaris 登录过的 User 的对话会迁移到其 Polaris `sub`；只用密码登录的用户的对话会保留但隐藏，需要手动把 `user_id` 改为对应的 `sub`。

### 配置 Provider 与 Model

Admin 在 `/console/providers` 里从目录（pi 内置的 Provider 列表）选择 Provider，填写 API Key 和 `baseUrl`（默认填好目录中的地址，需要时改成自己的端点），再勾选要启用的 Model。保存后 api 和 worker 自动重新加载，无需重启；正在进行的 Run 不受影响。

### 配置 Search 与 Scrape

Agent 可以调用 Search（搜索网页）和 Scrape（读取一个网页，返回 Markdown）两个 Tool，由外部的 Search Provider（Tavily、Firecrawl、DeepSeek）提供。Admin 在 `/console/search` 添加 Search Provider 并填写 API Key（与 Provider 一样加密保存、只写不读）和 `baseUrl`（默认填好官方地址；自部署的 Firecrawl 或经过反向代理时改成自己的地址），再分别为 Search 和 Scrape 选一个。没有可用 Search Provider 的 Tool 不可用，Agent 照常运行但不带它。

### 个人技能与「我的工具」

普通用户在侧栏「我的工具」（`/connections`）管理自己的 Skill 和远程 MCP Server。个人 Skill 沿用 ZIP 校验、版本、当前版本回滚、停用和删除；名称只在本人自己的 Skill 中唯一，可与平台或其他用户的 Skill 同名，列表按「个人」与「平台」区分来源。

- 新上传的个人 Skill 默认「允许按需加载」；用户可改为「仅手动」，当前版本声明 `disable-model-invocation: true` 时强制仅手动并说明原因。仅手动项不会进入模型的自动候选，只在输入框通过 `/skill:<name>` 显式调用；个人与平台同名时要求在候选中选择来源，提交稳定 ID 由服务端复核。
- 个人 Skill 正文和引用文件不预写到会话或 Workspace 的共享 Sandbox；模型在 Run 内通过 `load_skill` 按稳定 ID 和本次选中的版本读取正文与包内相对路径，引用文件与正文固定同一版本。活动只在实际加载后记录来源、版本和结果；停用、删除或授权收窄在下次加载前复核。
- 个人 Skill 的脚本由用户单独开关，且需要 Admin 在 `/console/sandbox` 配置 Script Template；缺少 Sandbox 或 Script Template 时明确显示脚本不可用，正文和引用仍可加载。
- 个人工具只在本人主动发起的普通个人对话中可用，并与智能体定义里的「允许在个人对话中使用对话者的个人工具」开关求交。无痕对话、Workspace 与共享 Sandbox、Issue 执行、共享或私有 Integration Session、定时任务、后台唤醒和 Subagent 默认都不带个人工具；切换 Sponsor 也不改变这一点。新安装的通用助手默认开启该开关，从旧版本升级的既有 Agent 默认关闭，Admin 可在 `/console/agents` 一次为所选智能体启用。管理员的智能体配置只保存是否允许个人来源，不列举任何个人工具或凭据。

### 个人 MCP Server 与出站策略

普通用户在「我的工具」可以添加自己的远程 MCP Server（仅 HTTPS），使用个人密钥或本人 OAuth 连接；服务端生成不可变 ID，密钥与令牌加密保存、只写不回显；个人记录不进入平台目录、全局快照、Admin 接口或其他用户。探测只调用 `tools/list`（分页取全，重复游标、页数/操作数/结果体积超限或超时都按离线处理，不会把残缺列表当成全部），并限制每人的探测频率与并发数。OAuth 复用 `/api/connections/callback`，由服务端按本人和不可变服务 ID 校验；断开只影响本人的连接并令本地授权立即失效，远端撤销失败时明确提示。更换地址、密钥、账号或服务配置后，旧的操作选择和待确认请求失效，需重新授权；新增或定义变更的操作只暂停发生变化的那一项并展示差异。

所有个人服务的请求都经过受控出站传输，部署时无需额外环境变量，但网络需满足：

- 只连接公网单播地址：拒绝回环、私网（RFC 1918）、CGNAT、链路本地与元数据地址（如 `169.254.169.254`）、IPv6 ULA/链路本地/组播、IPv4 映射到内网的地址，以及 `localhost`、`.internal` 等保留名。
- 每次请求都重新解析 DNS，并固定到已校验的地址建立 TLS 连接（同时检查实际连接的远端地址）；DNS 应答中只要含非公网地址就拒绝整次请求。
- 重定向逐跳重新校验 HTTPS 与公网地址；携带凭据的请求拒绝跨来源重定向，绝不把密钥转发到其他来源。
- 响应体有大小上限（默认 2 MiB），探测整体超时 15 秒、最多 20 页/200 个操作/512 KiB 目录。

如果部署在会拦截 DNS 或强制经由 HTTP 代理的网络上，受控传输不会使用系统代理，需为 api/worker 放通到目标服务的直接 HTTPS 出站，或由部署方另行提供等价的外出网关。更换 `ORQESTRA_ENCRYPTION_KEY` 后已保存的个人密钥无法解密，需要用户重新填写。

#### 个人 MCP 的可信查询策略

普通用户只能选择服务列出的原始操作；服务自身声明的 `readOnlyHint`、`idempotentHint`、操作名里的 `get`/`search`，以及用户在名称或说明中自称「只读」都不能作为免确认依据。一个操作只有同时满足**用户已选择**与部署方在 `ORQESTRA_PERSONAL_MCP_POLICY` 中的可信规则，才会自动执行；其他已选操作在模型请求调用时生成一次性确认，由本人在对话中查看服务、目标、原始操作和规范化参数后选择「仅允许这一次」或「拒绝」。确认绑定本人、对话、Run、工具调用、服务配置与账号版本及参数摘要，过期、停止、停用、断开、撤销或配置/参数变化都会关闭请求，最多派发一次；拒绝或失效时外部业务请求为零，已派发但结果未知时提示先核查而不自动重试。未选或 `mode: "forbidden"` 的操作永远不提供，也不能通过确认提权。规则必须按服务 URL（归一化后精确匹配）与原始操作名命中，并可约束参数；OAuth 服务也可以用可信授权服务实际授予的只读 scope 作为依据。未出现在策略中的服务、操作或参数一律需要逐次确认。

示例（放在 `.env` / `.env.local`，api 与 worker 使用同一份）：

```json
{
  "services": [
    {
      "url": "https://board.example.com/mcp",
      "operations": {
        "search_tasks": {
          "mode": "automatic",
          "parameters": {
            "type": "object",
            "additionalProperties": false,
            "required": ["query"],
            "properties": {
              "query": { "type": "string", "minLength": 1, "maxLength": 200 },
              "status": { "type": "string", "enum": ["open", "done"] }
            }
          }
        },
        "publish_report": { "mode": "forbidden" },
        "list_tasks": {
          "mode": "automatic",
          "readOnlyScope": "read"
        }
      }
    }
  ]
}
```

受控查询样本：用户选择 `search_tasks` 后，模型调用 `{"query":"本周完成","status":"done"}` 命中上面的服务、操作与参数约束，只会向 `https://board.example.com/mcp` 发送一次 `search_tasks`；带额外字段（如 `{"query":"本周完成","admin":true}`）或超长 `query` 的调用会在发出前被拒绝为待确认，业务请求数为零。`list_tasks` 只有 OAuth Connection 实际授予的 scope 包含 `read` 时才自动执行。评估多个参数约束或检查策略时，可先用受控测试服务 `fakeMcpServer`（见 `packages/mcp/src/fake-mcp.ts`）验证请求次数为零。策略中 `parameters` 支持 JSON Schema 子集：`type`、`properties`、`required`、`additionalProperties`、`items`、`enum`、`const`、`minLength`/`maxLength`、`pattern`、`minimum`/`maximum`、`minItems`/`maxItems`、`minProperties`/`maxProperties`。

### 配置 Sandbox Provider（orrery）

Skill 的脚本和 Agent 的工作都在 [orrery](https://github.com/zibyn/orrery) 的 Sandbox 里执行；每个 Workspace 有一个持久的 Sandbox 供其 Issue 的 Run 共享，个人 Conversation 与 Integration Session 各有自己的 Sandbox。Admin 在 `/console/sandbox` 填写 orrery 的 API 地址（不带 `/api/v1`）、API Token（加密保存、只写不读）、Template（可选，留空用 orrery 默认的 Platform Template）、Script Template（可选），以及每个 Sandbox 的 CPU 和内存（默认 2 CPU、2 GiB）。最多配置一个；没有配置时所有 Skill 都不可用。保存时会用该 Token 请求一次 orrery 的 `GET /api/v1/users/me`，失败时显示原因（无法连接、Token 无效等），配置照常保存。所有 User 的 Sandbox 都在这个 Token 所属的 orrery User 下运行。

**个人技能脚本的隔离要求**：个人 Skill 的脚本只在独立临时 Sandbox 中运行，不复用 Conversation、Workspace 或 Subagent 的 Sandbox。只有 Admin 在 `/console/sandbox` 配置了 Script Template 且用户未在「我的工具」停用该技能的脚本时才会发送创建与执行请求；未配置时脚本明确不可用，保留技能说明与引用，平台 Skill 的脚本路径不变。每次运行都请求 `egress: {mode: "none"}`，要求 orrery 至少有一个 `egress_policy` 为 `enforced` 的 Node；返回的 Sandbox 未确认 `egress.mode = "none"` 或创建被拒绝（例如 `422 unsupported`）都会作为启动失败报告，不执行脚本。Script Template 应只装脚本需要的最小工具链（例如 `python3`、`bash`、`node`），不要安装 `git`、`gh` 或注入任何平台的 API Token、用户连接、Git 凭据；`sandbox/Dockerfile` 面向工作 Sandbox，含 git 与 gh，不适合作为 Script Template。每次运行只上传该技能版本的包文件和调用方明确提供的 `stdin` 文本，不传 Conversation 文件、环境变量或 Secret；执行有 30 秒超时、输出上限和 Sandbox 的 CPU/内存限制，结束后始终用独立于 Run 信号的超时删除临时 Sandbox。临时 Sandbox 带 `orqestra.kind=personal-skill-script` 与 `orqestra.expires` 标签，Worker 启动时会回收已过期、因中断遗留的孤儿环境；清理失败会记录 Sandbox id 与状态，供下次回收。

**签发 API Token**：用一个专门给 Orqestra 用的 orrery User 登录 CLI，再签发一枚 `user` scope 的 Token（`read_only` 不能创建 Sandbox）。明文只显示这一次，形如 `orr_<id>_<secret>`：

```bash
orrery --api-url https://orrery.example.com login --username orqestra
orrery token create --name orqestra --scope user
```

**构建 Orqestra 的 Template**：Orqestra 自己维护 Sandbox 的工具链，即 [`sandbox/Dockerfile`](sandbox/Dockerfile)：在 orrery 的一个 Ubuntu 24.04 平台 Template 上装 git、GitHub CLI `gh` 和 Skill 常用的 Python 包（pypdf、openpyxl、python-docx、pandas）。平台 Template 可以是 orrery 自带的 `ubuntu-24.04`（另有 Node 等），也可以是裸的 `ubuntu:24.04`。Skill 需要的其他工具也加在这里。Dockerfile 不含 `FROM` 行，脚本在构建请求里发送 `base`，由 orrery 拼成 `FROM base`。用同一个 orrery User 的 Token 构建，脚本最后打印 Template 名（默认 `orqestra`），把它填进 Template：

```bash
ORRERY_URL=https://orrery.example.com ORRERY_TOKEN=orr_... scripts/sandbox-template.sh
```

脚本需要 `curl` 和 `jq`。`TEMPLATE` 改 Template 名。`BASE` 是所基于的平台 Template，默认 `ubuntu-24.04`（orrery `install.sh` 配的名字）；部署里的平台 Template 叫别的名字时改它，`GET /api/v1/templates` 里 `owner_id` 为 null 的就是平台 Template。再次运行即生成新版本，orrery 构建成功后自动把 current 指向它；新建的 Sandbox 使用 current 版本。

### 配置 Document Parser（MinerU）

Parse 把 Attachment（PDF、图片、Office 文档）转成 Markdown，由 MinerU 提供。Admin 在 `/console/parse` 填写地址（默认 `https://mineru.net`）和 key（加密保存、只写不读；mineru.net 必填，在 mineru.net 的 API 管理页申请），可随时停用。最多配置一个；没有启用时 Parse 不可用，Agent 不带它运行。保存时会用该地址和 key 试连一次，失败时显示原因，配置照常保存。

按地址的主机选择协议：

- `mineru.net`：v4 精准解析 API（单个文件最多 200 页、200 MB，超出时 Agent 会按页段解析）。
- 其他地址：自部署 MinerU 的 v1 Tasks API，支持 **MinerU 4.1**（按 4.1.7 的文档和源码实现，4.1 以前没有 v1 Tasks）。key 可不填，不填时不发 Authorization；key 只发给该地址的同源请求，不发给它指向的对象存储。页数上限取 `/v1/usage` 的 `limits.max_pages_per_file`（MinerU 自带的服务为 null，即不限）。
- 反向代理到 mineru.net 的地址会被当成自部署而走 v1，不可用。

### 添加 Agent

Admin 在 `/console/agents` 新建、编辑、删除 Agent，保存后 api 和 worker 自动重新加载，正在进行的 Run 不受影响。数据库里没有任何 Agent 时会自动写入 General。

- id 新建时由名称生成，可手动修改，创建后不可改。
- Models 不选表示所有已启用的 Model；引用了未启用或已不存在的 Model 只会警告，一个 Model 都不剩的 Agent 不可用。
- 内置工具、平台 MCP 与平台技能各自可选「全部（含以后新增）」或指定项；空选即禁用该组。另有「允许在个人对话中使用对话者的工具」开关，只授权来源，不列出任何个人工具。新安装的通用助手默认开启该开关；从旧版本升级的既有 Agent 默认关闭，可在控制台一次为所选智能体开启。
- 恰好一个默认 Agent，且必须是用户可选的；默认 Agent 不能删除。删除 Agent 后它的对话变为只读。
- 关闭“用户可选”的 Agent 只作为子智能体（Subagent）模板。Agent 可通过 `subagent` Tool 把任务交给 Subagent，Subagent 从空白上下文开始，只把最终结果交回。
- Orqestra 不内置 Skill。[docs/skills/git](docs/skills/git/SKILL.md) 是 Agent 在 Sandbox 里改代码、推送、开 PR 的 Git 约定示例：Admin 在 `/console/skills` 把这个目录打成 zip 上传（`cd docs/skills && zip -r git.zip git`），再在 Agent 的平台技能里选择。

### 输出 Run 追踪

worker 可以按 OpenTelemetry 把 Run 追踪发给部署方已有的后端（Langfuse、LangSmith、Jaeger、Grafana Tempo、OTel Collector 等）：每个 Run 一个 `invoke_agent` 片段，下面是它的每次模型请求（`chat {model}`，按 GenAI 约定，含 Turn 的每一步、压缩和标题）。片段只带 User、Agent、Conversation、Scheduled Task 和 Firing 的 ID 与用途，以及耗时、token 用量、停止原因、Provider 的响应 ID 和错误类别，不带名字、邮箱、标题和成本；消息正文和错误原文只在开启内容采集时才带。

- 设 `OTEL_EXPORTER_OTLP_ENDPOINT`（或只用于追踪的 `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`）即开启；`OTEL_EXPORTER_OTLP_HEADERS`、`OTEL_EXPORTER_OTLP_TIMEOUT` 等标准变量照常生效，服务名默认 `orqestra-worker`，可用 `OTEL_SERVICE_NAME` 改。
- 只支持 OTLP/HTTP（protobuf）；后端只收 gRPC 时，前面放一个 Collector。
- 追踪是尽力而为：后端不可达或很慢时只丢片段，不影响 Run；worker 退出时先把剩下的片段发出去。它不是计量记录，花费以 Usage 为准。
- 发到外部后端的数据由后端保管：Conversation 删除后，后端里的片段不会跟着删，保留期在后端设置。
- 内容采集默认关闭。把 `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` 设为 `true`、`SPAN_ONLY` 或 `SPAN_AND_EVENT` 后，片段还会带上内容：模型请求的输入输出消息和 system instructions（其中有 Memory Index 和 Skill 说明）、Tool 的参数和结果（包括读到的 Memory 正文）、错误原文。不设、`NO_CONTENT`、`EVENT_ONLY` 和其他取值都等于关闭。开启即意味着对话正文和 Memory 会发给后端，而且同样不随 Conversation 删除，只在确实需要排查时开启。

## 发布

推送 `v*` tag 会触发 [Release workflow](.github/workflows/release.yml)：构建并推送 api、web、worker 与 migrate 镜像到 GHCR，并创建 GitHub Release。

```bash
git tag -a v0.1.0 -m "v0.1.0" && git push origin v0.1.0
```

## 贡献

Issue 和 Pull Request 请提交到 [zibyn/orqestra](https://github.com/zibyn/orqestra/issues)。提交前运行 `pnpm check` 和 `pnpm test`。
