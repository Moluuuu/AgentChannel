# ADR 0001: Codex Leader Interaction

Date: 2026-11-20
Status: Proposed; user decision required

## Context

Each project has one leader at a time. The leader may be a Pi or Codex session, and provider does not determine role. A leader must be able to communicate with workers from either provider through the project's durable Agent Channel queue.

Pi's native extension can keep its project connection active while the Pi process is running and inject received work when Pi is idle. The existing Codex Skill binds the current conversation and supports explicit send/receive during an active turn, but it cannot wake an idle Codex Desktop conversation. The current Codex Supervisor uses a project-local `CODEX_HOME` and a dedicated App Server thread; it can consume the channel without an open user turn, but it does not provide a human chat surface for that thread.

The installed Codex CLI exposes `queue --resume`, `--remote`, and App Server transports. `queue` without resume is persistence, not a wake guarantee. `--resume` targets a local or explicitly selected App Server. It does not establish a supported attachment to Codex Desktop's private runtime. The App Server command is experimental in the installed CLI, so remote multi-client behavior must be validated before becoming a supported default.

An isolated Windows transport probe with Codex CLI `0.169.0-alpha.11.1` confirmed that `codex app-server --listen unix://` can accept a `codex queue --remote unix://` client when both use a short temporary `CODEX_HOME`; the deliberately nonexistent thread returned an application-level "no rollout found" error, proving the client reached the server. No model was called. The default socket path derived from a long temporary home failed with `path must be shorter than SUN_LEN`; a production adapter must use or validate a short endpoint path. This probe does not establish same-thread TUI visibility, `--resume` behavior, or concurrent-turn ordering.

## Options

| Option | Human-facing surface | Automatic receipt | Assessment |
| --- | --- | --- | --- |
| A. Current Codex Desktop + Skill/CLI | Existing Desktop conversation | No while idle; an active turn must call receive | Preserve as an explicit, attended mode. It does not satisfy unattended receipt. |
| B. Dedicated App Server + Codex CLI remote TUI | Codex CLI TUI attached to the managed thread | Yes while the Supervisor and host run | Best candidate for an interactive, automatically receiving Codex leader. It is not the Desktop conversation. Validate same-thread multi-client behavior, turn serialization, Unix-socket support on Windows, and shutdown before adopting. |
| C. Dedicated App Server + Agent Channel terminal client | A new Agent Channel CLI chat surface | Yes while the Supervisor and host run | Keeps one App Server writer and allows explicit human input, but requires building and maintaining a new chat UI instead of using Codex TUI. |
| D. Attach to the existing Codex Desktop runtime | Existing Desktop conversation | Potentially, if a supported host interface exists | Do not use for v1: no documented stable external wake/attach contract has been verified. Private broker or local session-database integration would be version-sensitive. |

## Recommendation

Keep A as an explicit mode for ordinary Codex Desktop sessions. The first Windows socket check passed with a short endpoint; before implementing B, finish an isolated same-thread spike with a disposable model fixture: start one App Server, connect `codex queue --remote ... --resume` and a Codex CLI remote TUI to the same thread, verify the queued turn and notifications are visible in both clients, and test disconnect/reconnect and queue ordering. Prefer a local Unix-domain socket; do not expose an unauthenticated network listener. If that spike fails or is too unstable, ask whether C is acceptable. Do not claim D is supported.

The Pi adapter and the durable channel core do not depend on this decision. The project role remains a single provider-neutral leader slot under every option.

## Decision Needed

Is a dedicated Codex CLI TUI session, separate from Codex Desktop but attached to the managed leader thread, acceptable for automatic Codex-leader receipt? If yes, implement B only after the Windows spike passes. If the leader must remain inside Codex Desktop, v1 can preserve explicit Skill/CLI receipt there, but must leave idle automatic Desktop wake as unsupported until Codex provides a stable host interface.

## References

- OpenAI Codex CLI help on the installed host: `codex queue --help`, `codex --help`, `codex app-server --help` (observed 2026-11-20).
- OpenAI Codex issue [#44491](https://github.com/openai/codex/issues/44491): queued input for an unloaded thread is not itself a resume operation.
- OpenAI Codex issue [#25914](https://github.com/openai/codex/issues/25914): request to route messages into an existing Desktop thread through App Server; treat as an issue report, not a supported API contract.
