# Project 与 Work Item：设计

> 状态：草案 v3（2026-12-13）。v2 的 `assignee/delegate` 双轨与固定状态机已废弃；v3 采用 **Actor 模型**：User 和 Agent 都是 Project 的成员（Member），共享同一套角色和权限；Work Item 有参与者（Participant）、可配置的 Status、多条 Thread；Review 是 Project 的可选策略，不是固定流程。Phase A 已按 v1 实现；本文定义 Phase A2。术语最终以 `GLOSSARY.md` 为准。

## 1. 为什么加 Project，为什么 Work Item 是第一实体

现在的个人工作挂在 User 和 Conversation 上：

- `conversation` 只属于一个 User，`list` / `get` 全部以 `user_id` 过滤；别人（包括 Admin）看不到。
- `library_file` 属于 User，`scope` 只有 `pending` / `library` / `conversation`。
- 一个顶层 Conversation 拥有一个 Sandbox（`conversation.sandbox_id`），Sandbox 是临时 Workspace，随 Conversation 删除。
- Memory 按 User 分路径，Recall 只搜这个 User 自己的过往 Conversation。
- Scheduled Task 属于 User，每次 Firing 新开 Conversation 和新 Sandbox。

这适合“一个人和 Agent 聊天”，不适合“几个人和几个 Agent 围绕一个持续数周的项目协作”。v1 的 Project 解决了“共享作用域”，但仍然把 **Conversation 当作第一对象**：

- 每个 Collaborator 各开各的 Conversation；团队能看到彼此说过什么，但看不到“现在有哪几件事”。
- Conversation 是 append-only 的转录，不是契约：没有标题、验收标准、参与者、状态、产物、依赖。
- 并行工作碎成多条线程；交付物埋在消息里；谁在做、卡在哪、什么算完成，都要靠人读聊天记录。
- Agent 只是某一轮对话的回复者，不是团队成员；它没有自己的成员身份、角色、参与者关系和多线程工作界面。
- 通知以 Conversation 为单位；团队真正的注意力入口应该是“我参与的工作项”，而不是“哪个会话未读”。

缺失的是一层 **意图与责任**，以及一层 **Actor 身份**：

- **Work Item** 记录“要做什么、谁参与、当前什么状态、产出了什么、什么算完成”。
- **Actor** 让 User 和 Agent 都能以成员身份进入 Project，拥有角色、权限、参与者关系、通知和审计。

三层模型：

```
Project（作用域：Brief、成员、状态定义、文件、用量）
  └─ Work Item（工作单元：意图、参与者、状态、产物）
       ├─ Participant（User 或 Agent）
       ├─ Thread（Conversation；0..1 Agent）── Run / Subagent / Question
       └─ Activity（不可变事件：创建、状态、参与者、产物、Run、Review）
```

> 一个 Conversation 记录“说过什么”；一个 Work Item 记录“要做什么、谁参与、做到哪、交付了什么”。

参考：Linear 的 Issue + Agent Session、Notion 的 page/database row + Custom Agent、A2A 的 Task/Artifact。它们都把工作单元、执行单元、验收单元分层；Orqestra 在此之上把 Agent 提升为 Project 成员，而不是“人类 assignee 的 delegate”。

## 2. 目标与非目标

**目标（Phase A2）**

- Project 有两种 Member：User 和 Agent；角色 Owner / Editor / Viewer；**Owner 必须是 User**，Editor / Viewer 可以是 User 或 Agent。
- 同角色同权限：一个 Editor Agent 和一个 Editor User 能做同样的事——创建 Work Item、改状态、加参与者、评论、关闭；没有“Agent 不能 done”这类身份限制。
- Work Item：标题、Markdown 正文、Status、Participants（0..n，User/Agent）、优先级、截止时间、Artifacts、一条或多条 Thread、Activity。
- Status 是 Project 的数据：默认 Todo / Doing / Done 三个，Project 可以新增、改名、排序、删除自定义 Status；**没有固定流转矩阵**。
- Review 是 Project 的可选策略：默认关闭；开启后，Agent 把 Work Item 移到 `done` 类型 Status 时需要人类成员批准。它是策略，不是固定状态。
- 多人多 Agent：一个 Work Item 可以有多个 Participants 和多条 Thread；每条 Thread 最多一个 Agent；一条无 Agent 的 Discussion Thread 供人类讨论。Agent Team 是后续能力。
- 复用现有 Conversation / Run / Inbox / Question / Notification / Subagent / Sandbox；Project 首页默认 Board / List，不是 Conversation 列表。
- 保留 v1 的 Project 作用域：Project File、Brief、Usage、归档/彻底删除、Admin 只看元数据。
- 个人 Conversation、个人 Library、个人 Memory 完全不受影响。

**非目标（Phase A2）**

- Agent 作为 Project Owner（Owner 必须是 User）。
- 共享的多 Agent 单线程 / Agent Team 编排（A2.1 / 后续）。
- 固定的状态机、强制 review 流程、sprint、story point、自定义字段。
- 依赖图、子项（A2.1）。
- Project 级预算；Agent 的 Run 仍由 Sponsor 的 Spending Limit 约束。
- Work Item 在 Project 之间移动；Work Item 与个人作用域之间移动。
- Incognito Work Item；Project 不允许 Incognito。
- Viewer 评论/写；A2 仍只读（A2.1 再放开）。
- 实时协作（presence、光标、锁）。
- Project Memory、Project Recall、Project Scheduled Task、Integration 默认 Project（Phase C）。
- 实验执行层（GPU、作业队列、实验登记）（Phase D）。

## 3. 领域模型

新增术语，避免和现有术语冲突：

**Project Member**：
Project 的一个成员，身份是 User 或 Agent，角色是 Owner / Editor / Viewer。Owner 必须是 User；Editor / Viewer 可以是 User 或 Agent。**同角色同权限**：Agent 不是“工具”，而是和 User 一样的成员。一个 Project 恰好一个 Owner。
_Avoid_：Collaborator（v1 的旧词，本文仍可指“成员”但新代码用 Member）、participant（Participant 是 Work Item 级）。

**Agent Member**：
一个作为 Project Member 的 Agent：有自己的 `agent_id`、身份、头像、角色和参与者关系。它由 Owner / Editor 加入 Project；它有一个 **Sponsor**（见下）。它以自己的身份出现在消息、Activity、Usage.agentId 中，而不是“某个 User 的 delegate”。
_Avoid_：bot、delegate、worker。

**Sponsor**：
一个 Agent Member 背后的 User：该 Agent 的 Run 使用这个 User 的 Spending Limit 和外部 Connection，但 Agent 保持自己的身份。一个 Agent Member 在一个 Project 里恰好一个 Sponsor；Sponsor 必须是这个 Project 的 Owner / Editor。Sponsor 不是 Agent 的上级，只是资源与计费的归属。
_Avoid_：owner（Project Owner）、delegate。

**Work Item**：
Project 里的一件工作：标题、Markdown 正文、Status、Participants、优先级、截止时间、Artifacts、一条或多条 Thread、Activity。它属于且只属于一个 Project；创建后不能移动到别的 Project。所有 Project Member 可读；Owner / Editor 可写；Viewer 只读。
_Avoid_：Task（Scheduled Task 是另一种东西）、Ticket、Issue、Card。

**Participant**：
一个挂到 Work Item 上的 Project Member（User 或 Agent）。一个 Work Item 可以有 0..n 个 Participants；他们在“我的工作”和通知里出现，但 Participant 不是权限边界——权限仍由 Project 角色决定。任何 Owner / Editor 都可以加/移除 Participant。
_Avoid_：Assignee（v2 的旧概念）、owner、delegate。

**Work Item Status**：
一个 Project 自己定义的状态：名称、类型（`todo` / `active` / `done` / `canceled`）、位置。每个 Project 默认有 Todo / Doing / Done 三个；可以新增（如 Blocked、Review、Waiting）、改名、排序、删除。Status 只是 Work Item 的一个字段；**没有固定流转矩阵**，任何 Owner / Editor 都可以改，改完记 Activity。
_Avoid_：State（v2 的固定状态机）、workflow stage、column（Board 列是 Status 的视图）。

