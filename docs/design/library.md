# 资料空间：设计

> 状态：草案（2026-12-09）。第 10 节记录已定的取舍。

## 1. 为什么改

现在文件只属于一个 Conversation。`attachment` 行跟着 Conversation 删除，对象存储里的文件也一起删掉。

- 表与约束在 `packages/db/src/schema.ts` 的 `attachment`，最初迁移是 `packages/db/drizzle/0017_attachment.sql`。
- 上传、改名、复制进 Sandbox 在 `packages/conversations/src/uploads.ts`。
- 删除 Conversation 时 `packages/conversations/src/index.ts` 用 `deleteObjects(store, [id + "/"])` 删掉整棵树的文件。
- 浏览器只能在消息里看到附件，`apps/api/src/files.ts` 只提供按 Conversation 和名字读取。

结果是三个缺口。用户找不到自己上传过的全部文件。Agent 产出的文件散落在各个对话。换一个对话使用同一个文件只能重新上传。

## 2. 目标与非目标

目标：

- 每个 User 有一个资料空间，列出自己上传的和 Agent 附加的全部文件，按时间倒序，可以搜索和筛选。
- 文件属于 User，不再随 Conversation 消失。
- 可以直接上传到资料空间，不必先建一个 Conversation。
- 可以把资料空间里的文件送进任意 Conversation。文件被复制进 Sandbox，Agent 看到的路径与今天相同。
- Incognito Conversation 里的文件永远不进入资料空间。

非目标：

- 浏览 Sandbox。只有 Agent 通过 `attach` 附加的文件进入资料空间，Sandbox 里的临时文件不进入。
- 文件版本、文件夹、标签、User 之间的分享。
- Agent 自己搜索资料空间。
- 服务端生成缩略图。第一版用原图放进 `<img>`。

## 3. 两种形状

| | A：资料空间是 Attachment 的视图 | B：File 是 User 拥有的实体 |
| --- | --- | --- |
| 数据库改动 | 无 | 新建 `library_file`，重塑 `attachment` |
| 文件随 Conversation 删除 | 是 | 否 |
| 独立上传 | 不能，必须先建 Conversation | 能 |
| 跨 Conversation 复用 | 不能 | 能 |
| Incognito | 列表里过滤 | File 的 scope 决定 |
| 迁移 | 无 | 回填一次，不移动对象 |
| 改动面 | 一个查询和一个页面 | db、conversations、api、web、worker |

选 B。A 只是把现有的附件汇总成一个只读列表，用户删掉一个对话，资料空间里的文件也跟着消失。这与“集中的存储”直接冲突，也无法复用。B 把文件的所有权从 Conversation 移到 User，代价是一次回填。

另一个被否掉的形状是把每个附件复制一份到资料空间的对象前缀。这样有两份字节和两个真相，删除时还要同步，没有必要。

## 4. 领域模型

三个词，先定下来。

- **File**：资料空间里的一个文件。属于一个 User，有自己的名字、大小、对象存储 key 和来源。它可以被多个 Attachment 引用。
- **Attachment**：一个 File 在某条消息里的出现。`name` 在这个 Conversation 里唯一，也是复制进 Sandbox 后的文件名。
- **Library**：一个 User 的全部 File，也就是资料空间。

`File` 的 `scope` 只有三个值，由一个状态机决定，不用多个布尔值。

```
上传到 Composer ──▶ pending ──发送（普通 Conversation）──▶ library
                      │
                      └──发送（Incognito）──▶ conversation ──▶ 随 Conversation 删除

POST /api/files ────────────────────────────▶ library
Agent attach（普通 Conversation）────────────▶ library
Agent attach（Incognito）────────────────────▶ conversation
```

- `pending`：在 Composer 上传，还没发送。不列出，24 小时后清掉。
- `library`：资料空间里的文件。列出，可下载、可删除、可复用。
- `conversation`：Incognito Conversation 里产生的文件。不列出，随 Conversation 删除。

Agent 在普通 Conversation 里 `attach` 产生 `library` 的 File；在 Incognito 里产生 `conversation` 的 File。判断 Incognito 必须看顶层 Conversation 的 `incognito`。Subagent 自己的 `conversation.incognito` 恒为 false，它随父对话。资料空间里已有的 File 被送进 Incognito 时仍然是 `library`，它的 scope 不变。

