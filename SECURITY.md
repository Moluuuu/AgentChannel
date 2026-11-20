# Security Policy

## Scope

Agent Channel is currently a local, single-user collaboration tool. It does not provide authentication or authorization between operating-system users. Anyone who can access a project directory or its local observation page can access the channel data available there.

Do not send secrets, credentials, cookies, private keys, or real `.env` values through the channel. Keep `.agent-channel/` out of version control; a managed Codex home may contain authentication state.

The observation server must remain bound to loopback. Do not expose it on a LAN or the public internet without a separately reviewed authentication and authorization design.

## Reporting a vulnerability

Until a private security contact is configured for the public repository, do not include credentials or sensitive project data in issue reports. Report only a minimal reproduction and the affected version. The maintainer should add a private contact before declaring a stable release or inviting vulnerability reports.
