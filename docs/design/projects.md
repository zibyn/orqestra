# Project 与协作域：设计 v5

> 2026-12-15 更新：私有项目对话（`context_project_id`、`conversation_read`、`/api/projects/:id/conversations`）已移除。所有对话都是个人的，可在任意个人对话中引用可读的 Project Issue/File 与个人 File（`GET /api/reference-options`），对话不再携带 Project Brief 或 Project Agent Config；Issue 评论对话仍归属 Project。以下关于项目对话的章节保留为历史设计记录。

> 状态：草案 v5（2026-12-14）。v4 的多方 Thread 模型已废弃；v5 以 **Issue 评论** 为协作面，**私有项目对话** 为个人探索面。v3 的 Actor 模型（User/Agent Member、Owner 必须是 User、Agent 有 Sponsor、同角色同权）与 Status 保留；Review 不是对象/策略，用 Status + 评论表达。
>
> 一句话：Project 是人和 Agent 一起待着的**共享空间**；每个 Issue 自带一条隐藏的评论对话，大家在上面讨论、@ 人、@ Agent；需要个人先想清楚时，User 可以开多条只有自己看得见的项目对话，再从对话里创建议题。

## 1. 为什么从多方 Thread 转向 Issue 评论

v4 把 Thread 做成一等对象：自己的列表、标题、可见性、参与者、手动关联 Issue。实际使用中：

- 成员分不清 Thread 存在的理由，也不知道该在哪里讨论一个 Issue。
- Project 级聊天只是没有 Issue 的 Thread，目的模糊，还引入了 private 参与名单。
- Issue 本身没有评论面，讨论被拆到另一个对象上。

v5 把讨论**收回到 Issue**：每个 Issue 恰好有一条隐藏的评论对话，评论就是这条对话里的 message。Project 级聊天改为**私有、按 User** 的项目对话，只属于发起它的 User，用于探索和准备，不承担团队共享。

```
Project
  ├─ Member (User | Agent, Owner | Editor | Viewer, Sponsor)
  ├─ Issue
  │    ├─ Comment Conversation (hidden; 0..1, unique)
  │    │    ├─ Message (author User | Agent, mentions, references, attachments)
  │    │    └─ Run / Subagent / Question
  │    ├─ Issue Type / Status / Participants / Field Values / Links
  │    └─ Activity
  ├─ Project Conversation (private, per User; context_project_id)
  │    └─ Message (references Issue | File)
  ├─ Link (Issue)
  ├─ Attention (per User)
  └─ ProjectEvent (append-only Activity)
```

## 2. 目标与非目标

**目标（Phase A2）**

- Project 有两种 Member：User 和 Agent；角色 Owner / Editor / Viewer；**Owner 必须是 User**；Editor / Viewer 可以是 User 或 Agent。
- 同角色同权限：Editor Agent 和 Editor User 能做同样的事；没有“Agent 不能 done”这类身份限制。
- **每个 Issue 恰好一条评论对话**：`conversation.issue_id` 在顶层对话中唯一；删除 Issue 级联删除它。评论是 `message` 行，不是新的用户对象。
- **Issue 评论**：所有 Member 可读，Owner / Editor 可写，Viewer 只读；顶层评论加一层回复；@mention、Attachment、Agent 回复都在同一条流里。
- **私有项目对话**：顶层对话带 `context_project_id`，不设 `project_id`；一个 User 在一个 Project 下可以有很多条，只有 owner 能读写，Owner 与 Admin 也不能看别人的。
- **从对话创建议题**：把 User 确认过的标题和正文复制成新 Issue，不做绑定，不复制评论，不双向同步。
- **显式引用**：`message_reference` 记录 `issue` 或 `file`；服务端校验 Project 成员/所有权，并在 Run 里注入被引用内容。
- **Issue 有类型和字段**：每个 Project 有默认 Issue Type（Task / Bug / Feature）和自定义 Type；Type 决定表单显示哪些字段；内置字段 + Project 级自定义字段（受控类型）。
- **共享上下文**：Brief、Files、Issue 评论和 Issue 正文并列。
- **Attention / Inbox**：@mention、Issue 评论回复、被加入 Issue、Question/Failure 汇入每个 User 的 Inbox；项目对话使用个人 Unread / Alert。
- Status 是 Issue 的数据：默认 Todo / Doing / Done，可自定义；**没有固定流转矩阵**。
- **Review 不是策略/对象**：Project 可以定义一个 `Review` Status，人工用 Status + 评论表达 sign-off。
- 复用现有 Conversation / Run / Inbox / Question / Notification / Subagent / Sandbox；个人 Conversation、个人 Library、个人 Memory 不变。

**非目标（Phase A2）**

- 共享的 Project 级聊天、频道或私有多人讨论。
- Issue 层级、子 Issue、依赖图。
- 任意深度的评论嵌套；评论 reaction、逐条 resolve、pin、草稿。
- Agent 作为 Project Owner；一个 Issue 多个 Agent。
- 固定的状态机、sprint、story point。
- Notion 式任意属性/公式/rollup/字段级权限。
- Link 的版本、谱系、元数据（commit/CI/run/DOI 等）——这些留在源系统，A2 只存链接。
- 完整的 Notion 文档系统。
- 独立的 Decision 对象、决策工作流或 ADR 系统：决策用 Issue Type 或 Issue 评论里的一条结论表达。
- 独立的 Review 对象、审批策略或 Review 状态机：Review 只是一个普通 Status + 评论。
- Project Memory；项目对话里的个人 Memory。
- 自主的项目搜索/读取工具（只做显式引用）。
- 代码/仓库集成、Project 长期 Sandbox。
- 跨 Project 引用。
- 实时协作（presence、光标、锁）、Project Scheduled Task、Integration 默认 Project（Phase C）。
- 实验执行层（Phase D）。

## 3. 领域模型

**Space（Project）**：协作容器。成员、Brief、Files、Issues、Issue 评论、项目对话、Activity、Attention 都属于它。
_Avoid_：Workspace（Phase B 的 Workspace 是 Sandbox/文件系统，不是这个）。

**Member**：Project 的成员，User 或 Agent；角色 Owner / Editor / Viewer。Owner 恰好一个，且是 User。
_Avoid_：Collaborator（v1 旧词）。

