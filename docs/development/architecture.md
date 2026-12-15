# Architecture

## Goals

Agent Channel is a local communication substrate for fixed agent sessions. Pi and Codex adapters share a harness-neutral queue. The standalone Web observer is read-only. The Windows Desktop service hosts a control panel alongside the delivery relay, and agents can exchange messages with the browser closed.

The first release targets four combinations: Codex to Pi, Codex to Codex, Pi to Pi, and Pi to Codex. A sender writes to the same project queue regardless of provider. Delivery depends on the recipient adapter or an explicit receive action being active.

## Project and identity

- A channel project is identified by the canonical absolute path returned by filesystem realpath resolution. It is the queue namespace and may be separate from every member's code workspace.
- Each channel project has an independent `.agent-channel/channel.sqlite` database. Different channel roots do not share queues; sessions in different workspaces share a queue only when they explicitly select the same channel root.
- Every session is identified by the provider and its stable harness session ID. Display names and model names are descriptive metadata, not routing keys.
- A project has at most one `leader` at any time; every other registered session is a `worker`. There may temporarily be no leader during initial setup or handover, and leader-directed sends fail explicitly until one is assigned. The unique leader may be a Pi or Codex session; provider does not grant or imply the role. A project can never have separate Pi and Codex leaders. Either provider can lead sessions from either provider, so all four routing combinations use the same project queue.
- Cross-project messaging is not implicit. A future bridge must be an explicit, auditable feature.

## Core delivery model

The core persists messages in SQLite with transactional enqueue/claim, idempotency keys, leases, bounded retries, task/reply relationships, read markers, consumer acknowledgements, and audit events. `request`, `reply`, and `notice` have distinct completion semantics. The delivery guarantee is at least once, not exactly once; consumers must make external side effects idempotent.

Schema v5 adds a per-project archive timestamp for Workers. Archiving and enqueueing serialize in the same project database. Archive requires an offline Worker with no pending or inflight inbox item or outbound request. It releases the endpoint and preserves message history and audit records. Archived members are excluded from normal dispatch and broadcast selection. Restore preserves the member ID and requires a fresh connection for automatic receipt. Hard removal uses the existing offline, history-free unregister operation. The standalone observer reads schemas v3 to v6.

The optional Worker connection table records the current Pi process and cooperative disconnect request. Leader operations check the caller's current project role and compare the target connection ID inside the write transaction. Stale release requires a confirmed local process exit and no valid inbox lease. A requested disconnect blocks new claims for the selected Worker connection. Pi continues the active turn and any existing lease until it can report idle, then releases its endpoint. The transitions append audit events, and message rows and acknowledgements retain their normal lifecycle. Desktop and older endpoints can be diagnosed through their persisted heartbeat and leases. Mutations require a Pi runtime that supports the checkpoint.

The CLI is the stable operational and diagnostic interface. Core communication commands use `--project` (legacy alias `--project-root`) so invoking a global executable cannot silently select the tool checkout or an unrelated current directory. `LEASE_FENCED` errors include structured failure categories, state and lease-time deltas plus match booleans; raw owner tokens, lease tokens and session IDs are omitted.

## Harness adapters

### Pi

Pi uses a native extension. `/channel connect [worker|leader] [--project <absolute-path>]` explicitly confirms the channel root and role. Omitting `--project` uses the current workspace. The adapter records the canonical workspace cwd and channel root, rejects either changing during a connection, then heartbeats and polls the selected queue. The confirmation shows both paths and whether the channel root was explicit. Delivery waits until Pi is idle. `/channel status` exposes the root source and workspace cwd. The [themed status indicator](../reference/pi-zentui-status.md) occupies the right end of the model row in Zentui, or a compact widget beneath the input in other editors.

A successful explicit connect stores its binding in a sidecar beside the persisted Pi session file. Shutdown releases the current endpoint. Startup restores only that exact session ID, trusted workspace, canonical channel root, and existing member. `/channel disconnect` also removes the saved binding. The local proof consists of the previous owner's fingerprint and PID. Early takeover requires the fingerprint to match the current database owner and the OS to confirm that PID has exited. Otherwise the adapter retries using ordinary heartbeat expiry and reports `reconnecting`. The database checks eligibility and replaces the owner in the same transaction.

The Pi manifest registers only the extension. This allows one reviewed tool package to be installed by Pi without copying the protocol implementation into each business project.

Pi matches a custom delivery by message ID and attempt. A successful read in that run can authorize a fallback ACK for a notice or result at `agent_settled`, subject to the original lease and a clean stop. A request always requires an explicit result. Before settlement Pi can append one receipt reminder without acquiring a new lease. A failed or interrupted attempt may still be retried. Previously read or unconfirmed deliveries use a short recovery prompt and retain the original body for the read tool.

For Antigravity, the adapter includes the current ID in a serialized `bridge_call_tool` example. The bridge discards unknown outer keys before Pi can validate the arguments. An empty call therefore cannot safely identify the intended delivery. Tool preparation returns a formatting error and leaves the delivery unchanged. After the current attempt has been read, a missing-result reminder requests only the reply.

Direct Worker turns can reference the most recently handled Leader request. A supplemental notice is linked to the original request and checked against the current task revision and Leader in the enqueue transaction. It leaves the task state and previous outcome intact. Relevance and authorization to share a result remain the caller's responsibility.

### Codex desktop session

