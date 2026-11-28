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
