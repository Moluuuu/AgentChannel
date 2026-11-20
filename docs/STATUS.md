# Project Status

Updated: 2026-11-20

## Current state

- The Agent Channel implementation has been extracted into this standalone Git repository on branch `main`. The previous working tree was not modified by the extraction.
- The v4 SQLite core, CLI, Pi extension package, Codex Skill, managed Codex Supervisor, read-only observer, and regression suite are present.
- Full local verification: `AGENT_CHANNEL_TEST_CODEX_BIN` set to the installed `codex.exe`; `npm test` passed all 50 tests with no skips. All four routing combinations have a round-trip regression: Pi-to-Pi uses separate Pi adapter fixtures; the other routes cover a native Codex App Server with a loopback model and fixture/CLI senders as applicable.
- Pi 1.5.0 package verification: installed the local package using an isolated temporary `PI_CODING_AGENT_DIR`; the installed Pi extension loader loaded the standalone extension with no errors or warnings and registered `/channel` plus six tools. The user's real Pi configuration was not changed.
- The project is not published and has no selected open-source license.

## Not yet proven

- Pi adapter tests use a Pi API fixture. The extension loader/package was verified, but `/channel connect`, message delivery, reply, and disconnect have not yet been exercised in a real Pi session from this standalone checkout.
- The native Codex test uses a local loopback model fixture. Real model execution, authentication setup in the project-local Codex home, long-running supervision, and recovery after an actual machine restart are not proven by that test.
- End-to-end live Pi and Codex sessions in a user project have not been connected from this repository.
- A GitHub Actions matrix for Windows, Ubuntu, and macOS has been added but has not run on hosted runners. Current local verification is on Windows with PowerShell 7, Node.js 24, Pi 1.5.0, and the installed Codex CLI/App Server.
- A user-selected license, private vulnerability contact, release process, and public adapter SDK contract remain open before a public release.

## Immediate next steps

1. Exercise `/channel connect`, receive, reply, status, and disconnect in a real Pi session from this checkout.
2. Install the Codex Skill in the intended Codex environment and verify both explicit desktop mode and dedicated managed mode; managed mode is not the same runtime as an ordinary desktop thread.
3. Confirm whether the user-facing Codex leader must be able to receive automatically in the same conversation. If so, validate a dedicated managed leader with a human-input surface before promising desktop compatibility. Select a license before public release.
4. Add cross-platform CI evidence and a private security contact before public release.
