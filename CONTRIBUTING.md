# Contributing

Use focused branches and PRs. Start user-facing docs at [the documentation index](docs/README.md). Use the implementation branch named in [the version index](docs/README.md#版本与分支) for code and reproduce the corresponding preview before changing behavior. Read AGENTS.md and the relevant spec; identify changed scope and acceptance criteria. Keep research/v5.5 immutable. New work belongs in studio/ or docs/. Do not commit keys, tokens, session files, real user conversations or private workspace artifacts.

For implementation PRs provide reproduction steps, dependency lockfile, exact commands/results, screenshots for UI, known limitations and adapter version/real-vs-mock status. Test failure, cancellation and restart cases as well as happy paths. Do not claim real integrations based solely on mocks. Respect upstream licenses and authentication terms. Clarify the code license before a public software release.

Documentation PRs should check relative links and archive integrity. Avoid force-pushes and direct overwrites of unrelated work.
