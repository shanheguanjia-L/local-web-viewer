# Local Web Viewer

Preview an HTML report, interactive lesson or saved web page in an Obsidian tab. Save a change in your editor and the preview refreshes in place. You can keep a note open beside it.

[繁體中文說明](./README.zh-TW.md) · **Obsidian desktop 1.15.1+** · [MIT](./LICENSE)

![An Obsidian tab showing the sample Mistwood loop elevation chart with a unit switch](./assets/preview.png)

**Open only files you trust.** Pages can run JavaScript. Keep each page and its assets together in a dedicated folder, away from sensitive files. The preview limits some browser features but cannot guarantee isolation from the network.

## Install and try it

1. Download `main.js`, `manifest.json` and `styles.css` from the same [GitHub release](https://github.com/shanheguanjia-L/local-web-viewer/releases). Place them directly in `<vault>/.obsidian/plugins/local-web-viewer/`. If your vault uses a custom configuration folder, substitute it for `.obsidian`.
2. In **Settings → Community plugins**, enable community plugins if needed, refresh the installed list and enable **Local Web Viewer**. Disable other plugins that claim the same file extensions if registration fails.
3. Copy [Trail.html](./examples/Trail.html) and [trail.css](./examples/trail.css) into a new folder in your vault. Open `Trail.html` from the file explorer. Use the **m → ft** button to change the chart label, then edit the heading in an external editor and save. The example uses fictional data and needs no online assets.

## Using the viewer

- Open a `.html`, `.htm` or `.xhtml` file. Changes to the open file or supported resources in its folder or subfolders trigger a refresh when Obsidian reports the change. Refreshing can reset unsaved form input.
- Use **Refresh** in the tab header to reload. A page that was open during an unexpected shutdown, or that triggered a protective stop, may stay paused until you explicitly refresh it.
- **Open in browser** hands the file to your system's default handler, outside the preview restrictions. Use this only with trusted files. The command palette also has **Open current page in browser**.
- The interface follows Obsidian's language. Chinese locales use Traditional Chinese. Other locales use English. The listing name remains *Local Web Viewer*.

## Privacy and permissions

**Network.** No plugin account, subscription, analytics or external service is required. A local HTTP server listens on `127.0.0.1` on a random port and issues each preview a separate temporary hostname. It serves supported HTML, CSS, JavaScript, JSON, images and fonts in that folder tree. Markdown notes and hidden paths are excluded. Opening a page at the vault root gives it a much wider scope. Use a separate folder and avoid symbolic links.

- **Confirm external links** is on by default. Check the full URL before opening a browser or email link. With confirmation off, a click anywhere in the page may allow a script to open a URL that carries page data.
- **Allow external resources** is off by default. Turning it on lets pages load remote scripts, fonts, images and other resources, including HTTPS frames, and send data to sites the page chooses. There is no fixed list of services. Even with it off, browser features such as DNS or WebRTC can still transmit data. This setting is not a network firewall.
- Supported vault links can open existing files in this vault. Pages cannot use this integration to create a missing note.

[View the settings](./assets/settings-en.png)

**Local data and files.** Settings are saved in the plugin's `data.json`. The plugin also uses `~/.local-web-viewer/` under your home folder, outside the vault. `open-*.json` tracks open or paused paths for crash recovery. `storage-*.json` holds per-page local storage, including any values a page saves, in plain text. Entries are grouped by vault path and can persist after a page or the plugin is removed. Storage is limited and older entries may be discarded. To clear it, close Obsidian and remove the relevant files. Removing the whole directory resets page state for all vaults on the device.

**Desktop integration.** The viewer uses Node.js and Electron, including the remote bridge and debugger, to intercept window opens and file pickers, manage focus and stop unresponsive or disruptive preview processes. These hooks can affect other embedded views in the same vault and may conflict with debugging tools. Protection can be reduced when those APIs are unavailable. The viewer can read and temporarily retain a clipboard snapshot in memory during interaction and briefly afterward, write copied text, and restore prior clipboard content after a suspected unwanted change. This can also undo a legitimate copy. Only select files you intend to give to a page. Downloads use a save dialog and can write outside the vault. On macOS the plugin attempts to mark saved downloads with the quarantine attribute using `xattr`.

## Limits and development

Desktop only. Checked on macOS with Obsidian 1.15.1. Windows and Linux have not been verified. The viewer skips opening pages over 200 MiB and rejects downloads over that size. Pages requiring browser cookies, native dialogs, pop-ups or unrestricted network access may behave differently. A busy page can still slow down the app.

Use Node.js 22.12+ from the 22.x line, npm and `xmllint` for the XHTML tests. Run `npm ci`, `npm run build` and `npm test` from the repository root. The build writes `main.js`. For a release, attach the three installation files individually to the GitHub tag matching the manifest version, without a leading `v`.

[Release notes](./CHANGELOG.md) · [MIT License](./LICENSE) · shanheguanjia-L