**Work Item Thread**：
一条挂到 Work Item 上的 Conversation，最多有一个 Agent。一个 Work Item 可以有多条 Thread：
- 一条 **Discussion Thread**（没有 Agent）供人类讨论；
- 每个参与的 Agent 一条自己的 Thread（有 Agent），它的 Run、Question、Subagent 都在里面；
- 需要更多 Agent 时，加 Participant 并创建对应 Thread。
Thread 内的消息记录作者（User 或 Agent）；Activity 聚合所有 Thread。
_Avoid_：Session、chat（chat 是 Project Chat）。

**Work Item Activity**：
Work Item 历史里的一条不可变事件：created、status_changed、participant_added、participant_removed、artifact_added、artifact_removed、thread_created、run_started、run_ended、review_requested、approved、changes_requested。评论不是 Activity；评论是 Thread 里的消息。UI 把 Activity 和所有 Thread 的消息合并成时间线。
_Avoid_：Comment、log、message。

**Work Item Artifact**：
挂在 Work Item 上的交付物：Project File、URL、pull request 或 document。一个 File 可以被多个 Work Item 引用；删除 Work Item 只删引用，不删 File。
_Avoid_：Attachment（Attachment 是 File 在一条消息里的出现）、output。

**Review Policy**：
Project 的一个可选开关（`project.requires_review`，默认 false）。开启后，**Agent** 把 Work Item 移到 `done` 类型 Status 时，系统只记 `review_requested`，不直接改 Status；需要一个人类成员（Editor / Owner）Approve 后才进入 done；人类成员自己移到 done 不需要该闸门。关闭时，Agent 和 User 一样可以直接移到 done。它是策略，不是固定流程。
_Avoid_：Workflow、approval state、review status（Review 可以是自定义 Status，但策略不是 Status）。

**Project**：
一段持续存在的共享工作空间，拥有 Members（User/Agent）、Work Items、Status 定义、Conversations、Files、Brief 和 Usage。Work Item 是第一实体；Project 的 Conversation 要么是某个 Work Item 的 Thread，要么是 Project Chat。Admin 不因为自己是 Admin 就能读内容。
_Avoid_：Workspace、Space、Folder、Team、Organization。

**Project Brief**：
Project 的一段 Markdown 描述，说明目标、范围、约定和当前结论。它是 **Project 级**上下文；Work Item 的正文是 **工作项级**意图。两者都会在 Work Item Thread 的 Run 开始时注入。
_Avoid_：Project memory、system prompt、Work Item body。

**Conversation**：
一条有序的消息序列。它可能是某个 Work Item 的 Thread（`work_item_id` 非空）、Project Chat（`project_id` 非空、`work_item_id` 为空），或个人的 Conversation（两者都为空）。Work Item Thread 可以被多个 Project Member 评论；消息记录作者，Run 记录是哪个 Actor 唤醒的。
_Avoid_：Session、thread（“Thread” 专指 Work Item 的 Conversation）、chat（Project Chat）。

### 3.1 关系图

```
Project
  ├─ Member (User | Agent; Owner 只能是 User)
  ├─ Status (Todo / Doing / Done / 自定义)
  ├─ Work Item (0..n)
  │    ├─ Participant (User | Agent, 0..n)
  │    ├─ Activity (0..n)
  │    ├─ Artifact (0..n) ──> Project File / URL / PR / Document
  │    └─ Thread (Conversation, 0..n; 0..1 Agent) ──> Run / Subagent / Question
  ├─ Conversation (Project Chat, 0..n; work_item_id = null)
  ├─ File (Project Library)
  └─ Brief / Usage
```

### 3.2 角色与权限

| 动作 | Owner（User） | Editor（User/Agent） | Viewer（User/Agent） | 非成员 | 平台 Admin |
| --- | --- | --- | --- | --- | --- |
| 看 Project、Work Item、Thread、Activity、Artifact | ✓ | ✓ | ✓ | ✗（404） | ✗（除非是成员） |
| 新建 Work Item | ✓ | ✓ | ✗（403） | ✗ | ✗ |
| 改标题、正文、Status、优先级、截止时间 | ✓ | ✓ | ✗ | ✗ | ✗ |
| 加/移除 Participant | ✓ | ✓ | ✗ | ✗ | ✗ |
| 创建 Thread / 加 Agent Participant | ✓ | ✓ | ✗ | ✗ | ✗ |
| 评论 / `@agent` / Ask agent | ✓ | ✓ | ✗（A2.1） | ✗ | ✗ |
| 移到 `done` 类型 Status | ✓ | ✓（Agent 在 review 开启时需人类批准） | ✗ | ✗ | ✗ |
| Approve / Request changes（review 策略） | ✓ | ✓（必须是人类成员） | ✗ | ✗ | ✗ |
| 删除 Work Item | ✓ | 创建者（User 或 Agent） | ✗ | ✗ | ✗ |
| 管理 Status（增删改排序） | ✓ | ✓ | ✗ | ✗ | ✗ |
| 加/移除 Member、改角色、转 Owner | ✓ | ✗ | ✗ | ✗ | ✗ |
| 归档 / 彻底删除 Project | ✓ | ✗ | ✗ | ✗ | ✗ |

- **同角色同权限**：上表的 Editor 一视同仁，不区分 User / Agent。Agent 没有额外的“只能到 review”“不能删除”限制。
- **Owner 必须是 User**：数据库约束 + 服务层校验；Agent 不能成为 Owner，也不能被转让 Owner。
- **Review 是策略**：只有 Project 开启 `requires_review` 时，Agent 的 done 变更才需要人类批准；人类成员自己 done 不经过它。
- **高危动作**：删除 Work Item、对外发布、付费等不可逆动作，不靠角色区分，而靠工具级确认 / `ask_user` / 审计；这不是 Work Item 状态机的一部分。
- **移除 Member**：如果被移除的 User 是某个 Agent Member 的 Sponsor，先改派 Sponsor 或移除该 Agent，否则 409 `sponsor_has_agents`；如果被移除的 Member 是 Participant，直接移除，Work Item 保留。

## 4. 数据模型

### 4.1 Project Member（由 `project_collaborator` 泛化）

```sql
-- 目标形状：把 v1 的 project_collaborator 重命名为 project_member，
-- user_id 改为 actor_id，增加 actor_kind 和 sponsor_user_id。
CREATE TABLE project_member (
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  actor_kind      text NOT NULL,              -- 'user' | 'agent'
  actor_id        text NOT NULL,              -- User 的 Polaris sub / Agent Definition id
  role            text NOT NULL,              -- 'owner' | 'editor' | 'viewer'
  -- Agent Member 的资源与计费归属；User Member 为 null
  sponsor_user_id text,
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

迁移：旧 `project_collaborator` 行复制为 `actor_kind='user'`、`sponsor_user_id=null`；删除旧表/旧索引。`projectRole` 改为按 `(actorKind, actorId)` 查询。

### 4.2 Project

```sql
ALTER TABLE project
  ADD COLUMN requires_review boolean NOT NULL DEFAULT false;
```

### 4.3 Status

```sql
CREATE TABLE work_item_status (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name        text NOT NULL,
  type        text NOT NULL,   -- 'todo' | 'active' | 'done' | 'canceled'
  position    integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name),
  CHECK (type IN ('todo','active','done','canceled')),
  CHECK (char_length(name) BETWEEN 1 AND 50)
);
CREATE INDEX work_item_status_project_idx
  ON work_item_status (project_id, position);
