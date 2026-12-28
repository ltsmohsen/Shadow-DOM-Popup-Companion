(() => {
  const Engine = (window.__ShadowPopupEngine =
    window.__ShadowPopupEngine || {});
  const { getActiveEditable, getVisibleEditables } = Engine.textObserver;
  const { buildReplacement, buildContextReplacement, executeReplacement } =
    Engine.replacement;

  const STOP_ORIGINAL_CLICK = true;
  const IGNORE_CLICK_PATTERN =
    /^(dismiss|ignore|close|cancel|add to dictionary|see more in grammarly|×|✕)$/i;
  const PROMO_TEXT_PATTERN =
    /(unlock for|try for free|upgrade to view|upgrade to pro|pro trial|pro users|get pro|free samples|favorite writing tool|avoid miscommunication|learn more|see more in grammarly|add to dictionary|dismiss|ignore)/i;

  const LOG_PREFIX = "[Suggestions v3.2]";
  const INVISIBLE_CHARS_REGEX = /[\u200B-\u200F\u2060\uFEFF]/g;

  const activeSuggestions = new Map();
  const boundHosts = new WeakSet();
  const applyingHosts = new WeakSet();

  function stripInvisibleChars(str) {
    return str ? str.replace(INVISIBLE_CHARS_REGEX, "") : "";
  }

  function hasStrikethrough(startEl) {
    let el = startEl;
    while (el instanceof HTMLElement) {
      const line = window.getComputedStyle(el).textDecorationLine;
      if (line && line.includes("line-through")) return true;
      el = el.parentElement;
    }
    return false;
  }

  function hasVisibleBackground(bg) {
    return Boolean(bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)");
  }

  /**
   * Returns true if an rgb()/rgba() color is chromatic (e.g., green/blue/teal accent)
   * rather than neutral black/gray/white text.
   */
  function isAccentColor(colorStr) {
    const m = colorStr && colorStr.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!m) return false;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    return Math.max(r, g, b) - Math.min(r, g, b) > 25;
  }

  function isEmphasizedInsert(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el.closest("strong, b, ins")) return true;
    const cs = window.getComputedStyle(el);
    const weight = parseInt(cs.fontWeight, 10) || 400;
    if (weight >= 600) return true;
    if (hasVisibleBackground(cs.backgroundColor)) return true;
    if (isAccentColor(cs.color)) return true;
    return false;
  }

  function getTextNodeRect(textNode) {
    const range = document.createRange();
    range.selectNodeContents(textNode);
    return range.getBoundingClientRect();
  }

  function joinTextNodesVisually(entries) {
    let result = "";
    let prev = null;

    for (const curr of entries) {
      const chunk = curr.text;
      if (!chunk) continue;

      if (prev && result.length > 0) {
        const startsWithClosingPunct = /^[.,!?;:)\]}]/.test(chunk);
        const endsWithOpeningPunct = /[(\[{'"‘“]$/.test(result);
        const skippedTokensBetween =
          typeof curr.tokenIndex === "number" &&
          typeof prev.tokenIndex === "number" &&
          curr.tokenIndex > prev.tokenIndex + 1;

        // If a deleted/inserted token was skipped right before punctuation,
        // drop the leftover trailing space (prevents "week , so").
        if (skippedTokensBetween && startsWithClosingPunct) {
          result = result.replace(/\s+$/, "");
        } else {
          const endsWithSpace = /\s$/.test(result);
          const startsWithSpace = /^\s/.test(chunk);

          if (
            !endsWithSpace &&
            !startsWithSpace &&
            !startsWithClosingPunct &&
            !endsWithOpeningPunct
          ) {
            const prevRect = getTextNodeRect(prev.node);
            const currRect = getTextNodeRect(curr.node);

            const hasVisualGap =
              prevRect.width > 0 &&
              currRect.width > 0 &&
              (currRect.left - prevRect.right >= 2 ||
                currRect.top >= prevRect.bottom - 2);

            if (hasVisualGap) {
              result += " ";
            }
          }
        }
      }

      result += chunk;
      prev = curr;
    }

    return result.replace(/\s+/g, " ").trim();
  }

  function getBlockContainer(el) {
    let cur = el?.parentElement || null;
    while (
      cur instanceof HTMLElement &&
      ["SPAN", "STRONG", "B", "EM", "I", "DEL", "S", "INS"].includes(
        cur.tagName,
      )
    ) {
      cur = cur.parentElement;
    }
    return cur;
  }

  function findDiffContainer(strikeItems, nonStrikeItems, headerEl) {
    if (strikeItems.length === 0) return null;

    const validNewItems = nonStrikeItems.filter(
      (item) =>
        item.el &&
        item.el !== headerEl &&
        !PROMO_TEXT_PATTERN.test(item.rawText),
    );

    let ancestor = strikeItems[0].el?.parentElement || null;
    while (ancestor instanceof HTMLElement) {
      const containsAllStrike = strikeItems.every(
        (s) => s.el && ancestor.contains(s.el),
      );
      const containsAnyNew = validNewItems.some((n) => ancestor.contains(n.el));

      if (containsAllStrike && containsAnyNew) {
        return ancestor;
      }
      ancestor = ancestor.parentElement;
    }

    return null;
  }

  /**
   * 3-way inline diff reconstruction:
   * - strikethrough -> oldText only
   * - emphasized (strong/bold/bg/accent color) -> newText only
   * - plain unchanged text -> BOTH oldText and newText
   */
  function extractDiffFromContainer(container, headerEl) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(textNode) {
        if (!textNode.nodeValue) return NodeFilter.FILTER_REJECT;
        const parent = textNode.parentElement;
        if (!parent || parent.closest("script, style, noscript, svg")) {
          return NodeFilter.FILTER_REJECT;
        }
        if (headerEl && headerEl.contains(textNode)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const rawTokens = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const parent = node.parentElement;

      const btn = parent.closest("button, a, [role='button']");
      if (btn && btn !== container && !btn.contains(container)) {
        const btnText = (btn.textContent || "").trim();
        if (PROMO_TEXT_PATTERN.test(btnText)) continue;
      }

      const text = node.nodeValue.replace(/[\r\n\t]+/g, " ");
      const isWhitespace = text.trim() === "";
      if (!isWhitespace && PROMO_TEXT_PATTERN.test(text)) continue;

      const strike = hasStrikethrough(parent);
      const inserted = !strike && !isWhitespace && isEmphasizedInsert(parent);

      rawTokens.push({
        tokenIndex: rawTokens.length,
        node,
        text,
        isWhitespace,
        strike,
        inserted,
      });
    }

    const nonWs = rawTokens.filter((t) => !t.isWhitespace);
    const hasEmphasizedInserts = nonWs.some((t) => t.inserted);
    const lastStrikeIdx = nonWs.reduce(
      (acc, t, idx) => (t.strike ? idx : acc),
      -1,
    );
    const hasPlainBeforeOrBetweenStrikes = nonWs.some(
      (t, idx) => !t.strike && !t.inserted && idx < lastStrikeIdx,
    );

    const treatPlainAsUnchanged =
      hasEmphasizedInserts || hasPlainBeforeOrBetweenStrikes;

    const tokens = rawTokens.map((t) => {
      if (t.isWhitespace) return { ...t, role: "ws" };
      if (t.strike) return { ...t, role: "old" };
      if (t.inserted) return { ...t, role: "new" };
      return { ...t, role: treatPlainAsUnchanged ? "both" : "new" };
    });

    const oldEntries = [];
    const newEntries = [];

    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.role === "old") {
        oldEntries.push(t);
      } else if (t.role === "new") {
        newEntries.push(t);
      } else if (t.role === "both") {
        oldEntries.push(t);
        newEntries.push(t);
      } else if (t.role === "ws") {
        let prev = null;
        for (let j = i - 1; j >= 0; j--) {
          if (tokens[j].role !== "ws") {
            prev = tokens[j];
            break;
          }
        }
        let next = null;
        for (let j = i + 1; j < tokens.length; j++) {
          if (tokens[j].role !== "ws") {
            next = tokens[j];
            break;
          }
        }
        if (!prev || !next) continue;

        if (
          (prev.role === "old" || prev.role === "both") &&
          (next.role === "old" || next.role === "both")
        ) {
          oldEntries.push(t);
        }
        if (
          (prev.role === "new" || prev.role === "both") &&
          (next.role === "new" || next.role === "both")
        ) {
          newEntries.push(t);
        }
      }
    }

    return {
      oldText: joinTextNodesVisually(oldEntries),
      newText: joinTextNodesVisually(newEntries),
    };
  }

  function parseContextSuggestion(bodyItems, headerEl, header, hostEl) {
    const groups = new Map();
    for (const item of bodyItems) {
      const container = getBlockContainer(item.el);
      if (!container) continue;
      if (headerEl && container.contains(headerEl)) continue;

      if (!groups.has(container)) groups.set(container, []);
      groups.get(container).push(item);
    }

    for (const items of groups.values()) {
      const fullText = items.map((i) => i.rawText).join("");
      if (PROMO_TEXT_PATTERN.test(fullText)) continue;

      const isBoldItem = (i) => i.tag === "strong" || i.style.bold;
      const firstBoldIdx = items.findIndex(isBoldItem);
      const lastBoldIdx = items.reduce(
        (acc, item, idx) => (isBoldItem(item) ? idx : acc),
        -1,
      );

      if (firstBoldIdx === -1) continue;
      const hasContext = items.some((i) => !isBoldItem(i));
      if (!hasContext) continue;

      const rawPrefix = stripInvisibleChars(
        items
          .slice(0, firstBoldIdx)
          .map((i) => i.rawText)
          .join(""),
      );
      const newText = stripInvisibleChars(
        items
          .slice(firstBoldIdx, lastBoldIdx + 1)
          .map((i) => i.rawText)
          .join(""),
      );
      const rawSuffix = stripInvisibleChars(
        items
          .slice(lastBoldIdx + 1)
          .map((i) => i.rawText)
          .join(""),
      );

      const hasLeadingEllipsis = /^\s*(?:\.\.\.|…)/.test(rawPrefix);
      const hasTrailingEllipsis = /(?:\.\.\.|…)\s*$/.test(rawSuffix);

      const prefix = rawPrefix.replace(/^\s*(?:\.\.\.|…)/, "");
      const suffix = rawSuffix.replace(/(?:\.\.\.|…)\s*$/, "");

      if (newText.trim() && (prefix.trim() || suffix.trim())) {
        return {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          mode: "context",
          header,
          prefix,
          newText,
          suffix,
          hasLeadingEllipsis,
          hasTrailingEllipsis,
          hostEl,
          createdAt: Date.now(),
        };
      }
    }

    return null;
  }

  /**
   * Strips Grammarly's leading/trailing truncation ellipses ("..." or "…")
   * when both oldText and newText share them, while preserving real edits to ellipses.
   */
  function stripSharedEllipses(oldText, newText) {
    let nextOld = stripInvisibleChars(oldText);
    let nextNew = stripInvisibleChars(newText);

    const leadOld = nextOld.match(/^(?:\.{3}|\u2026)\s*/);
    const leadNew = nextNew.match(/^(?:\.{3}|\u2026)\s*/);
    if (leadOld && leadNew) {
      nextOld = nextOld.slice(leadOld[0].length);
      nextNew = nextNew.slice(leadNew[0].length);
    }

    const trailOld = nextOld.match(/\s*(?:\.{3}|\u2026)$/);
    const trailNew = nextNew.match(/\s*(?:\.{3}|\u2026)$/);
    if (trailOld && trailNew) {
      nextOld = nextOld.slice(0, nextOld.length - trailOld[0].length);
      nextNew = nextNew.slice(0, nextNew.length - trailNew[0].length);
    }

    return {
      oldText: nextOld.trim(),
      newText: nextNew.trim(),
    };
  }

  function parseSuggestionFromCard(rawItems, hostEl, options = {}) {
    const skipHeader = options.skipHeader !== false;
    const headerEl = skipHeader ? rawItems[0]?.el || null : null;
    const header = rawItems[0]?.rawText?.trim() || "";
    const bodyItems = skipHeader ? rawItems.slice(1) : rawItems;
    if (bodyItems.length === 0) return null;

    const strikeItems = bodyItems.filter((item) => item.style.strikethrough);
    const nonStrikeItems = bodyItems.filter(
      (item) => !item.style.strikethrough,
    );

    if (strikeItems.length > 0) {
      let oldText = "";
      let newText = "";

      const diffContainer = findDiffContainer(
        strikeItems,
        nonStrikeItems,
        headerEl,
      );
      if (diffContainer) {
        const diff = extractDiffFromContainer(diffContainer, headerEl);
        oldText = diff.oldText;
        newText = diff.newText;
      } else {
        const filteredNew = nonStrikeItems.filter(
          (i) => !PROMO_TEXT_PATTERN.test(i.rawText),
        );
        oldText = joinTextNodesVisually(
          strikeItems.map((i) => ({ node: i.node, text: i.rawText })),
        );
        newText = joinTextNodesVisually(
          filteredNew.map((i) => ({ node: i.node, text: i.rawText })),
        );
      }

      ({ oldText, newText } = stripSharedEllipses(oldText, newText));

      if (oldText && oldText !== newText) {
        return {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          mode: "diff",
          header,
          oldText,
          newText,
          hostEl,
          createdAt: Date.now(),
        };
      }
    }

    return parseContextSuggestion(bodyItems, headerEl, header, hostEl);
  }

  function isIgnoredClickTarget(event) {
    const path =
      typeof event.composedPath === "function"
        ? event.composedPath()
        : [event.target];
    for (const node of path) {
      if (!(node instanceof HTMLElement)) continue;
      const label = (
        node.getAttribute("aria-label") ||
        node.textContent ||
        ""
      ).trim();
      if (label && IGNORE_CLICK_PATTERN.test(label)) return true;
      if (
        node.tagName === "BUTTON" &&
        /dismiss|ignore|close|dictionary|see more/i.test(label)
      ) {
        return true;
      }
    }
    return false;
  }

  function resolveReplacementForTarget(target, suggestion) {
    if (!target || !suggestion) return null;
    if (suggestion.mode === "context") {
      return buildContextReplacement(target, suggestion);
    }
    return buildReplacement(target, suggestion.oldText, suggestion.newText);
  }

  function clearCard(hostEl) {
    if (hostEl) {
      activeSuggestions.delete(hostEl);
    }
  }

  async function applySuggestion(suggestion, targetOverride = null) {
    if (!suggestion) {
      console.warn(`${LOG_PREFIX} No suggestion provided.`);
      return { ok: false, reason: "missingSuggestion" };
    }

    const hostEl = suggestion.hostEl;
    if (hostEl && applyingHosts.has(hostEl)) {
      return { ok: false, reason: "alreadyApplying" };
    }

    let target = targetOverride || getActiveEditable();
    let replacement = resolveReplacementForTarget(target, suggestion);

    if (!replacement && !targetOverride) {
      for (const candidate of getVisibleEditables()) {
        const match = resolveReplacementForTarget(candidate, suggestion);
        if (match) {
          target = candidate;
          replacement = match;
          break;
        }
      }
    }

    if (!target) {
      console.warn(`${LOG_PREFIX} Failed (noEditableTarget)`, suggestion);
      return { ok: false, reason: "noEditableTarget" };
    }

    if (!replacement) {
      console.warn(`${LOG_PREFIX} Failed (textNotFound)`, {
        suggestion,
        target,
      });
      return { ok: false, reason: "textNotFound" };
    }

    if (hostEl) applyingHosts.add(hostEl);
    try {
      const result = await executeReplacement(target, replacement);
      if (result.ok) {
        activeSuggestions.delete(hostEl);
        console.log(`${LOG_PREFIX} Replacement applied:`, result.context);
      }
      return result;
    } finally {
      if (hostEl) applyingHosts.delete(hostEl);
    }
  }

  async function applyAll(targetOverride = null) {
    const entries = Array.from(activeSuggestions.values());
    const results = [];

    for (const suggestion of entries) {
      const res = await applySuggestion(suggestion, targetOverride);
      results.push({
        id: suggestion.id,
        mode: suggestion.mode,
        newText: suggestion.newText,
        ...res,
      });
      await new Promise((r) => setTimeout(r, 0));
    }

    return results;
  }

  function attachClickInterceptor(hostEl) {
    if (!hostEl || boundHosts.has(hostEl)) return;
    boundHosts.add(hostEl);

    hostEl.addEventListener(
      "click",
      (event) => {
        const suggestion = activeSuggestions.get(hostEl);
        if (!suggestion) return;
        if (isIgnoredClickTarget(event)) return;

        if (STOP_ORIGINAL_CLICK) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }

        applySuggestion(suggestion);
      },
      true,
    );
  }

  function registerCard(rawItems, hostEl, options = {}) {
    activeSuggestions.delete(hostEl);

    const suggestion = parseSuggestionFromCard(rawItems, hostEl, options);
    if (!suggestion) {
      console.warn(`${LOG_PREFIX} Could not parse card:`, rawItems);
      return null;
    }

    activeSuggestions.set(hostEl, suggestion);
    attachClickInterceptor(hostEl);

    console.log(`${LOG_PREFIX} Registered suggestion:`, {
      mode: suggestion.mode,
      header: suggestion.header,
      ...(suggestion.mode === "context"
        ? {
            prefix: suggestion.prefix,
            newText: suggestion.newText,
            suffix: suggestion.suffix,
          }
        : { oldText: suggestion.oldText, newText: suggestion.newText }),
    });

    return suggestion;
  }

  Engine.suggestions = {
    parseSuggestionFromCard,
    registerCard,
    clearCard,
    applySuggestion,
    applyAll,
    getActiveSuggestions: () => Array.from(activeSuggestions.values()),
  };
})();
