(() => {
  'use strict';

  const LOADED_FLAG = '__siteFaviconExtensionLoaded';
  if (globalThis[LOADED_FLAG]) return;
  globalThis[LOADED_FLAG] = true;

  const STORAGE_KEY = 'favicons';
  const CUSTOM_ATTR = 'data-site-favicon-extension';
  const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
  const IS_WEB_PAGE = location.protocol === 'http:' || location.protocol === 'https:';
  const ORIGIN = IS_WEB_PAGE ? location.origin : null;

  function getUnsupportedReason() {
    if ((document.contentType || '').toLowerCase() === 'application/pdf') {
      return 'pdf';
    }
    const root = document.documentElement;
    if (root && root.namespaceURI !== HTML_NAMESPACE) {
      return 'document';
    }
    return null;
  }

  // Answer the popup so it can tell whether this page can be customized.
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== 'SITE_FAVICON_PING') return false;
    const unsupportedReason = IS_WEB_PAGE ? getUnsupportedReason() : 'page';
    sendResponse({
      ok: true,
      applicable: unsupportedReason === null,
      reason: unsupportedReason,
      origin: ORIGIN
    });
    return false;
  });

  if (!IS_WEB_PAGE || getUnsupportedReason() !== null) return;

  /** @type {{ dataUrl: string, name?: string, updatedAt?: number } | null} */
  let custom = null;
  /** @type {HTMLLinkElement | null} */
  let customLink = null;
  /** @type {MutationObserver | null} */
  let observer = null;
  let scheduled = false;

  /**
   * Original attributes of page-owned icon links that we temporarily point at
   * the custom image. Keyed by element.
   * @type {Map<HTMLLinkElement, { href: string | null, type: string | null, sizes: string | null, media: string | null, lastAppliedHref: string | null }>}
   */
  const tracked = new Map();

  function isValidEntry(entry) {
    return Boolean(
      entry &&
      typeof entry === 'object' &&
      typeof entry.dataUrl === 'string' &&
      entry.dataUrl.startsWith('data:image/')
    );
  }

  function hasIconRel(link) {
    const rel = link.getAttribute('rel');
    if (!rel) return false;
    return rel.toLowerCase().split(/\s+/).includes('icon');
  }

  function restoreAttribute(element, name, value) {
    if (value === null) {
      element.removeAttribute(name);
    } else {
      element.setAttribute(name, value);
    }
  }

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver(onMutations);
    observer.observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['rel', 'href', 'type', 'sizes', 'media']
    });
  }

  function scheduleEnforce() {
    if (scheduled || !custom) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (custom) enforce();
    });
  }

  function subtreeHasLink(node) {
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const element = /** @type {Element} */ (node);
    if (element.tagName === 'LINK') return true;
    return element.getElementsByTagName('link').length > 0;
  }

  function subtreeHasHead(node) {
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const element = /** @type {Element} */ (node);
    if (element.tagName === 'HEAD') return true;
    return element.getElementsByTagName('head').length > 0;
  }

  function onMutations(records) {
    let relevant = false;

    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.target && record.target.nodeName === 'LINK') {
          relevant = true;
          break;
        }
        continue;
      }

      for (const node of record.addedNodes) {
        if (subtreeHasLink(node) || subtreeHasHead(node)) {
          relevant = true;
          break;
        }
      }
      if (relevant) break;

      if (customLink) {
        for (const node of record.removedNodes) {
          if (node === customLink) {
            relevant = true;
            break;
          }
          if (
            node.nodeType === Node.ELEMENT_NODE &&
            typeof node.contains === 'function' &&
            node.contains(customLink)
          ) {
            relevant = true;
            break;
          }
        }
      }
      if (relevant) break;
    }

    if (relevant) scheduleEnforce();
  }

  /**
   * Point a page-owned favicon link at the custom image while remembering how
   * to put it back when the custom favicon is removed.
   */
  function adoptLink(link, dataUrl) {
    let original = tracked.get(link);

    if (!original) {
      original = {
        href: link.getAttribute('href'),
        type: link.getAttribute('type'),
        sizes: link.getAttribute('sizes'),
        media: link.getAttribute('media'),
        lastAppliedHref: null
      };
      tracked.set(link, original);
    } else {
      const currentHref = link.getAttribute('href');
      // A different href than the one we last wrote means the page changed it.
      if (
        original.lastAppliedHref !== null &&
        currentHref !== original.lastAppliedHref
      ) {
        original.href = currentHref;
      }
      const currentType = link.getAttribute('type');
      if (currentType !== 'image/png') {
        original.type = currentType;
      }
      if (link.hasAttribute('sizes')) {
        original.sizes = link.getAttribute('sizes');
      }
      if (link.hasAttribute('media')) {
        original.media = link.getAttribute('media');
      }
    }

    if (link.getAttribute('href') !== dataUrl) {
      link.setAttribute('href', dataUrl);
    }
    if (link.getAttribute('type') !== 'image/png') {
      link.setAttribute('type', 'image/png');
    }
    if (link.hasAttribute('sizes')) {
      link.removeAttribute('sizes');
    }
    if (link.hasAttribute('media')) {
      link.removeAttribute('media');
    }

    original.lastAppliedHref = dataUrl;
  }

  function createCustomLink(dataUrl) {
    const link = document.createElement('link');
    link.setAttribute(CUSTOM_ATTR, '1');
    link.setAttribute('rel', 'icon');
    link.setAttribute('type', 'image/png');
    link.setAttribute('href', dataUrl);
    return link;
  }

  function enforce() {
    scheduled = false;
    if (!custom) return;

    const root = document.documentElement;
    if (!root) return;

    const dataUrl = custom.dataUrl;

    // Make every favicon link the page owns show our image too. This keeps the
    // override in place when sites swap icons dynamically.
    const links = document.querySelectorAll('link[rel]');
    for (const link of links) {
      if (link.hasAttribute(CUSTOM_ATTR)) continue;
      if (hasIconRel(link)) {
        adoptLink(/** @type {HTMLLinkElement} */ (link), dataUrl);
      }
    }

    // Keep one dedicated link as a fallback for pages that have no icon link
    // of their own, or remove ours.
    if (!customLink) {
      customLink = createCustomLink(dataUrl);
    } else {
      if (customLink.getAttribute('href') !== dataUrl) {
        customLink.setAttribute('href', dataUrl);
      }
      if (customLink.getAttribute('rel') !== 'icon') {
        customLink.setAttribute('rel', 'icon');
      }
      if (customLink.getAttribute('type') !== 'image/png') {
        customLink.setAttribute('type', 'image/png');
      }
      if (customLink.hasAttribute('sizes')) {
        customLink.removeAttribute('sizes');
      }
      if (customLink.hasAttribute('media')) {
        customLink.removeAttribute('media');
      }
    }

    const parent = document.head || root;
    if (customLink.parentNode !== parent) {
      parent.appendChild(customLink);
    }
  }

  function teardown() {
    scheduled = false;

    if (observer) {
      observer.disconnect();
      observer = null;
    }

    if (customLink) {
      customLink.remove();
      customLink = null;
    }
    document.querySelectorAll(`link[${CUSTOM_ATTR}]`).forEach((link) => link.remove());

    for (const [link, original] of tracked) {
      // Disconnected nodes no longer affect the page; leave them alone.
      if (!link.isConnected) continue;
      restoreAttribute(link, 'href', original.href);
      restoreAttribute(link, 'type', original.type);
      restoreAttribute(link, 'sizes', original.sizes);
      restoreAttribute(link, 'media', original.media);
    }
    tracked.clear();
  }

  function setCustom(entry) {
    if (!isValidEntry(entry)) {
      custom = null;
      teardown();
      return;
    }

    custom = entry;
    startObserver();
    enforce();
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
    const favicons = changes[STORAGE_KEY].newValue;
    const entry =
      favicons && typeof favicons === 'object' ? favicons[ORIGIN] : null;
    setCustom(entry || null);
  });

  chrome.storage.local.get(STORAGE_KEY, (result) => {
    if (chrome.runtime.lastError) return;
    const favicons = result && result[STORAGE_KEY];
    const entry =
      favicons && typeof favicons === 'object' ? favicons[ORIGIN] : null;
    setCustom(entry || null);
  });
})();
