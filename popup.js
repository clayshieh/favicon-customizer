'use strict';

const STORAGE_KEY = 'favicons';
const ICON_SIZE = 64;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 50_000_000;
const MAX_IMAGE_SIDE = 20_000;
const MAX_SVG_SIDE = 100_000;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg|ico|bmp|avif)$/i;

const ERRORS = {
  emptyFile: 'That file is empty. Choose an image file to use as a favicon.',
  tooLarge: 'That file is over 10 MB. Choose a smaller image.',
  notImage: "That file isn't an image. Choose a PNG, JPG, WebP, GIF, SVG, or ICO file.",
  tooManyPixels: "That image's dimensions are too large to process. Try a smaller image.",
  decode: "We couldn't read that image. Try a PNG, JPG, WebP, GIF, SVG, or ICO file.",
  emptyImage: "That image is fully transparent, so it wouldn't show up as a favicon. Try a different image.",
  process: "We couldn't process that image. Try exporting it as a PNG and uploading it again.",
  unknown: 'Something went wrong while processing that image. Please try again.'
};

class FaviconError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FaviconError';
  }
}

const el = {
  loadingView: document.getElementById('loading-view'),
  unsupportedView: document.getElementById('unsupported-view'),
  unsupportedReason: document.getElementById('unsupported-reason'),
  mainView: document.getElementById('main-view'),
  siteAvatar: document.getElementById('site-avatar'),
  siteHost: document.getElementById('site-host'),
  siteOrigin: document.getElementById('site-origin'),
  stateChip: document.getElementById('state-chip'),
  processingView: document.getElementById('processing-view'),
  emptyState: document.getElementById('empty-state'),
  dropzone: document.getElementById('dropzone'),
  activeState: document.getElementById('active-state'),
  previewPanel: document.getElementById('preview-panel'),
  previewImg: document.getElementById('preview-img'),
  previewFile: document.getElementById('preview-file'),
  replaceBtn: document.getElementById('replace-btn'),
  removeBtn: document.getElementById('remove-btn'),
  errorBox: document.getElementById('error-box'),
  errorText: document.getElementById('error-text'),
  fileInput: document.getElementById('file-input'),
  srStatus: document.getElementById('sr-status')
};

const state = {
  view: 'loading',
  unsupportedReason: '',
  tabId: null,
  site: null,
  entry: null,
  busy: false,
  locked: false,
  error: null
};

// Whether the file picker was opened from the keyboard (so we should show a
// focus ring when focus is restored after processing).
let focusAfterProcessingMode = false;

function render() {
  el.loadingView.hidden = state.view !== 'loading';
  el.unsupportedView.hidden = state.view !== 'unsupported';
  el.mainView.hidden = state.view !== 'ready';
  el.unsupportedReason.textContent = state.unsupportedReason;

  if (state.view !== 'ready' || !state.site) return;

  const { hostname, origin } = state.site;
  const entry = state.entry;
  const hasEntry = Boolean(entry);

  el.siteHost.textContent = hostname;
  el.siteHost.title = hostname;
  el.siteOrigin.textContent = origin;
  el.siteOrigin.title = origin;

  const letterSource = hostname.replace(/^www\./i, '') || hostname;
  el.siteAvatar.textContent = (letterSource.charAt(0) || '?').toUpperCase();
  el.siteAvatar.style.setProperty('--site-hue', String(hashString(hostname) % 360));

  el.stateChip.textContent = hasEntry ? 'Custom' : 'Default';
  el.stateChip.classList.toggle('state-chip-custom', hasEntry);

  el.processingView.hidden = !state.busy;
  el.emptyState.hidden = state.busy || hasEntry;
  el.activeState.hidden = state.busy || !hasEntry;

  if (hasEntry) {
    if (el.previewImg.getAttribute('src') !== entry.dataUrl) {
      el.previewImg.src = entry.dataUrl;
    }
    el.previewImg.alt = `Custom favicon for ${hostname}`;
    el.previewFile.textContent = entry.name || 'Custom image';
    el.previewFile.title = entry.name || 'Custom image';
  }

  el.errorBox.hidden = !state.error;
  el.errorText.textContent = state.error || '';
}

