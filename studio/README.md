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

1. Create a project and describe the outcome in its conversation. Click **Plan project** and choose a planning model. Select the models the planner may propose for team roles; this shortlist is separate from the planning model and can be changed before drafting. To try the complete workflow without provider calls, select **Use a simulated team** and **Start with an empty roster** during setup.
2. Review the proposed reporting structure, model assignments, dependency order, and acceptance criteria. **Approve team and budget** creates the roster and starts execution. One planning run is authorized when requesting the draft and included in the displayed execution budget.
3. Studio schedules tasks when their dependencies have passed. A separate reviewer checks any step that requests review. A reviewer can request one revision. A second rejection, exhausted budget, timeout, or interruption sends the run to **Needs attention** with the partial history available.
4. After approval of all reviewed work, the manager posts the summary and downloadable Markdown artifacts in the same conversation. Open **Organization** to inspect the approved reporting structure.

The cap counts admitted agent runs, including planning, reviews, revisions, and delivery. It is not a hard token or cash cap. Metered providers report observed input and output tokens. Local simulation does not charge a provider. See [project workflow verification](../docs/development/v0.3-project-workflow.md).

## Connections and team briefings

Open **Settings → Client connections**. **Sign in with ChatGPT** starts the official browser flow on the native Codex CLI. Studio automatically checks the existing CLI session when Settings opens and refreshes the model catalog after authorization. Use **Check Codex connection** to recheck manually. The terminal command `codex login` remains available. This route uses native Codex account authorization.

For DeepSeek, GLM, Qwen or Doubao, enter the provider key and a valid model or inference endpoint ID for that account. Extra IDs are optional. Studio uses the first model as the default. A direct API test makes one short provider request. The Claude Code test uses the same DeepSeek or GLM credential via that provider's Anthropic-compatible endpoint, with a separate local client profile. It requires no Anthropic account. A provider's CLI plan and general API may use different quotas, endpoints or entitlements. Check the channel and model supplied by your provider.

Provider secrets stay in the desktop main process after submission. On an OS with a secure credential store, Studio encrypts saved settings. When the store is unavailable, the credentials live only for the active Studio session. **Forget saved connection** removes the local stored credential for both modes of a provider.

In **Organization**, add members, choose their client and model, then select **Chief assistant**. In the chat composer, enter a project objective and click **Draft team briefs**. Review each recipient, role prompt and task brief. Optionally save the approved role prompts to the roster. **Confirm and dispatch** sends one job to each included member. Results and failures are preserved, and the assistant produces one summary when the approved batch completes. Use a simulation project to exercise the workflow without consuming provider quota.

See [V0.2 connection verification](../docs/development/v0.2-connections.md) for supported channels and live acceptance.

## Compare models for a role

Open **Settings → AI talent catalog → Compare models**. Choose terminal engineering or professional workflows and filter by the benchmark harness if needed. Scores come from the linked Terminal-Bench 4.1 and Agents’ Last Exam v1.1 leaderboards. The catalog displays missing results explicitly and keeps the reported harness, effort, and score margin where available. The score reflects an external evaluation configuration. Studio discovers usable models and credentials separately.

Enter total input and output tokens to estimate cost using published uncached text rates from OpenAI, Anthropic, DeepSeek, Z.AI, Alibaba Cloud Model Studio, and Volcano Ark. Each row links the provider and names the priced tier. Estimates assume each request fits that tier. USD and CNY remain in their source currencies. Cache and tool charges, taxes, subscriptions, and discounts are outside the estimate. Z.AI international rates apply only to that API.

The bundled evidence is a dated snapshot. Studio flags rates for review after 30 days. When updating [the catalog](src/shared/hr-catalog.ts), check every linked source, keep scores within their exact benchmark version and configuration, and update the review date.

## Connect native clients

