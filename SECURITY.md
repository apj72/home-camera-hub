# Security and privacy

Home Camera Hub is intended for a trusted private network. Keep the management listener on loopback and use the authenticated HTTPS listener for other local devices. Do not publish camera endpoints or forward the ports to the internet.

## Keep private state out of Git

The ignore rules exclude local configurations, environment variables, authentication files, TLS material, recordings, cached footage and events, logs, generated service files and browser artifacts. Provider state defaults to a private Library directory outside the checkout. Transfer packages use an explicit source allow-list.

Never force-add deployment files. Ignoring a file does not remove it from existing Git history. This repository starts from a sanitized source snapshot; earlier deployment-specific development history was not imported. Review staged changes before publishing. If you accidentally publish a credential, revoke/rotate it and remove it from history; deleting the visible file alone is insufficient.

The server protects authenticated API/media routes with sessions, Host/Origin validation and CSRF checks. Provider secrets are not returned in ordinary state responses. Loopback clients can manage private configuration and retrieve the LAN access code; any local software able to access the loopback server should be trusted accordingly.

Recordings and cached thumbnails contain personal video. Treat backup/export paths as private. Screenshots of real camera views and diagnostic logs can reveal deployment details even when they contain no passwords.

## Reporting a vulnerability

Do not include real tokens, secrets, private addresses, footage or full provider responses in public issues. Use GitHub private vulnerability reporting if enabled for this repository. If it is unavailable, open an issue requesting a private contact channel without disclosing the exploit or sensitive data.

The transfer-ZIP updater uses private local backups outside the checkout. Those backups include provider authentication and TLS snapshots; protect them as carefully as the live private state. It copies only allow-listed application files into the installation and never replaces its root configuration, footage, event cache or current provider tokens.
