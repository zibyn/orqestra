# Orqestra

A self-hosted platform where signed-in users talk to an AI agent, with identity delegated to an external identity provider.

## Language

### People and access

**User**:
A person in Polaris' User pool who may use Orqestra, identified by their Polaris `sub`. Who may sign in, and with which role, is decided in Polaris; Orqestra remembers every User who has used it, with their latest name and email and when they were last active, and the settings it keeps for them, such as their Spending Limit. A User removed in Polaris is still remembered, along with their Usage. Every User is either an Admin or a Member.
_Avoid_: Account, customer

**Admin**:
A User holding the `orqestra:admin` Entitlement at Orqestra's API in Polaris, allowed to configure Providers, Search Providers, MCP Servers, the Sandbox Provider, Skills, Agent Definitions and Integration Installations in the console.
_Avoid_: Superuser, owner

**Member**:
A User allowed to sign in to Orqestra who is not an Admin.
_Avoid_: Normal user, regular user

**Project**:
A durable shared space where Members and Agents work together: it owns its Members, Threads, Issues, Decisions, Status definitions, Files, Pins, a Brief, Activity, Attention and Usage. A Thread is the default collaboration surface; an Issue is an optional contract that may link several Threads. Every Member may read the Threads visible to them, its Issues and its Decisions; an Owner or Editor may write in it, and a Viewer may not. Project Runs use no personal Memory or Recall, since what the Agent learned from one User would be read by the others. Routed by id, not name, and removable only after it is archived.
_Avoid_: Workspace, Space (the domain term is Project), Folder, Team, Organization

**Shared Context**:
What a Project keeps for everyone to work from, as opposed to one person's Memory: the Brief, Decisions, Files, Pins, Threads and Issues. Project Runs read it; they never read a User's personal Memory.
_Avoid_: Project memory (Phase C), knowledge base

