// =============================================================================
// AisleLooper — Main Application Controller (Zero-Build Offline PWA)
// Script load order: maps.js -> parser.js -> pricing.js -> sync.js -> app.js
// =============================================================================

(function (global) {
  'use strict';

  const CS = global.ClubShopper;
  if (!CS) {
    throw new Error('ClubShopper modules (maps.js, parser.js, pricing.js, sync.js) must load before app.js');
  }

  const {
    STORAGE_KEYS,
    STORES,
    ZONES,
    ZONE_MAP,
    getDefaultCoords,
    mirrorCoords,
    getCostcoSvg,
    getSamsSvg,
    computeRoute,
    encodeLayoutHash,
    decodeLayoutHash,
    DEFAULT_RAW_LIST,
    normalizeKey,
    singularizeKey,
    lookupCustomDict,
    lookupDictionary,
    parseRawLine,
    parseRawListText,
    formatMoney,
    parsePriceInput,
    isItemAvailable,
    getEffectivePrice,
    syncPriceOverride,
    computeComparison,
    computeStoreTotals,
    encodeListHash,
    decodeListHash,
    Sync
  } = CS;

  // Warm Market Precision store route strokes (harmonizes with styles.css tokens)
  const ROUTE_COLORS = {
    costco: '#0B559C',
    sams: '#0F7A72'
  };

  // Quick-triage zone chips for Step-1 Needs Zone Strip
  const TRIAGE_CHIPS = [
    { id: 'produce_cooler', label: '🥗 Produce' },
    { id: 'dry_produce', label: '🍅 Dry Prod' },
    { id: 'dairy_cooler', label: '🥛 Dairy' },
    { id: 'open_fridge', label: '🧈 Fridge' },
    { id: 'freezers', label: '🧊 Freezer' },
    { id: 'pantry_baking', label: '🍝 Pantry' },
    { id: 'paper_cleaning', label: '🧻 Paper' }
  ];

  // ===========================================================================
  // 1. SAFE LOCALSTORAGE & SCHEMA SANITIZATION
  // ===========================================================================

  let storageWarned = false;

  function cloneFallback(val) {
    return val === null || val === undefined ? val : JSON.parse(JSON.stringify(val));
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return cloneFallback(fallback);
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? cloneFallback(fallback) : parsed;
    } catch (e) {
      return cloneFallback(fallback);
    }
  }

  function sanitizeCoords(raw, storeId, mirrored) {
    const base = getDefaultCoords(storeId, mirrored);
    if (!raw || typeof raw !== 'object') return base;
    for (let i = 0; i < ZONES.length; i++) {
      const zid = ZONES[i].id;
      const pt = raw[zid];
      if (pt && typeof pt === 'object') {
        const x = Number(pt.x);
        const y = Number(pt.y);
        if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 100 && y >= 0 && y <= 100) {
          base[zid] = { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
        }
      }
    }
    return base;
  }

  function sanitizeDict(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    const keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (ZONE_MAP[raw[k]]) out[k] = raw[k];
    }
    return out;
  }

  function sanitizePriceMem(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    const keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const n = Number(raw[k]);
      if (Number.isFinite(n) && n >= 0) out[k] = Number(n.toFixed(2));
    }
    return out;
  }

  function sanitizeAvailMem(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    const keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i++) {
      if (raw[keys[i]] === false) out[keys[i]] = false;
    }
    return out;
  }

  function sanitizeItems(rawItems, customDict) {
    if (!Array.isArray(rawItems)) return null;
    const clean = [];
    for (let i = 0; i < rawItems.length; i++) {
      const it = rawItems[i];
      if (!it || typeof it !== 'object' || !it.name) continue;
      const name = String(it.name).trim();
      if (!name) continue;
      const norm = normalizeKey(name);
      const match = lookupDictionary(name);
      const entry = match ? match.entry : null;

      const cZoneRaw = it.zones && it.zones.costco;
      const sZoneRaw = it.zones && it.zones.sams;
      const cZone = ZONE_MAP[cZoneRaw] ? cZoneRaw : (lookupCustomDict(customDict.costco, norm) || (entry ? entry.zone : 'pantry_baking'));
      const sZone = ZONE_MAP[sZoneRaw] ? sZoneRaw : (lookupCustomDict(customDict.sams, norm) || (entry ? entry.zone : 'pantry_baking'));

      const rawCPrice = it.prices ? it.prices.costco : null;
      const rawSPrice = it.prices ? it.prices.sams : null;
      const cPrice = rawCPrice !== null && rawCPrice !== undefined && Number.isFinite(Number(rawCPrice)) ? Number(rawCPrice) : (entry ? entry.costco : null);
      const sPrice = rawSPrice !== null && rawSPrice !== undefined && Number.isFinite(Number(rawSPrice)) ? Number(rawSPrice) : (entry ? entry.sams : null);

      const dictPrices = it.dictPrices && typeof it.dictPrices === 'object'
        ? { costco: it.dictPrices.costco ?? null, sams: it.dictPrices.sams ?? null }
        : { costco: entry ? entry.costco : null, sams: entry ? entry.sams : null };

      const itemObj = {
        id: it.id ? String(it.id) : ('item_' + Date.now() + '_' + i),
        name: name,
        note: it.note ? String(it.note).trim() : '',
        qty: Math.max(1, Math.min(99, Math.round(Number(it.qty) || 1))),
        checked: Boolean(it.checked),
        needsReview: Boolean(it.needsReview && !entry && !lookupCustomDict(customDict.costco, norm) && !lookupCustomDict(customDict.sams, norm)),
        isEstimatedUnknown: !entry,
        sizeDiff: it.sizeDiff !== undefined ? it.sizeDiff : (entry && entry.sizeDiff ? entry.sizeDiff : null),
        zones: { costco: cZone, sams: sZone },
        prices: { costco: cPrice, sams: sPrice },
        dictPrices: dictPrices,
        tags: {
          costco: (it.tags && it.tags.costco) || (entry ? entry.cTag : 'Unpriced'),
          sams: (it.tags && it.tags.sams) || (entry ? entry.sTag : 'Unpriced')
        }
      };

      const upd = Number(it.updatedAt);
      const crt = Number(it.createdAt);
      if (Number.isFinite(upd) && upd > 0) itemObj.updatedAt = Math.floor(upd);
      if (Number.isFinite(crt) && crt > 0) itemObj.createdAt = Math.floor(crt);

      clean.push(itemObj);
    }
    return clean;
  }

  // Load persisted state — NO default list pre-loaded on first load!
  const savedUi = loadJson(STORAGE_KEYS.STATE, {});
  const loadedCustomDict = {
    costco: sanitizeDict(loadJson(STORAGE_KEYS.CUSTOM_DICT_COSTCO, {})),
    sams: sanitizeDict(loadJson(STORAGE_KEYS.CUSTOM_DICT_SAMS, {}))
  };
  const loadedPriceMem = {
    costco: sanitizePriceMem(loadJson(STORAGE_KEYS.PRICE_MEM_COSTCO, {})),
    sams: sanitizePriceMem(loadJson(STORAGE_KEYS.PRICE_MEM_SAMS, {}))
  };
  const loadedAvailMem = {
    costco: sanitizeAvailMem(loadJson(STORAGE_KEYS.AVAIL_MEM_COSTCO, {})),
    sams: sanitizeAvailMem(loadJson(STORAGE_KEYS.AVAIL_MEM_SAMS, {}))
  };
  const loadedSamsMirrored = Boolean(savedUi.samsMirrored);
  const loadedItemsRaw = sanitizeItems(loadJson(STORAGE_KEYS.ITEMS, null), loadedCustomDict);
  const initialItems = Array.isArray(loadedItemsRaw) ? loadedItemsRaw : [];

  const state = {
    view: (initialItems.length > 0 && savedUi.view === 'store') ? 'store' : 'compare',
    activeStore: savedUi.activeStore === 'sams' ? 'sams' : 'costco',
    cartPhysics: Boolean(savedUi.cartPhysics),
    pinVisibility: savedUi.pinVisibility === 'active' ? 'active' : 'all',
    appMode: savedUi.appMode === 'shop' ? 'shop' : 'plan',
    hideCompleted: Boolean(savedUi.hideCompleted),
    samsMirrored: loadedSamsMirrored,
    samsScanAndGo: Boolean(savedUi.samsScanAndGo),
    lastCheckedZoneId: (savedUi.lastCheckedZoneId && typeof savedUi.lastCheckedZoneId === 'object')
      ? {
          costco: ZONE_MAP[savedUi.lastCheckedZoneId.costco] ? savedUi.lastCheckedZoneId.costco : null,
          sams: ZONE_MAP[savedUi.lastCheckedZoneId.sams] ? savedUi.lastCheckedZoneId.sams : null
        }
      : { costco: null, sams: null },
    planTab: 'map', // 'map' | 'checklist' on < 1024px
    mapToolsOpen: false,
    shopMiniMapOpen: false,
    shopQuickAddOpen: false,
    isCalibrating: false,
    selectedZoneId: null,
    lastPinMove: null, // { storeId, zoneId, prevPos }
    editingPriceTarget: null, // { itemId, storeId }
    pendingShared: null, // { type: 'list' | 'layout', data }
    coords: {
      costco: sanitizeCoords(loadJson(STORAGE_KEYS.COORDS_COSTCO, null), 'costco', false),
      sams: sanitizeCoords(loadJson(STORAGE_KEYS.COORDS_SAMS, null), 'sams', loadedSamsMirrored)
    },
    customDict: loadedCustomDict,
    priceMem: loadedPriceMem,
    availMem: loadedAvailMem,
    items: initialItems
  };

  let lastCheckedAnimId = null;
  let deferredRemoteRender = false;

  function parserContext() {
    return { customDict: state.customDict, priceMem: state.priceMem };
  }

  function getSyncLocalState() {
    return {
      items: state.items,
      coords: state.coords,
      samsMirrored: state.samsMirrored,
      samsScanAndGo: state.samsScanAndGo,
      customDict: state.customDict,
      priceMem: state.priceMem,
      availMem: state.availMem
    };
  }

  function saveState(opts) {
    const options = opts || {};
    try {
      localStorage.setItem(STORAGE_KEYS.STATE, JSON.stringify({
        view: state.view,
        activeStore: state.activeStore,
        cartPhysics: state.cartPhysics,
        pinVisibility: state.pinVisibility,
        appMode: state.appMode,
        hideCompleted: state.hideCompleted,
        samsMirrored: state.samsMirrored,
        samsScanAndGo: state.samsScanAndGo,
        lastCheckedZoneId: state.lastCheckedZoneId
      }));
      localStorage.setItem(STORAGE_KEYS.COORDS_COSTCO, JSON.stringify(state.coords.costco));
      localStorage.setItem(STORAGE_KEYS.COORDS_SAMS, JSON.stringify(state.coords.sams));
      localStorage.setItem(STORAGE_KEYS.ITEMS, JSON.stringify(state.items));
      localStorage.setItem(STORAGE_KEYS.CUSTOM_DICT_COSTCO, JSON.stringify(state.customDict.costco));
      localStorage.setItem(STORAGE_KEYS.CUSTOM_DICT_SAMS, JSON.stringify(state.customDict.sams));
      localStorage.setItem(STORAGE_KEYS.PRICE_MEM_COSTCO, JSON.stringify(state.priceMem.costco));
      localStorage.setItem(STORAGE_KEYS.PRICE_MEM_SAMS, JSON.stringify(state.priceMem.sams));
      localStorage.setItem(STORAGE_KEYS.AVAIL_MEM_COSTCO, JSON.stringify(state.availMem.costco));
      localStorage.setItem(STORAGE_KEYS.AVAIL_MEM_SAMS, JSON.stringify(state.availMem.sams));
    } catch (e) {
      if (!storageWarned) {
        storageWarned = true;
        showToast('Storage unavailable — edits may not persist in Private Mode', { duration: 4500 });
      }
    }

    if (Sync && typeof Sync.push === 'function' && !options.skipSync) {
      const pushOpts = {};
      if (options.replaceList) pushOpts.replaceList = true;
      if (options.immediate) pushOpts.immediate = true;
      Sync.push(getSyncLocalState(), pushOpts);
    }
  }

  // ===========================================================================
  // 2. HELPERS: ESCAPING, CLIPBOARD, RELATIVE TIME, TOAST WITH UNDO, WAKE LOCK
  // ===========================================================================

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function keysMatchNorm(normA, normB) {
    if (!normA || !normB) return false;
    if (normA === normB) return true;
    const sA = singularizeKey(normA);
    const sB = singularizeKey(normB);
    return Boolean(sA && sB && sA === sB);
  }

  function formatRelativeTime(isoStr) {
    if (!isoStr) return '';
    const ms = Date.parse(isoStr);
    if (!Number.isFinite(ms)) return '';
    const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (diffSec < 25) return 'just now';
    if (diffSec < 60) return diffSec + 's ago';
    const diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return diffMin + 'm ago';
    const diffHr = Math.round(diffMin / 60);
    if (diffHr < 24) return diffHr + 'h ago';
    const diffDay = Math.round(diffHr / 24);
    return diffDay + 'd ago';
  }

  function clearEditingState() {
    state.editingPriceTarget = null;
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.price-editor-row, .price-editor-box').forEach((el) => {
        if (el && typeof el.remove === 'function') el.remove();
      });
    }
  }

  // 4-Second Interactive Undo Toast (also supports SW Update Reload action)
  let toastTimer = null;
  let toastActionHandler = null;

  function hideToast() {
    const toast = document.getElementById('toast');
    const actionBtn = document.getElementById('toastActionBtn');
    if (!toast) return;
    toast.classList.remove('is-visible', 'is-interactive');
    if (actionBtn) actionBtn.classList.add('hidden');
    toastActionHandler = null;
    clearTimeout(toastTimer);
  }

  function showToast(msg, opts) {
    const options = opts || {};
    const toast = document.getElementById('toast');
    const msgEl = document.getElementById('toastMessage');
    const actionBtn = document.getElementById('toastActionBtn');
    if (!toast || !msgEl) return;

    msgEl.textContent = msg;
    const handler = typeof options.undoFn === 'function'
      ? options.undoFn
      : (typeof options.onAction === 'function' ? options.onAction : null);

    if (handler && actionBtn) {
      toastActionHandler = handler;
      actionBtn.textContent = options.actionLabel || 'Undo';
      actionBtn.classList.remove('hidden');
      toast.classList.add('is-interactive');
    } else if (actionBtn) {
      toastActionHandler = null;
      actionBtn.classList.add('hidden');
      toast.classList.remove('is-interactive');
    }

    toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    const duration = options.duration || (handler ? 4000 : 2400);
    toastTimer = setTimeout(hideToast, duration);
  }

  const toastActionBtnEl = document.getElementById('toastActionBtn');
  if (toastActionBtnEl) {
    toastActionBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const fn = toastActionHandler;
      hideToast();
      if (typeof fn === 'function') fn();
    });
  }

  // 1-Tap Clipboard Paste with Graceful Safari Fallback
  async function pasteFromClipboardInto(textareaEl) {
    if (!textareaEl) return;
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        const txt = await navigator.clipboard.readText();
        if (txt && txt.trim()) {
          textareaEl.value = textareaEl.value.trim()
            ? (textareaEl.value.trimEnd() + '\n' + txt.trim())
            : txt.trim();
          textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
          showToast('Pasted from clipboard!');
          return;
        }
        textareaEl.focus();
        showToast('Clipboard is empty — tap inside & hit Paste');
        return;
      } catch (e) {}
    }
    textareaEl.focus();
    showToast('Tap inside the box & hit Paste');
  }

  // iOS Safari Reliable Clipboard Fallback (with setSelectionRange)
  async function copyTextFallback(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {}
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.opacity = '0';
    ta.style.fontSize = '16px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      ta.setSelectionRange(0, text.length);
    } catch (e) {}
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (e) {}
    document.body.removeChild(ta);
    return ok;
  }

  async function shareOrCopy(payload, fallbackMsg) {
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '');
    if (navigator.share && isMobile) {
      try {
        await navigator.share(payload);
        showToast('Shared!');
        return true;
      } catch (e) {
        if (e && e.name === 'AbortError') return false;
      }
    }
    const copyStr = payload.url || payload.text || '';
    if (await copyTextFallback(copyStr)) {
      showToast(fallbackMsg || 'Copied to clipboard!');
      return true;
    }
    showToast('Could not copy automatically — please copy manually');
    return false;
  }

  // Screen Wake Lock in Shop Mode (silent fallback if unsupported)
  let wakeLockSentinel = null;

  async function syncWakeLock() {
    const wantLock = state.view === 'store' && state.appMode === 'shop' && document.visibilityState === 'visible';
    if (!('wakeLock' in navigator) || !navigator.wakeLock) return;

    if (wantLock) {
      if (wakeLockSentinel && !wakeLockSentinel.released) return;
      try {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel.addEventListener('release', () => {
          wakeLockSentinel = null;
        });
      } catch (e) {}
    } else if (wakeLockSentinel) {
      try {
        await wakeLockSentinel.release();
      } catch (e) {}
      wakeLockSentinel = null;
    }
  }

  document.addEventListener('visibilitychange', () => {
    syncWakeLock();
  });

  // ===========================================================================
  // 3. ZONE ASSIGNMENT & AVAILABILITY / PRICE MUTATIONS
  // ===========================================================================

  function assignZoneBothClubs(item, zoneId) {
    if (!item || !ZONE_MAP[zoneId]) return;
    const norm = normalizeKey(item.name);
    if (norm) {
      state.customDict.costco[norm] = zoneId;
      state.customDict.sams[norm] = zoneId;
    }
    state.items.forEach((it) => {
      if (it.id === item.id || (norm && keysMatchNorm(normalizeKey(it.name), norm))) {
        it.zones.costco = zoneId;
        it.zones.sams = zoneId;
        it.needsReview = false;
      }
    });
    saveState();
    showToast(`Saved "${item.name}" → ${ZONE_MAP[zoneId].short} (both clubs)`);
    renderAll();
  }

  function assignZoneForActiveStore(item, storeId, zoneId) {
    if (!item || !ZONE_MAP[zoneId]) return;
    const otherStore = storeId === 'costco' ? 'sams' : 'costco';
    const norm = normalizeKey(item.name);
    const wasReview = Boolean(item.needsReview);
    const syncOther = wasReview && (!norm || !lookupCustomDict(state.customDict[otherStore], norm));

    if (norm) {
      state.customDict[storeId][norm] = zoneId;
      if (syncOther) {
        state.customDict[otherStore][norm] = zoneId;
      }
    }

    state.items.forEach((it) => {
      if (it.id === item.id || (norm && keysMatchNorm(normalizeKey(it.name), norm))) {
        it.zones[storeId] = zoneId;
        if (syncOther) {
          it.zones[otherStore] = zoneId;
        }
        it.needsReview = false;
      }
    });

    saveState();
    showToast(`Saved "${item.name}" → ${ZONE_MAP[zoneId].short}`);
    renderAll();
  }

  function toggleItemAvailability(item, storeId) {
    const norm = normalizeKey(item.name);
    if (!norm) return;
    const currentlyAvail = isItemAvailable(item, storeId, state.availMem);
    const storeAvail = state.availMem[storeId];

    Object.keys(storeAvail).forEach((k) => {
      if (keysMatchNorm(k, norm)) delete storeAvail[k];
    });

    if (currentlyAvail) {
      storeAvail[norm] = false;
      showToast(`Marked "${item.name}" N/A at ${STORES[storeId].shortName}`);
    } else {
      showToast(`Restored "${item.name}" at ${STORES[storeId].shortName}`);
    }

    state.editingPriceTarget = null;
    deferredRemoteRender = false;
    saveState();
    renderAll();
  }

  function commitPriceEdit(item, storeId, rawInput) {
    const parsed = parsePriceInput(rawInput);
    if (!parsed.valid) {
      showToast('Enter a valid unit price (e.g., 9.99)');
      return false;
    }

    const norm = normalizeKey(item.name);
    const prevEff = getEffectivePrice(item, storeId, state.priceMem);
    const newCents = CS.toCents(parsed.value);
    const wasNA = !isItemAvailable(item, storeId, state.availMem);

    if (wasNA && norm) {
      Object.keys(state.availMem[storeId]).forEach((k) => {
        if (keysMatchNorm(k, norm)) delete state.availMem[storeId][k];
      });
    }

    if (prevEff.isUnknown || prevEff.unitCents !== newCents) {
      syncPriceOverride(state.items, state.priceMem, storeId, norm, parsed.value);
      showToast(`Saved ${formatMoney(parsed.value)}/ea at ${STORES[storeId].shortName}`);
    }

    state.editingPriceTarget = null;
    deferredRemoteRender = false;
    saveState();
    renderAll();
    return true;
  }

  function resetPriceEdit(item, storeId) {
    const norm = normalizeKey(item.name);
    syncPriceOverride(state.items, state.priceMem, storeId, norm, null);
    state.editingPriceTarget = null;
    deferredRemoteRender = false;
    saveState();
    showToast(`Reset "${item.name}" to default estimate`);
    renderAll();
  }

  // Synchronous focus right inside the user tap gesture (iOS Safari opens keypad on Tap #1!)
  function openPriceEditorSync(itemId, storeId, isCompare) {
    state.editingPriceTarget = { itemId: itemId, storeId: storeId };
    if (isCompare) {
      renderCompareDashboard();
    } else {
      renderAll();
    }
    const inp = document.querySelector(isCompare ? '#compareView .price-text-input' : '#storeView .price-text-input');
    if (inp) {
      inp.focus();
      try {
        inp.setSelectionRange(0, inp.value.length);
      } catch (e) {}
    }
  }

  function buildPriceEditorHtml(item, storeId, eff, avail) {
    const storeShort = storeId === 'costco' ? 'Costco' : "Sam's Club";
    const initVal = eff.unitPrice !== null ? Number(eff.unitPrice).toFixed(2) : '';
    const qtyNote = item.qty > 1 ? ` (unit price × ${item.qty})` : '';
    return `
      <form class="price-editor-form" data-edit-item="${escapeHtml(item.id)}" data-edit-store="${storeId}">
        <div class="price-editor-label">${escapeHtml(storeShort)} price for ${escapeHtml(item.name)}${qtyNote}</div>
        <div class="price-input-group">
          <span class="price-input-prefix">$</span>
          <input
            type="text"
            inputmode="decimal"
            pattern="[0-9]*[.,]?[0-9]*"
            class="price-text-input tabular"
            value="${escapeHtml(initVal)}"
            placeholder="0.00"
            aria-label="Unit price in dollars"
          />
          <span class="price-input-suffix">/ea</span>
        </div>
        <button type="submit" class="price-editor-btn price-btn-ok">OK</button>
        <button type="button" class="price-editor-btn price-btn-cancel" data-action="cancel-price">✕</button>
        <button type="button" class="price-editor-btn price-btn-na ${!avail ? 'is-marked-na' : ''}" data-action="toggle-na">
          ${avail ? 'N/A' : 'Restore'}
        </button>
        ${eff.isSaved ? '<button type="button" class="price-editor-btn price-btn-reset" data-action="reset-price">Reset</button>' : ''}
      </form>
    `;
  }

  function wirePriceEditorForm(formEl, item, storeId) {
    if (!formEl) return;
    formEl.addEventListener('click', (e) => e.stopPropagation());
    formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const inp = formEl.querySelector('.price-text-input');
      commitPriceEdit(item, storeId, inp ? inp.value : '');
    });
    const inp = formEl.querySelector('.price-text-input');
    if (inp) {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          state.editingPriceTarget = null;
          deferredRemoteRender = false;
          renderAll();
        }
      });
    }
    const cancelBtn = formEl.querySelector('[data-action="cancel-price"]');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.editingPriceTarget = null;
        deferredRemoteRender = false;
        renderAll();
      });
    }
    const naBtn = formEl.querySelector('[data-action="toggle-na"]');
    if (naBtn) {
      naBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleItemAvailability(item, storeId);
      });
    }
    const resetBtn = formEl.querySelector('[data-action="reset-price"]');
    if (resetBtn) {
      resetBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        resetPriceEdit(item, storeId);
      });
    }
  }

  // ===========================================================================
  // 4. MASTER RENDER PIPELINE
  // ===========================================================================

  let lastRenderedSvgKey = '';

  function renderAll() {
    // If list is empty and we're in store view, gently return to Paste-First Compare Hero
    if (state.items.length === 0 && state.view === 'store') {
      state.view = 'compare';
      state.isCalibrating = false;
      state.selectedZoneId = null;
      state.shopMiniMapOpen = false;
      state.shopQuickAddOpen = false;
    }

    const isStore = state.view === 'store';
    const isShop = isStore && state.appMode === 'shop';
    const isEmptyCompare = !isStore && state.items.length === 0;

    document.body.dataset.store = state.activeStore;
    document.body.classList.toggle('in-store', isStore);
    document.body.classList.toggle('is-shop-mode', isShop);
    document.body.classList.toggle('has-items', state.items.length > 0);

    const headerEl = document.getElementById('appHeader');
    const headerMainRow = document.getElementById('headerMainRow');
    const headerBrandTitleWrap = document.getElementById('headerBrandTitleWrap');
    const headerStoreSwitchWrap = document.getElementById('headerStoreSwitchWrap');
    const openImportBtn = document.getElementById('openImportModalBtn');
    const storeSwitcherBar = document.getElementById('storeSwitcherBar');
    const shopModeHud = document.getElementById('shopModeHud');
    const shopBottomDock = document.getElementById('shopBottomDock');
    const compareView = document.getElementById('compareView');
    const storeView = document.getElementById('storeView');

    headerEl.classList.toggle('is-shop-header', isShop);

    // Dynamically update theme-color meta tag (#1C1917 in Shop Mode, #F6F4EF otherwise)
    const themeMeta = document.getElementById('themeColorMeta') || document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute('content', isShop ? '#1C1917' : '#F6F4EF');
    }

    // Hide top-right "+ Add / Paste" when list is empty so #emptyStartHero is the ONE unmistakable CTA
    if (openImportBtn) {
      openImportBtn.classList.toggle('hidden', isEmptyCompare);
    }

    if (!isStore) {
      headerMainRow.classList.remove('hidden');
      headerBrandTitleWrap.classList.remove('hidden');
      headerStoreSwitchWrap.classList.add('hidden');
      storeSwitcherBar.classList.add('hidden');
      shopModeHud.classList.add('hidden');
      shopBottomDock.classList.add('hidden');
      compareView.classList.remove('hidden');
      storeView.classList.add('hidden');

      document.getElementById('headerTitle').textContent = 'AisleLooper';
      document.getElementById('headerStoreBadge').textContent = 'Southlake & Keller';
      document.getElementById('headerSubtitle').textContent =
        "Compare Costco Southlake (#669) vs. Sam's Club Keller (201 Golden Triangle Blvd)";

      renderCompareDashboard();
    } else {
      compareView.classList.add('hidden');
      storeView.classList.remove('hidden');

      const store = STORES[state.activeStore];

      headerMainRow.classList.toggle('hidden', isShop);
      headerBrandTitleWrap.classList.add('hidden');
      headerStoreSwitchWrap.classList.remove('hidden');
      storeSwitcherBar.classList.toggle('hidden', isShop);
      shopModeHud.classList.toggle('hidden', !isShop);
      shopBottomDock.classList.toggle('hidden', !isShop);

      document.getElementById('headerStoreSwitchName').textContent = store.shortName;
      document.getElementById('headerStoreCodeBadge').textContent =
        state.activeStore === 'costco' ? '#669 • Hwy 114' : 'Golden Triangle';
      document.getElementById('headerSubtitle').textContent = store.address;

      document.getElementById('shopMiniMapTitle').textContent = `${store.shortName} Map`;
      document.getElementById('shopHudStoreName').textContent = state.activeStore === 'costco' ? 'Costco' : "Sam's Club";

      // Cache floorplan SVG so checkbox taps NEVER re-parse the SVG DOM
      const mirrored = state.activeStore === 'sams' && state.samsMirrored;
      const svgKey = `${state.activeStore}:${mirrored ? '1' : '0'}`;
      if (svgKey !== lastRenderedSvgKey) {
        document.getElementById('floorplanSvgHost').innerHTML =
          state.activeStore === 'costco' ? getCostcoSvg() : getSamsSvg(mirrored);
        lastRenderedSvgKey = svgKey;
      }

      const route = computeRoute(state.activeStore, state, state.availMem);
      applyStoreLayout();
      renderRouteSvg(route);
      renderPins(route);
      renderBudgetAndHud(route);
      renderChecklist(route);
      updateStoreControlsUI(route);
    }

    renderSharedImportBanner();
    renderSyncUI(Sync ? Sync.getStatus() : null);
    syncWakeLock();
  }

  // ===========================================================================
  // 5. STEP 1: PASTE-FIRST EMPTY HERO & POPULATED COMPARE VIEW
  // ===========================================================================

  function renderCompareDashboard() {
    const emptyHero = document.getElementById('emptyStartHero');
    const populatedEl = document.getElementById('comparePopulated');

    if (state.items.length === 0) {
      emptyHero.classList.remove('hidden');
      populatedEl.classList.add('hidden');
      const pairHint = document.getElementById('emptyPairHint');
      if (pairHint && Sync) {
        pairHint.classList.toggle('hidden', Sync.isPaired());
      }
      return;
    }

    emptyHero.classList.add('hidden');
    populatedEl.classList.remove('hidden');

    const comp = computeComparison(state.items, state.priceMem, state.availMem);

    // Side-by-side scorecard totals
    document.getElementById('compareCostcoTotal').textContent = formatMoney(comp.costcoTotal);
    document.getElementById('compareSamsTotal').textContent = formatMoney(comp.samsTotal);

    // Honest availability badges
    const cAvailBadge = document.getElementById('compareCostcoAvail');
    const sAvailBadge = document.getElementById('compareSamsAvail');
    cAvailBadge.textContent = `${comp.costcoAvailCount}/${comp.totalCount} avail`;
    sAvailBadge.textContent = `${comp.samsAvailCount}/${comp.totalCount} avail`;
    cAvailBadge.className = 'avail-badge' + (comp.costcoAvailCount < comp.totalCount ? ' is-partial' : '');
    sAvailBadge.className = 'avail-badge' + (comp.samsAvailCount < comp.totalCount ? ' is-partial' : '');

    // Best Value emerald ribbon (only when diff > $0.50)
    const costcoWins = comp.verdict === 'costco' && comp.diff > 0.5;
    const samsWins = comp.verdict === 'sams' && comp.diff > 0.5;
    document.getElementById('costcoBestValueBadge').classList.toggle('hidden', !costcoWins);
    document.getElementById('samsBestValueBadge').classList.toggle('hidden', !samsWins);
    document.getElementById('costcoClubCard').classList.toggle('is-winner', costcoWins);
    document.getElementById('samsClubCard').classList.toggle('is-winner', samsWins);

    // Unified Savings Verdict Banner
    const verdictBanner = document.getElementById('verdictBanner');
    const diffBadge = document.getElementById('priceDiffBadge');
    const footnoteEl = document.getElementById('compareFootnote');

    verdictBanner.className = 'verdict-banner';
    if (comp.verdict === 'unpriced') {
      diffBadge.textContent = 'Tap any — price below to enter local prices';
      verdictBanner.classList.add('is-amber');
    } else if (comp.verdict === 'tie') {
      diffBadge.textContent = `⚖️ Exact tie across ${comp.comparableCount} shared items`;
      verdictBanner.classList.add('is-neutral');
    } else if (comp.verdict === 'virtually_same') {
      const cheaperName = comp.cheaperStore === 'costco' ? 'Costco Southlake' : "Sam's Club Keller";
      diffBadge.textContent = `⚖️ Virtually the same (~${formatMoney(comp.diff)} less at ${cheaperName})`;
      verdictBanner.classList.add('is-neutral');
    } else if (comp.verdict === 'costco') {
      diffBadge.textContent = `💰 Save ~${formatMoney(comp.diff)} at Costco Southlake`;
    } else {
      diffBadge.textContent = `💰 Save ~${formatMoney(comp.diff)} at Sam's Club Keller`;
    }

    // 1-Line Top Price Drivers
    const driversEl = document.getElementById('compareDriversLine');
    if (comp.topDrivers.length > 0) {
      const parts = comp.topDrivers.map((d) => {
        const who = d.cheaperStore === 'costco' ? 'Costco' : "Sam's";
        return `${escapeHtml(d.name)} (-${formatMoney(d.diff)} ${who})`;
      });
      driversEl.innerHTML = `<strong>Top gaps:</strong> ${parts.join(' &middot; ')}`;
      driversEl.classList.remove('hidden');
    } else {
      driversEl.classList.add('hidden');
    }

    // Comparable-subtotal footnote when unpriced or N/A items exist
    if (comp.totalCount > 0 && (comp.unpricedCount > 0 || comp.unavailableAnyCount > 0)) {
      const notes = [];
      if (comp.unpricedCount > 0) notes.push(`${comp.unpricedCount} unpriced`);
      if (comp.unavailableAnyCount > 0) notes.push(`${comp.unavailableAnyCount} N/A`);
      footnoteEl.textContent = `Comparable subtotal (${comp.comparableCount} shared): Costco ${formatMoney(comp.comparableCostco)} vs Sam's ${formatMoney(comp.comparableSams)} (excl. ${notes.join(', ')})`;
      footnoteEl.classList.remove('hidden');
    } else {
      footnoteEl.classList.add('hidden');
    }

    // Step-1 Inline "Needs Zone" Quick-Triage Strip
    renderCompareTriageStrip();

    // Table Heading & Body
    const headingEl = document.getElementById('compareTableHeading');
    if (headingEl) {
      headingEl.textContent = `${comp.totalCount} Item${comp.totalCount === 1 ? '' : 's'} & Prices`;
    }

    const tbody = document.getElementById('compareTableBody');
    tbody.innerHTML = '';

    comp.rows.forEach((row) => {
      const item = row.item;
      const q = Number(item.qty) || 1;
      const tr = document.createElement('tr');

      const cWinnerClass = row.rowWinner === 'costco' ? ' cell-winner' : '';
      const sWinnerClass = row.rowWinner === 'sams' ? ' cell-winner' : '';

      tr.innerHTML = `
        <td>
          <div class="item-title-line">
            ${q > 1 ? `<span class="qty-badge">${q}×</span>` : ''}
            <span class="item-name">${escapeHtml(item.name)}</span>
          </div>
          ${item.note ? `<div class="item-note">${escapeHtml(item.note)}</div>` : ''}
          ${(row.sharedTag || row.sizeDiff) ? `
            <div class="item-meta-tags">
              ${row.sharedTag ? `<span class="shared-tag">${escapeHtml(row.sharedTag)}</span>` : ''}
              ${row.sizeDiff ? `<span class="size-diff-pill">size ≠ ${escapeHtml(row.sizeDiff)}</span>` : ''}
            </div>
          ` : ''}
        </td>
        <td class="col-price${cWinnerClass}" data-cell-store="costco">
          ${renderPricePillHtml(item, 'costco', row.costco, row.sharedTag)}
        </td>
        <td class="col-price${sWinnerClass}" data-cell-store="sams">
          ${renderPricePillHtml(item, 'sams', row.sams, row.sharedTag)}
        </td>
      `;

      ['costco', 'sams'].forEach((storeId) => {
        const btn = tr.querySelector(`[data-cell-store="${storeId}"] .price-pill-btn`);
        if (btn) {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            openPriceEditorSync(item.id, storeId, true);
          });
        }
      });

      tbody.appendChild(tr);

      // Full-width inline editor row right below item (zero 375px column blowout!)
      if (state.editingPriceTarget && state.editingPriceTarget.itemId === item.id) {
        const editStoreId = state.editingPriceTarget.storeId;
        const editInfo = editStoreId === 'costco' ? row.costco : row.sams;
        const editTr = document.createElement('tr');
        editTr.className = 'price-editor-row';
        editTr.innerHTML = `<td colspan="3">${buildPriceEditorHtml(item, editStoreId, editInfo, editInfo.avail)}</td>`;
        wirePriceEditorForm(editTr.querySelector('.price-editor-form'), item, editStoreId);
        tbody.appendChild(editTr);
      }
    });
  }

  function renderPricePillHtml(item, storeId, info, sharedTag) {
    const q = Number(item.qty) || 1;
    const showClubTag = !sharedTag && info.tag && info.tag.toLowerCase() !== 'unpriced';

    if (!info.avail) {
      return `
        <button type="button" class="price-pill-btn is-na tabular" aria-label="Mark available or edit price">
          <span class="price-pill-main">N/A</span>
        </button>
      `;
    }

    if (info.isUnknown) {
      return `
        <button type="button" class="price-pill-btn is-unknown tabular" aria-label="Enter price">
          <span class="price-pill-main">? —</span>
        </button>
      `;
    }

    return `
      <button type="button" class="price-pill-btn tabular" aria-label="Edit unit price">
        <span class="price-pill-main">
          ${info.isSaved ? '<span class="saved-dot"></span>' : ''}
          <span>${formatMoney(info.lineTotal)}</span>
        </span>
        ${q > 1 ? `<span class="price-unit-sub">${formatMoney(info.unitPrice)} ea</span>` : ''}
      </button>
      ${showClubTag ? `<div class="cell-club-tag">${escapeHtml(info.tag)}</div>` : ''}
    `;
  }

  function renderCompareTriageStrip() {
    const strip = document.getElementById('compareTriageStrip');
    const listEl = document.getElementById('compareTriageList');
    const countEl = document.getElementById('compareTriageCount');

    const reviewItems = state.items.filter((i) => i.needsReview);
    if (reviewItems.length === 0) {
      strip.classList.add('hidden');
      listEl.innerHTML = '';
      return;
    }

    strip.classList.remove('hidden');
    countEl.textContent = `⚠️ Needs Zone (${reviewItems.length})`;
    listEl.innerHTML = '';

    const moreOptionsHtml = '<option value="">More ▾</option>' +
      ZONES.map((z) => `<option value="${z.id}">${z.icon} ${z.short}</option>`).join('');

    reviewItems.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'triage-item-row';
      card.innerHTML = `
        <div class="triage-item-top">
          <span class="triage-item-name">${escapeHtml(item.name)}</span>
          <button type="button" class="triage-chip triage-chip-confirm" data-zone="pantry_baking">✓ Keep Pantry</button>
        </div>
        <div class="triage-chips">
          ${TRIAGE_CHIPS.map((c) => `<button type="button" class="triage-chip" data-zone="${c.id}">${c.label}</button>`).join('')}
          <select class="triage-more-select" aria-label="More warehouse zones">${moreOptionsHtml}</select>
        </div>
      `;

      card.querySelectorAll('[data-zone]').forEach((btn) => {
        btn.addEventListener('click', () => {
          assignZoneBothClubs(item, btn.dataset.zone);
        });
      });

      const moreSel = card.querySelector('.triage-more-select');
      moreSel.addEventListener('change', () => {
        if (moreSel.value) assignZoneBothClubs(item, moreSel.value);
      });

      listEl.appendChild(card);
    });
  }

  // ===========================================================================
  // 6. STEP 2: ACTIVE STORE LAYOUT, ROUTE SVG, COMPACT PINS & CALIBRATE MODE
  // ===========================================================================

  function applyStoreLayout() {
    const isShop = state.appMode === 'shop';
    const mainWorkspace = document.getElementById('mainWorkspace');
    const workspaceGrid = document.getElementById('workspaceGrid');
    const mapSection = document.getElementById('mapSection');
    const checklistSection = document.getElementById('checklistSection');
    const shopMiniMapHead = document.getElementById('shopMiniMapHead');
    const mapToolbar = document.getElementById('mapToolbar');
    const mapFooter = document.getElementById('mapFooter');
    const budgetBar = document.getElementById('budgetBar');
    const planChecklistHeader = document.getElementById('planChecklistHeader');
    const quickAddForm = document.getElementById('quickAddForm');
    const checklistContainer = document.getElementById('checklistContainer');

    mainWorkspace.classList.toggle('is-shop', isShop);
    workspaceGrid.classList.toggle('is-shop', isShop);

    if (isShop) {
      mapSection.classList.toggle('hidden', !state.shopMiniMapOpen);
      mapSection.classList.remove('mobile-hide-plan');
      shopMiniMapHead.classList.toggle('hidden', !state.shopMiniMapOpen);
      mapToolbar.classList.add('hidden');
      mapFooter.classList.add('hidden');

      checklistSection.classList.remove('hidden', 'mobile-hide-plan');
      budgetBar.classList.add('hidden');
      planChecklistHeader.classList.add('hidden');
      quickAddForm.classList.toggle('hidden', !state.shopQuickAddOpen);
      checklistContainer.classList.remove('is-plan-scroll');
    } else {
      mapSection.classList.remove('hidden');
      shopMiniMapHead.classList.add('hidden');
      mapToolbar.classList.remove('hidden');
      mapFooter.classList.remove('hidden');
      budgetBar.classList.remove('hidden');
      planChecklistHeader.classList.remove('hidden');
      quickAddForm.classList.remove('hidden');
      checklistContainer.classList.add('is-plan-scroll');

      const showMap = state.planTab === 'map';
      mapSection.classList.toggle('mobile-hide-plan', !showMap);
      checklistSection.classList.toggle('mobile-hide-plan', showMap);
    }
  }

  function updateStoreControlsUI(route) {
    const isSams = state.activeStore === 'sams';
    const isShop = state.appMode === 'shop';

    // Plan vs Shop segmented toggle
    const planBtn = document.getElementById('appModePlanBtn');
    const shopBtn = document.getElementById('appModeShopBtn');
    planBtn.className = 'seg-btn' + (!isShop ? ' is-active' : '');
    shopBtn.className = 'seg-btn' + (isShop ? ' is-shop-active' : '');

    // Mobile Plan Tabs
    document.getElementById('tabMapBtn').classList.toggle('is-active', state.planTab === 'map');
    document.getElementById('tabChecklistBtn').classList.toggle('is-active', state.planTab === 'checklist');

    // Fastest | Physics compact segmented switch & explanation caption
    document.getElementById('routeFastestBtn').className = 'seg-btn' + (!state.cartPhysics ? ' is-active' : '');
    document.getElementById('routePhysicsBtn').className = 'seg-btn' + (state.cartPhysics ? ' is-active' : '');
    document.getElementById('cartPhysicsCaption').classList.toggle('hidden', !state.cartPhysics);

    const orderSub = document.getElementById('checklistOrderSubtitle');
    const hudModeTag = document.getElementById('hudRouteModeTag');
    if (state.cartPhysics) {
      orderSub.textContent = 'Cart Physics order (heavy base → cold last)';
      hudModeTag.textContent = '🛒 Physics';
    } else {
      orderSub.textContent = 'Fastest walk-in to walk-out order';
      hudModeTag.textContent = '⚡ Fastest';
    }

    // Collapsible Map Tools Drawer
    const drawer = document.getElementById('mapToolsDrawer');
    const toggleBtn = document.getElementById('mapToolsToggleBtn');
    drawer.classList.toggle('hidden', !state.mapToolsOpen);
    toggleBtn.classList.toggle('is-open', state.mapToolsOpen);
    toggleBtn.setAttribute('aria-expanded', String(state.mapToolsOpen));

    // Active Sam's tags visible in collapsed primary bar
    document.getElementById('activeMirrorTag').classList.toggle('hidden', !(isSams && state.samsMirrored));
    document.getElementById('activeScanGoTag').classList.toggle('hidden', !(isSams && state.samsScanAndGo));

    // Pin visibility inside Map Tools Drawer
    document.getElementById('pinsAllBtn').className = 'seg-btn' + (state.pinVisibility === 'all' ? ' is-active' : '');
    document.getElementById('pinsActiveBtn').className = 'seg-btn' + (state.pinVisibility === 'active' ? ' is-active' : '');

    // Sam's Club Specific Options inside Map Tools Drawer
    const samsControls = document.getElementById('samsMapControls');
    samsControls.classList.toggle('hidden', !isSams);
    if (isSams) {
      const mirrorBtn = document.getElementById('samsMirrorBtn');
      mirrorBtn.classList.toggle('is-active', state.samsMirrored);
      mirrorBtn.textContent = state.samsMirrored ? '⇄ Mirrored ON' : '⇄ Mirror Map';

      const sgBtn = document.getElementById('samsScanAndGoBtn');
      sgBtn.classList.toggle('is-active', state.samsScanAndGo);
      sgBtn.textContent = state.samsScanAndGo ? '📱 Scan & Go ON' : '📱 Scan & Go Exit';
    }

    // Calibrate Mode UI
    const calibBtn = document.getElementById('calibrateMapBtn');
    const shopMoveBtn = document.getElementById('shopMovePinBtn');
    const calibBanner = document.getElementById('calibBanner');
    const calibBannerText = document.getElementById('calibBannerText');
    const calibUndoBtn = document.getElementById('calibUndoBtn');
    const calibCancelPinBtn = document.getElementById('calibCancelPinBtn');
    const mapCanvas = document.getElementById('mapCanvas');

    calibBtn.classList.toggle('is-active', state.isCalibrating);
    calibBtn.textContent = state.isCalibrating ? '📍 Calibrating...' : '📍 Calibrate Pins';
    shopMoveBtn.classList.toggle('is-active', state.isCalibrating);
    shopMoveBtn.textContent = state.isCalibrating ? 'Done Moving' : '📍 Move Pin';
    mapCanvas.classList.toggle('is-calibrating', state.isCalibrating);

    if (state.isCalibrating) {
      calibBanner.classList.remove('hidden');
      if (state.selectedZoneId && ZONE_MAP[state.selectedZoneId]) {
        const z = ZONE_MAP[state.selectedZoneId];
        calibBannerText.textContent = `Moving ${z.icon} ${z.short} — drag it or tap anywhere on map`;
        calibCancelPinBtn.classList.remove('hidden');
      } else {
        calibBannerText.textContent = 'Calibrate Mode: Drag any zone pin, or tap a pin then tap its new spot.';
        calibCancelPinBtn.classList.add('hidden');
      }
      const hasUndo = Boolean(state.lastPinMove && state.lastPinMove.storeId === state.activeStore);
      calibUndoBtn.classList.toggle('hidden', !hasUndo);
    } else {
      calibBanner.classList.add('hidden');
    }

    // Route stats pill
    const pill = document.getElementById('routeStatsPill');
    pill.textContent = route.stops.length === 0
      ? 'All stops complete!'
      : `${route.stops.length} stop${route.stops.length === 1 ? '' : 's'} • ~${route.totalFeet} ft`;

    // Shop Mode Bottom Dock states
    const dockMapBtn = document.getElementById('dockMapBtn');
    dockMapBtn.classList.toggle('is-active', state.shopMiniMapOpen);
    document.getElementById('dockMapLabel').textContent = state.shopMiniMapOpen ? 'Hide Map' : 'Map';

    const dockAddBtn = document.getElementById('dockAddBtn');
    dockAddBtn.classList.toggle('is-active', state.shopQuickAddOpen);

    const dockHideBtn = document.getElementById('dockHideDoneBtn');
    dockHideBtn.classList.toggle('is-active-green', state.hideCompleted);
    document.getElementById('dockHideDoneLabel').textContent = state.hideCompleted ? 'Show Done' : 'Hide Done';
  }

  function renderBudgetAndHud(route) {
    const totals = computeStoreTotals(state.items, state.activeStore, state.priceMem, state.availMem);

    document.getElementById('budgetEstTotal').textContent = formatMoney(totals.estTotal);
    document.getElementById('budgetInCart').textContent = formatMoney(totals.inCartTotal);
    document.getElementById('budgetRemaining').textContent = formatMoney(totals.remaining);
    document.getElementById('budgetUnpricedNote').textContent = totals.unpricedCount > 0
      ? `Tap price to edit (${totals.unpricedCount} unpriced)`
      : 'Tap any price pill to edit or mark N/A';

    document.getElementById('progressPill').textContent = `${totals.checkedCount} / ${totals.availableCount}`;
    document.getElementById('mobileChecklistBadge').textContent = `${totals.checkedCount}/${totals.availableCount}`;
    document.getElementById('progressBar').style.width = `${totals.pct}%`;

    document.getElementById('hudProgressText').textContent = `${totals.checkedCount} / ${totals.availableCount}`;
    document.getElementById('hudInCartTotal').textContent = formatMoney(totals.inCartTotal);
    document.getElementById('hudEstTotal').textContent = formatMoney(totals.estTotal);
    document.getElementById('hudProgressBar').style.width = `${totals.pct}%`;

    // Shop HUD bottom line: remaining stops & feet (Stop #1 Hero Card sits right below!)
    const stopsSummary = document.getElementById('hudStopsSummary');
    if (route.stops.length > 0) {
      stopsSummary.textContent = `${route.stops.length} stop${route.stops.length === 1 ? '' : 's'} left · ~${route.totalFeet} ft`;
    } else {
      const exitLbl = (route.endAnchor && route.endAnchor.label) || 'Checkout';
      stopsSummary.innerHTML = `<strong style="color:#34D399;">✓ All done — head to ${escapeHtml(exitLbl)}!</strong>`;
    }
  }

  function renderRouteSvg(route) {
    const group = document.getElementById('routeLinesGroup');
    const arrowPath = document.getElementById('routeArrowPath');
    const strokeColor = ROUTE_COLORS[state.activeStore] || STORES[state.activeStore].brandColor;
    if (arrowPath) arrowPath.setAttribute('fill', strokeColor);
    group.innerHTML = '';
    if (!route || route.stops.length === 0) return;

    const pts = [
      route.startAnchor,
      ...route.stops.map((s) => ({ x: s.x, y: s.y })),
      route.endAnchor
    ];
    const svgPts = pts.map((p) => ({ x: (p.x / 100) * 1000, y: (p.y / 100) * 688 }));
    const dStr = svgPts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');

    const halo = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    halo.setAttribute('d', dStr);
    halo.setAttribute('fill', 'none');
    halo.setAttribute('stroke', 'rgba(255,255,255,0.92)');
    halo.setAttribute('stroke-width', '8');
    halo.setAttribute('stroke-linecap', 'round');
    halo.setAttribute('stroke-linejoin', 'round');
    group.appendChild(halo);

    const mainLine = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    mainLine.setAttribute('d', dStr);
    mainLine.setAttribute('fill', 'none');
    mainLine.setAttribute('stroke', strokeColor);
    mainLine.setAttribute('stroke-width', '3.5');
    mainLine.setAttribute('stroke-dasharray', '10 6');
    mainLine.setAttribute('stroke-linecap', 'round');
    mainLine.setAttribute('stroke-linejoin', 'round');
    mainLine.setAttribute('class', 'route-path-animated');
    group.appendChild(mainLine);

    for (let i = 0; i < svgPts.length - 1; i++) {
      const a = svgPts[i];
      const b = svgPts[i + 1];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLen < 55) continue;
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const ux = (b.x - a.x) / segLen;
      const uy = (b.y - a.y) / segLen;
      const arrowLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      arrowLine.setAttribute('x1', (midX - ux * 6).toFixed(1));
      arrowLine.setAttribute('y1', (midY - uy * 6).toFixed(1));
      arrowLine.setAttribute('x2', (midX + ux * 6).toFixed(1));
      arrowLine.setAttribute('y2', (midY + uy * 6).toFixed(1));
      arrowLine.setAttribute('stroke', strokeColor);
      arrowLine.setAttribute('stroke-width', '2.5');
      arrowLine.setAttribute('marker-end', 'url(#routeArrow)');
      group.appendChild(arrowLine);
    }

    if (route.startAnchor && route.startAnchor.isMidTrip) {
      const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      ring.setAttribute('cx', svgPts[0].x.toFixed(1));
      ring.setAttribute('cy', svgPts[0].y.toFixed(1));
      ring.setAttribute('r', '14');
      ring.setAttribute('fill', 'rgba(21, 128, 61, 0.22)');
      ring.setAttribute('stroke', '#15803D');
      ring.setAttribute('stroke-width', '2.5');
      group.appendChild(ring);
    }
  }

  function renderPins(route) {
    const layer = document.getElementById('pinsLayer');
    layer.innerHTML = '';

    const storeId = state.activeStore;
    const coords = state.coords[storeId];
    const stopNumByZone = {};
    route.stops.forEach((s, idx) => { stopNumByZone[s.zoneId] = idx + 1; });

    const totalByZone = {};
    const uncheckedByZone = {};
    state.items.forEach((item) => {
      if (!isItemAvailable(item, storeId, state.availMem)) return;
      const zid = item.zones[storeId];
      totalByZone[zid] = (totalByZone[zid] || 0) + 1;
      if (!item.checked) uncheckedByZone[zid] = (uncheckedByZone[zid] || 0) + 1;
    });

    const isShop = state.appMode === 'shop';
    const isCalib = state.isCalibrating;

    ZONES.forEach((zone) => {
      const pos = coords[zone.id];
      if (!pos) return;
      const stopNum = stopNumByZone[zone.id];
      const totalCount = totalByZone[zone.id] || 0;
      const uncheckedCount = uncheckedByZone[zone.id] || 0;
      const isDone = totalCount > 0 && uncheckedCount === 0;
      const isSelected = isCalib && state.selectedZoneId === zone.id;
      const isNextStop = stopNum === 1;

      if (!isCalib && (state.pinVisibility === 'active' || isShop) && totalCount === 0) return;

      const pin = document.createElement('div');
      pin.dataset.zoneId = zone.id;
      pin.style.left = `${pos.x}%`;
      pin.style.top = `${pos.y}%`;

      let cls = 'zone-pin';
      if (zone.cold) cls += ' is-cold';
      if (stopNum) cls += ' is-stop';
      if (isDone) cls += ' is-done';
      if (isNextStop) cls += ' is-next-stop';
      if (isSelected) cls += ' is-selected';
      pin.className = cls;
      pin.title = `${zone.name}${totalCount > 0 ? ` (${uncheckedCount} left)` : ''}`;

      const badgeText = stopNum ? String(stopNum) : (isDone ? '✓' : '');
      const hasBadge = Boolean(badgeText);

      pin.innerHTML = `
        ${hasBadge ? `<span class="pin-corner-badge">${badgeText}</span>` : ''}
        ${hasBadge ? `<span class="pin-inline-badge">${badgeText}</span>` : ''}
        <span class="pin-icon-main" aria-hidden="true">${zone.icon}</span>
        <span class="pin-full-text">
          <span class="pin-full-name">${escapeHtml(zone.short)}</span>
          ${totalCount > 0 ? `<span class="pin-full-count">${isDone ? 'Done' : `${uncheckedCount} item${uncheckedCount === 1 ? '' : 's'}`}</span>` : ''}
        </span>
      `;

      if (isCalib) {
        attachCalibratePointer(pin, zone.id);
      } else if (totalCount > 0) {
        pin.addEventListener('click', (e) => {
          e.stopPropagation();
          jumpToZoneInChecklist(zone.id);
        });
      }

      layer.appendChild(pin);
    });
  }

  function jumpToZoneInChecklist(zoneId) {
    if (state.appMode === 'plan' && window.innerWidth < 1024) {
      state.planTab = 'checklist';
      applyStoreLayout();
      updateStoreControlsUI(computeRoute(state.activeStore, state, state.availMem));
    }
    const target = document.getElementById('stop-group-' + zoneId);
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('is-flash');
      setTimeout(() => target.classList.remove('is-flash'), 900);
    }
  }

  function commitPinMove(storeId, zoneId, prevPos, newPos) {
    state.coords[storeId][zoneId] = { x: Number(newPos.x.toFixed(1)), y: Number(newPos.y.toFixed(1)) };
    state.lastPinMove = { storeId: storeId, zoneId: zoneId, prevPos: { x: prevPos.x, y: prevPos.y } };
    state.selectedZoneId = null;
    saveState();

    const zoneShort = ZONE_MAP[zoneId] ? ZONE_MAP[zoneId].short : zoneId;
    showToast(`Moved ${zoneShort}`, {
      undoFn: () => {
        state.coords[storeId][zoneId] = { x: prevPos.x, y: prevPos.y };
        state.lastPinMove = null;
        saveState();
        renderAll();
      }
    });
    renderAll();
  }

  // Calibrate Mode Pointer Handler (Multi-Touch Safe, Direct 1-Finger Drag + Tap-to-Move)
  function attachCalibratePointer(pinEl, zoneId) {
    let isPointerDown = false;
    let hasDragged = false;
    let startX = 0;
    let startY = 0;
    let activePointerId = null;
    let origPos = null;
    const mapCanvas = document.getElementById('mapCanvas');

    pinEl.addEventListener('pointerdown', (e) => {
      if (!state.isCalibrating) return;
      if (isPointerDown) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      if (state.selectedZoneId && state.selectedZoneId !== zoneId) {
        return;
      }

      e.stopPropagation();
      isPointerDown = true;
      hasDragged = false;
      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      const cur = state.coords[state.activeStore][zoneId];
      origPos = { x: cur.x, y: cur.y };

      try { pinEl.setPointerCapture(e.pointerId); } catch (err) {}
    });

    pinEl.addEventListener('pointermove', (e) => {
      if (!isPointerDown || e.pointerId !== activePointerId) return;
      const d = Math.hypot(e.clientX - startX, e.clientY - startY);
      if (!hasDragged && d > 6) {
        hasDragged = true;
        pinEl.classList.add('is-dragging');
        state.selectedZoneId = null;
      }
      if (hasDragged) {
        const rect = mapCanvas.getBoundingClientRect();
        const cx = Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100));
        const cy = Math.max(5, Math.min(92, ((e.clientY - rect.top) / rect.height) * 100));
        state.coords[state.activeStore][zoneId] = { x: Number(cx.toFixed(1)), y: Number(cy.toFixed(1)) };
        pinEl.style.left = `${cx}%`;
        pinEl.style.top = `${cy}%`;
        const liveRoute = computeRoute(state.activeStore, state, state.availMem);
        renderRouteSvg(liveRoute);
        updateStoreControlsUI(liveRoute);
      }
    });

    function finishPointer(e) {
      if (!isPointerDown || e.pointerId !== activePointerId) return;
      isPointerDown = false;
      try { pinEl.releasePointerCapture(e.pointerId); } catch (err) {}
      pinEl.classList.remove('is-dragging');

      if (e.type === 'pointercancel') {
        if (hasDragged && origPos) {
          commitPinMove(state.activeStore, zoneId, origPos, state.coords[state.activeStore][zoneId]);
        }
        return;
      }

      if (hasDragged && origPos) {
        commitPinMove(state.activeStore, zoneId, origPos, state.coords[state.activeStore][zoneId]);
      } else {
        state.selectedZoneId = state.selectedZoneId === zoneId ? null : zoneId;
        renderAll();
      }
    }

    pinEl.addEventListener('pointerup', finishPointer);
    pinEl.addEventListener('pointercancel', finishPointer);
  }

  let mapTapStart = null;
  const mapCanvasEl = document.getElementById('mapCanvas');
  mapCanvasEl.addEventListener('pointerdown', (e) => {
    if (!state.isCalibrating || !state.selectedZoneId) {
      mapTapStart = null;
      return;
    }
    const hitPin = e.target.closest('.zone-pin');
    if (hitPin && hitPin.dataset.zoneId === state.selectedZoneId) {
      mapTapStart = null;
      return;
    }
    mapTapStart = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
  });

  mapCanvasEl.addEventListener('pointercancel', () => { mapTapStart = null; });

  mapCanvasEl.addEventListener('pointerup', (e) => {
    if (!mapTapStart || e.pointerId !== mapTapStart.pointerId) return;
    const d = Math.hypot(e.clientX - mapTapStart.x, e.clientY - mapTapStart.y);
    mapTapStart = null;
    if (d > 10 || !state.isCalibrating || !state.selectedZoneId) return;

    const rect = mapCanvasEl.getBoundingClientRect();
    const cx = Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100));
    const cy = Math.max(5, Math.min(92, ((e.clientY - rect.top) / rect.height) * 100));
    const zid = state.selectedZoneId;
    const prev = state.coords[state.activeStore][zid];
    commitPinMove(state.activeStore, zid, prev, { x: cx, y: cy });
  });

  // ===========================================================================
  // 7. ROUTE-ORDERED CHECKLIST RENDERER
  // ===========================================================================

  function renderChecklist(route) {
    const container = document.getElementById('checklistContainer');
    const reviewBanner = document.getElementById('needsReviewBanner');
    const storeId = state.activeStore;
    const reviewCount = state.items.filter((i) => i.needsReview && isItemAvailable(i, storeId, state.availMem)).length;

    if (reviewCount > 0) {
      reviewBanner.classList.remove('hidden');
      document.getElementById('needsReviewCountText').textContent = `⚠️ Needs Zone Review (${reviewCount})`;
    } else {
      reviewBanner.classList.add('hidden');
    }

    container.innerHTML = '';
    if (state.items.length === 0) {
      container.innerHTML = `<div class="empty-state-box">Your list is empty. Tap <strong>+ Add / Paste</strong> to start.</div>`;
      return;
    }

    const availItems = [];
    const naItems = [];
    state.items.forEach((it) => {
      if (isItemAvailable(it, storeId, state.availMem)) availItems.push(it);
      else naItems.push(it);
    });

    const renderedZones = new Set();
    route.stops.forEach((stop, idx) => {
      renderedZones.add(stop.zoneId);
      const zoneItems = availItems.filter((i) => i.zones[storeId] === stop.zoneId);
      const visibleItems = (state.appMode === 'shop' && state.hideCompleted)
        ? zoneItems.filter((i) => !i.checked)
        : zoneItems;
      if (visibleItems.length > 0) {
        container.appendChild(buildChecklistGroup(stop.zoneId, visibleItems, idx + 1, false));
      }
    });

    if (!(state.appMode === 'shop' && state.hideCompleted)) {
      const completedZoneIds = [...new Set(availItems.map((i) => i.zones[storeId]))].filter((id) => !renderedZones.has(id));
      completedZoneIds.forEach((zid) => {
        const zoneItems = availItems.filter((i) => i.zones[storeId] === zid);
        if (zoneItems.length > 0) {
          container.appendChild(buildChecklistGroup(zid, zoneItems, null, true));
        }
      });
    }

    if (naItems.length > 0 && !(state.appMode === 'shop' && state.hideCompleted)) {
      container.appendChild(buildUnavailableGroup(naItems, storeId));
    }

    if (container.children.length === 0) {
      const exitLbl = (route.endAnchor && route.endAnchor.label) || 'Checkout';
      container.innerHTML = `<div class="empty-state-box">🎉 All items in cart! Head to <strong>${escapeHtml(exitLbl)}</strong>.</div>`;
    }
  }

  function buildUnavailableGroup(items, storeId) {
    const wrapper = document.createElement('div');
    wrapper.className = 'stop-group';
    wrapper.innerHTML = `
      <div class="stop-group-head">
        <div class="stop-head-left">
          <span class="stop-num-circle is-na">—</span>
          <div style="min-width:0;">
            <div class="stop-name">Not Carried at ${escapeHtml(STORES[storeId].shortName)}</div>
            <div class="stop-sub">Excluded from route &amp; running total</div>
          </div>
        </div>
      </div>
    `;
    const listEl = document.createElement('div');
    items.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'check-row is-unavailable';
      row.innerHTML = `
        <div class="check-row-main">
          <div class="check-body">
            <div class="item-title-line">
              <span class="check-item-name">${escapeHtml(item.name)}</span>
            </div>
            ${item.note ? `<div class="item-note">${escapeHtml(item.note)}</div>` : ''}
          </div>
          <div class="check-row-right">
            <button type="button" class="btn btn-secondary btn-sm restore-na-btn">Restore</button>
          </div>
        </div>
      `;
      row.querySelector('.restore-na-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        toggleItemAvailability(item, storeId);
      });
      listEl.appendChild(row);
    });
    wrapper.appendChild(listEl);
    return wrapper;
  }

  function buildChecklistGroup(zoneId, items, stopNum, isDone) {
    const zone = ZONE_MAP[zoneId] || ZONE_MAP.pantry_baking;
    const storeId = state.activeStore;
    const isShop = state.appMode === 'shop';
    const isNext = stopNum === 1;

    const wrapper = document.createElement('div');
    wrapper.id = 'stop-group-' + zone.id;
    let cls = 'stop-group';
    if (zone.cold) cls += ' is-cold';
    if (isDone) cls += ' is-done';
    if (isNext && isShop) cls += ' is-next-shop';
    wrapper.className = cls;

    const nextBadgeText = isShop ? 'STOP 1 · NEXT UP' : 'NEXT';

    wrapper.innerHTML = `
      <div class="stop-group-head">
        <div class="stop-head-left">
          <span class="stop-num-circle ${isDone ? 'is-done' : (isNext ? 'is-next' : '')}">
            ${isDone ? '✓' : stopNum}
          </span>
          <div style="min-width:0;">
            <div class="stop-name">${zone.icon} ${escapeHtml(zone.name)}</div>
            <div class="stop-sub">${escapeHtml(zone.sub)}</div>
          </div>
        </div>
        <div class="stop-badges">
          ${isNext ? `<span class="badge-next">${nextBadgeText}</span>` : ''}
          ${zone.cold ? '<span class="badge-cold">❄️ Cold</span>' : ''}
        </div>
      </div>
    `;

    const listEl = document.createElement('div');
    const zoneOptionsHtml = ZONES.map((z) => `<option value="${z.id}">${z.icon} ${z.short}</option>`).join('');

    items.forEach((item) => {
      const q = Number(item.qty) || 1;
      const eff = getEffectivePrice(item, storeId, state.priceMem);
      const avail = isItemAvailable(item, storeId, state.availMem);
      const isEditingPrice = Boolean(
        state.editingPriceTarget &&
        state.editingPriceTarget.itemId === item.id &&
        state.editingPriceTarget.storeId === storeId
      );
      const justChecked = Boolean(item.checked && lastCheckedAnimId === item.id);

      const row = document.createElement('div');
      row.className = `check-row${isShop ? ' is-shop' : ''}${item.needsReview ? ' is-review' : ''}${item.checked ? ' is-checked-row' : ''}`;

      const priceBtnClass = `price-pill-btn tabular${eff.isUnknown ? ' is-unknown' : ''}${item.checked ? ' is-checked' : ''}`;
      const priceContent = eff.isUnknown
        ? '<span class="price-pill-main">? —</span>'
        : `<span class="price-pill-main">${eff.isSaved ? '<span class="saved-dot"></span>' : ''}<span>${formatMoney(eff.lineTotal)}</span></span>${q > 1 ? `<span class="price-unit-sub">${formatMoney(eff.unitPrice)} ea</span>` : ''}`;

      row.innerHTML = `
        <div class="check-row-main">
          <span class="check-box ${item.checked ? 'is-checked' : ''}${justChecked ? ' is-just-checked' : ''}" role="checkbox" aria-checked="${item.checked ? 'true' : 'false'}" aria-label="Check ${escapeHtml(item.name)}">
            ${item.checked ? '✓' : ''}
          </span>
          <div class="check-body">
            <div class="item-title-line">
              ${q > 1 ? `<span class="qty-badge">${q}×</span>` : ''}
              <span class="check-item-name ${item.checked ? 'is-checked' : ''}">${escapeHtml(item.name)}</span>
              ${item.needsReview ? '<span class="assign-zone-tag">Assign Zone</span>' : ''}
            </div>
            ${item.note ? `<div class="item-note">${escapeHtml(item.note)}</div>` : ''}
            ${(!isShop || item.needsReview) ? `
              <div class="zone-edit-row">
                <select class="zone-select ${item.needsReview ? 'is-review' : 'is-quiet'}" aria-label="Zone for ${escapeHtml(item.name)}">
                  ${zoneOptionsHtml}
                </select>
                ${item.needsReview ? '<button type="button" class="confirm-zone-btn">✓ Keep</button>' : ''}
              </div>
            ` : ''}
          </div>
          <div class="check-row-right">
            <button type="button" class="${priceBtnClass}" aria-label="Edit price for ${escapeHtml(item.name)}">
              ${priceContent}
            </button>
            ${!isShop ? '<button type="button" class="del-item-btn" title="Remove item" aria-label="Remove item">✕</button>' : ''}
          </div>
        </div>
        ${isEditingPrice ? `<div class="price-editor-box">${buildPriceEditorHtml(item, storeId, eff, avail)}</div>` : ''}
      `;

      row.addEventListener('click', (e) => {
        if (e.target.closest('select, button, input, form, .price-editor-box')) return;
        toggleItemChecked(item, storeId);
      });

      const sel = row.querySelector('.zone-select');
      if (sel) {
        sel.value = item.zones[storeId];
        sel.addEventListener('click', (e) => e.stopPropagation());
        sel.addEventListener('change', (e) => {
          e.stopPropagation();
          assignZoneForActiveStore(item, storeId, sel.value);
        });
      }

      const confirmBtn = row.querySelector('.confirm-zone-btn');
      if (confirmBtn && sel) {
        confirmBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          assignZoneForActiveStore(item, storeId, sel.value);
        });
      }

      const priceBtn = row.querySelector('.price-pill-btn');
      if (priceBtn) {
        priceBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openPriceEditorSync(item.id, storeId, false);
        });
      }

      if (isEditingPrice) {
        wirePriceEditorForm(row.querySelector('.price-editor-form'), item, storeId);
      }

      const delBtn = row.querySelector('.del-item-btn');
      if (delBtn) {
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteItemWithUndo(item);
        });
      }

      listEl.appendChild(row);
    });

    wrapper.appendChild(listEl);
    return wrapper;
  }

  function toggleItemChecked(item, storeId) {
    const prevChecked = Boolean(item.checked);
    const prevLastZone = state.lastCheckedZoneId[storeId];
    item.checked = !prevChecked;

    if (item.checked) {
      lastCheckedAnimId = item.id;
      setTimeout(() => {
        if (lastCheckedAnimId === item.id) lastCheckedAnimId = null;
      }, 240);
      state.lastCheckedZoneId[storeId] = item.zones[storeId];
    } else {
      lastCheckedAnimId = null;
      const anyStillChecked = state.items.some((i) => i.checked && isItemAvailable(i, storeId, state.availMem));
      if (!anyStillChecked) {
        state.lastCheckedZoneId[storeId] = null;
      }
    }

    saveState();

    // 4-second Undo toast when checking off an item while Hide Done is ON
    if (item.checked && state.appMode === 'shop' && state.hideCompleted) {
      showToast(`Checked "${item.name}"`, {
        undoFn: () => {
          item.checked = false;
          state.lastCheckedZoneId[storeId] = prevLastZone;
          saveState();
          renderAll();
        }
      });
    }

    renderAll();
  }

  function deleteItemWithUndo(item) {
    const idx = state.items.findIndex((i) => i.id === item.id);
    if (idx === -1) return;
    const removed = state.items[idx];
    state.items.splice(idx, 1);

    if (Sync && typeof Sync.recordDeletion === 'function') {
      Sync.recordDeletion(removed.id);
    }

    if (state.editingPriceTarget && state.editingPriceTarget.itemId === item.id) {
      clearEditingState();
    }
    saveState();
    renderAll();

    showToast(`Removed "${removed.name}"`, {
      undoFn: () => {
        if (Sync && typeof Sync.touchItem === 'function') {
          Sync.touchItem(removed);
        }
        state.items.splice(Math.min(idx, state.items.length), 0, removed);
        saveState();
        renderAll();
      }
    });
  }

  // ===========================================================================
  // 8. LIVE FAMILY SYNC INTEGRATION (window.ClubShopper.Sync)
  // ===========================================================================

  function renderSyncUI(statusObj) {
    const status = statusObj || (Sync ? Sync.getStatus() : {
      paired: false,
      state: 'unpaired',
      lastSyncedAt: null,
      lastUpdatedBy: null,
      pendingChanges: false,
      deviceLabel: 'Phone',
      error: null
    });

    const st = status.state || 'unpaired';
    const stateClass = 'is-' + st;

    // 1. Main Header Sync Pill
    const pillBtn = document.getElementById('syncStatusBtn');
    const pillLabel = document.getElementById('syncStatusLabel');
    const pendingBadge = document.getElementById('syncPendingBadge');
    if (pillBtn && pillLabel) {
      pillBtn.className = 'sync-pill ' + stateClass;
      if (st === 'unpaired') pillLabel.textContent = 'Pair Phone';
      else if (st === 'synced') pillLabel.textContent = 'Synced';
      else if (st === 'syncing') pillLabel.textContent = 'Syncing';
      else if (st === 'offline') pillLabel.textContent = 'Offline';
      else pillLabel.textContent = 'Retry';

      if (pendingBadge) {
        const showPending = Boolean(status.paired && status.pendingChanges && (st === 'offline' || st === 'error'));
        pendingBadge.textContent = '•';
        pendingBadge.classList.toggle('hidden', !showPending);
      }
    }

    // 2. Shop Mode HUD Tiny Sync Dot (visible only when paired)
    const hudSyncBtn = document.getElementById('shopHudSyncBtn');
    const hudSyncDot = document.getElementById('shopHudSyncDot');
    if (hudSyncBtn && hudSyncDot) {
      hudSyncBtn.classList.toggle('hidden', !status.paired);
      hudSyncDot.className = 'sync-dot ' + stateClass;
    }

    // 3. Empty Start Hero spouse hint
    const pairHint = document.getElementById('emptyPairHint');
    if (pairHint) {
      pairHint.classList.toggle('hidden', Boolean(status.paired));
    }

    // 4. Unified Family Sync & Share Sheet
    const sheetPill = document.getElementById('syncSheetPill');
    const unpairedPanel = document.getElementById('syncUnpairedPanel');
    const pairedPanel = document.getElementById('syncPairedPanel');
    const sheetDot = document.getElementById('syncSheetDot');
    const sheetHeadline = document.getElementById('syncSheetHeadline');
    const sheetMeta = document.getElementById('syncSheetMetaLine');
    const namePairedInput = document.getElementById('syncNamePairedInput');

    if (sheetPill) {
      sheetPill.className = 'sheet-status-pill ' + stateClass;
      if (st === 'unpaired') sheetPill.textContent = 'Unpaired';
      else if (st === 'synced') sheetPill.textContent = 'Synced';
      else if (st === 'syncing') sheetPill.textContent = 'Syncing…';
      else if (st === 'offline') sheetPill.textContent = 'Offline';
      else sheetPill.textContent = 'Error';
    }

    if (unpairedPanel && pairedPanel) {
      unpairedPanel.classList.toggle('hidden', Boolean(status.paired));
      pairedPanel.classList.toggle('hidden', !status.paired);
    }

    if (status.paired) {
      if (sheetDot) sheetDot.className = 'sync-dot ' + stateClass;

      if (sheetHeadline) {
        if (st === 'synced') sheetHeadline.textContent = 'Synced';
        else if (st === 'syncing') sheetHeadline.textContent = 'Syncing changes…';
        else if (st === 'offline') sheetHeadline.textContent = status.pendingChanges ? 'Offline · Changes queued' : 'Offline';
        else sheetHeadline.textContent = status.error === 'unauthorized' ? 'Sync key rejected' : 'Sync needs retry';
      }

      if (sheetMeta) {
        if (status.error === 'unauthorized') {
          sheetMeta.textContent = 'Your Family Sync Key did not match the server. Unpair and re-enter your key.';
        } else {
          const parts = [];
          const rel = formatRelativeTime(status.lastSyncedAt);
          if (rel) parts.push('Synced ' + rel);
          if (status.lastUpdatedBy) parts.push('Last edit by ' + status.lastUpdatedBy);
          if (status.pendingChanges && st === 'offline') parts.push('Will auto-sync when back online');
          sheetMeta.textContent = parts.length > 0 ? parts.join(' · ') : 'Live two-phone sync is active.';
        }
      }

      if (namePairedInput && document.activeElement !== namePairedInput) {
        namePairedInput.value = status.deviceLabel || '';
      }
    }
  }

  function handleRemoteSyncUpdate(mergedState, meta) {
    if (!mergedState || typeof mergedState !== 'object') return;

    const prevMirrored = state.samsMirrored;
    state.customDict = {
      costco: sanitizeDict(mergedState.customDict && mergedState.customDict.costco),
      sams: sanitizeDict(mergedState.customDict && mergedState.customDict.sams)
    };
    state.priceMem = {
      costco: sanitizePriceMem(mergedState.priceMem && mergedState.priceMem.costco),
      sams: sanitizePriceMem(mergedState.priceMem && mergedState.priceMem.sams)
    };
    state.availMem = {
      costco: sanitizeAvailMem(mergedState.availMem && mergedState.availMem.costco),
      sams: sanitizeAvailMem(mergedState.availMem && mergedState.availMem.sams)
    };
    state.samsMirrored = Boolean(mergedState.samsMirrored);
    state.samsScanAndGo = Boolean(mergedState.samsScanAndGo);
    state.coords = {
      costco: sanitizeCoords(mergedState.coords && mergedState.coords.costco, 'costco', false),
      sams: sanitizeCoords(mergedState.coords && mergedState.coords.sams, 'sams', state.samsMirrored)
    };

    const nextItems = sanitizeItems(mergedState.items, state.customDict);
    state.items = Array.isArray(nextItems) ? nextItems : [];

    if (prevMirrored !== state.samsMirrored) {
      lastRenderedSvgKey = '';
    }

    // Persist locally without echoing another Sync.push
    saveState({ skipSync: true });

    // Avoid yanking focus out of an active inline price input
    const activeEl = document.activeElement;
    const isTypingPrice = Boolean(
      state.editingPriceTarget &&
      activeEl &&
      activeEl.classList &&
      activeEl.classList.contains('price-text-input')
    );

    if (isTypingPrice) {
      deferredRemoteRender = true;
    } else {
      renderAll();
    }

    if (meta && meta.updatedBy && Sync && meta.updatedBy !== Sync.getDeviceLabel()) {
      showToast(`Synced update from ${meta.updatedBy}`, { duration: 2000 });
    }
  }

  // ===========================================================================
  // 9. SERVERLESS URL-HASH SHARING (#list= / #layout=)
  // ===========================================================================

  function hydrateSharedItem(entry) {
    const name = entry.n;
    const norm = normalizeKey(name);
    const dictMatch = lookupDictionary(name);
    const dictEntry = dictMatch ? dictMatch.entry : null;

    const customC = lookupCustomDict(state.customDict.costco, norm);
    const customS = lookupCustomDict(state.customDict.sams, norm);
    const savedC = lookupCustomDict(state.priceMem.costco, norm);
    const savedS = lookupCustomDict(state.priceMem.sams, norm);

    const dictC = dictEntry ? dictEntry.costco : null;
    const dictS = dictEntry ? dictEntry.sams : null;

    return {
      id: 'item_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      name: name,
      note: entry.nt || '',
      qty: entry.q || 1,
      checked: Boolean(entry.c),
      needsReview: !dictEntry && !customC && !customS,
      isEstimatedUnknown: !dictEntry,
      sizeDiff: dictEntry && dictEntry.sizeDiff ? dictEntry.sizeDiff : null,
      zones: {
        costco: customC || (dictEntry ? dictEntry.zone : 'pantry_baking'),
        sams: customS || (dictEntry ? dictEntry.zone : 'pantry_baking')
      },
      prices: {
        costco: savedC !== undefined ? Number(savedC) : dictC,
        sams: savedS !== undefined ? Number(savedS) : dictS
      },
      dictPrices: { costco: dictC, sams: dictS },
      tags: {
        costco: dictEntry ? dictEntry.cTag : 'Unpriced',
        sams: dictEntry ? dictEntry.sTag : 'Unpriced'
      }
    };
  }

  function clearUrlHash() {
    try {
      if (window.location.hash && window.history && window.history.replaceState) {
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
    } catch (e) {}
  }

  function checkUrlHash() {
    const hash = window.location.hash || '';
    if (!hash) return;

    const decodedList = decodeListHash(hash);
    if (decodedList) {
      state.pendingShared = { type: 'list', data: decodedList };
      renderSharedImportBanner();
      return;
    }

    const decodedLayout = decodeLayoutHash(hash);
    if (decodedLayout) {
      state.pendingShared = { type: 'layout', data: decodedLayout };
      renderSharedImportBanner();
    }
  }

  function renderSharedImportBanner() {
    const banner = document.getElementById('sharedImportBanner');
    const textEl = document.getElementById('sharedImportText');
    const actionsEl = document.getElementById('sharedImportActions');

    if (!state.pendingShared) {
      banner.classList.add('hidden');
      return;
    }

    banner.classList.remove('hidden');
    actionsEl.innerHTML = '';

    if (state.pendingShared.type === 'list') {
      const entries = state.pendingShared.data;
      textEl.textContent = `📋 Shared grocery list (${entries.length} item${entries.length === 1 ? '' : 's'}) ready to load`;

      const replaceBtn = document.createElement('button');
      replaceBtn.type = 'button';
      replaceBtn.className = 'btn btn-primary btn-sm';
      replaceBtn.textContent = 'Replace List';
      replaceBtn.addEventListener('click', () => {
        const prevItems = cloneFallback(state.items);
        state.items = entries.map(hydrateSharedItem);
        state.lastCheckedZoneId = { costco: null, sams: null };
        state.pendingShared = null;
        clearEditingState();
        clearUrlHash();
        saveState({ replaceList: true });
        renderAll();
        showToast(`Loaded ${entries.length} shared items`, {
          undoFn: () => {
            state.items = prevItems;
            saveState({ replaceList: true });
            renderAll();
          }
        });
      });

      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'btn btn-secondary btn-sm';
      addBtn.textContent = 'Add to List';
      addBtn.addEventListener('click', () => {
        const prevItems = cloneFallback(state.items);
        const incoming = entries.map(hydrateSharedItem);
        state.items = [...state.items, ...incoming];
        state.pendingShared = null;
        clearEditingState();
        clearUrlHash();
        saveState();
        renderAll();
        showToast(`Added ${incoming.length} shared items`, {
          undoFn: () => {
            state.items = prevItems;
            saveState({ replaceList: true });
            renderAll();
          }
        });
      });

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn btn-secondary btn-sm';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.addEventListener('click', () => {
        state.pendingShared = null;
        clearUrlHash();
        renderSharedImportBanner();
      });

      actionsEl.append(replaceBtn, addBtn, dismissBtn);
    } else if (state.pendingShared.type === 'layout') {
      const lay = state.pendingShared.data;
      const storeName = STORES[lay.storeId] ? STORES[lay.storeId].shortName : lay.storeId;
      const mirrorLbl = lay.storeId === 'sams' && lay.mirrored ? ' (Mirrored)' : '';
      textEl.textContent = `🗺️ Shared ${storeName} layout${mirrorLbl} ready to apply`;

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'btn btn-primary btn-sm';
      applyBtn.textContent = 'Apply Layout';
      applyBtn.addEventListener('click', () => {
        const prevCoords = cloneFallback(state.coords[lay.storeId]);
        const prevMirrored = state.samsMirrored;
        state.coords[lay.storeId] = sanitizeCoords(lay.coords, lay.storeId, lay.mirrored);
        if (lay.storeId === 'sams') state.samsMirrored = Boolean(lay.mirrored);
        state.activeStore = lay.storeId;
        if (state.items.length > 0) state.view = 'store';
        state.pendingShared = null;
        lastRenderedSvgKey = '';
        clearUrlHash();
        saveState();
        renderAll();
        showToast(`Applied ${storeName} layout!`, {
          undoFn: () => {
            state.coords[lay.storeId] = prevCoords;
            state.samsMirrored = prevMirrored;
            lastRenderedSvgKey = '';
            saveState();
            renderAll();
          }
        });
      });

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn btn-secondary btn-sm';
      dismissBtn.textContent = 'Dismiss';
      dismissBtn.addEventListener('click', () => {
        state.pendingShared = null;
        clearUrlHash();
        renderSharedImportBanner();
      });

      actionsEl.append(applyBtn, dismissBtn);
    }
  }

  function buildShareTextChecklist() {
    const storeId = state.activeStore;
    const store = STORES[storeId];
    const route = computeRoute(storeId, state, state.availMem);
    const totals = computeStoreTotals(state.items, storeId, state.priceMem, state.availMem);

    const lines = [
      `🛒 AisleLooper · ${store.name} (${state.cartPhysics ? 'Cart Physics' : 'Fastest Path'})`,
      `Est. Checkout: ${formatMoney(totals.estTotal)} • In-Cart: ${formatMoney(totals.inCartTotal)} (${totals.checkedCount}/${totals.availableCount} items)`,
      ''
    ];

    route.stops.forEach((stop, idx) => {
      const z = ZONE_MAP[stop.zoneId];
      lines.push(`Stop ${idx + 1}: ${z.icon} ${z.name}`);
      state.items
        .filter((i) => i.zones[storeId] === stop.zoneId && isItemAvailable(i, storeId, state.availMem))
        .forEach((item) => {
          const check = item.checked ? '☑' : '☐';
          const qStr = item.qty > 1 ? `${item.qty}× ` : '';
          const nStr = item.note ? ` (${item.note})` : '';
          const eff = getEffectivePrice(item, storeId, state.priceMem);
          lines.push(`  ${check} ${qStr}${item.name}${nStr} — ${formatMoney(eff.lineTotal)}`);
        });
      lines.push('');
    });

    const stopZoneSet = new Set(route.stops.map((s) => s.zoneId));
    const completedItems = state.items.filter(
      (i) => i.checked && isItemAvailable(i, storeId, state.availMem) && !stopZoneSet.has(i.zones[storeId])
    );
    if (completedItems.length > 0) {
      lines.push('✅ In Cart:');
      completedItems.forEach((item) => {
        const qStr = item.qty > 1 ? `${item.qty}× ` : '';
        const eff = getEffectivePrice(item, storeId, state.priceMem);
        lines.push(`  ☑ ${qStr}${item.name} — ${formatMoney(eff.lineTotal)}`);
      });
    }

    return lines.join('\n').trim();
  }

  // ===========================================================================
  // 10. EVENT LISTENERS, MODALS, SHEETS & NAVIGATION
  // ===========================================================================

  // Outside-tap dismissal for inline price editor & armed pin
  document.addEventListener('click', (e) => {
    if (state.editingPriceTarget) {
      if (!e.target.closest('.price-editor-form, .price-editor-row, .price-editor-box, .price-pill-btn')) {
        clearEditingState();
        deferredRemoteRender = false;
        renderAll();
      }
    }

    if (state.isCalibrating && state.selectedZoneId) {
      if (!e.target.closest('#mapCanvas, #calibBanner')) {
        state.selectedZoneId = null;
        renderAll();
      }
    }
  });

  // Modals: Import Modal & Unified Family Sync / Share Sheet
  const importModal = document.getElementById('importModal');
  const importTextarea = document.getElementById('importTextarea');
  const syncShareModal = document.getElementById('syncShareModal');

  function openImportModal() {
    clearEditingState();
    closeSyncShareModal();
    importModal.classList.remove('hidden');
    document.body.classList.add('modal-open');
  }

  function closeImportModal() {
    importModal.classList.add('hidden');
    if (syncShareModal.classList.contains('hidden')) {
      document.body.classList.remove('modal-open');
    }
  }

  function openSyncShareModal() {
    clearEditingState();
    closeImportModal();
    renderSyncUI(Sync ? Sync.getStatus() : null);
    syncShareModal.classList.remove('hidden');
    document.body.classList.add('modal-open');
  }

  function closeSyncShareModal() {
    syncShareModal.classList.add('hidden');
    if (importModal.classList.contains('hidden')) {
      document.body.classList.remove('modal-open');
    }
  }

  document.getElementById('openImportModalBtn').addEventListener('click', openImportModal);
  document.getElementById('closeImportModalBtn').addEventListener('click', closeImportModal);
  importModal.addEventListener('click', (e) => {
    if (e.target === importModal) closeImportModal();
  });

  document.getElementById('syncStatusBtn').addEventListener('click', openSyncShareModal);
  document.getElementById('shareListBtn').addEventListener('click', openSyncShareModal);
  document.getElementById('shopHudSyncBtn').addEventListener('click', openSyncShareModal);
  document.getElementById('emptyOpenSyncBtn').addEventListener('click', openSyncShareModal);
  document.getElementById('closeSyncShareModalBtn').addEventListener('click', closeSyncShareModal);
  syncShareModal.addEventListener('click', (e) => {
    if (e.target === syncShareModal) closeSyncShareModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (!importModal.classList.contains('hidden')) closeImportModal();
      if (!syncShareModal.classList.contains('hidden')) closeSyncShareModal();
    }
  });

  // Family Sync Sheet Actions
  document.getElementById('syncConnectForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!Sync) return;
    const keyInp = document.getElementById('syncKeyInput');
    const nameInp = document.getElementById('syncNameUnpairedInput');
    const res = Sync.setPairKey(keyInp.value, nameInp.value);
    if (!res.ok) {
      showToast('Enter a valid Family Sync Key (at least 6 characters, no spaces)');
      keyInp.focus();
      return;
    }
    keyInp.value = '';
    renderSyncUI(Sync.getStatus());
    showToast('Connected! Syncing with your household…', { duration: 3000 });
  });

  document.getElementById('sendPairLinkBtn').addEventListener('click', async () => {
    if (!Sync) return;
    const url = Sync.buildPairUrl();
    if (!url) {
      showToast('Connect this phone with your Family Sync Key first');
      return;
    }
    await shareOrCopy(
      {
        title: 'AisleLooper Family Sync',
        text: 'Tap this link to pair your phone for live AisleLooper grocery sync:',
        url: url
      },
      'Copied spouse pair link!'
    );
  });

  document.getElementById('syncNowBtn').addEventListener('click', async () => {
    if (!Sync || !Sync.isPaired()) return;
    const st = Sync.getStatus();
    if (st.pendingChanges) {
      await Sync.flush();
    }
    const res = await Sync.pull(getSyncLocalState());
    renderSyncUI(Sync.getStatus());
    if (res && res.ok) {
      showToast('Synced with household!');
    } else if (res && (res.error === 'unauthorized' || res.reason === 'unauthorized')) {
      showToast('Sync key rejected — check your Family Sync Key');
    } else if (res && res.reason === 'in_flight') {
      showToast('Sync already in progress…');
    } else if (res && res.error && res.error !== 'network_error') {
      showToast('Sync error — please retry');
    } else {
      showToast('Offline — changes stay saved locally');
    }
  });

  document.getElementById('syncNameEditForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!Sync) return;
    const inp = document.getElementById('syncNamePairedInput');
    const saved = Sync.setDeviceLabel(inp.value);
    showToast(`Saved device name "${saved}"`);
  });

  document.getElementById('unpairPhoneBtn').addEventListener('click', () => {
    if (!Sync) return;
    Sync.unpair();
    renderSyncUI(Sync.getStatus());
    showToast('Phone unpaired — local list kept');
  });

  // One-Off Share Actions inside Sheet
  document.getElementById('shareListLinkBtn').addEventListener('click', async () => {
    const hash = encodeListHash(state.items);
    if (!hash) {
      showToast('Add items to your list first');
      return;
    }
    closeSyncShareModal();
    const url = window.location.origin + window.location.pathname + hash;
    await shareOrCopy(
      { title: 'AisleLooper List', text: `Weekly club list (${state.items.length} items)`, url: url },
      'Copied shareable snapshot link!'
    );
  });

  document.getElementById('copyTextChecklistBtn').addEventListener('click', async () => {
    if (state.items.length === 0) {
      showToast('Add items to your list first');
      return;
    }
    closeSyncShareModal();
    const text = buildShareTextChecklist();
    if (await copyTextFallback(text)) {
      showToast('Copied route-ordered checklist!');
    }
  });

  // Paste-First Empty Start Hero Actions
  const emptyPasteTextarea = document.getElementById('emptyPasteTextarea');
  const emptyCompareBtn = document.getElementById('emptyCompareBtn');

  emptyPasteTextarea.addEventListener('input', () => {
    emptyCompareBtn.classList.toggle('is-ready', Boolean(emptyPasteTextarea.value.trim()));
  });

  document.getElementById('emptyClipboardBtn').addEventListener('click', () => {
    pasteFromClipboardInto(emptyPasteTextarea);
  });

  document.getElementById('modalClipboardBtn').addEventListener('click', () => {
    pasteFromClipboardInto(importTextarea);
  });

  emptyCompareBtn.addEventListener('click', () => {
    const raw = emptyPasteTextarea.value;
    if (!raw.trim()) {
      emptyPasteTextarea.focus();
      showToast('Paste or type your grocery list first');
      return;
    }
    const res = parseRawListText(raw, parserContext());
    if (!res.items.length) {
      emptyPasteTextarea.focus();
      showToast('Paste at least one grocery item');
      return;
    }
    const prevItems = cloneFallback(state.items);
    state.items = res.items;
    state.lastCheckedZoneId = { costco: null, sams: null };
    state.view = 'compare';
    emptyPasteTextarea.value = '';
    emptyCompareBtn.classList.remove('is-ready');
    saveState({ replaceList: true });
    renderAll();

    const mergeNote = res.mergedCount > 0 ? ` (merged ${res.mergedCount} duplicate${res.mergedCount === 1 ? '' : 's'})` : '';
    showToast(`Comparing ${res.items.length} items${mergeNote}`, {
      undoFn: () => {
        state.items = prevItems;
        saveState({ replaceList: true });
        renderAll();
      }
    });
  });

  document.getElementById('emptyFileUploadInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      emptyPasteTextarea.value = String(ev.target.result || '');
      emptyPasteTextarea.dispatchEvent(new Event('input', { bubbles: true }));
      showToast(`Loaded "${file.name}" — tap Compare Clubs →`);
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  // Store Entry & Switching (Instant switch preserving checkmarks!)
  function enterStore(storeId) {
    clearEditingState();
    state.activeStore = storeId;
    state.view = 'store';
    state.isCalibrating = false;
    state.selectedZoneId = null;
    saveState();
    renderAll();
    window.scrollTo(0, 0);
  }

  document.getElementById('shopCostcoBtn').addEventListener('click', () => enterStore('costco'));
  document.getElementById('shopSamsBtn').addEventListener('click', () => enterStore('sams'));

  document.getElementById('backToCompareBtn').addEventListener('click', () => {
    clearEditingState();
    state.view = 'compare';
    state.isCalibrating = false;
    state.selectedZoneId = null;
    saveState();
    renderAll();
    window.scrollTo(0, 0);
  });

  function switchOtherStore() {
    clearEditingState();
    state.activeStore = state.activeStore === 'costco' ? 'sams' : 'costco';
    state.isCalibrating = false;
    state.selectedZoneId = null;
    saveState();
    showToast(`Switched to ${STORES[state.activeStore].shortName}`);
    renderAll();
  }

  document.getElementById('headerStoreSwitchBtn').addEventListener('click', switchOtherStore);
  document.getElementById('shopHudStoreChip').addEventListener('click', switchOtherStore);

  // Plan vs Shop Mode
  document.getElementById('appModePlanBtn').addEventListener('click', () => {
    clearEditingState();
    state.appMode = 'plan';
    state.isCalibrating = false;
    state.selectedZoneId = null;
    state.shopQuickAddOpen = false;
    saveState();
    renderAll();
  });

  document.getElementById('appModeShopBtn').addEventListener('click', () => {
    clearEditingState();
    state.appMode = 'shop';
    state.isCalibrating = false;
    state.selectedZoneId = null;
    state.shopQuickAddOpen = false;
    saveState();
    renderAll();
    window.scrollTo(0, 0);
  });

  // Shop Mode Bottom Thumb Dock Controls
  document.getElementById('dockMapBtn').addEventListener('click', () => {
    state.shopMiniMapOpen = !state.shopMiniMapOpen;
    if (!state.shopMiniMapOpen) {
      state.isCalibrating = false;
      state.selectedZoneId = null;
    }
    renderAll();
    if (state.shopMiniMapOpen) window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  document.getElementById('shopCloseMiniMapBtn').addEventListener('click', () => {
    state.shopMiniMapOpen = false;
    state.isCalibrating = false;
    state.selectedZoneId = null;
    renderAll();
  });

  // Collapsible Quick Add in Shop Mode (Synchronous focus inside tap gesture!)
  document.getElementById('dockAddBtn').addEventListener('click', () => {
    state.shopQuickAddOpen = !state.shopQuickAddOpen;
    const quickForm = document.getElementById('quickAddForm');
    const dockAddBtn = document.getElementById('dockAddBtn');
    const inp = document.getElementById('quickAddInput');
    quickForm.classList.toggle('hidden', !state.shopQuickAddOpen);
    dockAddBtn.classList.toggle('is-active', state.shopQuickAddOpen);
    if (state.shopQuickAddOpen && inp) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      inp.focus();
    }
  });

  document.getElementById('dockHideDoneBtn').addEventListener('click', () => {
    state.hideCompleted = !state.hideCompleted;
    saveState();
    renderAll();
  });

  document.getElementById('dockPlanBtn').addEventListener('click', () => {
    clearEditingState();
    state.appMode = 'plan';
    state.isCalibrating = false;
    state.selectedZoneId = null;
    state.shopQuickAddOpen = false;
    saveState();
    renderAll();
  });

  // Mobile Plan Tabs
  document.getElementById('tabMapBtn').addEventListener('click', () => {
    state.planTab = 'map';
    renderAll();
  });
  document.getElementById('tabChecklistBtn').addEventListener('click', () => {
    state.planTab = 'checklist';
    renderAll();
  });

  // Route Mode Compact Segmented Switch (Fastest | Physics)
  document.getElementById('routeFastestBtn').addEventListener('click', () => {
    if (!state.cartPhysics) return;
    state.cartPhysics = false;
    saveState();
    showToast('Fastest Path ON (shortest physical loop)');
    renderAll();
  });

  document.getElementById('routePhysicsBtn').addEventListener('click', () => {
    if (state.cartPhysics) return;
    state.cartPhysics = true;
    saveState();
    showToast('Cart Physics ON (heavy base first, cold last)');
    renderAll();
  });

  // Collapsible Map Tools Drawer Toggle
  document.getElementById('mapToolsToggleBtn').addEventListener('click', () => {
    state.mapToolsOpen = !state.mapToolsOpen;
    renderAll();
  });

  // Pin Visibility
  document.getElementById('pinsAllBtn').addEventListener('click', () => {
    state.pinVisibility = 'all';
    saveState();
    renderAll();
  });
  document.getElementById('pinsActiveBtn').addEventListener('click', () => {
    state.pinVisibility = 'active';
    saveState();
    renderAll();
  });

  // Explicit Calibrate Map Mode (Plan + Shop Mini-Map)
  function toggleCalibrateMode() {
    state.isCalibrating = !state.isCalibrating;
    state.selectedZoneId = null;
    renderAll();
  }

  document.getElementById('calibrateMapBtn').addEventListener('click', toggleCalibrateMode);
  document.getElementById('shopMovePinBtn').addEventListener('click', toggleCalibrateMode);
  document.getElementById('calibDoneBtn').addEventListener('click', () => {
    state.isCalibrating = false;
    state.selectedZoneId = null;
    renderAll();
  });
  document.getElementById('calibCancelPinBtn').addEventListener('click', () => {
    state.selectedZoneId = null;
    renderAll();
  });
  document.getElementById('calibUndoBtn').addEventListener('click', () => {
    const move = state.lastPinMove;
    if (!move || move.storeId !== state.activeStore) return;
    state.coords[move.storeId][move.zoneId] = { x: move.prevPos.x, y: move.prevPos.y };
    state.lastPinMove = null;
    saveState();
    showToast(`Undid ${ZONE_MAP[move.zoneId].short} move`);
    renderAll();
  });

  // Sam's Club Mirror & Scan & Go Exit Toggles
  document.getElementById('samsMirrorBtn').addEventListener('click', () => {
    state.samsMirrored = !state.samsMirrored;
    state.coords.sams = mirrorCoords(state.coords.sams);
    state.selectedZoneId = null;
    state.lastPinMove = null;
    lastRenderedSvgKey = '';
    saveState();
    showToast(state.samsMirrored ? "Sam's Club map mirrored left ↔ right" : "Sam's Club standard orientation");
    renderAll();
  });

  document.getElementById('samsScanAndGoBtn').addEventListener('click', () => {
    state.samsScanAndGo = !state.samsScanAndGo;
    saveState();
    showToast(state.samsScanAndGo ? 'Routing to Scan & Go Exit' : 'Routing to Checkout Lanes');
    renderAll();
  });

  // Share Layout Link & Protected Reset Map
  document.getElementById('shareLayoutBtn').addEventListener('click', async () => {
    const storeId = state.activeStore;
    const mirrored = storeId === 'sams' && state.samsMirrored;
    const hash = encodeLayoutHash(storeId, mirrored, state.coords[storeId]);
    if (!hash) {
      showToast('Could not encode map layout');
      return;
    }
    const url = window.location.origin + window.location.pathname + hash;
    await shareOrCopy(
      { title: `${STORES[storeId].shortName} Map Layout`, text: `Calibrated ${STORES[storeId].shortName} layout`, url: url },
      'Copied shareable layout link!'
    );
  });

  document.getElementById('resetMapBtn').addEventListener('click', () => {
    const storeId = state.activeStore;
    const mirrored = storeId === 'sams' && state.samsMirrored;
    const prevCoords = cloneFallback(state.coords[storeId]);
    state.coords[storeId] = getDefaultCoords(storeId, mirrored);
    state.selectedZoneId = null;
    state.lastPinMove = null;
    saveState();
    renderAll();
    showToast(`Reset ${STORES[storeId].shortName} map`, {
      undoFn: () => {
        state.coords[storeId] = prevCoords;
        saveState();
        renderAll();
      }
    });
  });

  // Quick Add, Protected Clear Checkmarks, Clear List & Demo List
  document.getElementById('quickAddForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('quickAddInput');
    const item = parseRawLine(input.value, parserContext());
    if (item) {
      state.items.push(item);
      saveState();
      input.value = '';
      showToast(`Added "${item.name}"`);
      renderAll();
    }
  });

  document.getElementById('clearChecksBtn').addEventListener('click', () => {
    const prevCheckedIds = state.items.filter((i) => i.checked).map((i) => i.id);
    if (prevCheckedIds.length === 0) {
      showToast('No checkmarks to clear');
      return;
    }
    const prevLast = cloneFallback(state.lastCheckedZoneId);
    state.items.forEach((i) => { i.checked = false; });
    state.lastCheckedZoneId = { costco: null, sams: null };
    saveState();
    renderAll();
    showToast('Cleared checkmarks', {
      undoFn: () => {
        const set = new Set(prevCheckedIds);
        state.items.forEach((i) => { if (set.has(i.id)) i.checked = true; });
        state.lastCheckedZoneId = prevLast;
        saveState();
        renderAll();
      }
    });
  });

  function clearListWithUndo() {
    if (state.items.length === 0) return;
    const prevItems = cloneFallback(state.items);
    const prevLast = cloneFallback(state.lastCheckedZoneId);
    clearEditingState();
    state.items = [];
    state.lastCheckedZoneId = { costco: null, sams: null };
    state.view = 'compare';
    saveState({ replaceList: true });
    renderAll();
    window.scrollTo(0, 0);
    showToast('Cleared grocery list', {
      undoFn: () => {
        state.items = prevItems;
        state.lastCheckedZoneId = prevLast;
        saveState({ replaceList: true });
        renderAll();
      }
    });
  }

  function restoreSampleWithUndo() {
    const prevItems = cloneFallback(state.items);
    const prevLast = cloneFallback(state.lastCheckedZoneId);
    clearEditingState();
    const res = parseRawListText(DEFAULT_RAW_LIST, parserContext());
    state.items = res.items;
    state.lastCheckedZoneId = { costco: null, sams: null };
    saveState({ replaceList: true });
    renderAll();
    showToast('Loaded 15-item demo list', {
      undoFn: () => {
        state.items = prevItems;
        state.lastCheckedZoneId = prevLast;
        saveState({ replaceList: true });
        renderAll();
      }
    });
  }

  document.getElementById('compareClearListBtn').addEventListener('click', clearListWithUndo);
  document.getElementById('emptyLoadDemoBtn').addEventListener('click', restoreSampleWithUndo);
  document.getElementById('restoreSampleBtn').addEventListener('click', restoreSampleWithUndo);
  document.getElementById('compareRestoreSampleBtn').addEventListener('click', restoreSampleWithUndo);

  document.getElementById('scrollToReviewBtn').addEventListener('click', () => {
    const target = document.querySelector('#checklistContainer .is-review');
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

  // Import Modal File Upload & Import Actions
  document.getElementById('fileUploadInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      importTextarea.value = String(ev.target.result || '');
      showToast(`Loaded "${file.name}"`);
    };
    reader.readAsText(file);
    e.target.value = '';
  });

  function processImport(mode) {
    const res = parseRawListText(importTextarea.value, parserContext());
    if (!res.items.length) {
      showToast('Paste at least one item first');
      return;
    }
    const prevItems = cloneFallback(state.items);
    const isReplace = mode === 'replace';
    clearEditingState();

    if (isReplace) {
      state.items = res.items;
      state.lastCheckedZoneId = { costco: null, sams: null };
      state.view = 'compare';
    } else {
      state.items = [...state.items, ...res.items];
    }

    saveState({ replaceList: isReplace });
    importTextarea.value = '';
    closeImportModal();
    renderAll();

    const mergeNote = res.mergedCount > 0 ? ` (merged ${res.mergedCount} duplicate${res.mergedCount === 1 ? '' : 's'})` : '';
    showToast(`${isReplace ? 'Started new list with' : 'Added'} ${res.items.length} items${mergeNote}`, {
      undoFn: () => {
        state.items = prevItems;
        saveState({ replaceList: true });
        renderAll();
      }
    });
  }

  document.getElementById('replaceImportBtn').addEventListener('click', () => processImport('replace'));
  document.getElementById('appendImportBtn').addEventListener('click', () => processImport('append'));

  // ===========================================================================
  // 11. OFFLINE SERVICE WORKER REGISTRATION & UPDATE PROMPT
  // ===========================================================================

  function registerOfflineSw() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        function promptReload(worker) {
          showToast('App update ready', {
            actionLabel: 'Reload',
            duration: 12000,
            onAction: () => {
              worker.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        }

        if (reg.waiting && navigator.serviceWorker.controller) {
          promptReload(reg.waiting);
        }

        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              promptReload(newWorker);
            }
          });
        });
      }).catch(() => {});

      let reloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloading) return;
        reloading = true;
        window.location.reload();
      });
    });
  }

  // ===========================================================================
  // 12. BOOT SEQUENCE (PAIR HASH -> SYNC INIT -> SHARED HASH -> RENDER)
  // ===========================================================================

  function handleAppHashChange() {
    if (Sync && typeof Sync.checkPairHash === 'function') {
      const pairRes = Sync.checkPairHash();
      if (pairRes) {
        if (pairRes.paired) {
          renderSyncUI(Sync.getStatus());
          showToast('Paired! Live family sync is active.', { duration: 3500 });
        } else {
          showToast('Invalid pair link — check your Family Sync Key');
        }
        return;
      }
    }
    checkUrlHash();
  }

  function extractRawPairToken(hashStr) {
    const trimmed = String(hashStr || '').replace(/^#/, '');
    const m = trimmed.match(/(?:^|&)pair=([^&]*)/);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]).trim();
    } catch (e) {
      return m[1].trim();
    }
  }

  function isValidPairToken(tok) {
    return typeof tok === 'string' && tok.length >= 6 && tok.length <= 256 && !/[\s#&\u0000-\u001f\u007f]/.test(tok);
  }

  // Register hashchange BEFORE Sync.init so we capture #pair= toast cleanly
  window.addEventListener('hashchange', handleAppHashChange);

  const bootRawPairToken = extractRawPairToken(window.location.hash || '');
  const bootHadPairHash = bootRawPairToken !== null;
  const bootPairValid = bootHadPairHash && isValidPairToken(bootRawPairToken);

  if (Sync && typeof Sync.init === 'function') {
    Sync.init({
      getLocalState: getSyncLocalState,
      onRemoteUpdate: handleRemoteSyncUpdate,
      onStatusChange: renderSyncUI
    });
  }

  if (bootHadPairHash && Sync) {
    if (bootPairValid && Sync.isPaired()) {
      showToast('Paired! Live family sync is active.', { duration: 3500 });
    } else {
      showToast('Invalid pair link — check your Family Sync Key');
    }
  }

  checkUrlHash();
  renderAll();
  registerOfflineSw();
})(typeof window !== 'undefined' ? window : globalThis);
