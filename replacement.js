(() => {
  const Engine = (window.__ShadowPopupEngine =
    window.__ShadowPopupEngine || {});
  const { getPlaintextView, buildDomRange, getNodeFragments, getCaretOffset } =
    Engine.textObserver;

  const nativeTextareaValueSetter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;

  const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set;

  const delayTick = () => new Promise((resolve) => setTimeout(resolve, 0));

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function pickClosestMatch(matches, anchorOffset) {
    if (matches.length === 0) return null;
    if (anchorOffset === null || matches.length === 1) return matches[0];

    return matches.reduce((best, curr) => {
      const bestDist = Math.abs(best.start - anchorOffset);
      const currDist = Math.abs(curr.start - anchorOffset);
      return currDist < bestDist ? curr : best;
    });
  }

  function buildFlexiblePattern(str) {
    return escapeRegex(str)
      .replace(/['’‘]/g, "['’‘]")
      .replace(/["“”]/g, '["“”]')
      .replace(/\s+/g, "[\\s\\u00a0]+")
      .replace(/\\([.,!?;:])/g, "[\\s\\u00a0]*\\$1");
  }

  /**
   * Trims unchanged common prefix/suffix words from a matched replacement so rich-text
   * editors (ProseMirror, Quill, etc.) only mutate the changed span.
   * Keeps the wider span if trimming would leave an empty insertion or deletion,
   * preserving compatibility with synthetic-paste handlers.
   */
  function narrowReplacement(pos, oldValue, newText) {
    let prefixLen = 0;
    const minLen = Math.min(oldValue.length, newText.length);
    while (prefixLen < minLen && oldValue[prefixLen] === newText[prefixLen]) {
      prefixLen++;
    }

    let suffixLen = 0;
    while (
      suffixLen < minLen - prefixLen &&
      oldValue[oldValue.length - 1 - suffixLen] ===
        newText[newText.length - 1 - suffixLen]
    ) {
      suffixLen++;
    }

    // Back off to word boundaries so we don't split inside a word (e.g., "alter" -> "alters")
    while (
      prefixLen > 0 &&
      /\w/.test(oldValue[prefixLen - 1]) &&
      (/\w/.test(oldValue[prefixLen] || "") ||
        /\w/.test(newText[prefixLen] || ""))
    ) {
      prefixLen--;
    }
    while (
      suffixLen > 0 &&
      /\w/.test(oldValue[oldValue.length - suffixLen]) &&
      (/\w/.test(oldValue[oldValue.length - 1 - suffixLen] || "") ||
        /\w/.test(newText[newText.length - 1 - suffixLen] || ""))
    ) {
      suffixLen--;
    }

    const nextOld = oldValue.slice(prefixLen, oldValue.length - suffixLen);
    const nextNew = newText.slice(prefixLen, newText.length - suffixLen);

    if (!nextOld || !nextNew) {
      return { pos, oldValue, value: newText };
    }

    return {
      pos: { start: pos.start + prefixLen, end: pos.end - suffixLen },
      oldValue: nextOld,
      value: nextNew,
    };
  }

  /**
   * Builds { pos: { start, end }, value, oldValue, matchType } against target's plaintext.
   * Priority: exact indexOf -> case-insensitive -> flexible whitespace/NBSP regex.
   */
  function buildReplacement(target, oldText, newText) {
    const view = getPlaintextView(target);
    if (!view || !oldText) return null;

    const plain = view.text;
    const anchor = getCaretOffset(target);

    // Helper inside buildReplacement():
    const finalize = (chosen, matchType) => {
      const matchedOld = plain.slice(chosen.start, chosen.end);
      const narrowed = narrowReplacement(chosen, matchedOld, newText);
      return { ...narrowed, matchType };
    };

    // 1. Exact match(es)
    const exactMatches = [];
    let idx = plain.indexOf(oldText);
    while (idx !== -1) {
      exactMatches.push({ start: idx, end: idx + oldText.length });
      idx = plain.indexOf(oldText, idx + 1);
    }
    if (exactMatches.length > 0) {
      const chosen = pickClosestMatch(exactMatches, anchor);

      return finalize(chosen, "exact");
    }

    // 2. Case-insensitive fallback
    const lowerPlain = plain.toLowerCase();
    const lowerOld = oldText.toLowerCase();
    const ciMatches = [];
    idx = lowerPlain.indexOf(lowerOld);
    while (idx !== -1) {
      ciMatches.push({ start: idx, end: idx + oldText.length });
      idx = lowerPlain.indexOf(lowerOld, idx + 1);
    }
    if (ciMatches.length > 0) {
      const chosen = pickClosestMatch(ciMatches, anchor);
      return finalize(chosen, "case-insensitive");
    }

    // 3. Fuzzy whitespace fallback (handles \u00a0 NBSPs & collapsed spaces in contenteditable)
    // 3. Fuzzy whitespace / quote / punctuation fallback
    const trimmed = oldText.trim();
    if (!trimmed) return null;
    const regex = new RegExp(buildFlexiblePattern(trimmed), "gi");

    const fuzzyMatches = [];
    let match;
    while ((match = regex.exec(plain)) !== null) {
      fuzzyMatches.push({
        start: match.index,
        end: match.index + match[0].length,
      });
      if (match[0].length === 0) break;
    }

    if (fuzzyMatches.length > 0) {
      const chosen = pickClosestMatch(fuzzyMatches, anchor);
      return finalize(chosen, "fuzzy");
    }

    return null;
  }
  /**
   * Finds all occurrences of `needle` in `plain` (exact -> case-insensitive -> whitespace/NBSP).
   * Preserves leading/trailing boundary whitespace so prefix/suffix anchors stay exact.
   */
  function findMatchesInPlaintext(plain, needle) {
    if (!needle) return [];

    // 1. Exact
    const exact = [];
    let idx = plain.indexOf(needle);
    while (idx !== -1) {
      exact.push({ start: idx, end: idx + needle.length });
      idx = plain.indexOf(needle, idx + 1);
    }
    if (exact.length > 0) return exact;

    // 2. Case-insensitive
    const lowerPlain = plain.toLowerCase();
    const lowerNeedle = needle.toLowerCase();
    const ci = [];
    idx = lowerPlain.indexOf(lowerNeedle);
    while (idx !== -1) {
      ci.push({ start: idx, end: idx + needle.length });
      idx = lowerPlain.indexOf(lowerNeedle, idx + 1);
    }
    if (ci.length > 0) return ci;

    // 3. Whitespace/NBSP-tolerant regex preserving edge spaces
    const trimmed = needle.trim();
    if (!trimmed) return [];
    const leadingWs = /^\s/.test(needle) ? "[\\s\\u00a0]+" : "";
    const trailingWs = /\s$/.test(needle) ? "[\\s\\u00a0]+" : "";
    const regex = new RegExp(
      `${leadingWs}${buildFlexiblePattern(trimmed)}${trailingWs}`,
      "gi",
    );

    const fuzzy = [];
    let m;
    while ((m = regex.exec(plain)) !== null) {
      fuzzy.push({ start: m.index, end: m.index + m[0].length });
      if (m[0].length === 0) break;
    }
    return fuzzy;
  }

  /**
   * Builds a replacement using surrounding `prefix` and `suffix` context when the card
   * only shows the rewritten sentence (no strikethrough oldText).
   */
  function findSentenceStartBefore(plain, index) {
    let i = index - 1;
    while (i >= 0) {
      const ch = plain[i];
      if (ch === "\n") return i + 1;
      if (
        (ch === "." || ch === "!" || ch === "?") &&
        /\s/.test(plain[i + 1] || "")
      ) {
        let start = i + 1;
        while (start < index && /\s/.test(plain[start])) start++;
        return start;
      }
      i--;
    }
    return 0;
  }

  function findSentenceEndAfter(plain, index) {
    let i = index;
    while (i < plain.length) {
      const ch = plain[i];
      if (ch === "\n") return i;
      if (ch === "." || ch === "!" || ch === "?") return i + 1;
      i++;
    }
    return plain.length;
  }

  function findAnchorMatches(
    plain,
    anchorText,
    allowStripTrailingPunct = false,
  ) {
    if (!anchorText || !anchorText.trim()) return [];
    let matches = findMatchesInPlaintext(plain, anchorText);
    if (
      matches.length === 0 &&
      allowStripTrailingPunct &&
      /[.!?]\s*$/.test(anchorText)
    ) {
      const stripped = anchorText.replace(/[.!?]\s*$/, "");
      if (stripped.trim()) {
        matches = findMatchesInPlaintext(plain, stripped);
      }
    }
    return matches;
  }

  /**
   * Builds a replacement using surrounding context when the card has no strikethrough oldText.
   * Supports prefix+suffix, suffix-only (start of sentence), and prefix-only (end of sentence).
   */
  function buildContextReplacement(target, spec) {
    const view = getPlaintextView(target);
    if (!view || !spec || !spec.newText) return null;

    const {
      prefix = "",
      suffix = "",
      newText,
      hasLeadingEllipsis = false,
      hasTrailingEllipsis = false,
    } = spec;
    const plain = view.text;
    const caret = getCaretOffset(target);

    const hasPrefix = Boolean(prefix.trim());
    const hasSuffix = Boolean(suffix.trim());
    const maxGap = Math.max(250, newText.length * 4);
    const spans = [];

    // Case 1: Both prefix and suffix present
    if (hasPrefix && hasSuffix) {
      const prefixMatches = findAnchorMatches(plain, prefix, false);
      const suffixMatches = findAnchorMatches(plain, suffix, true);

      for (const p of prefixMatches) {
        const s = suffixMatches.find(
          (cand) => cand.start >= p.end && cand.start - p.end <= maxGap,
        );
        if (s) spans.push({ start: p.end, end: s.start });
      }
    }
    // Case 2: Suffix only (replacement starts at the beginning of the sentence)
    else if (hasSuffix && !hasLeadingEllipsis) {
      const suffixMatches = findAnchorMatches(plain, suffix, true);
      for (const s of suffixMatches) {
        const start = findSentenceStartBefore(plain, s.start);
        if (s.start - start > 0 && s.start - start <= maxGap) {
          spans.push({ start, end: s.start });
        }
      }
    }
    // Case 3: Prefix only (replacement extends to the end of the sentence)
    else if (hasPrefix && !hasTrailingEllipsis) {
      const prefixMatches = findAnchorMatches(plain, prefix, false);
      for (const p of prefixMatches) {
        const end = findSentenceEndAfter(plain, p.end);
        if (end - p.end > 0 && end - p.end <= maxGap) {
          spans.push({ start: p.end, end });
        }
      }
    }

    if (spans.length === 0) return null;

    const chosen = pickClosestMatch(spans, caret);
    const oldValue = plain.slice(chosen.start, chosen.end);
    if (oldValue === newText) return null;

    return {
      pos: chosen,
      value: newText,
      oldValue,
      matchType: "context",
    };
  }

  /**
   * Verifies immediately before applying that the target still contains oldValue at [start, end].
   */
  function canPerformReplacement(target, replacement) {
    if (!target || !replacement || !replacement.pos) return false;
    const view = getPlaintextView(target);
    if (!view) return false;

    const { start, end } = replacement.pos;
    if (start < 0 || end < start || end > view.text.length) return false;

    return view.text.slice(start, end) === replacement.oldValue;
  }

  function normalizeSpaces(str) {
    return str.replace(/\u00a0/g, " ");
  }

  /**
   * Re-reads the field's plaintext to confirm expectedText occupies [start, start + expectedText.length].
   * Normalizes NBSP (\u00a0) so contenteditable space conversion doesn't trigger a false fallback.
   */
  function verifyReplacement(
    target,
    start,
    expectedText,
    expectedTotalLength = null,
  ) {
    const view = getPlaintextView(target);
    if (!view) return false;
    if (
      expectedTotalLength !== null &&
      view.text.length !== expectedTotalLength
    ) {
      return false;
    }
    return (
      normalizeSpaces(view.text.slice(start, start + expectedText.length)) ===
      normalizeSpaces(expectedText)
    );
  }

  /**
   * Waits for an edit to settle. If the editor cancelled the synthetic event
   * (e.g., Quill's async clipboard handler), polls across a few ticks so we don't
   * fall through to execCommand and double-apply the edit.
   */
  async function waitForEditResult(
    target,
    beforeText,
    start,
    expectedText,
    expectedLen,
    eventWasCancelled,
  ) {
    await Promise.resolve();
    if (verifyReplacement(target, start, expectedText, expectedLen)) {
      return "verified";
    }

    if (!eventWasCancelled) {
      return "unchanged";
    }

    for (const ms of [0, 16, 40]) {
      await new Promise((resolve) => setTimeout(resolve, ms));
      if (verifyReplacement(target, start, expectedText, expectedLen)) {
        return "verified";
      }
      const currentText = getPlaintextView(target)?.text;
      if (currentText !== undefined && currentText !== beforeText) {
        return "mutated";
      }
    }

    return "unchanged";
  }

  /**
   * Probes whether the browser supports constructing InputEvent("beforeinput") with targetRanges.
   */
  function supportsBeforeInput(el, inputType) {
    if (!el || typeof InputEvent !== "function") return false;
    try {
      const e = new InputEvent("beforeinput", {
        inputType,
        data: "t",
        cancelable: true,
        bubbles: true,
      });
      return (
        e.inputType === inputType &&
        e.data === "t" &&
        typeof e.getTargetRanges === "function"
      );
    } catch {
      return false;
    }
  }

  /**
   * Selects [start, end] inside a contenteditable element and returns the live Range.
   */
  function selectPlaintextRange(target, start, end) {
    const view = getPlaintextView(target);
    const range = buildDomRange(view, start, end);
    if (!range) return null;

    target.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (!sel) return null;

    sel.removeAllRanges();
    sel.addRange(range);
    return range;
  }

  /**
   * Strategy for <textarea>: direct mutation via native prototype setter (React-safe) + InputEvent.
   */
  function replaceInTextarea(target, pos, newText) {
    const setter =
      target.tagName === "TEXTAREA"
        ? nativeTextareaValueSetter
        : nativeInputValueSetter;
    if (setter) {
      setter.call(target, nextText);
    } else {
      target.value = nextText;
    }

    const prevText = target.value;
    const expectedLen =
      prevText.length - (pos.end - pos.start) + newText.length;
    const nextText =
      prevText.slice(0, pos.start) + newText + prevText.slice(pos.end);

    target.focus({ preventScroll: true });
    target.selectionStart = pos.start;
    target.selectionEnd = pos.end;

    if (nativeTextareaValueSetter) {
      nativeTextareaValueSetter.call(target, nextText);
    } else {
      target.value = nextText;
    }

    const nextCaret = pos.start + newText.length;
    target.selectionStart = nextCaret;
    target.selectionEnd = nextCaret;

    target.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        cancelable: false,
        inputType: "insertReplacementText",
        data: newText,
      }),
    );

    if (!verifyReplacement(target, pos.start, newText, expectedLen)) {
      return { ok: false, reason: "textareaVerificationFail" };
    }

    return { ok: true, strategy: "textarea-direct" };
  }

  async function applySingleContentEditableEdit(
    target,
    pos,
    newText,
    html = null,
  ) {
    const initialView = getPlaintextView(target);
    if (!initialView) return { ok: false, reason: "invalidTarget" };

    const beforeText = initialView.text;
    const expectedLen =
      beforeText.length - (pos.end - pos.start) + newText.length;
    let pageCancelled = false;

    // --- Strategy 1: Synthetic beforeinput ---
    const inputType =
      newText.length === 0 ? "deleteContentBackward" : "insertReplacementText";
    if (supportsBeforeInput(target, inputType)) {
      const range = selectPlaintextRange(target, pos.start, pos.end);
      if (!range) return { ok: false, reason: "invalidRange" };

      const targetRanges =
        typeof StaticRange === "function" ? [new StaticRange(range)] : [];

      const dt = new DataTransfer();
      if (newText.length > 0) {
        dt.setData("text/plain", newText);
        if (html) dt.setData("text/html", html);
      }

      const eventInit = {
        inputType,
        data: newText.length > 0 ? newText : null,
        dataTransfer: newText.length > 0 ? dt : null,
        targetRanges,
        cancelable: true,
        bubbles: true,
      };

      const notCancelled = target.dispatchEvent(
        new InputEvent("beforeinput", eventInit),
      );
      const cancelled = !notCancelled;
      if (cancelled) pageCancelled = true;

      const status = await waitForEditResult(
        target,
        beforeText,
        pos.start,
        newText,
        expectedLen,
        cancelled,
      );
      if (status === "verified") {
        return { ok: true, strategy: `beforeinput:${inputType}` };
      }
      if (status === "mutated") {
        return { ok: false, reason: "beforeinputUnexpectedMutation" };
      }
    }

    // --- Strategy 2 (Fallback 1): Synthetic paste ---
    if (newText.length > 0) {
      const range = selectPlaintextRange(target, pos.start, pos.end);
      if (!range) return { ok: false, reason: "invalidRange" };

      const dt = new DataTransfer();
      dt.setData("text/plain", newText);
      if (html) dt.setData("text/html", html);

      const notCancelled = target.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
      const cancelled = !notCancelled;
      if (cancelled) pageCancelled = true;

      const status = await waitForEditResult(
        target,
        beforeText,
        pos.start,
        newText,
        expectedLen,
        cancelled,
      );
      if (status === "verified") {
        return { ok: true, strategy: "synthetic-paste" };
      }
      if (status === "mutated") {
        return { ok: false, reason: "pasteUnexpectedMutation" };
      }
    }

    // --- Strategy 3 (Fallback 2): document.execCommand ---
    const range = selectPlaintextRange(target, pos.start, pos.end);
    if (!range) return { ok: false, reason: "invalidRange" };

    let cmdOk = false;
    let failReason = "execCommandInsertTextFail";

    if (newText.length === 0) {
      failReason = "execCommandDeleteFail";
      cmdOk = document.execCommand("delete", false);
    } else if (html) {
      failReason = "execCommandInsertHTMLFail";
      cmdOk = document.execCommand("insertHTML", false, html);
    } else {
      failReason = "execCommandInsertTextFail";
      cmdOk = document.execCommand("insertText", false, newText);
    }

    await Promise.resolve();
    if (verifyReplacement(target, pos.start, newText, expectedLen)) {
      return { ok: true, strategy: "execCommand" };
    }

    if (!cmdOk && pageCancelled) {
      return { ok: false, reason: "pageCancelledEvent" };
    }
    return { ok: false, reason: failReason };
  }

  /**
   * Executes a replacement without ever throwing.
   * Returns { ok: true, context } or { ok: false, reason }.
   */
  async function executeReplacement(target, replacement, options = {}) {
    const fail = (reason, extra = {}) => {
      console.warn(`[Replacement Engine] Failed (${reason})`, {
        replacement,
        ...extra,
      });
      return { ok: false, reason };
    };

    try {
      if (!target || !target.isConnected) {
        return fail("noEditableTarget");
      }
      if (!replacement || !replacement.pos) {
        return fail("invalidReplacement");
      }
      if (!canPerformReplacement(target, replacement)) {
        return fail("staleContent");
      }

      const view = getPlaintextView(target);
      const { pos, value: newText, oldValue } = replacement;
      const expectedFinalLength =
        view.text.length - (pos.end - pos.start) + newText.length;

      // Path A: <textarea>
      if (view.type === "textarea" || view.type === "input") {
        const res = replaceInTextarea(target, pos, newText);
        if (!res.ok) return fail(res.reason);
        return {
          ok: true,
          context: {
            targetType: "textarea",
            strategy: res.strategy,
            pos,
            oldValue,
            newValue: newText,
            fragmentsCount: 1,
          },
        };
      }

      // Path B: contenteditable
      const fragments = getNodeFragments(view, pos.start, pos.end);
      if (fragments.length === 0) {
        return fail("invalidRange");
      }

      // Single text node
      if (fragments.length === 1) {
        const res = await applySingleContentEditableEdit(
          target,
          pos,
          newText,
          options.html || null,
        );
        if (!res.ok) return fail(res.reason);
        return {
          ok: true,
          context: {
            targetType: "contenteditable",
            strategy: res.strategy,
            pos,
            oldValue,
            newValue: newText,
            fragmentsCount: 1,
          },
        };
      }

      // Multi-node span: delete trailing fragments right-to-left so earlier offsets stay valid,
      // then replace the first fragment with newText.
      const operations = [];
      for (let i = fragments.length - 1; i >= 1; i--) {
        operations.push({
          pos: { start: fragments[i].globalStart, end: fragments[i].globalEnd },
          value: "",
          html: null,
        });
      }
      operations.push({
        pos: { start: fragments[0].globalStart, end: fragments[0].globalEnd },
        value: newText,
        html: options.html || null,
      });

      const usedStrategies = [];
      for (let i = 0; i < operations.length; i++) {
        const op = operations[i];
        const stepRes = await applySingleContentEditableEdit(
          target,
          op.pos,
          op.value,
          op.html,
        );
        if (!stepRes.ok) {
          return fail(stepRes.reason, {
            failedFragmentIndex: i,
            totalFragments: operations.length,
          });
        }
        usedStrategies.push(stepRes.strategy);

        if (i < operations.length - 1) {
          await delayTick();
        }
      }

      if (!verifyReplacement(target, pos.start, newText, expectedFinalLength)) {
        return fail("multiNodeVerificationFail");
      }

      return {
        ok: true,
        context: {
          targetType: "contenteditable",
          strategy: usedStrategies.join(" -> "),
          pos,
          oldValue,
          newValue: newText,
          fragmentsCount: operations.length,
        },
      };
    } catch (err) {
      return fail("unexpectedError", { message: err?.message || String(err) });
    }
  }

  Engine.replacement = {
    buildReplacement,
    buildContextReplacement,
    canPerformReplacement,
    supportsBeforeInput,
    verifyReplacement,
    executeReplacement,
  };
})();