`pending` 到 `library` 或 `conversation` 的转换在复制进 Sandbox 之前提交，复制失败也不回退。文件已经存在，留在资料空间比被 sweep 删掉安全。

### 表

```sql
CREATE TABLE library_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL,                    -- Polaris sub，与 conversation.user_id 相同
  name text NOT NULL,                       -- 上传时的名字，不在 User 内唯一
  size integer NOT NULL,
  key text NOT NULL UNIQUE,                 -- 对象存储里的唯一对象，files/<id>
  kind text GENERATED ALWAYS AS (
    CASE
      WHEN lower(name) ~ '\.(png|jpe?g|gif|webp|avif|bmp|tiff?)$' THEN 'image'
      WHEN lower(name) ~ '\.pdf$' THEN 'pdf'
      WHEN lower(name) ~ '\.(docx?|xlsx?|pptx?|odt|ods|odp)$' THEN 'office'
      WHEN lower(name) ~ '\.(zip|tar|gz|tgz|7z|rar|bz2|xz)$' THEN 'archive'
      WHEN lower(name) ~ '\.(txt|md|markdown|csv|tsv|json|ya?ml|toml|ini|log|xml|html?|css|js|ts|tsx|jsx|py|go|rs|java|c|cc|cpp|h|sh|sql)$' THEN 'text'
      ELSE 'other'
    END
  ) STORED,
  origin text NOT NULL,                     -- 'upload' | 'agent'
  scope text NOT NULL,                      -- 'pending' | 'library' | 'conversation'
  source_conversation_id uuid,              -- 产生它的对话；Subagent 的是 Subagent 对话
  created_at timestamp NOT NULL DEFAULT now(),
  CHECK (origin IN ('upload', 'agent')),
  CHECK (scope IN ('pending', 'library', 'conversation')),
  FOREIGN KEY (source_conversation_id) REFERENCES conversation(id) ON DELETE SET NULL
);

-- 列表只读 library；删除按树找 pending/conversation；sweep 按 scope 和时间
CREATE INDEX library_file_user_library_idx ON library_file (user_id, created_at DESC, id DESC) WHERE scope = 'library';
CREATE INDEX library_file_user_kind_idx ON library_file (user_id, kind, created_at DESC, id DESC) WHERE scope = 'library';
CREATE INDEX library_file_name_trgm_idx ON library_file USING gin (name gin_trgm_ops);
CREATE INDEX library_file_source_idx ON library_file (source_conversation_id) WHERE scope IN ('pending', 'conversation');
CREATE INDEX library_file_scope_created_idx ON library_file (scope, created_at);

-- attachment 的最终形状；迁移分步做，见第 8 节
-- file_id uuid NOT NULL REFERENCES library_file(id) ON DELETE CASCADE
-- 删除 key、size、sent
-- CREATE INDEX attachment_fileId_idx ON attachment (file_id);
```

`attachment` 保留 `conversation_id`、`file_id`、`name`、`message_id`、`created_at`，以及 `(conversation_id, name)` 的唯一约束。

`sent` 删掉。它和 `library_file.scope = 'pending'` 是同一个事实，两个状态必须同步就是出错的地方。`scope` 只表示 File 属于资料空间、Composer 还是 Incognito，不表示某条消息是否已经发出。消息是否发出由 Inbox 和 Message 记录。

`origin` 只用于资料空间的筛选和文案。User 上传的文件是 `upload`，Agent 附加的是 `agent`。

## 5. 生命周期

| 事件 | pending | library | conversation |
| --- | --- | --- | --- |
| 出现在资料空间 | 否 | 是 | 否 |
| 发送到普通 Conversation | 变成 library | 不变 | 不适用 |
| 发送到 Incognito | 变成 conversation | 不变，仍是 library | 不适用 |
| Agent 在普通 Conversation 里 attach | 不适用 | 新建 library | 不适用 |
| Agent 在 Incognito 里 attach | 不适用 | 不适用 | 新建 conversation |
| Composer 里上传后 24 小时未发送 | 删除行和对象 | 不适用 | 不适用 |
| 删除 Conversation | 删除行和对象 | 保留，`source_conversation_id` 置空 | 删除行和对象 |
| Retry 撤回的回复 | 不变 | 保留（见第 10 节） | 删除该回复产生的 |
| 从资料空间删除 | 不适用 | 删除行、全部 Attachment 和对象 | 不适用 |

四个顺序问题必须写对。

