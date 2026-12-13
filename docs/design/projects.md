# Project 与协作域：设计 v4

> 状态：草案 v4（2026-12-13）。v3 的 **Work Item-first** 模型已废弃；v4 以 **Thread** 为一等对象，Work Item 是可选的契约对象。v3 的 Actor 模型（User/Agent Member、Owner 必须是 User、Agent 有 Sponsor、同角色同权）与 Status / Review 策略保留。
>
> 一句话：Project 是人和 Agent 一起待着的**共享空间**；大家在线程里说话、共享上下文、做决定；需要正式承诺时才立一张 Work Item，看板只是 Work Item 的一个视图。

## 1. 为什么从 Work Item 转向协作域

v1 把 Conversation 当第一对象：一个 Project 是一组共享会话，团队能看到彼此说过什么，但看不到“现在有哪几件事”。v3 把 Work Item 变成第一对象：标题、状态、参与者、产物都挂在卡上，Thread 变成卡的子对象，Project 首页默认看板。

v3 的问题不是字段不够，而是**重心放错了**：

- 人和 Agent 的协作被压缩成“围绕任务的附属行为”：先建卡，才能讨论；Project Chat 只是“转成 Work Item 的原料”。
- 成员、线程、共享上下文、注意力这些协作原语，全部被任务管理字段遮蔽。
- 一个“大家先聊清楚、再决定做什么”的过程，要被迫先制造一个 Work Item。

v4 的重心：

```
Space（Project）：成员/角色、共享上下文、文件、活动、注意力
  ├─ Actor：User / Agent Member（Sponsor、身份）
  ├─ Thread：多方、可独立存在；消息、@mention、Run、Question、Artifact
  └─ Object：Work Item / Decision / Artifact —— 可选的结构化对象，
             可从 Thread 产生、链接多条 Thread；Board/Status 只是视图
```

- **Thread 是默认的协作面**：一条 Thread 可以没有任何 Work Item；Project Chat 就是一条 Project Thread。
- **Work Item 是契约**：标题、正文、Status、参与者、产物、Review；它可以关联 0..n 条 Thread，但不再是进入协作的前提。
- **Decision 是共享记忆**：团队做了什么决定、谁决定的、链接到哪条 Thread/哪个 Work Item；它和 Brief、Files、Pins 一起构成共享上下文。
- **Attention 是协作的注意力层**：@mention、回复、被加入、Review 请求、Agent 提问/失败，汇入每个人的 Inbox。
- **Activity 是空间的日志**：Thread、Work Item、Decision、Artifact、Member、Review、Run 的不可变事件。

参考：Slack/Notion 的“空间 + 线程 + 共享文档”，Linear 的“契约字段 + 状态分类”，A2A 的 Task/Artifact。取舍以 Orqestra 的 Project、Conversation/Run、Brief、Sandbox 现有形状为准。

## 2. 目标与非目标

**目标（Phase A2）**

- Project 有两种 Member：User 和 Agent；角色 Owner / Editor / Viewer；**Owner 必须是 User**；Editor / Viewer 可以是 User 或 Agent。
- 同角色同权限：Editor Agent 和 Editor User 能做同样的事；没有“Agent 不能 done”这类身份限制。
- **Thread 一等**：不挂 Work Item 也能创建；Project Chat 就是 Thread；一个 Project 可以有很多 Thread。
- **Thread 级参与者与可见性**：`project`（所有 Member 可读）或 `private`（只有参与者可读）；参与者可以显式添加/移除。
- **每条 Thread 最多一个 Agent（A2）**；多个 Agent 同 Thread 是 A2.1 / Agent Team。
- **Work Item 可选**：可以从 Thread 产生，也可以独立创建；一个 Work Item 可关联 0..n 条 Thread；Thread 被删除或 Work Item 被删除时，另一边不受牵连。
- **Decision 一等**：proposed / accepted / superseded；可链接 Thread 和 Work Item；构成 Project 的决策日志。
- **共享上下文**：Brief、Decisions、Files、Pins 并列；Work Item 正文只是其中一种上下文。
- **Attention / Inbox**：@mention、回复、被加入、Review 请求、Decision 变更、Agent Question/Failure 汇入每个 User 的 Inbox；Thread 有 per-user 未读。
- Status 是 Work Item 的数据：默认 Todo / Doing / Done，可自定义；**没有固定流转矩阵**。
- Review 是 Project 的可选策略：开启后，Agent 把 Work Item 移到 `done` 类型 Status 需要人类批准；人类自己 done 不受限。
- 复用现有 Conversation / Run / Inbox / Question / Notification / Subagent / Sandbox；个人 Conversation、个人 Library、个人 Memory 不变。
- 保留 v1 的 Project 作用域：Project File、Brief、Usage、归档/彻底删除、Admin 只看元数据。

**非目标（Phase A2）**

- Agent 作为 Project Owner。
- 一条 Thread 里多个 Agent（A2.1 / Agent Team）。
- 固定的状态机、sprint、story point、自定义字段、依赖图。
- 完整的 Notion 文档系统；A2 的共享上下文是 Brief + Decisions + Files + Pins。
- Project 之间移动 Thread / Work Item / Decision。
- Incognito Project / Thread（422 `incognito_project`）。
- Viewer 写（A2 Viewer 只读；A2.1 再放开评论）。
- 实时协作（presence、光标、锁）、Project Memory、Project Scheduled Task、Integration 默认 Project（Phase C）。
- 实验执行层（Phase D）。

## 3. 领域模型

**Space（Project）**：协作容器。成员、Brief、Decisions、Files、Pins、Threads、Work Items、Activity、Attention 都属于它。
_Avoid_：Workspace（Phase B 的 Workspace 是 Sandbox/文件系统，不是这个）。

**Member**：Project 的成员，User 或 Agent；角色 Owner / Editor / Viewer。Owner 恰好一个，且是 User。
_Avoid_：Collaborator（v1 旧词）。

**Agent Member**：作为 Project Member 的 Agent，有自己的 `agent_id`、角色、Sponsor。它由 Owner 加入；它的 Run 用 Sponsor 的 Spending Limit / Connections，但身份、消息作者、Activity actor 都是 Agent 自己。
_Avoid_：bot、delegate、worker。

**Sponsor**：Agent Member 背后的 User，出资源、担责任；必须是同 Project 的 Owner / Editor。一个 User 可以是多个 Agent 的 Sponsor。

**Thread**：Project 里的一段多方对话/执行，内部仍是 `conversation` 表（承载 Run/Subagent/Question/Sandbox）。可以有 0..1 个 Agent；可以挂 0..1 个 Work Item 和 0..1 个 Decision；可见性 `project` 或 `private`。
_Avoid_：Channel（UI 可以叫频道，但域里就是 Thread）、Conversation（个人会话也叫 Conversation；Project 里的 Conversation 是 Thread）。

**Work Item**：可选的契约对象：标题、Markdown 正文、Status、Participants、优先级、截止时间、Artifacts、Review。可关联 0..n 条 Thread。
_Avoid_：Issue、Ticket、Task（UI 可以翻译成“工作项”，域名 Work Item）。

