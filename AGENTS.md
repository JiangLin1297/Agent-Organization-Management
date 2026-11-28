# Agent contributor instructions

- Read README.md, ROADMAP.md, docs/product/mvp-v0.1.md, docs/architecture/overview.md and docs/development/v0.1-agent-brief.md.
- research/v5.5/ is a frozen historic snapshot: do not modify or delete it.
- Implement new code under studio/; keep docs truthful and model/client availability discovered from supported interfaces.
- Use explicit branch and PR; do not overwrite unrelated work, force push, or merge without authorization.
- Do not fabricate test results, benchmark scores, supported integrations or live agent activity. Label mock/demo mode visibly.
- Preserve user approval and provider auth boundaries. Do not log credentials or publish private artifacts.
- Run actual build, lint, typecheck, tests and UI smoke checks; report exact results and blockers.
- Prefer small, end-to-end vertical slices; do not stop at UI mockups.
