# Weave Foundation Architecture

The installable official `weave-web` plugin contributes protected read-only
`web_search` and `web_fetch` tools through the existing SDK and shared Tool Pipeline.
It owns only its explicitly selected Tavily environment configuration and a bounded
public-HTTPS adapter with DNS address validation/pinning, cancellation and complete
source URLs. Trusted ESM remains in-process; `network:request` is a review declaration,
not a sandbox. Strict TypeScript author source is rebuilt by the existing CLI into
a byte-verified single ESM artifact; ordinary import, review, activation and
Generation retention apply. No Runtime/Session/HTTP/SDK boundary is expanded.
Contracts precede implementation in the
[web plugin design](../superpowers/specs/2026-11-23-web-plugin-design.md).

Safe turn file undo replaces direct snapshot overwrite with complete before/write
evidence, root identity and current-content checks. Session owns append-only
capture, write-outcome and per-file undo-operation facts; Runtime owns shared-root
serialization and resumable guarded restore; Server checks Project/Session
membership and terminal turns before invoking it; Studio reviews captured diffs
and explicitly confirms through HTTP. A durable write-intent barrier prevents lost
captures from hiding earlier changes. AgentRunner’s optional turnAdmission port
serializes only Session read and durable turn start with the same root queue,
closing the terminal-check/new-turn race without holding a lock through tools.
Legacy before-only snapshots remain readable
but unavailable for restoration. This is cooperative process serialization, not OS
CAS or a multi-file transaction, and excludes shell/MCP effects. Contracts are
recorded before implementation in the [safe undo design](../superpowers/specs/2026-11-23-safe-turn-undo-design.md).

Runtime context assembly enforces an estimated request budget over the final
system, tools and message content, including images, skeletons and truncation
markers. It preserves complete user content and failure text; if its faithful
candidate exceeds the usable budget, Runner fails before calling the model.
Middleware rewrites are validated and deeply snapshotted before the final
budget check, so lazy provider consumption uses the exact isolated request
that was checked. Invalid rewrites fail at the Runtime protocol boundary.
This is a heuristic estimate, not a provider tokenizer guarantee. The revised
[context contract](../superpowers/specs/2026-11-18-agent-context-management-design.md)
defines the accounting and minimum-candidate behavior.

When that estimate passes 85% of the usable window, or the provider reports
`context-overflow`, Runner first replaces older history with a model summary
made by the Session's own model, appended as a `context.compacted` fact. Covered
events stay in the log and `recall` still reads them; a failed summary falls back
to the deterministic path. See the
[model summary design](../superpowers/specs/2026-11-30-context-model-summary-design.md).
Studio's built-in `/compact` (`POST /sessions/:sessionId/compact`, admitted only
through the execution Session gate) and local `/status` card follow the
[built-in commands design](../superpowers/specs/2026-11-30-builtin-compact-status-design.md).

Weave-maintained Skills ship as self-contained schema-2 instruction data. Server
assigns official discovery attribution only to code-owned exact GitHub source and
full manifest identities; operator index metadata grants no maintainership or
privilege. Studio mirrors that category but routes installable GitHub releases
through normal preview/import/review/activation. Distributed official IDs are
protected only in index admission, not globally reserved from installation. The
[official Skills design](../superpowers/specs/2026-11-22-official-skills-design.md)
records these cross-app contracts before implementation. The first packaged
release pins content commit `5809b6a8fe2d987735a3dbd782df1bff1fd5af43` and was
acquired through the real GitHub transport before submission/index generation;
see the [release record](../learning/2026-11-22-official-skills.md).

Declarative custom panels add governed closed JSON in Plugin, immutable current-only
binding and durable-prefix projection in Server, and independent HTTP validation
and native rendering in Studio. Marketplace stays in left navigation; stable
plugin tabs join the right panel system. Forms prepare editable command text for
explicit Send. Reads execute no plugin callbacks and retain no Generation pins;
Session lifecycle follows the observed prefix, with bounded retained projections
rather than a new store-level memory or deletion guarantee. The contracts are
recorded before code in [ADR 0010](../adr/0010-declarative-plugin-panels.md) and the
[panel design](../superpowers/specs/2026-11-22-plugin-panels-design.md).

The plugin ownership repair binds service consumer views to frozen kernel
identities and records only accepted governed contributions. Standard Session
writers reject foreign namespaces through both direct use and factory deps;
event readers expose metadata without registry mutation. Host service lifetime,
Session history and Tool Pipeline behavior remain independent. This prerequisite
for custom panels is specified before code in
[ADR 0009](../adr/0009-plugin-consumer-ownership.md) and the
[owner-boundary design](../superpowers/specs/2026-11-22-plugin-owner-boundary-design.md).

The repository-local Plugin developer CLI is an independent leaf consuming only
Plugin and Plugin-host. It scaffolds typed Tool/Command or no-entry Skills projects,
checks the actual SDK, builds single ESM payloads and packs verified directories.
It does not install dependencies, execute author configs or change trust. Source,
payload and output-container contracts are defined before implementation in
[ADR 0008](../adr/0008-plugin-developer-tooling.md) and the
[CLI design](../superpowers/specs/2026-11-22-plugin-developer-cli-design.md).

Declarative Skill packages extend installation with a strict schema-2 descriptor,
`host:declarative` and no executable entry. The host reads bounded text snapshots
and adapts them to the existing governed Skills seam; exact trust, independent
activation, Generation retention and the shared Tool Pipeline remain authoritative.
No authority format or marketplace version change is needed: reviewed full
manifest plus directory digest already bind the payload type. See the
[design and implementation plan](../superpowers/specs/2026-11-22-declarative-skill-packages-design.md)
and [ADR 0007](../adr/0007-declarative-skill-packages.md), recorded before code.

Skills provides protocol references, core Session facts, Runtime turn context and
governed plugin contributions in an end-to-end Server/Studio vertical slice.
The [Skills contract](../superpowers/specs/2026-11-22-skills-design.md) defines exact
source and bundle identity, lazy resources through the shared Tool Pipeline,
per-generation/per-turn pins and required audit. This is instruction data;
execution and approval stay under existing Runtime policy. The [usage guide](../learning/2026-11-22-skills.md) covers authoring, selection,
progressive resources, durable provenance and exact retries. The
[text-package guide](../learning/2026-11-22-declarative-skill-packages.md) covers
no-entry distribution; the developer CLI is the independent leaf described above,
and custom panels use the governed SDK described above. Current verified Codex, Harness and Kimi
references and official-content choices are recorded in the
[reference audit](../learning/2026-11-22-official-plugin-references.md).

Stage 6.5 index extension adopts multiple cached marketplace sources and a
repository-maintained directory with deterministic submission tooling. Server
owns HTTPS discovery and the current source list (one atomically replaced JSON
file with a revision check); Studio uses guarded HTTP.
Discovery never grants trust or executes code. Fixed GitHub releases continue
through the existing preview, immutable import and separate activation flow.
The approved cross-package contract and pinned Harness reference are in the
[indexes design](../superpowers/specs/2026-11-22-plugin-marketplace-indexes-design.md).

Stage 6.4 adds public GitHub acquisition at a complete commit and optional
subdirectory. `plugin-host` validates bounded Git commit/tree metadata and raw
blob content inside a callback-scoped private scratch directory. Server preserves
remote provenance and imports only bytes matching the preview; saved request
replay remains offline. Studio adds a GitHub source form and source-aware review
and history. Installation still creates an inert candidate and activation remains
a separate human decision. Acquisition cleanup drains before store ownership is
released. See the [GitHub design](../superpowers/specs/2026-11-22-github-plugin-acquisition-design.md)
and [usage and validation](../learning/2026-11-22-github-plugin-acquisition.md).

Stage 6.3 extends Studio's App-owned plugin catalog and management
gate with the existing managed installer API. It pairs the manual, MCP and
managed catalog observations, preserves confirmed authority heads, and keeps
exact undecided requests in App memory for explicit retry. Candidate import,
reviewed activation and rollback remain separate user decisions; saved
decisions and actual published versions have separate displays. Desktop adds
a purpose-validated native folder chooser and first binding for its default
plugin root. Custom directory overrides retain the existing Server path and
binding rules. See the
[Studio design](../superpowers/specs/2026-11-22-studio-plugin-installer-design.md)
and [implementation plan](../superpowers/plans/2026-11-22-studio-plugin-installer.md),
plus [usage and development-process validation](../learning/2026-11-22-studio-plugin-installer.md).

Stage 6.2d adds a loopback HTTP installer for already bundled local ESM
directories when Server startup owns the registered store. The installer
uses bounded, transient previews and publishes reviewed bytes before
recording a candidate. Import grants no trust or selection and preserves a
healthy Generation. Reviewed activation and rollback bind exact persisted
candidate identities. Managed JSON projects durable decisions, actual
members captured in the same ticket, and a cached catalog.

Real loopback tests with SQLite and filesystem readback verify namespace
ordering, pinned payloads, isolated setup and terminal publication failures,
and owned shutdown and release retry. A request disconnected before commit
can leave a reusable artifact without a durable decision. Application
continues after a postcommit disconnect, and replay after restart returns
the saved decision with application status unknown. The cached catalog
remains available after observed store ownership loss while Server is
reachable. Stage 6.3 adds the Studio and Desktop management surface. See
the [installer design](../superpowers/specs/2026-11-22-managed-plugin-installer-api-design.md)
and [implementation plan](../superpowers/plans/2026-11-22-managed-plugin-installer-api.md).

Stage 6.2c.2 integrates managed plugin authority and artifact ownership into
Server startup. With local ESM enabled, a registered store automatically resumes
at its bound root before source preparation or HTTP listen. An unregistered
store requires explicit `allow-unbound` for its first binding. Default
unregistered startup leaves the store unopened. Sticky IDs from installation
history reserve the namespace even with local ESM disabled.

One admin queue serializes reloads and manual, MCP and managed mutations.
Server adopts paired local and MCP snapshots together, quarantines IDs claimed
by both managed history and non-removed MCP declarations, and validates MCP
authority before bounded reads that verify selected, enabled and trusted
artifacts against their durable candidates. Generation publication checks the
exact managed identity, including its activation sequence, against current
selection, trust, namespace and lease. A Generation with managed members checks
the ownership latch and lease at the Session queue head. Ownership loss blocks
new turns if the current Generation has managed members, withdraws managed
eligibility and cancels unpublished work while preserving current and retired
Generation pins.

The private selection API records a durable decision and reports application
to a Generation separately. Replay returns the original decision and current
authority without runtime effects. Owned `stop()` and `pluginHost.dispose()`
share retryable shutdown phases. They drain dispatched artifact and admin work
before cancelling turns, keep Session persistence open through terminal writes,
and release the lease only after tracked plugin work settles. Failed startup
uses the same cleanup phases.

Normal owned startup loads eligible selected managed ESM plugins, including on
restart with binding options omitted. The existing `/plugins` and `/commands`
GETs project cached state. Published managed members appear as path-free
`kernel` entries, manual rows keep their discovery paths, and public failures
use safe messages while retaining raw causes privately. Managed desired and
retired state stay private in those existing endpoints. The discovery catalog
belongs to Stage 6.5. See the
[managed source design](../superpowers/specs/2026-11-21-managed-plugin-source-design.md)
and [Server plan](../superpowers/plans/2026-11-21-managed-plugin-source-server.md).