**Participant**：挂在 Work Item 上的 User/Agent，表示“参与这份契约”；不是权限边界，也不是 Thread 参与者。

**Decision**：Project 的决策记录：标题、正文、状态（proposed / accepted / superseded）、提议者、决定者、链接的 Thread/Work Item。
_Avoid_：用 Work Item 伪装决策；Decision 是共享上下文，不是待办。

**Artifact**：项目产物：File / URL / PR / Document；挂在 Work Item、Thread 或 Decision 之一。
_Avoid_：Attachment（Attachment 是消息里的文件；Artifact 是对象级产物）。

**Pin**：Project 的置顶：Decision / Artifact / Thread / Message。

**Attention**：某个 User 的注意力条目：mention、reply、assigned、review_requested、decision_proposed、decision_decided、agent_question、run_failed、thread_invite。UI 里叫 Inbox。
_Avoid_：Alert（Alert 是个人 Conversation 的未读/完成提醒；Attention 是 Project 协作的注意力）。

**Activity**：Project 的不可变事件日志（`project_event`）：Thread、Work Item、Decision、Artifact、Member、Review、Run 的变更。消息本身是 Thread 的 transcript，不是 Activity。

### 3.1 关系图

```
Project
  ├─ Member (User | Agent, Owner | Editor | Viewer, Sponsor)
  ├─ Thread (visibility project|private, agent? , work_item?, decision?)
  │    ├─ ThreadParticipant (User | Agent)
  │    ├─ Message (author User|Agent, mentions)
  │    └─ Run / Subagent / Question / Artifact
  ├─ Work Item (Status, Participants, Threads 0..n, Artifacts, Review)
  ├─ Decision (proposed|accepted|superseded, Thread?/Work Item?)
  ├─ Artifact (Work Item | Thread | Decision)
  ├─ Pin (Decision | Artifact | Thread | Message)
  ├─ Attention (per User)
  └─ ProjectEvent (append-only Activity)
```

### 3.2 角色与权限

| 动作 | Owner | Editor | Viewer |
| --- | --- | --- | --- |
| 读 Project / Thread（可见的） | ✓ | ✓ | ✓ |
| 建 Thread / 发消息 / @mention | ✓ | ✓ | — |
| 管 Thread 参与者 / 可见性 | ✓ | ✓（自己可见的 Thread） | — |
| 建/改 Work Item、Status、Participant、Artifact | ✓ | ✓ | — |
| 提议 Decision | ✓ | ✓ | — |
| 接受 / 取代 Decision | ✓ | ✓ | — |
| Review：批准 Agent 的 done | ✓（人类） | ✓（人类） | — |
| 管 Member / 归档 / 彻底删除 | ✓ | — | — |
| 读 private Thread | 仅参与者 | 仅参与者 | 仅参与者 |

- “同角色同权”：Agent Owner 不允许；Agent Editor 与 User Editor 在 Thread、Work Item、Decision 上权限相同。
- Owner 不自动看到 private Thread 的内容；private 就是参与者的。
- Admin 只看 Project 元数据与计数，不读 Thread/Work Item/Decision 内容。

## 4. 数据模型

迁移从当前 0051 开始，新增 `0052_collaboration.sql`。**不再有 v3 的 `0052_work_items.sql`**；v4 一次建齐协作域。已有 Project 数据按 §11 回填。

### 4.1 Project Member（由 `project_collaborator` 泛化）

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

旧 `project_collaborator` 行复制为 `actor_kind='user'`、`sponsor_user_id=null`，删除旧表/索引。

### 4.2 Project

```sql
ALTER TABLE project
  ADD COLUMN requires_review boolean NOT NULL DEFAULT false;
```

### 4.3 Thread（`conversation` 的协作语义）

内部仍用 `conversation` 表，因为 Run、Subagent、Question、Sandbox、Attachment 都挂在它上面；对外 API/UI 叫 Thread。

```sql
ALTER TABLE conversation
  -- project：所有 Member 可读；private：仅参与者可读
  ADD COLUMN visibility text NOT NULL DEFAULT 'project',
  -- 可以挂一份 Work Item / Decision；删除对方时 Thread 保留
  ADD COLUMN work_item_id uuid REFERENCES work_item(id) ON DELETE SET NULL,
  ADD COLUMN decision_id uuid REFERENCES decision(id) ON DELETE SET NULL;
ALTER TABLE conversation
  ADD CONSTRAINT conversation_visibility CHECK (visibility IN ('project','private'));
CREATE INDEX conversation_work_item_idx
  ON conversation (work_item_id, created_at DESC) WHERE work_item_id IS NOT NULL;
CREATE INDEX conversation_decision_idx
  ON conversation (decision_id, created_at DESC) WHERE decision_id IS NOT NULL;
```

- `conversation.project_id` 非空的是 Project Thread；为空的是个人 Conversation（行为不变）。
- `conversation.agent_id`：0..1；一条 Thread 最多一个 Agent（A2）。
- `conversation.parent_id`：Subagent 的内部会话；不是 Thread。
- `conversation.title`：Thread 标题；Project Chat 也用它。
- `conversation.work_item_id` / `decision_id`：0..1；一个 Work Item / Decision 可以有很多 Thread。
- Project Thread 的 Run 不读写个人 Memory/Recall；个人 Conversation 不变。

### 4.4 Thread Participant

```sql
CREATE TABLE thread_participant (
  conversation_id uuid NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  actor_kind      text NOT NULL,              -- 'user' | 'agent'
  actor_id        text NOT NULL,
  added_by_kind   text NOT NULL,
  added_by_id     text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, actor_kind, actor_id),
  CHECK (actor_kind IN ('user','agent')),
  CHECK (added_by_kind IN ('user','agent','system'))
);
CREATE INDEX thread_participant_actor_idx
  ON thread_participant (actor_kind, actor_id, conversation_id);
```

- `project` Thread：所有 Project Member 可读；participants 是“被明确拉进来/被 @ 过/Agent”的注意力名单。
- `private` Thread：participants 就是访问名单；非参与者一律 404（不泄露存在）。
- 创建 Thread 时，创建者与 Agent（如有）自动成为 participant。
- 被 @ 的 User 若还不是 participant，加入 participant（private Thread 里就是邀请）。
- Agent participant 的 `sponsor_user_id` 来自 `project_member`。

### 4.5 Message / Mention

```sql
ALTER TABLE message
  ADD COLUMN author_kind text,   -- 'user' | 'agent' | null（旧消息）
  ADD COLUMN author_id text;

CREATE TABLE message_mention (
  message_id bigint NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  actor_kind text NOT NULL,      -- 'user' | 'agent'
  actor_id   text NOT NULL,
  PRIMARY KEY (message_id, actor_kind, actor_id),
  CHECK (actor_kind IN ('user','agent'))
);
CREATE INDEX message_mention_actor_idx
  ON message_mention (actor_kind, actor_id, message_id);
```

- 新 User 消息：`author_kind='user'`, `author_id=userId`。
- 新 Agent 消息：`author_kind='agent'`, `author_id=agentId`。
- 旧消息保持 null；UI 不显示作者。
- `message_mention` 由 API/Worker 显式传入（客户端解析 @ 名后提交，或工具参数）；不靠数据库解析文本。

