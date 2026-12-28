# Orqestra

A self-hosted platform where signed-in users talk to an AI agent, with identity delegated to an external identity provider.

## Language

### People and access

**User**:
A person in Polaris' User pool who may use Orqestra, identified by their Polaris `sub`. Who may sign in, and with which role, is decided in Polaris; Orqestra remembers every User who has used it, with their latest name and email and when they were last active, and the settings it keeps for them, such as their Spending Limit. A User removed in Polaris is still remembered, along with their Usage. Every User is either an Admin or a Member.
_Avoid_: Account, customer

**Admin**:
A User holding the `orqestra:admin` Entitlement at Orqestra's API in Polaris, allowed to configure Providers, Search Providers, platform MCP Servers, the Sandbox Provider, platform Skills, Agent Definitions and Integration Installations in the console.
_Avoid_: Superuser, owner

**Member**:
A User allowed to sign in to Orqestra who is not an Admin.
_Avoid_: Normal user, regular user

**Workspace**:
A durable shared space where Members and Agents work together: it owns its Members, Issues, Files, a Brief, Activity, Attention, Usage and one persistent Sandbox. Its Issues are lightweight, with no Issue Types or custom Fields. Every Issue has one lazily created shared comment Conversation and one execution Conversation per Agent Member working on it. Every Member reads its Issues and their comments; an Owner or Editor may write, and a Viewer may not. The Issues page's layout, grouping, filters and display options are URL parameters and local presentation, not a Workspace object. Workspace Issue executions and their Subagents share the Workspace's Sandbox (`workspace.sandbox_id`, created lazily on first use), so files, clones and experiment outputs persist between Runs and Conversations; deleting an Issue or an execution Conversation never deletes it, archiving keeps it, and deleting the Workspace deletes it. An Issue execution Run starts in `/workspace/issues/<number>/agents/<rootConversationId>`, with its Subagents under that directory, while `/workspace` stays the shared root. Any Member, Viewer included, can browse its Sandbox files read-only in the Workspace tab and through the API: paths are confined under `/workspace`; when no Sandbox has started yet the view shows an empty not-started state and creates no Sandbox, and opening the tab creates none either; text previews are capped at 100,000 bytes with a truncation notice, and binary or non-UTF-8 files are refused. Workspace Runs use no personal Memory or Recall, since what the Agent learned from one User would be read by the others. Personal Conversations and Integration Sessions keep their own Sandbox and are not bound to a Workspace. Routed by id, not name, and removable only after it is archived.
_Avoid_: Space, Folder, Team, Organization

**Shared Context**:
What a Workspace keeps for everyone to work from, as opposed to one person's Memory: the Brief, Files, Issue comments and Issues. Workspace Runs read it; they never read a User's personal Memory.
_Avoid_: Shared memory, knowledge base

