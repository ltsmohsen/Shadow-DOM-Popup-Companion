# Shadow DOM Popup Companion

An experimental Manifest V3 browser extension for Chromium-based browsers (Chrome, Brave, Edge) that observes in-page Shadow DOM overlays and provides framework-safe text replacement across web editors.

If you appreciate Grammarly's writing convenience but don't currently have a subscription, you might be in for a pleasant surprise.

---

## Prerequisites

This extension does **not** work on its own. Before installing it, make sure you meet both requirements:

1. **Install the official Grammarly browser extension** and ensure it is enabled.
2. **Sign in to your Grammarly account** in the browser.

Only after the official extension is active and signed in will adding this extension enable its features.

---

## Installation (Load Unpacked)

1. Clone or download this repository:
   ```bash
   git clone https://github.com/ltsmohsen/Shadow-DOM-Popup-Companion
   ```
2. Open `chrome://extensions` (or `brave://extensions` in Brave).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the project folder containing `manifest.json`.
5. **Refresh** any already-open webpages so the content scripts attach.

> **Updating after code changes:** Click the **Reload** icon on the extension card in `chrome://extensions`, then refresh the target webpage (`F5`).

---

## Architecture Overview

The extension is split into four decoupled content scripts with no build step or bundler required:

- **`content.js`** — Discovers open/closed Shadow DOM hosts via `MutationObserver`, extracts ordered `<span>`/`<strong>` segments with computed styles, cleans up presentation overlays, and routes recognized cards.
- **`suggestions.js`** — Parses card semantics (inline diff cards and context-anchored preview cards), intercepts card clicks on the shadow host, and clears stale state when cards switch or close.
- **`textObserver.js`** — Tracks the focused or last-focused `<textarea>`, `<input>`, or `contenteditable` root and maps flat plaintext indices back to DOM text-node ranges.
- **`replacement.js`** — Matches target text (exact, case-insensitive, and whitespace/quote-tolerant) and applies framework-safe edits using native prototype setters for React inputs, synthetic `beforeinput`/`paste` events with async settlement checks for rich editors (e.g., Quill, Lexical, Slate), and `execCommand` as a final fallback.

---

## Reporting Issues

Because this extension interacts directly with dynamic Shadow DOM structures and third-party rich-text editors, vague reports like _"it didn't work"_ are almost impossible to debug. When opening an issue, please include as many of the following details as possible:

1. **Environment:**
   - Browser and version (e.g., Brave, Chrome).
   - Website and editor type (e.g., plain `<textarea>`, Gmail, Quill, Notion, ChatGPT/Gemini input box).
2. **Expected vs. Actual Text:**
   - **Original text** in the editor before clicking.
   - **Resulting text** after clicking (especially helpful for missing spaces, clipped words, or duplicate words).
3. **DevTools Console Logs (`F12` → Console):**
   - Copy or screenshot any lines prefixed with `[Suggestions ...]` or `[Replacement Engine]` (such as `Registered suggestion`, `Replacement applied`, `Failed (textNotFound)`, or `Could not parse card`).
   - **If a card failed to parse:** Click the `▶` arrow to **expand the logged array** (`(N) [{...}, ...]`) before taking a screenshot so maintainers can inspect the exact `tag`, `rawText`, and `el` entries.
4. **Screenshot of the Popup Card:**
   - Helpful when a new card layout, button label, or visual style appears.
5. **Steps to Reproduce:**
   - The exact sentence you typed and what you hovered/clicked to trigger the bug.

---

## Contributing

Contributions are welcome — especially fixes for new popup card layouts, punctuation/spacing edge cases, and quirks in specific rich-text editors (ProseMirror, Lexical, CKEditor, Slate, Draft.js, etc.).

1. **Fork** the repository and create a feature branch:
   ```bash
   git checkout -b fix/short-description
   ```
2. **Keep responsibilities separated** across the existing modules (`textObserver.js`, `replacement.js`, `suggestions.js`, `content.js`) rather than dumping everything into `content.js`.
3. **Test manually** before opening a Pull Request:
   - [ ] Plain `<textarea>` and `<input>` fields.
   - [ ] React-controlled inputs (type another character after replacement to confirm state stays in sync).
   - [ ] Rich-text `contenteditable` editors (e.g., Quill), including edits spanning multiple formatted nodes.
   - [ ] Stale-content protection (edit the field _while_ a card is open, then click the card — it should abort cleanly without corrupting text).
   - [ ] Dismiss/close buttons and free cards continue working natively.
4. **Open a Pull Request** describing the bug or enhancement, along with before/after console logs or screenshots verifying the fix.

---

## Disclaimer

This project is an independent, experimental tool created strictly for **educational and personal research purposes** (exploring Shadow DOM observation, computed style extraction, and framework-safe text replacement in Chromium extensions).

- This project is **not affiliated with, endorsed by, sponsored by, or officially connected to Grammarly, Inc.**
- "Grammarly" and all related names, marks, and logos are trademarks of their respective owners.
- This software is provided **"as is"**, without warranty of any kind. You are solely responsible for how you use this code and for ensuring your usage complies with all applicable laws and the Terms of Service of any third-party websites or browser extensions.