function showUnsupported(reason) {
  state.view = 'unsupported';
  state.unsupportedReason = reason;
  state.busy = false;
  state.locked = false;
  state.error = null;
  clearDragState();
  render();
}

const MISSING_URL_REASON =
  "Chrome doesn't let extensions customize this page. It may be a built-in browser page, a PDF, or a local file.";

function parseSiteFromUrl(rawUrl) {
  if (!rawUrl) {
    return { ok: false, reason: MISSING_URL_REASON };
  }

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: MISSING_URL_REASON };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    if (url.protocol === 'file:') {
      return {
        ok: false,
        reason: "Local files aren't supported. Open the site on the web (http or https) and try again."
      };
    }
    if (
      url.protocol === 'chrome:' ||
      url.protocol === 'edge:' ||
      url.protocol === 'about:' ||
      url.protocol === 'chrome-extension:' ||
      url.protocol === 'chrome-search:' ||
      url.protocol === 'chrome-untrusted:' ||
      url.protocol === 'devtools:' ||
      url.protocol === 'view-source:'
    ) {
      return {
        ok: false,
        reason: "Chrome doesn't let extensions change favicons on built-in browser pages or the New Tab page."
      };
    }
    return { ok: false, reason: 'Only regular websites using http or https can be customized.' };
  }

  if (
    url.hostname === 'chromewebstore.google.com' ||
    (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore'))
  ) {
    return {
      ok: false,
      reason: 'Chrome blocks extensions from running on the Chrome Web Store.'
    };
  }

  return { ok: true, origin: url.origin, hostname: url.hostname };
}

function pingTab(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    try {
      chrome.tabs.sendMessage(tabId, { type: 'SITE_FAVICON_PING' }, (response) => {
        if (chrome.runtime.lastError) {
          finish(null);
          return;
        }
        finish(response && response.ok ? response : null);
      });
    } catch {
      finish(null);
    }
  });
}

async function ensureContentScript(tabId) {
  // Tabs that were already open before the extension was installed or
  // reloaded won't have the content script yet, so inject it on demand.
  let response = await pingTab(tabId, 500);

  if (!response) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js']
      });
    } catch {
      return {
        ok: false,
        reason:
          "Chrome blocks extensions from changing the favicon on this page. This usually happens on browser pages, the Chrome Web Store, or PDF files."
      };
    }
    response = await pingTab(tabId, 1200);
  }

  if (!response) {
    return {
      ok: false,
      reason: "Chrome isn't letting this page be customized. Try reloading it, then open this popup again."
    };
  }

  if (!response.applicable) {
    if (response.reason === 'pdf') {
      return {
        ok: false,
        reason: "Chrome's built-in PDF viewer doesn't let extensions change its favicon."
      };
    }
    return {
      ok: false,
      reason: "This type of page doesn't support custom favicons. Only standard web pages can be customized."
    };
  }

  return { ok: true, origin: response.origin || null };
}

async function readFavicons() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const favicons = result && result[STORAGE_KEY];
  return favicons && typeof favicons === 'object' && !Array.isArray(favicons) ? favicons : {};
}

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.dataUrl !== 'string' || !entry.dataUrl.startsWith('data:image/')) return null;
  return {
    dataUrl: entry.dataUrl,
    name: typeof entry.name === 'string' && entry.name.trim() ? entry.name : 'Custom image',
    updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0
  };
}

async function saveEntry(origin, entry) {
  const favicons = await readFavicons();
  await chrome.storage.local.set({ [STORAGE_KEY]: { ...favicons, [origin]: entry } });
}

async function deleteEntry(origin) {
  const favicons = await readFavicons();
  if (!Object.prototype.hasOwnProperty.call(favicons, origin)) return;
  const next = { ...favicons };
  delete next[origin];
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Image could not be decoded'));
    image.src = src;
  });
}

function cleanFileName(name) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) return 'Custom image';
  return trimmed.length > 120 ? `${trimmed.slice(0, 119)}…` : trimmed;
}