1. 删除 Conversation 时先收集并删除 scope 为 `pending` 或 `conversation`、且 `source_conversation_id` 在整棵树（`root_id = id`）里的 File，再删 Conversation。`ON DELETE SET NULL` 会在 Conversation 删除后抹掉来源，之后就找不到这些 File 了。Subagent 的 File 一起处理。
2. Retry 先收集被撤回的回复和它启动的整棵 Subagent 树里 scope 为 `conversation` 的 File，逐行删除并按 key 删对象，再删消息和 Subagent 的 Conversation。`library` 的 File 不动。`index.ts` 里旧的 `deleteObjects([`${conv.rootId}/${d.id}/`])` 必须去掉，它会把回填后仍用旧 key 的 library File 一起删掉。
3. 删除资料空间里的 File 先删对象，再删 `library_file` 行。对象删除失败就返回 502 并保留行，不能让用户以为已经删掉。行删除失败时对象已经没了，重试删除可以清掉。
4. `scope='conversation'` 且 `source_conversation_id IS NULL` 的 File 由 sweep 兜底删除。正常路径不会留下这种行，它兜住 Retry 或崩溃后的残留。

发送和 sweep 的竞态只有一个地方要处理。发送在事务里对 `library_file` 行加锁，确认 `scope='pending'` 后改成 `library` 或 `conversation`，创建 Attachment，提交，然后复制字节。sweep 必须是一条 `DELETE ... WHERE scope='pending' AND created_at < ... RETURNING key`，Postgres 在等锁后重新检查 WHERE，不会删掉刚被发送提走的行。不要写成先 SELECT 再按 id DELETE。

复制失败时删除这次为 `fileIds` 新建的 Attachment，File 保持新 scope。不回退到 pending，避免另一个对话刚引用它就把它变成可 sweep 的行。

按名字发送解析这个 Conversation 里已有的 Attachment。`pending` 的 File 提升为 `library` 或 `conversation`，已经是这两个 scope 的不变，这样复制失败后用户重试同一个名字仍然能走通。资料空间里还没进过这个对话的 File 走 `fileIds`。`fileIds` 去重，用 `freeName` 为每个 Attachment 分配对话内唯一的名字，再把 `{name, path, fileId}` 写进消息。

### 对象存储

新 File 的 key 是 `files/{fileId}`。File id 是 UUID，不把 Polaris 的 sub 拼进对象 key。已有的 key 不改，回填时原样写进 `library_file.key`。

删除 Attachment 时不再按前缀删对象，只按 File 的 key 删。`deleteObjects(store, [id + "/"])` 和 Retry 里的 Subagent 前缀删除都必须去掉，否则会把保留下来的 library File 一起删掉。删除 Skill 文件仍然用前缀，和这里无关。对象存储加 `delete(key)`，逐 key 用 `deletePrefix(key)` 会让 S3 先 LIST 再 DELETE，多一次请求。

`storeAttachment` 的 `library_file` 和 `attachment` 两行在同一个事务里插入。任何一步失败都回滚，再删对象。进程在 `put` 和插行之间崩溃会留一个没有行引用的对象，和今天的上传一样。旧的前缀删除会顺手清掉这种孤儿，新方案没有这条路径，接受它，或让运维脚本按 `files/` 前缀兜底。

Parse 的缓存 key 现在会被多个对话共享。缓存的 `put` 用 `keepOnFailure: true`，避免一个 Run 中止时删掉另一个刚写好的缓存。

## 6. 接口

资料空间的接口都按 User 过滤，单文件路由同时要求 `scope='library'`。别人的或非 library 的 File 一律 404，删除也一样。

| 方法与路径 | 作用 |
| --- | --- |
| `GET /api/files?q=&origin=&kind=&cursor=` | 列出 `scope='library'` 的 File，按 `(created_at, id)` 倒序。返回 `{ files, next }` |
| `POST /api/files?name=` | 请求体是文件流，建一个 `library` 的 File。超过 `MAX_UPLOAD_BYTES` 返回 413 |
| `GET /api/files/:id` | 下载，`content-disposition: attachment` |
| `GET /api/files/:id/preview` | 只在允许的类型上内联返回，其余 415 |
| `DELETE /api/files/:id` | 删对象，再删 File 和它的 Attachment |

`POST /api/files` 和现有的上传路由一样用 `parse: "none"`，先看 `content-length`，再边流边计数。成功返回 `{ id, name, size, kind, createdAt }`，页面直接回填列表。

