# Unfold JSON

Unfold JSON is a Chrome extension for reading JSON. Open a JSON page and click the extension icon to show a collapsible tree with syntax highlighting, search, and copy controls for values and JavaScript-style paths. Switch to Raw to see the original text. The local viewer also accepts pasted JSON and files from your device.

Unfold JSON works offline. It collects nothing and sends nothing. Chrome stores your theme and automatic-formatting preference locally. See the [privacy policy](PRIVACY.md).

## Install unpacked

1. From a checkout with the development dependencies installed, run `npm run build`.
2. Open Chrome's Extensions page and turn on **Developer mode**.
3. Choose **Load unpacked** and select this checkout's `dist/` directory.
4. Open a JSON document and click **Unfold JSON** in Chrome's toolbar. For files and pasted text, open the extension's options and choose **Open the local JSON viewer**.

## Chrome permissions

| Permission | What it does |
| --- | --- |
| `activeTab` | Lets Unfold JSON inspect the current tab after you click its toolbar icon. |
| `scripting` | Lets the extension insert its viewer and styles into a JSON page. |
| `storage` | Saves your theme and automatic-formatting preference on this device. |
| Optional website access | If you enable **Format JSON pages automatically** in options, Chrome asks for access to websites so the extension can recognize JSON on navigation. Turning the setting off removes this access. |

## Development

Use Node.js 24 and install the development dependencies with `npm ci`. The browser tests need Playwright's Chromium and a local loopback port.

| Command | Result |
| --- | --- |
| `npm run build` | Build the production extension in `dist/`. |
| `npm run build:test` | Build the browser-test extension in `dist-test/`. |
| `npm run lint` | Check JavaScript syntax and built extension trust rules after building. |
| `npm run test:unit` | Run the core tests. |
| `npm run test:e2e` | Build the test variant and run the Chromium tests. |
| `npm test` | Run the unit and browser tests. |
| `npm run package` | Build production and package it in `release/` using Python 3. |
| `python3 scripts/make-icons.py` | Regenerate the four PNG icons using Pillow. |

The extension's DOM-free core parses JSON, builds a compact node table, and handles search and paths. A shared virtualized viewer serves both JSON tabs and the local viewer. See [Architecture](docs/ARCHITECTURE.md).

The free core is [MIT-licensed](LICENSE). Any future Pro package will be separate and closed-source.