async function prepareFavicon(file) {
  if (!file || file.size === 0) throw new FaviconError(ERRORS.emptyFile);
  if (file.size > MAX_FILE_BYTES) throw new FaviconError(ERRORS.tooLarge);

  const name = typeof file.name === 'string' ? file.name : '';
  const type = (file.type || '').toLowerCase();
  const looksLikeImage = type.startsWith('image/') || IMAGE_EXT_RE.test(name);
  if (!looksLikeImage) throw new FaviconError(ERRORS.notImage);

  const isSvg = type === 'image/svg+xml' || /\.svg$/i.test(name);
  const objectUrl = URL.createObjectURL(file);

  try {
    let image;
    try {
      image = await loadImage(objectUrl);
    } catch {
      throw new FaviconError(ERRORS.decode);
    }

    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new FaviconError(ERRORS.decode);

    const sideLimit = isSvg ? MAX_SVG_SIDE : MAX_IMAGE_SIDE;
    if (
      width > sideLimit ||
      height > sideLimit ||
      (!isSvg && width * height > MAX_IMAGE_PIXELS)
    ) {
      throw new FaviconError(ERRORS.tooManyPixels);
    }

    const canvas = document.createElement('canvas');
    canvas.width = ICON_SIZE;
    canvas.height = ICON_SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw new FaviconError(ERRORS.process);

    context.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';

    // Fit the whole image inside the square, centered, preserving its aspect
    // ratio and any transparency.
    const scale = Math.min(ICON_SIZE / width, ICON_SIZE / height);
    const drawWidth = width * scale;
    const drawHeight = height * scale;
    context.drawImage(
      image,
      (ICON_SIZE - drawWidth) / 2,
      (ICON_SIZE - drawHeight) / 2,
      drawWidth,
      drawHeight
    );

    let pixels;
    try {
      pixels = context.getImageData(0, 0, ICON_SIZE, ICON_SIZE).data;
    } catch {
      throw new FaviconError(ERRORS.process);
    }

    let hasVisiblePixel = false;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] !== 0) {
        hasVisiblePixel = true;
        break;
      }
    }
    if (!hasVisiblePixel) throw new FaviconError(ERRORS.emptyImage);

    let dataUrl;
    try {
      dataUrl = canvas.toDataURL('image/png');
    } catch {
      throw new FaviconError(ERRORS.process);
    }
    if (!dataUrl.startsWith('data:image/png;base64,')) {
      throw new FaviconError(ERRORS.process);
    }

    return { dataUrl, name: cleanFileName(name) };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function hashString(value) {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

function hasFiles(event) {
  const types = event.dataTransfer && event.dataTransfer.types;
  if (!types) return false;
  for (let index = 0; index < types.length; index += 1) {
    if (types[index] === 'Files') return true;
  }
  return false;
}

function clearDragState() {
  el.dropzone.classList.remove('is-dragging');
  el.previewPanel.classList.remove('is-dragging');
}

function openFilePicker(focusVisible) {
  if (state.view !== 'ready' || state.busy || state.locked) return;
  clearDragState();
  focusAfterProcessingMode = Boolean(focusVisible);
  el.fileInput.value = '';
  el.fileInput.click();
}

async function handleFile(file) {
  if (state.view !== 'ready' || state.busy || state.locked || !state.site) return;

  // Reset immediately so picking the same file again still fires "change".
  el.fileInput.value = '';

  const focusVisible = focusAfterProcessingMode;
  focusAfterProcessingMode = false;

  state.busy = true;
  state.error = null;
  clearDragState();
  el.srStatus.textContent = 'Processing image.';
  render();

  let prepared;
  try {
    prepared = await prepareFavicon(file);
  } catch (error) {
    state.busy = false;
    state.error = error instanceof FaviconError ? error.message : ERRORS.unknown;
    render();
    el.srStatus.textContent = 'The image could not be used.';
    focusAfterProcessing(focusVisible);
    return;
  }

  const entry = {
    dataUrl: prepared.dataUrl,
    name: prepared.name,
    updatedAt: Date.now()
  };

  try {
    await saveEntry(state.site.origin, entry);
  } catch {
    state.busy = false;
    state.error = "The image was processed, but the favicon couldn't be saved. Please try again.";
    render();
    el.srStatus.textContent = 'The favicon could not be saved.';
    focusAfterProcessing(focusVisible);
    return;
  }

  state.entry = entry;
  state.busy = false;
  render();
  el.srStatus.textContent = `Custom favicon applied to ${state.site.hostname}.`;
  el.replaceBtn.focus({ preventScroll: true, focusVisible });
}

function focusAfterProcessing(focusVisible) {
  const options = { preventScroll: true, focusVisible: Boolean(focusVisible) };
  if (state.entry) {
    el.replaceBtn.focus(options);
  } else {
    el.dropzone.focus(options);
  }
}

async function handleRemove(focusVisible) {
  if (state.view !== 'ready' || state.busy || state.locked || !state.site || !state.entry) {
    return;
  }

  state.locked = true;
  try {
    await deleteEntry(state.site.origin);
  } catch {
    state.locked = false;
    state.error = "The favicon couldn't be removed. Please try again.";
    render();
    el.srStatus.textContent = 'The favicon could not be removed.';
    return;
  }

  state.locked = false;
  state.entry = null;
  state.error = null;
  clearDragState();
  render();
  el.srStatus.textContent = `Custom favicon removed from ${state.site.hostname}.`;
  el.dropzone.focus({ preventScroll: true, focusVisible: Boolean(focusVisible) });
}

function bindEvents() {
  el.fileInput.addEventListener('change', () => {
    const file = el.fileInput.files && el.fileInput.files[0];
    if (file) handleFile(file);
  });

  el.dropzone.addEventListener('click', (event) => openFilePicker(event.detail === 0));
  el.dropzone.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.repeat) return;
    event.preventDefault();
    openFilePicker(true);
  });

  el.replaceBtn.addEventListener('click', (event) => openFilePicker(event.detail === 0));
  el.removeBtn.addEventListener('click', (event) => handleRemove(event.detail === 0));

  for (const zone of [el.dropzone, el.previewPanel]) {
    zone.addEventListener('dragenter', (event) => {
      if (!hasFiles(event) || state.busy || state.locked) return;
      event.preventDefault();
      zone.classList.add('is-dragging');
    });

    zone.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      const blocked = state.busy || state.locked;
      event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
      if (!blocked) zone.classList.add('is-dragging');
    });

    zone.addEventListener('dragleave', (event) => {
      if (event.relatedTarget && zone.contains(event.relatedTarget)) return;
      zone.classList.remove('is-dragging');
    });

    zone.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      clearDragState();
      if (state.busy || state.locked) return;
      const files = event.dataTransfer && event.dataTransfer.files;
      if (files && files.length > 0) {
        focusAfterProcessingMode = false;
        handleFile(files[0]);
      }
    });
  }

  // Stop a dropped file from navigating the popup if it lands outside a zone.
  window.addEventListener('dragover', (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (hasFiles(event)) event.preventDefault();
  });
}

