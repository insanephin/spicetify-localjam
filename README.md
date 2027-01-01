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

**Update,** run the same command again. The host and friends should use the same version.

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

If you can't connect, turn on Tailscale on both PCs. The host then uses **Invite with Tailscale**, and the friend uses **Join with Tailscale**.

AAC files (such as `.m4a`) can't be streamed. Only friends who have the same file will hear those songs.

## Connection and privacy

Audio is sent over an encrypted direct connection. Public servers (PeerJS, and STUN servers from Google and Cloudflare) are used only to help the PCs find each other. They can see your IP addresses, but not your track information or audio. Share the invite code only with people you want to listen with.

## Development

Uses Node.js 24. There are no packages to install.

```sh
npm test         # unit tests
npm run build    # creates dist/localjam.js
npm run e2e      # tests the build in headless Chrome (Windows)
```

Pushing a `v*` tag that matches the version in `package.json` makes GitHub Actions publish a release.