Stage 6.2c.1 adds package support for explicitly selected managed ESM plugins.
The artifact store returns the validated concrete entry. The shared local source
combines manual declarations with explicit selections, sticky ID reservations,
enabled exact trust and a completed manual scan. Managed preparation uses a
bounded verifier and synchronous authority checks before import, factory and
setup; its disposal waits for actual setup settlement. The Generation runner
can check admission at the actual Session queue head before pinning resources
or invoking Runtime. These callbacks carry no Server, HTTP or SQLite types, and
the standalone host keeps its manual contract. See the
[managed source design](../superpowers/specs/2026-11-21-managed-plugin-source-design.md)
and [package plan](../superpowers/plans/2026-11-21-managed-plugin-source-support.md).

Stage 6.2b adds a Server-private owned artifact-store factory. It binds an exact
authority UUID/path and artifact root through append-once metadata, then retains
an exclusive transaction on a separate rollback-journal SQLite connection. Main
authority transactions remain short. Guarded artifact calls share one existing
store queue, synchronously abort on observed ownership loss, and drain while the
lease remains held during normal quiescence. See the
[ownership design](../superpowers/specs/2026-11-21-plugin-store-ownership-design.md)
and [protocol and limits](../learning/2026-11-21-plugin-store-ownership.md).

Managed plugin updates and artifact reclamation (R2-11). An installed managed
plugin with a newer compatible release in a ready marketplace source reports
`update`. One confirmation, bound to the reviewed candidate digest, the replaced
selection and both authority revisions, imports the candidate and activates it.
The replaced artifact is then deleted once no retained Generation uses it;
uninstall reclaims the same way, the Server start sweeps unreferenced objects,
and Studio no longer offers local rollback. Plugin state is current-state data per
the ADR 0005 amendment; the managed authority keeps its replay-verified operation
log in this release, and the per-plugin current-state table with a non-destructive
migration is deferred (see the
[GC design, section 9](../superpowers/specs/2026-11-24-plugin-artifact-gc-design.md#9-实现补充g1-一键更新与制品回收r2-11)).

Stage 6.2a adds Server-private plugin authority persistence on one SQLite
connection. Installation, existing trust and managed operation logs are appended
atomically; every successful fresh managed request, including no-op, has one
durable operation. Replay returns that original decision with current validated
authority, without applying it again. Managed results are fully constructed and
frozen before COMMIT; the legacy trust facade keeps mutable detached copies and
rejects writes for sticky managed IDs. See the
[authority design](../superpowers/specs/2026-11-21-plugin-authority-design.md) and
[usage and boundaries](../learning/2026-11-21-plugin-authority-database.md).

Stage 6.1 provides a bounded filesystem artifact store in `@weave/plugin-host`.
It copies already bundled directories without executing them, validates concrete
payload bytes and publishes hidden content-addressed paths. It never overwrites
published content, grants trust, changes selection or reloads a Generation; its
owner may delete one artifact by digest through `remove`. Stage 6.2a adds the
durable selection and reviewed activation
records used by the later Server composition. See
[ADR 0005](../adr/0005-plugin-installation-and-distribution.md) and the
[installation design](../superpowers/specs/2026-11-21-plugin-installation-design.md), plus
[artifact-store usage](../learning/2026-11-21-plugin-artifact-store.md). This is a
filesystem API, not an end-to-end installer or installation UI.

Hook confirmation: a manual local plugin that subscribes to `weave.llm.request`
or `weave.tools.around` without listing it in `contributes.hooks` keeps the
subscription but receives no dispatch until the user confirms it in Studio. The
confirmation is bound to the plugin id and content digest, stored as plugin
state beside the authority tables, and takes effect from the next Generation. See
the [hook capability design](../superpowers/specs/2026-11-24-plugin-hook-capabilities-design.md).

Stage 5.4 extends Studio's existing App-owned plugin catalog store with the MCP
HTTP catalog and a shared ESM/MCP write gate. The two catalogs are published
together only after their complete generation/admission projections agree;
bounded GET reconciliation never starts processes. Saving a launch configuration
and reviewing its canonical trust snapshot are separate actions. Explicit reload
rebuilds both extension sources, and immediate removal decisions can cancel all
current and retired turns. Studio remains an HTTP/SSE client with no runtime,
process, filesystem or secret access. See the
[MCP design §10.5](../superpowers/specs/2026-11-21-mcp-stdio-design.md) and
[Studio implementation plan](../superpowers/plans/2026-11-21-studio-mcp-management.md).

This document explains the first runnable Weave slice, the implemented
headless Agent Loop, the shared Tool Pipeline, and the Project/Session
persistence boundary. It is a learning and maintenance guide, not a
replacement for the package APIs or tests.

## Native Agent task contract

The [Agent task design](../superpowers/specs/2026-11-23-agent-tasks-design.md) and
[ADR 0011](../adr/0011-one-shot-agent-tasks.md) define the next slice before code.
Runtime owns bounded one-shot child Session admission, exact materialization,
cross-log reconciliation and observation through the existing Execution Service.
Parent facts and immutable child origin remain durable; deltas, approval state,
retained leases and live cancellation authority remain transient.
Root Stop All facts preserve the exact target list, including empty lists, for
operation retries across Server restart. Per-task cancellation retains the first
cause.
A root runs at most four children at once. Further children are accepted as
`queued` (`agent.task.accepted` with `queued: true`) and start in acceptance
order after an append-only `agent.task.started`; the ten-minute deadline counts
from the start. See the [queue design](../superpowers/specs/2026-11-30-agent-task-queue-design.md).
The Agent decides for itself when to delegate: the system prompt carries a short
"when to delegate" section whenever `agent_spawn` is in the run's tools. The
optional execution field `delegation: 'off'` (a Studio setting, default on) keeps
the four child task tools out of that run's tool authority, so they are neither
offered nor executable. See the
[auto delegation design](../superpowers/specs/2026-11-30-agent-auto-delegation-design.md).

Generic plugin-host retained leases pin the actual parent Generation and pass
through its existing Session queue. Server binds private run authority and the
Project's monotonic folderRevision; Runner and Pipeline enforce the same exact
tool subset, including after LLM middleware and after approval. Children default
to read-only access; explicit workspace access shares the Project folder and its
existing approval policy by default. Access is distinct from ask/trust/yolo approval mode.
`agent_spawn` may name a custom Agent; the child's tools are the parent's current
tools intersected with that Agent's whitelist.
With `isolation: "worktree"` (see the [worktree design](../superpowers/specs/2026-11-30-task-worktree-isolation-design.md))
the child works in its own Git worktree under the data directory; the Project
binding stays the authority and only the resolved workspace root moves. A
finished worktree task's changes are applied to the Project folder (conflicts
write nothing) or discarded, by the parent Agent's tools or by the user in
Studio; applying never commits. No OS isolation is implied. Studio observes tasks and
approvals over HTTP/SSE; it cannot create Runtime authority. Studio does not delegate
by hand: a Turn's spawned tasks appear as one summary card in the conversation, and the
side panel's tasks page lists every task of the root Session grouped by Turn (see the
[summary card design](../superpowers/specs/2026-11-30-subtask-summary-card-design.md)).

Cross-Session writes have no joint transaction: preallocated IDs, exact readback
and conservative uncertain-state fences prevent duplicate launches. Restart
interrupts unfinished work and shutdown keeps stores open while cleanup or
durable settlement remains incomplete. These are implementation contracts;
completion and measured evidence are recorded in the plan as work proceeds.

## Background execution and recovery contract

Background turns use Runtime `AgentExecutionService`, around the stable
Generation Runner facade. Session appends `execution.accepted` before production
and `execution.finished` after durable Turn confirmation. HTTP subscribers own
only observations; disconnect does not cancel the run. Explicit cancellation,
bounded snapshots/cursors, Session lifecycle admission, restart interruption and
shutdown drain follow the [background execution design](../superpowers/specs/2026-11-23-background-executions-design.md).
Studio replaces the exact live Turn by stable execution/Turn identity and returns
to Session history only after its durable terminal prefix is readable. The old
POST SSE endpoint remains a compatibility path; production Studio uses separate
acceptance, observation and cancellation. No direct execution or HTTP dependency
is added to lower package layers.

The [message queue contract](../superpowers/specs/2026-11-23-message-queue-design.md)
extends this service as the sole per-Session FIFO scheduler. Append-only accepted,
claimed, finished and reordered facts preserve immutable logical inputs and frozen
sampling defaults; queued work acquires its Generation only at actual start.
Waiting capacity is bounded to 10 per Session and 100 globally. Separate metadata
queue SSE and revision-checked controls keep browser observation independent from
scheduling. Stop affects the exact current execution and preserves waiting work;
server restart interrupts all unfinished entries without replaying tools. Studio
separates admission from observation and reconciles exact Turns while the next
execution is already live. Tool Pipeline and plugin authority remain unchanged.

A queued message may instead be marked `insert`
([design](../superpowers/specs/2026-11-30-insert-into-running-turn-design.md)).
At a step boundary of the execution it was queued behind, after the reply and its
tool calls have finished and before the next model call, the Runner asks the
service to move the earliest such message into the running Turn. The user
message and an `execution.finished` fact (`reason: inserted`, `insertedInto`)
are one append, so a message is either still queued or delivered. If that
execution ends first the message stays an ordinary queued item. Insert messages
cannot request skills.

A finished user message of a root Session can be edited and forked
([design](../superpowers/specs/2026-11-30-edit-and-fork-session-design.md)).
`planSessionFork` in `@weave/session` turns the history before that message into
the first batch of a new Session of the same Project: messages, tool facts,
plans, skill and prompt audit facts, compactions (cover sequence remapped) and
the finished executions of the copied Turns. Queues, approvals, running
executions, sub-task facts, file-change facts and the original Session are left
alone, so undo only ever applies to the new Session's own Turns. The new Session
records `forkedFrom`; `POST /sessions/:id/fork` creates it and admits the edited
message as its first execution in one gate, idempotently per request id. Files
are not restored.

The Studio history page reads `GET /executions`, a read-only, cursor-paged timeline of
accepted executions across Projects (see the
[history page design](../superpowers/specs/2026-11-30-studio-history-page-design.md)).
It is derived from the append-only `execution.*` facts through two SQLite indexes
(schema `user_version` 2, non-destructive) and the shared projection cache, examines
at most 1000 acceptances per request and returns summaries only. Deleted Sessions are
hidden; sub-task executions nest under their parent execution.

Session content search (`GET /search/sessions`, see the
[content search design](../superpowers/specs/2026-11-30-session-content-search-design.md))
covers titles and user/assistant message text only. Its index is a derived SQLite FTS5
`trigram` table maintained by the Session Store inside `append` (schema `user_version` 3),
rebuilt from events by a background catch-up, and removed per Session on deletion. Queries
under 3 characters use a bounded `LIKE` window and builds without FTS5 fall back to a bounded
event scan. Snippets are plain text with structured highlight ranges, never markup.

## Project file context contract

