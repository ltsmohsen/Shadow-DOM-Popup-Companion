const TARGET_HOST_SELECTOR = "grammarly-popups";
const DEBOUNCE_MS = 150;

const { registerCard, clearCard } = window.__ShadowPopupEngine.suggestions;

const POPUP_HANDLERS = {
  "pro suggestion": (items, hostEl, rawItems) => {
    registerCard(rawItems, hostEl);
  },
};

function handlePopup(items, hostEl, rawItems) {
  const firstText = items[0]?.text?.trim().toLowerCase();
  if (!firstText) {
    clearCard(hostEl);
    return;
  }

  const handler = POPUP_HANDLERS[firstText];
  if (handler) {
    handler(items, hostEl, rawItems);
  } else {
    // Free Grammarly cards (Fix spelling, Rephrase, Capitalize the word, etc.)
    // work natively—clear any previous Pro suggestion so we don't intercept clicks.
    clearCard(hostEl);
  }
}

const observedRoots = new WeakSet();

function getShadowRoot(el) {
  if (!(el instanceof HTMLElement)) return null;
  if (el.shadowRoot) return el.shadowRoot;
  if (chrome.dom?.openOrClosedShadowRoot) {
    return chrome.dom.openOrClosedShadowRoot(el);
  }
  return null;
}

function getCachedComputedStyle(el, styleCache) {
  let cs = styleCache.get(el);
  if (!cs) {
    cs = window.getComputedStyle(el);
    styleCache.set(el, cs);
  }
  return cs;
}

function getTextDecorations(startEl, styleCache) {
  const decorations = new Set();
  let el = startEl;

  while (el instanceof HTMLElement) {
    const line = getCachedComputedStyle(el, styleCache).textDecorationLine;
    if (line && line !== "none") {
      for (const token of line.split(" ")) {
        decorations.add(token);
      }
    }
    el = el.parentElement;
  }

  return decorations;
}

function getElementStyle(el, styleCache) {
  const cs = getCachedComputedStyle(el, styleCache);
  const weight = parseInt(cs.fontWeight, 10) || 400;
  const decorations = getTextDecorations(el, styleCache);

  return {
    color: cs.color,
    backgroundColor: cs.backgroundColor,
    fontSize: cs.fontSize,
    fontWeight: weight,
    bold: weight >= 600,
    italic: cs.fontStyle === "italic" || cs.fontStyle === "oblique",
    underline: decorations.has("underline"),
    strikethrough: decorations.has("line-through"),
  };
}

/**
 * Extracts both:
 * - `items`: trimmed/merged text for display & header routing
 * - `rawItems`: unmodified nodeValue segments for exact offset/string matching
 */
