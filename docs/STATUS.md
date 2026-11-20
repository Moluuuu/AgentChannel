# Project Status

Updated: 2026-11-20

## Current state

- The Agent Channel implementation has been extracted into this standalone Git repository on branch `main`. The previous working tree was not modified by the extraction.
- The v4 SQLite core, CLI, Pi extension package, Codex Skill, managed Codex Supervisor, read-only observer, and regression suite are present.
- Full local verification: `AGENT_CHANNEL_TEST_CODEX_BIN` set to the installed `codex.exe`; `npm test` passed all 51 tests with no skips. `npm run test:codex-host` passed all 7 host tests. All four routing combinations have a round-trip regression: Pi-to-Pi uses separate Pi adapter fixtures; the other routes cover a native Codex App Server with a loopback model and fixture/CLI senders as applicable. A separate cross-process race verifies that Pi and Codex cannot both claim the project's single leader slot, and that an explicit handover routes leader-directed work to the successor.
- Pi 1.5.0 package verification: installed the local package using an isolated temporary `PI_CODING_AGENT_DIR`; the installed Pi extension loader loaded the standalone extension with no errors or warnings and registered `/channel` plus six tools. The user's real Pi configuration was not changed.
- Isolated Pi runtime/ExtensionRunner smoke: Pi 1.5.0's real `loadExtensions` and `ExtensionRunner` loaded the checkout extension in two temporary projects. The registered tools ran through Pi's `wrapRegisteredTools` path: Codex leader→Pi worker completed read/reply, and Pi leader→Codex worker completed targeted send/ack. The injected adapter timer was driven without a model or TUI; the user's Pi configuration was not changed.
- README Codex Skill installation commands were exercised under PowerShell 7 and Git Bash with isolated temporary destinations; both copied `SKILL.md` and `agents/openai.yaml` under `.agents/skills`. No real user skill directory or PATH was modified.
- Codex leader interaction remains undecided. A Windows local `unix://` App Server transport probe passed with a short isolated path, but it did not test a real thread, `--resume`, remote TUI visibility, multi-client turn ordering, or Desktop attachment. See [ADR 0001](decision-records/0001-codex-leader-interaction.md).
- The GitHub repository is public and uses the MIT license supplied at repository creation. No stable release has been tagged; a private vulnerability contact is not configured.

## Not yet proven

- A full interactive Pi TUI session and model-driven tool execution have not yet been exercised. The isolated smoke used the real loader, ExtensionRunner tool wrapper, adapter, and command handler with host UI calls stubbed; no model ran.
- The native Codex test uses a local loopback model fixture. Real model execution, authentication setup in the project-local Codex home, long-running supervision, and recovery after an actual machine restart are not proven by that test.
- End-to-end live Pi and Codex sessions in a user project have not been connected from this repository.
- A GitHub Actions matrix for Windows, Ubuntu, and macOS has been added but has not run on hosted runners. Current local verification is on Windows with PowerShell 7, Node.js 24, Pi 1.5.0, and the installed Codex CLI/App Server.
- A private vulnerability contact, release process, and public adapter SDK contract remain open before a stable public release.

## Immediate next steps

1. Exercise the visible status/error handling and session-shutdown lifecycle in a full Pi TUI session from this checkout.
2. Install the Codex Skill in the intended Codex environment and verify both explicit desktop mode and dedicated managed mode; managed mode is not the same runtime as an ordinary desktop thread.
3. Get the user's decision on the Codex leader surface in [ADR 0001](decision-records/0001-codex-leader-interaction.md), then validate the chosen runtime in isolation.
4. Add cross-platform CI evidence and configure a private security contact before a stable public release.