### 4.6 Work Item（可选契约）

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

CREATE TABLE work_item (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  title           text NOT NULL,
  body            text NOT NULL DEFAULT '',
  status_id       uuid NOT NULL REFERENCES work_item_status(id),
  created_by_kind text NOT NULL,
  created_by_id   text NOT NULL,
  priority        text NOT NULL DEFAULT 'normal',
  due_at          timestamptz,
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

CREATE TABLE work_item_participant (
  work_item_id  uuid NOT NULL REFERENCES work_item(id) ON DELETE CASCADE,
  actor_kind    text NOT NULL,
  actor_id      text NOT NULL,
  added_by_kind text NOT NULL,
  added_by_id   text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (work_item_id, actor_kind, actor_id),
  CHECK (actor_kind IN ('user','agent')),
  CHECK (added_by_kind IN ('user','agent'))
);
CREATE INDEX work_item_participant_actor_idx
  ON work_item_participant (actor_kind, actor_id, work_item_id);
```

- 每个 Project 创建时插入 3 个默认 Status：Todo（todo, 0）、Doing（active, 1）、Done（done, 2）。
- Work Item 不再自动创建 Thread；创建时可以 `threadId?` 关联一条已有 Thread。
- 删除 Work Item：Thread 保留（`work_item_id` 置 null），Artifacts 随 Item 删除，Usage 保留。
- Work Item Participant 是“契约参与者”，与 Thread Participant 分开；Viewer 可以是 Participant，但仍只读。

### 4.7 Decision

```sql
CREATE TABLE decision (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  title             text NOT NULL,
  body              text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'proposed',
  work_item_id      uuid REFERENCES work_item(id) ON DELETE SET NULL,
  created_by_kind   text NOT NULL,
  created_by_id     text NOT NULL,
  decided_by_kind   text,
  decided_by_id     text,
  decided_at        timestamptz,
  superseded_by_id  uuid REFERENCES decision(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (status IN ('proposed','accepted','superseded')),
  CHECK (created_by_kind IN ('user','agent')),
  CHECK (decided_by_kind IS NULL OR decided_by_kind IN ('user','agent')),
  CHECK (char_length(title) BETWEEN 1 AND 200),
  CHECK (char_length(body) <= 20000)
);
CREATE INDEX decision_project_idx
  ON decision (project_id, status, updated_at DESC);
```

- Decision 与 Thread 的链接走 `conversation.decision_id`（一个 Decision 可以有多条讨论 Thread）。
- proposed：可编辑；accepted：锁定，只能被新 Decision 取代；superseded：指向取代它的 Decision。
- 接受/取代由 Owner / Editor 执行（User 或 Agent，同权）；记录 `decided_by_kind/id`。
- Decision 不是 Work Item：不参与 Board/Status/Review；它是共享上下文。

### 4.8 Artifact / Pin

```sql
CREATE TABLE artifact (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  kind            text NOT NULL,   -- 'file' | 'url' | 'pull_request' | 'document'
  file_id         uuid,            -- 不做外键：library_file 属于 conversations
  url             text,
  title           text NOT NULL DEFAULT '',
  work_item_id    uuid REFERENCES work_item(id) ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversation(id) ON DELETE CASCADE,
  decision_id     uuid REFERENCES decision(id) ON DELETE CASCADE,
  created_by_kind text NOT NULL,
  created_by_id   text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (kind IN ('file','url','pull_request','document')),
  CHECK ((kind = 'file' AND file_id IS NOT NULL AND url IS NULL)
      OR (kind <> 'file' AND file_id IS NULL AND url IS NOT NULL)),
  CHECK (num_nonnulls(work_item_id, conversation_id, decision_id) = 1),
  CHECK (created_by_kind IN ('user','agent'))
);
CREATE INDEX artifact_item_idx ON artifact (work_item_id, created_at, id);
CREATE INDEX artifact_thread_idx ON artifact (conversation_id, created_at, id);
CREATE INDEX artifact_decision_idx ON artifact (decision_id, created_at, id);

CREATE TABLE project_pin (
  project_id      uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  kind            text NOT NULL,   -- 'decision' | 'artifact' | 'thread' | 'message'
  object_id       text NOT NULL,
  created_by_kind text NOT NULL,
  created_by_id   text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, kind, object_id),
  CHECK (kind IN ('decision','artifact','thread','message')),
  CHECK (created_by_kind IN ('user','agent'))
);
```

- Artifact 恰好属于一个对象（Work Item / Thread / Decision）；Project Files 仍在 `library_file`，Artifact 只引用。
- 删除对象时 Artifact 行级联删除；File 本身保留。
- Pin 的值是通用对象 id（text），用于置顶 Decision / Artifact / Thread / Message。

### 4.9 Attention（Inbox）

```sql
CREATE TABLE attention (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         text NOT NULL,                 -- 收件人的 Polaris sub
  project_id      uuid REFERENCES project(id) ON DELETE CASCADE,
  kind            text NOT NULL,
  conversation_id uuid REFERENCES conversation(id) ON DELETE CASCADE,
  message_id      bigint REFERENCES message(id) ON DELETE CASCADE,
  work_item_id    uuid REFERENCES work_item(id) ON DELETE CASCADE,
  decision_id     uuid REFERENCES decision(id) ON DELETE CASCADE,
  actor_kind      text NOT NULL,
  actor_id        text NOT NULL,
  read_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (kind IN ('mention','reply','assigned','review_requested',
                  'decision_proposed','decision_decided',
                  'agent_question','run_failed','thread_invite')),
  CHECK (actor_kind IN ('user','agent','system'))
);
CREATE INDEX attention_user_idx
  ON attention (user_id, read_at, created_at DESC);
CREATE INDEX attention_project_idx
  ON attention (project_id, user_id, read_at);
```

```sql
CREATE TABLE thread_read (
  conversation_id      uuid NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
  user_id              text NOT NULL,
  last_read_message_id bigint NOT NULL,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, user_id)
);
```

- Attention 是 per-User；Agent 没有 Inbox，@Agent 走 Thread/Run。
- 产生时机：User 被 @、回复了用户参与的 Thread、被加为 Work Item Participant、Review 请求、Decision 提议/决定、Agent Question/失败、被拉进 private Thread。
- 服务层去重（同一 message/kind 不重复插入）。
- Thread 未读数 = `last_read_message_id` 之后的消息数；个人 Conversation 继续用现有 `unread`/Alert。

### 4.10 Project Event（Activity）

```sql
CREATE TABLE project_event (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  actor_kind  text NOT NULL,   -- 'user' | 'agent' | 'system'
  actor_id    text NOT NULL,
  kind        text NOT NULL,
  object_kind text NOT NULL,   -- 'thread' | 'work_item' | 'decision' | 'artifact' | 'member' | 'pin'
  object_id   text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (actor_kind IN ('user','agent','system')),
  CHECK (kind IN (
    'thread_created','thread_updated','thread_linked','thread_unlinked','thread_deleted',
    'thread_participant_added','thread_participant_removed',
    'work_item_created','work_item_deleted','status_changed',
    'work_item_participant_added','work_item_participant_removed',
    'artifact_added','artifact_removed',
    'decision_proposed','decision_accepted','decision_superseded','decision_deleted',
    'review_requested','approved','changes_requested',
    'run_started','run_ended',
    'member_added','member_removed','member_role_changed',
    'pinned','unpinned'
  )),
  CHECK (object_kind IN ('thread','work_item','decision','artifact','member','pin'))
);
CREATE INDEX project_event_project_idx
  ON project_event (project_id, created_at, id);