async function init() {
  bindEvents();
  render();

  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch {
    showUnsupported("We couldn't inspect the current tab. Close this popup and try again.");
    return;
  }

  if (!tab || typeof tab.id !== 'number') {
    showUnsupported('No active tab was found. Open a website and try again.');
    return;
  }

  const parsed = parseSiteFromUrl(tab.url);
  if (!parsed.ok) {
    showUnsupported(parsed.reason);
    return;
  }

  const access = await ensureContentScript(tab.id);
  if (!access.ok) {
    showUnsupported(access.reason);
    return;
  }

  let site = { origin: parsed.origin, hostname: parsed.hostname };
  if (access.origin) {
    try {
      const liveUrl = new URL(access.origin);
      if (liveUrl.protocol === 'http:' || liveUrl.protocol === 'https:') {
        site = { origin: liveUrl.origin, hostname: liveUrl.hostname };
      }
    } catch {
      // Keep the site parsed from the tab URL.
    }
  }

  let favicons;
  try {
    favicons = await readFavicons();
  } catch {
    showUnsupported("We couldn't read your saved favicons. Close this popup and try again.");
    return;
  }

  state.tabId = tab.id;
  state.site = site;
  state.entry = normalizeEntry(favicons[site.origin]);
  state.error = null;
  state.view = 'ready';
  render();
}

init().catch(() => {
  showUnsupported("Something went wrong while checking this page. Close this popup and try again.");
});
