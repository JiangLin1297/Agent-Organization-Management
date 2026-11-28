# AOM Studio 0.1 pre-alpha

## Start from source

Install Node.js 24 LTS, then run these commands in a terminal from the repository root.

```sh
cd studio
npm ci
npm run dev
```

Create an organization and a project. A real project asks you to choose a folder that you trust. To walk through the interface without sending data to model providers, choose **Use a simulated team** in the setup dialog. Simulation projects have two sample members and display **Simulation** in the transcript.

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

Artifacts are written under `studio/release/`. On Windows, run the unsigned NSIS setup executable. On a Debian-family distribution, use `sudo apt install ./release/aom-studio_0.1.0-alpha.1_amd64.deb` from `studio/`. The platform-specific Claude dependencies come from the locked npm packages, so build on the target OS. Signing, notarization and macOS runtime verification are pending. GitHub Actions is configured to retain the Windows installer when its Windows job passes.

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