CREATE INDEX project_event_object_idx
  ON project_event (object_kind, object_id, created_at);
```

- 只插入，不更新/删除；Project 删除时级联。
- 消息不是 Project Event（Thread 的 transcript 就是讨论）；开启/关闭 Thread、状态、参与者、Decision、Artifact、Review、Run 才是。
- Work Item / Thread / Decision 的 Activity 是 `project_event` 按 `object_kind/object_id` 过滤。
- 对象删除后事件保留（append-only）；UI 显示“已删除”。

### 4.11 Conversation / Message / Usage / Limits

```sql
ALTER TABLE message
  ADD COLUMN author_kind text,
  ADD COLUMN author_id text;

ALTER TABLE usage
  ADD COLUMN work_item_id uuid;   -- 普通 uuid，不做外键

ALTER TABLE limits
  ADD COLUMN max_work_items_per_project integer DEFAULT 500 NOT NULL;
```

- `conversation.user_id`：Agent Thread 用 Sponsor 的 User id（计费/Connection 归属）；其他人发消息不改变它。
- `conversation.actor_id`：启动 Run 的 User（sender）；Agent 的身份在 `conversation.agent_id` 与 `thread_participant`。
- `usage.user_id` = Sponsor，`usage.agent_id` = Agent，`usage.work_item_id` = 当前 Work Item（如果 Run 的上下文有）。
- `limits.max_work_items_per_project` 默认 500；A2 不新增 Thread 上限。

### 4.12 不可变规则

- `work_item.project_id`、`decision.project_id`、`conversation.project_id` 创建后不可改。
- `work_item.status_id` 必须属于同一个 Project；Status 由 Project 自己管理。
- Thread 的 `work_item_id` / `decision_id` 只能指向同 Project 的对象；Thread 可以重新链接或解除，但不能跨 Project。
- 一条 Thread 最多一个 Agent；`conversation.agent_id` 固定后不能换（要换就新建 Thread）。
- `message.author_kind` / `author_id` 对新消息必填；旧消息为 null。
- `project_event` 只插入；Attention 只追加与标记已读；Decision accepted 后不可改，只能被 supersede。
- Artifact 恰好属于一个对象；`artifact.file_id` 必须是同 Project 的 File（服务层校验）。
- Participant 必须是 Project Member；Sponsor 必须是同 Project 的 Owner / Editor。
- 一个 Project 恰好一个 Owner，且 Owner 是 User。

## 5. 访问规则

### 5.1 可读

- Project：Member（非 Member 404）。
- Thread：
  - 个人 Conversation：`conversation.user_id = userId`。
  - Project Thread：Member 且（`visibility='project'` 或 `thread_participant` 有该 Actor）。
  - 非 Member / private 非参与者：404（不泄露存在）。
- Work Item / Decision：Member 可读。
- Artifact：跟随其所属对象（Work Item / Decision 是 Project 可见；Thread 按 Thread 的可见性）。
- 子会话（Subagent）：跟随根 Thread 的可见性。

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

- Thread：还要 `visibility='project'` 或参与该 Thread；Viewer 只读（A2）。
- Work Item / Decision / Artifact / Pin：Owner / Editor；Viewer 只读。
- Review Approve / Request changes：人类 Owner / Editor；Agent 403 `not_reviewer`。
- Member 管理、归档、彻底删除：Owner。

### 5.3 落到现有代码

- `packages/projects` 的 `projectRole` / `readableProject` / `writableProject` 按 `(actorKind, actorId)`；所有调用点更新。
- `packages/conversations` 的 `owned()` / `ownedSubagent()` 对 Project Thread 改用 Project Member + Thread 可见性/参与者；个人 Conversation 保持 `user_id`。
- 关键风险：private Thread 的访问判断漏一个分支就是内容泄露。缓解：谓词只导出一次；DB 测试覆盖“非成员 404、private 非参与者 404、Viewer 403、归档只读、Agent 与 User 同权、Sponsor 约束”。

## 6. 生命周期

### 6.1 创建 Project

- 事务：insert `project`；insert Owner 的 `project_member(actor_kind='user', role='owner')`；插入 3 个默认 Status。
- `requires_review` 默认 false。

### 6.1.1 Members

**加 User Member**：Owner 输入本实例邮箱；服务端在 `user` 表找；角色 Editor / Viewer；写 `project_member(actor_kind='user')`。已存在的 User Member 的添加会更新角色（Owner 只能通过转让变更）。

**加 Agent Member**：Owner 从可 pick 的 Agent Definition 里选；角色 Editor / Viewer；Sponsor 默认当前 User，必须是同 Project 的 Owner / Editor；写 `project_member(actor_kind='agent', actor_id=agentId, sponsor_user_id=sponsorId)`。
- Agent 的 Run 以 Sponsor 的 Spending Limit 和 Connection 运行；`usage.user_id=sponsor`、`usage.agent_id=agent`；消息/Activity 的 actor 是 Agent。
- Agent 不使用 Sponsor 的个人 Memory（Project 规则）。

**改角色**：Owner 可以改任意 Member 的角色（Owner 除外）；Editor / Viewer 可以是 User 或 Agent。

**移除 Member**：
- 如果被移除的 User 是某个 Agent 的 Sponsor：先改派 Sponsor 或移除该 Agent，否则 409 `sponsor_has_agents`。
- 如果被移除的是 Agent：停止它的 Thread 的 Run；Thread 保留，Participant 关系保留，UI 显示“已移除的 Agent”。
- 写 `member_removed`，并在提交后发 Project access NOTIFY。

**转 Owner**：只能转给一个 User Member；旧 Owner 变为 Editor；Agent 不能当 Owner（422 `owner_must_be_user`）。Admin 转 Owner 只改元数据，目标必须是 User。

- 写 `member_added` / `member_removed` / `member_role_changed` Activity。
- `maxCollaboratorsPerProject` 计 User + Agent 成员。

### 6.2 Thread

```
POST /api/projects/:id/threads
  { title?, visibility: "project"|"private", agentId?, participantIds?, workItemId?, decisionId? }
