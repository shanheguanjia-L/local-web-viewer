# Local Web Viewer

Run a local HTML tool beside your notes in Obsidian. Start a focus timer while you write, or edit the HTML in your code editor and save to see the preview refresh in place.

[Install in Obsidian](https://community.obsidian.md/plugins/local-web-viewer) · [Try the focus timer (繁體中文)](https://shanheguanjia-l.github.io/local-web-viewer/) · [繁體中文說明](./README.zh-TW.md) · [MIT](./LICENSE)

**Obsidian 1.5.12+ · Desktop and mobile**

## Make your own focus timer

1. Pick a duration and a color in the [interactive demo](https://shanheguanjia-l.github.io/local-web-viewer/). Choose **下載我的番茄鐘** to download a single HTML file. You can try it before installing the plugin.
2. In Obsidian, go to **Settings → Community plugins → Browse**. Search for **Local Web Viewer**, then install and enable it.
3. Put the HTML file in a dedicated folder in your vault. Open it from the file explorer. On mobile, tap **Run once** after checking that you trust the file.
4. Drag the tab beside a note and choose **開始專注** to start the timer. To customize the code, edit the HTML in a text editor and save.

**Open only files you trust.** Pages can run JavaScript. Keep each page and its assets together in a dedicated folder, away from sensitive files. The preview limits some browser features but cannot guarantee isolation from the network.

![Changing the timer color and seeing the updated preview in Obsidian](./assets/focus-timer.gif)

The recording uses a separate script to turn a Markdown code block into an HTML file. Local Web Viewer previews that file. The downloaded timer works without the script.

## More examples

You can also preview interactive lessons, HTML reports and saved pages. Copy [Trail.html](./examples/Trail.html) and [trail.css](./examples/trail.css) into a new folder in your vault. Open the page, switch between meters and feet, then edit the title or CSS and save. This example uses fictional data and needs no online assets.

![An Obsidian tab showing the sample Mistwood loop elevation chart with a unit switch](./assets/preview.png)

## Manual installation

1. Download `main.js`, `manifest.json` and `styles.css` from the same [GitHub release](https://github.com/shanheguanjia-L/local-web-viewer/releases). Place them directly in `<vault>/.obsidian/plugins/local-web-viewer/`. If your vault uses a custom configuration folder, substitute it for `.obsidian`.
2. In **Settings → Community plugins**, enable community plugins if needed, refresh the installed list and enable **Local Web Viewer**. Disable other plugins that claim the same file extensions if registration fails.

## Device support

| Device | How it opens a file |
| --- | --- |
| Desktop | Interactive preview with local assets, external link confirmation and desktop settings. |
| Phone or tablet | Lightweight preview with local CSS and images. JavaScript starts paused. Tap **Run once** for a trusted file, or **Stop scripts** to go back to reading. Reloading resets permission. |

If the desktop preview cannot start within five seconds, files up to 8 MiB open in lightweight preview with scripts paused. Larger files keep loading with a message. Select **Refresh** to retry desktop preview.

Lightweight preview reads UTF-8 pages and supported relative files in the same folder or its subfolders through Obsidian. It can embed images, CSS, common CSS image and font URLs, and simple local scripts. It displays XHTML as HTML. It skips nested frames, file pickers and external resources. Downloads, persistent page storage, the desktop link bridge, module imports, CSS imports and dynamic requests for extra files are unavailable. Some pages need desktop mode. The preview limits pages to 8 MiB, referenced files to 128 reads and 16 MiB combined, and the rendered document to 60,000 elements and 33,554,432 UTF-16 code units.

## Using the viewer

- Open a `.html`, `.htm` or `.xhtml` file. Changes to the open file or supported resources in its folder or subfolders trigger a refresh when Obsidian reports the change. Refreshing can reset unsaved form input.
- Use **Refresh** in the tab header to reload. A page that was open during an unexpected shutdown, or that triggered a protective stop, may stay paused until you explicitly refresh it.
- On desktop, **Open in browser** hands the file to your system's default handler, outside the preview restrictions. Use this only with trusted files. The command palette also has **Open current page in browser**.
- The interface follows Obsidian's language. Chinese locales use Traditional Chinese. Other locales use English. The listing name remains *Local Web Viewer*.

## Privacy and permissions

No plugin account, subscription, analytics or external service is required. Mobile preview uses the vault API and a sandboxed frame. It does not start the desktop server, use Node.js or Electron, or manage your clipboard. Only run scripts from trusted sources. Even sandboxed scripts may cause a slowdown or transmit data.

**Desktop network.** A local HTTP server listens on `127.0.0.1` on a random port and issues each preview a separate temporary hostname. It serves supported HTML, CSS, JavaScript, JSON, images and fonts in that folder tree. Markdown notes and hidden paths are excluded. Opening a page at the vault root gives it a much wider scope. Use a separate folder and avoid symbolic links.

- **Confirm external links** is on by default. Check the full URL before opening a browser or email link. With confirmation off, a click anywhere in the page may allow a script to open a URL that carries page data.
- **Allow external resources** is off by default. Turning it on lets pages load remote scripts, fonts, images and other resources, including HTTPS frames, and send data to sites the page chooses. There is no fixed list of services. Even with it off, browser features such as DNS or WebRTC can still transmit data. This setting is not a network firewall.
- Supported vault links can open existing files in this vault. Pages cannot use this integration to create a missing note.

[View the settings](./assets/settings-en.png)

**Desktop data and files.** Settings are saved in the plugin's `data.json`. The plugin also uses `~/.local-web-viewer/` under your home folder, outside the vault. `open-*.json` tracks open or paused paths for crash recovery. `storage-*.json` holds per-page local storage, including any values a page saves, in plain text. Entries are grouped by vault path and can persist after a page or the plugin is removed. Storage is limited and older entries may be discarded. To clear it, close Obsidian and remove the relevant files. Removing the whole directory resets page state for all vaults on the device.

**Desktop integration.** The viewer uses Node.js and Electron, including the remote bridge and debugger, to intercept window opens and file pickers, manage focus and stop unresponsive or disruptive preview processes. These hooks can affect other embedded views in the same vault and may conflict with debugging tools. Protection can be reduced when those APIs are unavailable. The viewer can read and temporarily retain a clipboard snapshot in memory during interaction and briefly afterward, write copied text, and restore prior clipboard content after a suspected unwanted change. This can also undo a legitimate copy. Only select files you intend to give to a page. Downloads use a save dialog and can write outside the vault. On macOS the plugin attempts to mark saved downloads with the quarantine attribute using `xattr`.

## Limits and development

The minimum app version is 1.5.12. macOS checks covered 1.5.12, 1.6.7, 1.7.4, 1.7.7, 1.8.10, 1.9.14, 1.10.6, 1.11.7, 1.12.7, 1.13.7, 1.14.5 and 1.15.1. Mobile checks used Obsidian desktop emulation and WebKit and Chromium browser tests with a simulated vault. Windows, Linux and physical iOS and Android devices have not been verified.

On desktop, the viewer skips opening pages over 200 MiB and rejects downloads over that size. Pages requiring browser cookies, native dialogs, pop-ups or unrestricted network access may behave differently. A busy page can still slow down the app.

Use Node.js 22.12+ from the 22.x line, npm and `xmllint` for the XHTML tests. Run `npm ci`, `npm run build` and `npm test` from the repository root. The build writes `main.js`. For a release, attach the three installation files individually to the GitHub tag matching the manifest version, without a leading `v`.

[Release notes](./CHANGELOG.md) · [MIT License](./LICENSE) · shanheguanjia-L