`GET /api/files` 的 `q` 先转义 `%` 和 `_` 再用 ILIKE，长度限制 100。`origin` 和 `kind` 只接受已知值，其他值 422。`kind` 是第 4 节的生成列，筛选和分页都在 SQL 里做。

列出的每一项：

```ts
{
  id: string;
  name: string;
  size: number;
  kind: "image" | "pdf" | "text" | "office" | "archive" | "other";
  origin: "upload" | "agent";
  createdAt: string;
  conversation: { id: string; title: string | null } | null;
}
```

`kind` 是 `name` 的生成列，映射只在第 4 节的 CASE 里写一次。`image` 只包含位图，SVG 归到 `other`，不内联。`conversation` 是来源，Conversation 删除后为 null。来源是 Subagent 的对话时，列表显示顶层对话的标题，链接也指向顶层对话。

`POST /api/messages` 增加 `fileIds?: string[]`。它和现有的 `attachments` 可以同时出现，两者合计最多 20 个，用 zod 的 refine 校验。`fileIds` 用 `z.uuid` 并去重，每个 File 必须属于这个 User 且 `scope='library'`，任何一个不满足就整单失败。`fileIds` 需要已有的 `conversationId`，Composer 在新建会话时先调用 `POST /conversations`，和现在上传本地文件的做法一致。`attachments` 只用于 Composer 里刚上传、还没发送的 `pending` File。

消息 JSON 里的 `attachments` 增加可选的 `fileId`。只有 `scope='library'` 的 File 才带，Incognito 里的 File 不带，旧消息也没有。界面把 `fileId` 当可选处理。

```ts
{ name: string; path: string; fileId?: string }
```

`openFile` 和 Agent 的 Parse 不再直接读 `attachment.key`，统一 join `library_file.key`。这样同一个 File 被送进多个 Conversation 时读的是同一个对象。

## 7. 页面

侧边栏在“新建会话”下面、任务和记忆之前加一个“资料空间”，图标用 `LibraryIcon`。第一阶段只有这个页面，列出对话里产生的 File，能预览、下载、删除。

`/library` 沿用记忆页的外壳，`ConsolePage` 的标题、描述。下面是搜索框和两个筛选器，来源（全部 / 我上传的 / Agent 生成的）和类型（全部 / 图片 / PDF / 文本 / 文档 / 压缩包 / 其他，文档对应 `office`）。第一阶段没有主按钮，文件从对话里来；第二阶段在标题右侧加“上传文件”并为独立上传加接口。

列表用 `ItemList` 的行，不用卡片。每行左边是缩略图或类型图标，中间是文件名和一行元信息（大小、来源、日期、来自哪个 Conversation），右边是下载和删除两个操作。点行打开右侧 `Sheet` 预览。图片用 `<img src="/api/files/:id/preview">`，PDF 用 `<iframe>` 内联显示，文本显示前 256 KB，其余类型只给下载。缩略图带 `loading="lazy"` 和 `alt`，PDF iframe 带 `title`，点行用可聚焦元素。列表有“加载更多”，用 `next` 游标；加载中、加载失败、空库、无匹配各有一句话。

```
资料空间
[搜索文件名]              [全部来源 ▾]  [全部类型 ▾]
────────────────────────────────────────────────────────────
[图] 季度报告.pdf   1.2 MB · 你上传 · 12-09 · 来自：预算讨论   [下载] [删除]
[图] 站点截图.png   840 KB · Agent · 12-08 · 来自：改版评审   [下载] [删除]
```

空状态沿用记忆页 `ItemList` 的形状，说明文件来自对话里的上传和 Agent 的 attach。删除前用确认框，文案说明会从资料空间和引用它的消息里移除，Sandbox 里已有的副本可能保留到 Sandbox 休眠。用户消息的附件块现在不是链接，只有 Agent 回复里的 `FileDownload` 会在文件被删后显示现有的 `file_not_found`；不要承诺所有附件块都会显示错误。

所有文案走 Paraglide。新增键至少包括页面标题和描述、搜索、来源和类型的选项、空库、无匹配、加载更多、加载失败、下载、删除确认、413、415、404、上传失败。

第三阶段的 Composer 选择器放在输入框上方。一个“从资料空间添加”的按钮打开可搜索的多选对话框，选中的 File 以 Attachment 块显示，发送时走 `fileIds`。没有这一步，资料空间只能看，不能用于新的对话。