```

- 每个 Project 创建时插入 3 个默认 Status：`Todo`（todo, 0）、`Doing`（active, 1）、`Done`（done, 2）。
- 自定义 Status 可以是 `Blocked`（active）、`Review`（active/done）、`Waiting`（active）、`Canceled`（canceled）等。
- 删除一个 Status 时，如果还有 Work Item 使用它，返回 409 `status_in_use`；先把那些 Work Item 改到别的 Status。
- Status 只用于分组、筛选、Board 列和 `done` 语义；没有允许/禁止的转换。

### 4.4 Work Item

```sql
CREATE TABLE work_item (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  title           text NOT NULL,
  body            text NOT NULL DEFAULT '',   -- 目标、范围、验收标准；Markdown
  status_id       uuid NOT NULL REFERENCES work_item_status(id),
  created_by_kind text NOT NULL,              -- 'user' | 'agent'
  created_by_id   text NOT NULL,              -- Polaris sub / Agent Definition id
  priority        text NOT NULL DEFAULT 'normal',
  due_at          timestamptz,
  -- review 策略的轻量状态；不是 Work Item Status
  review_state    text NOT NULL DEFAULT 'none',
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (created_by_kind IN ('user','agent')),
  CHECK (priority IN ('low','normal','high','urgent')),
  CHECK (review_state IN ('none','requested','approved','changes_requested')),
  CHECK (char_length(title) BETWEEN 1 AND 200),
  CHECK (char_length(body) <= 20000)
);
CREATE INDEX work_item_project_idx
  ON work_item (project_id, status_id, updated_at DESC, id DESC);
CREATE INDEX work_item_creator_idx
  ON work_item (created_by_kind, created_by_id, updated_at DESC);
CREATE INDEX work_item_review_idx
  ON work_item (project_id, review_state) WHERE review_state <> 'none';
```

- `status_id` 必须属于同一个 Project；服务层校验，DB 测试覆盖。
- `review_state` 只在 Project `requires_review` 且 Agent 请求 done 时变成 `requested`；人类批准后 `approved`，请求修改后 `changes_requested`。它不是 Status，不参与 Board 列。

### 4.5 Participant

```sql
CREATE TABLE work_item_participant (
  work_item_id  uuid NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
  actor_kind    text NOT NULL,   -- 'user' | 'agent'
  actor_id      text NOT NULL,
  added_by_kind text NOT NULL,
  added_by_id   text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (work_item_id, actor_kind, actor_id),
  CHECK (actor_kind IN ('user','agent'))
);
CREATE INDEX work_item_participant_actor_idx
  ON work_item_participant (actor_kind, actor_id, work_item_id);
```

- Participant 必须是该 Project 的 Member；服务层校验。
- 创建 Work Item 时，创建者自动成为 Participant（写 `participant_added` 事件）。
- Participant 不是权限边界；一个 Viewer 可以是 Participant，但仍然只读。
- “我的工作” = 我是 Participant 的 Work Item（User 或 Agent 都可以）。

### 4.6 Activity

```sql
CREATE TABLE work_item_event (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_item_id uuid NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
  actor_kind   text NOT NULL,   -- 'user' | 'agent' | 'system'
  actor_id     text NOT NULL,
  kind         text NOT NULL,
  payload      jsonb NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (actor_kind IN ('user','agent','system')),
  CHECK (kind IN (
    'created','status_changed','participant_added','participant_removed',
    'artifact_added','artifact_removed','thread_created',
    'run_started','run_ended',
    'review_requested','approved','changes_requested'
  ))
);
CREATE INDEX work_item_event_item_idx
  ON work_item_event (work_item_id, created_at, id);
```

- 只插入，不更新/删除；Work Item 删除时级联。
- `payload` 例子：`{fromStatusId,toStatusId}`、`{actorKind,actorId}`、`{threadId}`、`{runId,outcome}`、`{artifactId}`、`{reviewDecision}`。

### 4.7 Artifact

```sql
CREATE TABLE work_item_artifact (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_item_id uuid NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
  kind         text NOT NULL,   -- 'file' | 'url' | 'pull_request' | 'document'
  file_id      uuid,            -- 不做外键：library_file 属于 conversations 包
  url          text,
  title        text NOT NULL DEFAULT '',
  created_by_kind text NOT NULL,
  created_by_id   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (kind IN ('file','url','pull_request','document')),
  CHECK ((kind = 'file' AND file_id IS NOT NULL AND url IS NULL)
      OR (kind <> 'file' AND file_id IS NULL AND url IS NOT NULL))
);
CREATE INDEX work_item_artifact_item_idx
  ON work_item_artifact (work_item_id, created_at, id);
```

- `file_id` 必须是同一个 Project 的 File；服务层校验。**不做外键**：`library_file` 属于 `packages/conversations`，Work Item 属于 `packages/projects`；加 FK 会让 L3 依赖 L4 的表。删除 File 时由 conversations / api 清掉引用。

### 4.8 Conversation / Message / Usage

```sql
-- 一个 Work Item 可以有多条 Thread（Discussion + 每个 Agent 一条）
ALTER TABLE conversation
  ADD COLUMN work_item_id uuid REFERENCES work_item(id) ON DELETE CASCADE;
CREATE INDEX conversation_work_item_idx
  ON conversation (work_item_id, created_at DESC)
  WHERE work_item_id IS NOT NULL;

-- 多人、多 Agent 线程：每条消息记录作者
ALTER TABLE message
  ADD COLUMN author_kind text,   -- 'user' | 'agent' | null（Agent 回复/系统）
  ADD COLUMN author_id text;
CREATE INDEX message_author_idx
  ON message (conversation_id, author_kind, author_id);

ALTER TABLE usage ADD COLUMN work_item_id uuid;
CREATE INDEX usage_work_item_idx ON usage (work_item_id, created_at);

ALTER TABLE limits
  ADD COLUMN max_work_items_per_project integer DEFAULT 500 NOT NULL;
