# Memory Service：设计

> 状态：accepted（2026-12-08）。代替未提交的 `docs/plans/memory-redesign.md`，那份文档里实测得到的结论收进了第 1 节。工单在 `.scratch/memory-service/`。

## 1. 为什么改

现在的 Memory 是 `packages/memory` 里的两张表（`memory`、`memory_change`），worker 自己定义工具，然后把 Index 拼进 system prompt。上一轮评估实测出以下问题（数据来自原型和对 dev 数据的只读回放）：

1. **一次写入会让这个 User 所有对话的缓存失效。** Index 按 `updated_at` 倒序放在 system prompt 里。另一个对话改一条 Memory，下一个 Run 能复用的请求前缀只剩约 10%（12 轮、约 32k 字符的历史，要重算约 7.2k token）。如果在对话里先放一条快照消息，之后只追加变更消息，复用率是 99–100%。
2. **500 条时 Index 只列得出 49 条。** 最稳定的长期偏好最先被挤掉（110 条里只列出 8 条）。只列"目录（条数）"约 119 token，所有条目都能找到。
3. **替换或删除前必须先读一次**，连全文就在 prompt 里的 Overview 也一样。拒绝时的错误文案把"别人改过"和"你没读过"混成了一句。
4. **`memory_grep` 用的是 Postgres 正则。** 在 Postgres 里 `\b` 是退格符，`C++` 会报错。10 条典型查询只命中 4 条。按空白拆词、要求全部命中，能命中 8 条；没有结果时退回到任一词命中并排序，能命中 9 条。
5. **Recall 匹配整串**，词序不同或者只出现在标题里都搜不到。
6. **Memory 页面的修改不加锁**，可能被同时进行的 Agent 写入悄悄覆盖。
7. **Tidying 靠搜索自己提示词的第一行来找上次运行的时间**，换了语言或改了提示词，起点就错了。

另外，Memory 的存储、检索、并发控制都写死在平台的表和工具里，别的宿主没法用，平台每次改 Memory 也都要跨三个包。

## 2. 目标与非目标

目标：
- Memory 成为一个**独立服务**。平台只通过接口对接，不再读写 Memory 的表。
- 检索使用 **grep**，作用在纯文本文件上，中文不需要分词。
- 一套明确的**更新策略**：在线写入、并发、撤销、过时处理、对话进行中的变更、后台整理。
- 解决第 1 节的问题 1–7。

非目标：
- 向量检索或语义检索。几百条的规模先用 grep，等探针显示召回不够时再考虑。
- 服务自己调用 LLM。整理仍是平台里的 Scheduled Task。
- 多副本部署、导出接口、`memory_move`。目前没人需要。

## 3. 同类项目（2026-12 调研）

- 大家都这么做：
  - Memory 是文件，带 frontmatter 和描述。Anthropic memory tool、Claude Code、Letta MemFS、basic-memory、OpenClaw 都是。
  - 由 Agent 在线调用工具写入。
  - prompt 里只放一个有上限的索引，正文按需读取。
  - 另有一个后台整理过程（Letta、OpenClaw 的 dreaming，LangMem 的 background 模式）。
- 做法不一样的地方：
  - 检索：Anthropic 不提供搜索。Letta 默认是 grep，semantic 是可选的。basic-memory、Mem0、Zep 用混合检索。
  - 过时信息：Agent 自己改或删（Anthropic、Letta）；LLM 判断是更新、删除还是作废（LangMem）；按时间作废（Zep）；只追加（Mem0，它在矛盾类测试里得分最低）。
  - 并发：只有 Letta 有文档（git worktree 加 merge）。
- 我们不一样的地方：
  - 多个对话会同时写同一个 User 的 Memory。
  - User 要能撤销每一次写入。
  - Subagent 和 Incognito 不能写。
  - prompt 缓存的代价已经实测过。调研到的项目都没有讨论缓存。

