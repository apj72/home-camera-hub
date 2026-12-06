# Security and privacy

Home Camera Hub is intended for a trusted private network. Keep the management listener on loopback and use the authenticated HTTPS listener for other local devices. Do not publish camera endpoints or forward the ports to the internet.

## Keep private state out of Git

The ignore rules exclude local configurations, environment variables, authentication files, TLS material, recordings, cached footage and events, logs, generated service files and browser artifacts. Persistent settings and media default to a private Library directory outside the checkout. Active connection secrets use the macOS login Keychain. Transfer packages use an explicit source allow-list.

Never force-add deployment files. Ignoring a file does not remove it from existing Git history. This repository starts from a sanitized source snapshot; earlier deployment-specific development history was not imported. Review staged changes before publishing. If you accidentally publish a credential, revoke/rotate it and remove it from history; deleting the visible file alone is insufficient.

The server protects authenticated API/media routes with sessions, Host/Origin validation and CSRF checks. Provider secrets are not returned in ordinary state responses. Loopback clients can manage private configuration and retrieve the LAN access code; any local software able to access the loopback server should be trusted accordingly.

Recordings and cached thumbnails contain personal video. Treat backup/export paths as private. Screenshots of real camera views and diagnostic logs can reveal deployment details even when they contain no passwords.

Saved overview stills are private camera imagery under `.cache/stills/`. They are excluded from Git and transfer packages, served only after authentication, and marked `no-store`. Manual refresh requires CSRF verification and uses the existing camera credentials on the server. Temporary preview video is removed after frame extraction or a failed capture. Browser polling never wakes cameras. Saved stills remain until replaced or the local still cache is removed; recording retention does not delete them.

## Reporting a vulnerability

Do not include real tokens, secrets, private addresses, footage or full provider responses in public issues. Use GitHub private vulnerability reporting if enabled for this repository. If it is unavailable, open an issue requesting a private contact channel without disclosing the exploit or sensitive data.

The installer stages allow-listed code and dependencies, migrates persistent data out of the old checkout and verifies the new service before archiving the old installation. Private recovery backups can include legacy plaintext authentication files and TLS snapshots; protect them as carefully as the live private state. Recovery retains tokens rotated during a failed new startup. Active Ring, Nest, Tapo and LAN credentials live in the login Keychain, in one application-specific generic-password item. The native helper queries only that service/account and uses normal Keychain application access controls. It does not enumerate or access browser/other-app Keychain items. It receives secrets through a pipe and returns them only to the server process. TLS private keys remain owner-readable files in Application Support. Normal configuration, camera names/IPs and media are not put in Keychain; they remain private persistent files. Keychain data is not a cross-Mac backup.

Optional iPhone setup creates a local certificate authority in the private network directory. Its private key stays on the server; the authenticated trust-profile download contains only the public root certificate. Compare the fingerprint on the server before trusting it on a device. Treat the CA key and backups as credentials: a device that installs and enables this root will trust certificates it signs. Preparation requires loopback management and CSRF verification. The application does not install a service worker or cache camera data for offline use. Only the three explicitly named, source-generated app icons are exempt from the public repository’s image-file exclusion.

The authenticated Mac installer download is built on the actual server from public certificates and an allow-listed private HTTPS address. It never exports CA/server private keys or access codes. Its command validates the bundled fingerprint, root/leaf certificates and actual HTTPS connection without bypassing TLS before any trust change. It uses macOS user trust with an SSL hostname constraint, skips an already trusted hub, and never changes system/admin trust or browser profiles. macOS authorization is handled by the native `security` tool. Generated bundles identify the deployment and must not be committed. Tests run real certificate/network checks but mock all Keychain/trust mutations.
