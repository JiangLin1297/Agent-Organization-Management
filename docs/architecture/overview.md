# Architecture (proposed)

## Boundaries

Electron desktop shell + React/TypeScript renderer; local Node runtime in main/utility process; SQLite durable state. Start with a single-user Windows desktop. Renderer uses typed, validated IPC through preload; contextIsolation on, nodeIntegration off; no raw shell or database in renderer. Prefer stable supported Node/Electron versions, pinned dependencies and lockfile.

Core domains: Workspace, Project, Conversation, Role, AgentInstance, Adapter, ModelOption, Message, Task, Artifact, Approval, RunEvent. An AgentInstance is a role + adapter + supported model setting + workspace/policy + provider session reference. Do not equate a model with a client.

## Adapter contract

discover / connect / disconnect / listModels (if exposed) / startSession / resumeSession / sendTurn / cancelTurn / onEvent / respondApproval. Normalize streamed text, tool status, completion, failure, approvals and usage when exposed. Mark unsupported capabilities explicitly. Preserve native thread IDs; do not claim resume unless tested. Use subprocess spawn with args, not shell concatenation, no secret exposure.

- Codex: documented app-server protocol preferred; verify installed version, official authentication and actual thread/turn/event schemas. See https://developers.openai.com/blog/codex-as-a-platform .
- Second real client: ACP compatible client or supported documented CLI/SDK with resumable/structured messages and scoped communication tools. Verify installation and model support. See https://agentclientprotocol.com/ and https://github.com/agentclientprotocol/registry .
- Doubao Work / Feishu: separately investigate official supported APIs/MCP and auth; if not possible show unavailable. Official Feishu integration is not equivalent to Doubao.
- Mock adapter: tests/demo only, always explicitly labeled.

## Message bus

Store typed envelope: id, conversationId, senderId, recipientIds, kind, taskId, parentId, traceId, sequence, timestamp, content/artifactRefs, delivery status, idempotency key. Sender identity comes from authenticated per-agent tool session, not user-supplied fields. Persist before delivery; one active turn per session; queue busy recipients; explicit retry/timeout; no silent replay of side effects. Recover interrupted jobs as interrupted pending user review.

Expose scoped MCP (or supported equivalent) tools: list_members, send_message, assign_task, report_progress, submit_result, request_help, request_approval. Tool response confirms durable acceptance, not completion. Recipient wakeup schedules a real turn with bounded relevant context; do not merely append text to UI. Deliver responses back to requester and user-visible transcript. Prevent unbounded recursion and broadcast storms: max hops, max turns, deadline, cancellation, configurable concurrency; default bounded and visible. Agent messages cannot elevate privileges. Assignment authorization based on role and project scope.

## Storage / safety

Local SQLite migrations, foreign keys, transaction and idempotency; attachments inside approved project/artifact roots, canonical path validation (including symlink escape), size/type checks. Never pass credentials through transcript. Do not expose MCP endpoint to LAN by default; prefer stdio or authenticated loopback with per-agent capability token. Forward native approvals, deny by default where policy requires. Stop cancels in-flight adapter turn and queued work, record uncertain external side effects; do not claim rollback. UI reflects actual events. No hidden cloud telemetry.

## Acceptance

See product MVP and handoff. Exact integration choice may change after verifying protocol; document deviations, tradeoffs and tested capabilities.

## V0.1 implementation

The Electron main process owns application state. A sandboxed preload exposes a validated IPC command surface to React. SQLite schema version 1 uses scoped foreign keys, a WAL and a transactional tool receipt table. Attachments and generated Markdown results live under the application data directory. Each automated trace is limited to four recipient hops, twelve turns and three minutes from its originating request. At most three recipients run concurrently, with one active turn per member. Terminal and provider states are kept for review.

Codex uses stdio app-server dynamic tools. Claude uses its official Agent SDK and an in-process MCP server. Both invoke the same runtime tool handler with the active task bound by the host. ACP is deferred until a third adapter can be compared against the existing contract. There is no listening MCP server. The adapters open fresh native sessions for each turn and supply a bounded subset of previously visible messages. Session references are retained for audit and troubleshooting. Native session resume is deferred.

The pre-alpha restricts unattended work to collaboration and text/artifact output. Claude built-in tools are disabled. Codex requests read-only mode, with shell, web search and external MCP disabled by Studio configuration. Native requests that would add privileges are shown and declined under the project policy. Organization approval grants only a human decision inside that turn. Host-level isolation and native policy enforcement need further validation on Windows before write or command execution can be enabled.