The [project file context design](../superpowers/specs/2026-11-23-file-context-design.md)
defines explicit Composer/file-tree selection before implementation. Protocol
owns strict relative refs and summary values. Session stores one immutable
`execution.accepted.fileContext` bundle, validates it against ordered logical
refs, and projects only exact started user-message summaries. Runtime owns the
bounded rooted capture helper and the core `captureFiles` admission port; Server
resolves authoritative Project/Session membership and composes that port. Exact
request replay precedes capture, and queue promotion never rereads accepted files.
The Composer “添加上下文” menu's “当前文件” item adds the file open in the file
panel to these same refs. “Git 变更” and “项目目录” use the
[composer context design](../superpowers/specs/2026-11-24-composer-context-attachments-design.md):
the execution input names `contexts` kinds only, and Runtime captures Git status
and diff (no shell, no external diff or textconv, `.env` diffs omitted, 128 KiB)
or the ignore-aware file list (2000 entries or 64 KiB) inside the same 5 second
acceptance budget. Session stores the frozen text in the optional
`execution.accepted.workspaceContext`, so replay never rereads the workspace.

The Runner validates the durable claimed execution and exact input inside Turn
admission before starting any captured request, then renders saved file content
before both initial and tool-loop context budgeting. Metadata, queue SSE and
Session HTTP responses expose summaries/counts only. Studio submits paths,
preserves draft ownership and shows snapshot semantics; ordinary `@path` text
alone grants no capture. Limits are eight UTF-8 files, 64 KiB each and 256 KiB per
batch, with complete acceptance or rejection. No dependencies are added.

Node path checks, no-follow opens and observed incarnation checks remain subject
to external parent-path races; they provide no descriptor-relative OS sandbox or
atomic multi-file snapshot. The existing Tool Pipeline, approval, plugin and
Generation boundaries remain authoritative.

## The Request Path

The Server exposes a health check, a thin Approval control plane with REST and
SSE adapters, and a thin Agent POST + SSE adapter. The Agent Runner remains a
Runtime API used directly by tests, CLI, desktop callers, and the Server
composition root; Server only transports its transient events.

```mermaid
flowchart LR
    A[HTTP GET /health] --> B[apps/server main]
    B --> C[createServerRuntime]
    C --> D[createRuntime]
    D --> E[LLM Provider Registry]
    D --> F[SQLite Session Event Store]
    A --> G[Hono createApp]
    G --> H[Read Runtime status]
    H --> I[Zod health response]
    I --> J[200 running or 503 unavailable]
```

Agent execution follows a separate adapter path:

```mermaid
flowchart LR
    A[HTTP POST /sessions/:id/executions] --> B[Zod body validation]
    B --> C[Runtime AgentExecutionService]
    C --> D[Injected AgentRunner]
    D --> E[Runtime LlmClient]
    D --> F[Runtime ToolPipeline]
    D --> G[SessionEventStore]
    D --> H[AgentRuntimeEvent]
    H --> I[GET /sessions/:id/executions/:executionId/events SSE frame]
    I --> J[Browser fetch ReadableStream]
```

The first Studio surface makes the browser boundary explicit:

```mermaid
flowchart LR
    A[Studio React App] -->|POST JSON| B[Vite /sessions proxy]
    B --> C[Server execution HTTP adapter]
    C --> D[Runtime AgentExecutionService]
    D -->|AsyncIterable events| E[Runtime AgentRunner]
    E --> F[LlmClient]
    E --> G[ToolPipeline]
    E --> H[SessionEventStore]
    C -->|SSE execution frames| A
    A -->|disconnect only detaches| C
    A -->|explicit POST cancel| C
```

Project and Session management uses a separate request path:

```mermaid
flowchart LR
    A[Studio React App] -->|GET /projects| B[Server Workspace API]
    A -->|POST/PATCH/archive/restore/delete| B
    B --> C[SessionService]
    C --> D[Workspace ProjectStore]
    C --> E[SessionEventStore]
    E --> F[Session Projection]
    F --> B
    B -->|JSON summaries and details| A
```

`apps/studio` only consumes the HTTP/SSE contract. It does not import
`@weave/runtime`, `@weave/session`, or Node-only modules, and it does not invoke
tools or write Session events directly. The Vite `/agent` proxy is a local
development convenience; `/projects` and `/sessions` use the same local Server
target. The proxies do not change the package boundary. Server validates the
request, applies SessionService lifecycle rules, and transports data, while
Runtime remains the source of truth for Agent behavior.

Production Studio first accepts durable input through `POST /sessions/:id/executions`,
then observes GET SSE by execution identity. Browser abort detaches observation;
only the explicit cancel API aborts the Runtime-owned producer. Refresh rebuilds
the whole owned Turn from a bounded snapshot/replay cursor. Terminal history is
used only after its durable sequence watermark is readable. Process restart
interrupts unresolved accepted executions and never replays their side effects.

The former `POST /agent/runs/stream` adapter has been removed. Every start goes
through the execution service, preserving one admission boundary for lifecycle,
idempotency and busy checks. Tests that need an Agent turn without an execution
service call `AgentRunner.run` directly.

The Server does not create a model client per request or invoke a tool
definition directly. `main.ts` starts the Runtime and injects one stable
Runner facade into `createApp()`. Server generations behind that facade own
their kernel, Tool Registry, plugin Providers, Tool Pipeline, Agent Runner,
prompt audit and plugin/command catalogs. Tests can inject a fake Runner
without a real provider or TCP socket.

`@weave/plugin-host` owns the generic generation controller; it knows only
requests with `sessionId`, an optional `signal`, and asynchronous event
iterables. The first `next()` queues a turn. When that Session's earlier turn
has finished producing, the next turn pins the current generation. Different
Sessions can run concurrently. An independent pump releases the pin and Session
queue when production ends, even if a consumer has not read its buffered
events. Returning an iterator aborts its execution and waits for cancellation
to settle before the Session can advance.

Server assembles a candidate with fresh registries, then publishes its runner
and catalogs together. Repeated `createServerAgentRunner` calls return the
existing facade; concurrent first calls share one initialization and its first
options, with retries allowed after failure. Configuration changes use explicit
assembly and publication. A failed candidate is disposed without replacing the
current generation. An old generation retires after its final running turn;
an immediate replacement also aborts turns in all retired generations.
Retirement errors do not undo a published replacement and are reported at final
host disposal. The controller can block new turns until a successful
replacement; later trust-management code uses that to honor durable revocation
when rebuilding fails.

Runtime owns the shared Approval Broker and Session Store. Legacy plugins
registered through `registerServerPlugins` run setup once and lend their
contributions to each generation; only final ServerHost disposal closes those
resources. Generation-owned kernel plugins dispose with their own generation.
Shutdown stops accepting HTTP connections and aborts/drains the facade before
closing stores, so cancellation can still persist terminal Session facts while
an SSE response or Approval is pending.

Approval control requests follow a separate path. `GET /approvals/stream` is
`Cache-Control: no-store`, sends an SSE comment heartbeat (`: keep-alive`) every
15 seconds, and Studio ignores comment frames, reconnects with exponential
backoff (300 ms doubling, capped at 5 s) and drops frames over 1 MiB:

```mermaid
flowchart LR
    A[HTTP Approval Client] --> B[Hono Approval Routes]
    B --> C[Runtime.get ApprovalBroker]
    C --> D[In-Memory Approval State]
    D --> E[Waiting Tool Pipeline]
    E --> F[Approved Tool Execution]
    D --> G[Broker Subscription]
    G --> H[SSE Approval Stream]
```

At startup, `apps/server/src/main.ts` validates the port with Zod, creates the
server Runtime, opens the Project Store and Session Event Store, starts its
services, and binds Hono to `127.0.0.1` (or the `--host` / `WEAVE_HOST` address, which
enables an access token). The default database path is resolved
by platform: macOS uses `~/Library/Application Support/Weave`, Windows uses
`%APPDATA%/Weave`, and Linux uses `$XDG_DATA_HOME/weave` or
`~/.local/share/weave`. Explicit `databaseFile` and `dataDirectory` options
remain available, followed by `WEAVE_DATABASE_FILE` and `WEAVE_DATA_DIR`.
Tests can still inject In-Memory stores. A request enters
`apps/server/src/app.ts`, reads the Runtime status, validates the response
shape, and returns `200` only when the Runtime is running; otherwise it returns
`503`.

The desktop composition root is `apps/desktop`. Electron Main calls
`startServer(<recorded port or 0>, { databaseFile, dataDirectory, studioDirectory, providerSecretCodec })`, so the operating system
chooses an available local port and the Server itself hosts the built Studio
(`apps/studio/dist`) on the same origin; the window loads
`http://127.0.0.1:<port>/`. Desktop records the port in
`<userData>/desktop-state.json` and starts on it next time, so the Studio origin
(and the localStorage bound to it) survives restarts; if that port is taken it
falls back to a random port once and records the new one. `WEAVE_STUDIO_URL` still points the window at a
development Vite server, in which case `studioOrigin` allows that exact origin
through CORS. The Renderer never opens SQLite or reads an API Key. Its
Workspace, Provider, and Agent clients use the same `runtimeApiUrl()` helper in
browser and desktop modes: the browser uses Vite-relative paths, while the
desktop Preload supplies the local Server base URL.

On macOS the desktop window hides the system title bar
(`titleBarStyle: 'hidden'` with inset traffic lights); other platforms keep the
native frame. Main passes `--weave-window-chrome=hidden-inset|native` to the
Preload, which exposes only that value as `window.weaveDesktop.windowChrome`.
Studio writes it to `<html data-window-chrome>`, and CSS widens the navigation
column for the traffic lights and marks header areas as window drag regions
while their controls, menus, and dialogs stay `no-drag`.

The desktop shell also hosts a user-driven terminal. `registerTerminalHost`
owns pty sessions behind `weave:terminal:*` IPC: `create` (invoke) validates the
sender origin against the Studio origin and the request with Zod, picks the
platform shell, resolves the working directory to the Project folder (falling
back to the home directory), and spawns a pty; `input`/`resize`/`dispose` act on
a session by id; `data`/`exit` are sent only to the owning renderer. The pty is
driven by the user, not the Agent, so it does not pass through Agent Approval;
the boundary is the trusted-origin check plus per-renderer output. `node-pty`
loads lazily through `createRequire` and only when a terminal is actually
spawned, and the host accepts an injected spawner so tests never load the native
module. It is a native module, so `@electron/rebuild` rebuilds it for Electron's
ABI via the desktop `rebuild` script; CI never runs that step or loads the
binary. Studio's `TerminalPanel` renders xterm.js (dynamically imported, so the
main bundle and non-desktop/browser mode do not load it) and forwards keystrokes
and output over the Preload `window.weaveDesktop.terminal` bridge.

Desktop IPC sender checks share `isTrustedSender` (`sender-origin.ts`): both
the frame `origin` and the origin parsed from the frame URL must equal the
trusted origin (the embedded Server's origin, or the `WEAVE_STUDIO_URL` origin),
the frame must be the window's main frame, and `webContents.getURL()` must be on
the same origin. A missing frame or sender, opaque origin, child frame or invalid
URL is rejected.
The terminal environment drops `WEAVE_*` variables (the Server's own
configuration) and keeps every other user variable. A main-frame navigation or
Renderer crash kills the window's ptys through `disposeSessions()`; the Desktop
app also holds a single-instance lock. On Linux, `safeStorage` reporting the
`basic_text` backend is treated as unavailable for Provider API Keys.

The settings page lists where this data lives: `GET /settings/storage` returns
the Server's real storage locations (main database, memory and retrieval
sidecars, marketplace sources, plugin and Skill directories) with existence and
size. It is read-only and answers only loopback peers (`403 storage-local-only`
otherwise), because the response contains absolute local paths. The Desktop
Preload adds `openDataDirectory()` (`weave:open-data-directory`), which opens
only the configured `userDataDirectory` and accepts no path from the Renderer.
See `docs/superpowers/specs/2026-11-27-studio-settings-design.md`.

