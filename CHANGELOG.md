# Changelog

## Unreleased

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