1. **Codex**. Install the current official Codex CLI, run `codex login` in your terminal and check `codex login status`. Studio calls `codex app-server` over stdio. On Windows, make the native `codex.exe` available on PATH. Restart Studio after changing PATH. The protocol includes dynamic tools, so older versions may initialize and still reject turns. Local protocol checks used Codex CLI 0.172.0-alpha.2.
2. **Claude Code**. The locked Claude Agent SDK includes a platform-specific Claude runtime. Configure an authentication method documented by Anthropic for the SDK before launching Studio. An existing CLI subscription is only usable where Anthropic permits it. SDK/provider usage can have separate billing. Store credentials through the provider-supported method and keep them out of Studio messages, logs and Git.
3. Open **Settings → Client connections** to check metadata. A successful check reports a catalog. It does not exercise inference or verify billing. In **Organization**, add the clients as separate members, pick a lead and give that role permission to assign tasks. Refresh the native catalog in the member editor before picking an explicit model or reasoning effort. Client defaults remain available.

In a disposable project, ask the lead to use the member list and assign a simple text task to the worker, then summarize the returned result. The user can send to the lead, address a member via `@`, or choose a private turn. Private turns cannot dispatch work and are excluded from later context supplied by Studio. Attachments are UTF-8 text/code files up to 64 KiB each, copied into Studio storage. Files attach to the addressed turn. The lead can relay relevant text in a task where the user has authorized that collaboration.

**Stop team** cancels queued work and interrupts active turns across projects. **Resume team** accepts new work. Failed, cancelled or interrupted leaf tasks can be manually retried twice. Review potential side effects first. Studio preserves interrupted state after restart and stores provider IDs for diagnostics. Each turn opens a fresh native session with bounded context selected by Studio.

## Local files, images and dictation