**Agent Member**：作为 Project Member 的 Agent，有自己的 `agent_id`、角色、Sponsor。它由 Owner 加入；它的 Run 用 Sponsor 的 Spending Limit / Connections，但身份、消息作者、Activity actor 都是 Agent 自己。
_Avoid_：bot、delegate、worker。

**Sponsor**：Agent Member 背后的 User，出资源、担责任；必须是同 Project 的 Owner / Editor。一个 User 可以是多个 Agent 的 Sponsor。

**Issue**：带类型和字段 schema 的工作对象：标题、Markdown 正文、Issue Type、Status、Participants、优先级、截止时间、自定义字段值、Links、Activity，以及一条隐藏的评论对话。
_Avoid_：Task（除非是某个 Issue Type 的名字）、Ticket、Card。

**Issue Comment**：Issue 评论对话里的一条 message。顶层评论加一层回复；记录作者（User 或 Agent）、mentions、references 和 attachments。所有 Member 可读；Owner / Editor 可写；Viewer 只读。@Agent 或 Ask agent 才唤醒 Agent，普通评论留待下一次 Run 读取。
_Avoid_：Thread、Discussion、Chat（评论不是独立对象，也没有可见性/参与者）。

**Project Conversation**：User 与 Agent 围绕一个 Project 的私有对话。顶层对话带 `context_project_id`；一个 User 可以有很多条；owner-only，包括 Project Owner 与 Admin。Run 注入 Brief，不读写个人 Memory / Recall，不写 Project Activity / Usage；使用个人 Unread / Alert。
_Avoid_：Thread、Project Chat、共享频道、多人讨论。

**Issue Type**：Project 定义的表单类型（默认 Task / Bug / Feature），决定这个 Issue 的图标/颜色、显示哪些自定义字段、哪些字段必填；每个 Type 可以在 Project 内重命名、排序、删除，Issue 可以在 Type 之间切换。
_Avoid_：Workflow、Status、template。

**Field Definition**：Project 级的一个自定义字段：稳定的 `key`、显示名、受控类型（text / number / select / multi_select / date / person / url / checkbox）和选项；通过 `issue_type_field` 挂到 Issue Type 上。
_Avoid_：Column、Property（Notion 的任意属性模型）、attribute。

**Field Value**：某个 Issue 的一个字段值，按 Field Definition 的类型校验；必填由 Issue Type 决定。
_Avoid_：metadata, custom data。

**Participant**：挂在 Issue 上的 User/Agent，表示“参与这份契约”；不是权限边界。
_Avoid_：把 Participant 当成评论的访问名单。

**决策（不是对象）**：一个决策用 Issue（Project 可自定义 Issue Type `Decision`，字段记录选项、结论、决定者）或 Issue 评论里的一条结论表达；没有独立的 Decision 表、状态机或生命周期。
_Avoid_：把决策做成第二种 Issue/工作流。

**Link**：一条有标题的 URL / PR / 文档，只属于一个 Issue；文件不在这里，文件是消息的 **Attachment**。不持有版本、谱系或元数据。
_Avoid_：把 Link 当证据仓库或版本对象（Attachment 是消息里的文件）。

**Attention**：某个 User 的注意力条目：mention、reply、assigned、question、run_failed。UI 里叫 Inbox。
_Avoid_：Alert（Alert 是个人 Conversation 的未读/完成提醒；Attention 是 Project 协作的注意力）。

**Activity**：Project 的不可变事件日志（`project_event`）：Issue、Link、Member、Run 的变更。消息本身不是 Activity；项目对话也不写 Activity。

### 3.1 关系图

```
Project
  ├─ Member (User | Agent, Owner | Editor | Viewer, Sponsor)
  ├─ Issue
  │    ├─ Comment Conversation (hidden, unique)
  │    │    ├─ Message (author User|Agent, mentions, references)
  │    │    └─ Run / Subagent / Question
  │    ├─ Issue Type / Status / Participants / Field Values
  │    └─ Link / Activity
  ├─ Project Conversation (private per User, context_project_id)
  │    └─ Message (references Issue | File)
  ├─ Link (Issue)
  ├─ Attention (per User)
  └─ ProjectEvent (append-only Activity)
```

### 3.2 角色与权限

| 动作 | Owner | Editor | Viewer |
| --- | --- | --- | --- |
| 读 Project / Issue / Issue 评论 | ✓ | ✓ | ✓ |
| 写 Issue、发评论、@mention | ✓ | ✓ | — |
| 建/改 Issue Type、Field、Status、Participant、Link | ✓ | ✓ | — |
| 管 Member / 归档 / 彻底删除 | ✓ | — | — |
| 读写自己的项目对话 | ✓ | ✓ | ✓ |
| 读写别人的项目对话 | — | — | — |

- “同角色同权”：Agent Owner 不允许；Agent Editor 与 User Editor 在 Issue、评论上权限相同。
- 项目对话 owner-only：同 Project 的其他 Member、Project Owner、Admin 都读不到。
- Admin 只看 Project 元数据与计数，不读 Issue、评论或项目对话内容。

## 4. 数据模型

迁移从 0053 开始，新增 `0056_issue_comments.sql`。它把 `thread_read` 改名为 `conversation_read`，删除 `thread_participant` 与 `conversation.visibility`，并收紧 Link / Attention / Project Event 的 CHECK。已有 `thread_read` 行保留。

### 4.1 Project Member

```sql
CREATE TABLE project_member (
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  actor_kind      text NOT NULL,              -- 'user' | 'agent'
  actor_id        text NOT NULL,              -- User 的 Polaris sub / Agent Definition id
  role            text NOT NULL,              -- 'owner' | 'editor' | 'viewer'
  sponsor_user_id text,                       -- Agent 的 Sponsor；User 为 null
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, actor_kind, actor_id),
  CHECK (actor_kind IN ('user','agent')),
  CHECK (role IN ('owner','editor','viewer')),
  CHECK (role <> 'owner' OR actor_kind = 'user'),
  CHECK (actor_kind <> 'agent' OR sponsor_user_id IS NOT NULL),
  CHECK (actor_kind <> 'user' OR sponsor_user_id IS NULL)
);
CREATE UNIQUE INDEX project_member_one_owner
  ON project_member (project_id) WHERE role = 'owner';
CREATE INDEX project_member_actor_idx
  ON project_member (actor_kind, actor_id, project_id);
```

### 4.2 Conversation

内部仍用 `conversation` 表，因为 Run、Subagent、Question、Sandbox、Attachment 都挂在它上面。A2 只存在两种 Project 对话：

