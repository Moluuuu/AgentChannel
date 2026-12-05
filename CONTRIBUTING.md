# Contributing

## Development

- Node.js 24 or newer is required. The runtime uses the built-in `node:sqlite` module.
- No dependency installation is required for the core or test suite.
- Run `npm test` before submitting a change.
- To include the native Codex App Server integration test, set `AGENT_CHANNEL_TEST_CODEX_BIN` to the absolute path of a Codex CLI executable and run `npm run test:codex-host`.
- Set `AGENT_CHANNEL_TEST_PI_CLI` to the installed Pi package's `dist/bundle/cli.js` and run `npm run test:pi-runtime` for the native Pi cases. Set both variables to include the mixed-harness cases in `npm test`. These tests use isolated homes and local model fixtures.
- Run `node build-desktop-plugin.mjs` to check the Desktop plugin build. The generated marketplace is written to the ignored `dist/desktop-marketplace` directory.

## Change expectations

- Keep the message core independent of any one agent harness. Harness-specific lifecycle and delivery behavior belongs in an adapter.
- Preserve explicit project selection. Do not infer a project from a chat title, display name, or unrelated global registry.
- Preserve durable state and message history when changing schemas. Add migration coverage for every schema transition.
- Add tests for failure and recovery paths when changing delivery, acknowledgement, retries, or host supervision.
- Do not commit project databases, Codex homes, credentials, API keys, or message contents from a real project.
- Document runtime limitations accurately. An enqueued message is not proof that a recipient was woken, read it, or completed its work.

## Pull requests

Include the behavior change, compatibility impact, targeted test output, and any manual harness validation. Do not claim a live integration was verified when only a mock adapter was used.