**Workspace Brief**:
A Workspace's Markdown description of what it is: goals, scope, conventions, and where it stands. An Owner or Editor edits it, and an Agent in an Issue execution conversation may read or replace it whole with the `workspace_brief` tool; last writer wins. Every Workspace Run starts with the Brief as it stood then, in its system prompt; an edit applies from the next Run. It differs from an Agent Definition's `instructions`, which say how to work rather than what the Workspace is, and from an Issue's body, which says what one piece of work is.
_Avoid_: system prompt, description (the Workspace's short `description` is separate)

**Workspace Member**:
A User or an Agent in a Workspace, with one of three roles: Owner, Editor or Viewer. A Workspace has exactly one Owner, always a User and enforced by the database; Editor and Viewer may be a User or an Agent. The same role has the same permissions whether its holder is a User or an Agent: an Editor creates Issues, writes, adds Participants, changes Status and comments, and a Viewer reads without writing. The Owner adds and removes Members, changes roles and transfers ownership. Admins have no content access to a Workspace unless they are Members.
_Avoid_: Collaborator (the v1 term), participant (a Participant is an Issue's)

**Workspace Owner**:
The one Workspace Member with role Owner, always a User. They add and remove Members, change roles, transfer ownership, and archive or delete the Workspace.
_Avoid_: Admin, owner (unqualified), creator

**Agent Member**:
An Agent that is a Workspace Member: it has its own Agent Definition id, identity and role, can be a Participant in Issues, and appears in messages, Issue comments and Activity as itself. An Owner or Editor adds it to a Workspace and names its Sponsor. It runs with its own Workspace role, not as another User's delegate.
_Avoid_: Bot, delegate, worker

**Sponsor**:
The User behind an Agent Member: the Agent's Runs use this User's Spending Limit and external Connections, while the Agent keeps its own identity. An Agent Member has exactly one Sponsor per Workspace, and the Sponsor must be an Owner or Editor of that Workspace. A Sponsor is not the Agent's superior; it is only where resources and billing come from.
_Avoid_: Owner (the Workspace's), delegate, parent

**Workspace Agent Config**:
What an Agent Member is told about how to work in one Workspace, set per Workspace and Agent Member by an Owner or Editor and readable by every Member; an archived Workspace is read-only, and removing the Agent Member removes its config. It holds Markdown guidance (at most 20,000 characters) and an optional subset of platform Skills: `null` inherits every platform Skill the Agent Definition allows, while a list narrows Runs in that Workspace to the allowed intersection. Saving records `agent_config_changed` Activity and applies from the next Run; each Workspace-scoped Run reloads the config and appends its guidance to the system prompt after the Workspace Brief, Subagents inheriting their parent Run's Workspace context. Personal and Incognito Conversations are unaffected.
_Avoid_: Agent profile, persona, permissions (the Workspace role decides those)

**Issue**:
A Workspace's shared record of one goal, its discussion, contributions and results. It has an Issue Number, a title, a Markdown body, an open/closed Status, a creator, Participants, Links, Activity, one lazily created shared comment Conversation and one execution Conversation per Agent Member that has been mentioned to work on it. It has no Issue Type, custom Fields, Template, View, Relation, Parent/Sub-issue, Lead, priority, due time or custom Status. A person can create it as a draft, share selected material into it, or start work by mentioning one or more Agent Members in a comment; the comment itself is the request. It is created on its own, or together with selected material shared from a personal Conversation, a personal File or a Workspace File. Any Workspace Member may read it and its comments; an Owner or Editor may create it, write it, close or reopen it, share material, mention Agents in comments and comment; a Viewer may not write. Its body is the current shared description: a person may append an edited conclusion from a public comment as a quote with its author and original comment link, guarded by bodyVersion, which starts no work, and an Agent may organize confirmed decisions with sources, attempts and verified results through `issue_update` without replacing sourced decisions with unsourced summaries. It belongs to one Workspace for life and never moves. Its creator or the Workspace Owner may delete it, which deletes its shared comment Conversation and its execution Conversations while keeping Activity and Usage.
_Avoid_: Task (a task is an Issue; splitting work is a convention), ticket, card, sub-issue

**Issue Number**:
The immutable integer a Workspace assigns to each Issue when it is created, unique within that Workspace and shown as `#N`. Numbers start at 1 per Workspace; a Workspace keeps a counter incremented in the same transaction as the Issue, so a failed or rolled-back creation consumes none, and deleting an Issue never reuses its number. Issues created before numbers existed were numbered in creation order. Routes and copied links stay UUID-based, with no workspace key prefix.
_Avoid_: Key (a prefix like `PROJ-12`), id

**Participant**:
A Workspace Member attached to an Issue, either a User or an Agent. An Issue may have several or none; Participants appear in My Work and Attention. Being a Participant is not a permission: the Workspace role still decides what its holder may do, and adding a Participant starts no Agent. Any Owner or Editor may add or remove one. An Agent Participant acts as itself and shows its Sponsor; a Participant need not be the Issue's creator.

**Handoff**:
The historical record of an earlier person action on an Issue that wrote a public instruction comment, gave one or more Agent Members a next step and woke them once. New work shares material and mentions Agents directly in comments: a person shares selected material into an existing or new Issue as one public comment, with only chosen personal Conversation snippets and Files copied, accessible Workspace Files and Sandbox paths referenced, and Links kept as references that grant no access; no Agent is chosen, no next step is written, nothing starts or wakes an execution and no budget is reset, and retrying the same submission id duplicates no copy or comment. Incognito, unselected and inaccessible material is never shared. To have an Agent work on an Issue, a person writes a comment mentioning that enabled, executable Agent Member: the first mention starts or reuses its execution with the same public comment as its input, later mentions continue it, answering its Question wakes it, and Agent-to-Agent asks or replies keep their existing rules; ordinary comments, edits, adding a Participant, sharing material and plain unresolved names start nothing. Retrying one comment submission writes neither another comment nor another delivery. Historical handoff and invitation rows, instruction comments, Attachments, Links, authors and deep links remain readable, as does the history of an Agent whose authority was revoked by removal, a lost Sponsor or an archived Workspace.
_Avoid_: Assign to Agent (the old single-Agent action), Assignee, owner, delegate, next step

**Issue Status**:
Whether a person keeps an Issue open for work or has closed it: `open` or `closed` (`zh`: 打开, 已关闭). Every Issue starts `open`. Only a human Owner or Editor may close or reopen it, and closing is refused while queued or running executions, pending Questions, unfinished descendants, background work or Timers remain. A closed Issue stays readable and discussable but allows no new execution; reopening wakes nobody by itself. The change is recorded in Activity. These are not Workspace-defined statuses and there is no board or manual progress stage. The old `todo`, `doing`, `done` and `canceled` values survive only in historical Activity: `todo` and `doing` map to open, `done` and `canceled` map to closed, and old query links map accordingly while old board links open the list.
_Avoid_: State, workflow stage, column, custom Status, Review, board column, manual progress

**Issue Execution**:
One Agent Member's independent top-level Conversation for an Issue, keyed by Issue and Agent and reused while active. A person's valid @ mention of that Agent in an Issue comment starts or reuses its execution with that comment as the request; an answer to its pending Question wakes it. Mentioning it while it waits for an answer queues the input without waking it or answering the Question. Sharing material, ordinary comments, edits, adding a Participant and reopening a closed Issue start or wake nothing; it runs as that Agent Member with its own Workspace role, Agent Definition, Workspace Agent Config and Sponsor. It never borrows another sender's identity or credentials and reads or writes no personal Memory or Recall. Every top-level Run starts from its current input round's ordered inputs (with their real source and authority) plus the Agent's identity, applicable Workspace conventions, working directory, Issue locator and Tools; it neither replays the execution's earlier Runs, Tool results, old compaction summaries, recent public comments or full Issue body, nor borrows the Sponsor's read authority, and it obtains the current Issue, old comments, files and Deliverables on demand through its Issue Tools. Within one Run its steps, Tool results and mid-Run or last-step inputs stay continuous. Its status, failure, pending Question and Deliverables belong to it, and its own working directory is under `/workspace/issues/<number>/agents/<rootConversationId>`. Stopping one execution stops its subtree and background work and fences late messages while other executions keep working. Removing the Agent, losing its Sponsor, archiving the Workspace or deleting the Issue revokes it; its history is retained for audit and existing read paths.

**Issue Question**:
A Question an Agent execution records on an Issue through `ask_user`: an exact id, its Issue, Agent and execution Conversation, the source and public messages, question text, suggested answers and a pending, answered or withdrawn state. An answer binds the exact Question, Agent and Conversation, marks it answered and wakes only that execution; stale, duplicate or mismatched answers are refused. An ordinary comment or another Agent's reply does not clear it. Old pending Questions are recovered by migration, and `#issue-question` links enter the Issue's question area.
_Avoid_: Approval, prompt, waiting state

**Deliverable**:
An explicit human-facing result an Issue execution submits with `issue_deliver`: public text, Attachments and Links, recording the delivering Agent, its source execution message and a stable delivery key. Publishing it creates or reuses one public comment and one reviewable record, repeated or retried deliveries create nothing twice, and review state is independent of the Run, Attention read state and Issue Status. It records `basisBodyVersion` only from an Issue read or write Tool result already in the same execution, and `reviewedBodyVersion` only from the body version the reviewer saw, never the latest body backfilled; both stay null when unknown, including on older data. A later body version therefore shows the delivery or review as older than the current description rather than as a new conclusion. A delivery never publishes outside Orqestra and never closes or opens the Issue or an external item.

**Issue Comment**:
A message in an Issue's shared comment Conversation: a linear feed of top-level comments and one-level replies, with @mentions, Attachments, Questions, Deliverables and expandable Agent-to-Agent asks and replies. Every Workspace Member may read it; an Owner or Editor, or an Agent acting in its execution, may write one, and a Viewer may not. Every comment records its author (User or Agent); a reply cannot be replied to, and a deleted parent leaves its replies as top-level comments. A valid @ mention of an enabled, executable Agent Member starts or reuses its execution and wakes it (unless it is waiting for an answer, when the input is queued without narrowing that Question); answering its pending Question wakes only that execution; ordinary comments, names in code or quotes, emails, unresolved text and @ mentions of people start no Run, and are read by the next Run. Retrying one submission id saves the comment and delivers to each target once, while two intentional sends are two requests. Tool steps, model internals and other Agents' full execution records never enter the public feed. Issue executions use no personal Memory or Recall. Deleting the Issue deletes its shared comment Conversation.
_Avoid_: Thread, discussion, chat, message (a comment is a message in the Issue's conversation)

**Activity**:
An immutable Workspace event: an Issue created or deleted, its Status changed (including a migration's recorded original legacy value), a Participant added or removed, a Link added or removed, a Run started or ended, a Member added, removed or their role changed, or an Agent Member's Workspace Agent Config changed. Issue Types and custom Fields are not objects, so they record none. Comments, Questions and Deliverables are not Activities; they are messages in an Issue's shared comment Conversation and may create Attention. The Workspace Activity feed and each object's Activity are views of the same append-only log.
_Avoid_: Comment, log, message, Issue Activity

**Link**:
A URL attached to exactly one Issue, optionally titled. It carries no version, lineage or metadata; those stay in the source system (Git/CI/release, MLflow/W&B/DVC, DOI/Zenodo). The same URL attached to a second object is a second Link. Adding or referencing a Link is only a reference: it grants no access to the linked resource and no Workspace or external permission. Files are not Links: a file is an Attachment in a message (or a Workspace File).
_Avoid_: Artifact, evidence store, versioned link

**Attention**:
A per-User entry in the Inbox that something in a Workspace needs their eyes: a `mention`, a `reply` in an Issue comment conversation they authored, being added to an Issue as a Participant by someone else (`assigned`), a pending `question`, a `delivery` awaiting review, or a failed Run (`run_failed`). Adding yourself as a Participant records no `assigned` Attention for you, and reviewing a Deliverable or marking Attention read does not answer a Question. It records the Workspace, a reason and a subject (Issue or message), and the actor; `conversationId`/`messageId` are navigation context. The actor's kind says who did it; the reason does not repeat it. It can be marked read. Agents have no Attention; mentioning an Agent wakes its execution instead. Personal Conversations keep their own Unread and Alert; the Workbench, My Work and Inbox project the same Attention and execution summaries.
_Avoid_: Alert (that is a personal Conversation's), Notification (that is a Subagent's result), Inbox (that is a Conversation's Run input; the UI's Inbox page lists Attention)

**Identity Provider**:
Polaris, the external OIDC server that owns the User pool and signs Users in on Orqestra's behalf.
_Avoid_: IdP, SSO server, auth server

### Agent

**Agent**:
A role the user converses with, such as a general assistant or a translator, defined independently of the Model it runs on.
_Avoid_: Bot, assistant, model, persona

**Agent Definition**:
The reusable description of an Agent, maintained by Admins: who it is (its name, description and instructions), the built-in Tools, platform MCP Servers and platform Skills it allows, whether it can use the current User's Personal Tools in a personal Conversation, and whether Users can pick it. It is reloaded for every Run, so a change applies from the next Run, and it has no versions. It names no Model or memory setting for talking to Users: the User picks the Model and thinking level for each message, and their own setting decides memory. It may name the Model and thinking level it runs on as a Subagent. Users start Conversations only with Agents they can pick; any definition can serve as the template for a Subagent.
_Avoid_: Profile, persona, preset

**Subagent**:
An Agent that another Agent starts to carry out one task from a fresh context, in a Conversation of its own nested under the starting one and titled by it, using an Agent Definition as its template or the built-in general worker. Whatever its template, it is told that its replies go to the Agent that started it. It runs on the Model and thinking level its starting Agent names for the task, else its template's, else its starting Agent's, passing over a Model not enabled. It works in the background and can outlive the Run that started it; when it finishes, its work goes back as a Notification. The starting Agent can send it further instructions, continue it once finished, or stop it; the User can only view and stop it. A Subagent can start Subagents of its own, down to a depth the Admin sets; stopping one stops every Subagent below it, and it has not finished, so sends no Notification, while any Subagent it started, or any Background Call it made, is still at work.
_Avoid_: Child agent, worker

**Notification**:
The input that hands a finished Subagent's work, or how a Background Call ended, to the Agent that started it. A Subagent's carries every reply it ended a step with since that Agent's latest brief or message to it, so a summary written after waiting for its own Subagents does not replace what it said before; then why it failed, when it did; then the files it attached since, small text ones quoted. It reaches that Agent between two steps of its current Run, or starts a new Run when none is going. A Subagent the User stopped, or a Background Call the User cancelled, sends one too, but it waits for the next User message instead of starting a Run, unless it is the last of the Agent's own work still running, when it wakes the Agent to sum up; one that arrives while the Agent waits on a Question waits for the answer.
_Avoid_: Callback, event, result message

**Alert**:
What Orqestra sends to a User's browser, once they have turned Alerts on there, when work needs their attention or has a result for them: a top-level Conversation's Run ended other than by the User stopping it, an Agent asked a Question, a Firing failed, a Scheduled Task was paused or finished on its own, or a Workspace Issue added them, an Issue changed Status, a delivery awaits review, or a Run failed. A Run that completes with no reply the User has not seen, such as an Unattended Run with nothing to report, sends none. It names the Issue or Scheduled Task and how it stands, never what the Agent wrote, and opening it shows that Issue, or the Scheduled Task when no Conversation came of it. A browser already showing that Issue shows no Alert. A Subagent finishing, a Background Call ending or a Timer ringing sends none of its own; the Run they lead to does. A Scheduled Task can be set not to alert when it completes, but its failures and Questions always alert.
_Avoid_: Notification (that is a Subagent's or Background Call's result), Attention (that is a Workspace Inbox entry), push, notice, message

**Unread**:
How a top-level Conversation stands once a Run has ended with a reply the User has not seen, until they open it. A Run the User stopped, or an Unattended Run that ended with nothing to report, leaves it as it was, and a Subagent's Conversation is never unread itself. An Issue has no Unread of its own: each execution has its own status, pending Question and Deliverables, alongside the Issue's Activity and open/closed Status.
_Avoid_: New, unseen, badge

**Timer**:
What an Agent sets to come back to its own Conversation after a delay of a minute up to a day, such as to check on a long command or an outside result, with a note to itself. When it rings, the note arrives in the Inbox as an input marked as sent by the Timer, not by the User, and wakes the Conversation. A Conversation has at most one Timer set, a new one replacing it; while it waits the Conversation stays idle, and the User sees when it will ring. Only so many may ring since the User's last message. Only a top-level Agent sets one, never a Subagent. The Agent or the User can cancel it, and stopping the Conversation, retrying past the Turn that set it, asking a Question or deleting the Conversation cancels it too.
_Avoid_: Reminder, wakeup, alarm, one-time Scheduled Task

**Question**:
What an Agent asks the User when it cannot go on without them, one per Turn, optionally with a few suggested answers. Asking it ends the Run, and the Conversation waits for the User, showing so after it is no longer Unread, until their next message arrives as the answer; a suggested answer is sent as that message. It never expires; retrying the Turn that asked it, or deleting the Conversation, withdraws it. While it waits, Notifications wait with it, and a Firing whose Conversation ends on one has not failed. Only a top-level Agent asks one; a Subagent that needs something from the User says so in its result.
_Avoid_: Approval, prompt, waiting state (a Question creates an Attention entry, but is not one)

**Scheduled Task**:
A prompt a User sets to be sent to an Agent on a schedule, owned by and visible only to that User: its name, prompt (text only), Agent (one the User can pick), Model and thinking level, schedule (once at a time, every interval, or a cron expression, in the time zone stored on the task), whether its Conversations are Incognito, whether it alerts the User when it completes, and whether it is enabled. Only the User creates it, from scratch or from a Task Draft. Each Firing starts a new Conversation; pausing stops future Firings without stopping one under way, an edit applies from the next Firing, and deleting it leaves the Conversations it started as ordinary ones. Three Firings failing in a row pause it on its own. A one-time task, or one past its end, is finished once it has fired, and is kept until the User reschedules or deletes it.
_Avoid_: Routine, cron job, reminder, automation

**Task Draft**:
A Scheduled Task an Agent proposes in a Conversation, shown to the User as a card with its name, prompt, schedule and next Firing, which creates nothing until the User opens it, adjusts it and saves it as their own Scheduled Task. The Agent fills in only the name, prompt and schedule; the rest starts from the Turn and Conversation it was drafted in. Drafting does not end the Run, and the Agent never learns whether the User saved it. A draft can be saved more than once, each save a new Scheduled Task. Only a top-level Agent drafts one.
_Avoid_: Proposal, suggestion, template

**Firing**:
One time a Scheduled Task comes due: it starts a new Conversation, with its own Sandbox, whose first message is the task's prompt, sent as the User's message but marked as sent by the task. Its Agent is also told what the task's latest earlier Firing that reported anything last replied, so it reports only what is new; an Incognito one is told nothing, nor told of. A Firing ends only once its Conversation has stopped running and every Subagent and Background Call it started has finished; its outcome, and any Alert, come then. A Firing that comes due while the previous one has not ended, or whose User has used up their Spending Limit, is skipped and recorded; one whose Agent can no longer be picked, or whose Model is disabled, fails.
_Avoid_: Trigger, occurrence, scheduled run, execution

**Inbox**:
Where every input to a Conversation waits, a User message that wakes the Agent, a Notification, a Timer's note or further instructions to a Subagent, until its Run delivers them between two steps, in the order they arrived. An Issue comment that does not wake the Agent is not an input; it is written to the Issue's comment conversation for the next Run to read. The UI's Inbox page lists Attention; this Inbox is a Conversation's input queue.
_Avoid_: Queue, mailbox, pending messages, Attention (the Workspace Inbox page)

**Wake**:
What an input does when it arrives in the Inbox of a Conversation that has no Run going: it starts one. Every input wakes its Conversation, except an Issue comment that does not wake an Agent (not an input), the Notification of a Subagent that was stopped or a Background Call that was cancelled, which waits for the next one. A valid @ mention in an Issue comment starts or reuses that Agent's execution and wakes it once; an answer to its pending Question wakes that execution; sharing material, editing the Issue, an ordinary comment, adding a Participant or naming someone in the body without a real resolved mention wakes none. An @ while the Agent waits on a Question does not wake or answer it. A stopped Subagent, or a Background Call the User cancelled, still wakes an Agent that waits for its own Subagents or Background Calls when it is the last of them to end, so it can sum up; one that arrives while the Agent waits on a Question waits for the answer. A closed Issue drops late wakes until reopened, and reopening alone wakes nobody.
_Avoid_: Trigger, resume

**Outcome**:
How a Subagent's work stands: queued while it waits for a free slot, running, or how its latest Run ended: completed, partial (cut off at an Unattended Run's step or time limit), failed or stopped. Its Notification carries it. A Conversation's own state is its status instead: idle, running or failed.
_Avoid_: Status (of a Subagent), state, result

**Tool**:
A capability an Agent can use during a Run, including a built-in capability, an operation served by an MCP Server or a Skill it loads for a task. The Agent Definition sets the permitted scope, and the current User, Conversation and available services determine which Tools a Run can actually use. A Tool can be available yet require the User's confirmation before it acts.
_Avoid_: Function, plugin

**Personal Tool**:
A Skill a User owns or an operation from an MCP Server that User configured for their own use. Only that User can manage it. An Agent that allows Personal Tools may use it in that User's own top-level personal Conversation, never in an Incognito Conversation, a Workspace or Issue Execution, a shared or private Integration Session, a Scheduled Task, a background wake or a Subagent, even under another Sponsor. Signing in to a platform MCP Server creates a Connection and leaves the server under platform management.

**Personal MCP Approval**:
One User's decision on one exact pending call to a selected operation of their personal MCP Server: allow this call once or deny it. It binds the owner, Conversation, Run, Tool call, server target, operation, service configuration and account versions, and normalized arguments, and is not a standing permission; an ordinary message or the model's own confirmation cannot stand in for it. It shows no server credential, expires unanswered, closes when the Run stops or the operation, service, account or authorization changes, dispatches at most once, and after dispatch reports an unknown result for the User to check rather than retrying automatically. A denied, expired or closed request sends no business request.

**MCP Server**:
An external service that offers Tools over the Model Context Protocol. An Admin configures a platform MCP Server, and a User may configure a private one for themselves over HTTPS with a personal key or their own OAuth Connection. A platform server can use shared request headers, giving all Users the same access, or each User's own Connection when OAuth is detected or a Client is registered. A personal server uses only its owner's credentials and records the owner's selected operations and the service configuration and account each selection was made under; changing any of those invalidates affected selections and pending confirmations. A disabled or unreachable server offers no Tools. Removing a platform server removes it from explicit Agent Definition selections.
_Avoid_: Connector, integration, plugin

**Connection**:
One User's own sign-in to one OAuth MCP Server, made by that User from My Tools. A personal server's Connection follows Personal Tool rules, binds the account it was made under, and changing the account or the server's address or authorization setup invalidates selections and pending confirmations made under the old one. Connections to platform servers can also serve Subagents, Firings, private Integration Sessions and Issue Executions under their Sponsor. A User has at most one per MCP Server. A shared Integration Session never reads it, running with the Integration's App credentials instead. It is either connected or needs reconnecting, once the service no longer accepts it. An Agent gets a per-User MCP Server's Tools only in a Run whose User has a working Connection to it and that is not a shared Integration Session, and otherwise never learns of them; a Connection made during a Conversation counts from its next Run, and one that stops working during a Run fails that call while the Agent goes on. The User can disconnect at any time. A Connection to an Integration's own MCP Server is also the User's Integration Account there: made from that Integration's one row on the My Tools page, it links the account, and disconnecting ends both; a new OAuth client of the Integration ends every Connection to it. Otherwise, the Admin deleting the MCP Server, switching it to shared, changing its address or its sign-in setup, or adding or changing its Git Host ends every Connection to it, while disabling it keeps them. An Admin sees who is connected to each platform MCP Server, never their credentials, and cannot disconnect a User.
_Avoid_: Connector, grant, link, account link, authorization

**Git Host**:
A platform MCP Server whose per-User sign-in also works for git, marked so with the host it signs in to: by the Admin, or, for GitHub's own MCP Server, which Orqestra keeps for the GitHub Integration, by Orqestra itself. Once a User has a working Connection to it, the Agents of their Conversations, Subagents' and Firings' included, clone, push and open pull requests there from their Sandbox as that User; without one they work there signed in to nothing, and ask the User to connect.
_Avoid_: Git Provider, Git account link, Git integration

**Background Call**:
A call to a platform MCP Server's Tool that the service chooses to carry on in the background instead of answering at once. The Agent learns only that it has started and goes on, while Orqestra checks on it, through the same sign-in the call was made with, until it ends; its result then arrives in the Inbox and wakes the Conversation. Starting one spends the same budget as starting a Subagent. The User can cancel it, and stopping the Conversation, retrying past the Turn that made it or deleting the Conversation cancels it too. One that needs more input from the User is cancelled and fails, since Orqestra cannot ask for it, as does one still going past a limit the Admin sets or one the service loses track of.
_Avoid_: MCP Task, task, job

**Skill**:
A Tool packaged in the Agent Skills format. Its `SKILL.md` describes when and how to do a task and can come with scripts, references and assets. An Admin manages platform Skills and each User manages their own Skills. Names are unique within each owner's collection, so a personal Skill may share a name with a platform Skill or another User's Skill. Uploading or editing creates a version the owner can roll back, and a Skill's stable ID rather than its name is what grants and versions refer to. An Agent discovers eligible Skills by name and description and loads the selected version when needed; a personal Skill's body and references are read on demand at that same version, never prewritten into a shared Sandbox. A User can also invoke a Skill from the composer, the only way to use a manual-only Skill (the owner's preference or a version declaring `disable-model-invocation`). Deleting a platform Skill removes it from explicit Agent Definition selections. A disabled Skill or one without a Sandbox Provider is unavailable.
_Avoid_: Plugin, prompt, template

**Sandbox**:
The isolated machine where an Agent reads its platform Skills, runs their scripts and works on files, served by the Sandbox Provider; it is a runtime term, not a user-facing object. A personal or Integration Session Conversation gets one the first time its Agent needs it, stored in `conversation.sandbox_id`, and keeps it until that Conversation is deleted; it sleeps when idle and wakes with its files intact. A Workspace instead owns one persistent Sandbox (`workspace.sandbox_id`) shared by all its Issue comment Conversations and their Subagents, so work accumulates across Conversations; archiving or deleting an Issue Conversation keeps it, and only deleting the Workspace deletes it. A non-Issue Run starts at `/workspace` and its Subagents under `/workspace/subagents/<conversationId>`; a Workspace Issue Run starts at `/workspace/issues/<number>` and its Subagents under `/workspace/issues/<number>/subagents/<conversationId>`, with `/workspace` shared and reachable, and the prompt tells the Agent that `/workspace` is shared and persistent and that important outputs must be committed/pushed or attached. A Subagent works in its top-level Conversation's Sandbox, naming in its result the files it leaves; so files pass between the Agents of one tree, each told only of the Skills its own Agent Definition allows, though the files of every one written there stay. A personal Skill's scripts run separately from the Conversation's shared files and credentials, in a fresh temporary Sandbox with egress disabled that receives only that Skill version's package and the caller's chosen text input, runs only when the owner enables scripts and the Admin configured a Script Template, and is deleted afterwards with expired orphans swept on Worker start. Reading and running in a Sandbox are Tools, served by the Sandbox Provider.
_Avoid_: Container, VM, workspace, code interpreter

**Sandbox Provider**:
The external service that serves Sandboxes, configured by an Admin with its address, credentials and Template; Orrery is the only one supported, and at most one is configured. All Users' Sandboxes run under its one credential.
_Avoid_: Runtime, execution backend

**Integration**:
An outside system Orqestra talks to, such as Linear, orrery, MinerU, Tavily or an S3 store, reached through an adapter for its kind. The capability that uses it keeps its own configuration and rules; the Integration is only how Orqestra reaches the system. One where people hand work in may have its own MCP Server, such as GitHub's or Linear's: Orqestra keeps that server itself, signed in to through the Integration's own app, enabled while the Integration is; the Admin sees it on the MCP page but neither edits nor deletes it, and Agent Definitions may allow it like any other.
_Avoid_: Connector, plugin, Connection

**Integration Installation**:
Orqestra's app installed by an Admin into one workspace of an Integration where people hand it work, such as a Linear workspace. There it acts as itself rather than as the Admin who installed it, so people can assign issues to it and mention it. The Admin registers the app with the Integration and enters its credentials in the console; installing one that installs by OAuth needs that workspace's admin to approve. At most one exists per Integration, and installing again, for a new app or the same one, replaces it. One the Admin has disabled keeps its credentials and every Integration Account, but is hidden from Users and drops the events it is sent until it is enabled again.
_Avoid_: Linear connection, Linear account, Linear Installation

**Integration Account**:
A person of an Integration Installation's workspace, such as a Linear user, a member of a Feishu or WeCom organization, or the sender of a mail, linked to the User who proved to be them. They prove it by signing in to the Integration as them from the My Tools page (GitHub, Linear, Feishu), which, for an Integration with its own MCP Server, is their Connection to it, or, where they cannot (WeCom, email), by opening, signed in to Orqestra, a link the app sent where only they read it: a one-to-one chat or a reply mail. It is how Orqestra knows whom an Integration Session is for, never by email. Each User links at most one per Integration, and picks there the Agent that takes the work they hand in through it. One linked by a Connection keeps its token, as that Connection; otherwise Orqestra keeps none of that person's tokens. The account tells Orqestra whom a session is for: a shared Integration Session runs with the Integration's App credentials, never that Connection's token, while a private one may use the User's Connections.
_Avoid_: Connection (that is an MCP Server's), linked email

**Integration Session**:
One piece of work handed to Orqestra's app in an Integration Installation's workspace: Linear's Agent Session, an issue the app is mentioned in, a chat with the app, a document comment, or a mail thread. It starts when someone there delegates work to the app, mentions it or writes to it, and goes on with what they write in it. A chat without threads is one session per chat, per person in a group, until they ask to start afresh. Each one opens one Conversation for the User that person linked as their Integration Account, with the Agent that User picked for it, or the default Agent when they picked none or theirs can no longer be picked. Its first message names the issue, if any; GitHub's also names its repository, and elsewhere the Agent works out the repository from the issue and what it is told, or asks with a Question. Later messages go to the same Conversation, marked as from the Integration, and only that User's reach it. Someone who linked no Integration Account is asked to link one, and to write again once they have. A session that others read, such as an issue, a document comment or a group chat, is shared and reaches the Agent wherever a linked User mentions the app; a private session, such as an email or a one-to-one chat, is only the sender's. A shared session runs with the Integration's App credentials: its Run has no per-User OAuth MCP Server Tools or Connections, no personal Memory or Recall, and no User Git Host token, and in GitHub its Sandbox signs in as the App with an installation token scoped to the source repository. A private session runs with the User's authority: their Connections, per-User MCP Server Tools, Git Host token and personal Memory or Recall remain. Replies always go out as the App, whatever the session: when a Run ends, Orqestra posts one fixed closing activity — its reply, Question or failure, or only fixed status and a private Conversation link for a shared surface — into the session as the app itself and is its only writer, so the Agent writes its reply as its final answer and does not post into the thread itself with any tool; intermediate steps and internal Agent exchange produce no repeated public callback. An external event opens only its Integration Session Conversation and never creates or changes a local Issue; a Link to the external item added on an Issue grants no access to it.
_Avoid_: Linear thread, Linear task, session

**Search**:
The Tool that queries the web and returns matching pages. The command menu's Workspace search separately finds a User's Workspaces and Issues by name, title or `#N` number; Issues have no Type or Field to match.
_Avoid_: Web search, lookup

**Scrape**:
The Tool that reads one web page and returns its content as Markdown.
_Avoid_: Fetch, extract, crawl

**Search Provider**:
An external service that serves Search and Scrape, such as Tavily, Firecrawl or DeepSeek, configured by an Admin with its own API key, independently of any Provider. An Admin picks one Search Provider for Search and one for Scrape; only the Search Providers Orqestra supports can be configured, each at most once.
_Avoid_: Tool Provider, Provider

**Parse**:
The Tool that turns an Attachment of the Agent's Conversation, or of one above it that started it, such as a PDF, an image or an Office document, into Markdown, keeping its text, tables and formulas, served by the Document Parser. It parses a long document a range of pages at a time, each range at most once; the Agent reads the same result each time it asks.
_Avoid_: OCR, extract, convert

**Document Parser**:
The external service that serves Parse, such as MinerU, whether its online service or one the Admin hosts, configured by an Admin with its address and key; only the kinds Orqestra supports can be configured, and at most one is in use.
_Avoid_: OCR Provider, OCR service, Provider

**Model**:
A specific LLM offered by a Provider; an Agent runs on a Model but is not one. Every Agent offers every Model an Admin has enabled, and the one the Admin marks as the default (else the first enabled) is used when the User picks none or picked one since disabled; it also titles Conversations. With no Model enabled, every Agent is offline. A Model's price is the Catalog's unless an Admin overrides it to correct it.
_Avoid_: Agent, engine

**Provider**:
A vendor endpoint that serves Models, such as DeepSeek or Anthropic, picked from the Catalog and configured by an Admin with an API key. Each Catalog Provider can be configured at most once.
_Avoid_: Vendor, backend

**Catalog**:
Every Provider and Model Orqestra knows about, with their defaults such as context length. Admins configure Providers and enable Models from it; nothing outside it can be used.
_Avoid_: Preset, registry, template

**Usage**:
The tokens one Model request consumed and their cost at the Model's price at the time, counted against the User, the Agent that made it and the Model. Every request counts, whether for a Turn's step, compaction or a title, in a Subagent, an Incognito Conversation or a Firing's Conversation, and even when it failed, was stopped or its reply was withdrawn by a retry. Usage outlives the Conversation that caused it and is kept indefinitely. A User sees their own Usage, cost included; an Admin sees every User's.
_Avoid_: Billing, cost record, token log

**Spending Limit**:
The most a User may spend on Model requests in a calendar month, reset at the start of each month in the time zone the Admin sets. An Admin sets one default for every User, or none, and may give a single User their own instead, or none. Each request first checks what the User has spent this month; once it is used up, the request is not sent and its Run fails, Subagents included, titles are left for later, and the User cannot send until it resets or is raised. A change applies from the next request. A Background Call already going carries on, and the Run its result wakes fails the same way.
_Avoid_: Quota, budget, balance, credit

**Conversation**:
An ordered series of messages, the substrate of a personal conversation, an Issue's shared comment feed or an Issue execution. Every Conversation has a purpose: a personal or Subagent chat, an Issue's shared comment root, or one Agent's Issue execution. All Issue Conversations belong to the Issue's Workspace. A personal Conversation is owned by and visible only to its User; its messages may reference Issues and Files the User can read, from their own Library or from Workspaces they are Members of. A Subagent's Conversation is nested under the one that started it and is seen only through it; one started by a Firing records which Scheduled Task started it, one opened from an Integration Installation which Integration Session it is, and otherwise is like any other. An Issue execution's Messages are its retained history: a new top-level Run starts from the current input round alone, while personal, Integration, Scheduled Task and Subagent Conversations keep their existing transcript and compaction behavior.
_Avoid_: Session, chat

**File**:
A file a User owns, whether they uploaded it with a message or an Agent attached it. It has a name, size, kind, origin and a scope: `pending` while it is only uploaded into a Composer and not yet sent, `library` once it belongs to the User's Library, and `conversation` when an Incognito Conversation produced it. Its bytes are kept in object storage, apart from any Sandbox, so it outlives a Sandbox and needs none; when the Agent works on it in a Sandbox, it works on a copy, and one the Agent attaches is the file as it was when attached. One File may be shown by more than one Attachment.
_Avoid_: Upload, object, blob

**Library**:
A User's own Files, listed together newest first, searchable and filterable by origin and kind, to download or delete. A File stays in it after the Conversation it came from is deleted; deleting it from the Library removes it from every message that shows it. Incognito Conversations' Files never enter it, and neither do files only uploaded into a Composer and never sent.
_Avoid_: Drive, storage, files page

**Attachment**:
A File's appearance in one message of a Conversation: the file the User sends with their message, or the one the Agent attaches to its reply for the User to download, under a name unique in that Conversation and also its path in the Sandbox. Deleting the Conversation deletes its Attachments, not their Files. The Attachments of a reply withdrawn by a retry go with it, though its Library Files stay; a File uploaded into a Composer but never sent is soon discarded with its File.
_Avoid_: Upload, Link, document

**Turn**:
One input, a user message that wakes the Agent, a Notification, a Timer's note, an Issue comment input that wakes an Agent execution (a valid @ mention or a Question answer), and the Agent's reply to it, with the Model and thinking level picked for that input. An Issue comment that does not wake an Agent is not a Turn. Compaction never splits a Turn.
_Avoid_: Exchange, round

**Compaction**:
What replaces a Conversation's earlier Turns with a summary once it nears its Model's context length, keeping the latest Turns as they are. The summary is a handoff for that Conversation alone: it keeps what the Agent needs to go on, the User's own words where they matter, its Subagents, Background Calls, Timer and Question, and the files and Memories it touched, and says what is not yet known. It writes no Memory. A top-level Issue execution never loads or carries an earlier Run's summary into a new Run; its compaction, if any, is limited to the current input round.
_Avoid_: Handoff note, Memory, truncation

**Run**:
The work of producing one Turn's reply: a queued job a worker picks up, which streams the reply, saves it and can be stopped, or retried once it has failed. A Conversation has at most one Run at a time; inputs that arrive meanwhile are delivered between its steps, and it ends only once none are left. A top-level Issue execution's Run starts only from its current input round, without replaying earlier Runs, Tool results, compaction summaries, recent comments or the Issue body; its own steps and inputs delivered between them remain continuous, and Retry keeps that round's ordered inputs, source Question, known results and verifiable gaps. A Workspace Run records Activity on the Issue its comment conversation belongs to; it does not move an Issue's Status by itself. Each Subagent runs in Runs of its own, and the User stopping a Conversation stops its Subagents too and cancels its Timer and its Background Calls; a Run that fails cancels no Background Call.
_Avoid_: Job, task, generation

**Unattended Run**:
A Run started by a Firing's prompt, a Timer's note, a message from an Integration Session or an Issue comment that mentions an Agent, in a Conversation where no User message has arrived in Orqestra since, together with the Runs of the Subagents it starts. It stops after a limited number of steps or a limited time, set by the Admin, ending with what it has so far, and is never retried on its own. It may end with nothing to report instead of a reply: it has completed, but its Conversation is not made Unread and no Alert goes out. The User's next message in that Conversation makes its later Runs ordinary ones again.
_Avoid_: Background run, headless run, autonomous run

### Memory

**Memory**:
One note an Agent keeps about a User across Conversations, such as a preference, a fact about them or work in progress, written by the Agent during a Run and kept in the Memory Service, shaped like a file: a path, a short description, a source and a Markdown body. Its source says how the Agent knows it: the User stated it, confirmed what the Agent inferred, or it is only inferred. Memories belong to the User, not to an Agent: every Agent reads and writes the same ones, unless the User turned memory off, the Conversation is Incognito or no Memory Service is configured, while a Subagent can only read them. A Memory never expires; the Agent updates or deletes it when it turns out stale or wrong, and an inferred one waits to be confirmed or dropped. Only the User can see, edit and delete their Memories, and Orqestra offers an Admin no view of them; turning memory off leaves them unused until it is turned back on, and they outlive the Conversation that wrote them.
_Avoid_: Fact, profile, note, knowledge

**Memory Service**:
The separate service that keeps every User's Memories, as Markdown files in one git repository per User, and serves them: the Agent's memory Tools over MCP, and to Orqestra the Memory Index, what changed since a version, the Memory page and undoing a change. It finds Memories with grep, makes each change a commit Orqestra can undo, and refuses to overwrite a Memory changed since the Agent last saw it. Orqestra decides who uses it and how: the User, memory on or off, Incognito, Subagents reading only.
_Avoid_: Memory backend, memory store, memory database

**Memory Index**:
The list of a User's Memories by path, one line each with its path and description, the Memory Overview left out, that an Agent sees in its Conversation rather than its prompt, so a Memory written elsewhere leaves the prompt's cache alone: a snapshot of it, with the Overview's body, the first time and once compaction cut the last one off, then only what changed since, each added as a Run starts and ahead of each new input, and kept in the Conversation, though no User sees it as a message and Recall never finds it. The Agent reads a Memory's body only when it needs it. Past its budget of about 2,000 tokens a snapshot is folded to each top-level directory with how many Memories it holds, for the Agent to list or search. Each snapshot and change is taken at one version of the Memories, which the Agent names when it changes one it saw there.
_Avoid_: Memory file, summary, profile

**Memory Overview**:
The one Memory at the path `overview`, a short summary of what matters most about the User that names the Memories holding the detail; its whole body is in every snapshot of the Memory Index, and in a change once it changed, ahead of the list, which leaves it out, however far the Index is folded. Any Agent that writes memory keeps it, a Memory Tidying above all; until one writes it, a Run has none.
_Avoid_: Profile, summary, pinned memory

**Recall**:
The Tool that finds a User's past Conversations by keyword, lists those had in a span of time, and opens them, so an Agent can use what was said before even if no Memory holds it, and check what a Memory was written from. It comes and goes with memory, and never finds an Incognito Conversation.
_Avoid_: Search (that is the web), history search, chat search

**Memory Tidying**:
A Scheduled Task the User sets up from their Memory page, by default every night, whose Agent reads the Conversations had since it last ran and holds them against the Memories: recording what lasts, correcting what later Conversations contradict, merging and deleting, and reviewing the Memories it only inferred or that have gone long unconfirmed. It starts from its last Firing's time. It is an ordinary Scheduled Task with an Agent that uses memory, so each Firing is a Conversation the User sees and its changes can be undone there like any other.
_Avoid_: Dreaming, consolidation job, memory maintenance

**Incognito Conversation**:
A Conversation the User starts with memory off: its Agent neither reads nor writes Memories nor uses Recall, and Recall never finds it. It is chosen when the Conversation starts and cannot be changed afterwards; otherwise it is an ordinary Conversation.
_Avoid_: Private chat, temporary chat