- **Issue 评论对话**：`project_id` 非空、`issue_id` 非空；顶层唯一；删除 Issue 级联删除。
- **项目对话**：`context_project_id` 非空、`project_id` 为空；owner-only；删除 Project 时 `context_project_id` 置 null，transcript 留给 User。

```sql
ALTER TABLE conversation
  ADD COLUMN issue_id uuid REFERENCES issue(id) ON DELETE CASCADE,
  ADD COLUMN context_project_id uuid REFERENCES project(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX conversation_issue_unique
  ON conversation (issue_id)
  WHERE issue_id IS NOT NULL AND parent_id IS NULL;
CREATE INDEX conversation_issue_idx
  ON conversation (issue_id, created_at DESC) WHERE issue_id IS NOT NULL;
CREATE INDEX conversation_contextProject_idx
  ON conversation (context_project_id, updated_at DESC, id DESC)
  WHERE parent_id IS NULL AND scheduled_task_id IS NULL;

ALTER TABLE conversation
  ADD CONSTRAINT conversation_project_scope
  CHECK (NOT (project_id IS NOT NULL AND context_project_id IS NOT NULL)),
  ADD CONSTRAINT conversation_issue_needs_project
  CHECK (issue_id IS NULL OR project_id IS NOT NULL);
```

- `conversation.agent_id`：Issue 评论对话里被指派作答的 Agent；项目对话里 User 选的 Agent。
- `conversation.parent_id`：Subagent 的内部会话；不是顶层协作对象。
- `conversation.title`：项目对话的标题；Issue 评论对话通常不展示标题。
- Run 不读写个人 Memory / Recall 的条件：`project_id` 或 `context_project_id` 非空。

### 4.3 Conversation Read

```sql
CREATE TABLE conversation_read (
  conversation_id      uuid NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  user_id              text NOT NULL,
  last_read_message_id bigint NOT NULL,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);
```

- 项目对话的未读数 = `last_read_message_id` 之后的消息数。
- Issue 评论对话没有 per-user 未读；Issue 的注意力来自 Activity、Status 和 Attention。

### 4.4 Message / Mention / Reference

```sql
CREATE TABLE message (
  id              serial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  author_kind     text,                       -- 'user' | 'agent' | null（旧消息）
  author_id       text,
  message         jsonb NOT NULL,
  model           text NOT NULL,
  thinking_level  text NOT NULL,
  reply_to_id     integer REFERENCES message(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE message_mention (
  message_id bigint NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  actor_kind text NOT NULL,                   -- 'user' | 'agent'
  actor_id   text NOT NULL,
  PRIMARY KEY (message_id, actor_kind, actor_id),
  CHECK (actor_kind IN ('user','agent'))
);

CREATE TABLE message_reference (
  id           serial PRIMARY KEY,
  message_id   bigint NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  subject_kind text NOT NULL,                 -- 'issue' | 'file'
  subject_id   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (message_id, subject_kind, subject_id),
  CHECK (subject_kind IN ('issue','file'))
);
```

- `reply_to_id` 只允许一层：回复不能回复；删除父评论后回复留在顶层。
- 新消息记录 `author_kind` / `author_id`；旧消息保持 null。
- `message_reference` 由服务端校验后写入；Run 注入被引用 Issue / File 的内容。

### 4.5 Issue / Issue Type / Field / Status / Participant

```sql
CREATE TABLE issue_type (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name       text NOT NULL,
  icon       text,
  color      text,
  position   integer NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name),
  CHECK (char_length(name) BETWEEN 1 AND 50)
);
CREATE UNIQUE INDEX issue_type_one_default
  ON issue_type (project_id) WHERE is_default;

CREATE TABLE field_definition (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  key        text NOT NULL,
  name       text NOT NULL,
  type       text NOT NULL,
  options    jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, key),
  CHECK (type IN ('text','number','select','multi_select','date','person','url','checkbox')),
  CHECK (char_length(key) BETWEEN 1 AND 40),
  CHECK (char_length(name) BETWEEN 1 AND 80)
);

CREATE TABLE issue_type_field (
  issue_type_id uuid NOT NULL REFERENCES issue_type(id) ON DELETE CASCADE,
  field_id      uuid NOT NULL REFERENCES field_definition(id) ON DELETE CASCADE,
  required      boolean NOT NULL DEFAULT false,
  position      integer NOT NULL DEFAULT 0,
  PRIMARY KEY (issue_type_id, field_id)
);

CREATE TABLE issue_status (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name        text NOT NULL,
  type        text NOT NULL,                  -- 'todo' | 'active' | 'done' | 'canceled'
  position    integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name),
  CHECK (type IN ('todo','active','done','canceled')),
  CHECK (char_length(name) BETWEEN 1 AND 50)
);

CREATE TABLE issue (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  type_id         uuid NOT NULL REFERENCES issue_type(id),
  title           text NOT NULL,
  body            text NOT NULL DEFAULT '',
  status_id       uuid NOT NULL REFERENCES issue_status(id),
  created_by_kind text NOT NULL,
  created_by_id   text NOT NULL,
  priority        text NOT NULL DEFAULT 'normal',
  due_at          timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (created_by_kind IN ('user','agent')),
  CHECK (priority IN ('low','normal','high','urgent')),
  CHECK (char_length(title) BETWEEN 1 AND 200),
  CHECK (char_length(body) <= 20000)
);

CREATE TABLE issue_participant (
  issue_id      uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
  actor_kind    text NOT NULL,
  actor_id      text NOT NULL,
  added_by_kind text NOT NULL,
  added_by_id   text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issue_id, actor_kind, actor_id),
  CHECK (actor_kind IN ('user','agent')),
  CHECK (added_by_kind IN ('user','agent'))
);

CREATE TABLE issue_field_value (
  issue_id uuid NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
  field_id uuid NOT NULL REFERENCES field_definition(id) ON DELETE CASCADE,
  value    jsonb NOT NULL,
  PRIMARY KEY (issue_id, field_id)
);
```

- 每个 Project 创建时插入默认 Status：Todo（todo, 0）、Doing（active, 1）、Done（done, 2），以及默认 Issue Type：Task（is_default）、Bug、Feature。
- `issue.type_id` / `issue.status_id` 必须属于同一个 Project。
- 字段定义是 Project 级的；`issue_type_field` 决定某个 Type 的表单显示哪些字段、哪些必填；`issue_field_value` 只允许写该 Type 挂载的字段（否则 422 `field_not_on_type`）。
- Issue Participant 是“契约参与者”；Viewer 可以是 Participant，但仍只读。

