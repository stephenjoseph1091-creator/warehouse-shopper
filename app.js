// =============================================================================
// AisleLooper — Costco Smart Shopping Assistant (v2 Controller)
// Offline-First Static PWA · Zero External Dependencies
// Integrates: ClubShopper.Layout, .Habits, .Ingestion, .Sync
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

  // Scanner transient state
  let scannerMode = 'receipt'; // 'receipt' | 'barcode'
  let parsedReceiptState = null; // { purchase_date, matched, learnRows }
  let receiptPhotoObjectUrl = null;
  let cameraStream = null;
  let cameraScanActive = false;
  let cameraScanTimer = null;
  let lastBarcodeLookup = null;

  // Pointer drag state for Layout view
  let layoutDragState = null;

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
      section_order_updated_at: Number(base.section_order_updated_at) || 0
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

  function formatMoney(val) {
    if (val === null || val === undefined || val === '' || !Number.isFinite(Number(val))) {
      return '$0.00';
    }
    return '$' + Number(val).toFixed(2);
  }

  function formatNullablePrice(val) {
    if (val === null || val === undefined || val === '' || !Number.isFinite(Number(val))) {
      return 'Add $';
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
      'themeColorMeta', 'appHeader', 'headerMainRow', 'mainTabBar', 'shopModeHud',
      'syncStatusBtn', 'syncStatusDot', 'syncStatusLabel', 'syncPendingBadge',
      'openScannerBtn', 'tabDraftBtn', 'tabShopBtn', 'tabLayoutBtn', 'tabCatalogBtn',
      'tabDraftBadge', 'tabShopBadge', 'tabCatalogBadge',
      'shopHudSyncBtn', 'shopHudSyncDot', 'hudProgressText', 'hudInCartTotal',
      'hudEstTotal', 'hudProgressBar', 'hudStopsSummary',
      'draftView', 'shopView', 'layoutView', 'catalogView',
      'smartSearchForm', 'smartSearchInput', 'smartSearchClearBtn', 'autocompleteList',
      'actionScanReceiptBtn', 'actionScanBarcodeBtn', 'actionPasteNotesBtn',
      'welcomeCard', 'welcomeScanReceiptBtn', 'welcomePasteNotesBtn', 'welcomeSeedStaplesBtn',
      'dueSoonCard', 'dueSoonChips', 'draftSectionsWrap',
      'routineCountBadge', 'routineList', 'adHocCountBadge', 'adHocList', 'clearAdHocBtn',
      'launchShopWrap', 'startShopLoopBtn', 'startShopLoopLabel', 'draftEstSummary', 'draftResetListBtn',
      'shopQuickAddWrap', 'shopQuickAddForm', 'shopQuickAddInput', 'shopAutocompleteList',
      'shopEmptyState', 'shopEmptyGoDraftBtn', 'shopStopsContainer', 'shopBottomDock',
      'dockAddBtn', 'dockHideDoneBtn', 'dockHideDoneLabel', 'dockFinishTripBtn', 'dockDraftBtn',
      'layoutZoneList', 'resetLayoutOrderBtn',
      'catalogSummaryMeta', 'catalogAddViaScanBtn', 'catalogSearchInput', 'catalogFilterBar',
      'catalogEmptyState', 'catalogEmptyScanBtn', 'catalogEmptySeedBtn', 'catalogList',
      'scannerModal', 'closeScannerModalBtn', 'scannerTabReceipt', 'scannerTabBarcode',
      'scannerReceiptPanel', 'scannerBarcodePanel',
      'receiptInputStep', 'receiptResultsStep', 'pasteReceiptClipboardBtn', 'receiptPhotoInput',
      'receiptSnapHeroLabel', 'receiptPhotoPreviewWrap', 'receiptPhotoPreviewImg',
      'receiptScanStatusWrap', 'receiptScanStatusTitle', 'receiptScanStatusSub',
      'receiptTextFallback', 'receiptTextarea',
      'loadSampleReceiptBtn', 'parseReceiptBtn', 'receiptDateInput', 'receiptBackToInputBtn',
      'receiptMatchedSummary', 'receiptLearnWrap', 'receiptLearnTitle', 'receiptLearnList', 'saveReceiptBtn',
      'startCameraScanBtn', 'stopCameraScanBtn', 'barcodePhotoInput',
      'barcodeViewport', 'barcodeVideo', 'barcodeCameraStatus',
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
      el.toastActionBtn.textContent = actionOpts.label || 'Undo';
      el.toastActionBtn.classList.remove('hidden');
      el.toast.classList.add('is-interactive');
      toastActionHandler = actionOpts.onClick;
    } else {
      el.toastActionBtn.classList.add('hidden');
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
  // 5. WEEKLY DRAFT COMPUTATION & VIEW SWITCHING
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
      // Re-attach urgency metadata cleanly without auto-adding new items
      const metaDraft = Habits.buildWeeklyDraft(
        state.sku_catalog,
        state.active_list,
        state.dismissed_routine
      );
      // Keep only items already in state.active_list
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

    const isShop = viewName === 'shop';
    document.body.setAttribute('data-view', viewName);
    document.body.classList.toggle('is-shop-mode', isShop);

    if (el.themeColorMeta) {
      el.themeColorMeta.setAttribute('content', isShop ? '#1C1917' : '#F6F4EF');
    }
    if (el.appHeader) el.appHeader.classList.toggle('is-shop-header', isShop);
    if (el.headerMainRow) el.headerMainRow.classList.toggle('hidden', isShop);
    if (el.mainTabBar) el.mainTabBar.classList.toggle('hidden', isShop);
    if (el.shopModeHud) el.shopModeHud.classList.toggle('hidden', !isShop);
    if (el.shopBottomDock) el.shopBottomDock.classList.toggle('hidden', !isShop);

    el.draftView.classList.toggle('hidden', viewName !== 'draft');
    el.shopView.classList.toggle('hidden', viewName !== 'shop');
    el.layoutView.classList.toggle('hidden', viewName !== 'layout');
    el.catalogView.classList.toggle('hidden', viewName !== 'catalog');

    const tabBtns = [el.tabDraftBtn, el.tabShopBtn, el.tabLayoutBtn, el.tabCatalogBtn];
    for (let i = 0; i < tabBtns.length; i++) {
      const btn = tabBtns[i];
      if (!btn) continue;
      const active = btn.getAttribute('data-view') === viewName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }

    if (isShop) {
      requestWakeLock();
    } else {
      releaseWakeLock();
      if (el.shopQuickAddWrap) el.shopQuickAddWrap.classList.add('hidden');
      if (el.dockAddBtn) el.dockAddBtn.classList.remove('is-active');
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
    const now = Date.now();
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

    // If re-adding a previously dismissed routine staple, clear its dismissal
    if (item.sku_key && state.dismissed_routine[item.sku_key]) {
      state.dismissed_routine = Habits.restoreDismissedRoutine(state.dismissed_routine, item.sku_key);
    }

    state.active_list.push(item);
    return { item: item, merged: false };
  }

  function addFreeTextSingleItem(rawText, sourceContext) {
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
      recomputeCatalogRatios();
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync();
      renderAll();
      showToast(res.isPinned ? '📌 Pinned "' + item.display_name + '" to Routine' : 'Unpinned "' + item.display_name + '"');
    } else {
      // Promote ad-hoc item into sku_catalog with is_pinned_routine: true!
      const newKey = item.sku_key || makeSkuKeyFromName(item.display_name);
      const existing = findSkuByKey(newKey);
      if (existing) {
        const res = Habits.togglePinRoutine(state.sku_catalog, newKey, true);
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
    showToast(item.est_price !== null ? 'Price saved: ' + formatMoney(item.est_price) : 'Price cleared');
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

  // ---------------------------------------------------------------------------
  // 7. AUTOCOMPLETE DROPDOWN RENDERING (DRAFT + SHOP MODE)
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
  // 8. RENDERERS (HEADER BADGES, DRAFT, SHOP, LAYOUT, CATALOG, SYNC)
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
    el.welcomeCard.classList.toggle('hidden', !isFirstRun);
    el.draftSectionsWrap.classList.toggle('hidden', isFirstRun);

    // Refresh split & dueSoonSkus without mutating existing active_list unexpectedly
    const draft = refreshWeeklyDraft({ skipAutoAdd: true });

    // Running Low Soon strip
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

    if (isFirstRun) return;

    // Routine Staples list
    el.routineCountBadge.textContent = String(draft.routineItems.length);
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

    // Ad-Hoc / This Trip list
    el.adHocCountBadge.textContent = String(draft.adHocItems.length);
    el.clearAdHocBtn.classList.toggle('hidden', draft.adHocItems.length === 0);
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

    // Primary Launch CTA
    el.launchShopWrap.classList.toggle('hidden', totals.totalItems === 0);
    if (totals.totalItems > 0) {
      const itemWord = totals.totalItems === 1 ? 'item' : 'items';
      const stopWord = totals.stopsTotal === 1 ? 'stop' : 'stops';
      el.startShopLoopLabel.textContent = 'Start Shopping Loop (' + totals.totalItems + ' ' + itemWord + ' · ' + totals.stopsTotal + ' ' + stopWord + ')';
      el.draftEstSummary.textContent = 'Est. ' + formatMoney(totals.estTotal);
    }
  }

  function renderShopView(totals) {
    // Update Warm Charcoal Top HUD
    const pct = totals.totalItems > 0 ? Math.round((totals.checkedItems / totals.totalItems) * 100) : 0;
    el.hudProgressText.textContent = totals.checkedItems + ' / ' + totals.totalItems;
    el.hudInCartTotal.textContent = formatMoney(totals.inCartTotal);
    el.hudEstTotal.textContent = formatMoney(totals.estTotal);
    el.hudProgressBar.style.width = pct + '%';

    if (totals.totalItems === 0) {
      el.hudStopsSummary.textContent = 'No items in loop';
    } else if (totals.uncheckedStopsCount === 0) {
      el.hudStopsSummary.textContent = 'All stops complete! Tap Finish Trip →';
    } else {
      el.hudStopsSummary.textContent = totals.uncheckedStopsCount + (totals.uncheckedStopsCount === 1 ? ' stop left' : ' stops left');
    }

    // Update Bottom Dock Hide Done state
    el.dockHideDoneBtn.classList.toggle('is-active', state.hideDoneInShop);
    el.dockHideDoneLabel.textContent = state.hideDoneInShop ? 'Show Done' : 'Hide Done';

    if (totals.totalItems === 0) {
      el.shopEmptyState.classList.remove('hidden');
      el.shopStopsContainer.innerHTML = '';
      return;
    }
    el.shopEmptyState.classList.add('hidden');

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

        let rightHtml;
        if (editingShopPriceId === it.item_id) {
          const initVal = it.est_price !== null && it.est_price !== undefined ? Number(it.est_price).toFixed(2) : '';
          rightHtml = '<div class="inline-price-editor" data-stop-row-click="1">' +
            '<input type="number" step="0.01" min="0" inputmode="decimal" class="inline-price-input tabular" id="shopPriceEditInput" value="' + escapeHtml(initVal) + '" placeholder="0.00" aria-label="Estimated price" />' +
            '<button type="button" class="inline-price-ok" data-price-ok="' + escapeHtml(it.item_id) + '">OK</button>' +
            '<button type="button" class="inline-price-cancel" data-price-cancel="1" aria-label="Cancel price edit">✕</button>' +
          '</div>';
        } else {
          const qty = Math.max(1, Number(it.qty) || 1);
          const displayPrice = it.est_price !== null && it.est_price !== undefined
            ? formatMoney(Number(it.est_price) * qty)
            : 'Add $';
          rightHtml = '<button type="button" class="price-pill-btn tabular' + (it.est_price === null ? ' is-unpriced' : '') + '" data-edit-price="' + escapeHtml(it.item_id) + '" aria-label="Edit price for ' + escapeHtml(it.display_name) + '">' +
            escapeHtml(displayPrice) +
          '</button>';
        }

        html += '<div class="check-row' + (checked ? ' is-checked-row' : '') + '" data-shop-check="' + escapeHtml(it.item_id) + '" role="checkbox" aria-checked="' + (checked ? 'true' : 'false') + '" tabindex="0">' +
          '<div class="check-row-left">' +
            '<span class="check-box' + (checked ? ' is-checked' : '') + (justPop ? ' is-just-checked' : '') + '" aria-hidden="true">' + (checked ? '✓' : '') + '</span>' +
            '<div class="check-body">' +
              '<div class="check-name-line">' +
                '<span class="check-item-name' + (checked ? ' is-checked' : '') + '">' + escapeHtml(it.display_name) + '</span>' +
                (it.qty > 1 ? '<span class="qty-pill tabular">×' + escapeHtml(it.qty) + '</span>' : '') +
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
        '<p class="empty-state-sub">Tap <strong>Finish Trip</strong> in the bottom dock to log today\'s purchases and update your household habits.</p>' +
      '</div>';
    }

    el.shopStopsContainer.innerHTML = html;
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
    const order = Layout.normalizeSectionOrder(state.household.section_order);
    let html = '';

    for (let i = 0; i < order.length; i++) {
      const sec = Layout.getSectionMeta(order[i]);
      html += '<div class="layout-zone-row' + (sec.cold ? ' is-cold' : '') + '" role="listitem" data-section-id="' + escapeHtml(sec.id) + '" data-index="' + i + '">' +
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

    el.layoutZoneList.innerHTML = html;
  }

  function renderCatalogView() {
    const totalCount = state.sku_catalog.length;
    const pinnedCount = state.sku_catalog.filter(function (s) { return Boolean(s.is_pinned_routine); }).length;
    el.catalogSummaryMeta.textContent = totalCount + (totalCount === 1 ? ' learned SKU' : ' learned SKUs') + ' · ' + pinnedCount + ' pinned routine · ' + state.trip_dates.length + ' trips logged';

    // Update filter pill active state
    const pills = el.catalogFilterBar.querySelectorAll('.filter-pill');
    for (let i = 0; i < pills.length; i++) {
      pills[i].classList.toggle('is-active', pills[i].getAttribute('data-filter') === state.catalogFilter);
    }

    if (totalCount === 0) {
      el.catalogEmptyState.classList.remove('hidden');
      el.catalogList.innerHTML = '';
      return;
    }
    el.catalogEmptyState.classList.add('hidden');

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
        const hay = (sku.display_name + ' ' + sec.name + ' ' + sec.short + ' ' + (sku.barcode || '')).toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      }

      enriched.push({ sku: sku, urgency: u, section: sec });
    }

    // Sort: Due/Overdue first, then Pinned, then highest urgency, then alphabetical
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
      el.catalogList.innerHTML = '<div class="empty-state-box">No items match this filter.</div>';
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

    el.catalogList.innerHTML = html;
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
  // 9. FAMILY SYNC UI & LOOP-SAFE REMOTE MERGE HANDLER
  // ---------------------------------------------------------------------------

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

    // Shop HUD tiny sync dot
    if (el.shopHudSyncBtn && el.shopHudSyncDot) {
      el.shopHudSyncBtn.classList.toggle('hidden', !status.paired);
      el.shopHudSyncDot.className = 'sync-dot ' + stateClass;
    }

    // Sync Sheet UI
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
  // 10. MODALS (SCANNER, PASTE NOTES, FINISH TRIP, FAMILY SYNC)
  // ---------------------------------------------------------------------------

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
    }
    const anyOpen = [el.scannerModal, el.pasteModal, el.finishTripModal, el.syncModal]
      .some(function (m) { return m && !m.classList.contains('hidden'); });
    if (!anyOpen) {
      document.body.classList.remove('modal-open');
    }
  }

  function openScannerModal(mode) {
    setScannerMode(mode === 'barcode' ? 'barcode' : 'receipt');
    openModal(el.scannerModal);
    if (scannerMode === 'barcode' && el.manualBarcodeInput) {
      setTimeout(function () { el.manualBarcodeInput.focus(); }, 60);
    }
  }

  function setScannerMode(mode) {
    scannerMode = mode === 'barcode' ? 'barcode' : 'receipt';
    const isReceipt = scannerMode === 'receipt';

    el.scannerTabReceipt.classList.toggle('is-active', isReceipt);
    el.scannerTabReceipt.setAttribute('aria-selected', isReceipt ? 'true' : 'false');
    el.scannerTabBarcode.classList.toggle('is-active', !isReceipt);
    el.scannerTabBarcode.setAttribute('aria-selected', !isReceipt ? 'true' : 'false');

    el.scannerReceiptPanel.classList.toggle('hidden', !isReceipt);
    el.scannerBarcodePanel.classList.toggle('hidden', isReceipt);

    if (isReceipt) {
      stopBarcodeCamera();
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
    el.receiptInputStep.classList.add('hidden');
    el.receiptResultsStep.classList.remove('hidden');
    if (sourceToast) showToast(sourceToast);
    return true;
  }

  function parseReceiptInputAndShowReview() {
    const rawText = String(el.receiptTextarea.value || '').trim();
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
    // Resize large iPhone photos (12MP-48MP) down to max 1600px JPEG (~200KB) for fast, crisp Vision OCR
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
      // Fallback to original file data URL (e.g., HEIC if browser couldn't canvas-decode)
      const comma = dataUrl.indexOf(',');
      return {
        imageBase64: comma !== -1 ? dataUrl.slice(comma + 1) : dataUrl,
        mimeType: file.type || 'image/jpeg'
      };
    }
  }

  function setReceiptScanStatus(mode, title, sub) {
    el.receiptPhotoPreviewWrap.classList.remove('hidden');
    el.receiptPhotoPreviewWrap.classList.toggle('is-scanning', mode === 'scanning');
    el.receiptPhotoPreviewWrap.classList.toggle('is-error', mode === 'error');
    el.receiptScanStatusTitle.textContent = title;
    el.receiptScanStatusSub.textContent = sub;
  }

  async function scanReceiptPhotoWithAI(file) {
    if (!file) return;

    if (receiptPhotoObjectUrl) {
      try { URL.revokeObjectURL(receiptPhotoObjectUrl); } catch (e) {}
    }
    try {
      receiptPhotoObjectUrl = URL.createObjectURL(file);
      el.receiptPhotoPreviewImg.src = receiptPhotoObjectUrl;
    } catch (e) {}

    let syncKey = '';
    try {
      syncKey = String(localStorage.getItem(Layout.STORAGE_KEYS.SYNC_KEY) || '').trim();
    } catch (e) {}

    if (!syncKey) {
      setReceiptScanStatus(
        'error',
        'Pair your phone first to use AI Photo Scan',
        'Tap Pair Phone in the top bar and enter your Family Sync Key, or use the text fallback below.'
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

    el.receiptSnapHeroLabel.classList.add('is-busy');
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

      el.receiptPhotoPreviewWrap.classList.add('hidden');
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
      el.receiptSnapHeroLabel.classList.remove('is-busy');
    }
  }

  function renderReceiptReviewStep() {
    if (!parsedReceiptState) return;
    el.receiptDateInput.value = parsedReceiptState.purchase_date;

    // Auto-matched known SKUs summary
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

    // Learn-Once cards for unseen SKUs
    const learnRows = parsedReceiptState.learnRows;
    el.receiptLearnWrap.classList.toggle('hidden', learnRows.length === 0);
    el.receiptLearnTitle.textContent = 'New Items to Learn Once (' + learnRows.length + ')';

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
    el.receiptLearnList.innerHTML = html;
  }

  function saveParsedReceipt() {
    if (!parsedReceiptState) return;
    const tripDate = Habits.isValidIsoDate(el.receiptDateInput.value)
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

    // Reset scanner step for next time
    parsedReceiptState = null;
    el.receiptTextarea.value = '';
    el.receiptResultsStep.classList.add('hidden');
    el.receiptInputStep.classList.remove('hidden');
    closeModal(el.scannerModal);

    showToast('🧾 Logged ' + entriesToRecord.length + ' items (' + res.createdCount + ' newly learned · ' + res.updatedCount + ' updated)');
  }

  // --- Barcode Scanner (iOS Safari Native-Free Live Camera + Photo + Manual) ---
  let barcodeScannerInst = null;

  function stopBarcodeCamera() {
    cameraScanActive = false;
    if (cameraScanTimer) {
      clearTimeout(cameraScanTimer);
      cameraScanTimer = null;
    }
    if (barcodeScannerInst) {
      try { barcodeScannerInst.stop(); } catch (e) {}
    }
    if (cameraStream) {
      try {
        cameraStream.getTracks().forEach(function (t) { t.stop(); });
      } catch (e) {}
      cameraStream = null;
    }
    if (el.barcodeVideo) {
      el.barcodeVideo.srcObject = null;
    }
    if (el.barcodeViewport) el.barcodeViewport.classList.add('hidden');
    if (el.startCameraScanBtn) el.startCameraScanBtn.classList.remove('hidden');
    if (el.stopCameraScanBtn) el.stopCameraScanBtn.classList.add('hidden');
  }

  async function startBarcodeCamera() {
    const Barcode = CS.Barcode;
    if (!Barcode || typeof Barcode.createCameraScanner !== 'function') {
      el.barcodeCameraStatus.textContent = 'Barcode decoder unavailable — type the barcode or Costco item # below.';
      return;
    }

    stopBarcodeCamera();
    if (el.barcodeViewport) el.barcodeViewport.classList.remove('hidden');
    if (el.startCameraScanBtn) el.startCameraScanBtn.classList.add('hidden');
    if (el.stopCameraScanBtn) el.stopCameraScanBtn.classList.remove('hidden');

    barcodeScannerInst = Barcode.createCameraScanner({
      videoEl: el.barcodeVideo,
      onStatus: function (msg) {
        if (el.barcodeCameraStatus) el.barcodeCameraStatus.textContent = msg;
      },
      onError: function (msg) {
        stopBarcodeCamera();
        if (el.barcodeCameraStatus) el.barcodeCameraStatus.textContent = msg;
      },
      onDetected: function (hit) {
        const val = hit && hit.code ? hit.code : '';
        stopBarcodeCamera();
        if (!val) return;
        el.manualBarcodeInput.value = val;
        el.barcodeCameraStatus.textContent = '✓ Scanned barcode: ' + val;
        showToast('📷 Scanned ' + val);
        runBarcodeLookup(val);
      }
    });

    cameraScanActive = true;
    await barcodeScannerInst.start();
  }

  async function handleBarcodePhotoFile(file) {
    if (!file) return;
    const Barcode = CS.Barcode;
    if (!Barcode || typeof Barcode.decodeImageFile !== 'function') return;
    stopBarcodeCamera();
    el.barcodeCameraStatus.textContent = 'Reading barcode from photo (100% on-device)…';
    const hit = await Barcode.decodeImageFile(file);
    if (hit && hit.code) {
      el.manualBarcodeInput.value = hit.code;
      el.barcodeCameraStatus.textContent = '✓ Read barcode from photo: ' + hit.code;
      showToast('📷 Read barcode ' + hit.code);
      runBarcodeLookup(hit.code);
    } else {
      el.barcodeCameraStatus.textContent = 'Could not read a sharp UPC/EAN barcode in that photo — try getting closer in good light, or type the digits below.';
      showToast('Could not detect barcode in photo — try closer & sharper.');
    }
  }

  function runBarcodeLookup(rawCode) {
    const trimmed = String(rawCode || '').trim();
    if (!trimmed) {
      showToast('Enter a barcode or Costco item number.');
      return;
    }

    const lookup = Ingestion.lookupBarcode(trimmed, state.sku_catalog);
    lastBarcodeLookup = lookup;

    if (!lookup.normalized_key) {
      el.barcodeResultWrap.classList.remove('hidden');
      el.barcodeResultWrap.innerHTML = '<div class="camera-status-text">Could not recognize a valid numeric barcode or item #.</div>';
      return;
    }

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
    } else {
      const vwNote = lookup.is_variable_weight
        ? '⚖️ Variable-weight barcode normalized to persistent key <code>' + escapeHtml(lookup.normalized_key) + '</code>'
        : 'New barcode / item # <code>' + escapeHtml(lookup.normalized_key) + '</code> — lock it in once!';
      el.barcodeResultWrap.innerHTML =
        '<div class="camera-status-text">' + vwNote + '</div>' +
        '<form id="barcodeLearnForm" class="sync-form">' +
          '<div class="learn-grid">' +
            '<input type="text" id="bcLearnName" class="text-input" placeholder="Product name (e.g., Kerrygold Irish Butter)" required />' +
            '<input type="number" id="bcLearnPrice" step="0.01" min="0" inputmode="decimal" class="text-input tabular" placeholder="$0.00" />' +
          '</div>' +
          '<select id="bcLearnSection" class="text-input" aria-label="Southlake warehouse section">' +
            buildSectionOptionsHtml('pantry') +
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

      const nameInp = document.getElementById('bcLearnName');
      if (nameInp) nameInp.focus();
    }
  }

  // --- Paste Apple Notes Modal ---
  function importNotesList(replaceMode) {
    const raw = String(el.pasteModalTextarea.value || '').trim();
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
      state.list_epoch = Sync ? Sync.bumpListEpoch() : Date.now();
    }

    for (let i = 0; i < parsed.items.length; i++) {
      addOrIncrementActiveItem(parsed.items[i]);
    }

    refreshWeeklyDraft({ skipAutoAdd: true });
    saveAndSync({ replaceList: Boolean(replaceMode) });
    renderAll();

    el.pasteModalTextarea.value = '';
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

    el.finishTripCountLine.textContent = checked.length + (checked.length === 1 ? ' item checked off' : ' items checked off');
    el.finishTripSpendLine.textContent = 'Est. cart total: ' + formatMoney(spend);
    el.finishTripDateInput.value = Habits.todayIso();
    openModal(el.finishTripModal);
  }

  function confirmFinishTrip() {
    const checked = state.active_list.filter(function (it) { return Boolean(it.is_checked_off); });
    if (checked.length === 0) {
      closeModal(el.finishTripModal);
      return;
    }

    const snap = captureUndoSnapshot();
    const tripDate = Habits.isValidIsoDate(el.finishTripDateInput.value)
      ? el.finishTripDateInput.value
      : Habits.todayIso();

    const purchasedEntries = checked.map(function (it) {
      return {
        sku_key: it.sku_key || makeSkuKeyFromName(it.display_name),
        display_name: it.display_name,
        section: it.section,
        price: it.est_price,
        is_pinned_routine: it.list_category === 'routine_staple' ? undefined : undefined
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

    // Remove checked items from active_list & record deletions for sync tombstones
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
  // 11. POINTER EVENTS DRAG-AND-DROP FOR LAYOUT VIEW
  // ---------------------------------------------------------------------------

  function bindLayoutDragEvents() {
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

      let hoverIdx = layoutDragState.fromIndex;
      for (let i = 0; i < layoutDragState.rects.length; i++) {
        const rect = layoutDragState.rects[i];
        const midY = rect.top + rect.height / 2;
        if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
          hoverIdx = i;
          break;
        }
        if (i === 0 && e.clientY < midY) {
          hoverIdx = 0;
          break;
        }
        if (i === layoutDragState.rects.length - 1 && e.clientY > midY) {
          hoverIdx = i;
          break;
        }
      }

      if (hoverIdx !== layoutDragState.targetIndex) {
        layoutDragState.targetIndex = hoverIdx;
        for (let i = 0; i < layoutDragState.rows.length; i++) {
          layoutDragState.rows[i].classList.toggle('is-drop-target', i === hoverIdx && i !== layoutDragState.fromIndex);
        }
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
      }
    }

    el.layoutZoneList.addEventListener('pointerup', finishLayoutDrag);
    el.layoutZoneList.addEventListener('pointercancel', finishLayoutDrag);
  }

  // ---------------------------------------------------------------------------
  // 12. EVENT BINDING
  // ---------------------------------------------------------------------------

  function bindEvents() {
    // 4-tab navigation
    el.mainTabBar.addEventListener('click', function (e) {
      const btn = e.target.closest('.nav-tab-btn');
      if (!btn) return;
      setActiveView(btn.getAttribute('data-view'));
    });

    // Header actions
    el.syncStatusBtn.addEventListener('click', function () { openModal(el.syncModal); });
    el.shopHudSyncBtn.addEventListener('click', function () { openModal(el.syncModal); });
    el.openScannerBtn.addEventListener('click', function () { openScannerModal('receipt'); });

    // Toast action button (Undo / Reload)
    el.toastActionBtn.addEventListener('click', function () {
      const fn = toastActionHandler;
      hideToast();
      if (typeof fn === 'function') fn();
    });

    // --- VIEW 1: Smart Search & Autocomplete ---
    el.smartSearchInput.addEventListener('input', function () {
      const val = el.smartSearchInput.value;
      el.smartSearchClearBtn.classList.toggle('hidden', !val);
      renderAutocomplete(val, el.autocompleteList, el.smartSearchInput);
    });

    el.smartSearchClearBtn.addEventListener('click', function () {
      el.smartSearchInput.value = '';
      el.smartSearchClearBtn.classList.add('hidden');
      closeAutocomplete(el.autocompleteList, el.smartSearchInput);
      el.smartSearchInput.focus();
    });

    el.smartSearchForm.addEventListener('submit', function (e) {
      e.preventDefault();
      if (addFreeTextSingleItem(el.smartSearchInput.value, 'draft')) {
        el.smartSearchInput.value = '';
        el.smartSearchClearBtn.classList.add('hidden');
        closeAutocomplete(el.autocompleteList, el.smartSearchInput);
      }
    });

    el.autocompleteList.addEventListener('click', function (e) {
      const row = e.target.closest('.ac-row');
      if (!row) return;
      const idx = Number(row.getAttribute('data-ac-idx'));
      const list = el.autocompleteList._suggestions || [];
      if (list[idx]) {
        addAutocompleteSuggestion(list[idx]);
        el.smartSearchInput.value = '';
        el.smartSearchClearBtn.classList.add('hidden');
        closeAutocomplete(el.autocompleteList, el.smartSearchInput);
        el.smartSearchInput.focus();
      }
    });

    // Close autocomplete when tapping outside
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.search-field-wrap')) {
        closeAutocomplete(el.autocompleteList, el.smartSearchInput);
        closeAutocomplete(el.shopAutocompleteList, el.shopQuickAddInput);
      }
    });

    // Action strip & Welcome buttons
    el.actionScanReceiptBtn.addEventListener('click', function () { openScannerModal('receipt'); });
    el.actionScanBarcodeBtn.addEventListener('click', function () { openScannerModal('barcode'); });
    el.actionPasteNotesBtn.addEventListener('click', function () {
      openModal(el.pasteModal);
      setTimeout(function () { el.pasteModalTextarea.focus(); }, 60);
    });

    el.welcomeScanReceiptBtn.addEventListener('click', function () { openScannerModal('receipt'); });
    el.welcomePasteNotesBtn.addEventListener('click', function () {
      openModal(el.pasteModal);
      setTimeout(function () { el.pasteModalTextarea.focus(); }, 60);
    });
    el.welcomeSeedStaplesBtn.addEventListener('click', seedStarterStaples);

    // Running Low Soon chips
    el.dueSoonChips.addEventListener('click', function (e) {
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

    // Draft list delegation (qty, pin, dismiss, section select)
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
    el.routineList.addEventListener('click', handleDraftContainerClick);
    el.adHocList.addEventListener('click', handleDraftContainerClick);

    el.adHocList.addEventListener('change', function (e) {
      const sel = e.target.closest('[data-section-select]');
      if (!sel) return;
      updateItemSection(sel.getAttribute('data-section-select'), sel.value);
    });

    el.clearAdHocBtn.addEventListener('click', function () {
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

    el.startShopLoopBtn.addEventListener('click', function () { setActiveView('shop'); });

    el.draftResetListBtn.addEventListener('click', function () {
      if (state.active_list.length === 0) return;
      const snap = captureUndoSnapshot();
      state.active_list = [];
      state.list_epoch = Sync ? Sync.bumpListEpoch() : Date.now();
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync({ replaceList: true });
      renderAll();
      showToast('Cleared active list', {
        label: 'Undo',
        onClick: function () { restoreUndoSnapshot(snap, 'Restored active list'); }
      }, 4200);
    });

    // --- VIEW 2: Shop Mode ---
    el.shopEmptyGoDraftBtn.addEventListener('click', function () { setActiveView('draft'); });

    el.dockAddBtn.addEventListener('click', function () {
      const opening = el.shopQuickAddWrap.classList.contains('hidden');
      el.shopQuickAddWrap.classList.toggle('hidden', !opening);
      el.dockAddBtn.classList.toggle('is-active', opening);
      if (opening) {
        el.shopQuickAddInput.focus();
      } else {
        closeAutocomplete(el.shopAutocompleteList, el.shopQuickAddInput);
      }
    });

    el.dockHideDoneBtn.addEventListener('click', function () {
      state.hideDoneInShop = !state.hideDoneInShop;
      persistState();
      renderActiveView();
    });

    el.dockFinishTripBtn.addEventListener('click', openFinishTripModal);
    el.dockDraftBtn.addEventListener('click', function () { setActiveView('draft'); });

    el.shopQuickAddInput.addEventListener('input', function () {
      renderAutocomplete(el.shopQuickAddInput.value, el.shopAutocompleteList, el.shopQuickAddInput);
    });

    el.shopQuickAddForm.addEventListener('submit', function (e) {
      e.preventDefault();
      if (addFreeTextSingleItem(el.shopQuickAddInput.value, 'shop')) {
        el.shopQuickAddInput.value = '';
        closeAutocomplete(el.shopAutocompleteList, el.shopQuickAddInput);
      }
    });

    el.shopAutocompleteList.addEventListener('click', function (e) {
      const row = e.target.closest('.ac-row');
      if (!row) return;
      const idx = Number(row.getAttribute('data-ac-idx'));
      const list = el.shopAutocompleteList._suggestions || [];
      if (list[idx]) {
        addAutocompleteSuggestion(list[idx]);
        el.shopQuickAddInput.value = '';
        closeAutocomplete(el.shopAutocompleteList, el.shopQuickAddInput);
      }
    });

    el.shopStopsContainer.addEventListener('click', function (e) {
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

    el.shopStopsContainer.addEventListener('keydown', function (e) {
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

    // --- VIEW 3: Layout Reordering ---
    el.layoutZoneList.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-move-index]');
      if (!btn || btn.disabled) return;
      const idx = Number(btn.getAttribute('data-move-index'));
      const dir = Number(btn.getAttribute('data-move-dir'));
      moveLayoutSection(idx, idx + dir);
    });
    el.resetLayoutOrderBtn.addEventListener('click', resetLayoutOrder);
    bindLayoutDragEvents();

    // --- VIEW 4: SKU Catalog ---
    el.catalogAddViaScanBtn.addEventListener('click', function () { openScannerModal('receipt'); });
    el.catalogEmptyScanBtn.addEventListener('click', function () { openScannerModal('receipt'); });
    el.catalogEmptySeedBtn.addEventListener('click', seedStarterStaples);

    el.catalogSearchInput.addEventListener('input', function () {
      state.catalogQuery = el.catalogSearchInput.value;
      renderCatalogView();
    });

    el.catalogFilterBar.addEventListener('click', function (e) {
      const pill = e.target.closest('.filter-pill');
      if (!pill) return;
      state.catalogFilter = pill.getAttribute('data-filter') || 'all';
      persistState();
      renderCatalogView();
    });

    el.catalogList.addEventListener('click', function (e) {
      const pinBtn = e.target.closest('[data-cat-pin]');
      if (pinBtn) {
        const key = pinBtn.getAttribute('data-cat-pin');
        const res = Habits.togglePinRoutine(state.sku_catalog, key);
        state.sku_catalog = res.skuCatalog;
        recomputeCatalogRatios();
        if (res.isPinned) {
          refreshWeeklyDraft();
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
        addOrIncrementActiveItem({
          sku_key: sku.sku_key,
          display_name: sku.display_name,
          section: sku.section,
          list_category: sku.is_pinned_routine ? 'routine_staple' : 'ad_hoc',
          est_price: sku.last_price
        });
        refreshWeeklyDraft({ skipAutoAdd: true });
        saveAndSync();
        renderAll();
        showToast('Added "' + sku.display_name + '" to Draft');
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

    el.catalogList.addEventListener('change', function (e) {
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
    el.closeScannerModalBtn.addEventListener('click', function () { closeModal(el.scannerModal); });
    el.scannerModal.addEventListener('click', function (e) {
      if (e.target === el.scannerModal) closeModal(el.scannerModal);
    });
    el.scannerTabReceipt.addEventListener('click', function () { setScannerMode('receipt'); });
    el.scannerTabBarcode.addEventListener('click', function () { setScannerMode('barcode'); });

    el.pasteReceiptClipboardBtn.addEventListener('click', async function () {
      try {
        if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.readText) {
          const text = await global.navigator.clipboard.readText();
          if (text && text.trim()) {
            el.receiptTextarea.value = text;
            showToast('📋 Pasted receipt text');
            return;
          }
        }
      } catch (e) {}
      el.receiptTextarea.focus();
      showToast('Long-press the box and tap Paste.');
    });

    el.receiptPhotoInput.addEventListener('change', function () {
      const file = el.receiptPhotoInput.files && el.receiptPhotoInput.files[0];
      el.receiptPhotoInput.value = '';
      if (!file) return;
      scanReceiptPhotoWithAI(file);
    });

    el.loadSampleReceiptBtn.addEventListener('click', function () {
      el.receiptTextarea.value = SAMPLE_SOUTHLAKE_RECEIPT;
      showToast('Sample Southlake receipt loaded — tap Parse Receipt →');
    });

    el.parseReceiptBtn.addEventListener('click', parseReceiptInputAndShowReview);

    el.receiptBackToInputBtn.addEventListener('click', function () {
      el.receiptResultsStep.classList.add('hidden');
      el.receiptInputStep.classList.remove('hidden');
    });

    el.receiptLearnList.addEventListener('input', function (e) {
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

    el.receiptLearnList.addEventListener('change', function (e) {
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

    el.saveReceiptBtn.addEventListener('click', saveParsedReceipt);

    // Barcode Tab events
    el.startCameraScanBtn.addEventListener('click', startBarcodeCamera);
    el.stopCameraScanBtn.addEventListener('click', stopBarcodeCamera);
    el.barcodePhotoInput.addEventListener('change', function () {
      const file = el.barcodePhotoInput.files && el.barcodePhotoInput.files[0];
      el.barcodePhotoInput.value = '';
      if (file) handleBarcodePhotoFile(file);
    });

    el.manualBarcodeForm.addEventListener('submit', function (e) {
      e.preventDefault();
      runBarcodeLookup(el.manualBarcodeInput.value);
    });

    el.barcodeResultWrap.addEventListener('click', function (e) {
      if (!lastBarcodeLookup) return;
      if (e.target.id === 'barcodeAddDraftBtn' && lastBarcodeLookup.sku) {
        const sku = lastBarcodeLookup.sku;
        addOrIncrementActiveItem({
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
        showToast('Added "' + sku.display_name + '" to Draft');
      } else if (e.target.id === 'barcodeLogBuyBtn' && lastBarcodeLookup.sku) {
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

    el.barcodeResultWrap.addEventListener('submit', function (e) {
      if (e.target.id !== 'barcodeLearnForm' || !lastBarcodeLookup) return;
      e.preventDefault();
      const nameVal = String((document.getElementById('bcLearnName') || {}).value || '').trim();
      if (!nameVal) {
        showToast('Enter a product name.');
        return;
      }
      const priceRaw = String((document.getElementById('bcLearnPrice') || {}).value || '').trim();
      const priceVal = priceRaw && Number.isFinite(Number(priceRaw)) ? Number(Number(priceRaw).toFixed(2)) : null;
      const sectionVal = Layout.getSectionMeta((document.getElementById('bcLearnSection') || {}).value).id;
      const brandVal = Boolean((document.getElementById('bcLearnBrand') || {}).checked);
      const pinVal = Boolean((document.getElementById('bcLearnPin') || {}).checked);

      const now = Date.now();
      const newSku = {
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
      state.sku_catalog.push(newSku);
      addOrIncrementActiveItem({
        sku_key: newSku.sku_key,
        display_name: newSku.display_name,
        section: newSku.section,
        list_category: pinVal ? 'routine_staple' : 'ad_hoc',
        est_price: priceVal
      });

      recomputeCatalogRatios();
      refreshWeeklyDraft({ skipAutoAdd: true });
      saveAndSync();
      renderAll();
      el.manualBarcodeInput.value = '';
      el.barcodeResultWrap.classList.add('hidden');
      closeModal(el.scannerModal);
      showToast('📷 Learned "' + newSku.display_name + '" & added to Draft!');
    });

    // --- MODAL 2: Paste Apple Notes ---
    el.closePasteModalBtn.addEventListener('click', function () { closeModal(el.pasteModal); });
    el.pasteModal.addEventListener('click', function (e) {
      if (e.target === el.pasteModal) closeModal(el.pasteModal);
    });
    el.pasteModalClipboardBtn.addEventListener('click', async function () {
      try {
        if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.readText) {
          const text = await global.navigator.clipboard.readText();
          if (text && text.trim()) {
            el.pasteModalTextarea.value = text;
            showToast('📋 Pasted from clipboard');
            return;
          }
        }
      } catch (e) {}
      el.pasteModalTextarea.focus();
      showToast('Long-press the text area and tap Paste.');
    });
    el.pasteModalFileInput.addEventListener('change', function () {
      const file = el.pasteModalFileInput.files && el.pasteModalFileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = function () {
        el.pasteModalTextarea.value = String(reader.result || '');
        showToast('Loaded ' + file.name);
      };
      reader.readAsText(file);
    });
    el.pasteModalAppendBtn.addEventListener('click', function () { importNotesList(false); });
    el.pasteModalReplaceBtn.addEventListener('click', function () { importNotesList(true); });

    // --- MODAL 3: Finish Trip ---
    el.closeFinishTripBtn.addEventListener('click', function () { closeModal(el.finishTripModal); });
    el.cancelFinishTripBtn.addEventListener('click', function () { closeModal(el.finishTripModal); });
    el.finishTripModal.addEventListener('click', function (e) {
      if (e.target === el.finishTripModal) closeModal(el.finishTripModal);
    });
    el.confirmFinishTripBtn.addEventListener('click', confirmFinishTrip);

    // --- MODAL 4: Family Sync Sheet ---
    el.closeSyncModalBtn.addEventListener('click', function () { closeModal(el.syncModal); });
    el.syncModal.addEventListener('click', function (e) {
      if (e.target === el.syncModal) closeModal(el.syncModal);
    });

    el.syncConnectForm.addEventListener('submit', function (e) {
      e.preventDefault();
      const key = String(el.syncKeyInput.value || '').trim();
      const label = String(el.syncNameUnpairedInput.value || '').trim();
      const res = Sync.setPairKey(key, label || undefined);
      if (!res.ok) {
        showToast('Sync key must be at least 6 characters with no spaces.');
        return;
      }
      el.syncKeyInput.value = '';
      showToast('🔗 Phone paired — syncing with household...');
    });

    el.sendPairLinkBtn.addEventListener('click', async function () {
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
      } catch (e) {}
      try {
        if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
          await global.navigator.clipboard.writeText(url);
          showToast('📱 Pair link copied — paste in iMessage to spouse!');
          return;
        }
      } catch (e) {}
      showToast('Pair link ready.');
    });

    el.syncNowBtn.addEventListener('click', function () {
      Sync.pull(getSyncPayload());
      showToast('↻ Syncing now...');
    });

    el.syncNameEditForm.addEventListener('submit', function (e) {
      e.preventDefault();
      const label = Sync.setDeviceLabel(el.syncNamePairedInput.value);
      showToast('Saved device name: ' + label);
    });

    el.unpairPhoneBtn.addEventListener('click', function () {
      Sync.unpair();
      showToast('Unpaired this phone. Local data stays safe on device.');
    });

    el.copySortedChecklistBtn.addEventListener('click', copySortedChecklist);

    // Escape closes active modal
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!el.scannerModal.classList.contains('hidden')) closeModal(el.scannerModal);
      else if (!el.pasteModal.classList.contains('hidden')) closeModal(el.pasteModal);
      else if (!el.finishTripModal.classList.contains('hidden')) closeModal(el.finishTripModal);
      else if (!el.syncModal.classList.contains('hidden')) closeModal(el.syncModal);
    });

    // Re-acquire Wake Lock when returning to Shop Mode tab
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && state.activeView === 'shop') {
        requestWakeLock();
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 13. SERVICE WORKER REGISTRATION (SKIP_WAITING UPDATE TOAST)
  // ---------------------------------------------------------------------------

  function registerServiceWorker() {
    if (!global.navigator || !('serviceWorker' in global.navigator)) return;
    global.navigator.serviceWorker.register('./sw.js').then(function (reg) {
      function promptReload(worker) {
        showToast('New AisleLooper update ready', {
          label: 'Reload',
          onClick: function () {
            worker.postMessage({ type: 'SKIP_WAITING' });
          }
        }, 0);
      }

      if (reg.waiting) {
        promptReload(reg.waiting);
      }
      reg.addEventListener('updatefound', function () {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', function () {
          if (installing.state === 'installed' && global.navigator.serviceWorker.controller) {
            promptReload(installing);
          }
        });
      });

      let refreshing = false;
      global.navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (refreshing) return;
        refreshing = true;
        global.location.reload();
      });
    }).catch(function () {});
  }

  // ---------------------------------------------------------------------------
  // 14. BOOTSTRAP
  // ---------------------------------------------------------------------------

  function init() {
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
    registerServiceWorker();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