参考：platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool，docs.letta.com/letta-code/memfs，github.com/basicmachines-co/basic-memory，docs.mem0.ai/core-concepts/memory-operations/add，arxiv.org/abs/2501.13956，langchain-ai.github.io/langmem/concepts/conceptual_guide/。

## 4. 边界

| Memory Service（`services/memory`） | 平台（orqestra） |
|---|---|
| 存储、限额、路径规则 | 认证：签发每个 Run 的 token，决定 User、只读还是可写、来源对话 |
| 检索（git grep）、列目录、生成 Index 和折叠 | memory 开关（`memory_setting`）、Incognito、Subagent 只读 |
| 写入的并发控制（`seen` rev）、每个 User 的写入串行 | 什么时候、以什么形状把 Memory 放进上下文（缓存策略） |
| 历史、撤销、变更流 | 对话里的改动卡片和撤销按钮，Memory 页 |
| MCP 工具的定义和描述 | 固定的 Memory 说明（prompt 里的那一段） |
|  | Recall（对话数据归平台）、调度 Tidying |

服务不依赖任何 `@orqestra/*` 包。它的 `contract` 入口导出 token 签名、类型和工具名，平台通过这个入口依赖服务，反过来不行。等出现第二个宿主时，可以把 `services/memory` 原样拆成独立仓库，`contract` 发布成包。

## 5. 存储

```
$MEMORY_DATA_DIR/users/<userId>/        一个 git 仓库
  overview.md                            Memory Overview
  preferences/language.md                path = preferences/language
  projects/orqestra/deploy.md
```

- 一条 Memory 是 `<path>.md`。frontmatter 只有三个键，每个值占一行：

  ```
  ---
  description: 用户希望所有回复用中文
  source: stated
  confirmed: 2026-12-08
  ---
  Markdown 正文
  ```

  - `source` 取 `stated`（用户说的）、`confirmed`（用户确认过的推断）或 `inferred`（Agent 推断的）。
  - `confirmed` 是最近一次以 stated 或 confirmed 写入的日期。inferred 的条目没有这个键。