Studio colors are CSS variables defined once in `apps/studio/src/app/app.css`.
The Appearance settings page stores a theme preference (system, light or dark)
in `localStorage`; `<html data-theme>` selects the `:root` or
`:root[data-theme='dark']` value set. In Desktop, Studio forwards the
preference (not the resolved theme) through the Preload `setTheme()` bridge
(`weave:set-theme`); Main sets `nativeTheme.themeSource`, updates window
background colors, and records `theme` in `desktop-state.json` so the next
launch starts with the right background. See
`docs/superpowers/specs/2026-11-27-studio-color-tokens-design.md`.

The old `apps/server/.weave/` directory is not automatically deleted or
migrated. It is a legacy local runtime artifact; migration requires a separate
backup, confirmation, copy, and rollback flow.

The persistence path is:

```text
Studio
  -> Project/Session HTTP API
  -> Server SessionService
  -> Workspace ProjectStore + SessionEventStore + Provider Settings Store
  -> SQLite (Desktop userData/weave.sqlite)
```

Project metadata and Session events remain separate. The Project Store keeps
Project rows and Project/Session references. The Session Event Store keeps
append-only Session facts. `projectSession()` rebuilds the current title,
messages, archive time, and deletion tombstone from those facts. The Server
returns summaries for the project tree and loads full messages only for the
selected Session.

The path is intentionally small:

```ts
const runtime = createServerRuntime();
await runtime.start();
const app = createApp(runtime);
```

`createApp` receives the Runtime interface rather than constructing services
itself. That keeps the HTTP handler thin and makes the health behavior testable
without opening a network port.

The implemented Agent Loop is a separate Runtime path:

```text
Session Projection
  -> Agent Runner
  -> LlmClient.stream()
  -> Tool Pipeline (when the model requests a tool)
  -> next model step
  -> AgentRuntimeEvent
  -> SessionEventStore.append()
```

`createAgentRunner({ llm, sessionStore })` validates an
`AgentRunRequest`, creates a missing `session.created` event, projects the
stored Session events, and appends the current user message plus a `Turn` and
`model` `Step`. It then builds an `LlmRequest` from the projected messages and
streams the model response. Text and reasoning deltas are yielded as transient
`AgentRuntimeEvent` values.

When `toolRegistry` and `toolPipeline` are supplied together, the Runner also
passes model-visible tool definitions to every request. A `tool-call-start`
plus its argument deltas becomes a complete `ToolCall`. After a
`finish.reason = 'tool-call'`, the Runner persists the assistant tool-call
message, completes the model Step, and executes each call in order through the
shared Tool Pipeline. Each call gets a `tool` Step, a durable
`tool-call.created` event, and then a `tool-result.created` event plus a
`role: 'tool'` message. The projected messages are then sent to the next model
step. The default limit is fifty model steps (`maxSteps`; the Server reads
`WEAVE_AGENT_MAX_STEPS`). Reaching it does not fail the turn: the Runner
appends `turn.completed` with `status: completed` and `reason:
agent-step-limit`, and yields `completed` with the same `reason`, so completed
tool results stay in the Session and the user can ask the Agent to continue.

`AgentRunRequest.permissionMode` selects the existing `ask` (default), `trust`
or `yolo` approval policy. It does not grant additional tools. Agent task access
is a separate authority subset: `read-only` permits only definitions whose
`readOnly` value is exactly true, while explicit `workspace` access may inherit
the parent's allowed tools. Both child modes exclude task orchestration tools;
Runner model visibility and Pipeline execution enforce the captured subset.

Studio's Settings → 运行权限 page lets the user pick the default mode for new Sessions
(`ask` or `trust` only; `yolo` is never a default) and describes what each mode asks
about. A Session that recorded its own mode keeps it. The sensitive-path text on that
page is static and mirrors `sensitive-paths.ts`.

After a valid text terminal `finish`, the Runner appends the complete assistant
message (when non-empty), the completed Step, and the completed Turn in one
batch, then yields `completed`.

Tool failures are split into two groups. A recoverable `ToolExecutionError`
(`tool-not-found`, `tool-not-permitted`, `tool-invalid-json`,
`tool-invalid-arguments`, `tool-execution-failed`, `tool-timeout`,
`tool-result-serialization-failed`, `tool-approval-rejected`,
`tool-approval-expired`) persists a failed Tool
Result, a `role: 'tool'` message describing the error, and a failed tool Step,
emits `tool-result` with `status: 'failed'`, and then continues with the next
model step so the model can correct the call or explain the outcome. The
description names the tool, the error code, and the tool's own error message;
it never contains arguments or file content. Cancellation,
`tool-approval-cancelled`, `tool-approval-required`, and errors that are not a
`ToolExecutionError` still persist failed or cancelled Step/Turn events and
rethrow the original error.

The Runner uses `projectSession()` for recovery rather than extracting
messages directly from raw events. An existing Session is continued without
adding another `session.created`; its projected messages, followed by the new
user message, become the next LLM request.

Within one `AgentRunner` instance, executions for the same Session use a
small in-memory queue. This keeps the Session read, initialization append,
model context construction, stream, and terminal append for one run together,
so concurrent calls cannot duplicate `session.created` or mix messages. The
current `SessionEventStore` contract has no CAS or lease operation, so separate
Runner instances and processes are not coordinated; that belongs to a future
Session concurrency slice.

Runtime events are not durable Session events. Deltas are for live consumers
and are never appended individually. Durable events describe the completed
assistant message and lifecycle state used for recovery, timelines, and
projection. Reasoning that the provider exposes is stored as a `reasoning`
content part on the completed assistant message, so Studio can restore the
process block after a refresh or Session switch. Tool calls and tool results
remain durable Session facts and are reconstructed into the same assistant
message's process view. A reasoning-only response still completes the Step and
Turn without creating an empty assistant message.

The Session projection also preserves the `occurredAt` value for each
`message.created` event. The Server exposes those timestamps alongside the
projected messages so clients can render message times from durable facts
instead of replacing every timestamp with a client-side "just now" label.

Token usage is a durable fact of each model step. The OpenAI-compatible adapter
requests `stream_options.include_usage` and maps cache hits and reasoning
tokens into `TokenUsage`; the Runner records `provider` and `model` on the
model `step.started` event and the provider-reported `usage` on its
`step.completed` event, and emits a transient `usage` event for live views.
The projection keeps Turn and Step timing, attributes each message to the Turn
that was running, and `GET /sessions/:id` returns per-Turn summaries
(`turns`) with usage summed over model steps. Studio shows them under each
reply and in the session overview panel; unreported counters stay absent
rather than reading as zero.

The model stream must contain exactly one `finish`, and it must be last.
Missing, repeated, or followed-by-more-output finishes produce
`agent-stream-protocol`. A Tool Call without the matching start event, a
duplicate start, or a tool finish without a complete call produces
`agent-tool-call-invalid`. If a model requests a tool without both
`toolRegistry` and `toolPipeline`, the Runner returns
`agent-tool-call-unsupported`. After `finish`, any event, including a tool
event, produces `agent-stream-protocol`.

Model and Store errors retain their original types. Once the lifecycle has
started, a model/protocol/tool failure appends failed Step/Turn events and is
then rethrown. An aborted request appends cancelled Step/Turn events and
rethrows the original cancellation/provider error. An async iterator `return()`
during in-flight execution treats consumer early-stop as cancellation, aborts
the internal signal, waits for execution to settle, and persists the cancelled
terminal state. If execution has already completed, `return()` closes the
iterator and discards queued transient events without appending cancellation.
If terminal persistence also fails, the original and persistence errors are
exposed in an `AggregateError`.

The Runtime now also exposes a shared Tool Registry and Tool Pipeline:

```text
Agent Runner
  -> Tool Registry
  -> Tool Pipeline
  -> Tool Result
```

The Registry owns stable tool names, model-facing descriptions, and executable
definitions. The Pipeline owns JSON parsing, Zod argument validation,
cooperative cancellation, timeout classification, result serialization, and
UTF-8 byte limits. Callers must submit a normalized Tool Call to the Pipeline;
they must not invoke a registered tool's `execute` function directly.

The Pipeline deliberately does not provide file access, Shell execution,
Workspace/Sandbox boundaries, Session persistence, HTTP, or SSE. It does,
however, provide the shared Approval gate for tools that explicitly declare
one. A tool being registered means only that it can pass through this common
lifecycle; it does not grant access to the host filesystem or network. Resource
access remains behind separate Workspace and future Sandbox boundaries.

Approval is modeled as Runtime-owned transient live-control state:

```text
Tool Pipeline
  -> Approval Broker
    -> pending decision
      -> approved / rejected / cancelled / expired
  -> Tool Execute
```

The Pipeline validates tool input first, creates an Approval request from the
tool's redacted summary, and invokes `execute` only after an `approved`
decision. A protected tool without a configured Broker fails closed with
`tool-approval-required`; it is never silently executed. Rejection, caller
cancellation, and expiry happen before the tool implementation and therefore
must not produce the tool's side effect.

The Broker is currently an in-memory single-process service. It retains
terminal snapshots for inspection, but it does not provide restart recovery,
cross-process coordination, identity or role permissions, or durable audit
events. Those concerns belong to a later Server/Studio control plane and must
not be simulated by the first Runtime slice.

The first Workspace boundary is a lexical `WorkspacePolicy` in
`@weave/runtime`, followed by protected UTF-8 file tools:

```text
Tool Pipeline
  -> Workspace Path Policy
    -> Workspace File Tools
        -> Approval gate
          -> future Sandbox
```

The policy requires an absolute Workspace root, accepts relative input paths,
normalizes them with `node:path`, and rejects null bytes, absolute input paths,
and paths that resolve outside the root. It returns normalized absolute and
relative paths but performs no filesystem I/O. The file tools repeat the
boundary at execution time: they resolve the real Workspace root and target,
reject symlink targets outside the root, check file type and byte limits, and
only then call `readFile` or `writeFile`.

`createWorkspaceFileTools()` exposes `read_file`, `edit_file` and `write_file`
as ordinary `ToolDefinition` values; `createWorkspaceSearchTools()` adds the
read-only `list_dir`, `glob` and `grep`, and `createCommandTool()` adds
`run_command`. They are registered in the shared `ToolRegistry` and must be
called through `ToolPipeline`, so JSON parsing, Zod validation, Approval,
cancellation, timeout classification, and result serialization remain
consistent with every other Runtime tool. The design is in
`docs/superpowers/specs/2026-11-18-agent-coding-tools-design.md`.

- `read_file` (read-only) returns small files unchanged and larger files in
  pages of up to 2000 lines and about 28 KB / 6,000 estimated tokens, ending
  with a note that gives the next `offset`, so a page is never cut silently.
  Binary files are rejected with `workspace-file-binary`.
