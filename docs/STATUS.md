# Project status

Agent Channel is in preview. The core targets Node.js 24 and keeps message queues on local disks. Every project has one Leader, which can be a Pi or Codex session. Pi and Codex use the same durable queue for requests, replies and notices.

| Path | Supported behavior | Scope |
| --- | --- | --- |
| Pi extension | Explicit join, saved-session reconnect, automatic receipt when idle, read and ACK, correlated replies | Pi runtime must be running. New sessions join explicitly. |
| Codex App plugin | Connect existing Desktop sessions, queue notifications, optionally open a confirmed unloaded thread, and accept replies and ACKs | Windows preview. Requires the installed Codex CLI's queue command and PowerShell 7. An ambiguous host state is reported conservatively. |
| Explicit Codex Skill and CLI | Send, receive, read and ACK in the caller's active turn | Suitable for attended use. |
| Dedicated Codex App Server | Run independently managed sessions and support managed-turn correction | Opt-in. Dedicated session and host. |
| Local Web | View queue state, audited activity and receipts. The Desktop service additionally controls automatic delivery and Worker membership. | Loopback only. |
| Leader Worker connection management | Diagnose connections, release verified dead Pi endpoints, and ask live Pi Workers to disconnect when idle | Mutations target the diagnosed generation. Other Worker hosts report available heartbeat and lease information. |

Schema v5 archives Workers without discarding their history. Existing queues should be backed up and their writers upgraded together. Delivery is at least once. A queue notification or link dispatch is distinct from a claim or an ACK.

Run [the acceptance checklist](acceptance.md) for a new deployment. Repository CI runs the default isolated suite. Native Pi and Codex checks can be enabled with explicit executable paths documented in the [contribution guide](../CONTRIBUTING.md).

The Desktop plugin is built from this repository's source. Host-specific integration can change across Codex App versions, so recheck loaded and unloaded delivery after upgrading the App.
