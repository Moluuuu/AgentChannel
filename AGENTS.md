# Repository Instructions

This is the standalone Agent Channel project. Keep all project source, tests, and documentation in this repository; do not add Agent Channel implementation to a consuming business project.

Before implementation, read `docs/STATUS.md` and the relevant section of `docs/architecture.md`. Treat the status file as a handoff record, not as proof of current behavior; rerun the relevant check before relying on a claim.

## Engineering boundaries

- Keep transport and message lifecycle independent from Pi, Codex, and any future harness.
- Keep project selection explicit. Do not infer a project from a session title, current chat title, or a global dashboard list.
- Provider identity is the stable harness session ID plus provider. Display names are not routing keys.
- Preserve at-least-once semantics and document duplicate-delivery windows. Never claim exactly-once processing or that enqueue means the recipient was awakened.
- Harness-specific wake, idle, and interruption capabilities must remain explicit and separately tested.
- Never read or commit real credentials, `.env` values, channel databases, or managed Codex homes.
- Do not migrate or alter a consuming project's live queue unless the user explicitly requests it.
- Do not publish, push, tag, or release without explicit authorization.

## Verification

- Runtime: Node.js 24 or newer; core has no npm runtime dependencies.
- Run `npm test` for the complete local suite.
- Run `npm run test:codex-host` with `AGENT_CHANNEL_TEST_CODEX_BIN` set to a Codex CLI executable for native App Server coverage.
- Distinguish fixture tests from live Pi/Codex session validation in status notes and delivery claims.
