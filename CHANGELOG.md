# Changelog

## 0.9.1 (2026-12-15)

- Pi can acknowledge a read notice or result when the matching run finishes normally. Missing results trigger one reminder before retry. Requests still require an explicit reply.
- A Worker can link a follow-up notice to the original Leader request after user input. This preserves the earlier outcome and leaves acceptance to the Leader.
- Antigravity receives a correctly encoded `bridge_call_tool` example with the current message ID. Empty arguments produce a formatting hint. Reminders skip a second read when the request was already read.
- [Upgrade Pi from 0.9.0](docs/getting-started/upgrading.md) without migrating schema v6 or reinstalling Desktop.

## 0.9.0 (2026-12-15)

- Separate the shared queue, SDK, Pi, Windows Desktop plugin and dashboard. Keep the CLI compatibility entry and schema v6.
- Remove the standalone Codex Skill, Supervisor and managed-only commands. The Desktop plugin still includes its own Skill and cooperative task corrections. Check [existing bindings](docs/getting-started/upgrading.md) before switching.
- Add pre-install checks and separate Pi and Desktop packages built from explicit file lists. Follow the [first message guide](docs/getting-started/first-message.md) to verify both receipts.

## 0.8.0 (2026-12-14)

**Upgrade required:** stop writers and use the [offline migration procedure](docs/getting-started/upgrading.md) for each v5 queue before connecting a 0.8.0 client. Keep the verified backup.

### Collaboration and deployment

- Add durable project tasks with priority, progress, prerequisites, review, rework and reassignment. Bind cooperative stops to the current delivery and wait for a matching Worker checkpoint.
- Add an overview of acceptance, issues and team activity, a task board, dependency tree, announcement receipts and full selected task history. Long reports support formatted reading and access to the original text.
- Deploy or roll back Desktop UI assets independently of the plugin, Hub and relay. A built-in page remains available on first install.
- Include reviewed lifecycle Hooks in the default Codex plugin. Provide a basic build without Hooks, an optional per-user login shortcut, version and diagnostic commands, a Pi package and the v1 adapter API.

### Reliability

- Recover expired Desktop leases in Active projects and schedule independent inboxes fairly with asynchronous host calls.
- Fence delayed notifications by delivery attempt and replay identical replies and acknowledgements safely.
- Expose delivery diagnostics and guarded notification recovery in the Desktop dashboard. Preserve earlier wake receipts on retries.
- Share an explicit local project registry across Pi, Desktop and CLI. Run Web and delivery as independently restartable Hub children with health reporting.
- Add trust diagnostics, activity-bound lease renewal and a one-time reminder for missing results. Associate claims with recent model or tool events from the bound turn.
- Verify the SQLite backup during migration and refuse rollback if new work has arrived.

## 0.2.0 (2026-12-05)

- Added the Windows Codex App plugin and loopback control console. Existing Desktop sessions can receive queued notifications and support on-demand opening of confirmed unloaded threads.
- Added explicit Pi channel roots, saved-session reconnect, process-aware endpoint recovery, and a themed status indicator with Zentui integration.
- Added Leader diagnostics, verified stale Pi endpoint release, and cooperative Pi Worker disconnect at an idle checkpoint.
- Added project-level Worker archive, restore, and removal from the Desktop dashboard. Schema v5 retains Worker history and excludes archived members from delivery.
- Added isolated Pi and Codex runtime checks and improved concurrent database initialization.

## 0.1.0

- Extracted the Agent Channel implementation into a standalone Git repository.
- Added the Codex managed-session Supervisor, v4 queue schema, Pi package metadata, and explicit project-root enforcement.
- Added architecture, security, contribution, and validation status documentation.
- Added Pi member discovery and direct dispatch with a Pi leader-to-worker acceptance regression.
