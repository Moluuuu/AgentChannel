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

Schema v5 adds a per-project archive timestamp for Workers. Archiving and enqueueing serialize in the same project database. Archive requires an offline Worker with no pending or inflight inbox item or outbound request. It releases the endpoint and preserves message history and audit records. Archived members are excluded from normal dispatch and broadcast selection. Restore preserves the member ID and requires a fresh connection for automatic receipt. Hard removal uses the existing offline, history-free unregister operation. The standalone observer reads schemas v3 to v5.

The optional Worker connection table records the current Pi process and cooperative disconnect request. Leader operations check the caller's current project role and compare the target connection ID inside the write transaction. Stale release requires a confirmed local process exit and no valid inbox lease. A requested disconnect blocks new claims for the selected Worker connection. Pi continues the active turn and any existing lease until it can report idle, then releases its endpoint. The transitions append audit events, and message rows and acknowledgements retain their normal lifecycle. Desktop and older endpoints can be diagnosed through their persisted heartbeat and leases. Mutations require a Pi runtime that supports the checkpoint.

The CLI is the stable operational and diagnostic interface. Every communication command requires `--project-root` so invoking a global executable cannot silently select the tool checkout or an unrelated current directory. `LEASE_FENCED` errors include structured failure categories, state and lease-time deltas plus match booleans; raw owner tokens, lease tokens and session IDs are omitted.

## Harness adapters

### Pi

Pi uses a native extension. `/channel connect [worker|leader] [--project <absolute-path>]` explicitly confirms the channel root and role. Omitting `--project` uses the current workspace. The adapter records the canonical workspace cwd and channel root, rejects either changing during a connection, then heartbeats and polls the selected queue. The confirmation shows both paths and whether the channel root was explicit. Delivery waits until Pi is idle. `/channel status` exposes the root source and workspace cwd. The [themed status indicator](pi-zentui-status.md) occupies the right end of the model row in Zentui, or a compact widget beneath the input in other editors.

A successful explicit connect stores its binding in a sidecar beside the persisted Pi session file. Shutdown releases the current endpoint. Startup restores only that exact session ID, trusted workspace, canonical channel root, and existing member. `/channel disconnect` also removes the saved binding. The local proof consists of the previous owner's fingerprint and PID. Early takeover requires the fingerprint to match the current database owner and the OS to confirm that PID has exited. Otherwise the adapter retries using ordinary heartbeat expiry and reports `reconnecting`. The database checks eligibility and replaces the owner in the same transaction.

The package manifest declares the extension and Codex skill as package resources. This allows one reviewed tool package to be installed by Pi without copying the protocol implementation into each business project.

### Codex desktop session

The Windows Desktop plugin ships a single copy of the channel core, its entry point, a local Web control, and a wake relay. It stores bindings, project Active/Done settings, and wake receipts in a separate local control database. Only explicitly bound sessions in Active projects with a matching current endpoint owner are eligible. The relay checks the exact thread's writer via Windows Restart Manager, uses `codex queue` without `--resume`, and opens the official thread link only when the pending message's target is observed unloaded. It does not own a Codex runtime. The loopback control API requires a matching origin for mutations. Project mode updates the hub control database, and Worker management uses core transactions in the registered project database. The standalone observer exposes the read-only routes.

The relay reserves a durable wake receipt before an external enqueue or link dispatch. An ambiguous command is never automatically repeated; queue acceptance remains distinct from a claimed or acknowledged channel message. Done prevents new wake actions; it does not cancel notices already submitted to Codex or mutate the channel messages. This feature does not support background subscriptions or precise turn interruption.

The standalone Codex Skill provides an attended workflow in the current conversation. It binds the current stable thread ID and provides explicit connect, status, send, receive, reply, and disconnect. Automatic Desktop wake comes from the separate Windows plugin relay.

### Codex managed session

For unattended receipt, a per-project Supervisor polls the durable queue and operates an explicitly managed Codex App Server thread. It runs with a project-local Codex home and persists run/turn state so a host restart does not silently re-run uncertain work. Ordinary messages queue; leader corrections can interrupt only a precisely identified active turn on a managed Codex worker, and only after the host confirms the prior turn is terminal.

This is a dedicated managed runtime, not an always-on hook into an arbitrary desktop session. It has a separate Codex home and may require that home to be initialized and authenticated. Do not run the same managed thread concurrently in another host. The Supervisor must remain running for automatic receipt.

## Codex operating choices

| Mode | Preserves the ordinary desktop conversation | Receives while idle | Operational cost |
| --- | --- | --- | --- |
| Windows Desktop plugin | Yes | Yes while the relay is running and the project is Active, subject to host detection | One local plugin per Codex App installation |
| Skill + CLI | Yes | No; the session must have an active turn and call receive | Lowest |
| Dedicated App Server + Supervisor | No shared desktop runtime; managed thread and home are separate | Yes, while Supervisor and host are running | Higher; isolated home, setup, and long-running process |

Use the Windows Desktop plugin when collaboration should stay in existing App conversations. The Skill serves attended operation. The dedicated Supervisor remains available for a separately managed runtime.

Sharing a normal desktop Codex home with an external Supervisor is not the default. It introduces concurrent host ownership and session-state risks and needs its own compatibility experiment before it can be promised.

## Future harnesses

A future adapter should map a harness's stable session ID, role/provider metadata, lifecycle heartbeat, message injection, read/ack/reply, and optional interruption capability onto the core contract. Adapters must report capabilities honestly: a polling CLI, a process-level extension, and an externally supervised runtime do not have equivalent wake or interruption behavior.

The adapter contract is not yet a versioned public SDK. Until it is formalized, the CLI and SQLite protocol are implementation interfaces, not promises that third-party adapters can safely write the database directly.

## Trust and deployment boundary

The current implementation targets one local operating-system user and local disk. SQLite files on network or synchronization drives, multi-user access, remote transport, authentication, and remote web exposure are out of scope. Both Web services must bind to `127.0.0.1`.
