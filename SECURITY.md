# Security and privacy

Home Camera Hub is intended for a trusted private network. Keep the management listener on loopback and use the authenticated HTTPS listener for other local devices. Do not publish camera endpoints or forward the ports to the internet.

## Keep private state out of Git

The ignore rules exclude local configurations, environment variables, authentication files, TLS material, recordings, cached footage and events, logs, generated service files and browser artifacts. Provider state defaults to a private Library directory outside the checkout. Transfer packages use an explicit source allow-list.

Never force-add deployment files. Ignoring a file does not remove it from existing Git history. This repository starts from a sanitized source snapshot; earlier deployment-specific development history was not imported. Review staged changes before publishing. If you accidentally publish a credential, revoke/rotate it and remove it from history; deleting the visible file alone is insufficient.

The server protects authenticated API/media routes with sessions, Host/Origin validation and CSRF checks. Provider secrets are not returned in ordinary state responses. Loopback clients can manage private configuration and retrieve the LAN access code; any local software able to access the loopback server should be trusted accordingly.

Recordings and cached thumbnails contain personal video. Treat backup/export paths as private. Screenshots of real camera views and diagnostic logs can reveal deployment details even when they contain no passwords.

Saved overview stills are private camera imagery under `.cache/stills/`. They are excluded from Git and transfer packages, served only after authentication, and marked `no-store`. Manual refresh requires CSRF verification and uses the existing camera credentials on the server. Temporary preview video is removed after frame extraction or a failed capture. Browser polling never wakes cameras. Saved stills remain until replaced or the local still cache is removed; recording retention does not delete them.

## Reporting a vulnerability

Do not include real tokens, secrets, private addresses, footage or full provider responses in public issues. Use GitHub private vulnerability reporting if enabled for this repository. If it is unavailable, open an issue requesting a private contact channel without disclosing the exploit or sensitive data.

The transfer-ZIP updater uses private local backups outside the checkout. Those backups include provider authentication and TLS snapshots; protect them as carefully as the live private state. It copies only allow-listed application files into the installation and never replaces its root configuration, footage, event cache or current provider tokens.

Optional iPhone setup creates a local certificate authority in the private network directory. Its private key stays on the server; the authenticated trust-profile download contains only the public root certificate. Compare the fingerprint on the server before trusting it on a device. Treat the CA key and backups as credentials: a device that installs and enables this root will trust certificates it signs. Preparation requires loopback management and CSRF verification. The application does not install a service worker or cache camera data for offline use. Only the three explicitly named, source-generated app icons are exempt from the public repository’s image-file exclusion.

The authenticated Mac installer download is built on the actual server from public certificates and an allow-listed private HTTPS address. It never exports CA/server private keys or access codes. Its command validates the bundled fingerprint, root/leaf certificates and actual HTTPS connection without bypassing TLS before any trust change. It uses macOS user trust with an SSL hostname constraint, skips an already trusted hub, and never changes system/admin trust or browser profiles. macOS authorization is handled by the native `security` tool. Generated bundles identify the deployment and must not be committed. Tests run real certificate/network checks but mock all Keychain/trust mutations.