```

- `conversation.work_item_id` 可为空（Project Chat / 个人会话）；一个 Work Item 有 0..n 条 Thread，不再有唯一索引。
- `conversation.agent_id`：Agent Thread 有值；Discussion Thread 为 null；Project Chat 可以有一个 Agent 或 null。
- `conversation.user_id`：Agent Thread 用 Sponsor 的 User id（计费/Connection 归属）；Discussion Thread 用创建者；访问仍由 Project Member 决定。
- `conversation.actor_id`：启动 Run 的 Actor（User sub 或 Agent id）；`usage.userId` 用 Sponsor，`usage.agentId` 用 Agent。
- `message.author_kind` / `author_id`：User 消息、Agent 回复都记录；旧消息为 null，UI 不显示作者，不回填。
- `usage.work_item_id`：普通 uuid，不做外键；Work Item 删除后历史 Usage 仍可查。

### 4.9 不可变规则

- `work_item.project_id` 创建时确定，之后不可改；Work Item 不能跨 Project 移动。
- `work_item.status_id` 必须属于同一个 Project；Status 由 Project 自己管理。
- Participant 必须是 Project Member；Sponsor 必须是同一个 Project 的 Owner / Editor。
- Agent Member 必须有 Sponsor；User Member 的 Sponsor 为 null。
- 一个 Project 恰好一个 Owner，且 Owner 是 User。
- 一个 Work Item 可以有 0..n 条 Thread；每条 Thread 最多一个 Agent；Thread 的 `agent_id` 固定。
- `message.author_kind` / `author_id` 对新的 User / Agent 消息必填；旧消息为 null。
- `work_item_event` 只插入，不更新/删除；Work Item 删除时级联。
- `work_item_artifact.file_id` 必须是同一个 Project 的 File；服务层校验。
- Review 策略只约束 Agent 的 done 变更；人类成员自己 done 不受它限制。

## 5. 访问规则

Work Item 没有自己的成员表；它的访问完全从 Project Member 派生。

### 5.1 可读

```sql
EXISTS (
  SELECT 1 FROM project_member pm
  WHERE pm.project_id = :projectId
    AND pm.actor_kind = :actorKind
    AND pm.actor_id = :actorId
)
```

- User 的 `actorKind='user'`、`actorId=userId`；Agent 的 `actorKind='agent'`、`actorId=agentId`。
- Work Item、Thread、Activity、Artifact 继承同一个判断。非成员对 Work Item 一律 404。
- 个人 Conversation 仍用 `conversation.user_id`；Project 的 Conversation 用 Project Member。

### 5.2 可写

```sql
EXISTS (
  SELECT 1 FROM project_member pm
  JOIN project p ON p.id = pm.project_id
  WHERE pm.project_id = :projectId
    AND pm.actor_kind = :actorKind
    AND pm.actor_id = :actorId
    AND pm.role IN ('owner', 'editor')
    AND p.state = 'active'
)
```

在可写之上，按 §3.2 的角色矩阵判断具体动作。**不再有 Agent 专属的额外限制**：Agent Editor 和 User Editor 一样，可以创建、改状态、加 Participant、删除自己创建的 Work Item。

### 5.3 落到现有代码

- `packages/projects` 的 `projectRole` / `readableProject` / `writableProject` 改为按 `(actorKind, actorId)`；所有调用点更新。
- `packages/conversations` 的 `owned()` / `ownedSubagent()` 对 Project Conversation 改用 Project Member；个人 Conversation 保持 `user_id`。
- Work Item 的删除、Thread 的停止/重试、Status 的增删改，走 Project 角色矩阵；不再有“Conversation 创建者或 Owner”的旧规则。
- `listProject` 只列 `work_item_id IS NULL` 的 Project Chat；Work Item Thread 由 `GET /projects/:id/items/:itemId` 返回。
- 关键风险：Project Member 的 `(actor_kind, actor_id)` 判断漏一个分支就是内容泄露。缓解：谓词只导出一次；DB 测试覆盖“非成员 404、Viewer 403、归档只读、Agent 与 User 同权、Sponsor 约束”。

## 6. 生命周期

### 6.1 创建 Project

- 事务：insert `project`；insert Owner 的 `project_member(actor_kind='user', role='owner')`；插入 3 个默认 Status。
- `requires_review` 默认 false。
- Project 名称、描述、Brief 不变。

### 6.2 成员

**加 User Member**：Owner 输入本实例邮箱；服务端在 `user` 表找；角色 Editor / Viewer；写 `project_member(actor_kind='user')`。

**加 Agent Member**：Owner 从可选的 Agent Definition 里选；角色 Editor / Viewer；Sponsor 默认当前 User（必须是 Owner / Editor）；写 `project_member(actor_kind='agent', actor_id=agentId, sponsor_user_id=sponsorId)`。
- Agent Member 进入成员列表、可以被 Participant、可以创建 Thread、可以有自己的 Run。
- Agent 的 Run 以 Sponsor 的 Spending Limit 和 Connection 运行；`usage.userId=sponsor`、`usage.agentId=agent`；消息/Activity 的 actor 是 Agent。
- Agent 不使用 Sponsor 的个人 Memory（Project 规则）。

**改角色**：Owner 可以改任意 Member 的角色（Owner 除外）；Editor / Viewer 可以是 User 或 Agent。
**移除 Member**：
- 如果被移除的 User 是某个 Agent 的 Sponsor：先改派 Sponsor 或移除该 Agent，否则 409 `sponsor_has_agents`。
- 如果被移除的是 Agent：停止它的 Thread 的 Run；Thread 保留，但只读；Participant 关系保留或清理？保留 actor 记录，UI 显示“已移除的 Agent”。
- Participant 关系不阻止移除；Work Item 保留。
**转 Owner**：只能转给一个 User Member；旧 Owner 变为 Editor；Agent 不能当 Owner。
**Admin 转 Owner**：只改元数据；目标必须是 User。

### 6.3 创建 Work Item

```
POST /api/projects/:id/items { title, body?, statusId?, participantIds?, priority?, dueAt? }
  → 校验 Project 可写
  → statusId 默认第一个 todo 类型 Status；必须是同一个 Project
  → insert work_item(created_by_kind/current actor)
  → 创建者自动成为 Participant，写 created / participant_added
  → 返回 id
