# Architecture

## Core and renderer

- `src/core/detect.js` checks the document media type and recognizes single-text plain-text candidates.
- `src/core/parse.js` strips a leading BOM, delegates to `JSON.parse`, and reports syntax errors with a position, line, and column.
- `src/core/model.js` stores preorder node metadata in typed arrays. Each record includes its subtree boundary so the view can skip folded branches. The view stores opening and closing row references in an integer array and keeps a lookup for visible opening rows.
- `src/core/path.js` formats JavaScript-style paths and serializes selected subtrees. `src/core/search.js` scans keys and primitive values in document order.
- `src/ui/viewer.js` mounts the shared viewer. The tree and virtualized Raw view render 20-pixel rows with overscan and a hard limit of 300 DOM rows. Raw uses a single `<pre>` for inputs smaller than 2 MiB and virtualizes inputs at or above 2 MiB. Over-cap previews also use virtualized Raw. `src/ui/raw.js` indexes line and segment offsets into the original text for virtualized rendering. Settings are supplied by the caller.
- `src/background.js` injects the manual viewer and manages automatic registration. `src/content.js` handles detection and mounting. The local viewer and options pages use Chrome local storage for settings.

The options page stores chosen site patterns in `autoSites` and requests optional host access for each site. The service worker gives all-websites mode precedence when it has permission. Otherwise, it registers the automatic formatter for saved patterns with access, and refreshes the registration as permissions or the saved list change.

If toolbar injection fails on a file tab or a tab whose URL Chrome hides, the service worker checks file URL access. When access is off, it marks that tab's toolbar action and opens or focuses settings with instructions to enable access and reload the file.

## Size limits and Pro seam

The free viewer builds a tree for input up to 20 MiB measured in UTF-8 bytes. Larger inputs open a size-limit screen with an optional virtualized preview of the first MiB of UTF-8 text.

`src/core/features.js` creates a registry of named implementations. Before mounting, both viewer entry points await `installPro(registry, { surface })` through the `@unfold/pro` alias. The surface is `web` for HTTP and HTTPS tabs and `local` for file tabs and the extension's local viewer. The options page calls `mountProSettings(container)` with its initially hidden `#pro-settings` section. The free build uses the no-op hooks in `src/pro-stub/index.js`.

- `hugeFile` can provide `{ maxBytes }` to use the standard tree through that byte limit. Above the configured limit, the viewer shows the limit and the text preview. A legacy callable registration receives `(container, { text, settings, onSettingsChange })` for inputs above 20 MiB and returns a controller with `destroy()`.
- `proOffer` provides `buy()` and `enterKey()` for the size-limit screen's **Get Pro** and **I have a key** buttons. The buttons appear only when that feature is registered.
- `tools` supplies tree toolbar buttons with `action`, `label`, `available(ctx)`, and `run(ctx)`. The viewer checks availability for the current selection and reports tool errors in the status line. The context includes `path`, `json()`, `isArray`, `isObject`, `childCount`, `document`, and `download(filename, mimeType, text)`. Container serialization matches **Copy value** and retains original number text. Downloads use local Blob URLs.

`src/core/actions.js` supplies `openOptions(hash)` and `openCheckout(url)` for use on any extension surface. Both send runtime messages to the service worker, which opens settings or an allow-listed checkout URL in a browser tab.

Other reserved feature names are `jsonPathFilter`, `diff`, `convert`, `schema`, `typescriptTypes`, and `siteSettings`.

## Build and verification

esbuild creates the Manifest V3 extension bundles. The production manifest has no persistent host permission. The browser-test build adds loopback access and service-worker test hooks for simulating toolbar clicks and registering automatic formatting on local fixtures. Syntax and trust checks inspect built bundles and manifests.

`node scripts/build.mjs --pro=/path/to/module --outdir=/path/to/output` resolves `@unfold/pro` to the supplied directory's `index.js` and writes the build to the selected output directory. Without `--outdir`, production and browser-test builds use `dist` and `dist-test`, respectively. Browser tests exercise the seam with fake modules under `test/fixtures`.