- Attach supported UTF-8 files up to 64 KiB or PNG/JPEG images up to 5 MiB and 16 megapixels. Studio previews images and sends them to a Codex member using the native image input. Choose a model that supports images. Simulation can exercise the attachment UI.
- During a user turn in a real project, a member can ask to list up to 100 file and folder names in one local project directory. The listing stays within the selected folder and excludes dot-prefixed names, common credential and private names, and symbolic links. Each UTF-8 file read requires its own approval for a path relative to the approved project folder.
- During a real desktop conversation a member can also propose an exact replacement in an existing UTF-8 `.md` or `.txt` file up to 64 KiB. Review the path, original text, and replacement in the conversation. Approval applies once. Studio declines the edit if the file changed while approval was pending or the original text occurs other than once. The approval history retains the proposed change. Writes use the checked file handle and attempt to restore the original bytes on a write error. A power failure during a write can require recovery from a backup.
- The microphone button records up to 60 seconds and inserts transcribed text into the composer for review. Install [whisper.cpp](https://github.com/ggml-org/whisper.cpp) and a multilingual model, then set `AOM_WHISPER_CLI` to the absolute executable path and `AOM_WHISPER_MODEL` to the absolute model file path before starting Studio. Transcription runs on the local machine.

## Local data

Open **Settings → Local storage** to find the active profile. `studio.sqlite` stores organizations, projects, conversations, tasks, and reviews. `artifacts/` stores attachments and deliverables. `credentials/` stores local encrypted provider credentials when the operating system supports encryption. An explicit `--user-data-dir` starts Studio with a separate profile. Close Studio for a file-level backup and keep the database and artifacts together. Provider credentials and original project folders require separate setup on another machine.

AOM uses HTTPS streaming for the built-in Codex OpenAI provider to avoid WebSocket retry delays. Set `AOM_CODEX_TRANSPORT=native` before launching Studio to use the native Codex transport preference.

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

### Local A2A agent

To connect one existing local A2A v0.3 JSON-RPC agent, open **Settings → Client connections → Local A2A agent**, enter its loopback HTTP RPC endpoint, an agent label, and an optional bearer token, then save and test it. Select the agent as a member client. Only one A2A connection is stored; saving another replaces it. The test sends a short prompt to the agent.

This integration sends task text and text attachments and accepts text messages or completed task artifacts; it polls submitted or working tasks for up to 60 seconds. It does not support streaming, interactive input, remote URLs, file/image transfer, or AOM tool calls. The local agent runs under its own permissions; its actions are outside AOM's tool approval controls. Cancellation stops Studio's request but does not send A2A `tasks/cancel`. Configure and trust the local agent accordingly.

### Staffing, delivery and HR

An approved project can hire a new employee or staff each seat with an existing employee from the same project using the approved connection and model. Open **Edit team and reporting lines** in the proposal. The employee keeps their profile and private thread. The project stores its approved responsibilities and reporting lines. Each seat needs a distinct employee.

Select **Deliver files directly and skip the final model summary** to receive the final Markdown files after all required reviews without a manager synthesis turn. The run card reports available input/output and cache-read counts. Cache reads are a subset of input. Missing provider usage limits the coverage shown.

In **Settings → Compare models**, compare dated benchmark and API pricing snapshots or refresh the public SWE-bench Verified leaderboard. The live view ranks the top ten submissions marked checked by the publisher. It preserves the submitted system names and dates. Details and rollout criteria are in the [AI company roadmap](AI-company-roadmap.zh-CN.md).

### Agent handoffs and revisions

Delegated results and team briefings use structured handoffs. For long Markdown drafts, a reviewer can identify one exact line to return to the writer. Studio applies the revision to the previous version and sends the entire reconstructed document for the next review. Multi-location edits can use exact text replacements, and writers can still return a complete draft when given the full document. [Research, measurements and reproduction](AOM-communication-research.zh-CN.md).


### Everyday chat and mixed-provider projects

Send a message in a new empty project and pick a connected model to create its first assistant. Follow-ups use the same assistant. Use the download button below a reply to save its Markdown. In a real desktop project the native save dialog starts in the selected project folder.

Use **Plan project** for a team deliverable, restrict the candidate models to the connections you want, then review the people, roles and budget. Direct API project stages return text in a single request. When a provider fails during an approved stage, **Retry failed stage (+1 authorized run)** explicitly increases the budget by one attempt. Studio keeps completed work and the failed attempt, and checks that the approved team still has its assigned connections and models. An active competing run or a changed team prevents resuming the old plan.

## Project controls and workflow evidence

In the approval card, turn on **Run independent tasks in parallel** to dispatch up to two ready executions assigned to different employees. Reviews and revisions use the same approved budget. Integration waits for both branches. A failed branch pauses further dispatch after the current batch settles. Retry authorizes one additional run and keeps the completed branch. After a restart, interrupted workflows remain available for inspection.

The task editor can specify an exact ATX Markdown heading for each dependency. A downstream executor receives that section and its nested headings. A missing, empty, or repeated heading falls back to the full prior result. Reviews and downloaded artifacts retain the complete result. This option applies to the incoming evidence of the edited task.

Open **Organization** to review recorded template families, agent runs started, token report coverage, review returns, and your delivery decisions. Conclusions about quality require comparable tasks and human assessment. To prepare a blinded pair from two exported final deliveries, use `node tests/blind-review-packet.mjs criteria.md solo.md reviewed.md new-output-directory`. Give the scorer only the judge folder and keep the organizer key until scoring is complete. Check that the source files do not identify their workflow or model in the body before sharing. Score critical omissions against criteria defined before the runs. Treat metered tokens and elapsed time as separate outcomes.

## Employee prompt library

Open **Employee prompt library** inside the member editor or a project approval's team editor. Built-in prompts include a project assistant, an implementation specialist, and a QA tester. Apply a template, then edit the role and responsibilities as needed. Save a custom copy to reuse across projects in the same Studio profile. Updating a saved prompt changes future applications. Existing employees and approved workflows keep the instructions they were given. A testing prompt guides the employee's review and evidence format. Available tools and project approvals determine which checks that employee can execute.
