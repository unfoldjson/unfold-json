# Unfold JSON

Unfold JSON is a fast, private JSON viewer and formatter for Chrome. Open a JSON page and click the extension icon to turn the raw text into a collapsible, searchable tree. It works offline and makes no network requests.

- Website: https://unfoldjson.com
- Contact: hello@unfoldjson.com
- License: [MIT](LICENSE)

## Features

- Collapsible tree with syntax highlighting. Fold or unfold individual branches, or expand or collapse the whole tree at once.
- Search keys and values, with a match counter and next/previous navigation.
- Copy a value or its JavaScript-style path (for example `data.items[2].name`).
- Raw/Pretty toggle to switch between the formatted tree and the original text.
- Clear errors for invalid JSON, with the line and column where parsing failed.
- A local viewer page where you can paste JSON or open a `.json` file from your device.
- Light, Dark, or System theme.
- Optional automatic formatting of JSON pages as they load.
- Fast on large files: the tree and Raw views are virtualized, so only the visible rows are in the page.
- Works offline.

## Free size limit

The free version opens files up to 20 MB in the tree view. For a larger file it shows a message saying how big the file is, with an inactive "Get Pro" button (Unfold JSON Pro is coming soon) and an option to show the first 1 MB as text.

## Privacy

Unfold JSON collects no data and makes no network requests. JSON from a tab, a paste, or a file is processed locally in memory on your device. It uses no tracking or analytics. It writes to the clipboard only when you choose to copy a value or path, and it saves only your theme and automatic-formatting settings in Chrome's local extension storage. See [PRIVACY.md](PRIVACY.md).

| Permission | What it does |
| --- | --- |
| `activeTab` | Lets Unfold JSON inspect the current tab after you click its toolbar icon. |
| `scripting` | Lets the extension insert its viewer and styles into a JSON page and register the optional automatic formatter. |
| `storage` | Saves your theme and automatic-formatting preference on this device. |
| Optional website access | **Format JSON pages on every website** asks Chrome for `<all_urls>` access so the extension can recognize JSON pages as they open. Turning the setting off or revoking access in Chrome removes it. |

To format JSON automatically on specific sites, add them under **Or only on sites you choose** in settings. Chrome asks for access to only those sites. Each entry applies to every port, and `*.example.com` includes subdomains.

## Install from source

1. Install the development dependencies with `npm ci`, then run `npm run build`.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select this checkout's `dist/` directory.
4. Open a JSON document and click **Unfold JSON** in Chrome's toolbar. For files and pasted text, open the extension's options and choose **Open the local JSON viewer**.

## Build and test

Use Node.js 24. The browser tests need Playwright's Chromium and a local loopback port.

```sh
npm ci
npm run build      # production extension in dist/
npm test           # unit tests and browser tests
npm run lint       # syntax check plus trust checks on the built extension
npm run package    # build and write release/unfold-json-<version>.zip
```

| Command | Result |
| --- | --- |
| `npm run build` | Build the production extension in `dist/`. |
| `npm run build:test` | Build the browser-test extension in `dist-test/`. |
| `npm run test:unit` | Run the core tests. |
| `npm run test:e2e` | Build the test variant and run the Chromium tests. |
| `npm test` | Run the unit and browser tests. |
| `npm run lint` | Check JavaScript syntax and built extension trust rules. |
| `npm run package` | Build production and package it in `release/` using Python 3. |
| `python3 scripts/make-icons.py` | Regenerate the four PNG icons using Pillow. |

The extension's DOM-free core parses JSON, builds a compact node table, and handles search and paths. A shared virtualized viewer serves both JSON tabs and the local viewer. See [Architecture](docs/ARCHITECTURE.md).

## License

The free core is [MIT-licensed](LICENSE). Any future Pro package will be separate and closed-source.
