# Architecture

## Goals

Agent Channel is a local communication substrate for fixed agent sessions. The transport and message lifecycle are harness-neutral; Pi and Codex integrations are adapters around that core. The web page is an optional read-only observer and is not part of message delivery.

The first release targets four combinations: Codex to Pi, Codex to Codex, Pi to Pi, and Pi to Codex. A sender writes to the same project queue regardless of provider. Delivery depends on the recipient adapter or an explicit receive action being active.

## Project and identity

- A project is the canonical absolute path returned by filesystem realpath resolution.
- Each project has an independent `.agent-channel/channel.sqlite` database. Different roots do not share queues.
- Every session is identified by the provider and its stable harness session ID. Display names and model names are descriptive metadata, not routing keys.
- A project has at most one `leader` at any time; every other registered session is a `worker`. There may temporarily be no leader during initial setup or handover, and leader-directed sends fail explicitly until one is assigned. The unique leader may be a Pi or Codex session; provider does not grant or imply the role. A project can never have separate Pi and Codex leaders. Either provider can lead sessions from either provider, so all four routing combinations use the same project queue.
- Cross-project messaging is not implicit. A future bridge must be an explicit, auditable feature.

## Core delivery model

The core persists messages in SQLite with transactional enqueue/claim, idempotency keys, leases, bounded retries, task/reply relationships, read markers, consumer acknowledgements, and audit events. `request`, `reply`, and `notice` have distinct completion semantics. The delivery guarantee is at least once, not exactly once; consumers must make external side effects idempotent.

The CLI is the stable operational and diagnostic interface. Every communication command requires `--project-root` so invoking a global executable cannot silently select the tool checkout or an unrelated current directory.

## Harness adapters

### Pi

Pi uses a native extension. Loading or reloading the extension does not register a member. `/channel connect` explicitly confirms the project root and role, after which the adapter heartbeats and polls the queue. It waits for Pi to be idle before injecting an Agent message that can trigger a turn. Thus Pi can receive while its process is running, but it does not interrupt an active turn. `/channel status` and `/channel disconnect` expose and release the connection.

The package manifest declares the extension and Codex skill as package resources. This allows one reviewed tool package to be installed by Pi without copying the protocol implementation into each business project.

### Codex desktop session

The Codex Skill is an opt-in interface for the current Codex conversation. It binds only the current stable Codex thread ID and provides explicit connect, status, send, receive, reply, and disconnect operations. It works while that session is executing a turn. A skill or CLI call does not wake an idle desktop conversation.

### Codex managed session

For unattended receipt, a per-project Supervisor polls the durable queue and operates an explicitly managed Codex App Server thread. It runs with a project-local Codex home and persists run/turn state so a host restart does not silently re-run uncertain work. Ordinary messages queue; leader corrections can interrupt only a precisely identified active turn on a managed Codex worker, and only after the host confirms the prior turn is terminal.

This is a dedicated managed runtime, not an always-on hook into an arbitrary desktop session. It has a separate Codex home and may require that home to be initialized and authenticated. Do not run the same managed thread concurrently in another host. The Supervisor must remain running for automatic receipt.

## Codex operating choices

| Mode | Preserves the ordinary desktop conversation | Receives while idle | Operational cost |
| --- | --- | --- | --- |
| Skill + CLI | Yes | No; the session must have an active turn and call receive | Lowest |
| Dedicated App Server + Supervisor | No shared desktop runtime; managed thread and home are separate | Yes, while Supervisor and host are running | Higher; isolated home, setup, and long-running process |

The recommended first-release policy is to support both: use the Skill for attended leader conversations and the Supervisor for workers that must process tasks without a human opening a turn. If a Codex leader itself must be unattended, it can also be managed, but a separate user-facing input surface or a deliberately shared runtime must be designed; the read-only web observer is not that surface.

Sharing a normal desktop Codex home with an external Supervisor is not the default. It introduces concurrent host ownership and session-state risks and needs its own compatibility experiment before it can be promised.

## Future harnesses

A future adapter should map a harness's stable session ID, role/provider metadata, lifecycle heartbeat, message injection, read/ack/reply, and optional interruption capability onto the core contract. Adapters must report capabilities honestly: a polling CLI, a process-level extension, and an externally supervised runtime do not have equivalent wake or interruption behavior.

The adapter contract is not yet a versioned public SDK. Until it is formalized, the CLI and SQLite protocol are implementation interfaces, not promises that third-party adapters can safely write the database directly.

## Trust and deployment boundary

The current implementation targets one local operating-system user and local disk. SQLite files on network or synchronization drives, multi-user access, remote transport, authentication, and remote web exposure are out of scope. The local web observer is read-only and must bind to `127.0.0.1`.
