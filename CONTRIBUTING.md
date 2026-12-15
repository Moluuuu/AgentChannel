# Contributing

## Build

Use Node.js 24+ and npm. The runtime has no third-party npm dependencies. Run the commands from the repository root.

- `npm run build:desktop` creates a local marketplace under `dist/build-<version>/desktop-marketplace`. Use `npm run build:desktop -- <empty-directory>` to choose a different directory.
- `npm run package` builds the Windows marketplace ZIP, Pi TGZ and SHA256SUMS under `dist/v<version>/`. Use `npm run package -- <new-directory>` for another build. Requires Windows tar.exe or zip on Unix. Keep only builds that exit successfully and include both checksums. No credentials or network publishing are required.
- The project keeps an explicit file list for Pi in `package.json` and for Desktop in `src/adapters/codex-desktop/files.mjs`. Keep local settings and development fixtures out of both packages.

## Verification

Run `npm test` for core, package, relay and dashboard tests. Optional integration suites use disposable directories and are skipped unless configured.

| Command | Configuration and coverage |
| --- | --- |
| `npm run test:pi-runtime` | Set `AGENT_CHANNEL_TEST_PI_CLI` to Pi's absolute `dist/bundle/cli.js` path. Exercises real Pi processes with local model fixtures. To test an extracted extension set `AGENT_CHANNEL_TEST_PI_EXTENSION` to its absolute .ts path. |
| `npm run test:mixed` | Same Pi CLI. Set `AGENT_CHANNEL_TEST_PI_PACKAGE` to the extracted package directory for a fresh Pi installation. Set `AGENT_CHANNEL_TEST_DESKTOP_PLUGIN` to the plugin directory to test the extracted ZIP or isolated installation. Uses a packaged Desktop entry, a local model fixture and a simulated App notification transport. |
| `npm run test:codex-host` | Set `AGENT_CHANNEL_TEST_CODEX_BIN` to the absolute Codex executable. Installs a temporary marketplace in an isolated home and discovers Hooks without granting trust or starting turns. |
| `npm run test:web-browser` | Set `AGENT_CHANNEL_TEST_PLAYWRIGHT` to the Playwright package directory and optionally `AGENT_CHANNEL_TEST_CHROMIUM` to a Chromium executable. |

See [architecture](docs/development/architecture.md), [SDK](docs/development/adapters.md), [live acceptance](docs/development/testing.md) and [dashboard design](docs/development/design.md). Keep native acceptance separate from simulated delivery results.

## Change expectations

- Keep the message core independent of any one agent harness. Harness-specific lifecycle and delivery behavior belongs in an adapter.
- Preserve explicit project selection. Do not infer a project from a chat title, display name, or unrelated global registry.
- Preserve durable state and message history when changing schemas. Add migration coverage for every schema transition.
- Add tests for failure and recovery paths when changing delivery, acknowledgement, retries, or host integration.
- Do not commit project databases, Codex homes, credentials, API keys, or message contents from a real project.
- Document runtime limitations accurately. An enqueued message is not proof that a recipient was woken, read it, or completed its work.

## Pull requests

Include the behavior change, compatibility impact, targeted test output, and any manual harness validation. Do not claim a live integration was verified when only a mock adapter was used.