```

- Owner / Editor 创建；Viewer 只读。
- `agentId?`：必须是 Project 的 Agent Member、可 pick；加入 `thread_participant`，`conversation.agent_id=agentId`。
- `participantIds?`：必须是 Project Member；创建者是 participant；Agent（如有）是 participant。
- `workItemId?` / `decisionId?`：必须同 Project；设置 `conversation.work_item_id/decision_id`。
- 写 `thread_created`；返回 Thread。
- Project Chat = 不挂 Work Item / Decision 的 `project` Thread；可以带 Agent。

**参与者**

```
POST   /api/projects/:id/threads/:threadId/participants { actorKind, actorId }
DELETE /api/projects/:id/threads/:threadId/participants/:actorKind/:actorId
```

- Owner / Editor 可加/移除；private Thread 的参与者可以加其他 Member（邀请）。
- 写 `thread_participant_added/removed`；被加入 private Thread 的 User 收 `thread_invite` Attention。
- 不改变 Work Item Participant；不启动 Run。

**可见性**

- `PATCH /api/projects/:id/threads/:threadId { visibility }`：Owner / Editor；`project` ↔ `private`。
- 改成 private 时，现有参与者保留；非参与者立即 404。
- 改成 project 时，所有 Member 可读；participants 仍作为注意力名单保留。

**链接对象**

```
POST /api/projects/:id/threads/:threadId/link { workItemId?, decisionId? }
POST /api/projects/:id/threads/:threadId/unlink { workItemId?, decisionId? }
```

- Owner / Editor；对象必须同 Project。
- Work Item 可链接多条 Thread；Thread 最多各挂一个 Work Item / Decision。
- 写 `thread_linked/unlinked`。

**未读**

```
POST /api/projects/:id/threads/:threadId/read { lastReadMessageId }
```

- 写入 `thread_read`；Inbox 与 Thread 列表用它算未读。
- 个人 Conversation 继续用现有 `seen`。

### 6.3 消息、@mention 与唤醒

```
POST /api/messages
  { threadId?, conversationId?, text, mentions?: [{actorKind, actorId}], wakeAgent?, attachments?, ... }
```

- `threadId` 与 `conversationId` 是同一个 id（历史命名）；新代码用 `threadId`。
- 发消息的人必须能写该 Thread；Viewer 403；归档 409。
- 新消息记录 `author_kind/author_id`；`mentions` 写 `message_mention`。
- **Comment（默认 `wakeAgent=false`）**：写入消息，不启动 Run；Run 在跑时作为非唤醒 Inbox 输入在下一步送达。
- **@Agent / Ask agent（`wakeAgent=true`）**：
  - Thread 已有 Agent 且就是被 @ 的 Agent：唤醒它（enqueue Run）。
  - Thread 没有 Agent：被 @ 的 Actor 是 Project Agent Member → 把它加入 Thread（`agent_id`、participant），再唤醒。
  - Thread 已有另一个 Agent：422 `thread_has_agent`（A2.1 再放开多 Agent）。
- **@User**：收件人收 `mention` Attention；若还不是 participant，加入 participant。
- Agent 回复写在自己的 Thread；`author_kind='agent'`, `author_id=agentId`；多个 Agent 各自 Thread。
- Agent Question：Sponsor + Thread 参与者收 `agent_question` Attention。
- Run 失败：Sponsor + Thread 参与者收 `run_failed` Attention；不自动改 Status。

### 6.4 Work Item

```
POST /api/projects/:id/items
  { title, body?, statusId?, participantIds?, priority?, dueAt?, threadId? }