### 4.6 Link

```sql
CREATE TABLE link (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  subject_kind    text NOT NULL,              -- 'issue'
  subject_id      uuid NOT NULL,
  kind            text NOT NULL DEFAULT 'url',
  url             text NOT NULL,
  title           text NOT NULL DEFAULT '',
  created_by_kind text NOT NULL,
  created_by_id   text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (subject_kind IN ('issue')),
  CHECK (kind IN ('url','pull_request','document')),
  CHECK (url <> ''),
  CHECK (created_by_kind IN ('user','agent'))
);
CREATE INDEX link_subject_idx
  ON link (subject_kind, subject_id, created_at DESC);
CREATE INDEX link_project_idx
  ON link (project_id, created_at DESC);
```

- Link 恰好属于一个 Issue；删除 Issue 时它的 Link 行一起删除。
- 同一 URL 出现在多个 Issue 上时，是两行独立的 Link；不共享、不做 M:N。
- Files 是消息里的 Attachment（`attachment` + `library_file`），不是 Link。

### 4.7 Attention（Inbox）

```sql
CREATE TABLE attention (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         text NOT NULL,              -- 收件人的 Polaris sub
  project_id      uuid REFERENCES project(id) ON DELETE CASCADE,
  reason          text NOT NULL,
  subject_kind    text NOT NULL,              -- 'issue' | 'message'
  subject_id      text NOT NULL,
  conversation_id uuid REFERENCES conversation(id) ON DELETE CASCADE,
  message_id      bigint REFERENCES message(id) ON DELETE CASCADE,
  actor_kind      text NOT NULL,
  actor_id        text NOT NULL,
  read_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (reason IN ('mention','reply','assigned','question','run_failed')),
  CHECK (subject_kind IN ('issue','message')),
  CHECK (actor_kind IN ('user','agent','system'))
);
CREATE INDEX attention_user_idx
  ON attention (user_id, read_at, created_at DESC);
CREATE INDEX attention_project_idx
  ON attention (project_id, user_id, read_at);
CREATE INDEX attention_subject_idx
  ON attention (subject_kind, subject_id);
```

- Attention 是 per-User；Agent 没有 Inbox，@Agent 走 Issue 评论 / Run。
- 产生时机：User 被 @、回复了 User 作者所在的 Issue 评论、被加为 Issue Participant、Question/失败。
- 去重键：`(user_id, reason, subject_kind, subject_id)` 在未读期间只保留一条；已读后同一对象再有新动静可再插入。
- `conversation_id` / `message_id` 只是导航上下文；Issue 评论的 Attention 以 Issue 为 subject。

### 4.8 Project Event（Activity）

```sql
CREATE TABLE project_event (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  actor_kind   text NOT NULL,                 -- 'user' | 'agent' | 'system'
  actor_id     text NOT NULL,
  kind         text NOT NULL,
  subject_kind text NOT NULL,                 -- 'issue' | 'link' | 'member'
  subject_id   text NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (actor_kind IN ('user','agent','system')),
  CHECK (kind IN (
    'issue_created','issue_deleted','status_changed',
    'issue_participant_added','issue_participant_removed',
    'link_added','link_removed',
    'run_started','run_ended',
    'member_added','member_removed','member_role_changed'
  )),
  CHECK (subject_kind IN ('issue','link','member'))
);
CREATE INDEX project_event_project_idx
  ON project_event (project_id, created_at, id);
CREATE INDEX project_event_subject_idx
  ON project_event (subject_kind, subject_id, created_at);
```

- 只插入，不更新/删除；Project 删除时级联。
- 消息不是 Project Event；Issue 评论就是 Issue 的 transcript。Run 的 `run_started` / `run_ended` 记在 Issue 上。
- 项目对话不写 Project Activity。
- 所有 Member 都能读 Activity；没有按对象可见性再过滤。

### 4.9 Usage / Limits

```sql
ALTER TABLE usage
  ADD COLUMN issue_id uuid;   -- 普通 uuid，不做外键

ALTER TABLE limits
  ADD COLUMN max_issues_per_project integer DEFAULT 500 NOT NULL;
```

- `usage.user_id` = Sponsor，`usage.agent_id` = Agent，`usage.issue_id` = 当前 Issue（如果 Run 的上下文有）。
- `limits.max_issues_per_project` 默认 500。

### 4.10 不可变规则

- `issue.project_id`、`conversation.project_id`、`conversation.context_project_id` 创建后不可改。
- `issue.status_id` / `issue.type_id` 必须属于同一个 Project。
- 一个 Issue 最多一条顶层评论对话；`conversation.issue_id` 唯一。
- 一条评论对话最多一个 Agent；`conversation.agent_id` 固定后不能换。
- `message.author_kind` / `author_id` 对新消息必填；旧消息为 null。
- `project_event` 只插入；Attention 只追加与标记已读。
- Link 恰好属于一个 Issue，对象必须同 Project；`link.url` 不能为空。
- Participant 必须是 Project Member；Sponsor 必须是同 Project 的 Owner / Editor。
- 移除 Agent Member 时把它的 Issue 评论对话 `agent_id` 置 null，之后不再启动新的 Run，直到重新 Assign to Agent。
- 一个 Project 恰好一个 Owner，且 Owner 是 User。

## 5. 访问规则

### 5.1 可读

- Project：Member（非 Member 404）。
- Issue：Member 可读。
- Issue 评论：Member 可读。
- 项目对话：`conversation.user_id = userId`；其他 Member、Owner、Admin 一律 404（不泄露存在）。
- Link：跟随 Issue；Member 可读。
- 子会话（Subagent）：跟随根对话的访问者。

### 5.2 可写

```sql
EXISTS (
  SELECT 1 FROM project_member pm
  JOIN project p ON p.id = pm.project_id
  WHERE pm.project_id = :projectId
    AND pm.actor_kind = :actorKind
    AND pm.actor_id = :actorId
    AND pm.role IN ('owner','editor')
    AND p.state = 'active'
)
```

在可写之上：

- Issue 评论：Owner / Editor；Viewer 只读。
- Issue / Link：Owner / Editor；Viewer 只读。
- 项目对话：只有 owner 能读写。
- Member 管理、归档、彻底删除：Owner。

### 5.3 落到现有代码

