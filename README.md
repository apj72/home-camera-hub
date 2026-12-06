# Home Camera Hub

A local camera dashboard and recorder for **Ring, Google Nest and Tapo**, built for Apple Silicon Macs. Browse cameras, open live video, play and download recordings, inspect alerts, and manage local storage from one interface.

The dashboard runs on your Mac. Recorded footage stays on your chosen local disk. Ring and Nest authentication, notifications and streaming still use their providers' internet services; Tapo connects over your local network.

[Download the Apple Silicon installer from GitHub Releases](https://github.com/apj72/home-camera-hub/releases/latest)

## Features

- Camera overview with connection status, battery readings where available, and IP/MAC details for DHCP reservations.
- Live viewing and manual clip recording for configured cameras.
- Ring motion and doorbell notifications can trigger local recordings.
- Nest Device Access integration with OAuth, RTSP/WebRTC selection and Pub/Sub motion/person events.
- Tapo RTSP streaming/recording and ONVIF event and pan/tilt controls for compatible devices.
- A visual history dashboard combining alerts, recording issues and saved video with a horizontal icon timeline.
- Camera/event/date/search filters, video/alert/issue views, linked-alert details, zoomable camera lanes and shareable event links.
- Local video playback, downloads and configurable retention.
- Optional automatic AI observations for saved stills and new Ring, Nest and Tapo recordings, with searchable descriptions and object tags.
- Optional authenticated HTTPS access from other devices on your private network.
- A macOS login service that keeps the server awake while allowing its display to sleep.
- A consistent application folder, private persistent data outside the code, and Ring/Nest/Tapo connection credentials in the macOS login Keychain.

Provider support depends on the camera model, account permissions, firmware and available streams. Ring uses an unofficial client; Nest uses Google's Device Access API. Verify live video and actual event recordings on your hardware before relying on coverage.

## Requirements

- An Apple Silicon Mac (M1 or newer), running **macOS 13.5 or newer**, logged in and connected to your network.
- The complete **home-camera-hub-mac.zip** transfer installer. It includes Node, FFmpeg/FFprobe, production dependencies and a precompiled Keychain helper. **No Homebrew, npm, Git, Xcode or Command Line Tools are needed on the server iMac.**
- Enough free disk space for the application, private update backups and recordings. The ZIP is approximately 91 MB; the installed application is larger once extracted.
- Ring credentials and two-factor verification for Ring cameras.
- A dedicated Tapo **Camera Account** for RTSP/ONVIF cameras.
- Google Cloud/Device Access configuration for Nest cameras.

The main recorder currently requires at least one enabled Ring camera to start. `npm run dashboard` provides a library-only preview without opening a Ring connection. A provider-independent startup flow is not implemented yet.

## Install

Download the **home-camera-hub-mac.zip** asset under [GitHub Releases](https://github.com/apj72/home-camera-hub/releases/latest). The release page also provides a SHA-256 checksum. GitHub's **Source code** archives are for development and omit the bundled runtime.

For an existing server, extract the ZIP **separately**, for example in Downloads, and double-click **Install.command**. **Update.command** uses the same installer. It detects the old `~/git-repos/ring-local-recorder` installation and migrates it to `~/git-repos/home-camera-hub`, preserving camera connections and data. Keep the existing installation in place so the installer can find it.

The installer prints the release source/version, detected installation, new destination and currently running dashboard version. It validates the bundled runtime and dependencies and prepares the precompiled Keychain helper before stopping the old recorder. Approve macOS Keychain access if requested. Success is reported only after the new service answers with the expected version. Existing connections, settings, certificates and recordings are retained; there is no need to sign in again.

For a **new server**:

1. Copy the complete ZIP to the iMac and extract it in Downloads. Keep the extracted folder together.
2. Double-click **Install.command**. It installs application files at `~/git-repos/home-camera-hub` and persistent data outside that folder.
3. Double-click **Login.command** in the installed application folder. It signs into Ring, discovers cameras and starts the background service.
4. Enter your Ring password and verification code in the Terminal window. The password is not saved; connection tokens are stored in the login Keychain.

Camera discovery enables newly found doorbells and leaves other types disabled; assign/enable them in Connections as appropriate. Login/Start/Restart/Stop commands from a downloaded release redirect to the installed folder after installation, so they cannot register another copy in Downloads.

macOS may request Keychain access or permission to run downloaded commands. Review the installer and use **System Settings → Privacy & Security → Open Anyway** if macOS blocks it. The package is not notarized; the installer does not bypass macOS security settings or open your browser.

Open **http://localhost:8770** on the server Mac. Its footer shows the running version. Before starting, check that the default ports are available on this Mac; use your local port registry if you maintain one. Installation does not open a browser.

## Connect cameras

Open **Connections** in the dashboard. Camera names and locations can be edited in each card's settings. Unassigned Nest/Tapo/Ring cards are generic setup placeholders, not detected devices.

### Ring

On a new server, double-click **Login.command** to sign in and discover cameras. Additional Ring cameras can be assigned after configuration in Ring and a recorder restart. Enable the cameras you want to record.

### Tapo

In the Tapo app, create a dedicated account under **Device Settings → Advanced Settings → Camera Account**. In the hub, enter the camera's private IPv4 address, Camera Account username/password and ONVIF port (usually `2020`), then choose **Test & connect Tapo**.

The Camera Account is separate from your TP-Link account. Live View is converted on the Mac to H.264 video and AAC audio for browser playback. Recordings retain the camera's source video codec, so H.265 clip playback depends on browser support. Motion and pan/tilt availability depend on ONVIF support and device configuration.

### Google Nest

Use the same consumer Google account that owns your cameras.

1. Register in the [Device Access Console](https://console.nest.google.com/device-access). Google charges a one-time US$5 registration fee.
2. Create a Google Cloud project and enable **Smart Device Management API** and **Cloud Pub/Sub API**.
3. Configure an External OAuth consent app. Add your account under **Google Auth Platform → Audience → Test users** while the app is in Testing. Add these scopes:

   ```text
   https://www.googleapis.com/auth/sdm.service
   https://www.googleapis.com/auth/pubsub
   ```

4. Create a **Web application** OAuth client. Add this exact authorized redirect URI:

   ```text
   http://localhost:8770/api/nest/callback
   ```

5. Add that OAuth Client ID to your **Device Access project**, and enter the same ID and its Client secret in the hub. The Device Access Project ID is a UUID, different from the Cloud project ID.
6. Save settings and click **Authorize with Google** from a browser on the server Mac. Google handles account selection; the hub omits `login_hint` to avoid duplicate-parameter errors. Complete consent, discover devices and assign them to camera cards.
7. For automatic recording, create a Pub/Sub **topic in your own Cloud project** and a **pull subscription**. Give `group:sdm-publisher@googlegroups.com` the `roles/pubsub.publisher` role on the topic. Set the topic in Device Access and enter the pull subscription in the hub:

   ```text
   projects/YOUR-CLOUD-PROJECT/subscriptions/YOUR-SUBSCRIPTION
   ```

Google-hosted topics under `projects/sdm-prod/…` no longer deliver events after 30 November 2026. See [Google's event setup instructions](https://developers.google.com/nest/device-access/subscribe-to-events). Pub/Sub requires Google Cloud configuration/billing and can incur usage charges beyond free allowances. The hub stores videos locally rather than sending them to Pub/Sub.

External OAuth apps in Testing can have seven-day refresh-token expiry. Configure the OAuth publishing status for ongoing personal use; [Google's authorization guide](https://developers.google.com/nest/device-access/authorize) explains personal-use verification and consent warnings.

The Nest app retires on 25 January 2027. Migrated legacy cameras use WebRTC; unmigrated legacy cameras use RTSP. The hub selects the protocol reported by the API. Motion/person events remain the recording triggers; migrated devices no longer support event image generation or sound events. See [Google's release notes](https://developers.google.com/nest/device-access/release-notes).

## Network access

| Purpose | Default address |
| --- | --- |
| Local management and Google callback | `http://localhost:8770` |
| Optional private-network dashboard | `https://SERVER-IP:8769` |

On the server Mac, choose **Network access → Enable local network access**. Use the displayed server address and access code from your other devices. A local self-signed certificate can produce a browser certificate warning; the Network access page displays the certificate fingerprint and provides the public certificate.

LAN requests require an access-code session. The access code and its management controls are available only through a loopback connection on the server. The server checks peers, Host, Origin and CSRF tokens. This app is designed for a trusted private network: do not expose it through router port forwarding or public hosting.

### Automatic certificate setup on a viewing Mac

1. Update the server using `Update.command`. On the server Mac, open **http://localhost:8770 → Network access**, and enable network access.
2. Choose **Create Mac certificate installer**. This prepares the hub’s trusted root and replacement server certificate if needed, then downloads **Camera-Hub-Mac-Setup.zip**. If trusted access is already prepared, choose **Download Mac certificate installer** instead. Creating the bundle does not change any Mac’s Keychain.
3. Copy the ZIP to the Mac you use to view the hub. Extract it and double-click **Trust Camera Hub.command** inside **Camera Hub Mac Setup**. Keep the complete folder together. No Node.js, Homebrew or camera-server installation is needed on this Mac.
4. Approve macOS certificate authorization if asked. The installer verifies the root fingerprint, certificate chain and actual HTTPS connection before adding trust, limits SSL trust to the bundled hub hostname for the current Mac account, and checks macOS verification afterwards. It skips changes if the hub is already trusted.
5. Quit and reopen your browser, then visit the address printed by the installer. It does not open or modify any browser.

The generated ZIP contains only public certificates, the local hub address, fingerprint, instructions and the standalone command. Compare its fingerprint with the server’s Network access page. It contains no passwords, provider tokens or private keys. Existing browsers may need to trust the replacement certificate after the first preparation. The bundle is specific to your server and stays out of public Git.

For a read-only check, run `/bin/bash './Trust Camera Hub.command' --check` from the extracted folder. To undo user trust, run `/bin/bash './Trust Camera Hub.command' --remove`; this removes user trust settings for that root, including any other user trust settings for the same root, and leaves its public certificate in Keychain. Profile-managed or administrator trust is not removed. If macOS blocks the downloaded command, review it and use **System Settings → Privacy & Security → Open Anyway** for this installer. [Apple’s guidance](https://support.apple.com/en-us/102445). Do not disable Gatekeeper globally.

### iPhone Home Screen app

Camera Hub can open as a standalone Home Screen web app, with the same connected cameras, live views, history, event details and recordings. The server Mac must be awake and the iPhone connected to the home network. It needs no App Store or Apple developer account. Background push notifications and access over mobile data are not included.

1. Update the server using `Update.command`. On that Mac, open **http://localhost:8770 → Network access**, enable network access, and choose **Prepare iPhone access**. This optional step creates a private local certificate authority and replaces the server’s HTTPS certificate. Other browsers may require renewed certificate trust. It preserves camera sign-ins, the access code and recordings.
2. On the iPhone, open the displayed **https://SERVER-IP:8769** address in **Safari**. Check the certificate details against the server Mac before proceeding through the initial warning, then enter the access code.
3. Open **Network access** and choose **Download iPhone trust profile**. Alternatively, download it on the server Mac and AirDrop it to the iPhone before the first Safari visit. Install **Home Camera Hub** under **Settings → General → VPN & Device Management**. The profile contains only the public root certificate; compare its SHA-256 fingerprint with the one on the server Mac.
4. In **Settings → General → About → Certificate Trust Settings**, enable full trust for **Home Camera Hub Local CA**. Reopen the HTTPS address in Safari and confirm that there is no certificate warning.
5. Use **Share → Add to Home Screen**, enable **Open as Web App** if offered, then tap **Add**. Launch **Camera Hub** and enter the access code if asked. Sessions expire after 12 hours or a hub restart.

Apple documents [Home Screen web apps](https://support.apple.com/en-lamr/guide/iphone/iphea86e5236/ios) and [manually enabling certificate trust](https://support.apple.com/en-ie/102390). Trust setup is required because a Safari certificate exception may not carry over to a standalone web app or WebRTC.

The root private key remains owner-readable in the hub’s private `network` directory. The downloaded profile contains no private keys, access codes or camera credentials. Trust profiles require a signed-in session; creation is restricted to the server’s loopback management connection. Existing installations retain their original certificate until the optional setup is selected. On startup, server certificates approaching expiry or missing a current address are regenerated using the same root, so the iPhone trust does not need to be reinstalled. Reserve the server Mac’s IP address in your router to keep its app URL stable. No service worker or offline footage cache is installed.

## Recording behavior

For a short version check, open **http://localhost:8770/api/version** on the server Mac. It returns only `{"version":"…"}`. The state endpoint also supports comma-separated top-level fields, for example `/api/state?fields=version` or `/api/state?fields=version,recorderAttached`. Unknown, empty or repeated `fields` parameters return an error. Both endpoints require the normal dashboard session; visit the dashboard first to sign in. Other devices use the hub’s authenticated HTTPS address. Version/basic status requests do not scan footage or contact cameras.

Overview cards show a locally saved still, its capture time and a **Refresh still** button. **Refresh all stills** captures connected, enabled cameras sequentially. On the first startup after an update, each available camera without a saved still gets one initial capture; saved images are reused across restarts. Opening or polling the dashboard does not capture new images. Ring and Nest captures briefly use their existing live-stream adapters; Tapo uses its RTSP stream. Battery cameras may wake for a requested or initial capture.

Stills use an approximately two-second temporary stream capture and a JPEG frame saved under the private `.cache/stills/` directory. The temporary video is deleted and is never added to recordings or timeline events. Stills share the recorder’s per-camera reservation and cannot interrupt an active recording or live view. A failed refresh keeps the previous image and timestamp with an error message. Unassigned, disabled, offline or unavailable cameras retain their placeholder/latest-recording preview until capture is possible. Reassigning a card to a different camera hides the previous camera’s still. Still media and refresh endpoints require the same session and CSRF protections as video. The source ZIP and updater exclude/preserve local stills respectively.

Default settings in `config.example.json` are 30-second clips, a 30-second automatic-recording cooldown and 14-day retention. Manual recording bypasses the automatic cooldown. Recordings start after an alert reaches the server and a live stream connects; there is no pre-event buffer, and short events can be missed. Live streams consume camera battery.

Clips are written beneath `recordings/` with JSON metadata containing timestamps, camera identity, trigger, duration and codecs. Retention deletes completed application-owned clip/metadata pairs; associated thumbnails are removed when clips expire. Event history is stored locally and bounded. It is not an import of the providers' full cloud histories.

## Automatic local AI recognition

1. On the server Mac, open **http://localhost:8770/#ai** and choose **Enable automatic recognition**.
2. Leave the hub running while it downloads and verifies Ollama and Qwen3-VL 4B. The AI page shows progress, and you can close the browser during setup. Setup needs internet access, about 3.5 GB of downloads and at least 6 GB of free space. AI requires Apple Silicon and [macOS 14 or newer](https://docs.ollama.com/macos). The base recorder supports macOS 13.5.
3. After **Automatic recognition on** appears, record a short clip or refresh a saved still. Watch the queue on the AI page, then open the observation or its linked video.

Once enabled, the hub analyses saved stills and samples new recordings in the background. It shows observations on camera cards, in the selected timeline event and on the AI page. Search history for terms such as `person`, `vehicle` or `parcel`. It works with saved video from Ring, Nest and Tapo, including manual clips. The model runs locally and camera frames stay on the Mac. The hub prioritizes recording and live view, and uses existing footage so recognition does not wake battery cameras.

Recognition includes existing saved stills and clips captured after first enablement. Alerts without linked video stay visible in History. AI samples a few frames per clip and can miss or mislabel objects, especially at night or in poor visibility. Use the linked video to review a result.

Use **Retry setup / failed analyses** if a download or analysis fails. **Pause recognition** stops the local AI process and **Remove AI downloads** frees the model and runtime storage. Saved observations are kept while their source remains available, subject to the private history limit. AI settings and downloads persist across hub updates. Only the server's localhost dashboard can manage AI. Authenticated viewers on the home network can read observations.

See [the AI design notes](https://github.com/apj72/home-camera-hub/blob/main/future_design.md) for implementation details and open work.

## History dashboard

Open **History** in the sidebar, or visit **http://localhost:8770/#timeline** on the server Mac. From another machine use the authenticated HTTPS server address followed by `/#timeline`.

History opens with a **horizontal time rail across the top of the page**. Each camera has its own lane, with motion, person, doorbell, video and issue icons positioned by timestamp. Click an icon to inspect the selected moment below the rail, including its camera, location, exact time, alert details and available recording.

- Start with a six-hour view around recent activity, or switch to the full range, one hour or 15 minutes.
- Use Earlier/Later or drag the rail to move through time when zoomed in. Clock ticks show readable time intervals.
- Dense events group spatially rather than hiding or overlapping. Click a group to choose each individual event, or zoom in to separate its icons. Recording issues take priority in unselected groups.
- The event inspector provides a large video preview, Play, Download and Copy event link controls. Previous/Next event and keyboard Left/Right navigation move between moments.
- Filter by today, the last 7/30 days, a chosen date or all retained history; use More filters for event type, search and video/alert/issue views.
- Summary totals are compact beneath the rail. There is no long vertical event list to scroll through.
- The rail includes every matching event, including ones beyond the first detail-response page. Details load on selection; expired or unrecorded alerts remain visible without a fabricated video link.

New Ring, Nest and Tapo event recordings store the triggering source reference in local metadata. The history joins an alert to a recording only when those source references and camera identities match. Older records without references remain separate; the app does not guess a match from timestamps. Notifications with no recording remain visible after a cooldown, pause, failure or clip expiration. Issue messages describe capture failures; provider payloads and filesystem paths are not included in history responses.

This is the hub's own received/saved history. It does not import historical recordings from Ring, Google Home or Tapo cloud libraries. The event log retains up to 1,500 entries; clip retention is configured separately.

## Private files

Deployment files are deliberately excluded from Git and transfer packages:

- `config.json`, `hub.config.json`, environment files and local deployment notes.
- Recordings, cached thumbnails/streams, event history, logs and browser test artifacts.
- Provider tokens, OAuth secrets, camera passwords, LAN access codes and TLS keys/certificates.
- Generated archives, dependencies and macOS service files.

The active storage layout is:

| Content | Location |
| --- | --- |
| Application code | `~/git-repos/home-camera-hub` |
| Camera settings, assignments, event history, stills, logs and TLS files | `~/Library/Application Support/Home Camera Hub/` |
| Recordings originally inside the old app folder | `~/Library/Application Support/Home Camera Hub/recordings/` |
| Ring token, Google OAuth tokens/client secret, Tapo credentials and LAN access code | Login Keychain, **Home Camera Hub connections** |
| Migration/recovery backups | `~/Library/Application Support/Home Camera Hub/Backups/` |

External/custom recording paths are retained. TLS private keys remain owner-readable files in the private `network` directory. The historical recording metadata marker remains for compatibility. `RING_RECORDER_STATE_DIR` can select another runtime data directory for advanced configurations. Tests use isolated file storage; production setup enables Keychain storage explicitly.

The Keychain entry is local to the macOS account and is accessed only through a private, signed helper. Credentials sent to/from the Keychain helper travel over stdin/stdout pipes, never its process arguments or shell commands. Ring and hub credential writes are serialized to preserve independently rotating tokens. If Keychain access is denied or the entry disappears, the app reports an error; it does not silently create empty credentials or ask you to overwrite them. A new app installation can reuse an existing Keychain entry and Application Support settings without new camera authorization. Those locations must still exist; the source ZIP contains neither.

## Updating or migrating an existing installation

1. Extract the current transfer ZIP outside the installed application directory.
2. Double-click **Install.command** or **Update.command** in the extracted release.
3. Confirm the printed paths and approve macOS Keychain authorization if requested.
4. Wait for **Migration complete — verified running …**, then reload the dashboard. Its footer and `/api/version` show the running version.

The installer stages dependencies, stops the previous service using its existing label, migrates persistent settings/data and verifies Keychain storage. It starts the updated service from the new folder and checks its version. Only after a successful check does it archive the previous application/private state in an owner-only backup. Recordings use a filesystem move on the same disk. A recognized hub folder already at the destination is archived intact rather than merged; a second registered copy of the same hub is stopped and its service settings are kept for recovery. Unrelated destination folders or conflicting recording folders are refused.

On failure, it restores the old folder/service and recording paths. Any tokens rotated by a partially started new service are retained during recovery. The private backup includes **Restore Migration.command** for manual recovery; unlock the login Keychain first. Restoring the same migration twice makes no further changes. Backups contain legacy configuration and credentials and must be protected as private data.

Subsequent updates use `home-camera-hub` and reuse the same persistent settings and Keychain connections. The installed app does not fetch source updates automatically: run the installer from each new transfer ZIP. Git clones are suitable for development; use the installer to migrate an older server instead of manually copying its ignored files.

For a read-only report, run from the extracted release:

```sh
./Install.command --check
```

To select explicit existing/destination folders:

```sh
./Install.command --from "$HOME/git-repos/ring-local-recorder" --target "$HOME/git-repos/home-camera-hub"
```

Keychain entries are not automatically transferred to another Mac. A separate Mac needs its own credentials or an explicitly arranged private migration. This public repository contains no deployment credentials, real camera IDs, network inventory or personal footage. See [SECURITY.md](SECURITY.md).

## Development and verification

Development tools are needed only to change the source or build a new transfer ZIP. On the development Mac, install Node 24 (or 22.19+), FFmpeg/FFprobe and Apple Command Line Tools, then run `npm ci`. Building the complete package requires an Apple Silicon development Mac and an internet connection for pinned runtime sources and dependencies. The first build compiles static FFmpeg/x264; subsequent builds reuse the ignored local build cache.

`npm run package` creates `dist/home-camera-hub-mac.zip` with the complete runtime. Official Node and media source downloads have pinned SHA-256 checksums in `scripts/runtime-sources.json`. The package includes FFmpeg/x264 corresponding source archives, build instructions and third-party licenses in `runtime/sources` and `runtime/licenses`. These generated assets stay out of Git. GitHub's automatically generated source ZIP is a development checkout and does not include the runtime.


```sh
npm test
npm run test:ui
npm run check:public
npm run demo
npm run dashboard
npm run package
```

`npm test` covers recording concurrency, retention, private files, provider adapters, OAuth, network authentication and media access. FFmpeg is required for integration tests. The demo generates synthetic clips only. The preview server and full recorder share the management port, so use one at a time. Port `0` is used for isolated server tests.

Browser checks use Google Chrome with a disposable isolated profile and a temporary backend on OS-assigned test ports. All camera names, alerts and videos are synthetic; provider credentials are not required. Set `RING_QA_LAN=1 npm run test:ui` to also check authenticated HTTPS history and playback through a private network interface. Screenshots stay under ignored `test-results/`.

`npm run check:public` checks tracked file paths and recognizable credentials before publication. Run it after staging changes, and also review the diff: automated pattern checks cannot identify every possible secret. Tests and the transfer package do not include private deployment notes or footage.

## Service commands

On the iMac, double-click **Restart.command** to start/restart the background server, **Stop.command** to stop it, or **Check Installation.command** for a read-only version/path report. Use the newest extracted release for a pre-installation check. Running Install from the already installed copy does not fetch updates; use the next complete transfer ZIP.

For developers using a source checkout:

```sh
npm run service -- status
npm run service -- print
npm run service -- uninstall
```

The service starts when you log into macOS, keeps the server awake and allows display sleep. It does not run before login after a reboot. Removing the service preserves private settings and recordings.
