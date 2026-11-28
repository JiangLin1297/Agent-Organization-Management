# V0.1 — Agent communication workspace

Goal: a usable Windows-first application in which two actual independent supported agents autonomously exchange a task and result in one chat, under human control. No requirement for a full organization simulator or benchmark service in V0.1.

## P0 scope and acceptance

| ID | Requirement | Evidence |
|---|---|---|
| A01 | Launch local desktop from documented commands; first-run setup and light/dark UI | build, packaged or dev launch, screenshots |
| A02 | Projects, conversations, members, custom role names/instructions, lead selection, adapter/model choice where supported | UI tests + persistence after restart |
| A03 | Real Codex adapter via supported app-server/auth, streaming and cancellation, native approval UI | actual local smoke trace, redact secrets |
| A04 | A second independent real supported CLI/ACP adapter, not a renamed Codex session or mock | actual local smoke trace; if unavailable mark incomplete |
| A05 | @ mention, group/private routing and direct agent-to-agent tools; automatically wake target, queue if busy, return result | real two-agent end-to-end scenario |
| A06 | Persistent transcript, tasks, status, artifacts, provider thread references; recover after restart | integration tests and UI verification |
| A07 | Human stop/intervene, approvals, bounded hops/turns/time, per-agent/project scope, duplicate handling | negative tests incl. spoofing, loop and permission checks |
| A08 | ChatGPT-inspired layout, keyboard access, readable Markdown/code, copy, status, empty/error states, roster panel, narrow window behavior | actual browser/desktop walkthrough, screenshots |
| A09 | Honest setup/support docs, versioned schema, locked dependencies, lint/typecheck/build/test CI | reproducible commands and check results |

## End-to-end demo

In a disposable workspace, user asks lead to delegate a small text/code task to worker. Lead invokes assign_task or send_message; runtime durably queues and wakes the real worker session; worker independently executes and submits a result; lead receives it automatically and summarizes; UI shows sender, recipient, task status and artifact. No manual copying between clients. Repeat with stop/timeout, offline client, restart and approval required. Test file isolation. Never treat a mocked exchange as a live acceptance.

## Optional, not release blockers

Basic local model metadata and roster templates. Research official Doubao Work and Feishu integration; implement only if supported and tested, otherwise document gap. External benchmark syncing, organization chart editing, complex performance dashboards, cloud/mobile and adaptive OIMAC are later milestones.

## Definition of done

All P0 evidence recorded, otherwise label partial/pre-alpha and list outstanding IDs. Keep actual vs mocked tests separate. Do not ask for secrets in chat; user logs into supported native client. No automatic merging or release without authorization.
