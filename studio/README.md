# AOM Studio 0.3 pre-alpha

## Start from source

Install Node.js 24 LTS, then run these commands in a terminal from the repository root.

```sh
cd studio
npm ci
npm run dev
```

Create an organization and a project. A real project asks you to choose a folder that you trust. To walk through the interface without sending data to model providers, choose **Use a simulated team** in the setup dialog. Simulation projects have two sample members and display **Simulation** in the transcript.

## Plan and deliver a project

1. Create a project and describe the outcome in its conversation. Click **Plan project** and choose a planning model. To try the complete workflow without provider calls, select **Use a simulated team** and **Start with an empty roster** during setup.
2. Review the proposed reporting structure, model assignments, dependency order, and acceptance criteria. **Approve team and budget** creates the roster and starts execution. One planning run is authorized when requesting the draft and included in the displayed execution budget.
3. Studio schedules tasks when their dependencies have passed. A separate reviewer checks any step that requests review. A reviewer can request one revision. A second rejection, exhausted budget, timeout, or interruption sends the run to **Needs attention** with the partial history available.
4. After approval of all reviewed work, the manager posts the summary and downloadable Markdown artifacts in the same conversation. Open **Organization** to inspect the approved reporting structure.

The cap counts admitted agent runs, including planning, reviews, revisions, and delivery. It is not a hard token or cash cap. Metered providers report observed input and output tokens. Local simulation does not charge a provider. See [project workflow verification](../docs/development/v0.3-project-workflow.md).

## Connections and team briefings

Open **Settings → Client connections**. **Sign in with ChatGPT** starts the official browser flow on the native Codex CLI. Return to Studio and select **Check Codex connection** to load the account's supported Codex models. The terminal command `codex login` remains available. This route uses native Codex account authorization.

For DeepSeek, GLM, Qwen or Doubao, enter the provider key and a valid model or inference endpoint ID for that account. Extra IDs are optional. Studio uses the first model as the default. A direct API test makes one short provider request. The Claude Code test uses the same DeepSeek or GLM credential via that provider's Anthropic-compatible endpoint, with a separate local client profile. It requires no Anthropic account. A provider's CLI plan and general API may use different quotas, endpoints or entitlements. Check the channel and model supplied by your provider.

Provider secrets stay in the desktop main process after submission. On an OS with a secure credential store, Studio encrypts saved settings. When the store is unavailable, the credentials live only for the active Studio session. **Forget saved connection** removes the local stored credential for both modes of a provider.

In **Organization**, add members, choose their client and model, then select **Chief assistant**. In the chat composer, enter a project objective and click **Draft team briefs**. Review each recipient, role prompt and task brief. Optionally save the approved role prompts to the roster. **Confirm and dispatch** sends one job to each included member. Results and failures are preserved, and the assistant produces one summary when the approved batch completes. Use a simulation project to exercise the workflow without consuming provider quota.

See [V0.2 connection verification](../docs/development/v0.2-connections.md) for supported channels and live acceptance.

## Connect native clients

1. **Codex**. Install the current official Codex CLI, run `codex login` in your terminal and check `codex login status`. Studio calls `codex app-server` over stdio. On Windows, make the native `codex.exe` available on PATH. Restart Studio after changing PATH. The protocol includes dynamic tools, so older versions may initialize and still reject turns. Local protocol checks used Codex CLI 0.172.0-alpha.2.
2. **Claude Code**. The locked Claude Agent SDK includes a platform-specific Claude runtime. Configure an authentication method documented by Anthropic for the SDK before launching Studio. An existing CLI subscription is only usable where Anthropic permits it. SDK/provider usage can have separate billing. Store credentials through the provider-supported method and keep them out of Studio messages, logs and Git.
3. Open **Settings → Client connections** to check metadata. A successful check reports a catalog. It does not exercise inference or verify billing. In **Organization**, add the clients as separate members, pick a lead and give that role permission to assign tasks. Refresh the native catalog in the member editor before picking an explicit model or reasoning effort. Client defaults remain available.

In a disposable project, ask the lead to use the member list and assign a simple text task to the worker, then summarize the returned result. The user can send to the lead, address a member via `@`, or choose a private turn. Private turns cannot dispatch work and are excluded from later context supplied by Studio. Attachments are UTF-8 text/code files up to 64 KiB each, copied into Studio storage. Files attach to the addressed turn. The lead can relay relevant text in a task where the user has authorized that collaboration.

**Stop team** cancels queued work and interrupts active turns across projects. **Resume team** accepts new work. Failed, cancelled or interrupted leaf tasks can be manually retried twice. Review potential side effects first. Studio preserves interrupted state after restart and stores provider IDs for diagnostics. Each turn opens a fresh native session with bounded context selected by Studio.

## Installers

```sh
# Windows x64 on a Windows build machine
npm run package:win -- --publish never

# Debian-family Linux on a Linux build machine
npm run package -- --linux deb --publish never

# macOS on a macOS build machine
npm run package -- --mac dmg --publish never
```

Artifacts are written under `studio/release/`. On Windows, run the unsigned NSIS setup executable. On a Debian-family distribution, use `sudo apt install ./release/aom-studio_0.3.0-alpha.1_amd64.deb` from `studio/`. The platform-specific Claude dependencies come from the locked npm packages, so build on the target OS. Signing, notarization and macOS runtime verification are pending. GitHub Actions is configured to retain the Windows installer when its Windows job passes.

## Tests

```sh
npm run lint
npm run typecheck
npm test
npm run test:desktop
npm run test:live
```

Run the production build before `test:desktop` or `test:live`. The desktop check starts Electron with a disposable storage profile and exercises the simulation. It needs a display. Linux CI uses Xvfb. To reproduce the headless desktop screenshots in a constrained test environment, set `AOM_HEADLESS_TEST=1` and `AOM_SCREENSHOTS` to a directory. The headless switch adds test-only Electron flags. Normal app launches keep renderer sandboxing enabled.

`test:live` checks client metadata by default and exits with status 2 if either connection is unavailable. Set `AOM_LIVE=1` before the command to enable real provider turns after both clients pass metadata discovery. In PowerShell, use `$env:AOM_LIVE = '1'; npm run test:live`. The script uses a disposable workspace and prints result statuses. Consult [acceptance evidence](../docs/development/v0.1-verification.md) for the exact tested scope.

- [Codex app-server](https://learn.chatgpt.com/docs/app-server)
- [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview)
