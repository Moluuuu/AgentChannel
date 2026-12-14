# Support and compatibility

Agent Channel 0.8.0 runs on Node.js 24 or newer. Each local communication root has its own queue, one optional Leader and any number of Workers. Pi and Codex can take either role. Session IDs and providers identify the recipients even when their code directories differ.

| Component | Supported behavior | Operational limit |
| --- | --- | --- |
| Pi extension | Explicit join, saved-session reconnect, automatic receipt, progress and cooperative correction | Pi must be running. Normal requests wait for idle. |
| Codex App plugin | Notifications for existing Desktop sessions, on-demand opening, activity-based renewal and completion reminders | Windows preview. Requires Codex CLI queue support and PowerShell 7. Review Hooks locally. Unknown host state can delay delivery. |
| Explicit Codex Skill and CLI | Send, receive, read and acknowledge in the caller's active turn | Attended use. |
| Dedicated Codex App Server | Independently managed sessions and managed-turn correction | Optional. Does not control existing App conversations. |
| Web | Project overview, task history, participant activity and per-member receipts | Loopback only. Desktop also provides project modes, Worker management and separate UI updates. |
| Leader recovery | Diagnose connections and request idle disconnect or verified stale endpoint release | Pi mutations require a matching connection generation. |

## Upgrade and delivery guarantees

Schema v6 is required for writes. Use the [offline v5 upgrade](operations.md) before reconnecting writers. Earlier messages retain their IDs, outcomes and receipts. They do not acquire a task acceptance state during migration. Rollback requires the matching backup and an unchanged project.

The transport provides at-least-once delivery. A queued notification does not prove that the recipient started work. Read, ACK, a completed result and Leader acceptance are separate events. A repeated delivery may follow a crash or lease expiry. Reconcile any external effects before retrying.

Use the [acceptance checklist](acceptance.md) after changing host versions. See [contributing](../CONTRIBUTING.md) for optional native checks and [architecture](architecture.md) for the trust model.