## 8. 迁移

一次迁移，不搬对象。

1. 建 `library_file` 和它的索引。
2. `attachment` 加可空的 `file_id`。
3. 用 `attachment.key` 一一对应回填。今天的 key 里带随机 UUID，实际唯一。迁移前先确认 `SELECT key FROM attachment GROUP BY key HAVING count(*) > 1` 没有结果，否则 `library_file.key` 的唯一约束会让迁移失败。

```sql
WITH made AS (
  INSERT INTO library_file (id, user_id, name, size, key, origin, scope, source_conversation_id, created_at)
  SELECT gen_random_uuid(), c.user_id, a.name, a.size, a.key,
    CASE WHEN a.message_id IS NULL OR m.message->>'role' = 'user' THEN 'upload' ELSE 'agent' END,
    CASE WHEN a.sent = false THEN 'pending' WHEN coalesce(r.incognito, c.incognito) THEN 'conversation' ELSE 'library' END,
    a.conversation_id, a.created_at
  FROM attachment a
  JOIN conversation c ON c.id = a.conversation_id
  LEFT JOIN conversation r ON r.id = c.root_id
  LEFT JOIN message m ON m.id = a.message_id
  RETURNING id, key
)
UPDATE attachment a SET file_id = made.id FROM made WHERE made.key = a.key;
```

4. `file_id` 设为 `NOT NULL`，建 `attachment_fileId_idx`，删除 `attachment.key`、`size`、`sent`。

迁移和代码在同一个发布里。旧代码读不到被删的列，所以先停 api 和 worker，备份数据库，再跑迁移，最后起新的 api 和 worker。web 可以继续跑，它只读 api。不能一边跑旧 worker 一边删列，否则解析、发送和 Retry 会在窗口里报错。需要不停机就分两次发布，第一次加列和回填，下一次再删旧列。

实现时同步更新 `GLOSSARY.md`。新增 **File** 和 **Library**，改写 **Attachment**：Attachment 是 File 在一条消息里的出现，删除 Conversation 只删 Attachment，不删 File；Incognito 里的 File 从不进入 Library，随 Conversation 删除。

## 9. 安全与边界

- 每个查询都带 `user_id`。下载、预览、删除和发送都重新验证归属，不信任列表结果。
- 资料空间的列表、下载、预览、删除都只认 `scope='library'`。Incognito 的 File 达不到这些路由。
- 预览只按扩展名白名单给类型。位图给固定的 `image/*`，PDF 给 `application/pdf`，文本一律 `text/plain; charset=utf-8`。忽略上传时的 Content-Type，不按 `.xml`、`.html` 或 SVG 原样内联。响应带 `x-content-type-options: nosniff` 和 `content-disposition: inline`，文本预览再加 `content-security-policy: sandbox`。PDF 用 `<iframe>` 打开，预览路由只给 `application/pdf`。页面里的文本用 `<pre>` 或 `textContent`，不要 `dangerouslySetInnerHTML`。文本预览限制 256 KB。
- 文件名继续走 `safeFileName`，最多 200 字节，去掉控制字符和开头的点。列表显示前再处理 U+202A 到 U+202E 这些方向覆盖符。
- 单个文件上限沿用 `MAX_UPLOAD_BYTES`，50 MB。第一版不加 User 总配额。资料空间让占用更显眼，但对话本来就能无限积累附件，这不是新问题。需要时再加 Admin 限额。
- 下载路由用 `private, no-store`，删除后不会从浏览器缓存里再出来。预览缩略图可以用 `private, max-age=300`，代价是删除后最多五分钟内还可能看到缓存。对话里的文件路由仍然 `no-store`，因为 Sandbox 里的文件会变。
- `scope='conversation'` 且 `source_conversation_id IS NULL` 的 File 由 sweep 兜底删除，防止 Retry 或崩溃留下 Incognito 字节。

## 10. 待定

