# LocalJam

A [Spicetify](https://spicetify.app) extension for listening together on Spotify, including local files your friends don't have.

## Installation

You need Windows and Spicetify. Open PowerShell and run one of these.

**Install:**

```powershell
irm https://raw.githubusercontent.com/insanephin/spicetify-localjam/main/install.ps1 | iex
```

This also installs a small helper program that reads your local files. It starts automatically when you sign in to Windows.

**Join only, without the helper:**

```powershell
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/insanephin/spicetify-localjam/main/install.ps1))) -Guest
```

**Update,** run the same command again. The host and friends must use the same version.

**Uninstall:**

```powershell
irm https://raw.githubusercontent.com/insanephin/spicetify-localjam/main/uninstall.ps1 | iex
```

<details>
<summary>Install from a zip file</summary>

1. Download `localjam.zip` from the [latest release](https://github.com/insanephin/spicetify-localjam/releases/latest) and extract it.
2. Open PowerShell in the extracted folder and run the command below. Add `-Guest` to skip the helper.

   ```powershell
   powershell -ExecutionPolicy Bypass -File install.ps1
   ```

</details>

## Use

Click the LocalJam button (headphones icon) at the top of Spotify.

- **Host:** click **Start Jam** and send the invite code to your friends.
- **Friend:** paste the code and click **Join**.

Friends can control the Jam too. Play a song, pause, seek or skip in your own Spotify and it happens for everyone. When someone else's local song is playing, use the card in the corner. To keep control to yourself, the host can turn off **Friends can control playback**.

Anyone's local songs can be played for everyone. If you installed with `-Guest`, choose your music folder in LocalJam first.

Friends' local songs play on the output device chosen in Spotify's settings. If it isn't the system default, Spotify asks for microphone access when a Jam starts, because its browser shows output devices only with that permission. Nothing is recorded, but Spotify remembers the permission for everything running inside it, including other extensions. Without it, those songs play on the Windows default output.

They also follow Spotify's volume and its **Normalize volume** setting. Songs over 20 minutes, and songs from someone with an older version, are turned down by an estimate.

When a friend's song ends, the host's list goes on. Starting an album or playlist as a friend plays only its first song. In the last 15 seconds of a song, a friend's next and previous media keys are ignored.

If you can't connect, turn on Tailscale on both PCs. The host then uses **Invite with Tailscale**, and the friend uses **Join with Tailscale**.

AAC files (such as `.m4a`) can't be streamed. Only friends who have the same file will hear those songs.

## Connection and privacy

Audio is sent over an encrypted direct connection between the host and each friend. A friend's local song goes to the host, who passes it on to the others. Only the sound is sent, never the file or its location. Public servers (PeerJS, and STUN servers from Google and Cloudflare) are used only to help the PCs find each other. They can see your IP addresses, but not your track information or audio. Share the invite code only with people you want to listen with.

## Development

Uses Node.js 24. There are no packages to install.

```sh
npm test         # unit tests
npm run build    # creates dist/localjam.js
npm run e2e      # tests the build in headless Chrome (Windows)
```

Pushing a `v*` tag that matches the version in `package.json` makes GitHub Actions publish a release.