- `list_dir`, `glob` and `grep` (read-only) list files with
  `git ls-files --cached --others --exclude-standard` in a Git repository and
  with a built-in ignore list elsewhere; they never follow symlinks, and
  `grep` never reads `.env` files. `grep` runs in a worker thread so a
  pathological regular expression is terminated instead of blocking the
  Server's event loop.
- `edit_file` replaces exact text (unique unless `replaceAll`), and its medium
  `workspace.edit_file` Approval summary carries a unified diff capped at 200
  lines. It re-reads and re-matches after approval, so a file changed while the
  request was pending fails instead of being overwritten.
- `write_file` declares a high-risk `workspace.write_file` Approval whose
  summary carries path, size, line count, overwrite state, the size of the file
  it replaces, and the directories it will create, never the content. In
  `trust` mode `write_file` and `edit_file` still ask for sensitive targets
  (`.git/`, hook and CI configuration, `package.json`, `.env` and similar,
  judged on the real path behind symbolic links) and add `askReason:
'sensitive-path'` to the summary.
- `run_command` declares a high-risk `shell.run_command` Approval for every
  call. It runs `$SHELL -c` (PowerShell on Windows) in a directory inside the
  Workspace with stdin closed, merges and trims output to its first 4 KB and
  last 24 KB, stops the whole process group on timeout or cancellation, and
  removes `WEAVE_*` and credential-like variables from the environment. Input
  requires `risk` (`low` or `high`) and `riskReason` (1 to 200 characters)
  declared by the model; a missing or invalid value is a recoverable
  `tool-invalid-arguments` error. In `trust` mode the call asks when it hits the
  deny list (never overridden by the declaration), otherwise runs when it hits
  the exact allow list, otherwise follows the declaration (`high` asks). `ask`
  and `yolo` ignore the declaration. The Approval summary carries `risk`,
  `riskReason` and `askReason`.
- `createGitTools()` adds `git_status`, `git_diff` and `git_log` (read-only, no
  Approval) and `git_commit`, `git_create_branch` and `git_switch_branch`
  (Approval operations `git.commit`, `git.create_branch`, `git.switch_branch`).
  Git runs through `spawn('git', args)` without a shell, fixed to the project
  folder, with the `run_command` environment filter, no `GIT_*` redirection, a
  30 s timeout (120 s for hook-running commands), a 128 KB output cap and no
  prompts. The write tools ask in `ask` and `trust` modes because Git hooks run
  repository code; only `yolo` skips Approval. `--amend`, `--no-verify`, push,
  reset, rebase, branch deletion and config changes are not offered. The shared
  operations live in `packages/runtime/src/git-operations.ts` so the Studio Git
  panel can reuse them. Design:
  `docs/superpowers/specs/2026-11-30-agent-git-tools-design.md`.

Studio's optional Git panel (`apps/studio/src/features/git`) reads and writes
through `GET /projects/:id/git/status`, `POST /projects/:id/git/commit` and
`POST /projects/:id/git/branches`. The routes call the same Runtime Git
operations; the write routes accept loopback peers only (`git-local-only`) and
sit behind the global local request guard. The panel also lists the commit
history through three read-only routes, `GET /projects/:id/git/log`,
`/git/commits/:sha` and `/git/commits/:sha/file`, backed by
`packages/runtime/src/git-history.ts` (structured, paged, `sha` validated).
Design: `docs/superpowers/specs/2026-11-30-studio-git-panel-design.md` and
`docs/superpowers/specs/2026-12-01-git-panel-history-design.md`.

`/review` is a builtin slash command contributed by the `builtin-commands`
plugin (`packages/plugin-builtins`) through the ordinary `weave.commands`
extension point. It expands to a read-only prompt that asks the Agent to read
the working tree with `git_status` and `git_diff` and review correctness,
security, maintainability and tests. Design:
`docs/superpowers/specs/2026-11-30-review-command-design.md`.

User-configured Hooks (`userPromptSubmit`, `preToolUse`, `postToolUse`, `stop`,
`agentSpawn`) run shell commands around conversation events. They are one
builtin plugin, `builtin-user-hooks` (`packages/plugin-builtins/src/user-hooks`),
that reaches the Runner and Tool Pipeline only through kernel hook points:
`weave.prompt.submit` (refuse a message or attach turn context, called by the
Server before it accepts an execution), `weave.turn.context` (extra
instructions for one turn), `weave.tools.around` (runs before Approval, in
every permission mode) and `weave.turn.end`. Configuration is user state in the
shared SQLite file (`user_hooks`, updated in place); each run is recorded as
`builtin-user-hooks/hook-run`. `GET/POST/PUT/DELETE /settings/hooks` and
`POST /settings/hooks/:id/test` back the Studio “钩子” settings page; writes and
trial runs accept loopback peers only (`user-hook-local-only`). Design:
`docs/superpowers/specs/2026-11-30-user-hooks-design.md`.

`GET /commands` is the one list of slash commands. Each entry has `source`
(`builtin`, `plugin`, reserved `mcp`), `kind` (`prompt`, or `action` that Studio
runs itself: `/compact`, `/status`) and a `qualifiedName`
(`<pluginId>:<name>` for plugins). Built-in names are reserved: a plugin command
with such a name or a name another plugin uses still loads and is reachable by
its qualified name; a bare name resolves to the built-in first, then to the only
plugin command of that name, and several plugins sharing it ask the user to
choose. Plugin assembly no longer fails on a repeated command name. Design:
`docs/superpowers/specs/2026-11-30-unify-slash-commands-design.md`.

`ToolApprovalRequirement.summarize(input, context)` may be asynchronous and
receives the execution context, so protected tools can validate their input and
build the summary from the filesystem before the Approval exists; an error
there fails the call without asking the user. When the Pipeline truncates any
result at its byte cap it appends a notice, so the model knows the content is
incomplete.

The tools accept either a fixed `workspace` policy or a `resolveWorkspace`
function that receives the `ToolExecutionContext` and returns the policy for
that call's Session. The Server uses the resolver form: after trusted plugins
are registered, `createServerAgentRunner(runtime, { resolveWorkspaceRoot })`
registers the Workspace tools in the order `list_dir`, `glob`, `grep`,
`read_file`, `edit_file`, `write_file`, `run_command`, and the resolver maps
the Session to its Project's
`folderPath`. A Session whose Project has no folder fails the call with
`workspace-file-unavailable`, which the Runner returns to the model as a
recoverable failure. `POST /projects` only accepts a `folderPath` that is an
existing absolute directory. The Server Tool Pipeline uses a ten-minute
timeout that also bounds the wait for Approval, so an unanswered request
expires instead of blocking the turn. Studio subscribes to
`GET /approvals/stream` and shows pending requests as cards above the
composer; a card expands to the complete request (the full command, the edit
diff, the write details, or the raw summary of other tools) in a scrollable
block. The Broker remains the only Approval state. An existing Project's
folder can be set, replaced, or cleared through `PATCH /projects/:projectId`
(`ProjectStore.updateProjectFolder()`), which applies the same validation. The
same route renames a Project when the body carries `name`
(`ProjectStore.renameProject()`); the body needs at least one field, and the
folder is validated before anything is written. `folderName` does not change on
rename because it describes the folder on disk, not the display name.

`AgentRunnerOptions.instructions({ sessionId, permissionMode, turnId })` returns system
instructions that the Runner resolves once per run and prepends to every model
request as a `system` message. The Runner never appends them to the Session, so
they always describe current state. The one exception is what plugins add: the
Server records each plugin-contributed section by hash (`prompt.section-content`
and `prompt.sections-applied`) before the turn's first model request, and a turn
fails without calling the model if that record cannot be written (design §20). The Server's default instructions name the
Agent, list the tools available in the run's permission mode and how to use
them, describe the host (OS, shell, date) and the Session's Project folder and
Git branch (or that no folder is set), and include the first 32 KB of the
Project's root `AGENTS.md`. Only facts that rarely change are included, so the
request prefix stays stable for provider prompt caching.

A run may use a [custom Agent](../superpowers/specs/2026-11-30-custom-agents-design.md)
(user definitions in SQLite, project files in `.weave/agents/*.md`). It only
narrows: its tool whitelist filters the run's tool authority, so a tool outside
it is neither listed to the model nor executable, and its prompt is appended
after every other section. The Turn request snapshot records the Agent id and
definition digest; `agent.selected` records a Session's choice.

Approval does not replace Workspace policy or filesystem validation. The file
tool still resolves the real root and target after approval, so a stale or
unsafe path cannot become valid merely because a caller approved it. There is
still residual TOCTOU risk between metadata checks and the final filesystem
call; this is not yet a complete Sandbox.

`write_file` creates missing parent directories only after resolving the
deepest existing ancestor inside the root. New writes use the exclusive `wx`
flag; an existing regular file is replaced only when the caller explicitly
supplies `overwrite: true`. This combines a product level guard against
accidental replacement with the filesystem's exclusive create operation. The
implementation still has residual TOCTOU risk between metadata checks and the
final filesystem call, so it is not yet a complete Sandbox or Approval
boundary; `run_command` in particular runs outside any sandbox and relies on
per-command Approval. A dangling symlink is rejected conservatively because
its final target cannot be proven to remain inside the Workspace.

The Server exposes Approval REST routes for polling and decisions:
`GET /approvals`, `GET /approvals/:approvalId`, and POST routes for approve,
reject, and cancel. It also exposes `GET /approvals/stream`, which sends an
initial `approval.snapshot` followed by `approval.created` and
`approval.resolved` events. These handlers validate HTTP input with Zod,
delegate to the Runtime-owned Broker, and return stable error codes. They do
not execute tools, write Session events, or keep a second approval state.

The Broker subscription is deliberately a transient, single-process contract.
The SSE adapter removes its listener when the request aborts, the stream is
cancelled, or writing fails. The snapshot is a connection initialization view,
not a durable event; disconnected clients cannot replay missed events through
this interface. Agent execution uses the same transient-event principle
through `GET /sessions/:id/executions/:executionId/events`: the adapter wraps each
`AgentRuntimeEvent` in an `event` frame (with snapshot and status frames) and
serializes the complete frame as JSON in `data`. A disconnected stream only detaches the
observer; it does not create a second cancellation state machine.

## Layer Boundaries

### Product references

