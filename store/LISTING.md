# Unfold JSON

**Short description**

View, search, and copy JSON in a fast, collapsible tree that works offline.

**Category**

Developer Tools

## Long description

Open a JSON document in Chrome and click Unfold JSON to see a searchable, collapsible tree. Fold nested objects and arrays, find keys or values, and copy a selected value or its JavaScript-style path. Switch to Raw to see the original text, including whitespace. If the JSON is invalid, the viewer shows the error with a line and column.

Use the built-in local viewer to paste JSON or open a file from your device. You can follow your system theme or choose light or dark. If you want Chrome to format JSON documents as you open them, enable automatic formatting in the extension settings.

The free version opens JSON files up to 20 MB in the tree view. For larger files, the viewer shows a message that Unfold JSON Pro (coming soon) opens larger files.

Unfold JSON works offline, collects no data, and sends no requests. It saves your theme and automatic-formatting preference on your device.

## Single purpose

Display and inspect JSON documents in Chrome, including JSON pages, pasted JSON, and local JSON files.

## Permission justifications

| Permission | Justification |
| --- | --- |
| `activeTab` | Inspect the current tab when the user clicks the extension icon. |
| `scripting` | Insert the JSON viewer and its styles on supported documents and register the optional automatic formatter. |
| `storage` | Persist the user's theme and automatic-formatting preference locally. |
| Optional host access | Recognize JSON documents during navigation across websites if the user explicitly enables automatic formatting. |

## Privacy practices answers

| Store disclosure | Answer |
| --- | --- |
| User data collected or transmitted | None. JSON inputs and results are processed locally. |
| Remote code | No. All code ships with the extension. |
| Data sold or transferred to third parties | No. |
| Data used for purposes unrelated to the single purpose | No. |
| Data used to determine creditworthiness or for lending | No. |
| Privacy policy | https://unfoldjson.com/privacy.html |

## Screenshots

Capture five 1280 × 800 PNGs using sample JSON with invented data.

1. Light theme with nested objects and arrays, syntax colors, and a collapsed array count.
2. Dark theme with a search match inside a nested object and the result counter visible.
3. A selected row after copying a JavaScript-style path, with the copy confirmation visible.
4. Raw view of invalid JSON with the line and column error visible.
5. The local viewer with a parsed file and the paste and file controls visible.

## Promo tile

Create a 440 × 280 PNG with the blue brace-and-chevron icon, the name **Unfold JSON**, and a cropped sample tree on a pale background. Keep the title and icon readable at thumbnail size.