```

- Owner / Editor；Viewer 403；归档 409。
- `statusId` 默认第一个 `todo` 类型 Status，否则第一个；必须同 Project。
- 创建者自动成为 Participant；写 `work_item_created` + `work_item_participant_added`。
- `threadId?`：把已有 Thread 链到该 Item（`conversation.work_item_id`）。
- 不自动创建 Thread；不自动启动 Agent。
- 数量受 `maxWorkItemsPerProject` 限制。

```
GET    /api/projects/:id/items
GET    /api/projects/:id/items/:itemId
PATCH  /api/projects/:id/items/:itemId
DELETE /api/projects/:id/items/:itemId
POST   /api/projects/:id/items/:itemId/participants
DELETE /api/projects/:id/items/:itemId/participants/:actorKind/:actorId
POST   /api/projects/:id/items/:itemId/review
POST   /api/projects/:id/items/:itemId/artifacts
DELETE /api/projects/:id/items/:itemId/artifacts/:artifactId
```

- 列表：Status、Participant、标题/正文搜索、游标；任何 Member 可读。
- 详情：Work Item、Status、Participants、**链接的 Threads**、Activity、Artifacts、review_state。
- Status：没有允许/禁止矩阵；Agent 与 User Editor 同权。
- Review：开启时，Agent 移到 `done` 类型 → `review_state='requested'`，Status 不动，写 `review_requested`；人类 Approve → 移到目标 Status，`approved`；Request changes → `changes_requested`，Status 不动。
- 删除：创建者（User/Agent）或 Owner；**Thread 保留**（`work_item_id` 置 null），Artifacts 删除，Usage 保留。
- Artifact 形状：file 必须 `fileId`，其他必须 `url`；File 必须同 Project（API 校验）。

### 6.5 Decision

```
GET    /api/projects/:id/decisions
POST   /api/projects/:id/decisions { title, body?, threadId?, workItemId? }
PATCH  /api/projects/:id/decisions/:decisionId { title?, body? }   # 仅 proposed
POST   /api/projects/:id/decisions/:decisionId/accept
POST   /api/projects/:id/decisions/:decisionId/supersede { supersededById }
```

- 提议：Owner / Editor（User 或 Agent）；`status='proposed'`；写 `decision_proposed`；通知人类 Owner/Editor（Attention `decision_proposed`）。
- 接受：Owner / Editor（User 或 Agent）；`status='accepted'`，记录 `decided_by_*`/`decided_at`；写 `decision_accepted`；通知参与者（`decision_decided`）。
- 取代：Owner / Editor；旧的 `status='superseded'`、`superseded_by_id=新 Decision`；写 `decision_superseded`。
- 已 accepted 的 Decision 不可编辑，只能被取代。
- `threadId?` 把讨论 Thread 链到 Decision；`workItemId?` 表示这个决定关于哪个 Work Item。

### 6.6 Attention / Inbox

```
GET  /api/inbox?projectId=&kind=&unread=
POST /api/inbox/:id/read
POST /api/inbox/read-all
GET  /api/my-work
```

- Inbox 按 `created_at desc`；可按 Project / kind / unread 过滤。
- `GET /my-work`：我参与的 Work Item、我参与的 Thread、Review 请求、我作为 Sponsor 的 Agent 的 Thread、我提议/接受的 Decision。
- 个人 Conversation 的未读/Alert 仍在会话列表；Inbox 是 Project 协作的注意力。

### 6.7 Activity

```
GET /api/projects/:id/activity?objectKind=&objectId=&cursor=
```

- Project Activity：`project_event` 按时间倒序。
- Work Item / Thread / Decision 的 Activity：同表过滤。
- 只返回当前 Member 可见对象的事件（private Thread 的事件只给参与者）。

### 6.8 归档与删除

**归档 Project**（Owner）：`state='archived'`；停止所有 Run；Thread/Work Item/Decision/Activity/Artifact 可读；写操作 409 `archived`。

**取消归档**：回到 `active`；数据保持。

**删除 Thread**（创建者或 Owner）：
- 停止该 Thread 的 Run（含 Subagent）。
- 删除消息、Inbox 输入、Attachment、`pending`/`conversation` 范围的 File 与对象。
- Artifact 挂在 Thread 上时级联删除（File 本身保留）。
- 写 `thread_deleted`（在 Project Activity 里保留一条）。
- 不删除 Work Item / Decision；只解除链接。

**删除 Work Item**（创建者或 Owner）：
- 停止链接 Thread 的 Run？不：Thread 是一等对象，Item 删除不停止 Thread。只解除 `work_item_id`。
- 删除 Work Item、Participant、Artifact 行；Project Event 保留。
- Usage 保留 `work_item_id`。

**删除 Decision**：Owner；未 accepted 的可删除；accepted 只能 supersede。删除时解除 Thread 链接。

**彻底删除 Project**（Owner，先归档）：
1. `state='deleting'`；拒绝一切读写。
2. 停止所有 Run；删 Thread、Subagent、Attachment、`pending`/`conversation` File。
3. 删 Work Item、Decision、Artifact、Participant、Attention、Project Event、Pin。
4. 删 Project Workspace 的 Sandbox（Phase B 再处理 Volume）。
5. 删 Project Library File 的对象与行；删 Member 与 `project` 行。
6. 失败重试；`deleting` 保持到成功。Usage 不删。

## 7. Project 作用域

| 概念 | 变化 |
| --- | --- |
| Member | `project_member`：User 或 Agent，角色 Owner/Editor/Viewer；Owner 必须是 User |
| Thread | 一等对象：`conversation` + `visibility`、`thread_participant`、`thread_read`；可挂 0..1 Work Item / Decision |
| Work Item | 可选契约对象；Status/Participants/Artifacts/Review；可关联 0..n Thread |
| Decision | 一等共享上下文：proposed/accepted/superseded；链接 Thread/Work Item |
| Artifact | 对象级产物：属于 Work Item / Thread / Decision 之一 |
| Pin | Project 置顶：Decision / Artifact / Thread / Message |
| Attention | per-User 的 Inbox：mention/reply/assigned/review/decision/agent question/failure |
| Conversation | 个人 Conversation 不变；Project 里它就是 Thread |
| Library File | 可以属于 Project；Artifact 引用；删除对象不删 File |
| Scheduled Task | Phase C：Firing 创建 Thread/Work Item |
| Memory | A2 不变：Project Thread 不读写个人 Memory/Recall |
| Usage | 记录 `project_id`、`conversation_id`、`work_item_id`、`agent_id`；Spending 按 Sponsor |
| Sandbox | Phase B：Project Workspace；A2 仍是每个 Conversation 一个临时 Workspace |
| Incognito | Project / Thread 不允许（422 `incognito_project`） |

**为什么 Project 里不碰个人 Memory**：Memory 按 User 分路径；共享 Thread 里其他 Member 会从 Agent 的回复读到 Sponsor 的私人记忆。Project 的知识放在 Brief、Decision、Thread、Work Item 正文、Artifact 里。

## 8. Project Workspace（Phase B）

（保持 v3 §8 的方向，不展开：一个 Project 一个长期 Sandbox + 可选 Volume；workdir 按 Thread 分开；重要产物推 git/attach。）

## 9. API

### 9.1 Members / Statuses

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
| PATCH | `/projects/:id` | Owner / Editor | `{requiresReview}` 开关 Review Policy |
| GET | `/projects/:id` | Member | 含 `myRole`、成员数、`requiresReview` |

### 9.2 Threads

| 方法 | 路径 | 谁 | 作用 |
| --- | --- | --- | --- |
| GET | `/projects/:id/threads` | Member | 列表：visibility/agent/item/decision/participant/unread |
| POST | `/projects/:id/threads` | Owner/Editor | 创建 Thread（可带 Agent、participants、item/decision） |
| GET | `/projects/:id/threads/:threadId` | 可见者 | Thread 详情：参与者、链接对象、消息、未读 |
| PATCH | `/projects/:id/threads/:threadId` | Owner/Editor | title/visibility |
| DELETE | `/projects/:id/threads/:threadId` | 创建者/Owner | 删除 Thread |
| POST/DELETE | `/projects/:id/threads/:threadId/participants` | Owner/Editor | 加/移除参与者 |
| POST | `/projects/:id/threads/:threadId/read` | 可见者 | 标记已读到某条消息 |
| POST | `/projects/:id/threads/:threadId/link` | Owner/Editor | 链接 Work Item / Decision |
| GET | `/projects/:id/activity` | Member | Project Activity |
| GET/POST/DELETE | `/projects/:id/pins` | Member / Owner·Editor | 置顶 |

### 9.3 Work Items / Decisions / Inbox

| 方法 | 路径 | 谁 | 作用 |
| --- | --- | --- | --- |
| GET/POST | `/projects/:id/items` | Member / Owner·Editor | 列表 / 创建 |
| GET/PATCH/DELETE | `/projects/:id/items/:itemId` | Member / Owner·Editor / 创建者·Owner | 详情 / 改 / 删 |
| POST/DELETE | `/projects/:id/items/:itemId/participants` | Owner/Editor | Work Item 参与者 |
| POST | `/projects/:id/items/:itemId/review` | 人类 Owner/Editor | approve / changes |
| POST/DELETE | `/projects/:id/items/:itemId/artifacts` | Owner/Editor | Artifact |
| GET/POST | `/projects/:id/decisions` | Member / Owner·Editor | 决策日志 / 提议 |
| PATCH | `/projects/:id/decisions/:decisionId` | Owner/Editor（proposed） | 改标题/正文 |
| POST | `/projects/:id/decisions/:decisionId/accept` | Owner/Editor | 接受 |
| POST | `/projects/:id/decisions/:decisionId/supersede` | Owner/Editor | 取代 |
| GET | `/inbox` | 登录 User | 我的 Attention |
| POST | `/inbox/:id/read`、`/inbox/read-all` | 登录 User | 标记已读 |
| GET | `/my-work` | 登录 User | 聚合视图 |

### 9.4 扩展现有接口

- `POST /api/messages`：新增 `threadId?`、`mentions?`、`wakeAgent?`；`threadId` 与 `conversationId` 同义。
- `POST /api/conversations`：新增 `threadId?`、`workItemId?`、`decisionId?`、`visibility?`、`participantIds?`；`incognito + project/thread` 422。
- `GET /api/conversations` / `:id`：新增 `threadKind`（个人/项目 Thread）、`visibility`、`participants`、`workItemId/title`、`decisionId/title`、`unreadCount`。
- `GET /api/files?projectId=` 继续列 Project 文件；Artifact 单独返回。

### 9.5 错误码

沿用 `ConversationError` / `ProjectError` 形状，新增：

- `forbidden` 403：Viewer 写；非人类做 Review。
- `archived` 409：归档 Project 的写。
- `incognito_project` 422：Project/Thread + Incognito。
- `invalid_status` 422：Status 不属于该 Project。
- `status_in_use` 409：删除被 Work Item 使用的 Status。
- `participant_invalid` 422：Participant 不是 Project Member。
- `thread_has_agent` 422：Thread 已有另一个 Agent。
- `private_thread` 404：private Thread 的非参与者（不泄露存在）。
- `agent_not_pickable` 422：Agent 不可选。
- `sponsor_has_agents` 409：移除仍 Sponsor Agent 的 User。
- `review_required` 409：Agent done 变更需要批准。
- `not_reviewer` 403：不是人类 Owner/Editor 却想 Approve。
- `no_review` 409：没有待批准的 Review。
- `owner_must_be_user` 422：Agent 不能成为 Owner。

统一 404 `not_found`，不泄露对象存在。

### 9.6 Agent 工具

只在**有 Agent 的 Thread** 的顶层 Agent 上提供；以 Agent Member 自己的角色鉴权，资源（Spending/Connection）用 Sponsor。

- `thread_read`：当前 Thread、参与者、消息摘要、链接的 Work Item/Decision。
- `thread_create` / `thread_list`：创建/列出 Thread（可带另一个 Agent，权限同 Owner/Editor）。
- `work_item_read` / `work_item_create` / `work_item_update` / `work_item_participant_add` / `work_item_participant_remove` / `work_item_delete` / `work_item_attach` / `work_item_request_review`：
  - 与 v3 相同；Work Item 是可选对象，创建时不自动建 Thread。
- `decision_propose`：提议 Decision；`decision_accept` 由人类（或同权 Editor）执行，Agent 也可以调用，但记录 Actor。
- `project_brief`：读/整体替换 Brief。
- `pin_add` / `pin_remove`：置顶 Decision/Artifact/Thread。
- `ask_user` / `subagent` / `timer` 等现有工具保留。

Agent 的提示里明确：它是 Project Member，不是某个 User 的 delegate；它的角色决定权限，Sponsor 决定资源；它不能改 Sponsor、不能归档、不能管理 Member；它可以在有权限的 Thread 里发言、创建 Thread、参与 Work Item/Decision。

## 10. Web

### 10.1 路由

- `/projects`：Project 列表、创建、归档区。
- `/projects/$projectId`：默认 **Threads**；tabs：Threads、Work Items、Decisions、Activity、Files、Members、Settings。
- `/projects/$projectId/threads/$threadId`：Thread 页面（也可用 `/c/$conversationId` 兼容个人会话）。
- `/projects/$projectId/items/$itemId`：Work Item Detail。
- `/projects/$projectId/decisions/$decisionId`：Decision Detail。
- `/inbox`：Attention / Inbox。
- `/my-work`：聚合视图。
- `/c/$conversationId`：个人 Conversation；Project Thread 也在这里打开时显示 Thread 头。

### 10.2 Project 首页（Threads）

- 顶部：Project 名、我的角色、`New thread`、`New work item`、`New decision`、`Invite member`。
- Threads 列表：标题、参与者（User/Agent 头像）、Agent 徽标、visibility、链接的 Work Item/Decision、未读、最近活动。
- 过滤：All / My threads / My agents / Unread / Work Item threads。
- 没有 Thread 时的空状态：引导“开一条线程”或“从一条线程建 Work Item”。

### 10.3 Thread 页面

- Header：标题、visibility、参与者（可加/移除）、Agent 徽标、链接的 Work Item/Decision、Pins。
- 消息：User 名/头像、Agent 名/徽标；@mention 高亮；消息作者；附件。
- Composer：`Comment`（不唤醒）、`Ask agent` / `@agent`（唤醒）；Agent 在跑时显示 working，提问时显示 waiting for you。
- 右侧/折叠：Activity（Thread 事件）、Artifacts、参与者。
- private Thread：显示“仅参与者可见”；非参与者 404。
- Viewer：只读，composer 禁用。

### 10.4 Work Items

- Board / List 是 Work Item 的视图；列来自 Project Status。
- 卡片：标题、Status、Participants、Artifact 数、review badge、链接的 Thread 数、最近活动。
- 详情：契约字段、Participants、链接的 Threads（可打开/链接更多）、Artifacts、Activity、Review。
- 从 Thread 创建 Work Item：Thread 页面/菜单 → `Create work item`，预填标题，创建后链接该 Thread。
- Viewer / archived：只读。

### 10.5 Decisions

- 决策日志：title、status、提议者、决定者、时间、链接的 Thread/Item。
- 详情：正文、状态、接受/取代、讨论 Thread、Activity。
- `Propose decision` 可从 Thread 或 Project 发起。

### 10.6 Inbox / My Work

- Inbox：mention/reply/assigned/review_requested/decision/agent_question/run_failed/thread_invite；按 Project/kind/unread 过滤；已读。
- My Work：我参与的 Work Item、我参与的 Thread、Review 请求、我 Sponsor 的 Agent 的 Thread、我提议/接受的 Decision。
- 个人 Conversation 的未读/Alert 仍在会话列表。

### 10.7 侧栏

- **Inbox**（置顶）。
- **My Work**。
- **Projects**（可折叠）：Threads / Work Items / Decisions / 最近活动。
- **Conversations**（个人，`projectId null`）。
- **Scheduled Tasks**（不变）。
- 归档 Project 收在 “Archived”。

### 10.8 i18n

所有文案走 Paraglide；中英文都要有。新增 `thread_*`、`work_item_*`、`decision_*`、`inbox_*`、`mention_*`、`visibility_*`、`pin_*`、`attention_*`、`my_work_*`、`member_*`、`status_*`、`review_*` 等 key。

## 11. 代码落点

| 位置 | 改动 |
| --- | --- |
| `packages/db/src/schema.ts` | `projectMember`；`workItemStatus/workItem/workItemParticipant`；`conversation.visibility/workItemId/decisionId`；`threadParticipant`；`threadRead`；`message.author*`；`messageMention`；`decision`；`artifact`；`projectPin`；`attention`；`projectEvent`；`limits.maxWorkItemsPerProject` |
| `packages/db/drizzle/0052_collaboration.sql` | 上述建表/加列/索引/约束；`project_collaborator` 泛化；默认 Status；回填 Thread 参与者 |
| `packages/projects` | Member（User/Agent/Sponsor）、Status、Work Item、Decision、Artifact、Pin、Project Event、Attention 的函数；Project 角色谓词 |
| `packages/conversations` | Thread 创建/列表/详情/参与者/可见性/未读；`start`/`send` 的 thread/mention/wake；`RunHandle.thread/agentMember/workItem/decision`；Project Thread 过滤 |
| `apps/api/src/projects.ts` | Members / Statuses / Review policy / `GET /projects/:id`；Admin 转让 Owner |
| `apps/api/src/threads.ts` | Thread / participant / read / link / activity / pins 路由；`app.ts` 注册 |
| `apps/api/src/work-items.ts` | Work Item / Status / Participant / Review / Artifact 路由 |
| `apps/api/src/decisions.ts` | Decision 路由 |
| `apps/api/src/inbox.ts` | Inbox / My Work 路由 |
| `apps/api/src/conversations.ts` | `threadId`/`mentions`/`wakeAgent`；Thread 形状；`/conversations/:id` 兼容 |
| `apps/worker/src/runtime` | Thread + Work Item + Decision 上下文；`thread_*`/`work_item_*`/`decision_*`/`pin_*` 工具；Agent 身份 + Sponsor 资源；Run Activity |
| `apps/web` | Project Threads 首页、Thread 页面、Work Item 视图、Decision 日志、Inbox/My Work、侧栏、i18n |
| `GLOSSARY.md` | Thread、Work Item、Decision、Artifact、Attention/Inbox、Pin、Shared Context；更新 Project/Member/Agent/Sponsor/Review |
| `README.md` | 协作域功能、Thread/Work Item/Decision、Review、Limits |

**包依赖**：Project Member / Status / Work Item / Decision / Artifact / Pin / Event / Attention 在 `packages/projects`（L3）；`@orqestra/conversations`（L4）依赖它。`packages/projects` 不 import conversations；`artifact.file_id` 不做 FK；Attention 的 `conversation_id/message_id` 只存 id，由 conversations 调用 projects 的函数写入。Run 结束后的 Activity 由 worker/api 调用 `projects.recordEvent(...)`。

## 12. Limits

`/console/limits` 增加：

- `maxWorkItemsPerProject`：默认 500（包括 done / canceled）。
- 现有 `maxProjectsPerUser`（20）与 `maxCollaboratorsPerProject`（20）保持不变；后者计 User + Agent 成员，UI 文案为 “Members”。
- A2 不新增 Thread 上限；如需要，A2.1 加 `maxThreadsPerProject`。
- Project 的 Usage 不设独立预算；Agent 的 Run 使用 Sponsor 的 Spending Limit；Work Item 只做归集（`usage.work_item_id`）。

## 13. 迁移与测试

**迁移 0052_collaboration.sql**

1. 将 `project_collaborator` 泛化为 `project_member`：`actor_id`、`actor_kind`、`sponsor_user_id`；旧行 backfill `actor_kind='user'`。
2. `project.requires_review` 默认 false。
3. 建 `work_item_status`、`work_item`、`work_item_participant`。
4. `conversation.visibility` 默认 `project`；`conversation.work_item_id`、`decision_id`（`ON DELETE SET NULL`）；`thread_participant`、`thread_read`；`message.author_kind/author_id`、`message_mention`。
5. 建 `decision`、`artifact`、`project_pin`、`attention`、`project_event`。
6. `limits.max_work_items_per_project`。
7. 为每个现有 Project 插入默认 Status（Todo/Doing/Done）。
8. 回填：每个现有 Project Conversation 作为 `project` Thread；创建者（`conversation.user_id`）与 Agent（如有）写入 `thread_participant`；`work_item_id`/`decision_id` 为 null。
9. 不回填：Work Item、Decision、Artifact、Attention、Project Event；旧消息 `author_*` 为 null。

**测试**

- DB：Member/Agent/Sponsor；默认 Status；Thread 可见性/参与者/未读；private 非参与者 404；Viewer 403；归档只读；Work Item 可选/链接多 Thread；删除 Item 保留 Thread；Decision 接受/取代；Artifact 形状与对象归属；Pin；Attention 去重/已读；Project Event 顺序；Limits；迁移回填。
- API：Threads（创建/参与者/可见性/链接/未读）、消息与 @mention/wake、Work Items、Decisions、Inbox/My Work、Activity、Pins、错误码。
- Worker：Thread + Work Item + Decision 上下文；工具按 Agent 角色；Review 策略；@mention 唤醒；Run Activity；多 Agent 各自 Thread（A2 一条 Thread 一个 Agent）。
- Web：`verify-orqestra` 走完 §14 的场景。

## 14. 分阶段

**A2. 协作域（本文）**

Thread 一等、Thread 参与者/可见性、Work Item 可选、Decision、Artifact、Pin、Attention/Inbox、Project Event、Web 首页/Thread 页面/Inbox/My Work。

**A2.1. 协作深化**

一条 Thread 多个 Agent / Agent Team、Viewer 评论、Human @mention 通知细化、labels、relations（blocks/blocked by）、子项、saved views、Thread 归档/关闭、成本视图、Agent 自发创建限流。

**B. Project Workspace**

一个 Project 一个长期 Sandbox + 可选 Volume；workdir 按 Thread 分开；重要产物推 git / attach。

**C. Project Memory、Project Scheduled Task、Integration 默认 Project**

Memory Service 增加 Project 作用域；Scheduled Task 创建 Thread/Work Item；Integration Account 选择默认 Project/Thread；Project Recall 只搜本 Project。

**D. 实验执行层**

GPU、作业队列、实验登记、目标结果校验。

## 15. 已定的取舍

1. **Thread 是一等对象。** Work Item 是可选的契约；Project Chat 就是 Thread；先聊清楚，再立卡。
2. **Work Item 可关联 0..n 条 Thread。** Thread 不被 Work Item 拥有；删除 Item 不删 Thread。
3. **一条 Thread 最多一个 Agent（A2）。** 多 Agent 同 Thread 是 A2.1 / Agent Team。
4. **Agent 是 Project 的一等成员。** Owner 必须是 User；Editor/Viewer 可以是 Agent；同角色同权。
5. **Thread 级参与者与可见性。** `project` 线程所有 Member 可读；`private` 线程只有参与者；Owner 也不越权读 private 内容。
6. **Decision 是共享上下文，不是 Work Item。** proposed/accepted/superseded；接受者是 Owner/Editor（User 或 Agent），记录 Actor。
7. **评论默认不唤醒 Agent。** @Agent / Ask agent 才唤醒；Run 在跑时评论作为非唤醒输入。
8. **Attention 是 per-User 的 Inbox。** Agent 没有 Inbox，@Agent 走 Thread/Run。
9. **Activity 是 Project Event，消息是 Thread transcript。** 只记结构化变更。
10. **Project Run 用 Sponsor 的资源，不碰个人 Memory。** 共享知识放 Brief、Decision、Thread、Work Item 正文、Artifact。
11. **Artifact 恰好属于一个对象。** File 本身保留；删除对象不删 Project File。
12. **不删 Conversation。** 它仍是 Run/Subagent/Question/Timer/Compaction/Sandbox 的载体；Project 里它叫 Thread。
13. **不做完整 Jira/Linear/Notion。** 没有固定 workflow、sprint、story point、依赖图、完整文档系统（A2.1 / 后续）。
14. **Admin 不读内容。** 只看计数和元数据；private Thread 对 Admin 也不可见。
15. **高危动作靠工具级确认，不靠身份禁令。** 删除、发布、付费等不可逆动作可以要求确认/审计。

## 16. 参考

- Linear Agent Interaction Guidelines：https://linear.app/developers/aig
- Linear Conceptual model / Assigning issues：https://linear.app/docs/conceptual-model 、https://linear.app/docs/assigning-issues
- Notion Agent / Custom Agents、Projects & Tasks：https://www.notion.com/help/notion-agent 、https://www.notion.com/help/guides/getting-started-with-projects-and-tasks
- Slack threads / channels：https://slack.com/help/articles/115000769927-Use-threads-to-organize-discussions
- A2A Task/Artifact：https://a2a-protocol.org/latest/specification
