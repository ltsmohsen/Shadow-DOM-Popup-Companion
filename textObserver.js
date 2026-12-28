(() => {
  const Engine = (window.__ShadowPopupEngine =
    window.__ShadowPopupEngine || {});

  const TEXT_INPUT_TYPES = new Set([
    "",
    "text",
    "search",
    "url",
    "tel",
    "email",
  ]);
  const IGNORED_SHADOW_HOSTS = new Set([
    "GRAMMARLY-POPUPS",
    "GRAMMARLY-DESKTOP-INTEGRATION",
  ]);

  let lastFocusedEditable = null;

  function resolveEditableRoot(node) {
    if (!node) return null;
    let el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    if (!(el instanceof HTMLElement)) return null;

    if (el.tagName === "TEXTAREA") {
      return el.disabled || el.readOnly ? null : el;
    }

    if (el.tagName === "INPUT") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      return TEXT_INPUT_TYPES.has(type) && !el.disabled && !el.readOnly
        ? el
        : null;
    }

    if (el.isContentEditable) {
      let root = el;
      while (root.parentElement && root.parentElement.isContentEditable) {
        root = root.parentElement;
      }
      return root;
    }

    return null;
  }

  function getDeepActiveElement(root = document) {
    let active = root.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return active;
  }

  function recordFocusFromEvent(event) {
    const path =
      typeof event.composedPath === "function"
        ? event.composedPath()
        : [event.target];
    for (const node of path) {
      const editable = resolveEditableRoot(node);
      if (editable) {
        lastFocusedEditable = editable;
        return;
      }
    }
  }

  document.addEventListener("focusin", recordFocusFromEvent, true);
  document.addEventListener("input", recordFocusFromEvent, true);
  document.addEventListener("pointerdown", recordFocusFromEvent, true);
  document.addEventListener("keydown", recordFocusFromEvent, true);

  // Capture any field that was already focused before document_idle
  lastFocusedEditable = resolveEditableRoot(getDeepActiveElement());

  function getActiveEditable() {
    const current = resolveEditableRoot(getDeepActiveElement());
    if (current) {
      lastFocusedEditable = current;
      return current;
    }
    if (lastFocusedEditable && lastFocusedEditable.isConnected) {
      return lastFocusedEditable;
    }
    return null;
  }

  function isVisible(el) {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function collectEditables(root, results = [], seen = new Set()) {
    const selectors =
      'textarea, input, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]';
    for (const el of root.querySelectorAll(selectors)) {
      const resolved = resolveEditableRoot(el);
      if (resolved && !seen.has(resolved) && isVisible(resolved)) {
        seen.add(resolved);
        results.push(resolved);
      }
    }

    for (const el of root.querySelectorAll("*")) {
      if (IGNORED_SHADOW_HOSTS.has(el.tagName)) continue;
      if (el.shadowRoot) {
        collectEditables(el.shadowRoot, results, seen);
      }
    }
    return results;
  }

  /**
   * Fallback locator: scans visible editable elements on the page for one containing `oldText`.
   */
  function findEditableContainingText(oldText) {
    if (!oldText) return null;
    const candidates = collectEditables(document);
    if (candidates.length === 0) return null;

    const trimmed = oldText.trim();
    const fuzzyRegex = trimmed
      ? new RegExp(
          trimmed
            .split(/\s+/)
            .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("[\\s\\u00a0]+"),
          "i",
        )
      : null;

    for (const el of candidates) {
      const view = getPlaintextView(el);
      if (!view) continue;
      if (view.text.includes(oldText)) return el;
      if (view.text.toLowerCase().includes(oldText.toLowerCase())) return el;
      if (fuzzyRegex && fuzzyRegex.test(view.text)) return el;
    }

    return candidates.length === 1 ? candidates[0] : null;
  }

  function getPlaintextView(target) {
    if (!target || !target.isConnected) return null;

    if (target.tagName === "TEXTAREA" || target.tagName === "INPUT") {
      return {
        type: target.tagName.toLowerCase(),
        element: target,
        text: target.value,
        nodes: [],
      };
    }

    if (target.isContentEditable) {
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT, {
        acceptNode(textNode) {
          const parent = textNode.parentElement;
          if (!parent || parent.closest("script, style, noscript")) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });

      const nodes = [];
      let text = "";

      while (walker.nextNode()) {
        const node = walker.currentNode;
        const val = node.nodeValue || "";
        const start = text.length;
        text += val;
        nodes.push({ node, start, end: text.length });
      }

      return {
        type: "contenteditable",
        element: target,
        text,
        nodes,
      };
    }

    return null;
  }

  function mapOffsetToNode(view, index, isEnd = false) {
    if (!view || view.type !== "contenteditable" || view.nodes.length === 0) {
      return null;
    }

    for (const entry of view.nodes) {
      if (isEnd) {
        if (
          index >= entry.start &&
          index <= entry.end &&
          (index > entry.start || entry.start === entry.end)
        ) {
          return { node: entry.node, offset: index - entry.start };
        }
      } else {
        if (index >= entry.start && index < entry.end) {
          return { node: entry.node, offset: index - entry.start };
        }
      }
    }

    const last = view.nodes[view.nodes.length - 1];
    if (index === last.end) {
      return { node: last.node, offset: last.end - last.start };
    }

    return null;
  }

  function buildDomRange(view, start, end) {
    if (!view || view.type !== "contenteditable") return null;
    if (start < 0 || end < start || end > view.text.length) return null;

    const startPos = mapOffsetToNode(view, start, false);
    const endPos = mapOffsetToNode(view, end, start !== end);
    if (!startPos || !endPos) return null;

    const range = document.createRange();
    range.setStart(startPos.node, startPos.offset);
    range.setEnd(endPos.node, endPos.offset);
    return range;
  }

  function getNodeFragments(view, start, end) {
    if (!view || view.type !== "contenteditable") return [];
    const fragments = [];

    for (const entry of view.nodes) {
      if (entry.end <= start || entry.start >= end) continue;
      const globalStart = Math.max(entry.start, start);
      const globalEnd = Math.min(entry.end, end);
      if (globalEnd <= globalStart) continue;

      fragments.push({
        node: entry.node,
        globalStart,
        globalEnd,
        localStart: globalStart - entry.start,
        localEnd: globalEnd - entry.start,
        text: view.text.slice(globalStart, globalEnd),
      });
    }

    return fragments;
  }

  function getCaretOffset(target) {
    const view = getPlaintextView(target);
    if (!view) return null;

    if (view.type === "textarea" || view.type === "input") {
      return typeof target.selectionStart === "number"
        ? target.selectionStart
        : null;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    if (!target.contains(range.startContainer)) return null;

    for (const entry of view.nodes) {
      if (entry.node === range.startContainer) {
        return entry.start + range.startOffset;
      }
    }

    // Handle Element startContainer (common in contenteditable when caret is on a block boundary)
    const caretRange = document.createRange();
    caretRange.setStart(range.startContainer, range.startOffset);
    caretRange.collapse(true);
    for (const entry of view.nodes) {
      if (caretRange.comparePoint(entry.node, 0) >= 0) {
        return entry.start;
      }
    }
    return view.text.length;
  }

  Engine.textObserver = {
    resolveEditableRoot,
    getActiveEditable,
    findEditableContainingText,
    getVisibleEditables: () => collectEditables(document),
    getPlaintextView,
    mapOffsetToNode,
    buildDomRange,
    getNodeFragments,
    getCaretOffset,
  };
})();
