# TASK: Unfold JSON — free core (v0.1.0)

Unfold JSON is a Chrome (Manifest V3) extension that turns raw JSON pages into a fast, private,
collapsible viewer. This repo is the **free, open-source (MIT) core**. Paid "Pro" features will live in a
separate closed-source package later; this task only builds a clean seam for them. **Do not build Pro or licensing.**

## Trust principles (hard requirements)
- Zero tracking/analytics. **No network requests at all** from any extension code (no fetch, XMLHttpRequest,
  WebSocket, EventSource, sendBeacon, remote <script>/<link>/<img>, importScripts of URLs). No remote code. No eval/new Function.
- No popups, no donation nags, no "rate us" prompts, no upsell dialogs.
- Minimal permissions. manifest "permissions" must be exactly ["activeTab", "scripting", "storage"].
  "optional_host_permissions": ["<all_urls>"] — requested only when the user turns on "Format JSON pages automatically"
  in the options page. No "host_permissions" and no static "content_scripts" in the production manifest.
- Works fully offline. Runtime has **zero npm dependencies** (dev deps only: esbuild, playwright — already installed; do not add others).
- Extension-page CSP in manifest: "default-src 'self'; script-src 'self'; object-src 'none'; connect-src 'none'; img-src 'self' data:; style-src 'self'".