1. Retry 撤回的回复里 Agent 附加的文件，留在资料空间。文件已经产生并给用户看过，撤回一条消息不该把它拿走。代价是偶尔留下一个只在失败回复里见过的文件。`pending` 到 `library` 或 `conversation` 的转换也做成单向，复制失败不回退。
2. 从资料空间删除一个仍在对话里使用的文件，直接从所有对话移除，并先删对象再删行。确认框说明会从资料空间和引用它的消息里移除，Sandbox 里的副本可能保留到休眠。
3. 交付分三步。第一步只做持久化、页面、下载、预览、删除。第二步加独立上传。第三步加 Composer 选择器和 `fileIds` 复用。每一步都能单独验收。
4. Agent 在 Sandbox 里写但没有 attach 的文件，不进入资料空间。Sandbox 里有大量中间产物，全部列出会淹没真正的交付物。
5. 同一个内容可能出现两个 File，例如用户上传后 Agent 又 attach 回来。第一版按快照保留两条，不做内容去重。

## 11. 测试与验收

数据库测试放在 `packages/conversations/src/library.db.test.ts`，覆盖：

- 上传到 Composer，未发送，不出现在列表，24 小时后 sweep 删掉行和对象。
- 发送后在列表里出现，Attachment 能下载，Parse 能按名字读到。
- 删除 Conversation 后 File 还在，`source_conversation_id` 为 null。
- Incognito 顶层对话里上传和 attach 的 File 不列出，删除 Conversation 后行和对象都没了。
- Incognito 顶层对话里的 Subagent attach，回填和运行时都落在 `conversation`，不出现在列表。
- 同一个 File 送进两个 Conversation，两个 Attachment 都能下载，删掉一个 Conversation 不影响另一个。
- 从资料空间删除 File，所有 Conversation 的下载都 404，对象按 key 删除。
- Retry 撤回的回复，library File 保留，旧 key 不删；被撤回的 Subagent 树里 conversation File 的行和对象都删除。
- 删除整棵对话树时先删 pending 和 conversation File，再删对话；library File 的字节不动。
- 一个超过 24 小时的 pending File 与 sweep 并发发送，发送要么完整成功，要么在加锁时发现已被清理，不会丢附件。
- `fileIds` 送进新会话（先建会话）、同一文件重复、两个同名 File、和 `attachments` 合计超过 20。
- `storeAttachment` 第二行插入失败时两行都回滚，对象删除。

API 测试覆盖归属（别人的、非 library 的 File 都是 404）、413、`q` 的 `%`/`_` 转义、未知 `origin`/`kind` 的 422、预览的类型白名单和 `nosniff`/CSP/Content-Type 响应头。

页面用 `verify-orqestra` 起一个临时实例走一遍：管理员登录，发两条消息分别上传和让 Agent attach 文件，打开资料空间看到文件，预览图片和 PDF，删掉来源对话后文件还在，再送进一个新对话。第一阶段的验收不包含独立上传和 Composer 选择器。

## 12. 实施顺序

阻塞项先做，契约冻结后再并行。

| 阶段 | 内容 | 文件 |
| --- | --- | --- |
| 1 数据层 | 迁移、schema、File 服务、`sendAttachments`、删除和 retry、sweep、`ObjectStore.delete` | `packages/db/src/schema.ts`、`packages/db/store.ts`、`packages/integrations/src/s3/*`、`packages/db/drizzle/*`、`packages/conversations/src/{files,uploads,index,serve}.ts` |
| 2 接口 | 资料空间路由、预览、`fileIds` | `apps/api/src/{files,conversations,app}.ts` |
| 3 页面 | `/library` 的列表、搜索、筛选、预览、下载、删除、分页、侧边栏、i18n | `apps/web/src/routes/_app/library.tsx`、`AppSidebar.tsx`、`messages/*.json` |
| 4 上传与复用 | 独立上传按钮和路由；Composer 选择器和 `fileIds` 发送 | `apps/api/src/files.ts`、`apps/web/src/components/{Composer,prompt-input}.tsx`、`apps/web/src/lib/uploads.ts` |
| 5 验收 | 数据库测试、API 测试、typecheck、构建、`verify-orqestra` | 全部 |

共享写入的文件只有一处能改，按顺序来：`schema.ts`、`conversations/src/index.ts`、`apps/api/src/app.ts`、`AppSidebar.tsx`、`messages/*.json`。对象存储的 key 只有 File 服务一个所有者，其他代码不拼 key，也不按前缀删附件。

迁移是破坏性的。发布时按第 8 节停 api 和 worker、备份数据库、跑迁移，再起新进程。

如果只有一个实现者，按 1 到 5 顺序做，每个阶段跑完测试再进下一阶段。两个人时，1 和 2 由数据层所有者做完，3 和 4 由前端所有者做，共享文件归数据层所有者改。