- `packages/projects` 的 `projectRole` / `readableProject` / `writableProject` 按 `(actorKind, actorId)`。
- `packages/conversations` 的 `owned()` 对 Issue 评论对话用 Project Member；对项目对话用 `user_id`；个人 Conversation 保持 `user_id`。
- `conversation_read` 只服务项目对话的未读；Issue 评论没有 per-user 未读。

## 6. 生命周期

### 6.1 创建 Project

- 事务：insert `project`；insert Owner 的 `project_member(actor_kind='user', role='owner')`；插入 3 个默认 Status 与默认 Issue Type。

### 6.1.1 Members

**加 User Member**：Owner 输入本实例邮箱；服务端在 `user` 表找；角色 Editor / Viewer；写 `project_member(actor_kind='user')`。已存在的 User Member 的添加会更新角色（Owner 只能通过转让变更）。

**加 Agent Member**：Owner 从可 pick 的 Agent Definition 里选；角色 Editor / Viewer；Sponsor 默认当前 User，必须是同 Project 的 Owner / Editor；写 `project_member(actor_kind='agent', actor_id=agentId, sponsor_user_id=sponsorId)`。

**改角色**：Owner 可以改任意 Member 的角色（Owner 除外）；Editor / Viewer 可以是 User 或 Agent。

**移除 Member**：
- 如果被移除的 User 是某个 Agent 的 Sponsor：先改派 Sponsor 或移除该 Agent，否则 409 `sponsor_has_agents`。
- 如果被移除的是 Agent：停止它作为 `conversation.agent_id` 的 Run，把这些 Issue 评论对话的 `agent_id` 置 null；评论与消息保留。
- 如果被移除的是 User：把该 User 的项目对话 `context_project_id` 置 null，transcript 保留。
- 写 `member_removed`，并在提交后发 Project access NOTIFY。

**转 Owner**：只能转给一个 User Member；旧 Owner 变为 Editor；Agent 不能当 Owner（422 `owner_must_be_user`）。

- 写 `member_added` / `member_removed` / `member_role_changed` Activity。
- `maxCollaboratorsPerProject` 计 User + Agent 成员。

### 6.2 Issue 评论

```
GET  /api/projects/:id/issues/:issueId/comments
POST /api/projects/:id/issues/:issueId/comments
```

- Owner / Editor 写；Viewer 403；归档 409。
- 第一条评论或 Assign to Agent 时**懒创建** Issue 的评论对话；只读 Issue 不创建。
- 评论写 `message`，记录 `author_kind` / `author_id`、mentions、references、attachments。
- 默认不启动 Run；`@Agent` 或 Ask agent 启动。
- 回复用 `replyToId`；只允许一层。
- 写 `issue_created` 之外的评论本身不是 Activity。

**Assign to Agent**

```
POST /api/projects/:id/issues/:issueId/assign
  { agentId, wake? }
```

- Owner / Editor；`agentId` 必须是 Project 的 Agent Member。
- 一个事务：把 Agent 加为 Issue Participant（幂等）；确保 Issue 的评论对话存在并设 `agent_id=agentId`、`user_id=Sponsor`；`wake=true` 时由发起者发一条起始评论并 enqueue Run。
- 返回 `{ conversationId, participant, runId? }`。
- 移除 Agent Member 后 `agent_id` 置 null，重新 Assign 才再跑。

### 6.3 项目对话

```
GET  /api/projects/:id/conversations
POST /api/projects/:id/conversations
```

- 只列出、只创建调用者自己的项目对话；其他 Member 的不可见。
- `agentId` 必须是 Project 的 Agent Member 且可 pick。
- 创建顶层对话：`user_id=caller`、`context_project_id=projectId`、`agent_id=agentId`。
- 写消息走现有 `POST /api/conversations/:id/messages`（或等价接口）；`message_reference` 记录显式引用。
- Run 注入 Brief；不读写个人 Memory / Recall；不写 Project Activity / Usage；使用个人 Unread / Alert。
- 删除 Project 时 `context_project_id` 置 null，transcript 保留。

### 6.4 从项目对话创建议题

```
POST /api/projects/:id/issues
  { typeId?, title, body?, statusId?, participantIds?, priority?, dueAt?, fields? }
```

- 复用普通 Issue 创建；只复制 User 确认过的标题和正文。
- 不记录来源 conversation id，不复制评论，不做同步。
- 创建者自动成为 Participant；写 `issue_created` + `issue_participant_added`。

### 6.5 Issue

```
GET    /api/projects/:id/issues
GET    /api/projects/:id/issues/:issueId
PATCH  /api/projects/:id/issues/:issueId
DELETE /api/projects/:id/issues/:issueId
POST   /api/projects/:id/issues/:issueId/participants
DELETE /api/projects/:id/issues/:issueId/participants/:actorKind/:actorId
POST   /api/projects/:id/issues/:issueId/links
DELETE /api/projects/:id/links/:linkId
```

- 列表：Status、Participant、标题/正文搜索、游标；任何 Member 可读。
- 详情：Issue、Status、Participants、Activity、Links、评论。
- 删除：创建者或 Owner；级联删除评论对话、Participant、Link 行；Project Event 保留；Usage 保留。
- Link 形状：`url` 必填，`kind` 是 url / pull_request / document；文件走 Attachment。

### 6.6 Issue Types & Fields

**Issue Type**

```
GET    /api/projects/:id/issue-types
POST   /api/projects/:id/issue-types { name, icon?, color?, position? }
PATCH  /api/projects/:id/issue-types/:typeId { name?, icon?, color?, position?, isDefault? }
DELETE /api/projects/:id/issue-types/:typeId
```

- Owner / Editor；恰好一个 default；有 Issue 使用时不能删（409 `issue_type_in_use`）；最后一个 Type 不能删（422 `last_issue_type`）。

**Fields**

```
GET    /api/projects/:id/fields
POST   /api/projects/:id/fields { key, name, type, options? }
PATCH  /api/projects/:id/fields/:fieldId { name?, options? }
DELETE /api/projects/:id/fields/:fieldId
POST   /api/projects/:id/issue-types/:typeId/fields { fieldId, required?, position? }
DELETE /api/projects/:id/issue-types/:typeId/fields/:fieldId
```

- 字段类型一旦有值不能改（409 `field_in_use`）；删除有值的字段同样 409。
- Issue 创建/更新接受 `fields`，按 `key` 传值；未知 key 或不在该 Type 上 → 422 `field_not_on_type`；必填缺失 → 422 `field_required`；值不合法 → 422 `field_invalid`。