## MVP features
1. Detect JSON documents: responses with a JSON content type (application/json, text/json, anything +json) or a
   text/plain page whose body is a single <pre>/text node whose trimmed text starts with { or [ and parses.
2. Pretty, collapsible tree (click a toggle to fold/unfold; expand all / collapse all). Collapsed containers show a summary like {3} or [10].
3. Syntax highlighting: keys, strings, numbers, booleans, null in distinct colors.
4. Raw / pretty toggle (raw = the original text, untouched).
5. Copy value and copy path of the selected row. Path format is JavaScript style: data.items[2].name;
   keys that are not valid identifiers use bracket+JSON-quoted form: data["a b"]["x-y"]; array indices [n];
   a path starting at an array index starts with [n] (e.g. [0].id); the root path is the empty string "".
   Copy value: primitives copy their plain text (strings WITHOUT surrounding quotes, numbers/booleans/null as text);
   objects/arrays copy pretty JSON with 2-space indent.
6. Search keys and values (case-insensitive), match counter "i / n" (or "0 results"), next/prev, jumping to a match
   expands its ancestors and scrolls it into view.
7. Light/dark theme: follows prefers-color-scheme by default; toolbar button cycles system → light → dark; saved in chrome.storage.local.
8. Clear error messages for invalid JSON: say line and column ("line 3, column 7") and the reason. Raw text still viewable.
9. Fast on large files: virtualized rendering (fixed row height, only rows in/near the viewport are in the DOM; never more than
   300 .uj-row elements in the DOM). A 10 MB JSON must become interactive in under 2 s in headless Chromium and scroll smoothly.
10. Extension page viewer.html: paste JSON or open a local .json file and view it with the same viewer (works offline).
11. Options page: "Format JSON pages automatically" toggle (requests optional <all_urls> permission; on grant registers a
    dynamic content script via chrome.scripting.registerContentScripts; on turn-off or permission removal unregisters it and
    removes the permission), and theme choice.

## Pro seam (design only)
- src/core/limits.js exports FREE_MAX_BYTES = 50 * 1024 * 1024 and chooseMode(byteLength, registry) returning
  "tree" when byteLength <= FREE_MAX_BYTES, "pro-huge" when larger and registry.has("hugeFile"), else "raw-too-large".
- "raw-too-large" shows the raw text plus one neutral inline line: "This file is larger than 50 MB, so it is shown as raw text."
  (no button, no dialog, no upsell copy).
- src/core/features.js exports createRegistry() → { register(name, impl), get(name), has(name), list() }.
- src/pro-stub/index.js exports installPro(registry) that does nothing. The build resolves the import specifier "@unfold/pro"
  to src/pro-stub/index.js by default, or to <path>/index.js when run with --pro=<path>. Core code only talks to Pro through the registry.
- Feature names reserved for Pro (document in docs/ARCHITECTURE.md): hugeFile, jsonPathFilter, diff, convert, schema, typescriptTypes, siteSettings.

## Module API contract (tests are written against this; keep it exact)
All under src/, ES modules, no DOM in src/core/.

### src/core/parse.js
- parseJson(text: string) → { ok: true, value } | { ok: false, error: { message: string, line: number, column: number, position: number } }
  Strips a leading BOM. line/column are 1-based. position is a 0-based character offset into the (BOM-stripped) text.
  For empty/whitespace-only input → ok:false with message containing "empty".

### src/core/model.js
- buildModel(value) → model. Flat, compact node table (typed arrays encouraged). Node ids are integers in document
  (pre-order) order; root id is 0. model exposes:
  - model.size: number of nodes
  - model.type(id): "object" | "array" | "string" | "number" | "boolean" | "null"
  - model.key(id): string for object members, number for array elements, null for root
  - model.parent(id): parent id, -1 for root
  - model.depth(id): root = 0
  - model.childCount(id): number (0 for primitives)
  - model.children(id): array of child ids in order
  - model.value(id): primitive value (for containers return undefined)
- createView(model, { expandDepth = Infinity } = {}) → view. Containers at depth < expandDepth start expanded.
  Rows: each node is a row; an EXPANDED container with at least one child also gets a closing row after its last descendant.
  An empty container ({} or []) is a single row. A collapsed container is a single row.
  - view.rowCount(): number
  - view.rowAt(i) → { nodeId, depth, closing: boolean }
  - view.isExpanded(id) → boolean
  - view.toggle(id), view.expand(id), view.collapse(id), view.expandAll(), view.collapseAll() (collapseAll collapses every container including root; root stays as one row)
  - view.expandTo(id): expands all ancestors of id
  - view.indexOfNode(id) → row index of the node's opening row, or -1 if hidden
  Toggling must be fast: on a model of 500k nodes, toggling root collapse then expand must take < 200 ms total in Node.

### src/core/path.js
- pathOf(model, id) → Array<string|number> (keys from root to node, root → [])
- formatPath(keys) → string (rules in feature 5)
- copyText(model, id) → string (copy value rules in feature 5)

### src/core/search.js
- search(model, query, { caseSensitive = false } = {}) → number[] of node ids in document order whose key (object member
  name) or primitive value text (strings: contents; numbers: String(n); booleans: "true"/"false"; null: "null") contains query.
  Empty query → [].

### src/core/detect.js
- isJsonContentType(contentType: string) → boolean (application/json, text/json, application/*+json, with or without params; case-insensitive)
- looksLikeJsonDocument({ contentType, bodyText, singleTextBody }) → boolean
  true if isJsonContentType(contentType) and bodyText trimmed is non-empty; or if contentType is text/plain (or empty) AND
  singleTextBody is true AND trimmed bodyText starts with "{" or "[". (It is OK to return true for text that later fails to parse; the viewer then shows the error view.)
  false for text/html pages with normal markup.

### src/core/limits.js, src/core/features.js, src/pro-stub/index.js — see "Pro seam".

### src/ui/viewer.js
- mountViewer(container: HTMLElement, { text: string, settings?: { theme?: "system"|"light"|"dark" }, onSettingsChange?: fn, registry? }) → controller
  with controller.destroy(). Uses the core modules; renders the DOM contract below.

## DOM contract (e2e tests rely on it)
- Root: element with id "unfold-json-root". Attributes: data-state="ready" | "error" | "raw-too-large";
  data-theme="light" | "dark" (effective theme); data-theme-setting="system" | "light" | "dark";
  data-view="tree" | "raw"; data-parse-ms and data-render-ms (numbers, set when ready).
- Toolbar buttons: [data-action="toggle-raw"], [data-action="expand-all"], [data-action="collapse-all"], [data-action="theme"],
  [data-action="copy-path"], [data-action="copy-value"], [data-action="search-next"], [data-action="search-prev"].
- Search input: input[data-role="search"]; counter [data-role="match-count"] text "i / n" or "0 results" (empty when query empty).
  Enter in the search box = next match; Shift+Enter = previous.
- Status line [data-role="status"]: after copy shows "Copied path" or "Copied value".
- Tree scroll container [data-role="viewport"]; rows are elements with class "uj-row" and attributes data-node-id, data-depth,
  data-path (formatted path) — closing rows have class "uj-closing" and no data-path. Container opening rows contain a
  button.uj-toggle (aria-expanded="true|false"). Keys: span.uj-key. Primitive values: span.uj-value plus one of
  uj-string | uj-number | uj-boolean | uj-null. Collapsed summaries: span.uj-summary (e.g. "{3}", "[10]").
  Clicking a row selects it (class uj-selected). The current search match row has class uj-current-match.
- Raw view: pre[data-role="raw"] containing the original text (shown when data-view="raw" or state raw-too-large/error).
- Error view: [data-role="error"] whose text contains "line N, column M".
- The viewer must replace the page's visible content (hide/remove original body children) and must not leak styles to or
  depend on page styles (scope all CSS under #unfold-json-root).

## Extension structure
- src/background.js (service worker, module): chrome.action.onClicked → inject the content bundle + insertCSS into that tab
  (activeTab). Also handles the auto-format registration sync (onInstalled/onStartup/permissions.onRemoved) and a runtime message
  {type:"uj-insert-css"} from the auto content script to insert viewer.css into the sender tab.
- src/content.js: runs in the page; guards against double injection; reads document.contentType and body text; uses detect;
  if it is a click-injection and the page is not JSON it shows a small inline, self-dismissing (3 s) note
  "This page doesn't look like JSON." (in a div with id "unfold-json-note"), and does nothing else; if auto mode and not JSON it does nothing at all.
- src/options/options.html + options.js, src/viewer/viewer.html + viewer-page.js, src/viewer.css, icons/ (16, 32, 48, 128 PNG).
- scripts/build.mjs: esbuild bundles into dist/ (unpacked extension dir) with manifest.json generated from src/manifest.json.
  Flags: --test → output dist-test/ and add "host_permissions": ["http://127.0.0.1/*"] and define __UJ_TEST__=true, which makes
  background.js expose globalThis.__ujTest = { injectIntoTab(tabId), enableAutoFormat(), disableAutoFormat(), isAutoFormatEnabled() }
  (enableAutoFormat must skip chrome.permissions.request when permissions.contains already returns true, and register the
  content script for matches ["http://127.0.0.1/*"] in test builds, ["<all_urls>"] in production). --pro=<path> as above.
  Production build: __UJ_TEST__=false and the __ujTest hook must not exist in dist/.
- scripts/package.mjs: builds production and writes release/unfold-json-<version>.zip (manifest.json at zip root; no source maps,
  no tests). Use python3's zipfile via child_process (no new npm deps).
- scripts/lint.mjs ("npm run lint"): node --check on all JS; plus trust checks on dist/: no fetch(/XMLHttpRequest/WebSocket/
  EventSource/sendBeacon/eval(/new Function/importScripts, no http:// or https:// URLs in built JS/HTML/CSS except inside comments
  or the strings "http://127.0.0.1/*" in test builds; manifest permissions exactly as specified; no static content_scripts/host_permissions.
- package.json scripts: build, build:test, test:unit (node --test test/unit), test:e2e (builds test variant then node --test
  --test-concurrency=1 test/e2e), test (unit + e2e), lint, package.

## E2E testing approach
- Playwright (already installed, chromium downloaded to ~/.cache/ms-playwright). Use
  chromium.launchPersistentContext("", { channel: "chromium", headless: true, args: ["--disable-extensions-except=<dist-test>", "--load-extension=<dist-test>"] }).
  Get the service worker via context.serviceWorkers()/waitForEvent("serviceworker"). Trigger the "click" by evaluating
  __ujTest.injectIntoTab(tabId) in the service worker (find tabId with chrome.tabs.query({url})).
- Serve fixtures from a local node http server on 127.0.0.1 (random port) that logs every request.
- Generate the ~10 MB fixture at test time into .tmp/ (deterministic content, mixed types, nesting ≥ 5 levels, an array of ~40k objects).
- Zero-network check: record every request via context.on("request") (includes service worker), and the server log; the only requests
  allowed are the fixture page URLs the test itself navigated to (plus chrome-extension:// URLs). Any other request fails the test.

## Out of scope now
Pro features, licensing/Stripe/Worker, any account/login, Firefox/Edge/Safari, editing JSON, "chosen sites only" auto mode, GitHub/store publishing.
