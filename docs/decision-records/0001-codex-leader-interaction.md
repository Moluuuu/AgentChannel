# ADR 0001: Codex Leader Interaction

Date: 2026-11-21
Status: Historical. The Windows Desktop plugin provides an additional automatic delivery path.

## Context

Each project has one leader at a time. The leader may be a Pi or Codex session, and provider does not determine role. A leader must be able to communicate with workers from either provider through the project's durable Agent Channel queue.

Pi's native extension can keep its project connection active while the Pi process is running and inject received work when Pi is idle. The existing Codex Skill binds the current conversation and supports explicit send/receive during an active turn, but it cannot wake an idle Codex Desktop conversation. The current Codex Supervisor uses a project-local `CODEX_HOME` and a dedicated App Server thread; it can consume the channel without an open user turn, but it does not provide a human chat surface for that thread.

The installed Codex CLI exposes `queue --resume`, `--remote`, and App Server transports. `queue` without resume is persistence, not a wake guarantee. Official [App Server documentation](https://learn.chatgpt.com/docs/app-server) documents a remote Codex CLI TUI via `codex --remote ws://...`. It describes the App Server as a product-integration interface; its transport section labels WebSocket experimental/unsupported while noting that loopback WebSockets are appropriate for local workflows. The installed CLI help also labels App Server experimental. None of these interfaces attach to Codex Desktop's private runtime.

The documented remote TUI makes option B viable as an experiment, but it does not answer the central concurrency question: whether a user turn and a Supervisor-delivered worker message can safely share one thread, or how competing turn starts are serialized. The current Supervisor starts a private stdio App Server and does not expose that host to a TUI. Reusing a remote thread therefore requires an explicit single-writer/turn-ordering design, not merely pointing both clients at the same thread.

An isolated Windows transport probe with Codex CLI `0.169.0-alpha.11.1` confirmed that `codex app-server --listen unix://` can accept a `codex queue --remote unix://` client when both use a short temporary `CODEX_HOME`; the deliberately nonexistent thread returned an application-level "no rollout found" error, proving the client reached the server. No model was called. The default socket path derived from a long temporary home failed with `path must be shorter than SUN_LEN`; a production adapter must use or validate a short endpoint path. This probe does not establish same-thread TUI visibility, `--resume` behavior, or concurrent-turn ordering.

An isolated concurrency probe with the installed Codex CLI `0.169.0-alpha.11.1` used two JSON-RPC clients on one loopback App Server and a held local Responses fixture. While client A's model request was still active, client B's `turn/start` was accepted. The server emitted only one `turn/started` and one `turn/completed` for that execution; after A's response was released, the fixture received another model request. The server therefore did not create a separate isolated turn for client B's input. This is enough to reject independent TUI and Supervisor turn writers under the project's strict queue/interruption policy. The probe used the documented experimental WebSocket transport and is protocol-concurrency evidence only, not a production transport or full TUI acceptance test.

## Options

| Option | Human-facing surface | Automatic receipt | Assessment |
| --- | --- | --- | --- |
| A. Current Codex Desktop + Skill/CLI | Existing Desktop conversation | No while idle; an active turn must call receive | Preserve as an explicit, attended mode. It does not satisfy unattended receipt. |
| B. Dedicated App Server + Codex CLI remote TUI | Codex CLI TUI attached to the managed thread | Yes while the Supervisor and host run | Native surface, but unsafe if the TUI and Supervisor independently start turns. The isolated probe accepted a second input into the existing active execution instead of creating a distinct turn. Viable only behind one turn dispatcher that owns all writes. |
| C. Dedicated App Server + Agent Channel terminal client | A new Agent Channel CLI chat surface | Yes while the dispatcher runs | Deferred candidate for a future unattended leader: one dispatcher would serialize human prompts, channel deliveries, and explicit leader corrections. Requires a dedicated terminal surface separate from Desktop and the remote TUI. |
| D. Attach to the existing Codex Desktop runtime | Existing Desktop conversation | Potentially, if a supported host interface exists | Do not use for v1: no documented stable external wake/attach contract has been verified. Private broker or local session-database integration would be version-sensitive. |

## Recommendation

For v1, use A: the existing Codex Desktop session explicitly invokes the Skill to connect, check status, send, and receive. `receive` first recovers the current owner's active claim, then waits at most 30 seconds for one message; it records read state and requires a correlated reply for requests or an ACK for consumed replies/notices. This is an attended workflow only: it cannot wake an idle Desktop conversation or continue receiving after the active turn ends. Keep the Supervisor for workers that need unattended processing. Defer an unattended Codex leader surface until it is needed; if required later, use C with one project-local dispatcher owning all App Server writes. The Web observer remains read-only.

For model tools, the installed `0.169.0-alpha.11.1` schema exposes experimental `thread/start.dynamicTools` and the `item/tool/call` callback. The official App Server reference describes dynamic tools as experimental and requires the client to opt in through `initialize.capabilities.experimentalApi`; the generated schema places `dynamicTools` on `thread/start`, not `thread/resume`. The callback supplies `threadId`, `turnId`, `callId`, tool name, and arguments; the client returns `success` plus `contentItems`. In a disposable thread with a loopback model, a harmless function was advertised, invoked, and returned a marker to the model. After closing App Server, starting a new process, and resuming the same thread, the tool was advertised and invoked again without resubmitting its spec. This supports testing thread-scoped tools first on the validated host version. It does not yet verify channel side effects, authorization, or legacy thread provisioning. A local stdio MCP server is an alternative if the experimental interface is unavailable; its identity binding requires separate verification.

For v1, expose members, targeted send, and broadcast first. Resolve the project and sender from the dispatcher's verified `threadId`→member binding, not model-supplied identities; require an active turn and correlate every callback using its RPC request ID. Only the dispatcher owns the App Server connection, tool callback, and `turn/start`. Consume worker replies through the durable queue and wake the idle leader, rather than keeping a leader turn blocked on workers. Do not let a remote TUI become a second turn writer or rely on a Desktop-private runtime.

The Pi adapter and the durable channel core do not depend on this decision. The project role remains a single provider-neutral leader slot under every option.

## Decision

The initial implementation chose A. The later Windows Desktop plugin queues through the installed CLI and opens confirmed unloaded conversations via a thread deep link. It leaves existing Desktop conversations under the App's host. The dedicated shared-writer designs in B and C remain deferred. See the [current support matrix](../STATUS.md) for the maintained behavior.

## References

- OpenAI Codex CLI help on the installed host: `codex queue --help`, `codex --help`, `codex app-server --help` (observed 2026-11-20).
- OpenAI [App Server guide](https://developers.openai.com/codex/app-server): dynamic tools and experimental capability negotiation (checked 2026-11-20); exact installed-host request/response types were regenerated with `codex app-server generate-ts --experimental`.
- OpenAI Codex issue [#44491](https://github.com/openai/codex/issues/44491): queued input for an unloaded thread is not itself a resume operation.
- OpenAI Codex issue [#25914](https://github.com/openai/codex/issues/25914): request to route messages into an existing Desktop thread through App Server; treat as an issue report, not a supported API contract.