### 6.7 Attention / Inbox

```
GET  /api/inbox?projectId=&reason=&unread=
POST /api/inbox/:id/read
POST /api/inbox/read-all
GET  /api/my-work
```

- Inbox 按 `created_at desc`；可按 Project / reason / unread 过滤；每条带 `subject_kind/subject_id` 与导航用的 `conversationId/messageId`。
- `GET /my-work`：我参与的 Issue、我作为 Sponsor 的 Agent 的 Issue 评论。
- 项目对话的未读/Alert 仍在会话列表；Inbox 是 Project 协作的注意力。

### 6.8 Activity

```
GET /api/projects/:id/activity?subjectKind=&subjectId=&cursor=
```

- Project Activity：`project_event` 按时间倒序。
- Issue 的 Activity：同表按 `subject_kind='issue'` 过滤。
- 所有 Member 可见；项目对话不写 Activity。

### 6.9 归档与删除

**归档 Project**（Owner）：`state='archived'`；停止所有 Run；Issue / 评论 / Activity / Link 可读；写操作 409 `archived`。

**取消归档**：回到 `active`；数据保持。

**删除 Issue**（创建者或 Owner）：删除 Issue、评论对话、Participant、Link 行；Project Event 保留；Usage 保留 `issue_id`。

**彻底删除 Project**（Owner，先归档）：
1. `state='deleting'`；拒绝一切读写。
2. 停止所有 Run；删 Issue、评论对话、Subagent、Attachment、`pending`/`conversation` File。
3. 删 Link、Participant、Attention、Project Event。
4. 删 Project Library File 的对象与行；删 Member 与 `project` 行。
5. 项目对话的 `context_project_id` 置 null，transcript 保留。
6. 失败重试；`deleting` 保持到成功。Usage 不删。

## 7. Project 作用域

| 概念 | 变化 |
| --- | --- |
| Member | `project_member`：User 或 Agent，角色 Owner/Editor/Viewer；Owner 必须是 User |
| Issue | 契约对象；Issue Type/Fields/Status/Participants/Links/Activity；恰好一条评论对话 |
| Issue 评论 | `message` 行；所有 Member 可读，Owner/Editor 可写；一层回复 |
| 项目对话 | 顶层 `conversation` + `context_project_id`；owner-only；Brief 注入；个人 Unread/Alert；无 Project Activity/Usage |
| Link | 对象级轻链接：只属于 Issue |
| Attention | per-User 的 Inbox：mention/reply/assigned/question/failure |
| Conversation | 个人 Conversation 不变；Project 里是 Issue 评论对话或项目对话 |
| Library File | 可以属于 Project；Attachment 引用；删除对象不删 File |
| Scheduled Task | Phase C：Firing 创建 Issue/评论 |
| Memory | A2 不变：Project Run 不读写个人 Memory/Recall |
| Usage | 记录 `project_id`、`conversation_id`、`issue_id`、`agent_id`；Spending 按 Sponsor |
| Sandbox | Phase B：Project Workspace；A2 仍是每个 Conversation 一个临时 Workspace |
| Incognito | Project 对话不允许（422 `incognito_project`） |

**为什么 Project 里不碰个人 Memory**：Memory 按 User 分路径；共享 Issue 评论里其他 Member 会从 Agent 的回复读到 Sponsor 的私人记忆。Project 的知识放在 Brief、Issue 评论、Issue 正文、Link 里。

## 8. API

### 8.1 Members / Statuses / Issue Types / Fields

| 方法 | 路径 | 谁 | 作用 |
| --- | --- | --- | --- |
| GET | `/projects/:id/members` | Member | User 和 Agent 成员，含角色、Sponsor |
| POST | `/projects/:id/members` | Owner | `{kind:"user", email, role}` 或 `{kind:"agent", agentId, role, sponsorUserId?}` |
| PATCH | `/projects/:id/members/:kind/:actorId` | Owner | 改角色（不能写成 owner） |
| DELETE | `/projects/:id/members/:kind/:actorId` | Owner | 移除；Sponsor 约束见 §6.1.1 |
| POST | `/projects/:id/owner` | Owner | `{userId}` 转 Owner（必须 User） |
| GET | `/projects/:id/statuses` | Member | 按 position 列出 |
| POST | `/projects/:id/statuses` | Owner / Editor | `{name, type, position?}` |
| PATCH | `/projects/:id/statuses/:statusId` | Owner / Editor | 改名 / 改类型 / 排序 |
| DELETE | `/projects/:id/statuses/:statusId` | Owner / Editor | 使用中返回 409 `status_in_use` |
| GET/POST | `/projects/:id/issue-types` | Member / Owner·Editor | Issue Type 列表 / 创建 |
| PATCH/DELETE | `/projects/:id/issue-types/:typeId` | Owner / Editor | 改名 / 图标 / 颜色 / 排序 / default / 删除 |
| POST/DELETE | `/projects/:id/issue-types/:typeId/fields` | Owner / Editor | 给 Type 挂 / 摘字段、必填、顺序 |
| GET/POST | `/projects/:id/fields` | Member / Owner·Editor | 字段定义列表 / 创建 |
| PATCH/DELETE | `/projects/:id/fields/:fieldId` | Owner / Editor | 改名 / 选项 / 删除（有值 409） |
| GET | `/projects/:id` | Member | 含 `myRole`、成员数 |

### 8.2 Issues / Comments / Conversations

| 方法 | 路径 | 谁 | 作用 |
| --- | --- | --- | --- |
| GET/POST | `/projects/:id/issues` | Member / Owner·Editor | 列表 / 创建 |
| GET/PATCH/DELETE | `/projects/:id/issues/:issueId` | Member / Owner·Editor / 创建者·Owner | 详情 / 改 / 删 |
| GET/POST | `/projects/:id/issues/:issueId/comments` | Member / Owner·Editor | Issue 评论列表 / 发评论 |
| POST | `/projects/:id/issues/:issueId/assign` | Owner/Editor | Assign to Agent：Participant + 评论对话（可选唤醒） |
| GET/POST | `/projects/:id/conversations` | 登录 User | 我自己的项目对话列表 / 创建 |
| GET/POST | `/projects/:id/links?subjectKind=&subjectId=` | Member / Owner·Editor | 按 Issue 列 Link / 添加一条 |
| DELETE | `/projects/:id/links/:linkId` | Owner/Editor | 删除 Link |
| GET | `/projects/:id/activity` | Member | Project Activity |
| GET | `/inbox` | 登录 User | 我的 Attention |
| POST | `/inbox/:id/read`、`/inbox/read-all` | 登录 User | 标记已读 |
| GET | `/my-work` | 登录 User | 聚合视图 |