```

- 创建时不自动创建 Thread，也不自动启动 Agent。
- `participantIds` 可以是 User 或 Agent 的 Member；服务层校验它们属于同一个 Project。
- Agent Editor 也可以创建 Work Item；`created_by_kind='agent'`。
- `conversationId?` 用于“Project Chat 转 Work Item”：Conversation 必须是同一个 Project、`work_item_id IS NULL` 的 Project Chat；创建 Item 后把它（含 Subagent 树）的 `work_item_id` 设为该 Item。创建与绑定在同一个事务里完成；失败则 Item 不落库。见 §10.6。

### 6.4 Participant

```
POST   /api/projects/:id/items/:itemId/participants { actorKind, actorId }
DELETE /api/projects/:id/items/:itemId/participants/:actorKind/:actorId
```

- Owner / Editor 可加/移除；Participant 必须是 Project Member。
- 写 `participant_added` / `participant_removed`；通知被加的人/Agent。
- 不改变 Status；不启动 Run。
- 一个 Viewer 可以是 Participant，但只读；Agent Participant 可以有自己的 Thread。

### 6.5 Thread

```
GET  /api/projects/:id/items/:itemId/threads
POST /api/projects/:id/items/:itemId/threads { agentId? }
```

- `agentId` 为空：创建 Discussion Thread（`conversation.agent_id=null`，`work_item_id` 设置，`user_id=当前 User`；Agent 不能创建 Discussion Thread，返回 422 `discussion_needs_user`）。
- `agentId` 有值：该 Agent 必须是 Work Item 的 Participant（先加 Participant；`@agent` 可以自动加），创建该 Agent 的 Thread（`conversation.agent_id=agentId`，`user_id=Agent 的 Sponsor`，`actor_id=null`；第一次 Run 启动时设为发起者）。
- 一个 Work Item 可以有多个 Agent Thread；同一 Agent 是否允许多条 Thread？A2 允许一条 / 一个 Agent，服务层可限制为一条；Agent Team 后续再放开。
- 线程里显示系统行“Thread started”；写 `thread_created`。
- Thread 的 `work_item_id` 创建后不可改；Thread 不能移到另一个 Work Item。
- Discussion Thread 可以评论、@agent；`@agent` 会打开/创建该 Agent 的 Thread，并把该消息路由过去。

### 6.6 Status 与 Review

**Status 变更**

```
PATCH /api/projects/:id/items/:itemId { statusId }
```

- 任何 Owner / Editor（User 或 Agent）都可以改；没有固定转换表。
- 写 `status_changed`（from/to）；通知 Participants。
- 改到 `done` 类型 Status 时：
  - 如果 `project.requires_review=false`：直接改；`review_state='none'`。
  - 如果 `requires_review=true` 且 actor 是 Agent：不直接改，`review_state='requested'`，写 `review_requested`，通知人类 Owner/Editor；Status 保持原样。
  - 如果 `requires_review=true` 且 actor 是人类成员：直接改（人类自己就是 review）；`review_state='none'`。
- 人类成员 Approve：读取最近一次 `review_requested` 的 `targetStatusId`，把 `status_id` 改到该 done 类型 Status；`review_state='approved'`；写 `approved`。
- 人类成员 Request changes：`review_state='changes_requested'`；写 `changes_requested`；Status 保持原样；Agent 可以在自己的 Thread 里继续改。
- 人类成员可以直接把 `review_state` 重置为 `none`（例如取消 review 要求）；写事件。
- Review 是策略，不是 Status；团队仍可以自定义一个 Review Status 用于看板，但策略判断看 `type='done'` 与 `review_state`，不看 Status 名称。

**Status 管理**

```
GET    /api/projects/:id/statuses
POST   /api/projects/:id/statuses { name, type, position? }
PATCH  /api/projects/:id/statuses/:statusId { name?, type?, position? }
DELETE /api/projects/:id/statuses/:statusId
```

- Owner / Editor 可管理；Agent 也可以（同权）。
- 删除一个被 Work Item 使用的 Status → 409 `status_in_use`；先改到别的 Status。
- 至少保留一个 Status；默认 3 个。
- 重排 position；Board 按 position 显示。

### 6.7 评论与唤醒

Work Item Thread 是多人、多 Agent 共用的；不是每条消息都应该唤醒 Agent。

- **Comment**：默认 `wakeAgent=false`。消息立即写入 Thread，记录 `message.author_kind/author_id`；不启动 Run，也不进入 Inbox。当前有 Run 在跑时，Agent 在下一步的线程历史里看到它；否则等下一次 Run 的历史。
- **Ask agent / `@agent`**：`wakeAgent=true`。在 Discussion Thread 里 `@agent` 会把消息路由到该 Agent 的 Thread（必要时创建），并唤醒它；在 Agent Thread 里 `@agent` 唤醒该 Thread 的 Agent。
- **Agent 回复**：写入自己的 Thread；`author_kind='agent'`、`author_id=agentId`；UI 标记为 Agent。
- **多个 Agent**：每个 Agent 有自己的 Thread；Activity 聚合；Discussion Thread 里可以 `@agent` 切换。共享的多 Agent 单线程是 A2.1 / Agent Team。
- **ActorId / Usage**：启动 Run 的 Actor 记录在 `conversation.actor_id`；`usage.userId` 用 Sponsor，`usage.agentId` 用 Agent；中途送达的输入不改变当前 Run 的计费归属。

### 6.8 Activity 与通知

- Activity 记录状态、参与者、Thread、Artifact、Run、Review；评论是 Thread 消息；UI 合并成时间线。
- 通知 / Alert 以 Work Item 为单位：participant added、status changed、review requested、approved、changes requested、run failed、thread created。
- “我的工作” = 我是 Participant 的 Work Item（User）或我作为 Agent 参与的 Work Item（Agent 自己的视角，不需要浏览器 Alert）。
- 现有 Conversation 的 Unread / Alert 保留给个人会话和 Project Chat；Work Item 的 attention 由 Activity、review_state 和未读消息派生；A2 不新增 per-item unread 表。

### 6.9 归档与删除

**归档 Project**（Owner）：`state='archived'`；停止所有 Run；Work Item/Thread/Activity/Artifact 可读；写操作 409 `archived`。

**取消归档**：回到 `active`；Work Item 保持原 Status；不自动恢复暂停的任务。

**删除 Work Item**（创建者或 Owner；创建者可以是 Agent）：
- 停止所有 Thread 的 Run（含 Subagent）。
- 删除 Thread 的 Conversation 树（子会话、Attachment、`pending` / `conversation` 范围的 File 和对象）。
- 级联删除 `work_item_event`、`work_item_artifact`、`work_item_participant`；**不删除** Project File。
- 删除 `work_item` 行；Usage 保留 `work_item_id`。
- 单条 Work Item 删除是同步操作；Project 彻底删除仍是后台任务。

**彻底删除 Project**（Owner，先归档）：
1. `state='deleting'`；拒绝一切读写。
2. 对每个 Work Item：停止残留 Run，删 Thread、Subagent、Attachment、`pending`/`conversation` File；删 Activity、Artifact、Participant 行。
3. 删除 Project Workspace 的 Sandbox（释放 Volume），再删 Volume（Phase B）。
4. 收集 Project Library File 的对象 key，删对象，再删 `library_file` 行。
5. 删 Project Memory（Phase C）、Scheduled Task、Member 和 `project` 行。
6. 失败重试；`deleting` 保持到成功。Usage 不删。

## 7. Project 作用域

| 现有概念 | 变化 |
| --- | --- |
| Member | 新表 `project_member`：User 或 Agent，角色 Owner/Editor/Viewer；Owner 必须是 User |
| Status | 新表 `work_item_status`：每个 Project 默认 Todo/Doing/Done，可自定义；不是固定状态机 |
| Work Item | 新实体；第一工作对象；有 Participants、Status、Threads、Activity、Artifacts |
| Participant | 新的关联：Work Item 上的 User/Agent；不是权限边界 |
| Conversation | 可以是 Work Item Thread（`work_item_id` 非空）、Project Chat（`project_id` 非空、`work_item_id` 空）或个人会话（都空）；一个 Work Item 可有多条 Thread |
| Library File | 可以属于 Project；Work Item Artifact 引用 Project File；删除 Work Item 不删 File |
| Scheduled Task | Phase C：Project Scheduled Task 创建 Work Item；Firing 的 Thread 就是 Work Item Thread |
| Memory | A2 不变：Project Work Item 不读写任何个人 Memory，也不启用 Recall |
| Recall | A2 不变；Phase C 做 Project 作用域 |
| Usage | 每个 Work Item Run 记录 `project_id`、`work_item_id`、`agent_id`；Spending Limit 按 Sponsor User |
| Sandbox | Phase B：Project 的 Thread 共用 Project Workspace，`workdir` 按 Thread 分开 |
| Incognito | Project / Work Item 不允许 Incognito（422 `incognito_project`） |
| Integration Session | Phase C：Integration Account 可以选择默认 Project / Work Item；A2 仍开个人 Conversation |
| Agent / Model / Skill / MCP / Search / Parse | 不变，仍是 Admin 的全局配置；Agent Member 只是把它加入 Project |

**为什么 Project 里不碰个人 Memory**：Memory 按 User 分路径，Run 会把 Memory Index 和内容注入模型。如果 Work Item Thread 沿用 Sponsor 的个人 Memory，同一个共享 Thread 里其他 Member 就可能从 Agent 的回复中读到 Sponsor 的私人记忆。这不是权限配置能修好的，是语义冲突。Project 的知识放在 Brief、Work Item 正文、评论和 Artifact 里；等 Memory Service 支持 Project 作用域，再让 Project Run 使用共享 Memory。

## 8. Project Workspace（Phase B）

### 8.1 形状

- 一个 Project 一个长期存在的 Sandbox，记在 `project.sandbox_id`。第一次有 Work Item Thread / Project Chat 需要时创建；之后所有 Thread 和 Subagent 都用它。
- Sandbox 空闲时会 stop（orrery 默认 900 秒），start 后根文件系统和 `/workspace` 原样还在；只有删除 Sandbox 才丢。
- 可选 Volume 挂在 `/data`，放必须跨 Sandbox 重建存活的数据（数据集、模型、实验产物）。不把 `/workspace` 整体放在 Volume 上：orrery 的 Volume 经 FUSE，写比本地盘慢 2.5–16 倍，代码、构建和 git 仓库应留在 Sandbox 自己的文件系统里。
- 一个 Volume 同一时间只能被一个 Sandbox 持有，所以不采用“每个 Conversation 一个 Sandbox 共用 Volume”的形状；共用的是 Project 的 Sandbox 本身。

### 8.2 工作目录约定

```
/workspace                              Project 根，所有 Thread 共享
/workspace/items/<workItemId>/          某个 Work Item 的默认目录
  threads/<conversationId>/             某条 Thread 的默认 cwd
    subagents/<id>/                     它的 Subagent 的默认 cwd
