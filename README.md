# Site Favicon

A Chrome extension that replaces a website's favicon with an image you choose. Click the toolbar icon while you're on a site, drop in an image, and the tab (plus every other tab on that site) gets your icon. Saved icons come back automatically on reloads and future visits.

Everything is processed and stored locally in your browser.

## Install (unpacked)

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. Optional: click the puzzle-piece icon in the toolbar and pin **Site Favicon**.

No build step and no dependencies to install.

## Download the files

This folder is a standalone Chrome extension, so you can load it directly with **Load unpacked** as above.

To download a ZIP instead, the separate extension hub at `../extension_hub` serves this folder as the `site-favicon` project:

```bash
cd ../extension_hub
python3 serve.py
```

Open <http://127.0.0.1:8000/> and click **Download site-favicon.zip** (or run `docker compose up --build` there and open <http://localhost:8081/>). Unzip the archive, then load the unzipped `site-favicon/` folder in Chrome.

## Use

1. Open any regular website (`http://` or `https://`).
2. Click the **Site Favicon** toolbar icon.
3. Drag an image onto the popup, or click to browse for a file.
4. The favicon updates immediately.

From the popup you can also:

- **Replace image** – choose a different image for the same site.
- **Remove** – delete the custom icon and restore the site's own favicon.
- Drop a new file directly onto the preview card to replace the current icon.

Supported inputs: PNG, JPG, WebP, GIF, SVG, ICO, BMP, and AVIF (anything Chrome can decode as an image). Files up to 10 MB.

## How it behaves

- **Per-site, not global.** An icon is saved for a site's origin: scheme + hostname + port. `https://example.com` and `http://example.com` are separate, as are `localhost:3000` and `localhost:4000`. Every page and tab on the same origin shares the icon.
- **Persistent.** Icons are kept in `chrome.storage.local`, so they survive reloads, new tabs, and browser restarts.
- **Stays applied.** Pages often swap favicons themselves (for notification badges, SPAs, theme changes, etc.). While a custom icon is active, the extension watches the page and keeps its favicon links pointed at your image. When you remove it, the page's original attributes are restored.
- **Always converted to a 64 × 64 PNG.** The whole image is scaled to fit while keeping its aspect ratio, with transparent padding where needed. Transparent images stay transparent. Animated GIFs/WebPs become a static icon using the first frame. This keeps icons crisp and reliable across light/dark tabs and at different display scales.
- **No icon on the page?** That's fine; a dedicated `<link rel="icon">` is added. If the page already has favicon links, plenty of designs include several, they are all temporarily repointed at your image.
- **Unrelated links are untouched.** `apple-touch-icon`, stylesheets, manifests, and other `<link>` elements are not modified.

## Limitations

Chrome does not allow extensions to modify certain pages, so the popup shows a notice instead of the upload UI on:

- Built-in browser pages (`chrome://…`, the New Tab page, `about:` pages)
- The Chrome Web Store
- Chrome's built-in PDF viewer
- Local `file://` pages (these are not supported by the extension)
- XML/SVG documents rendered on their own (non-HTML pages)

If a tab was already open before the extension was installed, updated, or reloaded, just click the toolbar icon once on that tab. The popup injects its page script on demand, so no manual refresh is needed.

## Permissions

| Permission | Why it's needed |
| --- | --- |
| `storage` | Save your icons locally and react when they change or are removed. |
| `host_permissions` (`http://*/*`, `https://*/*`) | Apply a saved favicon automatically when you visit that site, and detect restricted pages. |
| `scripting` | Inject the favicon script into tabs that were already open before the extension loaded. |
| `activeTab` | Read the current tab's URL when you click the toolbar icon, so the popup knows which site to customize. |

The extension makes no network requests. Uploaded images never leave your browser.

## Files

```
manifest.json   Extension manifest (Manifest V3)
popup.html      Popup markup
popup.css       Popup styles (light + dark via prefers-color-scheme)
popup.js        Popup logic: site detection, image processing, storage
content.js      Page script: applies / enforces / restores favicon links
icons/          Toolbar and store icons
```

This folder contains only the extension files; the download hub lives separately in `../extension_hub`.

## Quick checks if something doesn't apply

- Make sure the address starts with `http://` or `https://` and isn't a Chrome Web Store or PDF page.
- If the site is still showing its own icon, it may be changing the favicon after load; the page script normally catches this. Reload the page once to confirm the saved icon applies from the start.
- If you use a content blocker or another favicon extension, make sure it isn't overriding the same `<link rel="icon">` elements afterwards.
