# AOM Studio

Status: **not yet implemented**.

This directory is the boundary for new product source code. The initial implementation should follow [the V0.1 spec](../docs/product/mvp-v0.1.md), [runtime design](../docs/architecture/overview.md) and [agent handoff](../docs/development/v0.1-agent-brief.md).

Suggested layout after implementation (not existing directories):

- apps/desktop — Electron main, preload, React renderer
- packages/core — typed domain, scheduler, message bus, persistence
- packages/adapters — Codex and ACP client adapters
- packages/mcp — authenticated agent-facing communication tools
- tests — protocol, integration, UI and smoke tests

Do not depend on or modify the frozen research archive for runtime functionality.
