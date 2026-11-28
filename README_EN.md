# AOM Studio — Agent Organizational Management

**Build your AI organization.** [中文](README.md)

AOM is an open research-and-product project exploring how management science can inform heterogeneous AI agent collaboration. Studio is the planned local-first workspace for assembling teams of existing agents, assigning roles, and coordinating real work across supported clients.

**Status: planning. Studio is not implemented or released yet.** Historical V5.5 research is preserved unchanged at [research/v5.5](research/v5.5/README_EN.md).

## Product direction

- Chat-first workspace with private and group conversations, mentions, streaming, task handoffs and human intervention.
- Role and organization editor: separate role, client, model, tools and permissions.
- Future talent catalog: sourced model/agent benchmarks, cost, speed and actual role performance, with provenance and uncertainty.
- Future project management: deliverables, reviews, budgets and organizational learning.

The first implementation targets Windows and supported local CLI/client protocols. Codex app-server is the first real adapter; a second supported independent client is required to demonstrate heterogeneous collaboration. Doubao Work / Feishu integration is a feasibility investigation, not a supported feature yet. Reuse official authentication only; subscriptions and model availability remain provider-dependent.

## Documentation

| Document | Purpose |
|---|---|
| [Vision](docs/product/vision.md) | Product principles |
| [MVP](docs/product/mvp-v0.1.md) | V0.1 acceptance |
| [Architecture](docs/architecture/overview.md) | Protocol and runtime design |
| [Developer brief](docs/development/v0.1-agent-brief.md) | Implementation handoff |
| [Roadmap](ROADMAP.md) | Staged releases |
| [Research](research/README.md) | Archived evidence and limitations |
| [Contributing](CONTRIBUTING.md) | Workflow and verification |

## Research

V5.5 results show token-cost differences under particular experimental conditions. They do not establish superiority over modern agent runtimes or prove quality equivalence. Future studies should use matched baselines, executable tests and held-out tasks. Research collection must be separately opt-in.

## Licensing

The existing CC BY 4.0 LICENSE is retained. The historical README also described code as MIT, but an explicit MIT license text and the Studio code license need maintainer clarification. No relicensing is performed by this reorganization.
