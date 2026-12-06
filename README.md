# Home Camera Hub

A local camera dashboard and recorder for **Ring, Google Nest and Tapo**, built for Apple Silicon Macs. Browse cameras, open live video, play and download recordings, inspect alerts, and manage local storage from one interface.

The dashboard runs on your Mac. Recorded footage stays on your chosen local disk. Ring and Nest authentication, notifications and streaming still use their providers' internet services; Tapo connects over your local network.

## Features

- Camera overview with connection status, battery readings where available, and IP/MAC details for DHCP reservations.
- Live viewing and manual clip recording for configured cameras.
- Ring motion and doorbell notifications can trigger local recordings.
- Nest Device Access integration with OAuth, RTSP/WebRTC selection and Pub/Sub motion/person events.
- Tapo RTSP streaming/recording and ONVIF event and pan/tilt controls for compatible devices.
- A visual history dashboard combining alerts, recording issues and saved video with a horizontal icon timeline.
- Camera/event/date/search filters, video/alert/issue views, linked-alert details, zoomable camera lanes and shareable event links.
- Local video playback, downloads and configurable retention.
- Optional authenticated HTTPS access from other devices on your private network.
- A macOS login service that keeps the server awake while allowing its display to sleep.

Provider support depends on the camera model, account permissions, firmware and available streams. Ring uses an unofficial client; Nest uses Google's Device Access API. Verify live video and actual event recordings on your hardware before relying on coverage.

## Requirements

- An Apple Silicon Mac, logged in and connected to your network. Current Homebrew supports macOS 15 or newer.
- [Homebrew](https://brew.sh/), Node.js **24** (or 22.19+) and FFmpeg/FFprobe.
- Ring credentials and two-factor verification for Ring cameras.
- A dedicated Tapo **Camera Account** for RTSP/ONVIF cameras.
- Google Cloud/Device Access configuration for Nest cameras.

The main recorder currently requires at least one enabled Ring camera to start. `npm run dashboard` provides a library-only preview without opening a Ring connection. A provider-independent startup flow is not implemented yet.

## Install

Install Homebrew first, following its shell setup instructions, then run:

```sh
brew install node@24 ffmpeg
export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:$PATH"
mkdir -p ~/git-repos
cd ~/git-repos
git clone https://github.com/apj72/home-camera-hub.git
cd home-camera-hub
npm ci --ignore-scripts
npm run setup
npm run login
npm run cameras -- --save
```

Enter your Ring password and verification code in your own Terminal. The password is not saved. Camera discovery enables newly found doorbells and leaves other camera types disabled; review your local `config.json`.

Before starting, check that the default ports are available on this Mac. If you maintain a local port registry, check and reserve them there first.

```sh
npm run service -- install
```

Open **http://localhost:8770** on the server Mac. Installation and startup do not open your default browser. Alternatively, `Install.command` and `Login.command` provide Terminal-based setup, and `Start.command` runs the recorder in the foreground.

## Connect cameras

Open **Connections** in the dashboard. Camera names and locations can be edited in each card's settings. Unassigned Nest/Tapo/Ring cards are generic setup placeholders, not detected devices.

### Ring

Sign in and discover cameras using the commands above. Additional Ring cameras can be assigned after configuration in Ring and a recorder restart. Enable the cameras you want to record.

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

Private provider state defaults to `~/Library/Application Support/Ring Local Recorder/` with owner-only permissions. The historical directory name and recording marker remain for compatibility. `RING_RECORDER_STATE_DIR` can choose another private directory. This public repository contains no deployment credentials, real camera IDs, network inventory or personal footage. See [SECURITY.md](SECURITY.md).

## Updating an existing installation

### Update from a transfer ZIP

Download/extract the current transfer ZIP **separately** from your installed folder and double-click **Update.command** in the extracted `home-camera-hub` folder. It updates the existing installation at `~/git-repos/ring-local-recorder` automatically, using the current macOS account's home directory. Node 24/22.19+ and the existing FFmpeg installation must already be available. The updater needs internet access to prepare the locked production dependencies.

The updater:

1. Validates the package/destination and prepares dependencies while the current recorder keeps running.
2. Backs up the previous application and dependencies to `~/Library/Application Support/Home Camera Hub/Backups/` with private permissions.
3. Uses the installed version to stop/remove its existing login service, including older service labels, and waits for the recorder to exit.
4. Takes private snapshots of settings, events, sign-in files and TLS material. Footage stays in its original location and is not duplicated into the backup.
5. Replaces only an explicit list of application files and `node_modules`. It preserves `config.json`, `hub.config.json`, `.cache/`, recordings, logs, the private Library state and the Git repository. No setup, camera discovery or account-login commands are run.
6. Restarts the new service, retaining the prior service's environment settings, and checks the local dashboard/version. If update/startup fails, it restores the old application and prior service. Current provider tokens are kept, including any that legitimately rotated during startup.

Existing Ring, Google and Tapo connections, camera assignments, LAN access code and certificate are retained on the same Mac. Existing OAuth permissions can still expire or be revoked independently of an update. Normal recording retention continues when the service restarts.

For another installation path, run from the extracted update folder:

```sh
./Update.command --target "$HOME/git-repos/home-camera-hub"
```

For a read-only preflight use `./Update.command --check` (add `--target` if needed). Do not replace the installed folder with the extracted folder; let the updater merge the release into it. The updater does not open your default browser.

Each completed backup includes **Restore.command** for manual application rollback. Recovery restores application files/dependencies and the prior service, while keeping current settings, credentials, event history and footage. The private settings snapshots are available separately for deliberate recovery; they are not automatically restored over refreshed tokens. Keep these backups private because they contain connection information.

### Update from Git or migrate manually

For an older pre-GitHub installation, run `npm run service -- uninstall` **using the old checkout first**, then move/copy your ignored `config.json` and `hub.config.json` to the new checkout. Keep its private Library state in place on the same Mac. Existing camera assignments are loaded from your local configuration, so generic placeholders do not replace them. Preserve your recording directory and `.cache/hub-events.json` as well. If `outputDirectory` is relative, copy/move that recording directory into the new checkout or point the local setting to its existing absolute location; otherwise the new checkout will start with an empty video library.

```sh
git pull --ff-only
npm ci --ignore-scripts
npm run service -- install
```

New installations use the generic LaunchAgent label `local.home-camera-hub`. Stop an older service before upgrading to avoid two recorders competing for streams. On another Mac, sign in separately, reconnect Tapo and authorize Google locally. Private state and footage are not included in Git clones or transfer ZIPs.

## Development and verification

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

```sh
npm run service -- status
npm run service -- print
npm run service -- uninstall
```

The service starts when you log into macOS, keeps the server awake and allows display sleep. It does not run before login after a reboot. Removing the service preserves private settings and recordings.
