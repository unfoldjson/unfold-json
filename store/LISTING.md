# Unfold JSON: Chrome Web Store listing (version 0.1.5)

Draft text for the Chrome Web Store dashboard. Nothing here has been submitted.

## Store listing tab

**Name** (from manifest `name`, limit 75 characters)

Unfold JSON: JSON Viewer & Formatter

**Short description** (from manifest `description`, limit 132 characters)

A fast, private JSON viewer and formatter. Fold, search and copy JSON in a collapsible tree. Works offline.

**Category:** Developer Tools  
**Language:** English  
**Homepage URL:** https://unfoldjson.com  
**Support URL:** https://unfoldjson.com/support  
**Privacy policy URL:** https://unfoldjson.com/privacy

**Detailed description**

```text
Unfold JSON is a fast, private JSON viewer and formatter for Chrome. Open a JSON page, click the toolbar icon, and the raw text becomes a tree you can fold, search and copy from.

WHAT YOU CAN DO
- Browse nested data. Fold or unfold any object or array, or expand or collapse everything at once. Folded branches show their size, such as {5} or [12].
- Search keys and values. A match counter and next/previous buttons take you from hit to hit, and folded branches open to show the match.
- Copy a value, or copy its JavaScript-style path, such as order.items[1].name.
- Switch between the formatted tree and the original text with the Raw button.
- Find mistakes fast. Invalid JSON shows the line and column of the first problem, with a plain explanation such as a trailing comma or a missing quote.
- See your data exactly as sent. Long numbers keep every digit, keys stay in their original order, and repeated keys are all shown.
- Open JSON Lines (one JSON record per line) and API responses that start with an anti-hijacking prefix such as )]}'.
- Use it from the keyboard: arrow keys move through the tree, Enter folds and unfolds, and Escape clears the search.
- Paste JSON or open a .json file from your device in the built-in local viewer.
- Use a light, dark or system theme.
- Format pages automatically, if you want to. Turn it on for every website, or only for the sites you choose.
- Work offline. Large files stay smooth because only the rows you can see are drawn.

PRIVATE BY DESIGN
No network calls, except a one-time license check when you activate Pro, which sends only your key and a random device ID. Your JSON is processed in memory on your device and goes nowhere. There is no tracking or analytics. The extension saves only your theme and your automatic-formatting choices in Chrome's local extension storage. The free core is open source under the MIT license: https://github.com/unfoldjson/unfold-json

FREE FOR FILES UP TO 20 MB
The free version opens JSON files up to 20 MB as a tree. For a larger file it tells you the size and lets you read the first 1 MB as text.

Pro (one-time $24.99): opens files over 20 MB and adds CSV export. Activate in up to 3 browsers.

HOW TO USE IT
1. Open a JSON page, or a link to one.
2. Click the Unfold JSON icon in the toolbar.
3. Fold, search and copy. Click Raw to see the original text.

For pasted JSON or files from your device, open the extension's settings and choose "Open the local JSON viewer".

To format JSON files opened from your computer (file:// addresses), turn on "Allow access to file URLs" for Unfold JSON on the chrome://extensions page.

Questions or ideas: hello@unfoldjson.com or https://unfoldjson.com/support
```

## Graphic assets

| Asset | File | Size |
| --- | --- | --- |
| Store icon | `icons/128.png` (also in the package; padded variant: `store/assets/icon-128-store.png`) | 128 × 128 |
| Screenshot 1, tree | `store/assets/screenshot-1-tree.png` | 1280 × 800 |
| Screenshot 2, search (dark) | `store/assets/screenshot-2-search-dark.png` | 1280 × 800 |
| Screenshot 3, copy path | `store/assets/screenshot-3-copy-path.png` | 1280 × 800 |
| Screenshot 4, invalid JSON | `store/assets/screenshot-4-invalid-json.png` | 1280 × 800 |
| Screenshot 5, chosen sites | `store/assets/screenshot-5-chosen-sites.png` | 1280 × 800 |
| Small promo tile | `store/assets/promo-small-440x280.png` | 440 × 280 |

All screenshots use invented sample data and are 24-bit PNG without transparency. A marquee promo tile (1400 × 560) is optional and not made.

## Privacy tab

**Single purpose**

Unfold JSON has one purpose: to display and inspect JSON documents in Chrome as a readable, collapsible, searchable tree. That covers JSON pages, pasted JSON and JSON files from the user's device.

**Permission justifications**

| Permission | Justification |
| --- | --- |
| `activeTab` | When the user clicks the toolbar icon, lets the extension read and format the JSON in the current tab. It grants temporary access to that tab only. |
| `scripting` | Inserts the JSON viewer and its stylesheet into the tab the user chose, and registers the optional automatic formatter. |
| `storage` | Saves the user's theme and automatic-formatting choices (all websites on or off, and the list of chosen sites) in local extension storage. Nothing is synced or sent anywhere. |
| Optional host access (`<all_urls>`, declared as optional) | Not requested at install. Chrome asks only if the user turns on automatic formatting, either for every website or for specific sites they add, and then only for the sites chosen. It lets the extension recognize JSON pages as they open. The user can switch it off or remove sites in the extension's settings, or revoke access in Chrome. |

**Remote code:** No. All code ships inside the package. There is no eval and no remote script. No network calls, except a one-time license check when you activate Pro, which sends only your key and a random device ID.

**Data use disclosures** (what to answer in the dashboard)

| Question | Answer |
| --- | --- |
| Personally identifiable information | Not collected |
| Health information | Not collected |
| Financial and payment information | Not collected |
| Authentication information | Not collected |
| Personal communications | Not collected |
| Location | Not collected |
| Web history | Not collected |
| User activity (clicks, keystrokes, monitoring) | Not collected |
| Website content | Not collected. The extension reads the text of a JSON page or pasted file on the user's device to display it, and never transmits or stores it. |

Certifications to tick: the extension does not sell or transfer user data to third parties; it does not use or transfer user data for purposes unrelated to its single purpose; it does not use or transfer user data to determine creditworthiness or for lending purposes.

## Notes for the reviewer (optional "test instructions" field)

No login is needed. Open any JSON URL, for example https://jsonplaceholder.typicode.com/users, then click the Unfold JSON toolbar icon. The tree, search box, Copy path, Copy value and Raw buttons are in the toolbar. For automatic formatting, open the extension's settings (options page) and either tick "Format JSON pages on every website" or add a site under "Or only on sites you choose".
