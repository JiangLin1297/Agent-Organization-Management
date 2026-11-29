# AOM Studio

**Define the goal in one project conversation, assemble an AI team, and receive reviewed deliverables.**

AOM (Agent Organizational Management) includes the **AOM Studio** desktop app and the [V5.5 research archive](research/README.md). Studio coordinates different AI clients and keeps the roster, approvals, task dependencies, reviews, and deliverables visible to the user.

[简体中文](README.md) · [Documentation](docs/README.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md)

## Try the 0.3 preview

[Windows x64 installer](https://github.com/JiangLin1297/Agent-Organization-Management/actions/runs/46246835117/artifacts/15304841152) · [Source and draft PR #5](https://github.com/JiangLin1297/Agent-Organization-Management/pull/5) · [Screenshots and verification](https://github.com/JiangLin1297/Agent-Organization-Management/blob/9b78820a45bfafc4247843a3e4bf6be3e18bb800/docs/development/v0.3-project-workflow.md)

**The installable preview is `0.3.0-alpha.1`.** Its implementation is under review in draft PRs #3–#5. The default branch hosts the documentation and research archive. Extract the unsigned Windows CI artifact and run the installer. If the CI artifact has expired, use the [source build guide](studio/README.md).

1. Create a project and select **Use a simulated team** and **Start with an empty roster**.
2. Enter a goal in the project conversation and select **Plan project**.
3. Review the reporting structure, models, dependencies, and acceptance criteria. Select **Approve team and budget**. Studio runs the approved work, supports independent review and one revision, and posts downloadable Markdown deliverables in the same conversation.

![AOM Studio showing a simulated project's organization, dependencies and budget approval](https://raw.githubusercontent.com/JiangLin1297/Agent-Organization-Management/9b78820a45bfafc4247843a3e4bf6be3e18bb800/docs/development/project-workflow-evidence/project-plan.png)

*Screenshot of the running desktop preview in simulation mode.*

## Preview capabilities

| Area | Available in 0.3 |
| --- | --- |
| Project workspace | Multiple projects, persistent conversations, role-based rosters, editable team briefs, organization charts, and task history |
| Clients and models | Native Codex sign-in with ChatGPT, Claude Code with optional DeepSeek or GLM backends, and direct DeepSeek, GLM, Qwen, and Doubao model APIs |
| Project execution | Approved dependency scheduling, independent review, one revision, cancellation, and interruption history |
| Usage and deliverables | An agent-run cap, reported tokens where available, and downloadable Markdown artifacts |

**Verification.** All 34 automated tests and the Linux and Windows CI jobs passed, including the installed Windows app. The desktop workflow used simulation. Live cross-account Codex and DeepSeek coordination still needs verification. Monetary limits, measured token savings, office integrations, and media jobs remain future work. [CI evidence](https://github.com/JiangLin1297/Agent-Organization-Management/actions/runs/46246835117) · [Documentation index](docs/README.md)

## Repository map

| Path | Purpose |
| --- | --- |
| [`studio/`](studio/README.md) | Development, test, and packaging guide. Executable source lives on the preview branch |
| [`docs/`](docs/README.md) | Product, architecture, integrations, versions, and verification |
| [`research/`](research/README.md) | Frozen V5.5 paper, algorithms, prototypes, and experiments |
| [`.github/`](.github/) | Contribution templates and review workflow. Studio CI is maintained on implementation branches |

See the [contribution guide](CONTRIBUTING.md) and [security information](SECURITY.md), or report an issue on [GitHub](https://github.com/JiangLin1297/Agent-Organization-Management/issues).

## Licensing

The root [LICENSE](LICENSE) preserves the historical CC BY 4.0 statement. Historical documentation mentions MIT. A separate MIT license text and the scope of the Studio code license still await maintainer clarification.