/workspace/chats/<conversationId>/      Project Chat 的默认 cwd
/data                                   可选 Volume，放数据
```

Phase B 对 Work Item Thread 的 `workdir()` 改为 `/workspace/items/<itemId>/threads/<conversationId>`，Project Chat 改为 `/workspace/chats/<conversationId>`，Subagent 改为 `<root>/subagents/<subId>`。Agent 的提示里写明：共享根是 `/workspace`，仓库可以 clone 在根下；默认 cwd 是自己的目录，动别人的仓库用 git worktree。

### 8.3 并发与信任边界

所有 Project Thread 的 Exec 跑在同一个 Sandbox 里：进程、端口、文件系统都共享。这是刻意的——Project 是协作单元，Member 是互相信任的人/Agent。风险与约定：

- 两个 Thread 同时改同一个文件仍可能冲突。默认 cwd 分开、git worktree、分支提交是约定的缓解办法，不是强隔离。
- 一个 Member 可以看到另一个 Member 在 Project 里的文件。这是共享 Project 的定义，不是越权。
- 一个 Agent Thread 可以读到 Project Brief、它的 Work Item 正文、Participants、Artifacts、Activity；读不到 Sponsor 的个人 Memory（A2 就不注入）。
- 多个 Agent 各自在自己的 Thread 工作，共享 Project Sandbox；冲突按 git worktree/分支处理。

如果以后需要“Project 内也隔离”，再考虑每 Thread 一个 Sandbox + 只读 Resource 共享数据；不在第一版。

### 8.4 生命周期

- 创建：`ensureProjectSandbox(projectId)` 在 `project` 行的锁里 claim：没有 `sandbox_id` 就创建（带 label 和可选 volume），有就 start（如果 stopped），失败就重建。
- Work Item / Thread 删除不删 Project Sandbox。只有 Project 彻底删除才删。
- Sandbox 丢失（`failed` / `workspace_lost`）：`ensureProjectSandbox` 重建一个新的；`/workspace` 丢失，`/data` 卷还在。重要产物要推到 git 或 attach 进 Library。
- Phase B 需要给 `@orqestra/integrations` 的 orrery client 补 `volumes` 和 `labels` 字段。

## 9. API

全部在 `/api/projects` 和 `/api/work-items` 下，使用现有 `signedIn` 和 zod 校验。

### 9.1 Members

| 方法 | 路径 | 谁 | 作用 |
| --- | --- | --- | --- |
| GET | `/projects/:id/members` | Member | User 和 Agent 成员，含角色、Sponsor |
| POST | `/projects/:id/members` | Owner | `{kind:"user", email, role}` 或 `{kind:"agent", agentId, role, sponsorUserId?}` |
| PATCH | `/projects/:id/members/:kind/:actorId` | Owner | 改角色（不能写成 owner） |
| DELETE | `/projects/:id/members/:kind/:actorId` | Owner | 移除；Sponsor 约束见 §6.2 |
| POST | `/projects/:id/owner` | Owner | `{userId}` 转 Owner（必须 User） |

### 9.2 Statuses

| 方法 | 路径 | 谁 | 作用 |
| --- | --- | --- | --- |
| GET | `/projects/:id/statuses` | Member | 按 position 列出 |
| POST | `/projects/:id/statuses` | Owner / Editor | `{name, type, position?}` |
| PATCH | `/projects/:id/statuses/:statusId` | Owner / Editor | 改名 / 改类型 / 排序 |
| DELETE | `/projects/:id/statuses/:statusId` | Owner / Editor | 使用中返回 409 `status_in_use` |
| PATCH | `/projects/:id` | Owner / Editor | `{requiresReview}` 开关 Review Policy |

### 9.3 Work Items

| 方法 | 路径 | 谁 | 作用 |
| --- | --- | --- | --- |
| POST | `/projects/:id/items` | Owner / Editor | `{title, body?, statusId?, participantIds?, priority?, dueAt?, conversationId?}` |
| GET | `/projects/:id/items` | Member | 列表；`?status=&participant=&q=&limit=&cursor=` |
| GET | `/projects/:id/items/:itemId` | Member | 详情：Work Item、Status、Participants、Threads、Activity、Artifacts |
| PATCH | `/projects/:id/items/:itemId` | Owner / Editor | 改 title/body/statusId/priority/dueAt；Status 变更走 §6.6 |
| DELETE | `/projects/:id/items/:itemId` | 创建者 / Owner | 删除 Work Item 及其 Thread/Activity/Artifact 引用 |
| POST | `/projects/:id/items/:itemId/participants` | Owner / Editor | `{actorKind, actorId}` |
| DELETE | `/projects/:id/items/:itemId/participants/:actorKind/:actorId` | Owner / Editor | 移除 Participant |
| GET | `/projects/:id/items/:itemId/threads` | Member | 列出 Thread（Discussion / Agent） |
| POST | `/projects/:id/items/:itemId/threads` | Owner / Editor | `{agentId?}` 创建 Thread |
| POST | `/projects/:id/items/:itemId/review` | 人类 Owner / Editor | `{decision:"approve"\|"changes", comment?}` |
| POST | `/projects/:id/items/:itemId/artifacts` | Owner / Editor | `{kind, fileId?, url?, title?}` |
| DELETE | `/projects/:id/items/:itemId/artifacts/:artifactId` | 添加者 / Owner | 删除引用，不删 File |
| GET | `/work-items` | 登录 User | 跨 Project 的 My Work；`?participant=me&sponsor=me&review=requested&status=...` |
| GET | `/projects/:id/chats` | Member | Project Chat（`work_item_id IS NULL`） |

### 9.4 扩展现有接口

- `POST /api/conversations` 的 body 增加 `workItemId?`、`agentId?`、`threadKind?`；`incognito` 与 `workItemId` 同时出现 422 `incognito_project`。
- `POST /api/messages` 的 body 增加 `workItemId?`、`threadId?`、`wakeAgent?`、`agentId?`：
  - 没有 `conversationId`、有 `workItemId` 时，确保 Thread 存在（Discussion 或 Agent Thread），再发消息；
  - `wakeAgent=false`（默认评论）只写消息，不排 Run；
  - `wakeAgent=true`（`@agent` / Ask agent）排 Run；
  - `projectId` / `workItemId` / `threadId` 必须一致，否则 422。
- `GET /api/conversations` 每项增加 `workItemId`、`workItemTitle`、`agentId`、`threadKind`。
- `GET /api/conversations/:id` 增加 `workItem: { id, title, statusId, statusName } | null`、`threadKind`、`agent`。
- `GET /api/files?projectId=` 继续列 Project 文件；Work Item Detail 的 Artifacts 单独返回。
- `GET /api/files/:id` 和 `DELETE /api/files/:id` 按 File 的 owner 判断：个人看 `user_id`，Project 看 Member 角色。

错误码沿用 `ConversationError` / `ProjectError` 的形状，新增：

- `forbidden`（403）：Viewer 写；非人类成员做 review；非创建者 / Owner 删 Work Item。
- `archived`（409）：对归档 Project 的写。
- `incognito_project`（422）：Project / Work Item + Incognito。
- `invalid_status`（422）：Status 不属于该 Project。
- `status_in_use`（409）：删除被 Work Item 使用的 Status。
- `participant_invalid`（422）：Participant 不是 Project Member。
- `discussion_needs_user`（422）：Agent 尝试创建没有 Agent 的 Discussion Thread。
- `agent_not_pickable`（422）：Agent 不可选。
- `sponsor_has_agents`（409）：移除的 User 仍是一个 Agent 的 Sponsor。
- `review_required`（409）：Agent 的 done 变更需要人类批准；返回 `review_state='requested'`。
- `not_reviewer`（403）：不是人类 Owner / Editor 却想 Approve。
- `work_item_not_found` 不单列；统一 404 `not_found`，不泄露存在。

### 9.5 Agent 工具

只在 Agent Thread 的顶层 Agent 上提供；以 **Agent Member 自己的角色** 鉴权，资源（Spending Limit、Connection）用 Sponsor。

- `work_item_read`：读当前 Work Item、正文、Status、Participants、Artifacts、最近 Activity、Thread 列表。
- `work_item_update`：改 title/body/statusId/priority/dueAt；Status 变更受 review 策略约束；没有“不能 done”的身份限制。
- `work_item_participant_add` / `work_item_participant_remove`：加/移除 Participant（必须是 Project Member）。
- `work_item_thread_list` / `work_item_thread_create`：列/创建 Thread；可以创建其他 Agent 的 Thread（同权）。
- `work_item_comment`：在 Thread 里留一条面向人的进度说明，不结束 Run。
- `work_item_attach`：挂 Project File / URL / PR / document 作为 Artifact。
- `work_item_request_review`：当 Project 开启 review 时，请求人类批准 done；不能自己 Approve。
- `work_item_create_subitem`（A2.1）：只在父 Work Item 下，受 Limits；不能创建顶层 Work Item？A2 允许 Agent Editor 创建顶层 Work Item（同权），但 Agent 自主创建可能刷屏；用 Limits/预算兜底，而不是身份禁令。
- `project_brief`：保留，读/整体替换 Brief。

Agent 的提示里明确：它是 Project Member，不是某个 User 的 delegate；它的角色决定权限，Sponsor 决定资源；它不能改 Sponsor、不能把 Project 归档、不能管理 Member；它可以使用和它角色相同的 Work Item 操作。

## 10. Web

### 10.1 路由

- `/projects`：Project 列表、创建、归档区；显示 Board 摘要 / 未完成计数。
- `/projects/$projectId`：Overview（Brief）、**Board**、**List**、Members、Statuses、Files、Usage、Settings。默认进入 Board。
- `/projects/$projectId/items/$itemId`：Work Item Detail。
- `/my-work`：跨 Project 的 My Work（我是 Participant 的 Work Item、review requested、我的 Agent 的 Thread）。
- `/c/$conversationId`：Thread / 个人会话；如果是 Work Item Thread，顶部显示 Work Item 面包屑和 Status。
- Project Chat 在 `/projects/$projectId` 的 Chat tab 或 “Start a chat” 进入；没有 `work_item_id`。

### 10.2 Project 首页

- 顶部：Project 名、状态、我的角色；`New work item`；`Start a chat`；`Invite member`。
- **Board**：列来自 Project 的 Status（默认 Todo / Doing / Done；自定义 Blocked / Review / Waiting 等）；卡片显示标题、Participants（User/Agent 头像）、Artifacts 数、review badge、最近活动。
- **List**：标题、Status、Participants、最近活动、Artifacts、成本（A2.1）。
- 过滤：My items / My agents / Review requested / All；搜索标题/正文。
- 拖拽改 Status 可选；没有固定转换限制；如果 Agent 的 done 触发 review，卡片显示 “Awaiting review”，不直接移动。
- Members / Statuses / Brief / Files / Usage / Settings 收在 tab。

### 10.3 Work Item Detail

- Header：标题、Status 下拉、Participants（可加 User/Agent）、priority、due、创建者；操作：Add participant、New thread、Delete。
- 左侧/主列：正文（目标、范围、验收标准，可编辑）、Artifacts（文件/URL/PR/文档）、Activity（不可变时间线）、Threads（Discussion + 每个 Agent 的 Thread，tab 或折叠）。
- Thread：消息作者显示 User 或 Agent；composer 有 `Comment` 和 `Ask agent` / `@agent`；`Comment` 不唤醒，`Ask agent` 唤醒；Agent 在跑时显示 working，提问时显示 waiting for you。
- Review：如果 `review_state='requested'`，显示 Approve / Request changes（仅人类 Owner/Editor）；Approve 后 Status 进入 done 类型。
- Viewer 或归档 Project：只读；composer 禁用。
- Agent 消息标记为 AI；人消息显示作者名/头像；多个 Agent 的 Thread 用 Agent 名区分。

### 10.4 My Work / Inbox

- 跨 Project 列表：我参与的 Work Item、我 Sponsor 的 Agents 参与的 Work Item、Review requested、My agents 的 Thread、Blocked / 自定义 Status、Recently done。
- 通知 / Alert 以 Work Item 为单位：participant added、status changed、review requested、approved、changes requested、run failed、thread created。
- 现有 Conversation 的 Unread / Alert 保留给个人会话和 Project Chat；Work Item 的 attention 由 Activity、review_state 和未读消息派生。

### 10.5 侧栏

- **My Work**（置顶或靠近顶部）。
- **Projects**（可折叠）：展开是 Board / My items / 最近 Work Items。
- **Conversations**（个人，`projectId null`）。
- **Scheduled Tasks**（不变）。
- 归档 Project 收在 “Archived” 里。
- Project Chat 放在 Project 页的 Chat tab，不在侧栏为每个 Chat 建一项。

### 10.6 从 Chat 转 Work Item

- Project Chat 的详情页/侧栏有 “Convert to work item”。
- 转换：创建 Work Item（title 取 Conversation title，body 空白或由人补；Status 取第一个 active 类型，否则第一个 `todo`；创建者 Participant），把现有 Conversation 的 `work_item_id` 设为该 Item，并在同一事务里把该 Conversation 树（含 Subagent）的 `work_item_id` 一起设置；写 `created` 事件。
- 转换只接受同一个 Project、`work_item_id IS NULL` 的 Project Chat；Thread 一旦绑定，不能移到另一个 Work Item。
- 这是保留“先聊清楚、再立工作项”的路径。

### 10.7 i18n

所有文案走 Paraglide；中英文都要有。新增 `work_item_*`、`my_work_*`、`member_*`、`status_*`、`thread_*`、`review_*`、`board_*` 等 key。

## 11. 代码落点

| 位置 | 改动 |
| --- | --- |
| `packages/db/src/schema.ts` | `projectMember`（替代 `projectCollaborator`）、`workItemStatus`、`workItem`、`workItemParticipant`、`workItemEvent`、`workItemArtifact`；`project.requiresReview`；`conversation.workItemId`；`message.authorKind/authorId`；`usage.workItemId`；Limits |
| `packages/db/drizzle/0052_work_items.sql` | 重命名/泛化 `project_collaborator`；建 Status / Work Item / Participant / Event / Artifact；加列、索引；为现有 Project 插入默认 Status；无 Work Item 回填 |
| `packages/projects` | Project Member（User/Agent/Sponsor）、Status CRUD、Work Item CRUD、Participant、Review、Artifact 行；复用 Project 角色谓词；不新建包 |
| `packages/conversations` | `start`/`send` 接受 `workItemId`/`threadId`/`agentId`；多 Thread；`message.authorKind/authorId`；`wakeAgent`；Agent Run 用 Sponsor 资源；Run 结束/Question/失败记 Activity；删除 File 清 Artifact 引用 |
| `apps/api/src/work-items.ts` | Work Item / Status / Participant / Thread / Review / My Work 路由；`app.ts` 注册 |
| `apps/api/src/projects.ts` | `/members` 取代 `/collaborators`；User/Agent 成员；Sponsor；默认 Status |
| `apps/api/src/conversations.ts`（含 `/messages`）、`files.ts` | `workItemId`/`threadId`/`agentId`/`wakeAgent`；403/409/422；Thread 权限 |
| `apps/worker/src/runtime` | Work Item + Thread 上下文注入；Agent 工具；Agent 身份 + Sponsor 资源；Review 策略；没有固定状态转换 |
| `apps/web` | Board / List、Item Detail、Members、Statuses、My Work、Project Chat、侧栏、Thread tabs、i18n |
| `GLOSSARY.md` | Project Member、Agent Member、Sponsor、Work Item、Participant、Status、Thread、Review Policy；更新 Project / Brief / Conversation / Alert / Inbox / Wake / Turn / Run |
| `README.md` | 功能、Status/Review 策略、Limits 说明 |

**包依赖**：Project Member / Status / Work Item 放在 `packages/projects`（L3）；`@orqestra/conversations`（L4）依赖它。`packages/projects` 只读写 Project / Member / Status / Work Item / Participant / Event / Artifact 表；不 import conversations。`work_item_artifact.file_id` 不做 FK，由 conversations / api 校验。Run 结束后的 Activity 由 api / worker 组装层调用 `projects.recordRun(...)`；不要为了回调把 conversations 塞进 projects 下面。等逻辑明显膨胀，再抽 `packages/work-items`（L3.5）。

**为什么不把 Work Item 做成 Conversation 的字段**：Conversation 是 append-only 转录、有 Run/Subagent/Question/Timer/Compaction；如果给它加 title/participants/status/artifact，它同时承担“聊天”和“工单”，个人会话也会被污染。Work Item 是独立的壳，Conversation 仍然是执行 Thread；这是最小改动，也保留了个人聊天。**不要删掉 Conversation。**

## 12. Limits

`/console/limits` 增加一项：

- `maxWorkItemsPerProject`：默认 500（包括 done / canceled；防止一个 Project 无限膨胀）。

现有 `maxProjectsPerUser`（20）和 `maxCollaboratorsPerProject`（20）保持不变；后者现在计 User + Agent 成员，UI 文案改为 “Members”。Project 的 Usage 不设独立预算；Agent 的 Run 使用 Sponsor 的 Spending Limit。Work Item 只做归集（`usage.work_item_id`）。A2.1 如需限制 Agent 自发创建，再加 `maxAgentCreatedItemsPerRun`（默认 5）和 `maxThreadsPerWorkItem`（默认 20）。

## 13. 迁移与测试

**迁移**

- 0052：
  1. 将 `project_collaborator` 泛化为 `project_member`：`actor_id`、`actor_kind`、`sponsor_user_id`；旧行 backfill `actor_kind='user'`。
  2. `project.requires_review` 默认 false。
  3. 建 `work_item_status`、`work_item`、`work_item_participant`、`work_item_event`、`work_item_artifact`。
  4. `conversation.work_item_id`（可多行）；`message.author_kind/author_id`；`usage.work_item_id`；`limits.max_work_items_per_project`。
  5. 为每个现有 Project 插入默认 Status（Todo/Doing/Done）。
- 不回填：现有 Project Conversation 的 `work_item_id` 保持 `null`，作为 Project Chat；现有 `usage.work_item_id` 为 null；旧 `message.author_*` 为 null。
- 回滚：删列删表；Work Item 数据会丢，Project 和个人的数据不受影响。

**测试**

- DB：Project Member 的 User/Agent 同权；Owner 必须 User；Sponsor 约束；默认 Status；Status 同 Project；Status 删除使用中 409；Work Item CRUD；Participant 必须是 Member；多 Thread；Thread 的 Agent 固定；Message 作者；Review 策略（Agent done 请求 vs 人类 done 直接）；Agent 创建/改状态/关闭；删除 Work Item 级联但不删 File；删除 Project 清理完整；Artifact File 同 Project；Usage 带 `work_item_id` / `agent_id`；个人行为不变。
- API：Members（User/Agent/Sponsor）、Statuses、Work Items、Participants、Threads、Review、Artifacts；`incognito + workItemId`；`wakeAgent=false` 不产生 Run；`wakeAgent=true` 产生 Run；`GET /work-items` 过滤；错误码。
- Worker：Work Item + Thread 上下文注入；Brief 只注入 Project 级；Project Chat 不注入 Item；Agent 工具按 Agent 角色；Review 策略；没有固定状态转换；Agent Run 用 Sponsor 的资源；多 Agent Thread 各自运行。
- Web：用 `verify-orqestra` 走一遍：创建 Project；加一个 User Editor 和一个 Agent Editor（Sponsor=Owner）；创建 Work Item、加 Participants；Discussion Thread 评论；`@agent` 唤醒 Agent；Agent 改 Status 到 Done（review 关闭时直接 done；review 开启时请求人类批准）；人类 Approve；多个 Agent 各自 Thread；Viewer 只读；归档后不能写；删除 Work Item 后 Thread/Activity 消失、File 还在；Project Chat 转 Work Item；My Work 过滤。

## 14. 分阶段

**A. Project 作为作用域（已实现）**

Project、Collaborator、Conversation / File / Usage 的 `project_id`、Brief、访问控制、归档与删除、Web 页面。Sandbox 仍是每个 Conversation 一个临时工作区。

**A2. Actor 模型与 Work Item（本文）**

Project Member（User/Agent/Sponsor）、Status 定义、Work Item、Participant、多 Thread、Activity、Artifact、Review 策略、Board / List / Detail、My Work、Project Chat 转 Work Item、`message.author_kind/author_id`、`wakeAgent`、Usage `work_item_id`、Limits。

**A2.1. 协作深化**

依赖（blocked_by）、子项（parent_id）、标签、共享多 Agent 单线程 / Agent Team、计划审批、Viewer 评论、Human `@mention` 与通知、Artifact 的更多类型（数据集、实验）、成本视图、Agent 自发创建的限流。

**B. Project Workspace**

一个 Project 一个长期 Sandbox + 可选 Volume；`workdir` 按 Work Item / Thread 分开；`/workspace/items/<id>/threads/<id>`、`/workspace/chats/<id>`；重要产物推 git / attach。

**C. Project Memory、Project Scheduled Task、Integration 默认 Project**

Memory Service 增加 Project 作用域；Project Scheduled Task 创建 Work Item；Integration Account 选择默认 Project / Work Item；Project Recall 只搜本 Project。

**D. 实验执行层（不在本文）**

GPU、作业队列、实验登记、目标结果校验。Project 是这些的容器，不是它们的实现。

## 15. 已定的取舍

1. **Agent 是 Project 的一等成员。** User 和 Agent 共享同一套角色/权限；Agent 不是“某个 User 的 delegate”。
2. **Owner 必须是 User。** 计费、管理、最终责任仍有一个人类 Owner；Editor/Viewer 可以是 Agent。
3. **Status 是数据，不是状态机。** 默认 Todo/Doing/Done，Project 可自定义；没有固定流转矩阵。
4. **Review 是可选策略。** 只有 Project 开启 `requires_review` 时，Agent 的 done 变更才需要人类批准；人类自己 done 不经过它。
5. **Work Item 有 Participants，没有 Assignee/Delegate。** 一个 Work Item 可以有多个 User/Agent Participants；权限仍由 Project 角色决定。
6. **一个 Work Item 可以有多条 Thread。** Discussion + 每个 Agent 一条；每条 Thread 最多一个 Agent；共享多 Agent 单线程是 A2.1 / Agent Team。
7. **评论默认不唤醒 Agent。** 人-人讨论不打扰 Agent；`@agent` / Ask agent 才唤醒。
8. **Activity 不可变，评论是 Thread 消息。** 状态、参与者、Thread、Artifact、Run、Review 进 Activity；讨论进 Thread。
9. **Agent 的 Run 用 Sponsor 的资源。** Spending Limit、外部 Connection 归 Sponsor；Agent 保持自己的身份、消息作者、Usage.agentId；不使用 Sponsor 的个人 Memory。
10. **不删 Conversation。** 它仍然是消息、Run、Subagent、Question、Timer、Compaction、Sandbox 的载体；只是不再是 Project 的第一对象。
11. **不做完整 Jira/Linear。** 没有固定 workflow、sprint、story point、依赖图（A2.1）。
12. **Project 与个人 Memory 隔离。** A2 的 Work Item 不读写个人 Memory；共享知识放 Brief、正文、评论、Artifact。
13. **Admin 不读 Work Item 内容。** 只看计数和元数据。
14. **高危动作靠工具级确认，不靠身份禁令。** 删除、发布、付费等不可逆动作可以要求确认/审计；不是“Agent 不能做”。

## 16. 参考

- Linear Agent Interaction Guidelines：https://linear.app/developers/aig
- Linear Agents / Agent Session：https://linear.app/developers/agents 、https://linear.app/developers/agent-interaction
- Linear Conceptual model / Assigning issues：https://linear.app/docs/conceptual-model 、https://linear.app/docs/assigning-issues
- Notion Agent / Custom Agents：https://www.notion.com/help/notion-agent 、https://www.notion.com/help/custom-agents
- Notion Projects & Tasks：https://www.notion.com/help/guides/getting-started-with-projects-and-tasks
- A2A Task/Artifact：https://a2a-protocol.org/latest/specification

这些是对形状的参考，不是约束；本文的取舍以 Orqestra 的 Project、Conversation、Run、Brief、Sandbox 现有形状为准。