Project retrieval checks the pinned official references and unavailable reads in
[its reference audit](../superpowers/specs/2026-11-23-hybrid-retrieval-design.md#11-实际读取的官方来源与取舍).
It adopts explicit source versions, local operation and observable unavailability
from Codex/Kiro/Harness; SQLite FTS5, real OpenAI vectors and rank-based RRF are
implemented within Weave's own boundaries. No other product's sandbox or source
freshness guarantee is inherited.

On 2026-11-23, explicit memory checked Codex
[`a0995c2b2b68248960c69cb812b5f4898dac7e4c` memory protocol](https://github.com/openai/codex/blob/a0995c2b2b68248960c69cb812b5f4898dac7e4c/codex-rs/app-server-protocol/src/protocol/v2/memory.rs),
Harness
[`4b399c39a6d1479cd84ca591b4d7c88e24d38a96` memory guide](https://github.com/deepseek-ai/deepseek-harness/blob/4b399c39a6d1479cd84ca591b4d7c88e24d38a96/docs/user/guide/mcp-memory.md)
and Kiro's official [Memory](https://kiro.dev/docs/memory/) and
[CLI context](https://kiro.dev/docs/cli/chat/context/) documents. Weave adopts
explicit revisions and provenance, inspectable project/personal scopes, disabled
defaults and observable cross-Session acceptance. It uses stable Project UUIDs,
keeps human review distinct from Agent approval, and adds its own append-only
receipts and exact Pipeline authority. Automatic learning, consolidation and
semantic search are deferred. The [memory reference audit](../superpowers/specs/2026-11-23-long-term-memory-design.md#10-实际核对的官方参考)
records the inspected sources and these choices.

On 2026-11-23 the web plugin checked Tavily's official Search endpoint documentation,
Codex `a0995c2b2b68248960c69cb812b5f4898dac7e4c` external search output, Harness
`4b399c39a6d1479cd84ca591b4d7c88e24d38a96` web-fetch policy/search provider, Kiro
built-in tools/permissions, IANA address registries and Node 24 HTTPS documentation.
Weave adopts distinct search/read tools, untrusted external text, explicit source
URLs and bounded same-origin redirects; its DNS pinning and conservative HTTPS443
policy are its own tested constraints, without another product's sandbox guarantees.
The [web design reference audit](../superpowers/specs/2026-11-23-web-plugin-design.md)
records exact sources, unavailable reads and live-provider validation limits.

On 2026-11-23, project file context checked Codex
[`a0995c2b2b68248960c69cb812b5f4898dac7e4c`](https://github.com/openai/codex/tree/a0995c2b2b68248960c69cb812b5f4898dac7e4c),
Harness
[`4b399c39a6d1479cd84ca591b4d7c88e24d38a96`](https://github.com/deepseek-ai/deepseek-harness/tree/4b399c39a6d1479cd84ca591b4d7c88e24d38a96)
and Kiro's official [file references](https://kiro.dev/docs/cli/chat/file-references/)
and [context](https://kiro.dev/docs/cli/chat/context/) documents. Weave adopts
explicit selection, stale-result rejection and input ownership, and deliberately
freezes complete text before queue acceptance. Codex path completion is not
claimed to freeze ordinary file text; Harness path refs and uploaded attachments
remain distinct; Kiro's truncation policy is not adopted. The
[file context design](../superpowers/specs/2026-11-23-file-context-design.md)
records exact source links and limits.

On 2026-11-22 the marketplace index extension additionally checked Harness master
`d98f5d68519215da48f3002da2cb9c9d2068d81d`. Its
[static index guide](https://github.com/deepseek-ai/deepseek-harness/blob/d98f5d68519215da48f3002da2cb9c9d2068d81d/docs/user/guide/plugin-market.zh.md)
and [generator](https://github.com/deepseek-ai/deepseek-harness/blob/d98f5d68519215da48f3002da2cb9c9d2068d81d/apps/plugin-market-generator/README.zh.md)
support independently hosted discovery. Weave adopts multiple index sources and
fixed installation targets, and adds its own checked-in default community
directory and GitHub PR workflow. It keeps inert import and separate activation,
and does not adopt pnpm execution or imply publisher certification. The
[indexes contract](../superpowers/specs/2026-11-22-plugin-marketplace-indexes-design.md)
records the Server/Studio and developer-tool boundaries.

Stage 6.5's [marketplace contract](../superpowers/specs/2026-11-22-plugin-marketplace-design.md)
adds a read-only Server static discovery index and a dedicated Studio page in the
left navigation. Catalog discovery uses the existing reviewed GitHub importer;
it has no trust or execution authority. The right panel remains for runtime
activity and governed custom plugin panels. Marketplace
navigation preserves App-owned management state, chat and live panel instances.

Weave benchmarks Codex, Kiro and DeepSeek Harness across product behavior,
architecture and verification. References inform explicit decisions within
Weave's own Session, Agent, Tool Pipeline and Plugin boundaries; they do not
replace those boundaries or imply another project's security guarantees.

| Reference                                                                                                                                                                                                                                                                                | Principles to learn from                                                                                  | Current Weave decision                                                                                                       |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [Codex MCP runtime](https://github.com/openai/codex/blob/bfe3c825702e9235a631a1db58f291bed7a44cfe/codex-rs/codex-mcp/README.md) and [binding tests](https://github.com/openai/codex/blob/bfe3c825702e9235a631a1db58f291bed7a44cfe/codex-rs/codex-mcp/src/binding_tests.rs)               | Bind prepared execution to the actual connection and policy; keep approval in the common execution path   | Pin each turn to its generation; no fallback to a new same-name tool or separate MCP approval path                           |
| [Kiro MCP configuration](https://kiro.dev/docs/mcp/configuration/), [security](https://kiro.dev/docs/mcp/security/) and [requirements-first specs](https://kiro.dev/docs/specs/feature-specs/requirements-first/)                                                                        | Clear configuration meaning and activation boundaries; trace requirements through design, tasks and tests | Normalize launch configuration, distinguish launch trust from tool approval, derive behavior tests from lifecycle invariants |
| [DeepSeek Harness architecture](https://github.com/deepseek-ai/deepseek-harness/blob/2e39e70496aa02986ca6a820c5d497e816b69d7e/docs/architecture.md) and [HMR](https://github.com/deepseek-ai/deepseek-harness/blob/2e39e70496aa02986ca6a820c5d497e816b69d7e/packages/boot/hmr/README.md) | Reclaim registrations, separate durable facts from live events, and serialize extension mutations         | One Server coordinator, prepare before commit, preserve old pinned generations and release resources after their final turn  |

These references were checked on 2026-11-21; source links pin the inspected
revisions where available. Harness here means `deepseek-ai/deepseek-harness`
(`@deepseek-ai/dsh`, based on Cordis). Its HMR documents describe different
recovery guarantees for different failure paths; the earlier third-party audit
mentioned in ADR 0003 is not a fresh audit of the current implementation.

On 2026-11-22, Stage 6.4 additionally inspected Harness's `plugin-market`,
`plugin-market-index` and `plugin-manager` at the same pinned revision. Weave adopts
discovery/installation separation and repository/full-commit/subdirectory identity,
while retaining prebundled immutable artifacts and independent human activation.
The [GitHub acquisition design](../superpowers/specs/2026-11-22-github-plugin-acquisition-design.md)
defines the plugin-host acquisition callback, Server provenance/API extension and
Studio review contract before their implementation. No Runtime contract changes
or additional package dependencies are required.

### Stage 5 contracts

Stage 5 local stdio MCP Tools are implemented and verified through Studio.
[ADR 0004](../adr/0004-mcp-stdio-tools.md) and the
[stdio design](../superpowers/specs/2026-11-21-mcp-stdio-design.md) define the
contracts established before implementation: an independent `@weave/mcp-client` leaf package,
a `plugin-builtins` ToolDefinition adapter, and one Server coordinator for the
complete ESM + MCP generation. `plugin-host` remains independent of Runtime and
MCP; Studio remains HTTP-only. The existing standalone PluginHost facade stays
available, while Server administration uses the sole coordinator.

Local stdio processes run with normal OS user privileges. Launch configuration
trust is separate from ESM directory-content trust, and neither a filtered
environment nor tool approval provides an OS sandbox. Since policy 2 the MCP
trust digest also binds the content of the `command` file and optional
`contentPaths` (checked again before every launch), and MCP tool descriptions
and results are labelled as third-party text; see the
[MCP trust digest design](../superpowers/specs/2026-11-24-mcp-trust-digest-design.md).
Remote MCP services use the Streamable HTTP transport (`transport: 'http'`): the
address must be `https://` (loopback hosts may use `http://`), redirects are not
followed, and header values come from host environment references whose hashes
are bound into the trust digest; see the
[Streamable HTTP design](../superpowers/specs/2026-11-30-mcp-streamable-http-design.md).
MCP resources are listed per connected service and can be attached to a message as a
frozen, untrusted `mcp-resource` context or read by the Agent through
`read_mcp_resource` under the same high-risk approval as MCP tools; see the
[MCP resources design](../superpowers/specs/2026-11-30-mcp-resources-design.md).
Prompts of trusted, connected MCP services appear in the unified slash-command list as
`source: 'mcp'` commands (`<service id>:<prompt>`); choosing one asks for its arguments and
puts the returned text into the composer draft without sending it; see the
[MCP prompts design](../superpowers/specs/2026-11-30-mcp-prompts-as-commands-design.md).
All MCP tools use the
shared Pipeline with explicit high-risk approval metadata. Stages 5.1a–5.3 are
merged; the verified Studio implementation is delivered through
[PR #82](https://github.com/GitHubxxx17/Weave/pull/82), which records its CI and
merge status. The Stage 4 sections below describe the ESM foundation; Stage 5
adds joint ESM/MCP generation management and the shared Studio catalog.

```text
                         ┌── @weave/llm ──┐
@weave/protocol ──────────┤                ├── @weave/runtime -> @weave/plugin -> @weave/server -> @weave/desktop
 stable contracts         └ @weave/session┘      lifecycle        trusted ext.     HTTP adapter     Electron host
                            durable facts
@weave/workspace (Project metadata, no internal deps) ───────────────────────────> @weave/server
@weave/plugin ── @weave/plugin-builtins (wraps the libraries as kernel plugins) ──> @weave/server
@weave/plugin ── @weave/plugin-host (finds, trusts and loads local plugins) ──────> @weave/server
@weave/studio (browser, no @weave/* imports) ── HTTP/SSE ──> @weave/server
```

### Why `protocol` Does Not Execute Behavior

`@weave/protocol` owns Zod schemas and TypeScript types for messages, tool
calls, LLM requests, stream events, and classified errors. It describes values
that can cross a package boundary. It does not open a network connection,
start a service, run a tool, or decide when an agent step should happen.

Keeping behavior out of this layer prevents a shared contract package from
silently becoming a runtime dependency with side effects.

### Why Session Is a Separate Package

`@weave/session` owns durable Session events, Store implementations, and pure
Projection logic. It depends on `@weave/protocol` for the message contract, but
does not depend on Runtime, Hono, React, or a Provider SDK. The package exposes
the `SessionEventStore` interface; Runtime consumes that interface instead of
knowing which persistence implementation was selected.

The Store is append-only: it assigns each event an ID, an increasing sequence
within its Session, and an ISO timestamp. These Store-owned fields always win:
`append()` reads only `type` and `payload` from a caller's event, so a caller
cannot override the sequence, event id, or timestamp and leave a Session that
can never project again. The In-Memory implementation gives Agent and
Projection tests a deterministic store; the SQLite implementation proves local
persistence without adding a database dependency.

The Store does not enforce Agent business order. `projectSession()` validates
that the event list starts with `session.created`, that sequences are
continuous, and that Turn and Step references exist. Keeping storage and
interpretation separate allows future snapshots and alternate read models
without changing the database boundary.

### Why Provider Types Stay in `llm`

`@weave/llm` owns `LlmClient`, the SSE parser, error normalization, the Mock
Provider, and the OpenAI-compatible adapter. Provider wire fields such as
`choices`, `delta`, and `reasoning_content` are translated there into the
protocol's `StreamEvent` values:

```ts
const client = createOpenAiCompatibleClient({
  baseUrl: 'https://provider.example/v1',
  apiKey: 'test-key',
});
```

Neither `protocol` nor `runtime` needs to know how a provider names a field or
encodes an SSE frame. This lets another provider adapter change without
leaking provider-specific types into the Runtime contract.

Provider failures do not become `StreamEvent` values. LLM clients reject with a
normalized `LlmError`; successful streams must receive the provider's terminal
`[DONE]` marker, while a response body that reaches EOF first is a protocol
failure. A provider that returns HTTP 200 but reports an error inside a stream
frame (`data: {"error":{...}}`) is classified from that error body rather than
rejected as an opaque protocol failure, so a rate limit or context overflow
keeps its stable code and retry hint.

The adapter also strips `reasoning` content from history messages before
sending them: providers regenerate reasoning each call, DeepSeek-style APIs
reject echoed `reasoning_content`, and resending it only wastes input tokens
and teaches the model to answer inside its reasoning. Besides the total
`timeoutMs`, the adapter accepts an `idleTimeoutMs` that resets on every chunk,
so the Server can bound a stalled stream (default two minutes) without cutting
off a long but healthy response. When a model step fails before emitting any
delta with a retryable `LlmError`, the Agent Runner retries it with exponential
backoff (up to twice); once a delta has reached the consumer it does not retry,
to avoid duplicate output.

### Provider Registry and Server Routing

The first Server composition root now supports more than one LLM Provider
without moving vendor details into Runtime:

```text
WEAVE_LLM_PROVIDERS
        |
        v
Server Zod configuration
        |
        v
LlmProviderRegistry
   |                 |
mock LlmClient   OpenAI-compatible LlmClient
        |
        v
AgentRunner(provider, model)
        |
        v
HTTP/SSE -> Studio
```

`LlmProviderRegistry` stores a private `LlmClient` together with a public
descriptor. The descriptor contains only `id`, `label`, `type`, and an
optional `defaultModel`. The client can capture the Server-side API Key, but
`registry.list()` cannot expose that client or its configuration.

The Server reads `WEAVE_LLM_PROVIDERS` as a Zod-validated JSON array. It always
registers the deterministic `mock` Provider, then creates an
OpenAI-compatible client for each configured entry. Environment and Settings
Providers share a Runtime-owned source. Each generation adds a private plugin
Provider table and reads a combined view; candidate assembly cannot change the
current catalog. Settings writes change only the shared source and reject ids
owned by current plugins. A Settings create reserves its id at ServerHost across
the asynchronous persistence and registration; publication rejects reserved ids
as well as source collisions. Retiring an old generation cannot remove a
replacement generation's Providers. The Settings API reads the current combined catalog, keeping Studio aligned with
the clients Runtime can resolve.

Persisted Settings records also claim their ids when their API Key is cleared
and no client is registered. The Manager synchronizes these claims on refresh,
create and deletion, independently of temporary write reservations. Assembly
and publication reject claimed ids, so a plugin cannot take an id that Settings
still owns or become mislabeled as an editable Settings Provider. Removing the
record releases its claim.

The built-in `mock` uses `createToolCommandMockLlmClient()`: it replays a fixed
demo answer, but a user message with `/tool <name> <json>` lines becomes one
tool call per line (arguments passed through verbatim), and a request that ends
with tool results gets a one-line-per-result summary. Tool and Approval flows
can therefore be exercised end to end without a real model; the tools still run
through the shared Tool Pipeline. The design is in
`docs/superpowers/specs/2026-11-19-mock-tool-commands-design.md`.

When an Agent request contains `provider: "deepseek"`, Runtime resolves that
id and its frozen descriptor before the first Session Store await. That turn
keeps the client, sampling defaults and context window through every model and
tool step. A subsequent turn reads the latest settings. An unknown id returns the
stable `agent-provider-unavailable` error and does not create a misleading
partial Turn. Runtime still accepts the older single `llm` option for callers
that do not need a Registry; Server uses Registry mode.

Studio calls `GET /settings/providers` and validates the response with its own
Zod schema. It uses the selected descriptor's default model when the user
changes Provider, then sends `provider` and `model` in
`POST /sessions/:id/executions`. Browser mode only reads `.env` configuration.
Desktop mode can submit a new API Key through the loopback settings API; the
Server immediately encrypts it with the injected Electron `safeStorage` Codec
before writing SQLite. The Settings view never receives an existing secret and
only displays `hasApiKey`.

The complete Desktop Provider path is:

```text
Studio form
  -> POST/PATCH /settings/providers
  -> Server Zod boundary
  -> ProviderSettingsManager
  -> Electron safeStorage Codec
  -> Provider Settings Store
  -> shared LlmProviderRegistry
  -> Agent Runner
```

The Manager keeps the same Registry object used by the Agent Runner. Saving a
Provider therefore affects later runs without rebuilding Runtime. It tracks the
ids it owns, so deleting or refreshing settings cannot remove a Provider
registered by a trusted plugin.

### Plugin Manifest and controlled registration

Weave's first Plugin phase adds a trusted in-process extension boundary:

```text
Plugin Manifest
  -> Plugin Context
  -> Plugin Registry
  -> Tool Registry / LlmProviderRegistry
  -> Tool Pipeline / Agent Runner
```

`@weave/plugin` owns the Manifest schema, API version check, capability
declaration, staged registration, conflict checks, immutable snapshots, and
plugin lifecycle. It does not execute model requests or tools. The Server
composition root explicitly creates a Plugin Registry and registers trusted
plugins before creating the Agent Runner.

The Plugin Context only exposes `registerTool()` and `registerProvider()`.
It does not expose Runtime, Session Store, Workspace roots, Approval internals,
Hono, or Node host APIs. A plugin Tool is still invoked through
`ToolRegistry -> ToolPipeline -> Approval / Workspace`, and a plugin Provider
is still resolved through `LlmProviderRegistry`. Plugin snapshots contain
names and public metadata only; Provider clients and API Keys remain private
to the host process.

Registration uses a staged commit:

```text
setup(context)
  -> validate and collect registrations
  -> check plugin/API/name conflicts
  -> commit all Tool/Provider registrations
  -> publish PluginSnapshot
```

This prevents a failed setup or a known naming conflict from leaving a partial
plugin registration. The current host registries do not support ownership-aware
removal, so Plugin disposal releases lifecycle hooks and snapshots but does not
hot-unload already registered Tools or Providers.

The current phase trusts the plugin code because it runs inside the Server
process. Manifest validation is not a sandbox. Future GitHub installation will
be a separate chain:

```text
Plugin Catalog
  -> Plugin Installer
  -> Installed Plugin Store
  -> Plugin Registry
```

Git sources must lock the repository URL, exact Commit, and Monorepo package
path. A future untrusted plugin mode requires an independent process,
permission proxy, resource limits, and an RPC protocol; it cannot be provided
by TypeScript types alone.

### Why Runtime Does Not Depend on HTTP

`@weave/runtime` owns service registration, startup, shutdown, status, and
service lookup. It accepts an `AbortSignal` and configuration through
`RuntimeContext`, but it does not know whether a caller is Hono, a CLI, a
desktop process, or a test. It may later assemble a Session Store through its
public interface, but it does not know SQLite table details. HTTP framework
imports, React imports, and Node HTTP server imports belong in `apps/server`;
ESLint enforces this boundary.

Each startup attempt receives a fresh `AbortController`. If service creation
fails, that attempt's signal is aborted before cleanup, and a later retry gets
a new non-aborted signal. An explicit stop remains terminal. Session Stores are
registered through `createSessionEventStoreService()`: Runtime creates them from
an injected factory and calls `close()` during reverse-order cleanup. This keeps
storage selection in Server, CLI, desktop, or test composition roots.

### Why the First Round Uses a Mock Provider

The first request path needs a real service assembly point, but it should not
depend on an API key, provider uptime, or network behavior. The Mock Provider
proves the `LlmClient` contract and makes lifecycle and server tests
deterministic. The Server always registers `mock`; OpenAI-compatible Providers
from `WEAVE_LLM_PROVIDERS` or Desktop settings are registered beside it and
become the default selection when configured.

### Why Tests Use an In-Memory Session Store

`apps/server/src/main.ts` opens a SQLite Session Event Store and Project Store
by default, so a normal Server start persists Projects and Sessions. Health
and HTTP adapter tests inject In-Memory stores instead, so they prove that
Session persistence participates in Runtime startup and shutdown without
depending on a database file. The In-Memory implementation is a composition
choice for tests, not a limitation of the Runtime contract.

### Why the Server Binds to `127.0.0.1`

The first server is a local control plane. Binding to the loopback address
keeps the development endpoint off the network by default and makes the
security intent explicit. A later deployment surface can choose a different
binding as part of a deliberate operational configuration.

**Global local admission.** Loopback binding alone does not stop a browser page
from reaching the Server (DNS rebinding, cross-site requests, `text/plain` form
posts). `createApp` therefore registers one admission middleware before CORS and
all routes: `Host` must be loopback, `Sec-Fetch-Site: cross-site` is refused,
and a present `Origin` must equal `studioOrigin` (or be a loopback http/https
origin when none is configured), otherwise `403 local-request-forbidden`.
POST/PUT/PATCH/DELETE requests that carry a body or a `Content-Type` must use
`application/json`, otherwise `415 local-request-unsupported-media-type`.
`/health` is exempt. Path guards (execution, memory, retrieval, panel, file
undo) keep their specific error codes and run first; plugin and MCP management
writes keep `managementWriteGuard` and its codes, while their reads fall under
the global guard.

**LAN access.** `--host <address>` (or `WEAVE_HOST`) makes the Server listen
beyond loopback. It then also hosts Studio for browsers and requires an access
token on every request except `/health`: a `weave_access_token` cookie
(`HttpOnly; SameSite=Strict`, set when a page request carries `?token=` and
redirected to the URL without it) or `Authorization: Bearer`, compared with
`timingSafeEqual`; otherwise `401 access-token-required`. The admission guards
additionally accept the configured `<address>:<port>` as `Host` and the same
origin as `Origin`. Loopback listeners get neither a token nor any relaxed
check. See the [distribution design](../superpowers/specs/2026-11-24-desktop-studio-distribution-design.md).

### Removed legacy Agent HTTP adapter

The original `POST /agent/runs/stream` used fetch POST with a JSON body and an
SSE response with connection-owned cancellation. It was removed after production
moved to durable POST acceptance plus independent GET observation and explicit
POST cancellation, as described in the background execution contract. The
Runtime execution service owns reconnect state without changing the Agent Loop or
making HTTP a lower-layer dependency.

## AI Editing Checklist

Before changing a Foundation boundary, inspect:

1. `AGENTS.md` for repository invariants and verification commands.
2. `docs/architecture/foundation.md` for the current request path.
3. `docs/adr/0001-foundation-vertical-slice.md` for the architectural reason.
4. `docs/superpowers/specs/2026-11-14-weave-foundation-design.md` for the
   first-round contract and explicit exclusions.
5. The importing and imported package `package.json` files for declared
   workspace dependencies.
6. The package's public `src/index.ts`, tests, and `eslint.config.js` before
   changing an exported contract or dependency.

After a cross-package change, run the static import scans and the complete
`pnpm check` flow. Keep tests in the package or app `test/` directory and do
not add a provider key or network dependency to a test.

## Interview Explanation

The direction is easiest to explain as a one-way dependency gradient:

- `protocol` is the vocabulary.
- `llm` translates provider I/O into that vocabulary.
- `session` stores durable facts and projects them into read models.
- `runtime` assembles services and owns lifecycle.
- `server` adapts HTTP requests to the Runtime.

The lower layer knows less about application delivery than the layer above it.
That makes the Runtime reusable from a CLI or desktop surface, keeps provider
churn inside `llm`, and gives the Server a thin control-plane role. The
direction is enforced both by package manifests and by ESLint so an accidental
import fails near the source of the mistake.

## Local Plugin Host orchestration (Stage 4.4a)

`@weave/plugin-host` owns disk discovery, the folded append-only trust decisions,
setup deadlines and deterministic local-plugin reload attempts. Server injects
an already-published host-only baseline and a publication port backed by its
existing generation controller. There is one stable Runner and Session queue.
The host does not import Runtime, transport types or SQLite.

All administrative operations share a serial queue. Durable disable/revoke
blocks admission immediately after append, and its optional immediate mode
cancels active turns independently of a successful replacement. Rebuild failure
retains the current resources while keeping admission blocked. Disk/trust state
and current generation membership are reported separately. Setup wrappers own
partial cleanup and deadlines; every discarded assembly uses fresh factory
instances on retry. Full contracts and cooperative cancellation limits are in
the local-plugin design section 8.6. Server persistence/routes remain Stage 4.4b.

## Server local-plugin composition (Stage 4.4b)

The Stage 4 baseline injects its stable generation controller and guarded publisher
into PluginHost, opens an append-only SQLite trust event store alongside the
other shared stores, and projects desired local state separately from retained
active membership. Thin plugin management routes share one JSON/loopback/origin
guard and expose no model tool. Desktop supplies its user data directory so
local plugins use the same data root. Both discovery and the kernel use the
Server package product version. PluginHost drains before ServerHost and stores
close. The wire/config/persistence contracts are in local-plugin design §10.5.
Embedded configured kernel plugins use factories to create independent instances
for every candidate generation; a retiring generation never disposes an instance
borrowed by its replacement. Legacy registered plugins retain ServerHost ownership.

## Unified extension composition (Stage 5.1a)

The owner-approved migration extracts a `LocalPluginSourceController` from the
standalone host. The existing loader's `LocalPluginSource` data alias remains
available. A source discovers and validates desired authority, prepares fresh
instances, and rechecks identities; it owns neither a Generation controller nor
current membership. Its synchronous authority observer lets the owner block
new admission immediately after durable revocation, before another await.

Server becomes the sole owner of one extension coordinator, including when
local ESM discovery is disabled. Every source mutation and full candidate
assembly shares its administrative queue. Candidate membership and all source
stamps are revalidated before a synchronous `commit`; an invalid commit throws
without taking candidate ownership. The successful return commits the current
pointer, then the coordinator commits its membership/admission projection in
the same synchronous section. Slow retirement cannot undo or misreport that
publication. The legacy Promise `replace`/`publish` APIs remain compatible.

The returned retirement promise waits for cleanup eligible at commit time;
an old generation still pinned by a running turn is released by that final
turn instead of delaying the management response. Closing synchronously blocks
admission and aborts candidates and all active generations before waiting for
cleanup, and durable stores close last. `GET /plugins` gains a compatible
top-level generation/admission projection even without local plugin discovery.
This is the 5.1a contract; the following Stage 5 changes add the MCP client,
tool adapter, Server management and Studio interface.

## Studio local-plugin management (Stage 4.5)

Studio consumes the cached plugin HTTP projection through one App-lifetime browser
store. Startup, restored tabs and plugin-panel activation only read; explicit
reload rebuilds the complete ESM/MCP generation. Review dialogs capture
the displayed digest, and every rejected decision reconciles cached durable
state before reporting its error. Desired disk state and current generation
membership remain separate. MCP stop, revoke and remove dialogs always offer
the immediate cancellation choice for all current and retired turns. See local-plugin design §11.4 for the
shared cache, exact-digest and keyboard/focus contracts.
When an administrative cancellation closes SSE before its terminal event is
delivered, Studio reconciles the current run with one existing Session GET and
uses the durable terminal fact; it does not infer a successful or cancelled turn
from EOF. Both sides of this asynchronous read check run identity so a previous
request cannot overwrite a later turn.

### Stage 5.1b MCP 客户端边界

`@weave/mcp-client` 是不依赖任何 Weave 包的独立叶子，负责本地 stdio 协议、
冻结工具目录、受限 JSON Schema 校验、调用取消与有界关闭。仅
`plugin-builtins` 和 Server 可以消费它；Runtime、plugin-host 和 Studio 不依赖
客户端或 SDK。客户端不决定启动信任，不接触 SQLite、Session 或 HTTP。

公共 `connectMcp` 接收已获授权并解析完环境引用的 command/argv/cwd/env、
AbortSignal 和同步 stale/closed 通知；返回连接的冻结工具、输入校验、工具调用
及幂等关闭。第三方错误不透传原始异常。客户端使用固定官方 SDK2.4.0，
受限 schema 通过其公开 AJV provider 校验，不增加第二份 AJV；SDK transport
关闭补丁及其独立宿主退出回归在包 README 说明。完整策略和预算见
[Stage 5 设计](../superpowers/specs/2026-11-21-mcp-stdio-design.md)。

### Stage 5.2 MCP 工具适配边界

plugin-builtins 接受 Server 授权后准备的 McpConnection，合成为 host:mcp 的
封闭 KernelPlugin。setup 只贡献工具；连接的进程与 dispose 仍归 source/Generation。
MCP 工具使用现有 Zod 输入校验、Approval Broker、策略 Hook 与 Tool Pipeline；
错误通过带稳定 code 的直接 cause 被 Runner 写为 failed，模型能继续修正参数。
Studio 审批卡按已有 toolCallId 定位现有参数详情，不形成第二套审批或结果流。

### Stage 5.3 MCP 管理边界

Server 的 MCP source 维护配置授权缓存及逐连接健康账本，和 ESM 来源共用唯一
ExtensionCoordinator。配置与信任保存于独立 append-only MCP authority log；
连接/stale/EOF 是瞬态状态，不进入 durable facts。同步发布前复验资源存活，
旧代资源随最后回合释放，关闭失败保留 allocation 配额和归属。HTTP仅调用管理
窄接口，Studio可从 /mcp 与 /plugins 的同一 generation 判断配置和实际运行状态。
policyVersion 2 的授权事件另记 contentDigest（command 文件与 contentPaths 的内容摘要）；
每次连接前重算，不一致则不启动并显示"内容已变更，需要重新信任"。旧 policyVersion 1
记录仍可重放，但视为已变更，需重新保存配置并信任一次。

## Long-term memory

Explicit project and opt-in personal memories use the independent `@weave/memory`
leaf (`protocol -> memory -> server`). Runtime owns scope and caller authority,
exact Tool Pipeline write attempts, and current reviewed-source permits through
ports. Server alone composes the SQLite sidecar and verified Session membership;
Studio uses guarded HTTP. Record and access events remain append-only; current,
history, request receipts and scope heads are derived. One Server holds a separate
SQLite ownership transaction while the data WAL supports bounded read-only search
workers. Uncertain commits and incomplete shutdown retain ownership for exact
reconciliation and retry.

Agent writes remain `agent-authored` after approval or automatic execution. Only
explicit local-user edits or exact-version review create `user-reviewed` versions.
Children can read their verified Project memory and never acquire save/delete or
personal-memory authority. Root definitions remain visible while live Service
checks enforce disabled/read-only/read-write settings. No automatic learning,
context injection, FTS or embedding is added in this slice. Contracts and the
verified Codex, Kiro and Harness reference choices are recorded before code in
[the memory design](../superpowers/specs/2026-11-23-long-term-memory-design.md)
and [ADR 0012](../adr/0012-memory-authority-store.md).

## Explicit project retrieval

The independent `@weave/retrieval` leaf (`protocol -> retrieval -> server`) owns
deterministic chunks/tokens, generation-local SQLite FTS5, bounded vector readers,
RRF and derived generations. Runtime owns capture, Project/Memory authority,
preview, background jobs, query freshness and shared Pipeline tools through
structural ports; it imports no concrete retrieval or Memory store. Server
composes the independent sidecar, Project-only binding, Memory host captures and
a separate LLM embedding adapter. Studio uses guarded HTTP only.

The corpus is selected project text/code and at most 48 exact current reviewed
project memories. Local lexical search works with no key. Each hybrid build and
each semantic query explicitly authorizes exact bytes and the fixed provider;
configuration alone grants no egress. Actual approved execute admission mints a
private permit; accepting a build transfers it into a frozen-manifest job grant.
The original tool completion does not cancel that independent background job.

Accepted/started/finished receipts are append-only. Complete staging plus the
completed fact publishes atomically; cancellation preserves the previous active
generation. Uncertain outcomes retain ownership and capacity. Restart interrupts
unfinished work without network resume. Generation leases bound GC to three
retained generations per project; Retrieval drains before Memory/Project/Session.
Sources are revalidated before excerpts or citation opens, and memory revocation
fences consuming work synchronously before commit. These are cooperative local
checks, not a new OS sandbox or atomic filesystem snapshot. Contracts precede code
in [the retrieval design](../superpowers/specs/2026-11-23-hybrid-retrieval-design.md)
and [ADR 0013](../adr/0013-explicit-project-retrieval.md).

## Studio conversation rendering

Studio 的长会话渲染优化保持浏览器端边界：Studio 仍只通过 Server HTTP/SSE
读取和控制执行，不导入 `@weave/*`、Node 或 Electron。会话展示的 immutable
projection、按 session 订阅的 live store、按帧发布和动态高度窗口只控制呈现，
不能截断 Session durable history、改变 Agent 上下文、执行工具、取消 producer
或绕过审批。完整的 execution、Turn、tool 和 durable watermark 身份仍由现有
HTTP/SSE 与 Session read model 验证；窗口交互通过完整 `sessionId + turnId +
 toolCallId` 解析目标，文件撤销请求由 App 生命周期 controller 持有。

本阶段先交付长会话与工具流渲染，再从合并后的最新 main 单独交付文件树窗口。
两项均须使用同一生产浏览器 fixture 保存原始 before/after 数据，区分逻辑消息数、
挂载行数、DOM、输入代理、长任务和锚点证据；未实测的性能目标不写成结果。正式
设计、合同和停止扩大范围见 [Studio rendering design](../superpowers/specs/2026-11-24-studio-rendering-design.md)。

## Studio Explorer rendering

Studio 的 Explorer 在接纳 Server listing 后构建浏览器本地索引，目录和筛选结果共享
28px 固定高度窗口。所有逻辑路径保留，树 sibling 排序一次，筛选沿用 Server 顺序。
每个 listing/content/diff 观察由独立 AbortController、递增 epoch 和 exact
Project/path 身份约束；原有 ComposerOwner key、附件权限和 Server 上限继续生效。
不新增协议、Runtime 或文件系统权威。跨包变更仅为合成性能 fixture 的现有 HTTP
DTO，详细边界、争用与 viewer 诊断范围见
[Explorer rendering design](../superpowers/specs/2026-11-24-studio-explorer-rendering-design.md)。
生产构建的文件树、争用与大文件查看器证据见
[Explorer rendering results](../learning/2026-11-24-studio-explorer-rendering-results.md)。
查看器继续采用同步高亮与 diff；文件树窗口不对单个大文件的主线程成本或浏览器
renderer 稳定性作保证，诊断中的未完成阶段和失败尝试必须保留。