The Windows Desktop plugin ships a single copy of the channel core, its entry point, a local Web control, and a wake relay. It stores bindings, project Active/Done settings, and wake receipts in a separate local control database. Only explicitly bound sessions in Active projects with a matching current endpoint owner are eligible. The relay checks the exact thread's writer via Windows Restart Manager, uses `codex queue` without `--resume`, and opens the official thread link only when the pending message's target is observed unloaded. It does not own a Codex runtime. The loopback control API requires a matching origin for mutations. Project mode updates the hub control database, and Worker management uses core transactions in the registered project database. The standalone observer exposes the read-only routes.

The relay visits one eligible head per recipient and interleaves projects. Up to four host operations run concurrently. A new tick joins an unfinished cycle. Host probes, notification commands and deep links run asynchronously outside project transactions. Before dispatch the relay rechecks the project mode, binding, owner, head message and attempt. Done prevents new wake actions and stops background settlement. It does not cancel notices already submitted to Codex or interrupt work.

On an Active project the service settles expired messages only for current, unreleased Desktop bindings, excluding managed endpoints. It uses the existing schema and retry policy without a migration. Normal consumer operations retain their existing settlement behavior. A lease expiry can still cause duplicate execution after a crash or a long task. Keep external effects idempotent. The notification carries a one-based expected attempt. Automatic claim checks it inside the receive transaction, and completion requires the matching owner and original lease. Identical completion retries return the prior result. A late notification cannot resume work already claimed by another turn.

The relay reserves a durable receipt before an external enqueue or link dispatch. A confirmed process launch failure retries after 5, 15 and 60 seconds. Ambiguous results require review, as do notifications without a claim after two minutes. A user can rearm the current pending notification in the Web overview. A guarded update archives the previous receipt in the hub and requests another notification for the same message and attempt. A notification may appear twice if the earlier invocation succeeded. A receipt is not proof of a claim, read or ACK.

Pi, the CLI and Desktop share a per-user project registry. Pi publishes a project after a confirmed connection or validated restore. A registry lock serializes changes and a same-directory rename publishes the new list. Registration alone never activates delivery. Each communication root still owns its own queue.

The Hub holds an OS-released SQLite writer lock per data directory. It starts Web before enabling the relay. Each child reports readiness and restarts independently with bounded backoff. The parent publishes its instance, build, port, child heartbeats and last errors to the health endpoint. The detached start command guards the parent and allows three rapid crash recoveries with backoff. A clean stop leaves queues and registry intact. Foreground serve delegates recovery to its caller.

Desktop Web uses a server-sent change notification for the selected project. The stream carries no message content. A notification triggers the standard snapshot read. The browser retains periodic refresh for missing filesystem events and unavailable streams.

The Desktop plugin contains a first-run UI fallback. The active operator can publish a different UI from a trusted checkout to the local Hub's `.agent-channel/web-ui/v1` directory without writing to the plugin. HTML, JS and CSS form one SHA-256 addressed bundle. An atomic pointer selects the current and previous revisions. HTML pins both dependent requests to the same revision, including during rollback. A corrupt current revision falls back to the bundled page on a fresh navigation. The standalone observer ignores Desktop overrides.

UI code runs only in the browser, with the same access to local control actions as the bundled dashboard. Only deploy from trusted source. The digest detects damage and does not authenticate a publisher. There is no upload route or dynamic Node import. UI-only updates do not rebuild the plugin, modify Hook trust, restart the Hub or disconnect existing tabs. Changes to the host or API still require a coordinated upgrade.

The default Desktop build with reviewed Hooks records only the most recent event, time, model and hashed turn and endpoint identifiers for a single explicitly bound Active main session. It skips ambiguous bindings and identified subagents. Hook payloads, prompts and tool arguments are not persisted. The hooks command reports host discovery and trust separately from the latest event observed in the Hub.

A claim can attach to the uniquely bound session's latest tool or model event up to 30 seconds old. The relay checks the matching turn, connection generation, message, attempt and lease. At half the lease duration it may renew with activity evidence at most 90 seconds old. New observed progress may slide the handling deadline within the message expiry. Missing activity, interruption, replacement or Done stops automatic renewal. Slow host calls do not block the maintenance tick. Stop can request one continuation for an unconfirmed claim, without fabricating a result or an ACK. A missing final hook is reconciled against the actual queue. A stale or absent event cannot establish current busy or idle state.

The plugin bundles its own Skill. App Server is used only for discovering Hooks. Existing conversations receive notifications through the Windows transport. The v4 ownership tables remain in the v6 format for compatibility. A historical binding must be released with its original client. The current runtime cannot take over unfinished runs.

## Scheduling and review

Schema 6 records tasks, prerequisites and revisioned history alongside message transitions. A standard Leader request to a Worker creates a task. Existing v5 messages keep their original IDs, statuses and receipts without synthetic task rows. Queue order is correction, priority, then ordinary, FIFO within a class. Dependency holds are separate from backoff. Acceptance gates dependents and parents. The graph rejects direct and transitive cycles.

Control targets the current revision, message and attempt. The stored intent is bound to the lease fingerprint. Pi matches the injected custom message before aborting. Desktop checks the observed turn, binding and lease at tool boundaries, and commits the handoff at Stop. A completed handoff supersedes the old delivery without claiming it succeeded. A lost lease during handoff holds the task for operator verification. Side effects outside the process may still be running.

See the [adapter SDK](adapters.md) for third-party integrations.

## Trust and deployment boundary

The current implementation targets one local operating-system user and local disk. SQLite files on network or synchronization drives, multi-user access, remote transport, authentication, and remote web exposure are out of scope. Both Web services must bind to `127.0.0.1`.