- 路径规则：
  - 由段组成，段之间用 `/` 分隔。每段不能为空，不能以 `.` 开头，不能含 `\0`、`\` 或换行。
  - 总长不超过 100 字符。
  - 不加 `.md` 后缀，服务自己加。
- 限额沿用现在的：每个 User 500 条，正文 4096 字节，描述 150 字符。
- **每次改动是一个 commit。**
  - commit message 是 `<write|edit|delete|undo> <path>`，trailer 是 `Conversation: <id>`（Agent 写入时有）和 `Actor: agent|user`。
  - commit sha 就是这次改动的 **change id**。
  - 仓库的 HEAD sha 就是这个 User 的 **rev**。空仓库的 rev 是 `"0"`。
- 每个 User 的写入在进程内用互斥锁串行。git 自己的 `index.lock` 作为第二道保险。
  - shortcut：只支持单副本。需要多副本时，按 User 哈希分片到各副本，或者换成可加锁的共享存储。
- 历史会保留删掉的内容（和现在 `memory_change` 保留 before 一样）。"全部删除"会删掉整个仓库。

## 6. 检索：git grep

不引入 ripgrep，因为 `git` 已经是必需依赖，而 `git grep` 的能力正好够用。

- `memory_search({ query?, under?, source?, confirmedBefore?, regex? })`：
  - 把 `query` 按空白拆成词，每个词做 `git grep -F -i -e <词>`（字面量，忽略大小写）。
  - 先用 `--all-match`，要求所有词都出现在同一个文件里。没有结果时退回到任一词命中，按命中的不同词数降序排，相同时按路径排。
  - `regex: true` 时整串交给 `git grep -P -i`。表达式写错时把 git 的错误原样返回给 Agent。
  - `under` 限定在某个目录内，`source` 和 `confirmedBefore` 按 frontmatter 过滤。只给过滤条件、不给 `query` 时，列出符合条件的全部条目。
  - 结果最多 50 条。每条带 path、描述、source、更新时间，以及正文里第一个命中行和它前后各一行。
- `memory_list({ under? })`：列出目录下的全部条目（path 加描述）。
- 搜索的范围包括路径、描述和正文，因为 frontmatter 就在文件里。

## 7. 更新策略

1. **在线写入**由 Agent 调工具完成。只写用户说过或确认过的内容；推断出来的写成 `source: inferred`，留给以后确认或删除。
2. **并发控制用 `seen` rev**：
   - Agent 见到 Memory 的每一个地方都带一个 rev，包括快照消息、变更消息、`memory_read`、`memory_search`、`memory_list` 的结果和每次写入的结果。
   - `memory_write` 和 `memory_delete` 带上 `seen`，也就是 Agent 看到这条 Memory 时的 rev。如果这条路径在 `(seen, HEAD]` 之间被改过，返回冲突，**冲突结果里直接附上当前内容和新的 rev**，Agent 可以直接重写，不用再读一次。
   - 没给 `seen` 时，路径已经存在就算冲突。
   - `seen` 是服务不认识的 rev 时，也返回冲突并附上当前内容。
   - `memory_edit` 是替换一处文本，要替换的那段必须恰好出现一次，本身已经能防止丢失更新，所以不需要 `seen`。
3. **撤销**按 change id 进行：
   - 只有当这条路径的当前内容等于那次 change 写下的内容（被删的就是不存在）时，才写回 change 之前的内容，并新增一个 `undo` commit。
   - 不满足时返回 `changed`。
   - 恢复后会超过 500 条时返回 `full`。
   - 已经撤销过的返回 `undone`，所以平台可以安全地重试。
4. **过时不自动过期。** `source` 和 `confirmed` 就是复核的依据：整理时用 `memory_search({ source: "inferred" })` 和 `memory_search({ confirmedBefore })` 找出需要复核的条目，再对照对话，确认、改写或删除。
5. **对话进行中的变更**：
   - 平台在 Run 开始（compaction 之后）、以及 Run 里每批新输入到达时，调一次 `GET /v1/changes?since=<rev>`。
   - 有变化时，在对话里追加一条变更消息（路径、类型、新描述，Overview 变了就附上全文），紧跟在这批新输入**之后**：新输入在它到达时已经存进数据库，变更消息要等到下一条回复保存前才存，放在输入后面，数据库里的顺序就和模型看到的上下文顺序一致，下一个 Run 从数据库读回的上下文和这次发给模型的相同，缓存前缀不变。
   - 对话的第一个 Run，或者快照被 compaction 截掉之后（哪怕后面的变更消息还留着：它只列出快照之后的变化，没有快照就看不懂），放一条快照消息。服务连不上或 10 秒内不应答时，这个 Run 不带 Memory 照常回答。
   - system prompt 只保留固定说明，所以它对所有 User 都一样，可以一直命中缓存。
6. **后台整理**仍然是平台的 Scheduled Task，所以每一步都发生在 User 看得见的对话里，也都能撤销。起点取 `previous_report` 里的 firedAt，不再搜索提示词。

## 8. 接口

### 认证

`Authorization: Bearer <JWT>`，HS256，密钥是服务和平台共享的 `MEMORY_SECRET`。claims 如下：

| claim | 含义 |
|---|---|
| `sub` | User id，符合 `^[A-Za-z0-9_-]{1,64}$` |
| `scope` | `read`（Subagent）、`write`（Agent）或 `manage`（Memory 页） |
| `conv` | 来源对话，`write` 时必填，写进 commit 的 trailer |
| `exp` | 过期时间。Run 用的 token 有效 2 小时，页面用的 5 分钟 |

`contract` 入口导出 `signToken`，平台用它签发 token。

### MCP（`POST /mcp`，streamable HTTP，无状态）

| 工具 | scope | 参数 |
|---|---|---|
| `memory_list` | read | `under?` |
| `memory_read` | read | `path` |
| `memory_search` | read | `query?`、`under?`、`source?`、`confirmedBefore?`、`regex?` |
| `memory_write` | write | `path`、`description`、`source`、`body`、`seen?` |
| `memory_edit` | write | `path`、`old`、`new` |
| `memory_delete` | write | `path`、`seen` |

- `tools/list` 按 scope 过滤，`read` 的 token 看不到写工具。工具名保持现在的写法，所以 web 的改动卡片和历史消息不需要改。
- 写工具的 `structuredContent` 形如 `{ change, rev, path, before?, after?, old?, new? }`。`before` 和 `after` 是 `{ description, source, body }`，键名和现在的 `details` 一致。
- 冲突时返回 `isError: true`，`structuredContent` 里是 `{ conflict: true, rev, current? }`。

### HTTP（`/v1`，给平台用）

| 方法和路径 | scope | 用途 |
|---|---|---|
| `GET /v1/index?budget=<tokens>` | read | `{ rev, overview?, entries? , dirs? }`。放得下就按路径排、每条一行（`entries`），放不下就折叠成首段目录加条数（`dirs`），根下的文件逐条列出 |
| `GET /v1/changes?since=<rev>` | read | `{ rev, changes: [{ path, kind, description? }], overview? }`。`since` 不认识时返回 410，平台改用快照 |
| `GET /v1/memories` | manage | 全部条目：path、描述、source、正文、更新时间、最后写它的对话 |
| `PUT /v1/memories/<path>` | manage | `{ description, body, source? }`，`Actor: user` |
| `DELETE /v1/memories/<path>` | manage | 删除一条 |
| `DELETE /v1/memories` | manage | 删除整个仓库 |
| `POST /v1/undo` | manage | `{ change }` → 204，或者 409 `{ error: "changed" \| "full" \| "undone" }`，或者 404 |
| `GET /healthz` | 无 | 存活检查 |

## 9. 平台侧

- `@orqestra/memory` 改成服务的客户端：
  - `memoryService({ url, secret, fetch? })` 提供两类对象：
    - `forRun({ userId, conversationId, readOnly })`：`tools()` 通过 MCP 列出工具并包成 AgentTool，`details` 取 `structuredContent`；`index(budget)`；`changes(since)`。
    - `forUser(userId)`：Memory 页的增删改和 undo。
  - `memory_setting` 和 `memoryOn` 留在这个包里，因为开关属于平台。
- `conversations`：
  - `RunConfig.memories` 换成 `forRun(...)` 的结果。
  - `undoMemory` 先从 toolResult 的 `details.change` 取出 change id，调服务撤销，成功后再把消息标为 undone。服务返回 `undone` 时也按成功处理，这样两步之间不需要事务。
- worker：
  - 一开始先沿用 system prompt 里的快照（只是数据改从服务取，排序改成按路径，超出预算时折叠）。
  - 之后改成快照消息加变更消息（第 7 节第 5 条）。
- 迁移分两次发版：
  - 第一次发版带上服务和导入命令，旧表不动。
  - 导入完成后，再在下一个版本删掉 `memory` 和 `memory_change` 两张表。
  - 旧对话里的撤销按钮没有 change id，会提示无法撤销。

## 10. 部署

- `Dockerfile` 新增 `memory` target：基于 `oven/bun:1.4-slim`，装 `git`。
- `docker-compose.yaml` 新增 `memory` 服务，挂一个 volume 到 `/data`。api 和 worker 拿到 `MEMORY_URL` 和 `MEMORY_SECRET`。
- CI 和发版的镜像矩阵加上 `memory`。
- 备份就是备份这个 volume；对单个 User 也可以 `git bundle`。

## 11. 仍未证实

- 在几百条的规模下，只用 grep 的召回是否够用。目前只有第 1 节第 4 条的 10 条查询可以参考，上线后要看 Agent 实际调用 `memory_search` 的情况。
- 模型对 user 角色里的变更消息，是否和对 system 里的 Index 一样听话。
- 服务端缓存的真实命中率。原型比较的是请求字节，不是服务端的命中统计。
