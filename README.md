# ltsPolish

**Free grammar correction and sentence improvement for Chrome, Brave, and Edge.**

**ltsPolish** harnesses the official Grammarly browser extension and builds on its core writing features to help you fix grammar, improve phrasing, and apply better sentence suggestions in one click across web editors.

---

## Requirements

**ltsPolish** does not work on its own. To use it, you must:

1. Have the **official Grammarly browser extension** installed and enabled.
2. Be **signed in** to your Grammarly account in the browser.

---

## Installation (Load Unpacked)

1. Download or clone this repository:
   ```bash
   git clone https://github.com/ltsmohsen/Shadow-DOM-Popup-Companion
   ```
2. Open `chrome://extensions` (or `brave://extensions` in Brave).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the project folder containing `manifest.json`.
5. Refresh any open tabs so the extension attaches.

---

## How It Works

**ltsPolish** is a lightweight Manifest V3 extension with no build step, split into four content scripts:

- **`content.js`** — Watches for Grammarly's in-page Shadow DOM suggestion popups via `MutationObserver`, removes CSS blur overlays, and extracts the suggestion text and styles.
- **`suggestions.js`** — Parses inline diff and context-anchored suggestion cards and intercepts clicks on the card to trigger replacement (while leaving native buttons like Dismiss untouched).
- **`textObserver.js`** — Tracks the active or last-focused `<textarea>`, `<input>`, or `contenteditable` editor and maps plaintext offsets to live DOM ranges.
- **`replacement.js`** — Locates the target phrase in the editor and applies the replacement safely across plain inputs, React-controlled fields, and rich-text editors (Quill, Lexical, ProseMirror, Slate, etc.).

---

## Disclaimer

This project is an independent, experimental tool created strictly for **educational and personal research purposes**.

- **ltsPolish** is **not affiliated with, endorsed by, sponsored by, or officially connected to Grammarly, Inc.**
- "Grammarly" and all related names, marks, and logos are trademarks of their respective owners.
- This software is provided **"as is"**, without warranty of any kind. You are solely responsible for how you use this code and for ensuring your usage complies with all applicable laws and the Terms of Service of any third-party websites or browser extensions.
