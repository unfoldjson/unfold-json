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

The free viewer builds a tree for input up to 20 MiB measured in UTF-8 bytes. Larger inputs open a size-limit screen with an optional virtualized preview of up to 1,048,576 UTF-16 code units.

`src/core/features.js` creates a registry of named implementations. Each viewer entry point calls `installPro(registry)` through the `@unfold/pro` alias. The production free build uses the no-op installer in `src/pro-stub/index.js`. A build using `node scripts/build.mjs --pro=/path/to/package` resolves that alias to the package's `index.js`.

Above 20 MiB, `chooseMode` uses the `hugeFile` registration to signal `pro-huge`. A callable registration receives `(container, { text, settings, onSettingsChange })` and returns a controller with `destroy()`. The free core includes the registry and seam.

Reserved feature names are `hugeFile`, `jsonPathFilter`, `diff`, `convert`, `schema`, `typescriptTypes`, and `siteSettings`.

## Build and verification

esbuild creates the Manifest V3 extension bundles. The production manifest has no persistent host permission. The browser-test build adds loopback access and service-worker test hooks for simulating toolbar clicks and registering automatic formatting on local fixtures. Syntax and trust checks inspect built bundles and manifests.