### 8.3 扩展现有接口

- `POST /api/conversations`：项目对话带 `contextProjectId`、`agentId`；Issue 评论对话由服务端懒创建。
- `POST /api/messages`：新增 `mentions?`、`references?`、`attachments?`、`wakeAgent?`。
- `GET /api/conversations` / `:id`：项目对话返回 `contextProjectId`、`agentId`、`unreadCount`；Issue 评论对话返回 Issue。
- `GET /api/files?projectId=` 继续列 Project 文件；Link 单独返回。

### 8.4 错误码

沿用 `ConversationError` / `ProjectError` 形状：

- `forbidden` 403：Viewer 写。
- `archived` 409：归档 Project 的写。
- `incognito_project` 422：Project 对话 + Incognito。
- `invalid_status` 422：Status 不属于该 Project。
- `status_in_use` 409：删除被 Issue 使用的 Status。
- `participant_invalid` 422：Participant 不是 Project Member。
- `agent_not_pickable` 422：Agent 不可选。
- `sponsor_has_agents` 409：移除仍 Sponsor Agent 的 User。
- `owner_must_be_user` 422：Agent 不能成为 Owner。
- `reply_depth` 422：回复的回复。

统一 404 `not_found`，不泄露对象存在。

### 8.5 Agent 工具

只在 Issue 评论对话的顶层 Agent 上提供；以 Agent Member 自己的角色鉴权，资源（Spending/Connection）用 Sponsor。

- `issue_schema` / `issue_read` / `issue_create` / `issue_update` / `issue_participant_add` / `issue_participant_remove` / `issue_delete` / `issue_assign_agent`。
- `link_add` / `link_remove`。
- `project_brief`：读/整体替换 Brief。
- `ask_user` / `subagent` / `timer` 等现有工具保留。

Agent 的提示里明确：它是 Project Member，不是某个 User 的 delegate；它的角色决定权限，Sponsor 决定资源；它不能改 Sponsor、不能归档、不能管理 Member；它在 Issue 评论里发言、参与 Issue。

## 9. Web

### 9.1 路由

- `/projects`：Project 列表、创建、归档区。
- `/projects/$projectId`：tabs：Issues、我的对话、Activity、Files、Members、Settings。
- `/projects/$projectId/issues/$issueId`：Issue Detail + 评论。
- `/inbox`：Attention / Inbox。
- `/my-work`：聚合视图。
- `/c/$conversationId`：个人 Conversation 或项目对话。

### 9.2 Project 首页

- 顶部：Project 名、我的角色、`New issue`、`New conversation`、`Invite member`。
- Issues 列表：Type 图标/颜色、标题、Status、Participants、Link 数、最近活动。
- 我的对话列表：标题、Agent、未读数、最近活动；只显示调用者自己的对话。

### 9.3 Issue 页面

- Header：标题、Type、Status、Participants、优先级、截止时间。
- 评论流：User 名/头像、Agent 名/徽标；@mention 高亮；一层回复；附件；折叠的 Agent 工具活动。
- Composer：`Comment`（不唤醒）、`Ask agent` / `@agent`（唤醒）；Agent 在跑时显示 working，提问时显示 waiting for you。
- 右侧/折叠：Activity、Links、Attachments、Participants。
- Viewer：只读，composer 禁用。

### 9.4 项目对话页面

- Header：标题、Agent、仅自己可见的提示。
- 消息：User / Agent 作者；引用 Issue / File 的 chip；附件。
- Composer：发送消息、`@` 引用 Issue 或 File。
- `Create issue`：从当前对话预填标题，创建后打开新 Issue；不保持绑定。

### 9.5 Inbox / My Work

- Inbox：mention/reply/assigned/question/run_failed；按 Project/reason/unread 过滤；已读。
- My Work：我参与的 Issue、我 Sponsor 的 Agent 的 Issue 评论。
- 项目对话的未读/Alert 仍在会话列表。

### 9.6 侧栏

- **Inbox**（置顶）。
- **My Work**。
- **Projects**（可折叠）：Issues / 我的对话 / 最近活动。
- **Conversations**（个人，`projectId null`）。
- **Scheduled Tasks**（不变）。
- 归档 Project 收在 “Archived”。

### 9.7 i18n

所有文案走 Paraglide；中英文都要有。新增 `comment_*`、`issue_*`、`issue_type_*`、`field_*`、`inbox_*`、`mention_*`、`attention_*`、`my_work_*`、`member_*`、`status_*`、`project_chat_*` 等 key。中文用户界面用 **评论**（Issue）与 **对话**（项目对话）。

## 10. 代码落点

| 位置 | 改动 |
| --- | --- |
| `packages/db/src/schema.ts` | `projectMember`；`issueType/fieldDefinition/issueTypeField/issueFieldValue`；`issueStatus/issue/issueParticipant`；`conversation.issueId/contextProjectId`；`conversationRead`；`message.author*`；`messageMention`；`messageReference`；`link`；`attention`；`projectEvent`；`limits.maxIssuesPerProject` |
| `packages/db/drizzle/0056_issue_comments.sql` | 改名 `thread_read` → `conversation_read`；删 `thread_participant`、`conversation.visibility`；收紧 Link / Attention / Project Event 的 CHECK |
| `packages/projects` | Member（User/Agent/Sponsor）、Status、Issue、Issue Type、Field Definition/Value、Link、Project Event、Attention 的函数；Project 角色谓词 |
| `packages/conversations` | Issue 评论列表/发送/回复/mention；项目对话创建/列表/未读；`RunHandle.thread/agentMember/issue`；引用注入 |
| `apps/api/src/projects.ts` | Members / Statuses / `GET /projects/:id` / 项目对话；Admin 转让 Owner |
| `apps/api/src/issues.ts` | Issue / Issue Type / Field / Status / Participant / Comment / Link / Assign 路由 |
| `apps/api/src/inbox.ts` | Inbox / My Work 路由 |
| `apps/api/src/conversations.ts` | `references`/`mentions`/`wakeAgent`；项目对话形状；`/conversations/:id` 兼容 |
| `apps/worker/src/runtime` | Issue 评论 + 项目对话上下文；`issue_*` / `link_*` 工具；Agent 身份 + Sponsor 资源；Run Activity |
| `apps/web` | Project 首页、Issue 评论页、项目对话页、Inbox/My Work、侧栏、i18n |
| `GLOSSARY.md` | Issue Comment、Project Conversation；更新 Project/Member/Agent/Sponsor/Issue/Participant/Activity/Link/Attention |
| `README.md` | 协作域功能、Issue 评论、项目对话、Status、Limits |