function extractContent(shadowRoot) {
  const walker = document.createTreeWalker(shadowRoot, NodeFilter.SHOW_TEXT, {
    acceptNode(textNode) {
      if (!textNode.nodeValue || !textNode.nodeValue.trim()) {
        return NodeFilter.FILTER_REJECT;
      }
      const parent = textNode.parentElement;
      if (!parent || parent.closest("script, style, noscript, svg")) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const items = [];
  const rawItems = [];
  const styleCache = new Map();
  let lastMatchEl = null;
  let lastStyleKey = "";

  while (walker.nextNode()) {
    const textNode = walker.currentNode;
    const immediateParent = textNode.parentElement;
    const matchEl = immediateParent.closest("strong, span");
    if (!matchEl) continue;

    const rawText = textNode.nodeValue; // Unmodified nodeValue
    const normalizedText = rawText.replace(/\s+/g, " ").trim();
    if (!normalizedText) continue;

    const style = getElementStyle(immediateParent, styleCache);
    const styleKey = JSON.stringify(style);

    // Raw path: never trims or injects spaces
    rawItems.push({
      tag: matchEl.tagName.toLowerCase(),
      rawText,
      style,
      el: immediateParent,
      node: textNode,
    });

    // Normalized path: preserves existing header/display behavior
    if (
      matchEl === lastMatchEl &&
      styleKey === lastStyleKey &&
      items.length > 0
    ) {
      items[items.length - 1].text += ` ${normalizedText}`;
    } else {
      items.push({
        tag: matchEl.tagName.toLowerCase(),
        text: normalizedText,
        style,
      });
      lastMatchEl = matchEl;
      lastStyleKey = styleKey;
    }
  }

  return { items, rawItems };
}

function stripBlurFilter(value) {
  if (!value || !value.includes("blur(")) return null;
  const cleaned = value.replace(/blur\([^)]*\)/g, "").trim();
  return cleaned || "none";
}

function unblurShadowRoot(shadowRoot) {
  const writes = [];

  // Pass 1 (read-only): collect computed styles without interleaving writes
  for (const el of shadowRoot.querySelectorAll("*")) {
    if (!(el instanceof HTMLElement)) continue;
    const cs = window.getComputedStyle(el);
    const nextFilter = stripBlurFilter(cs.filter);
    const nextBackdrop = stripBlurFilter(cs.backdropFilter);
    if (nextFilter || nextBackdrop) {
      writes.push({ el, nextFilter, nextBackdrop });
    }
  }

  // Pass 2 (write-only): apply style overrides in a single batch
  for (const { el, nextFilter, nextBackdrop } of writes) {
    if (nextFilter) {
      el.style.setProperty("filter", nextFilter, "important");
      el.style.setProperty("-webkit-filter", nextFilter, "important");
      el.style.setProperty("user-select", "text", "important");
    }
    if (nextBackdrop) {
      el.style.setProperty("backdrop-filter", nextBackdrop, "important");
      el.style.setProperty(
        "-webkit-backdrop-filter",
        nextBackdrop,
        "important",
      );
    }
  }

  return writes.length > 0;
}

function observeShadowRoot(shadowRoot, hostEl) {
  if (observedRoots.has(shadowRoot)) return;
  observedRoots.add(shadowRoot);

  let timerId = null;
  let lastSnapshot = "";

  const runExtraction = () => {
    const { items, rawItems } = extractContent(shadowRoot);
    if (items.length === 0) {
      lastSnapshot = "";
      clearCard(hostEl);
      return;
    }

    const snapshot = JSON.stringify(items);
    if (snapshot === lastSnapshot) return;
    lastSnapshot = snapshot;

    handlePopup(items, hostEl, rawItems);
  };

  const scheduleExtraction = () => {
    clearTimeout(timerId);
    timerId = setTimeout(runExtraction, DEBOUNCE_MS);
  };

  const shadowObserver = new MutationObserver((mutations) => {
    if (unblurShadowRoot(shadowRoot)) {
      // Drain our own style attribute mutations so they don't re-trigger the observer
      shadowObserver.takeRecords();
    }
    scheduleExtraction();

    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node instanceof HTMLElement) {
          scanForShadowHosts(node);
        }
      }
    }
  });

  shadowObserver.observe(shadowRoot, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "style"],
  });
  if (unblurShadowRoot(shadowRoot)) {
    shadowObserver.takeRecords();
  }
  runExtraction();
  scanForShadowHosts(shadowRoot);
}

function scanForShadowHosts(rootNode, allowDeferredRetry = false) {
  const selector = TARGET_HOST_SELECTOR || "*";
  const candidates = [];

  if (rootNode instanceof HTMLElement) {
    if (rootNode.matches(selector)) {
      candidates.push(rootNode);
    }
    candidates.push(...rootNode.querySelectorAll(selector));
  } else if (rootNode instanceof ShadowRoot) {
    candidates.push(...rootNode.querySelectorAll(selector));
  }

  for (const el of candidates) {
    const shadowRoot = getShadowRoot(el);
    if (shadowRoot) {
      observeShadowRoot(shadowRoot, el);
    } else if (allowDeferredRetry) {
      // attachShadow() may run asynchronously right after the host is inserted
      setTimeout(() => {
        const deferredRoot = getShadowRoot(el);
        if (deferredRoot) {
          observeShadowRoot(deferredRoot, el);
        }
      }, 100);
    }
  }
}

const pageObserver = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    for (const node of mutation.addedNodes) {
      if (!(node instanceof HTMLElement)) continue;
      scanForShadowHosts(node, true);
    }
  }
});

pageObserver.observe(document.documentElement, {
  childList: true,
  subtree: true,
});

scanForShadowHosts(document.documentElement);
