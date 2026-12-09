// =============================================================================
// AisleLooper — Costco Smart Shopping Assistant (v2 Controller)
// Offline-First Static PWA · Zero External Dependencies
// Integrates: ClubShopper.Layout, .Habits, .Ingestion, .Barcode, .Sync
// =============================================================================

(function (global) {
  'use strict';

  const CS = (global.ClubShopper = global.ClubShopper || {});
  const Layout = CS.Layout;
  const Habits = CS.Habits;
  const Ingestion = CS.Ingestion;
  const Sync = CS.Sync;

  const SAMPLE_SOUTHLAKE_RECEIPT = [
    'COSTCO WHOLESALE',
    'SOUTHLAKE #669',
    '2601 E STATE HWY 114',
    'SOUTHLAKE, TX 76092',
    '03/15/2026 14:22:10',
    'E 1142843 KS ORG BTR 4LB            13.99',
    'E 1294851 GRILLOS PKLS 52OZ          6.99',
    'E 4910221 KS HVY WHP CRM 32OZ        8.79',
    'E 5120988 KS ORG HUMM 20CT           7.99',
    'E 204918200248 ORG CHKN BRST 2.48 LB 24.87',
    'E 8842100 POPPI SODA 15PK           19.99',
    '0000368412 / 8842100                 4.00-',
    'SUBTOTAL                            78.62',
    'TAX                                  1.32',
    'TOTAL                               79.94'
  ].join('\n');

  // ---------------------------------------------------------------------------
  // 1. STATE & RUNTIME REFS
  // ---------------------------------------------------------------------------

  const state = {
    household: cloneHousehold(Layout.DEFAULT_HOUSEHOLD),
    sku_catalog: [],
    active_list: [],
    trip_dates: [],
    dismissed_routine: {},
    list_epoch: 0,
    activeView: 'draft', // 'draft' | 'shop' | 'layout' | 'catalog'
    hideDoneInShop: false,
    showShopMiniMap: false,
    catalogFilter: 'all', // 'all' | 'routine' | 'due' | 'brand'
    catalogQuery: ''
  };

  let lastDraftResult = {
    activeList: [],
    routineItems: [],
    adHocItems: [],
    autoAddedCount: 0,
    dueSoonSkus: []
  };

  let storageWarningShown = false;
  let editingShopPriceId = null;
  let lastJustCheckedId = null;
  let toastTimer = null;
  let toastActionHandler = null;
  let wakeLockSentinel = null;
  let swRegistration = null;

  // Scanner transient state
  let scannerMode = 'receipt'; // 'receipt' | 'barcode'
  let parsedReceiptState = null; // { purchase_date, matched, learnRows }
  let receiptPhotoObjectUrl = null;
  let barcodeScannerInst = null;
  let lastBarcodeLookup = null;
  let barcodeSectionTouched = false;

  // Interactive Map & Layout Drag state
  let layoutDragState = null;
  let selectedMapSectionId = null;
  let isCalibratingMap = false;
  let calibratingSelectedPinId = null;
  let mapPinDragState = null;
  let shopFlashTimer = null;

  // ---------------------------------------------------------------------------
  // 2. SAFE UTILITIES & STORAGE PERSISTENCE
  // ---------------------------------------------------------------------------

  function cloneHousehold(hh) {
    const base = hh && typeof hh === 'object' ? hh : Layout.DEFAULT_HOUSEHOLD;
    return {
      household_id: base.household_id || 'southlake_home',
      default_warehouse: base.default_warehouse || 'Southlake_TX',
      warehouse_label: base.warehouse_label || 'Costco Southlake (#669)',
      section_order: Layout.normalizeSectionOrder(base.section_order),
      section_order_updated_at: Number(base.section_order_updated_at) || 0,
      section_coords: Layout.normalizeSectionCoords(base.section_coords),
      section_coords_updated_at: Number(base.section_coords_updated_at) || 0
    };
  }

  function deepClone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function escapeHtml(str) {
    return String(str === undefined || str === null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function on(node, eventName, handler, opts) {
    if (node && typeof node.addEventListener === 'function') {
      node.addEventListener(eventName, handler, opts);
    }
  }

  function formatMoney(val) {
    if (val === null || val === undefined || val === '' || !Number.isFinite(Number(val))) {
      return '$0.00';
    }
    return '$' + Number(val).toFixed(2);
  }

  function makeItemId(prefix) {
    return (prefix || 'item') + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  }

  function makeSkuKeyFromName(name) {
    const norm = Ingestion.singularizeKey(Ingestion.normalizeKey(name));
    if (!norm) return 'sku_' + Date.now();
    return 'sku:' + norm.replace(/\s+/g, '_').slice(0, 64);
  }

  function findSkuByKey(skuKey) {
    if (!skuKey) return null;
    for (let i = 0; i < state.sku_catalog.length; i++) {
      if (state.sku_catalog[i] && state.sku_catalog[i].sku_key === skuKey) {
        return state.sku_catalog[i];
      }
    }
    return null;
  }

  function findSkuByNormalizedName(displayName) {
    const normTarget = Ingestion.singularizeKey(Ingestion.normalizeKey(displayName));
    if (!normTarget) return null;
    for (let i = 0; i < state.sku_catalog.length; i++) {
      const sku = state.sku_catalog[i];
      if (!sku) continue;
      if (Ingestion.singularizeKey(Ingestion.normalizeKey(sku.display_name)) === normTarget) {
        return sku;
      }
    }
    return null;
  }

  function isSkuInActiveList(skuKey, displayName) {
    const normTarget = displayName ? Ingestion.singularizeKey(Ingestion.normalizeKey(displayName)) : '';
    for (let i = 0; i < state.active_list.length; i++) {
      const it = state.active_list[i];
      if (!it) continue;
      if (skuKey && it.sku_key === skuKey) return true;
      if (normTarget && Ingestion.singularizeKey(Ingestion.normalizeKey(it.display_name)) === normTarget) {
        return true;
      }
    }
    return false;
  }

  function getStoredSyncKey() {
    try {
      return String(safeLsGet(Layout.STORAGE_KEYS.SYNC_KEY) || '').trim();
    } catch (e) {
      return '';
    }
  }

  function recomputeCatalogRatios() {
    const totalTrips = state.trip_dates.length;
    state.sku_catalog = state.sku_catalog.map(function (sku) {
      return Habits.recalculateSkuStats(sku, totalTrips);
    });
  }

  function safeLsGet(key) {
    try {
      return global.localStorage ? global.localStorage.getItem(key) : null;
    } catch (e) {
      return null;
    }
  }

  function safeLsSet(key, val) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(key, val);
        return true;
      }
    } catch (e) {
      if (!storageWarningShown) {
        storageWarningShown = true;
        showToast('Storage full or Private Mode — changes may not persist.', null, 4500);
      }
    }
    return false;
  }

  function loadStateFromStorage() {
    const K = Layout.STORAGE_KEYS;

    try {
      const rawHH = safeLsGet(K.HOUSEHOLD);
      if (rawHH) state.household = cloneHousehold(JSON.parse(rawHH));
    } catch (e) {}

    try {
      const rawCatalog = safeLsGet(K.SKU_CATALOG);
      if (rawCatalog) {
        const parsed = JSON.parse(rawCatalog);
        if (Array.isArray(parsed)) state.sku_catalog = parsed;
      }
    } catch (e) {}

    try {
      const rawList = safeLsGet(K.ACTIVE_LIST);
      if (rawList) {
        const parsed = JSON.parse(rawList);
        if (Array.isArray(parsed)) state.active_list = parsed;
      }
    } catch (e) {}

    try {
      const rawTrips = safeLsGet(K.TRIP_DATES);
      if (rawTrips) {
        const parsed = JSON.parse(rawTrips);
        if (Array.isArray(parsed)) state.trip_dates = parsed;
      }
    } catch (e) {}

    try {
      const rawUi = safeLsGet(K.UI_STATE);
      if (rawUi) {
        const ui = JSON.parse(rawUi);
        if (ui && typeof ui === 'object') {
          if (['draft', 'shop', 'layout', 'catalog'].indexOf(ui.activeView) !== -1) {
            state.activeView = ui.activeView;
          }
          state.hideDoneInShop = Boolean(ui.hideDoneInShop);
          state.showShopMiniMap = Boolean(ui.showShopMiniMap);
          if (ui.dismissed_routine && typeof ui.dismissed_routine === 'object') {
            state.dismissed_routine = ui.dismissed_routine;
          }
          if (Number.isFinite(Number(ui.list_epoch)) && Number(ui.list_epoch) > 0) {
            state.list_epoch = Math.floor(Number(ui.list_epoch));
          }
          if (['all', 'routine', 'due', 'brand'].indexOf(ui.catalogFilter) !== -1) {
            state.catalogFilter = ui.catalogFilter;
          }
        }
      }
    } catch (e) {}

    recomputeCatalogRatios();
  }

  function persistState() {
    const K = Layout.STORAGE_KEYS;
    safeLsSet(K.HOUSEHOLD, JSON.stringify(state.household));
    safeLsSet(K.SKU_CATALOG, JSON.stringify(state.sku_catalog));
    safeLsSet(K.ACTIVE_LIST, JSON.stringify(state.active_list));
    safeLsSet(K.TRIP_DATES, JSON.stringify(state.trip_dates));
    safeLsSet(K.UI_STATE, JSON.stringify({
      activeView: state.activeView,
      hideDoneInShop: state.hideDoneInShop,
      showShopMiniMap: state.showShopMiniMap,
      dismissed_routine: state.dismissed_routine,
      list_epoch: state.list_epoch,
      catalogFilter: state.catalogFilter
    }));
  }

  function getSyncPayload() {
    return {
      household: state.household,
      sku_catalog: state.sku_catalog,
      active_list: state.active_list,
      trip_dates: state.trip_dates,
      dismissed_routine: state.dismissed_routine,
      list_epoch: state.list_epoch
    };
  }

  function saveAndSync(opts) {
    persistState();
    if (Sync && Sync.isPaired()) {
      Sync.push(getSyncPayload(), opts || undefined);
    }
  }

  function captureUndoSnapshot() {
    return {
      household: deepClone(state.household),
      sku_catalog: deepClone(state.sku_catalog),
      active_list: deepClone(state.active_list),
      trip_dates: deepClone(state.trip_dates),
      dismissed_routine: deepClone(state.dismissed_routine),
      list_epoch: state.list_epoch
    };
  }

  function restoreUndoSnapshot(snap, message) {
    if (!snap) return;
    state.household = cloneHousehold(snap.household);
    state.sku_catalog = deepClone(snap.sku_catalog);
    state.active_list = deepClone(snap.active_list);
    state.trip_dates = deepClone(snap.trip_dates);
    state.dismissed_routine = deepClone(snap.dismissed_routine);
    state.list_epoch = snap.list_epoch || state.list_epoch;
    recomputeCatalogRatios();
    refreshWeeklyDraft({ skipAutoAdd: true });
    saveAndSync();
    renderAll();
    if (message) showToast(message);
  }

  // ---------------------------------------------------------------------------
  // 3. DOM REFERENCES
  // ---------------------------------------------------------------------------

  const el = {};

  function cacheDom() {
    const ids = [
      'themeColorMeta', 'appHeader', 'headerMainRow', 'mainTabBar',
      'syncStatusBtn', 'syncStatusDot', 'syncStatusLabel', 'syncPendingBadge',
      'openScannerBtn', 'tabDraftBtn', 'tabShopBtn', 'tabLayoutBtn', 'tabCatalogBtn',
      'tabDraftBadge', 'tabShopBadge', 'tabCatalogBadge',
      'draftView', 'shopView', 'layoutView', 'catalogView',
      'smartSearchForm', 'smartSearchInput', 'smartSearchClearBtn', 'autocompleteList',
      'actionScanReceiptBtn', 'actionScanBarcodeBtn', 'actionPasteNotesBtn',
      'welcomeCard', 'welcomeScanReceiptBtn', 'welcomePasteNotesBtn', 'welcomeSeedStaplesBtn',
      'dueSoonCard', 'dueSoonChips', 'draftSectionsWrap',
      'routineCountBadge', 'routineList', 'adHocCountBadge', 'adHocList', 'clearAdHocBtn',
      'launchShopWrap', 'startShopLoopBtn', 'startShopLoopLabel', 'draftEstSummary', 'draftResetListBtn',
      'shopTripStrip', 'hudProgressText', 'hudStopsSummary', 'hudInCartTotal', 'hudEstTotal', 'hudProgressBar',
      'shopAddToggleBtn', 'shopMiniMapBtn', 'shopHideDoneBtn', 'shopHideDoneLabel', 'shopFinishTripBtn',
      'shopQuickAddWrap', 'shopQuickAddForm', 'shopQuickAddInput', 'shopAutocompleteList',
      'shopMiniMapCard', 'shopMiniMapHint', 'shopMapCanvas', 'shopMapBaseLayer', 'shopMapRouteSvg', 'shopMapPinLayer',
      'shopEmptyState', 'shopEmptyGoDraftBtn', 'shopStopsContainer',
      'warehouseMapCard', 'calibrateMapBtn', 'resetLayoutOrderBtn', 'mapCalibrateBanner', 'resetMapPinsBtn',
      'mainMapCanvas', 'mainMapBaseLayer', 'mainMapRouteSvg', 'mainMapPinLayer', 'mapZoneDetailBar',
      'layoutZoneList',
      'catalogSummaryMeta', 'catalogAddViaScanBtn', 'catalogSearchInput', 'catalogFilterBar',
      'catalogEmptyState', 'catalogEmptyScanBtn', 'catalogEmptySeedBtn', 'catalogList',
      'scannerModal', 'closeScannerModalBtn', 'scannerTabReceipt', 'scannerTabBarcode',
      'scannerReceiptPanel', 'scannerBarcodePanel',
      'receiptInputStep', 'receiptResultsStep', 'receiptPairNotice', 'receiptOpenPairBtn',
      'pasteReceiptClipboardBtn', 'receiptPhotoInput',
      'receiptSnapHeroLabel', 'receiptPhotoPreviewWrap', 'receiptPhotoPreviewImg',
      'receiptScanStatusWrap', 'receiptScanStatusTitle', 'receiptScanStatusSub',
      'receiptTextFallback', 'receiptTextarea',
      'loadSampleReceiptBtn', 'parseReceiptBtn', 'receiptDateInput', 'receiptBackToInputBtn',
      'receiptMatchedSummary', 'receiptLearnWrap', 'receiptLearnTitle', 'receiptLearnList', 'saveReceiptBtn',
      'startCameraScanBtn', 'barcodePhotoInput',
      'barcodeViewport', 'barcodeVideo', 'barcodeLiveControls',
      'stopCameraScanBtn', 'barcodeZoomBtn', 'snapCameraFrameBtn', 'barcodeCameraStatus',
      'manualBarcodeForm', 'manualBarcodeInput', 'barcodeResultWrap',
      'pasteModal', 'closePasteModalBtn', 'pasteModalClipboardBtn', 'pasteModalFileInput',
      'pasteModalTextarea', 'pasteModalAppendBtn', 'pasteModalReplaceBtn',
      'finishTripModal', 'closeFinishTripBtn', 'finishTripCountLine', 'finishTripSpendLine',
      'finishTripDateInput', 'cancelFinishTripBtn', 'confirmFinishTripBtn',
      'syncModal', 'closeSyncModalBtn', 'syncSheetPill', 'syncUnpairedPanel', 'syncPairedPanel',
      'syncConnectForm', 'syncKeyInput', 'syncNameUnpairedInput',
      'syncSheetDot', 'syncSheetHeadline', 'syncSheetMetaLine',
      'sendPairLinkBtn', 'syncNowBtn', 'syncNameEditForm', 'syncNamePairedInput', 'unpairPhoneBtn',
      'copySortedChecklistBtn',
      'toast', 'toastMessage', 'toastActionBtn'
    ];
    for (let i = 0; i < ids.length; i++) {
      el[ids[i]] = document.getElementById(ids[i]);
    }
  }

  // ---------------------------------------------------------------------------
  // 4. TOAST & WAKE LOCK HELPERS
  // ---------------------------------------------------------------------------

  function showToast(message, actionOpts, durationMs) {
    if (!el.toast || !el.toastMessage) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }

    el.toastMessage.textContent = message;
    toastActionHandler = null;

    if (actionOpts && typeof actionOpts.onClick === 'function') {
      if (el.toastActionBtn) {
        el.toastActionBtn.textContent = actionOpts.label || 'Undo';
        el.toastActionBtn.classList.remove('hidden');
      }
      el.toast.classList.add('is-interactive');
      toastActionHandler = actionOpts.onClick;
    } else {
      if (el.toastActionBtn) el.toastActionBtn.classList.add('hidden');
      el.toast.classList.remove('is-interactive');
    }

    el.toast.classList.add('is-visible');
    const ms = durationMs !== undefined ? durationMs : (actionOpts ? 4200 : 2800);
    if (ms > 0) {
      toastTimer = setTimeout(hideToast, ms);
    }
  }

  function hideToast() {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    toastActionHandler = null;
    if (el.toast) {
      el.toast.classList.remove('is-visible');
      el.toast.classList.remove('is-interactive');
    }
  }

  async function requestWakeLock() {
    try {
      if (global.navigator && global.navigator.wakeLock && typeof global.navigator.wakeLock.request === 'function') {
        if (!wakeLockSentinel) {
          wakeLockSentinel = await global.navigator.wakeLock.request('screen');
          wakeLockSentinel.addEventListener('release', function () {
            wakeLockSentinel = null;
          });
        }
      }
    } catch (e) {}
  }

  function releaseWakeLock() {
    try {
      if (wakeLockSentinel) {
        wakeLockSentinel.release();
        wakeLockSentinel = null;
      }
    } catch (e) {
      wakeLockSentinel = null;
    }
  }

  // ---------------------------------------------------------------------------
  // 5. WEEKLY DRAFT COMPUTATION & ZERO-JUMP VIEW SWITCHING
  // ---------------------------------------------------------------------------

  function refreshWeeklyDraft(opts) {
    const skipAutoAdd = Boolean(opts && opts.skipAutoAdd);
    const catalogForBuild = skipAutoAdd ? [] : state.sku_catalog;
    const draft = Habits.buildWeeklyDraft(
      catalogForBuild,
      state.active_list,
      state.dismissed_routine
    );

    if (!skipAutoAdd) {
      state.active_list = draft.activeList;
      lastDraftResult = draft;
    } else {
      const metaDraft = Habits.buildWeeklyDraft(
        state.sku_catalog,
        state.active_list,
        state.dismissed_routine
      );
      const existingIds = new Set(state.active_list.map(function (it) { return it.item_id; }));
      lastDraftResult = {
        activeList: state.active_list,
        routineItems: metaDraft.routineItems.filter(function (it) { return existingIds.has(it.item_id); }),
        adHocItems: metaDraft.adHocItems.filter(function (it) { return existingIds.has(it.item_id); }),
        autoAddedCount: 0,
        dueSoonSkus: metaDraft.dueSoonSkus
      };
    }

    return lastDraftResult;
  }

  function setActiveView(viewName) {
    if (['draft', 'shop', 'layout', 'catalog'].indexOf(viewName) === -1) return;
    state.activeView = viewName;
    editingShopPriceId = null;

    if (viewName !== 'layout' && isCalibratingMap) {
      isCalibratingMap = false;
      calibratingSelectedPinId = null;
    }

    // Zero-Jump Native iOS Navigation: NEVER hides header, NEVER flips theme-color or dark chrome!
    document.body.setAttribute('data-view', viewName);

    if (el.draftView) el.draftView.classList.toggle('hidden', viewName !== 'draft');
    if (el.shopView) el.shopView.classList.toggle('hidden', viewName !== 'shop');
    if (el.layoutView) el.layoutView.classList.toggle('hidden', viewName !== 'layout');
    if (el.catalogView) el.catalogView.classList.toggle('hidden', viewName !== 'catalog');

    const tabBtns = [el.tabDraftBtn, el.tabShopBtn, el.tabLayoutBtn, el.tabCatalogBtn];
    for (let i = 0; i < tabBtns.length; i++) {
      const btn = tabBtns[i];
      if (!btn) continue;
      const active = btn.getAttribute('data-view') === viewName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }

    if (viewName === 'shop') {
      requestWakeLock();
    } else {
      releaseWakeLock();
      if (el.shopQuickAddWrap) el.shopQuickAddWrap.classList.add('hidden');
      if (el.shopAddToggleBtn) el.shopAddToggleBtn.classList.remove('is-active');
    }

    persistState();
    renderActiveView();
  }

  // ---------------------------------------------------------------------------
  // 6. CORE LIST & CATALOG MUTATIONS
  // ---------------------------------------------------------------------------

  function buildSectionOptionsHtml(selectedId) {
    const order = Layout.normalizeSectionOrder(state.household.section_order);
    let html = '';
    for (let i = 0; i < order.length; i++) {
      const sec = Layout.getSectionMeta(order[i]);
      const sel = sec.id === selectedId ? ' selected' : '';
      html += '<option value="' + escapeHtml(sec.id) + '"' + sel + '>' +
        escapeHtml(sec.icon + ' ' + sec.short) + '</option>';
    }
    return html;
  }

  function addOrIncrementActiveItem(newItem) {
    const now = Math.max(Date.now(), state.list_epoch || 0);
    const normNew = Ingestion.singularizeKey(Ingestion.normalizeKey(newItem.display_name));

    for (let i = 0; i < state.active_list.length; i++) {
      const existing = state.active_list[i];
      const sameSku = Boolean(newItem.sku_key && existing.sku_key && newItem.sku_key === existing.sku_key);
      const sameName = Boolean(normNew && Ingestion.singularizeKey(Ingestion.normalizeKey(existing.display_name)) === normNew);
      if (sameSku || sameName) {
        existing.qty = Math.min(99, (Number(existing.qty) || 1) + (Number(newItem.qty) || 1));
        existing.is_checked_off = false;
        if (newItem.note && !existing.note.toLowerCase().includes(newItem.note.toLowerCase())) {
          existing.note = existing.note ? existing.note + '; ' + newItem.note : newItem.note;
        }
        if (newItem.est_price !== null && newItem.est_price !== undefined && existing.est_price === null) {
          existing.est_price = newItem.est_price;
        }
        existing.updatedAt = now;
        return { item: existing, merged: true };
      }
    }

    const item = {
      item_id: newItem.item_id || makeItemId('it'),
      sku_key: newItem.sku_key || null,
      display_name: String(newItem.display_name || '').trim(),
      note: String(newItem.note || '').trim(),
      qty: Math.max(1, Math.min(99, Number(newItem.qty) || 1)),
      section: Layout.getSectionMeta(newItem.section).id,
      list_category: newItem.list_category === 'routine_staple' ? 'routine_staple' : 'ad_hoc',
      is_checked_off: Boolean(newItem.is_checked_off),
      est_price: newItem.est_price !== null && newItem.est_price !== undefined && Number.isFinite(Number(newItem.est_price))
        ? Number(Number(newItem.est_price).toFixed(2))
        : null,
      updatedAt: now
    };

    if (item.sku_key && state.dismissed_routine[item.sku_key]) {
      state.dismissed_routine = Habits.restoreDismissedRoutine(state.dismissed_routine, item.sku_key);
    }

    state.active_list.push(item);
    return { item: item, merged: false };
  }

  function addFreeTextSingleItem(rawText) {
    const clean = String(rawText || '').trim();
    if (!clean) return false;

    const parsed = Ingestion.parseFreeTextLine(clean, state.sku_catalog, Layout.COSTCO_STAPLES, Date.now());
    if (!parsed) {
      showToast('Enter an item name to add.');
      return false;
    }

    const res = addOrIncrementActiveItem(parsed);
    const sec = Layout.getSectionMeta(res.item.section);
    refreshWeeklyDraft({ skipAutoAdd: true });
    saveAndSync();
    renderAll();

    showToast(
      (res.merged ? 'Updated qty: ' : 'Added ') + res.item.display_name + ' (' + sec.short + ')'
    );
    return true;
  }

  function addAutocompleteSuggestion(suggestion) {
    if (!suggestion) return;
    const isCatalog = suggestion.source === 'catalog';
    const res = addOrIncrementActiveItem({
      sku_key: isCatalog ? suggestion.sku_key : null,
      display_name: suggestion.display_name,
      note: '',
      qty: 1,
      section: suggestion.section,
      list_category: suggestion.is_pinned_routine ? 'routine_staple' : 'ad_hoc',
      est_price: suggestion.est_price
    });
    const sec = Layout.getSectionMeta(res.item.section);
    refreshWeeklyDraft({ skipAutoAdd: true });
    saveAndSync();
    renderAll();
    showToast((res.merged ? 'Updated qty: ' : 'Added ') + res.item.display_name + ' · ' + sec.short);
  }

  function updateItemQty(itemId, delta) {
    const now = Date.now();
    for (let i = 0; i < state.active_list.length; i++) {
      if (state.active_list[i].item_id === itemId) {
        const nextQty = Math.max(1, Math.min(99, (Number(state.active_list[i].qty) || 1) + delta));
        if (nextQty === state.active_list[i].qty) return;
        state.active_list[i].qty = nextQty;
        state.active_list[i].updatedAt = now;
        saveAndSync();
        renderAll();
        return;
      }
    }
  }

  function updateItemSection(itemId, newSection) {
    const validSec = Layout.getSectionMeta(newSection).id;
    const now = Date.now();
    for (let i = 0; i < state.active_list.length; i++) {
      const it = state.active_list[i];
      if (it.item_id === itemId) {
        it.section = validSec;
        it.updatedAt = now;
        if (it.sku_key) {
          const sku = findSkuByKey(it.sku_key);
          if (sku) {
            sku.section = validSec;
            sku.updatedAt = now;
          }
        }
        saveAndSync();
        renderAll();
        showToast('Moved to ' + Layout.getSectionMeta(validSec).short);
        return;
      }
    }
  }

  function togglePinFromDraftItem(itemId) {
    const now = Date.now();
    const idx = state.active_list.findIndex(function (it) { return it.item_id === itemId; });
    if (idx === -1) return;
    const item = state.active_list[idx];

    if (item.sku_key && findSkuByKey(item.sku_key)) {
      const res = Habits.togglePinRoutine(state.sku_catalog, item.sku_key);
      state.sku_catalog = res.skuCatalog;
      item.list_category = res.isPinned ? 'routine_staple' : 'ad_hoc';
      item.updatedAt = now;
      if (res.isPinned && state.dismissed_routine[item.sku_key]) {
        state.dismissed_routine = Habits.restoreDismissedRoutine(state.dismissed_routine, item.sku_key);
      }
      recomputeCatalogRatios();
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync();
      renderAll();
      showToast(res.isPinned ? '📌 Pinned "' + item.display_name + '" to Routine' : 'Unpinned "' + item.display_name + '"');
    } else {
      const existingByName = findSkuByNormalizedName(item.display_name);
      const newKey = existingByName ? existingByName.sku_key : (item.sku_key || makeSkuKeyFromName(item.display_name));
      const existing = existingByName || findSkuByKey(newKey);
      if (existing) {
        const res = Habits.togglePinRoutine(state.sku_catalog, existing.sku_key, true);
        state.sku_catalog = res.skuCatalog;
      } else {
        state.sku_catalog.push({
          sku_key: newKey,
          barcode: null,
          display_name: item.display_name,
          brand_specific: false,
          section: item.section || 'pantry',
          is_pinned_routine: true,
          purchase_history_dates: [],
          avg_interval_days: null,
          purchase_ratio: 0,
          last_purchased: null,
          last_price: item.est_price !== undefined ? item.est_price : null,
          updatedAt: now
        });
      }
      item.sku_key = newKey;
      item.list_category = 'routine_staple';
      item.updatedAt = now;
      if (state.dismissed_routine[newKey]) {
        state.dismissed_routine = Habits.restoreDismissedRoutine(state.dismissed_routine, newKey);
      }
      recomputeCatalogRatios();
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync();
      renderAll();
      showToast('📌 Promoted "' + item.display_name + '" to Routine Staples');
    }
  }

  function dismissOrRemoveDraftItem(itemId) {
    const idx = state.active_list.findIndex(function (it) { return it.item_id === itemId; });
    if (idx === -1) return;
    const item = state.active_list[idx];
    const snap = captureUndoSnapshot();
    const isRoutine = item.list_category === 'routine_staple' && Boolean(item.sku_key);

    if (isRoutine) {
      state.dismissed_routine = Habits.dismissRoutineItem(state.dismissed_routine, item.sku_key);
    }
    state.active_list.splice(idx, 1);
    if (Sync) Sync.recordDeletion(item.item_id);

    refreshWeeklyDraft({ skipAutoAdd: true });
    saveAndSync();
    renderAll();

    showToast(
      isRoutine ? 'Marked "' + item.display_name + '" in stock' : 'Removed "' + item.display_name + '"',
      {
        label: 'Undo',
        onClick: function () {
          if (isRoutine) {
            state.dismissed_routine = Habits.restoreDismissedRoutine(state.dismissed_routine, item.sku_key);
          }
          restoreUndoSnapshot(snap, 'Restored "' + item.display_name + '"');
        }
      },
      4200
    );
  }

  function seedStarterStaples() {
    const now = Date.now();
    const existingKeys = new Set(state.sku_catalog.map(function (s) { return s.sku_key; }));
    let added = 0;

    for (let i = 0; i < Layout.STARTER_ROUTINE_SKUS.length; i++) {
      const starter = Layout.STARTER_ROUTINE_SKUS[i];
      if (!existingKeys.has(starter.sku_key)) {
        state.sku_catalog.push(Object.assign({}, deepClone(starter), { updatedAt: now }));
        existingKeys.add(starter.sku_key);
        added++;
      }
    }

    recomputeCatalogRatios();
    refreshWeeklyDraft();
    saveAndSync();
    renderAll();
    showToast('✨ Added ' + added + ' Southlake staples to your weekly draft!');
  }

  function toggleShopItemCheck(itemId) {
    const now = Date.now();
    const item = state.active_list.find(function (it) { return it.item_id === itemId; });
    if (!item) return;

    editingShopPriceId = null;
    const nextChecked = !Boolean(item.is_checked_off);
    item.is_checked_off = nextChecked;
    item.updatedAt = now;
    lastJustCheckedId = nextChecked ? itemId : null;

    saveAndSync();
    renderAll();

    if (nextChecked && state.hideDoneInShop) {
      showToast(
        'Checked off ' + item.display_name,
        {
          label: 'Undo',
          onClick: function () {
            const target = state.active_list.find(function (it) { return it.item_id === itemId; });
            if (target) {
              target.is_checked_off = false;
              target.updatedAt = Date.now();
              saveAndSync();
              renderAll();
            }
          }
        },
        4200
      );
    }
  }

  function saveShopInlinePrice(itemId, rawVal) {
    const item = state.active_list.find(function (it) { return it.item_id === itemId; });
    if (!item) return;
    const trimmed = String(rawVal || '').trim();
    const now = Date.now();

    if (trimmed === '') {
      item.est_price = null;
    } else {
      const parsed = Number(trimmed.replace(/[^0-9.]/g, ''));
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 99999) {
        showToast('Enter a valid price (e.g., 13.99)');
        return;
      }
      item.est_price = Number(parsed.toFixed(2));
    }
    item.updatedAt = now;

    if (item.sku_key) {
      const sku = findSkuByKey(item.sku_key);
      if (sku) {
        sku.last_price = item.est_price;
        sku.updatedAt = now;
      }
    }

    editingShopPriceId = null;
    saveAndSync();
    renderAll();
    showToast(item.est_price !== null ? 'Unit price saved: ' + formatMoney(item.est_price) : 'Price cleared');
  }

  function moveLayoutSection(fromIndex, toIndex) {
    const nextOrder = Layout.reorderSections(state.household.section_order, fromIndex, toIndex);
    if (JSON.stringify(nextOrder) === JSON.stringify(state.household.section_order)) return;
    state.household.section_order = nextOrder;
    state.household.section_order_updated_at = Date.now();
    saveAndSync();
    renderAll();
  }

  function resetLayoutOrder() {
    const snap = captureUndoSnapshot();
    state.household.section_order = Layout.DEFAULT_SECTION_ORDER.slice();
    state.household.section_order_updated_at = Date.now();
    saveAndSync();
    renderAll();
    showToast(
      'Reset to Southlake #669 default loop',
      {
        label: 'Undo',
        onClick: function () {
          restoreUndoSnapshot(snap, 'Restored custom walk order');
        }
      },
      4200
    );
  }

  function resetMapPinsToDefault() {
    const snap = captureUndoSnapshot();
    state.household.section_coords = Layout.normalizeSectionCoords(null);
    state.household.section_coords_updated_at = Date.now();
    calibratingSelectedPinId = null;
    saveAndSync();
    renderAll();
    showToast(
      'Reset floor plan pins to Southlake #669 defaults',
      {
        label: 'Undo',
        onClick: function () {
          restoreUndoSnapshot(snap, 'Restored custom pin positions');
        }
      },
      4200
    );
  }

  // ---------------------------------------------------------------------------
  // 7. INTERACTIVE COSTCO SOUTHLAKE (#669) VISUAL FLOOR PLAN & MINI-MAP
  // ---------------------------------------------------------------------------

  function buildRouteOverlaySvg(points, idPrefix) {
    const markerId = 'routeArrow-' + idPrefix;
    if (!points || points.length < 2) return '';

    const coords = points.map(function (pt) {
      return { x: Number((pt.x * 10).toFixed(1)), y: Number((pt.y * 6.88).toFixed(1)) };
    });

    let d = 'M ' + coords[0].x + ' ' + coords[0].y;
    for (let i = 1; i < coords.length; i++) {
      d += ' L ' + coords[i].x + ' ' + coords[i].y;
    }

    let chevrons = '';
    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i];
      const b = coords[i + 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 42) continue;
      const midX = a.x + dx * 0.52;
      const midY = a.y + dy * 0.52;
      const ux = dx / dist;
      const uy = dy / dist;
      const x1 = (midX - ux * 6).toFixed(1);
      const y1 = (midY - uy * 6).toFixed(1);
      const x2 = (midX + ux * 4).toFixed(1);
      const y2 = (midY + uy * 4).toFixed(1);
      chevrons += '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 + '" stroke="#D95D39" stroke-width="2.6" marker-end="url(#' + markerId + ')" />';
    }

    const startPt = coords[0];
    const endPt = coords[coords.length - 1];

    return (
      '<defs>' +
        '<marker id="' + markerId + '" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto">' +
          '<path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="#D95D39" />' +
        '</marker>' +
      '</defs>' +
      '<path d="' + d + '" fill="none" stroke="#FFFFFF" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity="0.88" />' +
      '<path d="' + d + '" class="map-route-dash" fill="none" stroke="#D95D39" stroke-width="3.6" stroke-dasharray="10 6" stroke-linecap="round" stroke-linejoin="round" />' +
      chevrons +
      '<circle cx="' + startPt.x + '" cy="' + startPt.y + '" r="6" fill="#0B559C" stroke="#FFFFFF" stroke-width="2.5" />' +
      '<circle cx="' + endPt.x + '" cy="' + endPt.y + '" r="6" fill="#15803D" stroke="#FFFFFF" stroke-width="2.5" />'
    );
  }

  function renderWarehouseMap(opts) {
    if (!opts || !opts.baseEl || !opts.routeSvgEl || !opts.pinLayerEl) return;
    const mode = opts.mode === 'shop' ? 'shop' : 'main';
    const idPrefix = opts.idPrefix || mode;

    // Cache static architectural floor plan SVG once per canvas
    if (opts.baseEl.getAttribute('data-svg-ready') !== idPrefix) {
      opts.baseEl.innerHTML = Layout.getCostcoSouthlakeSvg(idPrefix);
      opts.baseEl.setAttribute('data-svg-ready', idPrefix);
    }

    const coords = Layout.normalizeSectionCoords(state.household.section_coords);
    const anchors = Layout.SOUTHLAKE_ANCHORS;

    if (mode === 'main') {
      const order = Layout.normalizeSectionOrder(opts.orderOverride || state.household.section_order);
      const routePts = [anchors.ENTRANCE];
      for (let i = 0; i < order.length; i++) {
        routePts.push(coords[order[i]]);
      }
      routePts.push(anchors.CHECKOUT);
      opts.routeSvgEl.innerHTML = buildRouteOverlaySvg(routePts, idPrefix);

      let pinsHtml = '';
      for (let i = 0; i < order.length; i++) {
        const secId = order[i];
        const sec = Layout.getSectionMeta(secId);
        const pt = coords[secId];
        const isSelected = isCalibratingMap
          ? calibratingSelectedPinId === secId
          : selectedMapSectionId === secId;
        const cls = [
          'map-pin',
          i === 0 ? 'is-stop-1' : '',
          sec.cold ? 'is-cold' : '',
          isSelected ? 'is-selected' : ''
        ].filter(Boolean).join(' ');

        pinsHtml += '<button type="button" class="' + cls + '" data-map-pin="' + escapeHtml(secId) + '" style="left:' + pt.x + '%;top:' + pt.y + '%;" aria-label="Stop ' + (i + 1) + ': ' + escapeHtml(sec.name) + '">' +
          '<span class="map-pin-num tabular">' + (i + 1) + '</span>' +
          '<span class="map-pin-ico" aria-hidden="true">' + escapeHtml(sec.icon) + '</span>' +
          '<span class="map-pin-label">' + escapeHtml(sec.short) + '</span>' +
        '</button>';
      }
      opts.pinLayerEl.innerHTML = pinsHtml;

      if (opts.canvasEl) {
        opts.canvasEl.classList.toggle('is-calibrating', isCalibratingMap);
      }
    } else {
      // Shop mini-map: active stops only, pulsing terracotta Stop #1, emerald ✓ done stops, route across remaining stops only
      const groups = Array.isArray(opts.groups) ? opts.groups : [];
      const remainingPts = [];
      let activeCounter = 0;
      let pinsHtml = '';

      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        const pt = coords[g.sectionId];
        if (!pt) continue;
        let badge = '✓';
        let isNext = false;
        if (!g.isDone) {
          activeCounter++;
          badge = String(activeCounter);
          isNext = activeCounter === 1;
          remainingPts.push(pt);
        }
        const cls = [
          'map-pin',
          g.isDone ? 'is-done' : '',
          isNext ? 'is-stop-1 is-next-pulse' : '',
          (!g.isDone && !isNext && g.section.cold) ? 'is-cold' : ''
        ].filter(Boolean).join(' ');

        pinsHtml += '<button type="button" class="' + cls + '" data-shop-pin="' + escapeHtml(g.sectionId) + '" style="left:' + pt.x + '%;top:' + pt.y + '%;" aria-label="' + escapeHtml(g.section.name) + ' (' + (g.isDone ? 'done' : 'stop ' + badge) + ')">' +
          '<span class="map-pin-num tabular">' + badge + '</span>' +
          '<span class="map-pin-ico" aria-hidden="true">' + escapeHtml(g.section.icon) + '</span>' +
          '<span class="map-pin-label">' + escapeHtml(g.section.short) + '</span>' +
        '</button>';
      }

      const routePts = remainingPts.length > 0
        ? [anchors.ENTRANCE].concat(remainingPts).concat([anchors.CHECKOUT])
        : [];
      opts.routeSvgEl.innerHTML = buildRouteOverlaySvg(routePts, idPrefix);
      opts.pinLayerEl.innerHTML = pinsHtml;
    }
  }

  function updateMapZoneDetailBar(orderOverride) {
    if (!el.mapZoneDetailBar) return;
    const order = Layout.normalizeSectionOrder(orderOverride || state.household.section_order);

    if (isCalibratingMap && calibratingSelectedPinId) {
      const sec = Layout.getSectionMeta(calibratingSelectedPinId);
      const stopIdx = order.indexOf(calibratingSelectedPinId) + 1;
      el.mapZoneDetailBar.classList.add('is-selected');
      el.mapZoneDetailBar.innerHTML = '📍 Selected <strong>Stop #' + stopIdx + ' · ' + escapeHtml(sec.icon + ' ' + sec.name) + '</strong> &mdash; tap anywhere on the map to place it.';
      return;
    }

    if (selectedMapSectionId) {
      const stopIdx = order.indexOf(selectedMapSectionId) + 1;
      if (stopIdx > 0) {
        const sec = Layout.getSectionMeta(selectedMapSectionId);
        el.mapZoneDetailBar.classList.add('is-selected');
        el.mapZoneDetailBar.innerHTML = '<strong>Stop #' + stopIdx + ' · ' + escapeHtml(sec.icon + ' ' + sec.name) + '</strong> &mdash; ' + escapeHtml(sec.sub);
        return;
      }
    }

    el.mapZoneDetailBar.classList.remove('is-selected');
    el.mapZoneDetailBar.textContent = isCalibratingMap
      ? 'Drag any numbered pin directly, or tap a pin and then tap its spot on the map.'
      : 'Tap any numbered pin on the floor plan to inspect its zone staples & jump to its stop.';
  }

  function renderMainFloorPlan(orderOverride) {
    renderWarehouseMap({
      mode: 'main',
      idPrefix: 'main',
      baseEl: el.mainMapBaseLayer,
      routeSvgEl: el.mainMapRouteSvg,
      pinLayerEl: el.mainMapPinLayer,
      canvasEl: el.mainMapCanvas,
      orderOverride: orderOverride
    });

    if (el.calibrateMapBtn) {
      el.calibrateMapBtn.classList.toggle('is-active', isCalibratingMap);
      el.calibrateMapBtn.textContent = isCalibratingMap ? '✓ Done Calibrating' : '📍 Calibrate Pins';
    }
    if (el.mapCalibrateBanner) {
      el.mapCalibrateBanner.classList.toggle('hidden', !isCalibratingMap);
    }
    updateMapZoneDetailBar(orderOverride);
  }

  function highlightLayoutZone(sectionId, scrollIntoView) {
    selectedMapSectionId = sectionId;
    renderMainFloorPlan();

    if (el.layoutZoneList) {
      const rows = el.layoutZoneList.querySelectorAll('.layout-zone-row');
      let matchRow = null;
      for (let i = 0; i < rows.length; i++) {
        const isMatch = rows[i].getAttribute('data-section-id') === sectionId;
        rows[i].classList.toggle('is-map-highlighted', isMatch);
        if (isMatch) matchRow = rows[i];
      }
      if (scrollIntoView && matchRow && typeof matchRow.scrollIntoView === 'function') {
        matchRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }

  function jumpToShopStopCard(sectionId) {
    if (!el.shopStopsContainer || !sectionId) return;
    const cards = el.shopStopsContainer.querySelectorAll('[data-section-id]');
    let target = null;
    for (let i = 0; i < cards.length; i++) {
      cards[i].classList.remove('is-flash-highlight');
      if (cards[i].getAttribute('data-section-id') === sectionId) {
        target = cards[i];
      }
    }
    if (!target) {
      showToast('That stop is currently hidden (all items checked off).');
      return;
    }
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    target.classList.add('is-flash-highlight');
    if (shopFlashTimer) clearTimeout(shopFlashTimer);
    shopFlashTimer = setTimeout(function () {
      target.classList.remove('is-flash-highlight');
    }, 1500);
  }

  function clientPointToMapPercent(clientX, clientY, canvasEl) {
    const rect = canvasEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const rawX = ((clientX - rect.left) / rect.width) * 100;
    const rawY = ((clientY - rect.top) / rect.height) * 100;
    return {
      x: Number(Math.max(4, Math.min(96, rawX)).toFixed(1)),
      y: Number(Math.max(6, Math.min(88, rawY)).toFixed(1))
    };
  }

  function bindMapCalibrationEvents() {
    if (!el.mainMapCanvas || !el.mainMapPinLayer) return;

    el.mainMapPinLayer.addEventListener('pointerdown', function (e) {
      const pin = e.target.closest('.map-pin');
      if (!pin || !isCalibratingMap) return;
      const sectionId = pin.getAttribute('data-map-pin');
      if (!sectionId) return;

      e.preventDefault();
      e.stopPropagation();

      mapPinDragState = {
        pointerId: e.pointerId,
        sectionId: sectionId,
        pinEl: pin,
        startX: e.clientX,
        startY: e.clientY,
        moved: false,
        snap: captureUndoSnapshot()
      };

      pin.classList.add('is-dragging-pin');
      try { pin.setPointerCapture(e.pointerId); } catch (err) {}
    });

    el.mainMapPinLayer.addEventListener('pointermove', function (e) {
      if (!mapPinDragState || e.pointerId !== mapPinDragState.pointerId) return;
      e.preventDefault();

      const dist = Math.hypot(e.clientX - mapPinDragState.startX, e.clientY - mapPinDragState.startY);
      if (dist > 4) mapPinDragState.moved = true;
      if (!mapPinDragState.moved) return;

      const pct = clientPointToMapPercent(e.clientX, e.clientY, el.mainMapCanvas);
      if (!pct) return;

      const coords = Layout.normalizeSectionCoords(state.household.section_coords);
      coords[mapPinDragState.sectionId] = pct;
      state.household.section_coords = coords;

      mapPinDragState.pinEl.style.left = pct.x + '%';
      mapPinDragState.pinEl.style.top = pct.y + '%';

      // Redraw route SVG live while dragging pin
      const order = Layout.normalizeSectionOrder(state.household.section_order);
      const pts = [Layout.SOUTHLAKE_ANCHORS.ENTRANCE];
      for (let i = 0; i < order.length; i++) pts.push(coords[order[i]]);
      pts.push(Layout.SOUTHLAKE_ANCHORS.CHECKOUT);
      if (el.mainMapRouteSvg) {
        el.mainMapRouteSvg.innerHTML = buildRouteOverlaySvg(pts, 'main');
      }
    });

    function finishPinDrag(e) {
      if (!mapPinDragState || (e && e.pointerId !== mapPinDragState.pointerId)) return;
      const st = mapPinDragState;
      mapPinDragState = null;

      st.pinEl.classList.remove('is-dragging-pin');

      if (st.moved) {
        state.household.section_coords_updated_at = Date.now();
        calibratingSelectedPinId = null;
        saveAndSync();
        renderMainFloorPlan();
        const sec = Layout.getSectionMeta(st.sectionId);
        showToast('Moved ' + sec.short + ' pin', {
          label: 'Undo',
          onClick: function () {
            restoreUndoSnapshot(st.snap, 'Restored pin position');
          }
        }, 4000);
      } else {
        // Tap-pin-then-tap-canvas fallback
        calibratingSelectedPinId = calibratingSelectedPinId === st.sectionId ? null : st.sectionId;
        renderMainFloorPlan();
      }
    }

    el.mainMapPinLayer.addEventListener('pointerup', finishPinDrag);
    el.mainMapPinLayer.addEventListener('pointercancel', finishPinDrag);

    // Click handler for normal pin tap OR tap-canvas placement in calibrate mode
    el.mainMapCanvas.addEventListener('click', function (e) {
      const pin = e.target.closest('.map-pin');
      if (isCalibratingMap) {
        if (pin) return; // handled by pointerup
        if (!calibratingSelectedPinId) return;
        const pct = clientPointToMapPercent(e.clientX, e.clientY, el.mainMapCanvas);
        if (!pct) return;
        const snap = captureUndoSnapshot();
        const coords = Layout.normalizeSectionCoords(state.household.section_coords);
        coords[calibratingSelectedPinId] = pct;
        state.household.section_coords = coords;
        state.household.section_coords_updated_at = Date.now();
        const movedSec = Layout.getSectionMeta(calibratingSelectedPinId);
        calibratingSelectedPinId = null;
        saveAndSync();
        renderMainFloorPlan();
        showToast('Placed ' + movedSec.short + ' pin', {
          label: 'Undo',
          onClick: function () {
            restoreUndoSnapshot(snap, 'Restored pin position');
          }
        }, 4000);
        return;
      }

      if (pin) {
        const secId = pin.getAttribute('data-map-pin');
        if (secId) highlightLayoutZone(secId, true);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 8. AUTOCOMPLETE DROPDOWN RENDERING (DRAFT + SHOP MODE)
  // ---------------------------------------------------------------------------

  function getBadgeClass(badge) {
    if (badge === 'Usual Brand') return 'is-usual';
    if (badge === 'Pinned') return 'is-pinned';
    if (badge === 'Costco Staple') return 'is-staple';
    return 'is-history';
  }

  function renderAutocomplete(query, containerEl, inputEl) {
    if (!containerEl) return;
    const trimmed = String(query || '').trim();
    if (trimmed.length < 2) {
      containerEl.innerHTML = '';
      containerEl.classList.add('hidden');
      if (inputEl) inputEl.setAttribute('aria-expanded', 'false');
      return;
    }

    const suggestions = Habits.searchAutocomplete(
      trimmed,
      state.sku_catalog,
      Layout.COSTCO_STAPLES
    );

    if (!suggestions.length) {
      containerEl.innerHTML = '';
      containerEl.classList.add('hidden');
      if (inputEl) inputEl.setAttribute('aria-expanded', 'false');
      return;
    }

    let html = '';
    for (let i = 0; i < suggestions.length; i++) {
      const s = suggestions[i];
      const sec = Layout.getSectionMeta(s.section);
      const priceText = s.est_price !== null ? ' · ' + formatMoney(s.est_price) : '';
      html += '<button type="button" class="ac-row" role="option" data-ac-idx="' + i + '">' +
        '<div class="ac-main">' +
          '<div class="ac-name">' + escapeHtml(s.display_name) + '</div>' +
          '<div class="ac-meta">' +
            '<span>' + escapeHtml(sec.icon + ' ' + sec.short) + '</span>' +
            '<span class="tabular">' + escapeHtml(priceText) + '</span>' +
          '</div>' +
        '</div>' +
        '<div class="ac-right">' +
          '<span class="ac-badge ' + getBadgeClass(s.badge) + '">' + escapeHtml(s.badge) + '</span>' +
        '</div>' +
      '</button>';
    }

    containerEl.innerHTML = html;
    containerEl._suggestions = suggestions;
    containerEl.classList.remove('hidden');
    if (inputEl) inputEl.setAttribute('aria-expanded', 'true');
  }

  function closeAutocomplete(containerEl, inputEl) {
    if (!containerEl) return;
    containerEl.innerHTML = '';
    containerEl.classList.add('hidden');
    containerEl._suggestions = [];
    if (inputEl) inputEl.setAttribute('aria-expanded', 'false');
  }

  // ---------------------------------------------------------------------------
  // 9. RENDERERS (HEADER BADGES, DRAFT, SHOP, LAYOUT+MAP, CATALOG, SYNC)
  // ---------------------------------------------------------------------------

  function computeListTotals() {
    let totalItems = 0;
    let checkedItems = 0;
    let estTotal = 0;
    let inCartTotal = 0;

    for (let i = 0; i < state.active_list.length; i++) {
      const it = state.active_list[i];
      if (!it) continue;
      totalItems++;
      const qty = Math.max(1, Number(it.qty) || 1);
      const linePrice = it.est_price !== null && it.est_price !== undefined && Number.isFinite(Number(it.est_price))
        ? Number(it.est_price) * qty
        : 0;
      estTotal += linePrice;
      if (it.is_checked_off) {
        checkedItems++;
        inCartTotal += linePrice;
      }
    }

    const sorted = Layout.sortActiveListByLayout(state.active_list, state.household.section_order);
    return {
      totalItems: totalItems,
      checkedItems: checkedItems,
      estTotal: estTotal,
      inCartTotal: inCartTotal,
      stopsTotal: sorted.groups.length,
      uncheckedStopsCount: sorted.uncheckedStopsCount,
      sorted: sorted
    };
  }

  function renderNavBadges(totals) {
    if (el.tabDraftBadge) {
      el.tabDraftBadge.textContent = String(totals.totalItems);
      el.tabDraftBadge.classList.toggle('hidden', totals.totalItems === 0);
    }
    if (el.tabShopBadge) {
      el.tabShopBadge.textContent = totals.checkedItems + '/' + totals.totalItems;
      el.tabShopBadge.classList.toggle('hidden', totals.totalItems === 0);
    }
    if (el.tabCatalogBadge) {
      el.tabCatalogBadge.textContent = String(state.sku_catalog.length);
      el.tabCatalogBadge.classList.toggle('hidden', state.sku_catalog.length === 0);
    }
  }

  function getCadencePillClass(item) {
    if (item.statusLabel && item.statusLabel.indexOf('Overdue') === 0) return 'is-overdue';
    if (item.statusLabel && item.statusLabel.indexOf('Due') === 0) return 'is-due';
    if (item.isPinned) return 'is-pinned';
    return '';
  }

  function renderDraftView(totals) {
    const isFirstRun = state.sku_catalog.length === 0 && state.active_list.length === 0;
    if (el.welcomeCard) el.welcomeCard.classList.toggle('hidden', !isFirstRun);
    if (el.draftSectionsWrap) el.draftSectionsWrap.classList.toggle('hidden', isFirstRun);

    const draft = refreshWeeklyDraft({ skipAutoAdd: true });

    if (el.dueSoonCard && el.dueSoonChips) {
      if (!isFirstRun && draft.dueSoonSkus.length > 0) {
        el.dueSoonCard.classList.remove('hidden');
        let chipsHtml = '';
        for (let i = 0; i < draft.dueSoonSkus.length; i++) {
          const d = draft.dueSoonSkus[i];
          const sec = Layout.getSectionMeta(d.section);
          chipsHtml += '<button type="button" class="due-soon-chip" data-due-sku="' + escapeHtml(d.sku_key) + '">' +
            '<span>+ ' + escapeHtml(d.display_name) + '</span>' +
            '<span class="due-soon-chip-sub">' + escapeHtml(sec.icon + ' ' + d.statusLabel) + '</span>' +
          '</button>';
        }
        el.dueSoonChips.innerHTML = chipsHtml;
      } else {
        el.dueSoonCard.classList.add('hidden');
        el.dueSoonChips.innerHTML = '';
      }
    }

    if (isFirstRun) return;

    if (el.routineCountBadge) el.routineCountBadge.textContent = String(draft.routineItems.length);
    if (el.routineList) {
      if (draft.routineItems.length === 0) {
        el.routineList.innerHTML = '<div class="draft-empty-row">No routine staples due right now &mdash; pin any item below or scan a Costco receipt to train your cadence.</div>';
      } else {
        let rHtml = '';
        for (let i = 0; i < draft.routineItems.length; i++) {
          const it = draft.routineItems[i];
          const sec = Layout.getSectionMeta(it.section);
          const cadenceText = it.statusLabel || (it.isPinned ? 'Pinned' : 'Routine');
          const cadenceLabel = it.isPinned && cadenceText === 'Pinned' ? '📌 Pinned' : cadenceText;
          rHtml += '<div class="draft-row" data-item-id="' + escapeHtml(it.item_id) + '">' +
            '<div class="draft-row-body">' +
              '<div class="draft-item-name">' + escapeHtml(it.display_name) + '</div>' +
              (it.note ? '<div class="draft-item-note">' + escapeHtml(it.note) + '</div>' : '') +
              '<div class="draft-meta-row">' +
                '<span class="section-chip' + (sec.cold ? ' is-cold' : '') + '">' + escapeHtml(sec.icon + ' ' + sec.short) + '</span>' +
                '<span class="cadence-pill ' + getCadencePillClass(it) + '">' + escapeHtml(cadenceLabel) + '</span>' +
                (it.est_price !== null ? '<span class="cadence-pill tabular">' + escapeHtml(formatMoney(it.est_price)) + '</span>' : '') +
              '</div>' +
            '</div>' +
            '<div class="draft-row-controls">' +
              '<div class="qty-stepper">' +
                '<button type="button" class="qty-btn" data-qty-delta="-1" data-item-id="' + escapeHtml(it.item_id) + '" aria-label="Decrease quantity">−</button>' +
                '<span class="qty-val tabular">' + escapeHtml(it.qty) + '</span>' +
                '<button type="button" class="qty-btn" data-qty-delta="1" data-item-id="' + escapeHtml(it.item_id) + '" aria-label="Increase quantity">+</button>' +
              '</div>' +
              '<button type="button" class="icon-action-btn' + (it.isPinned ? ' is-pinned' : '') + '" data-pin-item="' + escapeHtml(it.item_id) + '" title="Toggle Pin to Routine" aria-label="Toggle Pin to Routine">📌</button>' +
              '<button type="button" class="icon-action-btn is-dismiss" data-dismiss-item="' + escapeHtml(it.item_id) + '" title="Still in stock (dismiss)" aria-label="Still in stock">✕</button>' +
            '</div>' +
          '</div>';
        }
        el.routineList.innerHTML = rHtml;
      }
    }

    if (el.adHocCountBadge) el.adHocCountBadge.textContent = String(draft.adHocItems.length);
    if (el.clearAdHocBtn) el.clearAdHocBtn.classList.toggle('hidden', draft.adHocItems.length === 0);
    if (el.adHocList) {
      if (draft.adHocItems.length === 0) {
        el.adHocList.innerHTML = '<div class="draft-empty-row">Use the smart search bar above or paste from Apple Notes to add one-off items for this trip.</div>';
      } else {
        let aHtml = '';
        for (let i = 0; i < draft.adHocItems.length; i++) {
          const it = draft.adHocItems[i];
          aHtml += '<div class="draft-row" data-item-id="' + escapeHtml(it.item_id) + '">' +
            '<div class="draft-row-body">' +
              '<div class="draft-item-name">' + escapeHtml(it.display_name) + '</div>' +
              (it.note ? '<div class="draft-item-note">' + escapeHtml(it.note) + '</div>' : '') +
              '<div class="draft-meta-row">' +
                '<select class="zone-select is-quiet" data-section-select="' + escapeHtml(it.item_id) + '" aria-label="Warehouse section for ' + escapeHtml(it.display_name) + '">' +
                  buildSectionOptionsHtml(it.section) +
                '</select>' +
                (it.est_price !== null ? '<span class="cadence-pill tabular">' + escapeHtml(formatMoney(it.est_price)) + '</span>' : '') +
              '</div>' +
            '</div>' +
            '<div class="draft-row-controls">' +
              '<div class="qty-stepper">' +
                '<button type="button" class="qty-btn" data-qty-delta="-1" data-item-id="' + escapeHtml(it.item_id) + '" aria-label="Decrease quantity">−</button>' +
                '<span class="qty-val tabular">' + escapeHtml(it.qty) + '</span>' +
                '<button type="button" class="qty-btn" data-qty-delta="1" data-item-id="' + escapeHtml(it.item_id) + '" aria-label="Increase quantity">+</button>' +
              '</div>' +
              '<button type="button" class="icon-action-btn" data-pin-item="' + escapeHtml(it.item_id) + '" title="Pin to Routine Staples" aria-label="Pin to Routine Staples">📌</button>' +
              '<button type="button" class="icon-action-btn is-dismiss" data-dismiss-item="' + escapeHtml(it.item_id) + '" title="Remove item" aria-label="Remove item">✕</button>' +
            '</div>' +
          '</div>';
        }
        el.adHocList.innerHTML = aHtml;
      }
    }

    if (el.launchShopWrap) el.launchShopWrap.classList.toggle('hidden', totals.totalItems === 0);
    if (totals.totalItems > 0) {
      const itemWord = totals.totalItems === 1 ? 'item' : 'items';
      const stopWord = totals.stopsTotal === 1 ? 'stop' : 'stops';
      if (el.startShopLoopLabel) {
        el.startShopLoopLabel.textContent = 'Start Shopping Loop (' + totals.totalItems + ' ' + itemWord + ' · ' + totals.stopsTotal + ' ' + stopWord + ')';
      }
      if (el.draftEstSummary) el.draftEstSummary.textContent = 'Est. ' + formatMoney(totals.estTotal);
    }
  }

  function renderShopView(totals) {
    const pct = totals.totalItems > 0 ? Math.round((totals.checkedItems / totals.totalItems) * 100) : 0;
    if (el.hudProgressText) el.hudProgressText.textContent = totals.checkedItems + ' / ' + totals.totalItems;
    if (el.hudInCartTotal) el.hudInCartTotal.textContent = formatMoney(totals.inCartTotal);
    if (el.hudEstTotal) el.hudEstTotal.textContent = formatMoney(totals.estTotal);
    if (el.hudProgressBar) el.hudProgressBar.style.width = pct + '%';

    if (el.hudStopsSummary) {
      if (totals.totalItems === 0) {
        el.hudStopsSummary.textContent = 'No items in loop';
      } else if (totals.uncheckedStopsCount === 0) {
        el.hudStopsSummary.textContent = 'All stops complete!';
      } else {
        el.hudStopsSummary.textContent = totals.uncheckedStopsCount + (totals.uncheckedStopsCount === 1 ? ' stop left' : ' stops left');
      }
    }

    if (el.shopHideDoneBtn) el.shopHideDoneBtn.classList.toggle('is-active', state.hideDoneInShop);
    if (el.shopHideDoneLabel) el.shopHideDoneLabel.textContent = state.hideDoneInShop ? 'Show Done' : 'Hide Done';
    if (el.shopMiniMapBtn) el.shopMiniMapBtn.classList.toggle('is-active', state.showShopMiniMap);

    // Collapsible Shop Mini-Map
    const showMini = state.showShopMiniMap && totals.totalItems > 0;
    if (el.shopMiniMapCard) {
      el.shopMiniMapCard.classList.toggle('hidden', !showMini);
      if (showMini) {
        renderWarehouseMap({
          mode: 'shop',
          idPrefix: 'shop',
          baseEl: el.shopMapBaseLayer,
          routeSvgEl: el.shopMapRouteSvg,
          pinLayerEl: el.shopMapPinLayer,
          canvasEl: el.shopMapCanvas,
          groups: totals.sorted.groups
        });
      }
    }

    if (totals.totalItems === 0) {
      if (el.shopEmptyState) el.shopEmptyState.classList.remove('hidden');
      if (el.shopStopsContainer) el.shopStopsContainer.innerHTML = '';
      return;
    }
    if (el.shopEmptyState) el.shopEmptyState.classList.add('hidden');

    const groups = totals.sorted.groups;
    let html = '';
    let activeStopCounter = 0;

    for (let g = 0; g < groups.length; g++) {
      const group = groups[g];
      if (state.hideDoneInShop && group.isDone) continue;

      const visibleItems = state.hideDoneInShop
        ? group.items.filter(function (it) { return !it.is_checked_off; })
        : group.items;
      if (visibleItems.length === 0) continue;

      let stopNum = null;
      if (!group.isDone) {
        activeStopCounter++;
        stopNum = activeStopCounter;
      }

      const isNextHero = stopNum === 1;
      const groupClasses = [
        'stop-group',
        group.section.cold ? 'is-cold' : '',
        group.isDone ? 'is-done' : '',
        isNextHero ? 'is-next-shop' : ''
      ].filter(Boolean).join(' ');

      const circleClass = group.isDone ? 'is-done' : (isNextHero ? 'is-next' : '');
      const circleContent = group.isDone ? '✓' : String(stopNum);

      const headHtml = isNextHero
        ? '<div class="stop-group-head">' +
            '<div class="stop-hero-eyebrow">' +
              '<div class="stop-hero-eyebrow-badges">' +
                '<span class="badge-next">STOP 1 · NEXT UP</span>' +
                (group.section.cold ? '<span class="badge-cold">❄️ Cold</span>' : '') +
              '</div>' +
              '<span class="stop-hero-count tabular">' + escapeHtml(group.uncheckedCount + ' left · ' + group.items.length + ' total') + '</span>' +
            '</div>' +
            '<div class="stop-head-left">' +
              '<span class="stop-num-circle tabular ' + circleClass + '">' + circleContent + '</span>' +
              '<div class="stop-title-block">' +
                '<div class="stop-name">' + escapeHtml(group.section.icon + ' ' + group.section.name) + '</div>' +
              '</div>' +
            '</div>' +
          '</div>'
        : '<div class="stop-group-head">' +
            '<div class="stop-head-left">' +
              '<span class="stop-num-circle tabular ' + circleClass + '">' + circleContent + '</span>' +
              '<div class="stop-title-block">' +
                '<div class="stop-name">' + escapeHtml(group.section.icon + ' ' + group.section.name) + '</div>' +
                '<div class="stop-sub">' + escapeHtml(group.uncheckedCount + ' left · ' + group.items.length + ' total') + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="stop-badges">' +
              (group.section.cold ? '<span class="badge-cold">❄️ Cold</span>' : '') +
            '</div>' +
          '</div>';

      html += '<section class="' + groupClasses + '" data-section-id="' + escapeHtml(group.sectionId) + '">' +
        headHtml +
        '<div class="stop-rows">';

      for (let i = 0; i < visibleItems.length; i++) {
        const it = visibleItems[i];
        const checked = Boolean(it.is_checked_off);
        const sku = it.sku_key ? findSkuByKey(it.sku_key) : null;
        const isPinned = Boolean((sku && sku.is_pinned_routine) || it.list_category === 'routine_staple');
        const justPop = lastJustCheckedId === it.item_id && checked;
        const qty = Math.max(1, Number(it.qty) || 1);

        let rightHtml;
        if (editingShopPriceId === it.item_id) {
          const initVal = it.est_price !== null && it.est_price !== undefined ? Number(it.est_price).toFixed(2) : '';
          rightHtml = '<div class="inline-price-editor" data-stop-row-click="1">' +
            (qty > 1 ? '<span class="inline-price-unit">ea</span>' : '') +
            '<input type="number" step="0.01" min="0" inputmode="decimal" class="inline-price-input tabular" id="shopPriceEditInput" value="' + escapeHtml(initVal) + '" placeholder="' + (qty > 1 ? 'Each $' : '0.00') + '" aria-label="' + (qty > 1 ? 'Unit price each' : 'Estimated price') + '" />' +
            '<button type="button" class="inline-price-ok" data-price-ok="' + escapeHtml(it.item_id) + '">OK</button>' +
            '<button type="button" class="inline-price-cancel" data-price-cancel="1" aria-label="Cancel price edit">✕</button>' +
          '</div>';
        } else {
          const displayPrice = it.est_price !== null && it.est_price !== undefined
            ? formatMoney(Number(it.est_price) * qty)
            : 'Add $';
          rightHtml = '<button type="button" class="price-pill-btn tabular' + (it.est_price === null ? ' is-unpriced' : '') + '" data-edit-price="' + escapeHtml(it.item_id) + '" aria-label="Edit unit price for ' + escapeHtml(it.display_name) + '">' +
            escapeHtml(displayPrice) +
          '</button>';
        }

        html += '<div class="check-row' + (checked ? ' is-checked-row' : '') + '" data-shop-check="' + escapeHtml(it.item_id) + '" role="checkbox" aria-checked="' + (checked ? 'true' : 'false') + '" tabindex="0">' +
          '<div class="check-row-left">' +
            '<span class="check-box' + (checked ? ' is-checked' : '') + (justPop ? ' is-just-checked' : '') + '" aria-hidden="true">' + (checked ? '✓' : '') + '</span>' +
            '<div class="check-body">' +
              '<div class="check-name-line">' +
                '<span class="check-item-name' + (checked ? ' is-checked' : '') + '">' + escapeHtml(it.display_name) + '</span>' +
                (qty > 1 ? '<span class="qty-pill tabular">×' + escapeHtml(qty) + '</span>' : '') +
                (isPinned ? '<span class="pin-mini-badge" title="Routine staple">📌</span>' : '') +
              '</div>' +
              (it.note ? '<div class="check-item-note">' + escapeHtml(it.note) + '</div>' : '') +
            '</div>' +
          '</div>' +
          '<div class="check-row-right">' + rightHtml + '</div>' +
        '</div>';
      }

      html += '</div></section>';
    }

    if (!html && state.hideDoneInShop) {
      html = '<div class="empty-state-box">' +
        '<div class="empty-state-title">🎉 Every item is in the cart!</div>' +
        '<p class="empty-state-sub">Tap <strong>Finish Trip</strong> above to log today\'s purchases and update your household habits.</p>' +
      '</div>';
    }

    if (el.shopStopsContainer) el.shopStopsContainer.innerHTML = html;
    lastJustCheckedId = null;

    if (editingShopPriceId) {
      const inp = document.getElementById('shopPriceEditInput');
      if (inp) {
        inp.focus();
        inp.select();
      }
    }
  }

  function renderLayoutView() {
    renderMainFloorPlan();

    const order = Layout.normalizeSectionOrder(state.household.section_order);
    let html = '';

    for (let i = 0; i < order.length; i++) {
      const sec = Layout.getSectionMeta(order[i]);
      const isHighlighted = selectedMapSectionId === sec.id;
      html += '<div class="layout-zone-row' + (sec.cold ? ' is-cold' : '') + (isHighlighted ? ' is-map-highlighted' : '') + '" role="listitem" data-section-id="' + escapeHtml(sec.id) + '" data-index="' + i + '">' +
        '<span class="zone-order-num tabular">' + (i + 1) + '</span>' +
        '<span class="drag-handle" data-drag-handle="' + i + '" aria-label="Drag to reorder ' + escapeHtml(sec.name) + '" title="Drag to reorder">⠿</span>' +
        '<div class="zone-info">' +
          '<div class="zone-title-line">' +
            '<span class="zone-name">' + escapeHtml(sec.icon + ' ' + sec.name) + '</span>' +
            (sec.cold ? '<span class="badge-cold">❄️ Cold</span>' : '') +
          '</div>' +
          '<div class="zone-examples">' + escapeHtml(sec.sub) + '</div>' +
        '</div>' +
        '<div class="zone-move-btns">' +
          '<button type="button" class="move-arrow-btn" data-move-index="' + i + '" data-move-dir="-1" ' + (i === 0 ? 'disabled' : '') + ' aria-label="Move ' + escapeHtml(sec.name) + ' up">↑</button>' +
          '<button type="button" class="move-arrow-btn" data-move-index="' + i + '" data-move-dir="1" ' + (i === order.length - 1 ? 'disabled' : '') + ' aria-label="Move ' + escapeHtml(sec.name) + ' down">↓</button>' +
        '</div>' +
      '</div>';
    }

    if (el.layoutZoneList) el.layoutZoneList.innerHTML = html;
  }

  function renderCatalogView() {
    const totalCount = state.sku_catalog.length;
    const pinnedCount = state.sku_catalog.filter(function (s) { return Boolean(s.is_pinned_routine); }).length;
    if (el.catalogSummaryMeta) {
      el.catalogSummaryMeta.textContent = totalCount + (totalCount === 1 ? ' learned SKU' : ' learned SKUs') + ' · ' + pinnedCount + ' pinned routine · ' + state.trip_dates.length + ' trips logged';
    }

    if (el.catalogFilterBar) {
      const pills = el.catalogFilterBar.querySelectorAll('.filter-pill');
      for (let i = 0; i < pills.length; i++) {
        pills[i].classList.toggle('is-active', pills[i].getAttribute('data-filter') === state.catalogFilter);
      }
    }

    if (totalCount === 0) {
      if (el.catalogEmptyState) el.catalogEmptyState.classList.remove('hidden');
      if (el.catalogList) el.catalogList.innerHTML = '';
      return;
    }
    if (el.catalogEmptyState) el.catalogEmptyState.classList.add('hidden');

    const q = String(state.catalogQuery || '').trim().toLowerCase();
    const enriched = [];
    for (let i = 0; i < state.sku_catalog.length; i++) {
      const sku = state.sku_catalog[i];
      if (!sku) continue;
      const u = Habits.computeUrgency(sku);
      const sec = Layout.getSectionMeta(sku.section);

      if (state.catalogFilter === 'routine' && !sku.is_pinned_routine) continue;
      if (state.catalogFilter === 'due' && !u.isDue && !u.isDueSoon) continue;
      if (state.catalogFilter === 'brand' && !sku.brand_specific) continue;

      if (q) {
        const hay = (sku.display_name + ' ' + sec.name + ' ' + sec.short + ' ' + (sku.barcode || '') + ' ' + (sku.sku_key || '')).toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      }

      enriched.push({ sku: sku, urgency: u, section: sec });
    }

    enriched.sort(function (a, b) {
      const dueA = a.urgency.isDue ? 1 : 0;
      const dueB = b.urgency.isDue ? 1 : 0;
      if (dueB !== dueA) return dueB - dueA;
      const pinA = a.sku.is_pinned_routine ? 1 : 0;
      const pinB = b.sku.is_pinned_routine ? 1 : 0;
      if (pinB !== pinA) return pinB - pinA;
      const uA = a.urgency.urgency !== null ? a.urgency.urgency : -1;
      const uB = b.urgency.urgency !== null ? b.urgency.urgency : -1;
      if (uB !== uA) return uB - uA;
      return String(a.sku.display_name).localeCompare(String(b.sku.display_name));
    });

    if (enriched.length === 0) {
      if (el.catalogList) el.catalogList.innerHTML = '<div class="empty-state-box">No items match this filter.</div>';
      return;
    }

    let html = '';
    for (let i = 0; i < enriched.length; i++) {
      const row = enriched[i];
      const sku = row.sku;
      const u = row.urgency;
      const inDraft = isSkuInActiveList(sku.sku_key, sku.display_name);

      const cadenceParts = [];
      if (u.avgInterval !== null) cadenceParts.push('Avg ' + u.avgInterval + 'd');
      if (u.daysSince !== null) cadenceParts.push(u.daysSince === 0 ? 'Last today' : 'Last ' + u.daysSince + 'd ago');
      if (u.urgency !== null) cadenceParts.push('Urgency ' + u.urgency.toFixed(2));
      if (sku.purchase_ratio > 0) cadenceParts.push(Math.round(sku.purchase_ratio * 100) + '% of trips');
      if (cadenceParts.length === 0) {
        const buys = Array.isArray(sku.purchase_history_dates) ? sku.purchase_history_dates.length : 0;
        cadenceParts.push(buys === 0 ? 'No purchases logged yet' : buys + ' purchase logged');
      }

      const pillClass = u.isDue
        ? (u.daysSince > u.avgInterval ? 'is-overdue' : 'is-due')
        : (sku.is_pinned_routine ? 'is-pinned' : '');

      html += '<article class="catalog-card" data-sku-key="' + escapeHtml(sku.sku_key) + '">' +
        '<div class="catalog-card-top">' +
          '<div class="catalog-name-block">' +
            '<div class="catalog-name-row">' +
              '<span class="catalog-sku-name">' + escapeHtml(sku.display_name) + '</span>' +
              (sku.brand_specific ? '<span class="brand-lock-badge">🏷️ Brand Lock</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="catalog-top-actions">' +
            '<button type="button" class="icon-action-btn' + (sku.is_pinned_routine ? ' is-pinned' : '') + '" data-cat-pin="' + escapeHtml(sku.sku_key) + '" title="Toggle Pin to Routine" aria-label="Toggle Pin to Routine">📌</button>' +
            '<button type="button" class="add-draft-mini-btn' + (inDraft ? ' is-added' : '') + '" data-cat-add="' + escapeHtml(sku.sku_key) + '">' + (inDraft ? '✓ In Draft' : '+ Draft') + '</button>' +
            '<button type="button" class="icon-action-btn is-dismiss" data-cat-delete="' + escapeHtml(sku.sku_key) + '" title="Delete SKU" aria-label="Delete SKU">✕</button>' +
          '</div>' +
        '</div>' +
        '<div class="catalog-cadence-line tabular">' +
          '<span class="cadence-pill ' + pillClass + '">' + escapeHtml(u.statusLabel) + '</span>' +
          '<span>' + escapeHtml(cadenceParts.join(' · ')) + '</span>' +
          (sku.last_price !== null && sku.last_price !== undefined ? '<span>· ' + escapeHtml(formatMoney(sku.last_price)) + '</span>' : '') +
        '</div>' +
        '<div class="catalog-controls-row">' +
          '<div class="catalog-controls-left">' +
            '<select class="zone-select is-quiet" data-cat-section="' + escapeHtml(sku.sku_key) + '" aria-label="Section for ' + escapeHtml(sku.display_name) + '">' +
              buildSectionOptionsHtml(sku.section) +
            '</select>' +
            '<button type="button" class="brand-toggle-btn' + (sku.brand_specific ? ' is-locked' : '') + '" data-cat-brand="' + escapeHtml(sku.sku_key) + '">' +
              (sku.brand_specific ? '🏷️ Brand Locked' : 'Generic Brand') +
            '</button>' +
          '</div>' +
        '</div>' +
      '</article>';
    }

    if (el.catalogList) el.catalogList.innerHTML = html;
  }

  function renderActiveView() {
    const totals = computeListTotals();
    renderNavBadges(totals);

    if (state.activeView === 'draft') {
      renderDraftView(totals);
    } else if (state.activeView === 'shop') {
      renderShopView(totals);
    } else if (state.activeView === 'layout') {
      renderLayoutView();
    } else if (state.activeView === 'catalog') {
      renderCatalogView();
    }
  }

  function renderAll() {
    renderActiveView();
    renderSyncUi(Sync ? Sync.getStatus() : { paired: false, state: 'unpaired' });
  }

  // ---------------------------------------------------------------------------
  // 10. FAMILY SYNC UI & LOOP-SAFE REMOTE MERGE HANDLER
  // ---------------------------------------------------------------------------

  function updateReceiptPairingNotice() {
    if (!el.receiptPairNotice) return;
    const isPaired = Boolean((Sync && Sync.isPaired()) || getStoredSyncKey());
    el.receiptPairNotice.classList.toggle('hidden', isPaired);
  }

  function renderSyncUi(status) {
    if (!status) return;
    const stateClass = 'is-' + (status.state || 'unpaired');
    const labels = {
      unpaired: 'Pair Phone',
      synced: 'Synced',
      syncing: 'Syncing...',
      offline: 'Offline',
      error: 'Retry'
    };
    const labelText = labels[status.state] || 'Pair Phone';

    if (el.syncStatusBtn) {
      el.syncStatusBtn.className = 'sync-pill ' + stateClass;
      el.syncStatusBtn.setAttribute('aria-label', 'Family Sync: ' + labelText);
    }
    if (el.syncStatusLabel) el.syncStatusLabel.textContent = labelText;
    if (el.syncPendingBadge) {
      el.syncPendingBadge.classList.toggle('hidden', !status.pendingChanges);
    }

    updateReceiptPairingNotice();

    if (el.syncSheetPill) {
      el.syncSheetPill.className = 'sheet-status-pill ' + stateClass;
      el.syncSheetPill.textContent = status.paired ? labelText : 'Unpaired';
    }
    if (el.syncUnpairedPanel) el.syncUnpairedPanel.classList.toggle('hidden', Boolean(status.paired));
    if (el.syncPairedPanel) el.syncPairedPanel.classList.toggle('hidden', !status.paired);

    if (status.paired) {
      if (el.syncSheetDot) el.syncSheetDot.className = 'sync-dot ' + stateClass;
      if (el.syncSheetHeadline) {
        el.syncSheetHeadline.textContent = status.state === 'error'
          ? (status.error === 'unauthorized' ? 'Invalid Sync Key' : 'Sync Error — Tap Retry')
          : labelText;
      }
      if (el.syncSheetMetaLine) {
        const parts = [];
        if (status.rev > 0) parts.push('Rev #' + status.rev);
        if (status.lastUpdatedBy) parts.push('Last by ' + status.lastUpdatedBy);
        if (status.pendingChanges) parts.push('Pending offline changes');
        el.syncSheetMetaLine.textContent = parts.length ? parts.join(' · ') : 'Live two-phone sync is active.';
      }
      if (el.syncNamePairedInput && document.activeElement !== el.syncNamePairedInput) {
        el.syncNamePairedInput.value = status.deviceLabel || '';
      }
    }
  }

  function handleRemoteUpdate(mergedState, meta) {
    // LOOP-SAFE: Applies remote state, persists locally, re-renders, NEVER calls Sync.push!
    if (!mergedState || typeof mergedState !== 'object') return;
    if (mergedState.household) state.household = cloneHousehold(mergedState.household);
    if (Array.isArray(mergedState.sku_catalog)) state.sku_catalog = deepClone(mergedState.sku_catalog);
    if (Array.isArray(mergedState.active_list)) state.active_list = deepClone(mergedState.active_list);
    if (Array.isArray(mergedState.trip_dates)) state.trip_dates = deepClone(mergedState.trip_dates);
    if (mergedState.dismissed_routine && typeof mergedState.dismissed_routine === 'object') {
      state.dismissed_routine = deepClone(mergedState.dismissed_routine);
    }
    if (Number.isFinite(Number(mergedState.list_epoch))) {
      state.list_epoch = Math.floor(Number(mergedState.list_epoch));
    }

    recomputeCatalogRatios();
    refreshWeeklyDraft({ skipAutoAdd: true });
    persistState();
    renderAll();

    if (meta && meta.updatedBy && meta.source === 'pull') {
      showToast('Synced update from ' + meta.updatedBy);
    }
  }

  // ---------------------------------------------------------------------------
  // 11. MODALS (SCANNER, PASTE NOTES, FINISH TRIP, FAMILY SYNC)
  // ---------------------------------------------------------------------------

  function resetReceiptPreviewState() {
    if (receiptPhotoObjectUrl) {
      try { URL.revokeObjectURL(receiptPhotoObjectUrl); } catch (e) {}
      receiptPhotoObjectUrl = null;
    }
    if (el.receiptPhotoPreviewImg) el.receiptPhotoPreviewImg.removeAttribute('src');
    if (el.receiptPhotoPreviewWrap) {
      el.receiptPhotoPreviewWrap.classList.add('hidden');
      el.receiptPhotoPreviewWrap.classList.remove('is-scanning', 'is-error');
    }
    if (el.receiptSnapHeroLabel) el.receiptSnapHeroLabel.classList.remove('is-busy');
  }

  function openModal(backdropEl) {
    if (!backdropEl) return;
    backdropEl.classList.remove('hidden');
    document.body.classList.add('modal-open');
  }

  function closeModal(backdropEl) {
    if (!backdropEl) return;
    backdropEl.classList.add('hidden');
    if (backdropEl === el.scannerModal) {
      stopBarcodeCamera();
      resetReceiptPreviewState();
    }
    const anyOpen = [el.scannerModal, el.pasteModal, el.finishTripModal, el.syncModal]
      .some(function (m) { return m && !m.classList.contains('hidden'); });
    if (!anyOpen) {
      document.body.classList.remove('modal-open');
    }
  }

  function openScannerModal(mode) {
    updateReceiptPairingNotice();
    setScannerMode(mode === 'barcode' ? 'barcode' : 'receipt');
    openModal(el.scannerModal);
    // Never auto-focus manualBarcodeInput — avoids popping keyboard over camera on iPhone!
  }

  function setScannerMode(mode) {
    scannerMode = mode === 'barcode' ? 'barcode' : 'receipt';
    const isReceipt = scannerMode === 'receipt';

    if (el.scannerTabReceipt) {
      el.scannerTabReceipt.classList.toggle('is-active', isReceipt);
      el.scannerTabReceipt.setAttribute('aria-selected', isReceipt ? 'true' : 'false');
    }
    if (el.scannerTabBarcode) {
      el.scannerTabBarcode.classList.toggle('is-active', !isReceipt);
      el.scannerTabBarcode.setAttribute('aria-selected', !isReceipt ? 'true' : 'false');
    }

    if (el.scannerReceiptPanel) el.scannerReceiptPanel.classList.toggle('hidden', !isReceipt);
    if (el.scannerBarcodePanel) el.scannerBarcodePanel.classList.toggle('hidden', isReceipt);

    if (isReceipt) {
      stopBarcodeCamera();
      updateReceiptPairingNotice();
    } else if (CS.Barcode && typeof CS.Barcode.preloadWasm === 'function') {
      CS.Barcode.preloadWasm();
    }
  }

  // --- Receipt Ingestion & Learn-Once Cache ---
  function loadParsedReceiptIntoReview(parsed, sourceToast) {
    if (!parsed || parsed.totalParsed === 0) {
      showToast('No Costco item lines detected — try a clearer photo or paste receipt text.');
      return false;
    }

    parsedReceiptState = {
      purchase_date: parsed.purchase_date,
      matched: parsed.matched,
      learnRows: parsed.needsLearn.map(function (entry, idx) {
        return {
          idx: idx,
          include: true,
          sku_key: entry.sku_key,
          barcode: entry.barcode,
          raw_name: entry.raw_name,
          display_name: entry.display_name,
          section: entry.suggested_section || 'pantry',
          price: entry.price,
          brand_specific: Boolean(entry.brand_specific),
          is_pinned_routine: false,
          is_variable_weight: Boolean(entry.is_variable_weight)
        };
      })
    };

    renderReceiptReviewStep();
    if (el.receiptInputStep) el.receiptInputStep.classList.add('hidden');
    if (el.receiptResultsStep) el.receiptResultsStep.classList.remove('hidden');
    if (sourceToast) showToast(sourceToast);
    return true;
  }

  function parseReceiptInputAndShowReview() {
    const rawText = String((el.receiptTextarea && el.receiptTextarea.value) || '').trim();
    if (!rawText) {
      showToast('Paste Costco receipt text first.');
      return;
    }

    const parsed = Ingestion.parseCostcoReceipt(rawText, state.sku_catalog, Layout.COSTCO_STAPLES);
    loadParsedReceiptIntoReview(parsed, null);
  }

  function readFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('read_failed')); };
      reader.readAsDataURL(file);
    });
  }

  async function compressReceiptImage(file) {
    const dataUrl = await readFileAsDataUrl(file);
    if (typeof Image === 'undefined' || typeof document === 'undefined' || !document.createElement) {
      const idx = dataUrl.indexOf(',');
      return {
        imageBase64: idx !== -1 ? dataUrl.slice(idx + 1) : dataUrl,
        mimeType: file.type || 'image/jpeg'
      };
    }

    try {
      const img = await new Promise(function (resolve, reject) {
        const image = new Image();
        image.onload = function () { resolve(image); };
        image.onerror = function () { reject(new Error('decode_failed')); };
        image.src = dataUrl;
      });

      const maxDim = 1600;
      let w = img.naturalWidth || img.width;
      let h = img.naturalHeight || img.height;
      if (w > maxDim || h > maxDim) {
        if (w >= h) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const jpegUrl = canvas.toDataURL('image/jpeg', 0.84);
      const comma = jpegUrl.indexOf(',');
      return {
        imageBase64: comma !== -1 ? jpegUrl.slice(comma + 1) : jpegUrl,
        mimeType: 'image/jpeg'
      };
    } catch (e) {
      const comma = dataUrl.indexOf(',');
      return {
        imageBase64: comma !== -1 ? dataUrl.slice(comma + 1) : dataUrl,
        mimeType: file.type || 'image/jpeg'
      };
    }
  }

  function setReceiptScanStatus(mode, title, sub) {
    if (!el.receiptPhotoPreviewWrap) return;
    el.receiptPhotoPreviewWrap.classList.remove('hidden');
    el.receiptPhotoPreviewWrap.classList.toggle('is-scanning', mode === 'scanning');
    el.receiptPhotoPreviewWrap.classList.toggle('is-error', mode === 'error');
    if (el.receiptScanStatusTitle) el.receiptScanStatusTitle.textContent = title;
    if (el.receiptScanStatusSub) el.receiptScanStatusSub.textContent = sub;
  }

  async function scanReceiptPhotoWithAI(file) {
    if (!file) return;

    if (receiptPhotoObjectUrl) {
      try { URL.revokeObjectURL(receiptPhotoObjectUrl); } catch (e) {}
      receiptPhotoObjectUrl = null;
    }
    try {
      receiptPhotoObjectUrl = URL.createObjectURL(file);
      if (el.receiptPhotoPreviewImg) el.receiptPhotoPreviewImg.src = receiptPhotoObjectUrl;
    } catch (e) {}

    const syncKey = getStoredSyncKey();
    if (!syncKey) {
      setReceiptScanStatus(
        'error',
        'Pair your phone first to use AI Photo Scan',
        'Tap Pair Phone above and enter your Family Sync Key, or paste receipt text offline below.'
      );
      showToast('Pair your phone with your Family Sync Key to unlock AI Photo Scan.');
      return;
    }

    if (global.navigator && global.navigator.onLine === false) {
      setReceiptScanStatus(
        'error',
        'You appear offline',
        'AI Photo Scan needs signal — try again outside the warehouse or paste text below.'
      );
      return;
    }

    if (el.receiptSnapHeroLabel) el.receiptSnapHeroLabel.classList.add('is-busy');
    setReceiptScanStatus(
      'scanning',
      'Reading Costco receipt with AI Vision…',
      'Extracting item numbers, net prices & Southlake sections'
    );

    try {
      const compressed = await compressReceiptImage(file);
      const resp = await fetch('/api/receipt-ocr', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + syncKey
        },
        body: JSON.stringify(compressed)
      });

      const data = await resp.json().catch(function () { return {}; });

      if (!resp.ok) {
        if (resp.status === 401) {
          setReceiptScanStatus('error', 'Sync key not authorized', 'Check your Family Sync Key under Pair Phone.');
        } else if (resp.status === 503 && data.error === 'ocr_not_configured') {
          setReceiptScanStatus('error', 'AI OCR key not added yet', 'Add GEMINI_API_KEY in Cloudflare Pages Secrets to activate photo scanning.');
        } else if (resp.status === 429) {
          setReceiptScanStatus('error', 'Rate limit reached', 'Wait a few seconds and snap the receipt again.');
        } else {
          setReceiptScanStatus('error', 'Could not read receipt photo', data.message || 'Try a brighter, flatter photo or paste text below.');
        }
        return;
      }

      const parsed = Ingestion.matchStructuredReceipt(data, state.sku_catalog, Layout.COSTCO_STAPLES);
      if (parsed.totalParsed === 0) {
        setReceiptScanStatus('error', 'No Costco items found', 'Try snapping a clearer, straight-on photo of the item lines.');
        return;
      }

      resetReceiptPreviewState();
      loadParsedReceiptIntoReview(
        parsed,
        '✨ Read ' + parsed.totalParsed + ' Costco ' + (parsed.totalParsed === 1 ? 'item' : 'items') + '!'
      );
    } catch (err) {
      setReceiptScanStatus(
        'error',
        'Upload failed — check connection',
        'Retry when you have signal, or paste receipt text below.'
      );
    } finally {
      if (el.receiptSnapHeroLabel) el.receiptSnapHeroLabel.classList.remove('is-busy');
    }
  }

  function renderReceiptReviewStep() {
    if (!parsedReceiptState) return;
    if (el.receiptDateInput) el.receiptDateInput.value = parsedReceiptState.purchase_date;

    if (el.receiptMatchedSummary) {
      if (parsedReceiptState.matched.length > 0) {
        el.receiptMatchedSummary.classList.remove('hidden');
        let chips = '';
        for (let i = 0; i < parsedReceiptState.matched.length; i++) {
          const m = parsedReceiptState.matched[i];
          chips += '<span class="matched-chip">✓ ' + escapeHtml(m.display_name) + (m.price !== null ? ' · ' + formatMoney(m.price) : '') + '</span>';
        }
        el.receiptMatchedSummary.innerHTML =
          '<strong>✓ Auto-matched ' + parsedReceiptState.matched.length + ' known household ' + (parsedReceiptState.matched.length === 1 ? 'SKU' : 'SKUs') + '</strong>' +
          '<div class="receipt-matched-chips">' + chips + '</div>';
      } else {
        el.receiptMatchedSummary.classList.add('hidden');
        el.receiptMatchedSummary.innerHTML = '';
      }
    }

    const learnRows = parsedReceiptState.learnRows;
    if (el.receiptLearnWrap) el.receiptLearnWrap.classList.toggle('hidden', learnRows.length === 0);
    if (el.receiptLearnTitle) el.receiptLearnTitle.textContent = 'New Items to Learn Once (' + learnRows.length + ')';

    let html = '';
    for (let i = 0; i < learnRows.length; i++) {
      const r = learnRows[i];
      const priceVal = r.price !== null && r.price !== undefined ? Number(r.price).toFixed(2) : '';
      html += '<div class="learn-card' + (r.include ? '' : ' is-excluded') + '" data-learn-idx="' + i + '">' +
        '<div class="learn-card-raw">' +
          '<span class="learn-raw-code">' + escapeHtml((r.is_variable_weight ? '⚖️ VW · ' : '') + (r.raw_name || r.sku_key)) + '</span>' +
          '<label class="check-toggle-lbl">' +
            '<input type="checkbox" data-learn-field="include" data-learn-idx="' + i + '"' + (r.include ? ' checked' : '') + ' />' +
            '<span>Include</span>' +
          '</label>' +
        '</div>' +
        '<div class="learn-grid">' +
          '<input type="text" class="text-input" data-learn-field="display_name" data-learn-idx="' + i + '" value="' + escapeHtml(r.display_name) + '" placeholder="Clean item name" aria-label="Clean item name" />' +
          '<input type="number" step="0.01" min="0" inputmode="decimal" class="text-input tabular" data-learn-field="price" data-learn-idx="' + i + '" value="' + escapeHtml(priceVal) + '" placeholder="$0.00" aria-label="Item price" />' +
        '</div>' +
        '<select class="text-input" data-learn-field="section" data-learn-idx="' + i + '" aria-label="Southlake warehouse section">' +
          buildSectionOptionsHtml(r.section) +
        '</select>' +
        '<div class="learn-toggles">' +
          '<label class="check-toggle-lbl">' +
            '<input type="checkbox" data-learn-field="brand_specific" data-learn-idx="' + i + '"' + (r.brand_specific ? ' checked' : '') + ' />' +
            '<span>🏷️ Brand-specific</span>' +
          '</label>' +
          '<label class="check-toggle-lbl">' +
            '<input type="checkbox" data-learn-field="is_pinned_routine" data-learn-idx="' + i + '"' + (r.is_pinned_routine ? ' checked' : '') + ' />' +
            '<span>📌 Pin to Routine</span>' +
          '</label>' +
        '</div>' +
      '</div>';
    }
    if (el.receiptLearnList) el.receiptLearnList.innerHTML = html;
  }

  function saveParsedReceipt() {
    if (!parsedReceiptState) return;
    const tripDate = Habits.isValidIsoDate(el.receiptDateInput && el.receiptDateInput.value)
      ? el.receiptDateInput.value
      : parsedReceiptState.purchase_date;

    const entriesToRecord = [];
    for (let i = 0; i < parsedReceiptState.matched.length; i++) {
      const m = parsedReceiptState.matched[i];
      entriesToRecord.push({
        sku_key: m.sku_key,
        barcode: m.barcode,
        display_name: m.display_name,
        section: m.section,
        price: m.price,
        brand_specific: m.brand_specific
      });
    }

    for (let i = 0; i < parsedReceiptState.learnRows.length; i++) {
      const r = parsedReceiptState.learnRows[i];
      if (!r.include) continue;
      const cleanName = String(r.display_name || '').trim();
      if (!cleanName) continue;
      entriesToRecord.push({
        sku_key: r.sku_key,
        barcode: r.barcode,
        display_name: cleanName,
        section: r.section,
        price: r.price,
        brand_specific: Boolean(r.brand_specific),
        is_pinned_routine: Boolean(r.is_pinned_routine)
      });
    }

    if (entriesToRecord.length === 0) {
      showToast('Select at least one item to log.');
      return;
    }

    const res = Habits.recordTripPurchases(
      state.sku_catalog,
      state.trip_dates,
      entriesToRecord,
      tripDate
    );

    state.sku_catalog = res.skuCatalog;
    state.trip_dates = res.tripDates;
    refreshWeeklyDraft();
    saveAndSync();
    renderAll();

    parsedReceiptState = null;
    if (el.receiptTextarea) el.receiptTextarea.value = '';
    if (el.receiptResultsStep) el.receiptResultsStep.classList.add('hidden');
    if (el.receiptInputStep) el.receiptInputStep.classList.remove('hidden');
    closeModal(el.scannerModal);

    showToast('🧾 Logged ' + entriesToRecord.length + ' items (' + res.createdCount + ' newly learned · ' + res.updatedCount + ' updated)');
  }

  // --- Barcode Scanner (ZXing-WASM Offline + Live Camera + Gemini Vision Fallback) ---
  function stopBarcodeCamera() {
    if (barcodeScannerInst) {
      try { barcodeScannerInst.stop(); } catch (e) {}
    }
    if (el.barcodeVideo) {
      el.barcodeVideo.srcObject = null;
    }
    if (el.barcodeViewport) el.barcodeViewport.classList.add('hidden');
    if (el.barcodeLiveControls) el.barcodeLiveControls.classList.add('hidden');
    if (el.barcodeZoomBtn) el.barcodeZoomBtn.classList.add('hidden');
    if (el.startCameraScanBtn) el.startCameraScanBtn.classList.remove('hidden');
  }

  async function startBarcodeCamera() {
    const Barcode = CS.Barcode;
    if (!Barcode || typeof Barcode.createCameraScanner !== 'function') {
      if (el.barcodeCameraStatus) {
        el.barcodeCameraStatus.textContent = 'Barcode decoder unavailable — type the barcode or Costco item # below.';
      }
      return;
    }

    stopBarcodeCamera();
    if (el.barcodeViewport) el.barcodeViewport.classList.remove('hidden');
    if (el.barcodeLiveControls) el.barcodeLiveControls.classList.remove('hidden');
    if (el.barcodeZoomBtn) el.barcodeZoomBtn.classList.add('hidden');
    if (el.startCameraScanBtn) el.startCameraScanBtn.classList.add('hidden');

    barcodeScannerInst = Barcode.createCameraScanner({
      videoEl: el.barcodeVideo,
      onStatus: function (msg) {
        if (el.barcodeCameraStatus) el.barcodeCameraStatus.textContent = msg;
      },
      onError: function (msg) {
        stopBarcodeCamera();
        if (el.barcodeCameraStatus) el.barcodeCameraStatus.textContent = msg;
      },
      onZoomChange: function (info) {
        if (!el.barcodeZoomBtn) return;
        if (info && info.supported) {
          el.barcodeZoomBtn.classList.remove('hidden');
          const z = Number(info.zoom) || 1;
          el.barcodeZoomBtn.textContent = z > 1.25 ? '🔍 ' + z.toFixed(1) + '×' : '🔍 1×';
        } else {
          el.barcodeZoomBtn.classList.add('hidden');
        }
      },
      onDetected: function (hit) {
        const val = hit && hit.code ? hit.code : '';
        stopBarcodeCamera();
        if (!val) return;
        if (el.manualBarcodeInput) el.manualBarcodeInput.value = val;
        if (el.barcodeCameraStatus) {
          el.barcodeCameraStatus.textContent = '✓ Scanned barcode: ' + val + (hit.format ? ' (' + hit.format + ')' : '');
        }
        showToast('📷 Scanned ' + val);
        runBarcodeLookup(val);
      }
    });

    await barcodeScannerInst.start();
  }

  async function scanBarcodeWithVisionAI(imagePayload) {
    const syncKey = getStoredSyncKey();
    if (!syncKey) {
      return { ok: false, reason: 'unpaired' };
    }
    if (global.navigator && global.navigator.onLine === false) {
      return { ok: false, reason: 'offline' };
    }

    try {
      const resp = await fetch('/api/barcode-ocr', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + syncKey
        },
        body: JSON.stringify(imagePayload)
      });
      const data = await resp.json().catch(function () { return {}; });
      if (!resp.ok) {
        return { ok: false, status: resp.status, error: data.error, message: data.message };
      }
      return { ok: true, data: data };
    } catch (e) {
      return { ok: false, reason: 'network' };
    }
  }

  function applyVisionBarcodeResult(data) {
    if (!data) return false;
    const detectedCode = String(data.barcode || data.item_number || '').trim();
    const prefill = {
      display_name: data.product_name || '',
      price: data.price !== null && data.price !== undefined && Number.isFinite(Number(data.price)) ? Number(data.price) : null,
      section: data.section_hint || null,
      is_variable_weight: Boolean(data.is_variable_weight)
    };

    if (detectedCode) {
      if (el.manualBarcodeInput) el.manualBarcodeInput.value = detectedCode;
      if (el.barcodeCameraStatus) {
        el.barcodeCameraStatus.textContent = '✨ AI Vision read ' + detectedCode + (prefill.display_name ? ' · ' + prefill.display_name : '');
      }
      showToast('✨ AI Vision read ' + detectedCode);
      runBarcodeLookup(detectedCode, prefill);
      return true;
    }

    if (prefill.display_name) {
      const synthKey = makeSkuKeyFromName(prefill.display_name);
      if (el.barcodeCameraStatus) {
        el.barcodeCameraStatus.textContent = '✨ AI Vision identified "' + prefill.display_name + '" — confirm details below!';
      }
      showToast('✨ Identified "' + prefill.display_name + '"');
      renderBarcodeLearnForm({
        found: false,
        sku: null,
        normalized_key: synthKey,
        raw_barcode: '',
        is_variable_weight: prefill.is_variable_weight
      }, prefill);
      return true;
    }

    return false;
  }

  async function handleSnapCameraFrame() {
    if (!barcodeScannerInst || !barcodeScannerInst.isActive()) return;
    const Barcode = CS.Barcode;
    if (el.snapCameraFrameBtn) el.snapCameraFrameBtn.disabled = true;
    if (el.barcodeCameraStatus) el.barcodeCameraStatus.textContent = 'Capturing frame & decoding on-device…';

    try {
      const frameBlob = typeof barcodeScannerInst.captureFrameBlob === 'function'
        ? await barcodeScannerInst.captureFrameBlob('image/jpeg', 0.9)
        : null;

      // 1. Try local ZXing decode first (instant, 100% offline)
      if (frameBlob && Barcode && typeof Barcode.decodeImageFile === 'function') {
        const localHit = await Barcode.decodeImageFile(frameBlob);
        if (localHit && localHit.code) {
          stopBarcodeCamera();
          if (el.manualBarcodeInput) el.manualBarcodeInput.value = localHit.code;
          if (el.barcodeCameraStatus) el.barcodeCameraStatus.textContent = '✓ Decoded from frame: ' + localHit.code;
          showToast('📷 Scanned ' + localHit.code);
          runBarcodeLookup(localHit.code);
          return;
        }
      }

      // 2. Fallback to Gemini Vision (/api/barcode-ocr) if paired & online
      const frameB64 = typeof barcodeScannerInst.captureFrameBase64 === 'function'
        ? await barcodeScannerInst.captureFrameBase64(0.86)
        : null;

      if (frameB64 && getStoredSyncKey() && !(global.navigator && global.navigator.onLine === false)) {
        if (el.barcodeCameraStatus) el.barcodeCameraStatus.textContent = 'No sharp barcode locally — reading frame with AI Vision…';
        const aiRes = await scanBarcodeWithVisionAI(frameB64);
        if (aiRes.ok && applyVisionBarcodeResult(aiRes.data)) {
          stopBarcodeCamera();
          return;
        }
        if (el.barcodeCameraStatus) {
          el.barcodeCameraStatus.textContent = aiRes.message || 'Could not read barcode or label in frame — try better light, get 6–8 in away, or type digits below.';
        }
      } else if (el.barcodeCameraStatus) {
        el.barcodeCameraStatus.textContent = 'No sharp barcode in frame — hold 6–8 in away in good light, or pair phone for AI Vision fallback.';
      }
    } finally {
      if (el.snapCameraFrameBtn) el.snapCameraFrameBtn.disabled = false;
    }
  }

  async function handleBarcodePhotoFile(file) {
    if (!file) return;
    const Barcode = CS.Barcode;
    stopBarcodeCamera();

    if (el.barcodeCameraStatus) {
      el.barcodeCameraStatus.textContent = 'Reading barcode from photo (on-device ZXing)…';
    }

    // 1. Local ZXing-WASM decode first (<100ms, 100% offline!)
    let hit = null;
    if (Barcode && typeof Barcode.decodeImageFile === 'function') {
      hit = await Barcode.decodeImageFile(file);
    }

    if (hit && hit.code) {
      if (el.manualBarcodeInput) el.manualBarcodeInput.value = hit.code;
      if (el.barcodeCameraStatus) {
        el.barcodeCameraStatus.textContent = '✓ Read barcode from photo: ' + hit.code + (hit.format ? ' (' + hit.format + ')' : '');
      }
      showToast('📷 Read barcode ' + hit.code);
      runBarcodeLookup(hit.code);
      return;
    }

    // 2. Automatic Gemini Vision fallback when paired + online
    if (getStoredSyncKey() && !(global.navigator && global.navigator.onLine === false)) {
      if (el.barcodeCameraStatus) {
        el.barcodeCameraStatus.textContent = 'Reading label / shelf tag with AI Vision…';
      }
      const compressed = await compressReceiptImage(file);
      const aiRes = await scanBarcodeWithVisionAI(compressed);
      if (aiRes.ok && applyVisionBarcodeResult(aiRes.data)) {
        return;
      }
      if (el.barcodeCameraStatus) {
        el.barcodeCameraStatus.textContent = aiRes.message || 'Could not read a barcode or product label from that photo — try brighter light or enter digits below.';
      }
      showToast('Could not read barcode — try a clearer photo or type digits.');
      return;
    }

    if (el.barcodeCameraStatus) {
      el.barcodeCameraStatus.textContent = 'Could not read a sharp barcode offline — hold 6–8 in away, pair phone for AI Vision fallback, or enter digits below.';
    }
    showToast('Could not detect barcode in photo — try closer & sharper.');
  }

  function renderBarcodeLearnForm(lookup, prefill) {
    lastBarcodeLookup = lookup;
    barcodeSectionTouched = false;
    const pf = prefill && typeof prefill === 'object' ? prefill : {};

    let defaultSection = 'pantry';
    if (pf.section && Layout.SECTION_MAP && Layout.SECTION_MAP[pf.section]) {
      defaultSection = pf.section;
    } else if (lookup.is_variable_weight || pf.is_variable_weight) {
      defaultSection = 'meat_deli';
    } else if (pf.display_name && Ingestion && typeof Ingestion.lookupStaples === 'function') {
      const staple = Ingestion.lookupStaples(pf.display_name, Layout.COSTCO_STAPLES);
      const sec = staple && staple.entry ? staple.entry.section : (staple && staple.section);
      if (sec) defaultSection = sec;
    }

    const prefillName = pf.display_name ? String(pf.display_name) : '';
    const prefillPrice = pf.price !== null && pf.price !== undefined && Number.isFinite(Number(pf.price))
      ? Number(pf.price).toFixed(2)
      : '';

    const vwNote = lookup.is_variable_weight
      ? '⚖️ Variable-weight barcode normalized to persistent key <code>' + escapeHtml(lookup.normalized_key) + '</code>'
      : 'New barcode / item # <code>' + escapeHtml(lookup.normalized_key) + '</code> — lock it in once!';

    if (!el.barcodeResultWrap) return;
    el.barcodeResultWrap.classList.remove('hidden');
    el.barcodeResultWrap.innerHTML =
      '<div class="camera-status-text">' + vwNote + '</div>' +
      '<form id="barcodeLearnForm" class="sync-form">' +
        '<div class="learn-grid">' +
          '<input type="text" id="bcLearnName" class="text-input" value="' + escapeHtml(prefillName) + '" placeholder="Product name (e.g., Kerrygold Irish Butter)" required />' +
          '<input type="number" id="bcLearnPrice" step="0.01" min="0" inputmode="decimal" class="text-input tabular" value="' + escapeHtml(prefillPrice) + '" placeholder="$0.00" />' +
        '</div>' +
        '<select id="bcLearnSection" class="text-input" aria-label="Southlake warehouse section">' +
          buildSectionOptionsHtml(defaultSection) +
        '</select>' +
        '<div class="learn-toggles">' +
          '<label class="check-toggle-lbl">' +
            '<input type="checkbox" id="bcLearnBrand" checked />' +
            '<span>🏷️ Brand-specific</span>' +
          '</label>' +
          '<label class="check-toggle-lbl">' +
            '<input type="checkbox" id="bcLearnPin" />' +
            '<span>📌 Pin to Routine</span>' +
          '</label>' +
        '</div>' +
        '<button type="submit" class="btn btn-terracotta btn-full">Save &amp; Add to Draft</button>' +
      '</form>';

    if (typeof el.barcodeResultWrap.scrollIntoView === 'function') {
      el.barcodeResultWrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function runBarcodeLookup(rawCode, prefill) {
    const trimmed = String(rawCode || '').trim();
    if (!trimmed) {
      showToast('Enter a barcode or Costco item number.');
      return;
    }

    const lookup = Ingestion.lookupBarcode(trimmed, state.sku_catalog);
    lastBarcodeLookup = lookup;

    if (!lookup.normalized_key) {
      if (el.barcodeResultWrap) {
        el.barcodeResultWrap.classList.remove('hidden');
        el.barcodeResultWrap.innerHTML = '<div class="camera-status-text">Could not recognize a valid numeric barcode or item #.</div>';
      }
      return;
    }

    if (!el.barcodeResultWrap) return;
    el.barcodeResultWrap.classList.remove('hidden');

    if (lookup.found && lookup.sku) {
      const sku = lookup.sku;
      const sec = Layout.getSectionMeta(sku.section);
      const u = Habits.computeUrgency(sku);
      el.barcodeResultWrap.innerHTML =
        '<div class="barcode-known-head">' +
          '<div>' +
            '<div class="catalog-sku-name">' + escapeHtml(sku.display_name) + '</div>' +
            '<div class="draft-meta-row">' +
              '<span class="section-chip' + (sec.cold ? ' is-cold' : '') + '">' + escapeHtml(sec.icon + ' ' + sec.short) + '</span>' +
              '<span class="cadence-pill">' + escapeHtml(u.statusLabel) + '</span>' +
              (sku.last_price !== null ? '<span class="cadence-pill tabular">' + escapeHtml(formatMoney(sku.last_price)) + '</span>' : '') +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="barcode-known-actions">' +
          '<button type="button" id="barcodeAddDraftBtn" class="btn btn-primary btn-sm">+ Add to Draft</button>' +
          '<button type="button" id="barcodeLogBuyBtn" class="btn btn-secondary btn-sm">✓ Log Buy Today</button>' +
        '</div>';

      if (typeof el.barcodeResultWrap.scrollIntoView === 'function') {
        el.barcodeResultWrap.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    } else {
      renderBarcodeLearnForm(lookup, prefill);
    }
  }

  // --- Paste Apple Notes Modal ---
  function importNotesList(replaceMode) {
    const raw = String((el.pasteModalTextarea && el.pasteModalTextarea.value) || '').trim();
    if (!raw) {
      showToast('Paste your grocery list first.');
      return;
    }

    const parsed = Ingestion.parseFreeTextList(raw, state.sku_catalog, Layout.COSTCO_STAPLES);
    if (!parsed.items.length) {
      showToast('No items found in pasted text.');
      return;
    }

    const snap = captureUndoSnapshot();
    if (replaceMode) {
      state.active_list = [];
      state.list_epoch = Sync ? Sync.bumpListEpoch() : Math.max(Date.now(), (state.list_epoch || 0) + 1);
    }

    for (let i = 0; i < parsed.items.length; i++) {
      addOrIncrementActiveItem(parsed.items[i]);
    }

    refreshWeeklyDraft({ skipAutoAdd: true });
    // Avoid double list_epoch bump: Sync.bumpListEpoch() already bumped once above
    saveAndSync();
    renderAll();

    if (el.pasteModalTextarea) el.pasteModalTextarea.value = '';
    closeModal(el.pasteModal);

    showToast(
      (replaceMode ? 'Replaced list with ' : 'Added ') + parsed.items.length + ' items',
      {
        label: 'Undo',
        onClick: function () {
          restoreUndoSnapshot(snap, 'Undid list import');
        }
      },
      4200
    );
  }

  // --- Finish Trip Confirmation Sheet ---
  function openFinishTripModal() {
    const checked = state.active_list.filter(function (it) { return Boolean(it.is_checked_off); });
    if (checked.length === 0) {
      showToast('Check off at least 1 item in your cart before finishing the trip.');
      return;
    }

    let spend = 0;
    for (let i = 0; i < checked.length; i++) {
      const qty = Math.max(1, Number(checked[i].qty) || 1);
      if (checked[i].est_price !== null && Number.isFinite(Number(checked[i].est_price))) {
        spend += Number(checked[i].est_price) * qty;
      }
    }

    if (el.finishTripCountLine) {
      el.finishTripCountLine.textContent = checked.length + (checked.length === 1 ? ' item checked off' : ' items checked off');
    }
    if (el.finishTripSpendLine) el.finishTripSpendLine.textContent = 'Est. cart total: ' + formatMoney(spend);
    if (el.finishTripDateInput) el.finishTripDateInput.value = Habits.todayIso();
    openModal(el.finishTripModal);
  }

  function confirmFinishTrip() {
    const checked = state.active_list.filter(function (it) { return Boolean(it.is_checked_off); });
    if (checked.length === 0) {
      closeModal(el.finishTripModal);
      return;
    }

    const snap = captureUndoSnapshot();
    const tripDate = Habits.isValidIsoDate(el.finishTripDateInput && el.finishTripDateInput.value)
      ? el.finishTripDateInput.value
      : Habits.todayIso();

    // Pass sku_key: it.sku_key || null so Habits.recordTripPurchases deduplicates by display_name!
    const purchasedEntries = checked.map(function (it) {
      return {
        sku_key: it.sku_key || null,
        display_name: it.display_name,
        section: it.section,
        price: it.est_price
      };
    });

    const recorded = Habits.recordTripPurchases(
      state.sku_catalog,
      state.trip_dates,
      purchasedEntries,
      tripDate
    );

    state.sku_catalog = recorded.skuCatalog;
    state.trip_dates = recorded.tripDates;

    const remaining = [];
    for (let i = 0; i < state.active_list.length; i++) {
      const it = state.active_list[i];
      if (it.is_checked_off) {
        if (Sync) Sync.recordDeletion(it.item_id);
      } else {
        remaining.push(it);
      }
    }
    state.active_list = remaining;

    refreshWeeklyDraft({ skipAutoAdd: true });
    saveAndSync();
    closeModal(el.finishTripModal);

    if (state.active_list.length === 0) {
      setActiveView('draft');
    } else {
      renderAll();
    }

    showToast(
      '✅ Trip logged (' + checked.length + ' items) — habits updated!',
      {
        label: 'Undo',
        onClick: function () {
          restoreUndoSnapshot(snap, 'Restored finished trip');
        }
      },
      4500
    );
  }

  // --- Copy Sorted Checklist ---
  async function copySortedChecklist() {
    const totals = computeListTotals();
    if (totals.totalItems === 0) {
      showToast('Your list is empty.');
      return;
    }

    const lines = ['AisleLooper — Costco Southlake (#669)'];
    for (let g = 0; g < totals.sorted.groups.length; g++) {
      const grp = totals.sorted.groups[g];
      lines.push('');
      lines.push((g + 1) + '. ' + grp.section.icon + ' ' + grp.section.name);
      for (let i = 0; i < grp.items.length; i++) {
        const it = grp.items[i];
        const mark = it.is_checked_off ? '[x]' : '[ ]';
        const qtyStr = it.qty > 1 ? ' ×' + it.qty : '';
        const noteStr = it.note ? ' (' + it.note + ')' : '';
        const priceStr = it.est_price !== null ? ' — ' + formatMoney(it.est_price * it.qty) : '';
        lines.push('  ' + mark + ' ' + it.display_name + qtyStr + noteStr + priceStr);
      }
    }
    lines.push('');
    lines.push('Est. Total: ' + formatMoney(totals.estTotal) + ' (' + totals.totalItems + ' items)');

    const text = lines.join('\n');
    try {
      if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
        await global.navigator.clipboard.writeText(text);
        showToast('📋 Copied sorted Costco checklist!');
        return;
      }
    } catch (e) {}

    showToast('Copy unavailable — select text manually.');
  }

  // ---------------------------------------------------------------------------
  // 12. POINTER EVENTS DRAG-AND-DROP FOR LAYOUT VIEW (GAP-FREE + LIVE MAP LINK)
  // ---------------------------------------------------------------------------

  function bindLayoutDragEvents() {
    if (!el.layoutZoneList) return;

    el.layoutZoneList.addEventListener('pointerdown', function (e) {
      const handle = e.target.closest('.drag-handle');
      if (!handle) return;

      const row = handle.closest('.layout-zone-row');
      if (!row) return;

      e.preventDefault();
      const fromIndex = Number(row.getAttribute('data-index'));
      const rows = Array.prototype.slice.call(el.layoutZoneList.querySelectorAll('.layout-zone-row'));
      const rects = rows.map(function (r) { return r.getBoundingClientRect(); });

      layoutDragState = {
        pointerId: e.pointerId,
        fromIndex: fromIndex,
        targetIndex: fromIndex,
        startY: e.clientY,
        rowEl: row,
        rows: rows,
        rects: rects
      };

      row.classList.add('is-dragging');
      try { handle.setPointerCapture(e.pointerId); } catch (err) {}
    });

    el.layoutZoneList.addEventListener('pointermove', function (e) {
      if (!layoutDragState || e.pointerId !== layoutDragState.pointerId) return;
      e.preventDefault();

      const dy = e.clientY - layoutDragState.startY;
      layoutDragState.rowEl.style.transform = 'translateY(' + dy + 'px)';

      // Compare clientY against row midpoint (nearest midpoint) so dropping in the 8px gap NEVER reverts!
      let hoverIdx = layoutDragState.fromIndex;
      let bestDist = Infinity;
      for (let i = 0; i < layoutDragState.rects.length; i++) {
        const rect = layoutDragState.rects[i];
        const midY = rect.top + rect.height / 2;
        const dist = Math.abs(e.clientY - midY);
        if (dist < bestDist) {
          bestDist = dist;
          hoverIdx = i;
        }
      }

      if (hoverIdx !== layoutDragState.targetIndex) {
        layoutDragState.targetIndex = hoverIdx;
        for (let i = 0; i < layoutDragState.rows.length; i++) {
          layoutDragState.rows[i].classList.toggle('is-drop-target', i === hoverIdx && i !== layoutDragState.fromIndex);
        }
        // Live tentative route preview on the Southlake floor plan!
        const tentative = Layout.reorderSections(state.household.section_order, layoutDragState.fromIndex, hoverIdx);
        renderMainFloorPlan(tentative);
      }
    });

    function finishLayoutDrag(e) {
      if (!layoutDragState || (e && e.pointerId !== layoutDragState.pointerId)) return;
      const st = layoutDragState;
      layoutDragState = null;

      st.rowEl.style.transform = '';
      st.rowEl.classList.remove('is-dragging');
      for (let i = 0; i < st.rows.length; i++) {
        st.rows[i].classList.remove('is-drop-target');
      }

      if (st.targetIndex !== st.fromIndex) {
        moveLayoutSection(st.fromIndex, st.targetIndex);
      } else {
        renderMainFloorPlan();
      }
    }

    el.layoutZoneList.addEventListener('pointerup', finishLayoutDrag);
    el.layoutZoneList.addEventListener('pointercancel', finishLayoutDrag);
  }

  // ---------------------------------------------------------------------------
  // 13. EVENT BINDING (100% NULL-GUARDED AGAINST VERSION SKEW)
  // ---------------------------------------------------------------------------

  function bindEvents() {
    // 4-tab navigation
    on(el.mainTabBar, 'click', function (e) {
      const btn = e.target.closest('.nav-tab-btn');
      if (!btn) return;
      setActiveView(btn.getAttribute('data-view'));
    });

    // Header actions
    on(el.syncStatusBtn, 'click', function () { openModal(el.syncModal); });
    on(el.openScannerBtn, 'click', function () { openScannerModal('receipt'); });

    // Toast action button (Undo)
    on(el.toastActionBtn, 'click', function () {
      const fn = toastActionHandler;
      hideToast();
      if (typeof fn === 'function') fn();
    });

    // --- VIEW 1: Smart Search & Autocomplete ---
    on(el.smartSearchInput, 'input', function () {
      const val = el.smartSearchInput.value;
      if (el.smartSearchClearBtn) el.smartSearchClearBtn.classList.toggle('hidden', !val);
      renderAutocomplete(val, el.autocompleteList, el.smartSearchInput);
    });

    on(el.smartSearchClearBtn, 'click', function () {
      if (el.smartSearchInput) el.smartSearchInput.value = '';
      if (el.smartSearchClearBtn) el.smartSearchClearBtn.classList.add('hidden');
      closeAutocomplete(el.autocompleteList, el.smartSearchInput);
      if (el.smartSearchInput) el.smartSearchInput.focus();
    });

    on(el.smartSearchForm, 'submit', function (e) {
      e.preventDefault();
      if (addFreeTextSingleItem(el.smartSearchInput ? el.smartSearchInput.value : '')) {
        if (el.smartSearchInput) el.smartSearchInput.value = '';
        if (el.smartSearchClearBtn) el.smartSearchClearBtn.classList.add('hidden');
        closeAutocomplete(el.autocompleteList, el.smartSearchInput);
      }
    });

    on(el.autocompleteList, 'click', function (e) {
      const row = e.target.closest('.ac-row');
      if (!row) return;
      const idx = Number(row.getAttribute('data-ac-idx'));
      const list = el.autocompleteList._suggestions || [];
      if (list[idx]) {
        addAutocompleteSuggestion(list[idx]);
        if (el.smartSearchInput) el.smartSearchInput.value = '';
        if (el.smartSearchClearBtn) el.smartSearchClearBtn.classList.add('hidden');
        closeAutocomplete(el.autocompleteList, el.smartSearchInput);
        if (el.smartSearchInput) el.smartSearchInput.focus();
      }
    });

    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-field-wrap')) {
        closeAutocomplete(el.autocompleteList, el.smartSearchInput);
        closeAutocomplete(el.shopAutocompleteList, el.shopQuickAddInput);
      }
    });

    // Action strip & Welcome buttons
    on(el.actionScanReceiptBtn, 'click', function () { openScannerModal('receipt'); });
    on(el.actionScanBarcodeBtn, 'click', function () { openScannerModal('barcode'); });
    on(el.actionPasteNotesBtn, 'click', function () {
      openModal(el.pasteModal);
      setTimeout(function () { if (el.pasteModalTextarea) el.pasteModalTextarea.focus(); }, 60);
    });

    on(el.welcomeScanReceiptBtn, 'click', function () { openScannerModal('receipt'); });
    on(el.welcomePasteNotesBtn, 'click', function () {
      openModal(el.pasteModal);
      setTimeout(function () { if (el.pasteModalTextarea) el.pasteModalTextarea.focus(); }, 60);
    });
    on(el.welcomeSeedStaplesBtn, 'click', seedStarterStaples);

    // Running Low Soon chips
    on(el.dueSoonChips, 'click', function (e) {
      const chip = e.target.closest('.due-soon-chip');
      if (!chip) return;
      const skuKey = chip.getAttribute('data-due-sku');
      const sku = findSkuByKey(skuKey);
      if (!sku) return;
      addOrIncrementActiveItem({
        sku_key: sku.sku_key,
        display_name: sku.display_name,
        section: sku.section,
        list_category: 'routine_staple',
        est_price: sku.last_price
      });
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync();
      renderAll();
      showToast('Added "' + sku.display_name + '" to weekly draft');
    });

    // Draft list delegation
    function handleDraftContainerClick(e) {
      const qtyBtn = e.target.closest('[data-qty-delta]');
      if (qtyBtn) {
        updateItemQty(qtyBtn.getAttribute('data-item-id'), Number(qtyBtn.getAttribute('data-qty-delta')));
        return;
      }
      const pinBtn = e.target.closest('[data-pin-item]');
      if (pinBtn) {
        togglePinFromDraftItem(pinBtn.getAttribute('data-pin-item'));
        return;
      }
      const dismissBtn = e.target.closest('[data-dismiss-item]');
      if (dismissBtn) {
        dismissOrRemoveDraftItem(dismissBtn.getAttribute('data-dismiss-item'));
      }
    }
    on(el.routineList, 'click', handleDraftContainerClick);
    on(el.adHocList, 'click', handleDraftContainerClick);

    on(el.adHocList, 'change', function (e) {
      const sel = e.target.closest('[data-section-select]');
      if (!sel) return;
      updateItemSection(sel.getAttribute('data-section-select'), sel.value);
    });

    on(el.clearAdHocBtn, 'click', function () {
      const snap = captureUndoSnapshot();
      const kept = [];
      for (let i = 0; i < state.active_list.length; i++) {
        const it = state.active_list[i];
        if (it.list_category === 'routine_staple') {
          kept.push(it);
        } else if (Sync) {
          Sync.recordDeletion(it.item_id);
        }
      }
      state.active_list = kept;
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync();
      renderAll();
      showToast('Cleared ad-hoc items', {
        label: 'Undo',
        onClick: function () { restoreUndoSnapshot(snap, 'Restored ad-hoc items'); }
      }, 4200);
    });

    on(el.startShopLoopBtn, 'click', function () { setActiveView('shop'); });

    on(el.draftResetListBtn, 'click', function () {
      if (state.active_list.length === 0) return;
      const snap = captureUndoSnapshot();
      state.active_list = [];
      state.list_epoch = Sync ? Sync.bumpListEpoch() : Math.max(Date.now(), (state.list_epoch || 0) + 1);
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync();
      renderAll();
      showToast('Cleared active list', {
        label: 'Undo',
        onClick: function () { restoreUndoSnapshot(snap, 'Restored active list'); }
      }, 4200);
    });

    // --- VIEW 2: Shop Mode ---
    on(el.shopEmptyGoDraftBtn, 'click', function () { setActiveView('draft'); });

    on(el.shopAddToggleBtn, 'click', function () {
      if (!el.shopQuickAddWrap) return;
      const opening = el.shopQuickAddWrap.classList.contains('hidden');
      el.shopQuickAddWrap.classList.toggle('hidden', !opening);
      el.shopAddToggleBtn.classList.toggle('is-active', opening);
      if (opening && el.shopQuickAddInput) {
        el.shopQuickAddInput.focus();
      } else {
        closeAutocomplete(el.shopAutocompleteList, el.shopQuickAddInput);
      }
    });

    on(el.shopMiniMapBtn, 'click', function () {
      state.showShopMiniMap = !state.showShopMiniMap;
      persistState();
      renderActiveView();
    });

    on(el.shopMapPinLayer, 'click', function (e) {
      const pin = e.target.closest('[data-shop-pin]');
      if (!pin) return;
      jumpToShopStopCard(pin.getAttribute('data-shop-pin'));
    });

    on(el.shopHideDoneBtn, 'click', function () {
      state.hideDoneInShop = !state.hideDoneInShop;
      persistState();
      renderActiveView();
    });

    on(el.shopFinishTripBtn, 'click', openFinishTripModal);

    on(el.shopQuickAddInput, 'input', function () {
      renderAutocomplete(el.shopQuickAddInput.value, el.shopAutocompleteList, el.shopQuickAddInput);
    });

    on(el.shopQuickAddForm, 'submit', function (e) {
      e.preventDefault();
      if (addFreeTextSingleItem(el.shopQuickAddInput ? el.shopQuickAddInput.value : '')) {
        if (el.shopQuickAddInput) el.shopQuickAddInput.value = '';
        closeAutocomplete(el.shopAutocompleteList, el.shopQuickAddInput);
      }
    });

    on(el.shopAutocompleteList, 'click', function (e) {
      const row = e.target.closest('.ac-row');
      if (!row) return;
      const idx = Number(row.getAttribute('data-ac-idx'));
      const list = el.shopAutocompleteList._suggestions || [];
      if (list[idx]) {
        addAutocompleteSuggestion(list[idx]);
        if (el.shopQuickAddInput) el.shopQuickAddInput.value = '';
        closeAutocomplete(el.shopAutocompleteList, el.shopQuickAddInput);
      }
    });

    on(el.shopStopsContainer, 'click', function (e) {
      const okBtn = e.target.closest('[data-price-ok]');
      if (okBtn) {
        e.stopPropagation();
        const inp = document.getElementById('shopPriceEditInput');
        saveShopInlinePrice(okBtn.getAttribute('data-price-ok'), inp ? inp.value : '');
        return;
      }
      const cancelBtn = e.target.closest('[data-price-cancel]');
      if (cancelBtn) {
        e.stopPropagation();
        editingShopPriceId = null;
        renderActiveView();
        return;
      }
      if (e.target.closest('[data-stop-row-click]')) {
        e.stopPropagation();
        return;
      }
      const priceBtn = e.target.closest('[data-edit-price]');
      if (priceBtn) {
        e.stopPropagation();
        editingShopPriceId = priceBtn.getAttribute('data-edit-price');
        renderActiveView();
        return;
      }
      const row = e.target.closest('[data-shop-check]');
      if (row) {
        toggleShopItemCheck(row.getAttribute('data-shop-check'));
      }
    });

    on(el.shopStopsContainer, 'keydown', function (e) {
      if (e.target && e.target.id === 'shopPriceEditInput') {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveShopInlinePrice(editingShopPriceId, e.target.value);
        } else if (e.key === 'Escape') {
          editingShopPriceId = null;
          renderActiveView();
        }
        return;
      }
      const row = e.target.closest('[data-shop-check]');
      if (row && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        toggleShopItemCheck(row.getAttribute('data-shop-check'));
      }
    });

    // --- VIEW 3: Interactive Floor Plan & Layout Reordering ---
    on(el.calibrateMapBtn, 'click', function () {
      isCalibratingMap = !isCalibratingMap;
      calibratingSelectedPinId = null;
      renderMainFloorPlan();
    });

    on(el.resetMapPinsBtn, 'click', resetMapPinsToDefault);
    on(el.resetLayoutOrderBtn, 'click', resetLayoutOrder);

    on(el.layoutZoneList, 'click', function (e) {
      const btn = e.target.closest('[data-move-index]');
      if (btn) {
        if (btn.disabled) return;
        const idx = Number(btn.getAttribute('data-move-index'));
        const dir = Number(btn.getAttribute('data-move-dir'));
        moveLayoutSection(idx, idx + dir);
        return;
      }
      if (e.target.closest('.drag-handle')) return;
      const row = e.target.closest('.layout-zone-row');
      if (row) {
        const secId = row.getAttribute('data-section-id');
        if (secId) highlightLayoutZone(secId, false);
      }
    });

    bindLayoutDragEvents();
    bindMapCalibrationEvents();

    // --- VIEW 4: SKU Catalog ---
    on(el.catalogAddViaScanBtn, 'click', function () { openScannerModal('receipt'); });
    on(el.catalogEmptyScanBtn, 'click', function () { openScannerModal('receipt'); });
    on(el.catalogEmptySeedBtn, 'click', seedStarterStaples);

    on(el.catalogSearchInput, 'input', function () {
      state.catalogQuery = el.catalogSearchInput.value;
      renderCatalogView();
    });

    on(el.catalogFilterBar, 'click', function (e) {
      const pill = e.target.closest('.filter-pill');
      if (!pill) return;
      state.catalogFilter = pill.getAttribute('data-filter') || 'all';
      persistState();
      renderCatalogView();
    });

    on(el.catalogList, 'click', function (e) {
      const pinBtn = e.target.closest('[data-cat-pin]');
      if (pinBtn) {
        const key = pinBtn.getAttribute('data-cat-pin');
        const now = Date.now();
        const res = Habits.togglePinRoutine(state.sku_catalog, key);
        state.sku_catalog = res.skuCatalog;

        // Sync list_category on matching active_list item & clear dismissal when pinning
        for (let i = 0; i < state.active_list.length; i++) {
          if (state.active_list[i].sku_key === key) {
            state.active_list[i].list_category = res.isPinned ? 'routine_staple' : 'ad_hoc';
            state.active_list[i].updatedAt = now;
          }
        }
        if (res.isPinned && state.dismissed_routine[key]) {
          state.dismissed_routine = Habits.restoreDismissedRoutine(state.dismissed_routine, key);
        }

        recomputeCatalogRatios();
        if (res.isPinned) {
          refreshWeeklyDraft();
        } else {
          refreshWeeklyDraft({ skipAutoAdd: true });
        }
        saveAndSync();
        renderAll();
        showToast(res.isPinned ? '📌 Pinned to Routine Staples' : 'Unpinned from Routine');
        return;
      }

      const addBtn = e.target.closest('[data-cat-add]');
      if (addBtn) {
        const key = addBtn.getAttribute('data-cat-add');
        const sku = findSkuByKey(key);
        if (!sku) return;
        const addRes = addOrIncrementActiveItem({
          sku_key: sku.sku_key,
          display_name: sku.display_name,
          section: sku.section,
          list_category: sku.is_pinned_routine ? 'routine_staple' : 'ad_hoc',
          est_price: sku.last_price
        });
        refreshWeeklyDraft({ skipAutoAdd: true });
        saveAndSync();
        renderAll();
        showToast(
          addRes.merged
            ? 'Updated qty: "' + sku.display_name + '" (×' + addRes.item.qty + ') in Draft'
            : 'Added "' + sku.display_name + '" to Draft'
        );
        return;
      }

      const brandBtn = e.target.closest('[data-cat-brand]');
      if (brandBtn) {
        const key = brandBtn.getAttribute('data-cat-brand');
        const sku = findSkuByKey(key);
        if (!sku) return;
        sku.brand_specific = !Boolean(sku.brand_specific);
        sku.updatedAt = Date.now();
        saveAndSync();
        renderCatalogView();
        showToast(sku.brand_specific ? '🏷️ Brand Lock enabled' : 'Brand Lock turned off');
        return;
      }

      const delBtn = e.target.closest('[data-cat-delete]');
      if (delBtn) {
        const key = delBtn.getAttribute('data-cat-delete');
        const idx = state.sku_catalog.findIndex(function (s) { return s.sku_key === key; });
        if (idx === -1) return;
        const removed = state.sku_catalog[idx];
        const snap = captureUndoSnapshot();
        state.sku_catalog.splice(idx, 1);
        if (Sync) Sync.recordSkuDeletion(key);
        saveAndSync();
        renderAll();
        showToast('Deleted "' + removed.display_name + '"', {
          label: 'Undo',
          onClick: function () { restoreUndoSnapshot(snap, 'Restored "' + removed.display_name + '"'); }
        }, 4200);
      }
    });

    on(el.catalogList, 'change', function (e) {
      const sel = e.target.closest('[data-cat-section]');
      if (!sel) return;
      const key = sel.getAttribute('data-cat-section');
      const nextSec = Layout.getSectionMeta(sel.value).id;
      const now = Date.now();
      const sku = findSkuByKey(key);
      if (!sku) return;
      sku.section = nextSec;
      sku.updatedAt = now;
      for (let i = 0; i < state.active_list.length; i++) {
        if (state.active_list[i].sku_key === key) {
          state.active_list[i].section = nextSec;
          state.active_list[i].updatedAt = now;
        }
      }
      saveAndSync();
      renderAll();
      showToast('Updated section to ' + Layout.getSectionMeta(nextSec).short);
    });

    // --- MODAL 1: Scanner (Receipt + Barcode) ---
    on(el.closeScannerModalBtn, 'click', function () { closeModal(el.scannerModal); });
    on(el.scannerModal, 'click', function (e) {
      if (e.target === el.scannerModal) closeModal(el.scannerModal);
    });
    on(el.scannerTabReceipt, 'click', function () { setScannerMode('receipt'); });
    on(el.scannerTabBarcode, 'click', function () { setScannerMode('barcode'); });

    on(el.receiptOpenPairBtn, 'click', function () {
      closeModal(el.scannerModal);
      openModal(el.syncModal);
    });

    on(el.pasteReceiptClipboardBtn, 'click', async function () {
      try {
        if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.readText) {
          const text = await global.navigator.clipboard.readText();
          if (text && text.trim()) {
            if (el.receiptTextarea) el.receiptTextarea.value = text;
            showToast('📋 Pasted receipt text');
            return;
          }
        }
      } catch (e) {}
      if (el.receiptTextarea) el.receiptTextarea.focus();
      showToast('Long-press the box and tap Paste.');
    });

    on(el.receiptPhotoInput, 'change', function () {
      const file = el.receiptPhotoInput.files && el.receiptPhotoInput.files[0];
      el.receiptPhotoInput.value = '';
      if (!file) return;
      scanReceiptPhotoWithAI(file);
    });

    on(el.loadSampleReceiptBtn, 'click', function () {
      if (el.receiptTextarea) el.receiptTextarea.value = SAMPLE_SOUTHLAKE_RECEIPT;
      showToast('Sample Southlake receipt loaded — tap Parse Pasted Text →');
    });

    on(el.parseReceiptBtn, 'click', parseReceiptInputAndShowReview);

    on(el.receiptBackToInputBtn, 'click', function () {
      if (el.receiptResultsStep) el.receiptResultsStep.classList.add('hidden');
      if (el.receiptInputStep) el.receiptInputStep.classList.remove('hidden');
    });

    on(el.receiptLearnList, 'input', function (e) {
      if (!parsedReceiptState) return;
      const field = e.target.getAttribute('data-learn-field');
      const idx = Number(e.target.getAttribute('data-learn-idx'));
      const row = parsedReceiptState.learnRows[idx];
      if (!row || !field) return;
      if (field === 'display_name') row.display_name = e.target.value;
      if (field === 'price') {
        const n = Number(e.target.value);
        row.price = e.target.value.trim() !== '' && Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : null;
      }
    });

    on(el.receiptLearnList, 'change', function (e) {
      if (!parsedReceiptState) return;
      const field = e.target.getAttribute('data-learn-field');
      const idx = Number(e.target.getAttribute('data-learn-idx'));
      const row = parsedReceiptState.learnRows[idx];
      if (!row || !field) return;
      if (field === 'section') row.section = e.target.value;
      if (field === 'brand_specific') row.brand_specific = Boolean(e.target.checked);
      if (field === 'is_pinned_routine') row.is_pinned_routine = Boolean(e.target.checked);
      if (field === 'include') {
        row.include = Boolean(e.target.checked);
        const card = e.target.closest('.learn-card');
        if (card) card.classList.toggle('is-excluded', !row.include);
      }
    });

    on(el.saveReceiptBtn, 'click', saveParsedReceipt);

    // Barcode Tab events
    on(el.startCameraScanBtn, 'click', startBarcodeCamera);
    on(el.stopCameraScanBtn, 'click', stopBarcodeCamera);
    on(el.barcodeZoomBtn, 'click', function () {
      if (barcodeScannerInst && typeof barcodeScannerInst.toggleZoom === 'function') {
        barcodeScannerInst.toggleZoom();
      }
    });
    on(el.snapCameraFrameBtn, 'click', handleSnapCameraFrame);

    on(el.barcodePhotoInput, 'change', function () {
      const file = el.barcodePhotoInput.files && el.barcodePhotoInput.files[0];
      el.barcodePhotoInput.value = '';
      if (file) handleBarcodePhotoFile(file);
    });

    on(el.manualBarcodeForm, 'submit', function (e) {
      e.preventDefault();
      runBarcodeLookup(el.manualBarcodeInput ? el.manualBarcodeInput.value : '');
    });

    // Auto-suggest Southlake section while typing Learn-Once product name
    on(el.barcodeResultWrap, 'input', function (e) {
      if (e.target && e.target.id === 'bcLearnName' && !barcodeSectionTouched) {
        const val = String(e.target.value || '').trim();
        if (val.length >= 3 && Ingestion && typeof Ingestion.lookupStaples === 'function') {
          const staple = Ingestion.lookupStaples(val, Layout.COSTCO_STAPLES);
          const sec = staple && staple.entry ? staple.entry.section : (staple && staple.section);
          const secEl = document.getElementById('bcLearnSection');
          if (sec && secEl) {
            secEl.value = sec;
          }
        }
      }
    });

    on(el.barcodeResultWrap, 'change', function (e) {
      if (e.target && e.target.id === 'bcLearnSection') {
        barcodeSectionTouched = true;
      }
    });

    on(el.barcodeResultWrap, 'click', function (e) {
      if (!lastBarcodeLookup) return;
      const addDraftBtn = e.target.closest('#barcodeAddDraftBtn');
      const logBuyBtn = e.target.closest('#barcodeLogBuyBtn');

      if (addDraftBtn && lastBarcodeLookup.sku) {
        const sku = lastBarcodeLookup.sku;
        const addRes = addOrIncrementActiveItem({
          sku_key: sku.sku_key,
          display_name: sku.display_name,
          section: sku.section,
          list_category: sku.is_pinned_routine ? 'routine_staple' : 'ad_hoc',
          est_price: sku.last_price
        });
        refreshWeeklyDraft({ skipAutoAdd: true });
        saveAndSync();
        renderAll();
        closeModal(el.scannerModal);
        showToast(addRes.merged ? 'Updated qty: "' + sku.display_name + '" in Draft' : 'Added "' + sku.display_name + '" to Draft');
      } else if (logBuyBtn && lastBarcodeLookup.sku) {
        const sku = lastBarcodeLookup.sku;
        const res = Habits.recordTripPurchases(
          state.sku_catalog,
          state.trip_dates,
          [{ sku_key: sku.sku_key, display_name: sku.display_name, section: sku.section, price: sku.last_price }]
        );
        state.sku_catalog = res.skuCatalog;
        state.trip_dates = res.tripDates;
        refreshWeeklyDraft({ skipAutoAdd: true });
        saveAndSync();
        renderAll();
        closeModal(el.scannerModal);
        showToast('✓ Logged today\'s purchase for "' + sku.display_name + '"');
      }
    });

    on(el.barcodeResultWrap, 'submit', function (e) {
      if (!e.target || e.target.id !== 'barcodeLearnForm' || !lastBarcodeLookup) return;
      e.preventDefault();
      const nameVal = String((document.getElementById('bcLearnName') || {}).value || '').trim();
      if (!nameVal) {
        showToast('Enter a product name.');
        return;
      }
      const priceRaw = String((document.getElementById('bcLearnPrice') || {}).value || '').trim();
      let priceVal = null;
      if (priceRaw !== '') {
        const num = Number(priceRaw);
        if (!Number.isFinite(num) || num < 0 || num > 99999) {
          showToast('Price must be 0 or greater.');
          return;
        }
        priceVal = Number(num.toFixed(2));
      }

      const sectionVal = Layout.getSectionMeta((document.getElementById('bcLearnSection') || {}).value).id;
      const brandVal = Boolean((document.getElementById('bcLearnBrand') || {}).checked);
      const pinVal = Boolean((document.getElementById('bcLearnPin') || {}).checked);

      const now = Date.now();
      // Link barcode onto existing SKU if display_name already exists in sku_catalog (prevents receipt/UPC duplicate!)
      const existingByName = findSkuByNormalizedName(nameVal);
      let savedSku;
      let linkedExisting = false;

      if (existingByName) {
        linkedExisting = true;
        if (lastBarcodeLookup.raw_barcode) {
          existingByName.barcode = lastBarcodeLookup.raw_barcode;
        }
        existingByName.section = sectionVal;
        existingByName.brand_specific = brandVal;
        if (pinVal) existingByName.is_pinned_routine = true;
        if (priceVal !== null) existingByName.last_price = priceVal;
        existingByName.updatedAt = now;
        savedSku = existingByName;
      } else {
        savedSku = {
          sku_key: lastBarcodeLookup.normalized_key,
          barcode: lastBarcodeLookup.raw_barcode || null,
          display_name: nameVal,
          brand_specific: brandVal,
          section: sectionVal,
          is_pinned_routine: pinVal,
          purchase_history_dates: [],
          avg_interval_days: null,
          purchase_ratio: 0,
          last_purchased: null,
          last_price: priceVal,
          updatedAt: now
        };
        state.sku_catalog.push(savedSku);
      }

      addOrIncrementActiveItem({
        sku_key: savedSku.sku_key,
        display_name: savedSku.display_name,
        section: savedSku.section,
        list_category: savedSku.is_pinned_routine ? 'routine_staple' : 'ad_hoc',
        est_price: priceVal !== null ? priceVal : savedSku.last_price
      });

      recomputeCatalogRatios();
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync();
      renderAll();
      if (el.manualBarcodeInput) el.manualBarcodeInput.value = '';
      if (el.barcodeResultWrap) el.barcodeResultWrap.classList.add('hidden');
      closeModal(el.scannerModal);
      showToast(
        linkedExisting
          ? '🔗 Linked barcode to "' + savedSku.display_name + '" & added to Draft!'
          : '📷 Learned "' + savedSku.display_name + '" & added to Draft!'
      );
    });

    // --- MODAL 2: Paste Apple Notes ---
    on(el.closePasteModalBtn, 'click', function () { closeModal(el.pasteModal); });
    on(el.pasteModal, 'click', function (e) {
      if (e.target === el.pasteModal) closeModal(el.pasteModal);
    });
    on(el.pasteModalClipboardBtn, 'click', async function () {
      try {
        if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.readText) {
          const text = await global.navigator.clipboard.readText();
          if (text && text.trim()) {
            if (el.pasteModalTextarea) el.pasteModalTextarea.value = text;
            showToast('📋 Pasted from clipboard');
            return;
          }
        }
      } catch (e) {}
      if (el.pasteModalTextarea) el.pasteModalTextarea.focus();
      showToast('Long-press the text area and tap Paste.');
    });
    on(el.pasteModalFileInput, 'change', function () {
      const file = el.pasteModalFileInput.files && el.pasteModalFileInput.files[0];
      el.pasteModalFileInput.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function () {
        if (el.pasteModalTextarea) el.pasteModalTextarea.value = String(reader.result || '');
        showToast('Loaded ' + file.name);
      };
      reader.readAsText(file);
    });
    on(el.pasteModalAppendBtn, 'click', function () { importNotesList(false); });
    on(el.pasteModalReplaceBtn, 'click', function () { importNotesList(true); });

    // --- MODAL 3: Finish Trip ---
    on(el.closeFinishTripBtn, 'click', function () { closeModal(el.finishTripModal); });
    on(el.cancelFinishTripBtn, 'click', function () { closeModal(el.finishTripModal); });
    on(el.finishTripModal, 'click', function (e) {
      if (e.target === el.finishTripModal) closeModal(el.finishTripModal);
    });
    on(el.confirmFinishTripBtn, 'click', confirmFinishTrip);

    // --- MODAL 4: Family Sync Sheet ---
    on(el.closeSyncModalBtn, 'click', function () { closeModal(el.syncModal); });
    on(el.syncModal, 'click', function (e) {
      if (e.target === el.syncModal) closeModal(el.syncModal);
    });

    on(el.syncConnectForm, 'submit', function (e) {
      e.preventDefault();
      const key = String((el.syncKeyInput && el.syncKeyInput.value) || '').trim();
      const label = String((el.syncNameUnpairedInput && el.syncNameUnpairedInput.value) || '').trim();
      const res = Sync.setPairKey(key, label || undefined);
      if (!res.ok) {
        showToast('Sync key must be at least 6 characters with no spaces.');
        return;
      }
      if (el.syncKeyInput) el.syncKeyInput.value = '';
      updateReceiptPairingNotice();
      showToast('🔗 Phone paired — syncing with household...');
    });

    on(el.sendPairLinkBtn, 'click', async function () {
      const url = Sync.buildPairUrl();
      if (!url) {
        showToast('Pair this phone first.');
        return;
      }
      try {
        if (global.navigator && typeof global.navigator.share === 'function') {
          await global.navigator.share({
            title: 'AisleLooper Family Sync',
            text: 'Tap to pair your phone with our shared Costco Southlake list:',
            url: url
          });
          return;
        }
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
      try {
        if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
          await global.navigator.clipboard.writeText(url);
          showToast('📱 Pair link copied — paste in iMessage to spouse!');
          return;
        }
      } catch (e) {}
      showToast('Pair link ready.');
    });

    on(el.syncNowBtn, 'click', async function () {
      if (!Sync) return;
      showToast('↻ Syncing now...');
      const st = Sync.getStatus();
      if (st && st.pendingChanges) {
        const flushRes = await Sync.flush({ force: true });
        if (flushRes && flushRes.status === 401) {
          showToast('Invalid Sync Key — unpair and re-enter key.');
          return;
        }
      }
      const pullRes = await Sync.pull(getSyncPayload(), { force: true });
      if (pullRes && pullRes.status === 401) {
        showToast('Invalid Sync Key — unpair and re-enter key.');
      } else if (pullRes && pullRes.ok) {
        showToast('✓ Household sync up to date');
      }
    });

    on(el.syncNameEditForm, 'submit', function (e) {
      e.preventDefault();
      const label = Sync.setDeviceLabel(el.syncNamePairedInput ? el.syncNamePairedInput.value : '');
      showToast('Saved device name: ' + label);
    });

    on(el.unpairPhoneBtn, 'click', function () {
      Sync.unpair();
      updateReceiptPairingNotice();
      showToast('Unpaired this phone. Local data stays safe on device.');
    });

    on(el.copySortedChecklistBtn, 'click', copySortedChecklist);

    // Escape closes active modal
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (el.scannerModal && !el.scannerModal.classList.contains('hidden')) closeModal(el.scannerModal);
      else if (el.pasteModal && !el.pasteModal.classList.contains('hidden')) closeModal(el.pasteModal);
      else if (el.finishTripModal && !el.finishTripModal.classList.contains('hidden')) closeModal(el.finishTripModal);
      else if (el.syncModal && !el.syncModal.classList.contains('hidden')) closeModal(el.syncModal);
    });

    // Re-acquire Wake Lock in Shop Mode & check for PWA updates on return
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') {
        if (state.activeView === 'shop') {
          requestWakeLock();
        }
        if (swRegistration && typeof swRegistration.update === 'function') {
          swRegistration.update().catch(function () {});
        }
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 14. BULLETPROOF PWA SERVICE WORKER REGISTRATION (ZERO STALE CACHE TRAP)
  // ---------------------------------------------------------------------------

  function registerServiceWorker() {
    if (!global.navigator || !('serviceWorker' in global.navigator)) return;

    const hadController = Boolean(global.navigator.serviceWorker.controller);
    let refreshing = false;

    global.navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (refreshing || !hadController) return;
      try {
        const lastReload = Number(global.sessionStorage && global.sessionStorage.getItem('aislelooper_sw_reload_ts')) || 0;
        if (Date.now() - lastReload < 10000) return;
        if (global.sessionStorage) {
          global.sessionStorage.setItem('aislelooper_sw_reload_ts', String(Date.now()));
        }
      } catch (e) {}
      refreshing = true;
      global.location.reload();
    });

    global.navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(function (reg) {
      swRegistration = reg;
      if (reg.waiting) {
        try { reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
      }
      reg.addEventListener('updatefound', function () {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', function () {
          if (installing.state === 'installed' && global.navigator.serviceWorker.controller) {
            try { installing.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
          }
        });
      });
    }).catch(function () {});
  }

  // ---------------------------------------------------------------------------
  // 15. BOOTSTRAP (SW REGISTRATION FIRST SO SELF-RECOVERY NEVER BREAKS)
  // ---------------------------------------------------------------------------

  function init() {
    registerServiceWorker();
    cacheDom();
    loadStateFromStorage();

    if (state.sku_catalog.length > 0) {
      const draft = refreshWeeklyDraft();
      if (draft.autoAddedCount > 0) {
        persistState();
      }
    }

    bindEvents();

    if (Sync) {
      Sync.init({
        getLocalState: getSyncPayload,
        onRemoteUpdate: handleRemoteUpdate,
        onStatusChange: renderSyncUi
      });
    }

    setActiveView(state.activeView);
    renderSyncUi(Sync ? Sync.getStatus() : { paired: false, state: 'unpaired' });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