**包依赖**：Project Member / Status / Issue / Link / Event / Attention 在 `packages/projects`（L3）；`@orqestra/conversations`（L4）依赖它。`packages/projects` 不 import conversations；Attachment 的 `file_id` 不做 FK；Attention 的 `conversation_id/message_id` 只存 id，由 conversations 调用 projects 的函数写入。Run 结束后的 Activity 由 worker/api 调用 `projects.recordEvent(...)`。

## 11. Limits

`/console/limits` 增加：

- `maxIssuesPerProject`：默认 500（包括 done / canceled）。
- 现有 `maxProjectsPerUser`（20）与 `maxCollaboratorsPerProject`（20）保持不变；后者计 User + Agent 成员，UI 文案为 “Members”。
- 项目对话不设独立上限。
- Project 的 Usage 不设独立预算；Agent 的 Run 使用 Sponsor 的 Spending Limit；Issue 只做归集（`usage.issue_id`）。

## 12. 迁移与测试

**迁移 0056_issue_comments.sql**

1. `thread_read` 改名为 `conversation_read`，并改名主键与 FK 约束；行不丢。
2. 删除 `thread_participant`。
3. 删除 `conversation.visibility` 及其 CHECK。
4. 收紧 `attention` 的 reason / subject_kind CHECK。
5. 收紧 `link.subject_kind` 为 `issue`。
6. 收紧 `project_event` 的 kind / subject_kind CHECK。

**测试**

- DB：Member/Agent/Sponsor；默认 Status 与默认 Issue Type；Issue Type/字段定义/字段值的必填、类型、选项、person 校验；Issue 评论对话唯一；项目对话 owner-only；Viewer 403；归档只读；Link 形状/单对象挂载；Attention reason/subject 去重与已读；Project Event 顺序；Limits；迁移保留 `conversation_read`。
- API：Issue 评论、项目对话、Issues、Inbox/My Work、Activity、错误码。
- Worker：Issue 评论 + 项目对话上下文；工具按 Agent 角色；@mention 唤醒；Run Activity；项目对话不写 Activity。
- Web：`verify-orqestra` 走完 §13 的场景。

## 13. 分阶段

**A2. 协作域（本文）**

Issue 评论、项目对话、Issue Type + 自定义字段、Link、Attention/Inbox、Project Event、Web 首页/Issue 页/项目对话页/Inbox/My Work。决策用 Issue Type 或 Issue 评论表达。

**A2.1. 协作深化**

Pin（共享置顶）、Viewer 评论、Human @mention 通知细化、labels、relations（blocks/blocked by）、子项、saved views、成本视图、Agent 自发创建限流。

**B. Project Workspace**

一个 Project 一个长期 Sandbox + 可选 Volume；重要产物推 git / attach。

**C. Project Memory、Project Scheduled Task、Integration 默认 Project**

Memory Service 增加 Project 作用域；Scheduled Task 创建 Issue/评论；Integration Account 选择默认 Project；Project Recall 只搜本 Project。

**D. 实验执行层**

GPU、作业队列、实验登记、目标结果校验。

## 14. 已定的取舍

1. **Issue 是讨论的落点。** 每个 Issue 恰好一条隐藏评论对话；Project 不再有并行的多方对象。
2. **评论不是独立对象。** 它是 `message` 行；没有标题、可见性、参与者列表。
3. **一层回复。** 顶层评论加一层回复；删除父评论后回复留在顶层。
4. **项目对话 owner-only。** 每个 User 可以有很多条；其他 Member、Owner、Admin 都看不到。
5. **Agent 是 Project 的一等成员。** Owner 必须是 User；Editor/Viewer 可以是 Agent；同角色同权。
6. **决策不是独立对象。** 用 Issue（自定义 Issue Type `Decision`）或 Issue 评论里的一条结论表达。
7. **评论默认不唤醒 Agent。** @Agent / Ask agent 才唤醒。
8. **Attention 是 per-User 的 Inbox。** Agent 没有 Inbox，@Agent 走 Issue 评论 / Run。
9. **Activity 是 Project Event，消息是 Issue 的 transcript。** 项目对话不写 Activity。
10. **Project Run 用 Sponsor 的资源，不碰个人 Memory。** 共享知识放 Brief、Issue 评论、Issue 正文、Link。
11. **Link 只属于 Issue。** 一个 URL 只挂一个 Issue；文件作为消息 Attachment。
12. **Review 不是对象/策略。** 需要 sign-off 时用普通 Status（如 `Review`）+ 评论。
13. **不删 Conversation。** 它仍是 Run/Subagent/Question/Timer/Compaction/Sandbox 的载体。
14. **不做完整 Jira/Linear/Notion。** 没有固定 workflow、sprint、story point、依赖图、完整文档系统。
15. **Admin 不读内容。** 只看计数和元数据；项目对话对 Admin 也不可见。
16. **高危动作靠工具级确认，不靠身份禁令。**
17. **Issue 有 Type 和受控字段。** 默认 Task/Bug/Feature，Project 可定义受控字段；字段按 Type 挂载、必填、排序。

## 15. 参考

- Linear Agent Interaction Guidelines：https://linear.app/developers/aig
- Linear Conceptual model / Assigning issues：https://linear.app/docs/conceptual-model 、https://linear.app/docs/assigning-issues
- Linear comments：https://linear.app/docs/comment-on-issues
- GitHub issue comments：https://docs.github.com/en/rest/issues/comments
- Notion comments：https://www.notion.com/help/comments-mentions-and-reminders
- ChatGPT Projects：https://help.openai.com/en/articles/10169521-projects-in-chatgpt
- Claude Projects：https://support.claude.com/en/articles/9517075-what-are-projects
- GitHub: create issue from discussion：https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/creating-an-issue
- A2A Task/Link：https://a2a-protocol.org/latest/specification