**Project Brief**:
A Project's Markdown description of what it is: goals, scope, conventions, and where it stands. An Owner or Editor edits it, and the Agent of a Project Thread may read or replace it whole with the `project_brief` tool; last writer wins. Every Project Run starts with the Brief as it stood then, in its system prompt; an edit applies from the next Run. It differs from an Agent Definition's `instructions`, which say how to work rather than what the Project is, and from an Issue's or Decision's body, which says what one piece of work or one choice is.
_Avoid_: Project memory, system prompt, description (the Project's short `description` is separate)

**Project Member**:
A User or an Agent in a Project, with one of three roles: Owner, Editor or Viewer. A Project has exactly one Owner, always a User and enforced by the database; Editor and Viewer may be a User or an Agent. The same role has the same permissions whether its holder is a User or an Agent: an Editor creates Threads and Issues, writes, adds Participants, changes Status, proposes and accepts Decisions and comments, and a Viewer reads without writing. The Owner adds and removes Members, changes roles and transfers ownership. Admins have no content access to a Project unless they are Members, and an Owner has no special read access to a private Thread.
_Avoid_: Collaborator (the v1 term), participant (a Participant is an Issue's or Thread's)

**Project Owner**:
The one Project Member with role Owner, always a User. They add and remove Members, change roles, transfer ownership, and archive or delete the Project. Status definitions and the Review Policy are managed by Owners or Editors.
_Avoid_: Admin, owner (unqualified), creator

**Agent Member**:
An Agent that is a Project Member: it has its own Agent Definition id, identity and role, can be a Participant in Threads and Issues, and appears in messages and Activity as itself. An Owner or Editor adds it to a Project and names its Sponsor. It runs with its own Project role, not as another User's delegate.
_Avoid_: Bot, delegate, worker

**Sponsor**:
The User behind an Agent Member: the Agent's Runs use this User's Spending Limit and external Connections, while the Agent keeps its own identity. An Agent Member has exactly one Sponsor per Project, and the Sponsor must be an Owner or Editor of that Project. A Sponsor is not the Agent's superior; it is only where resources and billing come from.
_Avoid_: Owner (the Project's), delegate, parent

**Issue**:
An optional contract in a Project: a title, a Markdown body stating the goal, scope and acceptance criteria, an Issue Type, a Status, Participants, a priority, an optional due time, custom Field Values, Artifacts, Activity, and links to 0..n Threads. The Issue Type decides which custom fields the form shows and which are required. It is not the Project's entry point: a Thread exists without it, and an Issue is created from a Thread or on its own. Any Project Member may read it; an Owner or Editor may create and write it; a Viewer may not. It belongs to one Project for life and never moves. Its creator or the Project Owner may delete it; deleting it unlinks its Threads but keeps them, and whether an Agent may move it to a done-type Status depends only on the Review Policy, never on its being an Agent.
_Avoid_: Task (unless it is an Issue Type's name), ticket, card

**Issue Type**:
A Project-defined form type for Issues: a name, icon and color, an order, and whether it is the default. Every Project starts with Task (default), Bug and Feature, and may add custom types. A type decides which Field Definitions it shows and which are required; an Issue can change type, and fields not on the new type stay stored but hidden. Deleting a type in use is refused.
_Avoid_: Status, workflow, template, category

**Field Definition**:
One Project-level custom field: a stable `key`, a name, a controlled type (`text`, `number`, `select`, `multi_select`, `date`, `person`, `url` or `checkbox`) and, for the select types, its options. It is attached to Issue Types through `issue_type_field`, with required and position. Its type cannot change once values exist, and it cannot be deleted while values exist.
_Avoid_: Property (Notion's arbitrary property model), column, attribute

**Field Value**:
One Issue's value for one Field Definition, validated by the field's type: text, number, option id(s), ISO date, a Project Member for `person`, a URL, or a boolean. Required means the Issue Type requires it on create and update.
_Avoid_: metadata, custom data

**Participant**:
A Project Member attached to an Issue, either a User or an Agent. An Issue may have several or none; Participants appear in My Work and Attention. Being a Participant is not a permission: the Project role still decides what its holder may do. Any Owner or Editor may add or remove one. It is distinct from a Thread Participant: an Issue links Threads, but its Participants are not automatically in them.
_Avoid_: Assignee (the v2 term), owner, delegate

**Issue Status**:
One Status a Project defines for its Issues: a name, a type (`todo`, `active`, `done` or `canceled`) and a position. Every Project starts with Todo, Doing and Done, and may add, rename, reorder or delete Statuses. Status is a field of an Issue, not a fixed state machine: any Owner or Editor may change it, and the change is recorded in Activity. Board columns are Statuses.
_Avoid_: State (a fixed state machine), workflow stage, column

**Thread**:
A first-class Conversation in a Project: a title, a visibility (`project` or `private`), Participants, messages, an optional Agent (at most one in A2), and optional links to one Issue and one Decision. A Thread exists without either; it is the default surface where Members and Agents talk, share files and make progress. A Project Chat is a Thread with no Issue or Decision. Every message records its author (User or Agent); a Run belongs to the Thread's Agent. A Thread's Run uses no personal Memory or Recall. A Thread may be deleted; its Issue and Decision remain.
_Avoid_: Session, chat (a chat is a Project Chat), Issue Thread

**Thread Visibility**:
Whether a Thread is `project` or `private`. Every Project Member may read a `project` Thread; only its Participants may read a `private` one, and a non-Participant sees 404, never that it exists. The Owner has no special read access to a private Thread. An Owner or Editor may change it.
_Avoid_: Public/private channel, access mode

**Thread Participant**:
A Project Member explicitly attached to a Thread, either a User or an Agent. In a `project` Thread every Member may read; Participants are the people and Agent the Thread is about, and receive its Attention. In a `private` Thread Participants are the access list: only they may read it. The creator and the Thread's Agent are Participants; a mentioned Member is added. Being a Participant is not a permission: the Project role still decides what its holder may do.
_Avoid_: Issue Participant (that is the Issue's), member

**Activity**:
An immutable Project event: a Thread created, updated or linked, an Issue created or its Status changed, a Participant added or removed, an Artifact added or removed, a Decision proposed/accepted/superseded, a Review requested/approved/changes requested, a Run started or ended, a Member added, removed or their role changed, or a Pin added or removed. Comments are not Activities; they are messages in a Thread. The Project Activity feed and each object's Activity are views of the same append-only log.
_Avoid_: Comment, log, message, Issue Activity

**Artifact**:
A lightweight titled link/file attached to exactly one Issue, Thread or Decision: a Project File, a URL, a pull request or a document. It carries no version, lineage or metadata; those stay in the source system (Git/CI/release, MLflow/W&B/DVC, DOI/Zenodo). Attaching the same file or link to a second object creates a second Artifact. Deleting the object removes its Artifacts, not the Files.
_Avoid_: Attachment (a File's appearance in a message), evidence store, versioned artifact

**Decision**:
A first-class record of a choice a Project made, kept as shared context: a title, a Markdown body, a status (`proposed`, `accepted` or `superseded`), who proposed and who decided it, and optional links to Threads and an Issue. Owners and Editors, User or Agent, may propose it; an Owner or Editor accepts it. Once accepted it is immutable; it can only be superseded by a newer Decision. It is not an Issue: it has no Status, Participants, Board column or Review.
_Avoid_: Issue (a Decision is not work to do), ADR, note

**Pin**:
A Project-level marker putting one object at the top of the Project's shared context: a Decision, an Artifact, an Issue, a Thread or a message. Any Member may read Pins; an Owner or Editor adds or removes one. Pinning does not change the object.
_Avoid_: Star, favorite, bookmark

**Attention**:
A per-User entry in the Inbox that something in a Project needs their eyes: a mention, a reply in a Thread they take part in, being added to an Issue, a Review request, a Decision proposed or decided, an Agent Question or a failed Run, or being invited to a private Thread. It records the Project, a reason and a subject (Thread/Issue/Decision/message), and the actor; `conversationId`/`messageId` are navigation context. It can be marked read. Agents have no Attention; mentioning an Agent wakes it instead. Personal Conversations keep their own Unread and Alert.
_Avoid_: Alert (that is a personal Conversation's), Notification (that is a Subagent's result), Inbox (that is a Conversation's Run input; the UI's Inbox page lists Attention)

**Thread Comment**:
A message in a Thread that does not wake its Agent; the Agent reads it in its next Run. Only a message that mentions the Agent or is sent with Ask agent wakes it. It is how Members discuss work on the same surface as the Agents, without every remark becoming a Turn.
_Avoid_: Message (a message may be a Turn), note, Issue Comment

**Review Policy**:
A Project's optional rule (`requires_review`, off by default). When on, an Agent moving an Issue to a `done`-type Status does not move it at once: a Review record is opened with the target Status, and a human Owner or Editor must approve before the Issue enters that Status. A human moving it to a done-type Status needs no such approval and cancels any pending Review. Each request is a Review record with a target Status, requester, decision and comment; the Issue's `review_state` is that record's projection. It is a policy, not a Status or a fixed workflow. Decisions have their own `proposed`/`accepted` states, not this policy.
_Avoid_: Workflow, approval state, Review (a Review Status may exist, but the policy is separate)

**Project Chat**:
A Project Thread with no Issue and no Decision: a shared discussion among Members and the Agent, started from the Project page. It is a Thread like any other; when the discussion produces work, an Issue can be created from it and linked, and the Chat keeps being a Thread.
_Avoid_: Project conversation, chat room, temporary chat

**Identity Provider**:
Polaris, the external OIDC server that owns the User pool and signs Users in on Orqestra's behalf.
_Avoid_: IdP, SSO server, auth server

### Agent

**Agent**:
A role the user converses with, such as a general assistant or a translator, defined independently of the Model it runs on.
_Avoid_: Bot, assistant, model, persona

**Agent Definition**:
The reusable description of an Agent, maintained by Admins: who it is (its name, description and instructions), the Tools it may use (every Tool available at a Run unless it names only some) and its Skills, and whether Users can pick it. It is reloaded for every Run, so a change applies from the next Run, and it has no versions. It names no Model or memory setting for talking to Users: the User picks the Model and thinking level for each message, and their own setting decides memory. It may name the Model and thinking level it runs on as a Subagent. Users start Conversations only with Agents they can pick; any definition can serve as the template for a Subagent.
_Avoid_: Profile, persona, preset

**Subagent**:
An Agent that another Agent starts to carry out one task from a fresh context, in a Conversation of its own nested under the starting one and titled by it, using an Agent Definition as its template or the built-in general worker. Whatever its template, it is told that its replies go to the Agent that started it. It runs on the Model and thinking level its starting Agent names for the task, else its template's, else its starting Agent's, passing over a Model not enabled. It works in the background and can outlive the Run that started it; when it finishes, its work goes back as a Notification. The starting Agent can send it further instructions, continue it once finished, or stop it; the User can only view and stop it. A Subagent can start Subagents of its own, down to a depth the Admin sets; stopping one stops every Subagent below it, and it has not finished, so sends no Notification, while any Subagent it started, or any Background Call it made, is still at work.
_Avoid_: Child agent, worker

**Notification**:
The input that hands a finished Subagent's work, or how a Background Call ended, to the Agent that started it. A Subagent's carries every reply it ended a step with since that Agent's latest brief or message to it, so a summary written after waiting for its own Subagents does not replace what it said before; then why it failed, when it did; then the files it attached since, small text ones quoted. It reaches that Agent between two steps of its current Run, or starts a new Run when none is going. A Subagent the User stopped, or a Background Call the User cancelled, sends one too, but it waits for the next User message instead of starting a Run, unless it is the last of the Agent's own work still running, when it wakes the Agent to sum up; one that arrives while the Agent waits on a Question waits for the answer.
_Avoid_: Callback, event, result message

**Alert**:
What Orqestra sends to a User's browser, once they have turned Alerts on there, when work needs their attention or has a result for them: a top-level Conversation's Run ended other than by the User stopping it, an Agent asked a Question, a Firing failed, a Scheduled Task was paused or finished on its own, or a Project Thread or Issue added them, an Issue changed Status, a Review was requested or decided, a Decision was proposed or decided, or a Run failed. A Run that completes with no reply the User has not seen, such as an Unattended Run with nothing to report, sends none. It names the Thread, Issue, Decision or Scheduled Task and how it stands, never what the Agent wrote, and opening it shows that Thread, that Issue, that Decision, or the Scheduled Task when no Conversation came of it. A browser already showing that Thread, Issue or Decision shows no Alert. A Subagent finishing, a Background Call ending or a Timer ringing sends none of its own; the Run they lead to does. A Scheduled Task can be set not to alert when it completes, but its failures and Questions always alert.
_Avoid_: Notification (that is a Subagent's or Background Call's result), Attention (that is a Project Inbox entry), push, notice, message

**Unread**:
How a top-level Conversation stands once a Run has ended with a reply the User has not seen, until they open it. A Run the User stopped, or an Unattended Run that ended with nothing to report, leaves it as it was, and a Subagent's Conversation is never unread itself. A Project Thread's unread is per User (`thread_read`), counted from the last message they read; an Issue has no Unread of its own: its attention is its Activity, its review state and its related Threads.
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
Where every input to a Conversation waits, a User message that wakes the Agent, a Notification, a Timer's note or further instructions to a Subagent, until its Run delivers them between two steps, in the order they arrived. A Thread Comment that does not wake the Agent is not an input; it is written to the Thread for the next Run to read. The UI's Inbox page lists Attention; this Inbox is a Conversation's input queue.
_Avoid_: Queue, mailbox, pending messages, Attention (the Project Inbox page)

**Wake**:
What an input does when it arrives in the Inbox of a Conversation that has no Run going: it starts one. Every input wakes its Conversation, except a Thread Comment (not an input), the Notification of a Subagent that was stopped or a Background Call that was cancelled, which waits for the next one. A Thread's `@agent` message, or the start of a Thread that has an Agent, is an input and wakes it. A stopped Subagent, or a Background Call the User cancelled, still wakes an Agent that waits for its own Subagents or Background Calls when it is the last of them to end, so it can sum up; one that arrives while the Agent waits on a Question waits for the answer.
_Avoid_: Trigger, resume

**Outcome**:
How a Subagent's work stands: queued while it waits for a free slot, running, or how its latest Run ended: completed, partial (cut off at an Unattended Run's step or time limit), failed or stopped. Its Notification carries it. A Conversation's own state is its status instead: idle, running or failed.
_Avoid_: Status (of a Subagent), state, result

**Tool**:
A capability an Agent can call during a Run, such as Search, Scrape or those of an MCP Server, served by an external service rather than by Orqestra itself. A Tool with no service to serve it is unavailable, and an Agent that would use it runs without it.
_Avoid_: Function, plugin, skill

**MCP Server**:
An external service, configured by an Admin, that serves Tools to Agents over the Model Context Protocol. An Agent Definition that names no Tools uses every enabled MCP Server; naming `mcp:<id>` narrows it to that one. One the Admin has disabled or that cannot be reached is unavailable until it is back, while deleting one removes it from every Agent Definition's explicit list. How it is signed in to is found when the Admin saves it, as Claude does: per User, where each User's calls go through their own Connection, when it signs in with OAuth or the Admin gives a pre-registered Client; otherwise shared, with the request headers the Admin set (an API key, for example) used for every User, who all then see the same data.
_Avoid_: Connector, integration, plugin

**Connection**:
One User's own sign-in to one per-User MCP Server, made beforehand by that User on their Connections page and used for every call to it in their Conversations, Subagents' and Firings' included; a User has at most one per MCP Server. It is either connected or needs reconnecting, once the service no longer accepts it. An Agent gets a per-User MCP Server's Tools only in a Run whose User has a working Connection to it, and otherwise never learns of them; a Connection made during a Conversation counts from its next Run, and one that stops working during a Run fails that call while the Agent goes on. The User can disconnect at any time. A Connection to an Integration's own MCP Server is also the User's Integration Account there: made from that Integration's one row on the Connections page, it links the account, and disconnecting ends both; a new OAuth client of the Integration ends every Connection to it. Otherwise, the Admin deleting the MCP Server, switching it to shared, changing its address or its sign-in setup, or adding or changing its Git Host ends every Connection to it, while disabling it keeps them. An Admin sees who is connected to each MCP Server, never their credentials, and cannot disconnect a User.
_Avoid_: Connector, grant, link, account link, authorization

**Git Host**:
A per-User MCP Server whose sign-in also works for git, marked so with the host it signs in to: by the Admin, or, for GitHub's own MCP Server, which Orqestra keeps for the GitHub Integration, by Orqestra itself. Once a User has a working Connection to it, the Agents of their Conversations, Subagents' and Firings' included, clone, push and open pull requests there from their Sandbox as that User; without one they work there signed in to nothing, and ask the User to connect.
_Avoid_: Git Provider, Git account link, Git integration

**Background Call**:
A call to an MCP Server's Tool that the service chooses to carry on in the background instead of answering at once. The Agent learns only that it has started and goes on, while Orqestra checks on it, through the same sign-in the call was made with, until it ends; its result then arrives in the Inbox and wakes the Conversation. Starting one spends the same budget as starting a Subagent. The User can cancel it, and stopping the Conversation, retrying past the Turn that made it or deleting the Conversation cancels it too. One that needs more input from the User is cancelled and fails, since Orqestra cannot ask for it, as does one still going past a limit the Admin sets or one the service loses track of.
_Avoid_: MCP Task, task, job

**Skill**:
A folder of know-how in the Agent Skills format, added by an Admin by upload or written in the console: a `SKILL.md` with a name, a description and instructions, plus any reference files, scripts and assets it brings along. Its name identifies it. Every upload or edit makes a new version, and Agents use the current one, which an Admin can roll back to an earlier version. An Agent sees only the name and description of each Skill its Agent Definition allows, and reads the rest or runs its scripts in its Sandbox when a task calls for it; a User can also invoke one explicitly from the composer, the only way to use a Skill marked as not invoked by the Agent. A Skill is not a Tool: it tells an Agent how to do something, and is never a service the Agent calls. Without a Sandbox Provider every Skill is unavailable. Disabling one makes it unavailable until it is enabled again, and deleting one removes it from every Agent Definition.
_Avoid_: Plugin, prompt, template, Tool

**Sandbox**:
The isolated machine where an Agent reads its Skills, runs their scripts and works on files, served by the Sandbox Provider. A Conversation gets one the first time its Agent needs it, whenever a Sandbox Provider is configured, with or without Skills; it sleeps when idle and wakes with its files intact, until the Conversation is deleted. A Subagent works in the Sandbox of its top-level Conversation, from a folder of its own under `/workspace/subagents/` where its commands and relative paths start, naming in its result the files it leaves; so files pass between the Agents of one tree, each told only of the Skills its own Agent Definition allows, though the files of every one written there stay. Reading and running in it are Tools, served by the Sandbox Provider.
_Avoid_: Container, VM, workspace, code interpreter

**Sandbox Provider**:
The external service that serves Sandboxes, configured by an Admin with its address, credentials and environment template; Orrery is the only one supported, and at most one is configured. All Users' Sandboxes run under its one credential.
_Avoid_: Runtime, execution backend

**Integration**:
An outside system Orqestra talks to, such as Linear, orrery, MinerU, Tavily or an S3 store, reached through an adapter for its kind. The capability that uses it keeps its own configuration and rules; the Integration is only how Orqestra reaches the system. One where people hand work in may have its own MCP Server, such as GitHub's or Linear's: Orqestra keeps that server itself, signed in to through the Integration's own app, enabled while the Integration is; the Admin sees it on the MCP page but neither edits nor deletes it, and Agent Definitions may allow it like any other.
_Avoid_: Connector, plugin, Connection

**Integration Installation**:
Orqestra's app installed by an Admin into one workspace of an Integration where people hand it work, such as a Linear workspace. There it acts as itself rather than as the Admin who installed it, so people can assign issues to it and mention it. The Admin registers the app with the Integration and enters its credentials in the console; installing one that installs by OAuth needs that workspace's admin to approve. At most one exists per Integration, and installing again, for a new app or the same one, replaces it. One the Admin has disabled keeps its credentials and every Integration Account, but is hidden from Users and drops the events it is sent until it is enabled again.
_Avoid_: Linear connection, Linear account, Linear Installation

**Integration Account**:
A person of an Integration Installation's workspace, such as a Linear user, a member of a Feishu or WeCom organization, or the sender of a mail, linked to the User who proved to be them. They prove it by signing in to the Integration as them from the Connections page (GitHub, Linear, Feishu), which, for an Integration with its own MCP Server, is their Connection to it, or, where they cannot (WeCom, email), by opening, signed in to Orqestra, a link the app sent where only they read it: a one-to-one chat or a reply mail. It is how Orqestra knows whom an Integration Session is for, never by email. Each User links at most one per Integration, and picks there the Agent that takes the work they hand in through it. One linked by a Connection keeps its token, as that Connection; otherwise Orqestra keeps none of that person's tokens.
_Avoid_: Connection (that is an MCP Server's), linked email

**Integration Session**:
One piece of work handed to Orqestra's app in an Integration Installation's workspace: Linear's Agent Session, an issue the app is mentioned in, a chat with the app, a document comment, or a mail thread. It starts when someone there delegates work to the app, mentions it or writes to it, and goes on with what they write in it. A chat without threads is one session per chat, per person in a group, until they ask to start afresh. Each one opens one Conversation for the User that person linked as their Integration Account, with the Agent that User picked for it, or the default Agent when they picked none or theirs can no longer be picked. Its first message names the issue, if any; GitHub's also names its repository, and elsewhere the Agent works out the repository from the issue and what it is told, or asks with a Question. Later messages go to the same Conversation, marked as from the Integration, and only that User's reach it. Someone who linked no Integration Account is asked to link one, and to write again once they have. A session that others read, such as a group chat, reaches the Agent wherever a linked User mentions the app. When a Run ends, the session gets its reply, its Question or its failure.
_Avoid_: Linear thread, Linear task, session

**Search**:
The Tool that queries the web and returns matching pages.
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
An ordered series of messages, the substrate of a Thread. In a Project it is a Thread (first-class, with visibility and Participants); an Issue's Conversation is a Thread linked to the Issue, and a Thread exists without one. A Project Chat is a Thread with no Issue or Decision. A personal Conversation is owned by and visible only to its User. A Subagent's Conversation is nested under the one that started it and is seen only through it; one started by a Firing records which Scheduled Task started it, one opened from an Integration Installation which Integration Session it is, and otherwise is like any other.
_Avoid_: Session, chat (a chat is a Project Chat)

**File**:
A file a User owns, whether they uploaded it with a message or an Agent attached it. It has a name, size, kind, origin and a scope: `pending` while it is only uploaded into a Composer and not yet sent, `library` once it belongs to the User's Library, and `conversation` when an Incognito Conversation produced it. Its bytes are kept in object storage, apart from any Sandbox, so it outlives a Sandbox and needs none; when the Agent works on it in a Sandbox, it works on a copy, and one the Agent attaches is the file as it was when attached. One File may be shown by more than one Attachment.
_Avoid_: Upload, object, blob

**Library**:
A User's own Files, listed together newest first, searchable and filterable by origin and kind, to download or delete. A File stays in it after the Conversation it came from is deleted; deleting it from the Library removes it from every message that shows it. Incognito Conversations' Files never enter it, and neither do files only uploaded into a Composer and never sent.
_Avoid_: Drive, storage, files page

**Attachment**:
A File's appearance in one message of a Conversation: the file the User sends with their message, or the one the Agent attaches to its reply for the User to download, under a name unique in that Conversation and also its path in the Sandbox. Deleting the Conversation deletes its Attachments, not their Files. The Attachments of a reply withdrawn by a retry go with it, though its Library Files stay; a File uploaded into a Composer but never sent is soon discarded with its File.
_Avoid_: Upload, artifact, document

**Turn**:
One input, a user message that wakes the Agent, a Notification, a Timer's note or the start of a Thread that has an Agent, and the Agent's reply to it, with the Model and thinking level picked for that input. A Thread Comment that does not wake the Agent is not a Turn. Compaction never splits a Turn.
_Avoid_: Exchange, round

**Compaction**:
What replaces a Conversation's earlier Turns with a summary once it nears its Model's context length, keeping the latest Turns as they are. The summary is a handoff for that Conversation alone: it keeps what the Agent needs to go on, the User's own words where they matter, its Subagents, Background Calls, Timer and Question, and the files and Memories it touched, and says what is not yet known. It writes no Memory.
_Avoid_: Handoff note, Memory, truncation

**Run**:
The work of producing one Turn's reply: a queued job a worker picks up, which streams the reply, saves it and can be stopped, or retried once it has failed. A Conversation has at most one Run at a time; inputs that arrive meanwhile are delivered between its steps, and it ends only once none are left. A Project Thread's Run records Activity (and, when the Thread is linked to an Issue, that Issue's); it does not move an Issue's Status by itself. Each Subagent runs in Runs of its own, and the User stopping a Conversation stops its Subagents too and cancels its Timer and its Background Calls; a Run that fails cancels no Background Call.
_Avoid_: Job, task, generation

**Unattended Run**:
A Run started by a Firing's prompt, a Timer's note, a message from an Integration Session, or the start of a Thread that has an Agent, in a Conversation where no User message has arrived in Orqestra since, together with the Runs of the Subagents it starts. It stops after a limited number of steps or a limited time, set by the Admin, ending with what it has so far, and is never retried on its own. It may end with nothing to report instead of a reply: it has completed, but its Conversation is not made Unread and no Alert goes out. The User's next message in that Conversation makes its later Runs ordinary ones again.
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
