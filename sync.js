// =============================================================================
// AisleLooper (aislelooper.com) — Offline-First Household Live Sync Engine (v2)
// Classic browser script attaching `window.ClubShopper.Sync`
// Preserves backwards-compatible pairing keys `'aislelooper_sync_key'` &
// `'aislelooper_device_label'` while syncing the full v2 Costco Smart Assistant
// schema (`household`, `sku_catalog`, `active_list`, `trip_dates`,
// `dismissed_routine`, tombstones, and `list_epoch`).
// =============================================================================

(function (global) {
  'use strict';

  const CS = (global.ClubShopper = global.ClubShopper || {});

  // ---------------------------------------------------------------------------
  // 1. CONSTANTS & STORAGE KEYS
  // ---------------------------------------------------------------------------

  const SYNC_STORAGE_KEYS = {
    PAIR_KEY: 'aislelooper_sync_key',
    DEVICE_LABEL: 'aislelooper_device_label',
    META: 'aislelooper_sync_meta_v2'
  };

  const DEFAULT_ENDPOINT = '/api/sync';
  const DEFAULT_DEBOUNCE_MS = 700;
  const DEFAULT_POLL_INTERVAL_MS = 12000;
  const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

  const MAX_ACTIVE_ITEMS = 500;
  const MAX_SKUS = 1500;
  const MAX_TRIP_DATES = 500;
  const MAX_DISMISSED = 1000;

  const DEFAULT_SECTION_ORDER = [
    'wine_beer',
    'dry_produce',
    'produce_cooler',
    'bakery',
    'meat_deli',
    'open_fridge',
    'dairy_cooler',
    'frozen',
    'pantry',
    'snacks_beverages',
    'household',
    'pharmacy_other'
  ];

  const VALID_SECTION_SET = new Set(DEFAULT_SECTION_ORDER);

  // ---------------------------------------------------------------------------
  // 2. SAFE STORAGE & PRIMITIVE UTILITIES
  // ---------------------------------------------------------------------------

  function getStorage() {
    try {
      if (global.localStorage) return global.localStorage;
    } catch (e) {}
    return null;
  }

  function lsGet(key) {
    const st = getStorage();
    if (!st) return null;
    try {
      return st.getItem(key);
    } catch (e) {
      return null;
    }
  }

  function lsSet(key, value) {
    const st = getStorage();
    if (!st) return false;
    try {
      st.setItem(key, String(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function lsRemove(key) {
    const st = getStorage();
    if (!st) return false;
    try {
      st.removeItem(key);
      return true;
    } catch (e) {
      return false;
    }
  }

  function isPlainObject(v) {
    return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  }

  function deepClone(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }

  function toTimestamp(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }

  function parseNullablePrice(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 99999.99 ? Number(n.toFixed(2)) : null;
  }

  function isOnline() {
    try {
      if (global.navigator && typeof global.navigator.onLine === 'boolean') {
        return global.navigator.onLine;
      }
    } catch (e) {}
    return true;
  }

  function isPageVisible() {
    try {
      if (global.document && typeof global.document.visibilityState === 'string') {
        return global.document.visibilityState === 'visible';
      }
    } catch (e) {}
    return true;
  }

  function validateToken(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (trimmed.length < 6 || trimmed.length > 256) return null;
    if (/[\s#&\u0000-\u001f\u007f]/.test(trimmed)) return null;
    return trimmed;
  }

  function sanitizeLabel(raw) {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
  }

  // ---------------------------------------------------------------------------
  // 3. v2 STATE SANITIZATION & DETERMINISTIC CONFLICT-FREE MERGE
  //    (Mirrors functions/api/sync.js 100%)
  // ---------------------------------------------------------------------------

  function isValidIsoDate(str) {
    if (typeof str !== 'string') return false;
    const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return false;
    const y = parseInt(m[1], 10);
    const mo = parseInt(m[2], 10);
    const d = parseInt(m[3], 10);
    if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, mo - 1, d));
    return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === mo && dt.getUTCDate() === d;
  }

  function daysBetweenIso(dateA, dateB) {
    const a = dateA.split('-');
    const b = dateB.split('-');
    const msA = Date.UTC(parseInt(a[0], 10), parseInt(a[1], 10) - 1, parseInt(a[2], 10));
    const msB = Date.UTC(parseInt(b[0], 10), parseInt(b[1], 10) - 1, parseInt(b[2], 10));
    return Math.round((msB - msA) / 86400000);
  }

  function sanitizeDateArray(rawArr, maxLen) {
    if (!Array.isArray(rawArr)) return [];
    const set = new Set();
    for (let i = 0; i < rawArr.length; i++) {
      const val = typeof rawArr[i] === 'string' ? rawArr[i].trim() : '';
      if (isValidIsoDate(val)) set.add(val);
    }
    const sorted = Array.from(set).sort();
    if (maxLen && sorted.length > maxLen) {
      return sorted.slice(sorted.length - maxLen);
    }
    return sorted;
  }

  function computeSkuCadence(sortedDates) {
    if (!sortedDates || sortedDates.length === 0) {
      return { last_purchased: null, avg_interval_days: null };
    }
    const lastPurchased = sortedDates[sortedDates.length - 1];
    if (sortedDates.length < 2) {
      return { last_purchased: lastPurchased, avg_interval_days: null };
    }
    let totalGap = 0;
    for (let i = 1; i < sortedDates.length; i++) {
      const gap = daysBetweenIso(sortedDates[i - 1], sortedDates[i]);
      totalGap += Math.max(0, gap);
    }
    const avg = totalGap / (sortedDates.length - 1);
    const rounded = Math.max(1, Math.round(avg * 10) / 10);
    return { last_purchased: lastPurchased, avg_interval_days: rounded };
  }

  function normalizeSectionOrder(rawOrder) {
    const out = [];
    const seen = new Set();
    if (Array.isArray(rawOrder)) {
      for (let i = 0; i < rawOrder.length; i++) {
        const id = typeof rawOrder[i] === 'string' ? rawOrder[i].trim() : '';
        if (VALID_SECTION_SET.has(id) && !seen.has(id)) {
          seen.add(id);
          out.push(id);
        }
      }
    }
    for (let i = 0; i < DEFAULT_SECTION_ORDER.length; i++) {
      const id = DEFAULT_SECTION_ORDER[i];
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  function sanitizeSection(raw) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (VALID_SECTION_SET.has(trimmed)) return trimmed;
    }
    return 'pantry';
  }

  const SECTION_COORD_BOUNDS = { minX: 4, maxX: 96, minY: 6, maxY: 88 };

  function clampCoord(val, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return null;
    const clamped = Math.max(min, Math.min(max, n));
    return Math.round(clamped * 10) / 10;
  }

  function sanitizeSectionCoords(raw) {
    if (!isPlainObject(raw)) return null;
    const out = {};
    let count = 0;
    for (let i = 0; i < DEFAULT_SECTION_ORDER.length; i++) {
      const id = DEFAULT_SECTION_ORDER[i];
      const pt = raw[id];
      if (!isPlainObject(pt)) continue;
      const x = clampCoord(pt.x, SECTION_COORD_BOUNDS.minX, SECTION_COORD_BOUNDS.maxX);
      const y = clampCoord(pt.y, SECTION_COORD_BOUNDS.minY, SECTION_COORD_BOUNDS.maxY);
      if (x !== null && y !== null) {
        out[id] = { x: x, y: y };
        count++;
      }
    }
    return count > 0 ? out : null;
  }

  function sanitizeHousehold(raw) {
    const src = isPlainObject(raw) ? raw : {};
    const sectionCoords = sanitizeSectionCoords(src.section_coords);
    return {
      household_id: typeof src.household_id === 'string' && src.household_id.trim()
        ? src.household_id.trim().slice(0, 64)
        : 'southlake_home',
      default_warehouse: typeof src.default_warehouse === 'string' && src.default_warehouse.trim()
        ? src.default_warehouse.trim().slice(0, 64)
        : 'Southlake_TX',
      warehouse_label: typeof src.warehouse_label === 'string' && src.warehouse_label.trim()
        ? src.warehouse_label.trim().slice(0, 80)
        : 'Costco Southlake (#669)',
      section_order: normalizeSectionOrder(src.section_order),
      section_order_updated_at: toTimestamp(src.section_order_updated_at),
      section_coords: sectionCoords,
      section_coords_updated_at: toTimestamp(src.section_coords_updated_at)
    };
  }

  function sanitizeSku(raw) {
    if (!isPlainObject(raw)) return null;
    const skuKey = typeof raw.sku_key === 'string' ? raw.sku_key.trim().slice(0, 100) : '';
    const displayName = typeof raw.display_name === 'string' ? raw.display_name.trim().slice(0, 200) : '';
    if (!skuKey || !displayName) return null;

    const rawDates = Array.isArray(raw.purchase_history_dates) ? raw.purchase_history_dates.slice() : [];
    if (typeof raw.last_purchased === 'string' && isValidIsoDate(raw.last_purchased.trim())) {
      rawDates.push(raw.last_purchased.trim());
    }
    const dates = sanitizeDateArray(rawDates, 200);
    const cadence = computeSkuCadence(dates);

    const barcode = typeof raw.barcode === 'string' && raw.barcode.trim()
      ? raw.barcode.trim().slice(0, 64)
      : null;

    return {
      sku_key: skuKey,
      barcode: barcode,
      display_name: displayName,
      brand_specific: Boolean(raw.brand_specific),
      section: sanitizeSection(raw.section),
      is_pinned_routine: Boolean(raw.is_pinned_routine),
      purchase_history_dates: dates,
      avg_interval_days: cadence.avg_interval_days,
      last_purchased: cadence.last_purchased,
      last_price: parseNullablePrice(raw.last_price),
      updatedAt: toTimestamp(raw.updatedAt)
    };
  }

  function sanitizeActiveItem(raw) {
    if (!isPlainObject(raw)) return null;
    const itemId = typeof raw.item_id === 'string' ? raw.item_id.trim().slice(0, 100) : '';
    const displayName = typeof raw.display_name === 'string' ? raw.display_name.trim().slice(0, 200) : '';
    if (!itemId || !displayName) return null;

    const qtyRaw = Number(raw.qty);
    const qty = Number.isFinite(qtyRaw) ? Math.max(1, Math.min(99, Math.round(qtyRaw))) : 1;

    const skuKey = typeof raw.sku_key === 'string' && raw.sku_key.trim()
      ? raw.sku_key.trim().slice(0, 100)
      : null;

    return {
      item_id: itemId,
      sku_key: skuKey,
      display_name: displayName,
      note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 300) : '',
      qty: qty,
      section: sanitizeSection(raw.section),
      list_category: raw.list_category === 'routine_staple' ? 'routine_staple' : 'ad_hoc',
      is_checked_off: Boolean(raw.is_checked_off),
      est_price: parseNullablePrice(raw.est_price),
      updatedAt: toTimestamp(raw.updatedAt)
    };
  }

  function sanitizeDismissedRoutine(raw) {
    const out = {};
    if (!isPlainObject(raw)) return out;
    const keys = Object.keys(raw);
    let count = 0;
    for (let i = 0; i < keys.length && count < MAX_DISMISSED; i++) {
      const k = String(keys[i] || '').trim().slice(0, 100);
      const val = typeof raw[keys[i]] === 'string' ? raw[keys[i]].trim() : '';
      if (k && isValidIsoDate(val)) {
        out[k] = val;
        count++;
      }
    }
    return out;
  }

  function sanitizeDismissedUpdatedAt(raw, dismissedRoutine) {
    const out = {};
    if (!isPlainObject(raw) || !isPlainObject(dismissedRoutine)) return out;
    const keys = Object.keys(dismissedRoutine);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const ts = toTimestamp(raw[k]);
      if (ts > 0) out[k] = ts;
    }
    return out;
  }

  function sanitizeTombstoneMap(raw, pruneCutoff) {
    const out = {};
    if (!isPlainObject(raw)) return out;
    const keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i++) {
      const k = String(keys[i] || '').trim().slice(0, 100);
      const ts = toTimestamp(raw[keys[i]]);
      if (k && ts > 0 && ts >= pruneCutoff) {
        out[k] = ts;
      }
    }
    return out;
  }

  function sanitizeTimestampMap(raw) {
    const out = {};
    if (!isPlainObject(raw)) return out;
    const keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i++) {
      const ts = toTimestamp(raw[keys[i]]);
      if (ts > 0) out[keys[i]] = ts;
    }
    return out;
  }

  function normalizeState(raw, opts) {
    const src = isPlainObject(raw) ? raw : {};
    const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
    const pruneCutoff = now - TOMBSTONE_TTL_MS;

    const household = sanitizeHousehold(src.household);

    const rawSkus = Array.isArray(src.sku_catalog) ? src.sku_catalog : [];
    const skuCatalog = [];
    const seenSkuKeys = new Set();
    for (let i = 0; i < rawSkus.length && skuCatalog.length < MAX_SKUS; i++) {
      const clean = sanitizeSku(rawSkus[i]);
      if (clean && !seenSkuKeys.has(clean.sku_key)) {
        seenSkuKeys.add(clean.sku_key);
        skuCatalog.push(clean);
      }
    }

    const rawActive = Array.isArray(src.active_list) ? src.active_list : [];
    const activeList = [];
    const seenItemIds = new Set();
    for (let i = 0; i < rawActive.length && activeList.length < MAX_ACTIVE_ITEMS; i++) {
      const clean = sanitizeActiveItem(rawActive[i]);
      if (clean && !seenItemIds.has(clean.item_id)) {
        seenItemIds.add(clean.item_id);
        activeList.push(clean);
      }
    }

    const tripDates = sanitizeDateArray(src.trip_dates, MAX_TRIP_DATES);
    const dismissedRoutine = sanitizeDismissedRoutine(src.dismissed_routine);
    const dismissedRoutineUpdatedAt = sanitizeDismissedUpdatedAt(src.dismissed_routine_updated_at, dismissedRoutine);
    const dismissedRoutineClearedAt = sanitizeTombstoneMap(src.dismissed_routine_cleared_at, pruneCutoff);
    const deletedItemIds = sanitizeTombstoneMap(src.deleted_item_ids, pruneCutoff);
    const deletedSkuKeys = sanitizeTombstoneMap(src.deleted_sku_keys, pruneCutoff);
    const listEpoch = toTimestamp(src.list_epoch);

    return {
      household: household,
      sku_catalog: skuCatalog,
      active_list: activeList,
      trip_dates: tripDates,
      dismissed_routine: dismissedRoutine,
      dismissed_routine_updated_at: dismissedRoutineUpdatedAt,
      dismissed_routine_cleared_at: dismissedRoutineClearedAt,
      deleted_item_ids: deletedItemIds,
      deleted_sku_keys: deletedSkuKeys,
      list_epoch: listEpoch
    };
  }

  function mergeActiveListCandidates(leftItems, rightItems, mergedDeletedIds) {
    const leftById = new Map();
    const rightById = new Map();
    const orderedIds = [];
    const seen = new Set();

    for (let i = 0; i < leftItems.length; i++) {
      const it = leftItems[i];
      leftById.set(it.item_id, it);
      if (!seen.has(it.item_id)) {
        seen.add(it.item_id);
        orderedIds.push(it.item_id);
      }
    }
    for (let i = 0; i < rightItems.length; i++) {
      const it = rightItems[i];
      rightById.set(it.item_id, it);
      if (!seen.has(it.item_id)) {
        seen.add(it.item_id);
        orderedIds.push(it.item_id);
      }
    }

    const mergedItems = [];
    for (let i = 0; i < orderedIds.length && mergedItems.length < MAX_ACTIVE_ITEMS; i++) {
      const id = orderedIds[i];
      const itemL = leftById.get(id) || null;
      const itemR = rightById.get(id) || null;
      const delTs = toTimestamp(mergedDeletedIds[id]);

      let chosen;
      if (itemL && itemR) {
        const tsL = toTimestamp(itemL.updatedAt);
        const tsR = toTimestamp(itemR.updatedAt);
        if (tsL > tsR) {
          chosen = itemL;
        } else if (tsR > tsL) {
          chosen = itemR;
        } else if (itemL.is_checked_off !== itemR.is_checked_off) {
          chosen = itemL.is_checked_off ? itemL : itemR;
        } else {
          chosen = itemR;
        }
      } else {
        chosen = itemL || itemR;
      }

      const chosenTs = toTimestamp(chosen.updatedAt);
      if (delTs > 0 && delTs >= chosenTs) {
        continue;
      }
      if (delTs > 0 && chosenTs > delTs) {
        delete mergedDeletedIds[id];
      }
      mergedItems.push(deepClone(chosen));
    }

    return mergedItems;
  }

  /**
   * Deterministic conflict-free v2 state merge (pure function).
   * Matches functions/api/sync.js mergeStates() semantics 100%.
   */
  function mergeStates(localState, remoteState, opts) {
    const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
    const pruneCutoff = now - TOMBSTONE_TTL_MS;

    const L = normalizeState(localState, { now: now });
    const R = normalizeState(remoteState, { now: now });

    // 1. Household (independent LWW for section_order & section_coords)
    const hhTsL = toTimestamp(L.household.section_order_updated_at);
    const hhTsR = toTimestamp(R.household.section_order_updated_at);
    const orderWinner = hhTsL > hhTsR ? L.household : R.household;

    const coordsTsL = toTimestamp(L.household.section_coords_updated_at);
    const coordsTsR = toTimestamp(R.household.section_coords_updated_at);
    let mergedSectionCoords;
    let mergedSectionCoordsUpdatedAt;
    if (coordsTsL > coordsTsR) {
      mergedSectionCoords = L.household.section_coords ? deepClone(L.household.section_coords) : null;
      mergedSectionCoordsUpdatedAt = coordsTsL;
    } else if (coordsTsR > coordsTsL) {
      mergedSectionCoords = R.household.section_coords ? deepClone(R.household.section_coords) : null;
      mergedSectionCoordsUpdatedAt = coordsTsR;
    } else {
      const chosenCoords = R.household.section_coords || L.household.section_coords || null;
      mergedSectionCoords = chosenCoords ? deepClone(chosenCoords) : null;
      mergedSectionCoordsUpdatedAt = coordsTsR;
    }

    const mergedHousehold = {
      household_id: orderWinner.household_id,
      default_warehouse: orderWinner.default_warehouse,
      warehouse_label: orderWinner.warehouse_label,
      section_order: orderWinner.section_order.slice(),
      section_order_updated_at: orderWinner.section_order_updated_at,
      section_coords: mergedSectionCoords,
      section_coords_updated_at: mergedSectionCoordsUpdatedAt
    };

    // 2. sku_catalog merged by sku_key + purchase_history_dates union + tombstones
    const mergedDeletedSkuKeys = {};
    const delSkuKeySet = new Set([
      ...Object.keys(L.deleted_sku_keys),
      ...Object.keys(R.deleted_sku_keys)
    ]);
    delSkuKeySet.forEach(function (k) {
      const ts = Math.max(toTimestamp(L.deleted_sku_keys[k]), toTimestamp(R.deleted_sku_keys[k]));
      if (ts > 0 && ts >= pruneCutoff) {
        mergedDeletedSkuKeys[k] = ts;
      }
    });

    const skuLMap = new Map();
    const skuRMap = new Map();
    const orderedSkuKeys = [];
    const seenSkuKeys = new Set();

    for (let i = 0; i < L.sku_catalog.length; i++) {
      const s = L.sku_catalog[i];
      skuLMap.set(s.sku_key, s);
      if (!seenSkuKeys.has(s.sku_key)) {
        seenSkuKeys.add(s.sku_key);
        orderedSkuKeys.push(s.sku_key);
      }
    }
    for (let i = 0; i < R.sku_catalog.length; i++) {
      const s = R.sku_catalog[i];
      skuRMap.set(s.sku_key, s);
      if (!seenSkuKeys.has(s.sku_key)) {
        seenSkuKeys.add(s.sku_key);
        orderedSkuKeys.push(s.sku_key);
      }
    }

    const mergedSkuCatalog = [];
    for (let i = 0; i < orderedSkuKeys.length && mergedSkuCatalog.length < MAX_SKUS; i++) {
      const key = orderedSkuKeys[i];
      const skuL = skuLMap.get(key) || null;
      const skuR = skuRMap.get(key) || null;
      const delTs = toTimestamp(mergedDeletedSkuKeys[key]);

      let mergedSku;
      if (skuL && skuR) {
        const tsL = toTimestamp(skuL.updatedAt);
        const tsR = toTimestamp(skuR.updatedAt);
        const winner = tsL > tsR ? skuL : skuR;
        const loser = winner === skuL ? skuR : skuL;

        const mergedDates = sanitizeDateArray(
          skuL.purchase_history_dates.concat(skuR.purchase_history_dates),
          200
        );
        const cadence = computeSkuCadence(mergedDates);

        mergedSku = {
          sku_key: key,
          barcode: winner.barcode !== null ? winner.barcode : (tsL === tsR ? loser.barcode : null),
          display_name: winner.display_name,
          brand_specific: Boolean(winner.brand_specific),
          section: winner.section,
          is_pinned_routine: Boolean(winner.is_pinned_routine),
          purchase_history_dates: mergedDates,
          avg_interval_days: cadence.avg_interval_days,
          last_purchased: cadence.last_purchased,
          last_price: winner.last_price !== null ? winner.last_price : (tsL === tsR ? loser.last_price : null),
          updatedAt: Math.max(tsL, tsR)
        };
      } else {
        const single = skuL || skuR;
        const cadence = computeSkuCadence(single.purchase_history_dates);
        mergedSku = Object.assign({}, deepClone(single), {
          avg_interval_days: cadence.avg_interval_days,
          last_purchased: cadence.last_purchased
        });
      }

      if (delTs > 0 && delTs >= mergedSku.updatedAt) {
        continue;
      }
      if (delTs > 0 && mergedSku.updatedAt > delTs) {
        delete mergedDeletedSkuKeys[key];
      }
      mergedSkuCatalog.push(mergedSku);
    }

    // 3. active_list honoring list_epoch + post-epoch edits + tombstones
    let listEpoch;
    let mergedActiveList = [];
    const mergedDeletedItemIds = {};

    if (L.list_epoch !== R.list_epoch) {
      const winner = L.list_epoch > R.list_epoch ? L : R;
      const loser = winner === L ? R : L;
      listEpoch = winner.list_epoch;

      Object.keys(winner.deleted_item_ids).forEach(function (id) {
        const ts = toTimestamp(winner.deleted_item_ids[id]);
        if (ts > 0 && ts >= pruneCutoff) mergedDeletedItemIds[id] = ts;
      });
      Object.keys(loser.deleted_item_ids).forEach(function (id) {
        const ts = toTimestamp(loser.deleted_item_ids[id]);
        if (ts > listEpoch && ts >= pruneCutoff) {
          mergedDeletedItemIds[id] = Math.max(toTimestamp(mergedDeletedItemIds[id]), ts);
        }
      });

      const loserPostEpochItems = loser.active_list.filter(function (it) {
        return toTimestamp(it.updatedAt) > listEpoch;
      });

      const leftCandidates = winner === L ? L.active_list : loserPostEpochItems;
      const rightCandidates = winner === R ? R.active_list : loserPostEpochItems;
      mergedActiveList = mergeActiveListCandidates(leftCandidates, rightCandidates, mergedDeletedItemIds);
    } else {
      listEpoch = L.list_epoch;

      const delItemKeySet = new Set([
        ...Object.keys(L.deleted_item_ids),
        ...Object.keys(R.deleted_item_ids)
      ]);
      delItemKeySet.forEach(function (id) {
        const ts = Math.max(toTimestamp(L.deleted_item_ids[id]), toTimestamp(R.deleted_item_ids[id]));
        if (ts > 0 && ts >= pruneCutoff) {
          mergedDeletedItemIds[id] = ts;
        }
      });

      mergedActiveList = mergeActiveListCandidates(L.active_list, R.active_list, mergedDeletedItemIds);
    }

    // 4. trip_dates (sorted unique union)
    const mergedTripDates = sanitizeDateArray(L.trip_dates.concat(R.trip_dates), MAX_TRIP_DATES);

    // 5. dismissed_routine (LWW with un-dismiss tombstones so cleared items never resurrect)
    const mergedDismissedClearedAt = {};
    const clearedKeySet = new Set([
      ...Object.keys(L.dismissed_routine_cleared_at),
      ...Object.keys(R.dismissed_routine_cleared_at)
    ]);
    clearedKeySet.forEach(function (k) {
      const ts = Math.max(
        toTimestamp(L.dismissed_routine_cleared_at[k]),
        toTimestamp(R.dismissed_routine_cleared_at[k])
      );
      if (ts > 0 && ts >= pruneCutoff) {
        mergedDismissedClearedAt[k] = ts;
      }
    });

    const mergedDismissedRoutine = {};
    const mergedDismissedUpdatedAt = {};
    const dismissedKeys = new Set([
      ...Object.keys(L.dismissed_routine),
      ...Object.keys(R.dismissed_routine)
    ]);
    let dismissedCount = 0;
    dismissedKeys.forEach(function (k) {
      if (dismissedCount >= MAX_DISMISSED) return;
      const dL = L.dismissed_routine[k] || '';
      const dR = R.dismissed_routine[k] || '';
      const tsL = toTimestamp(L.dismissed_routine_updated_at[k]);
      const tsR = toTimestamp(R.dismissed_routine_updated_at[k]);
      const effTs = Math.max(tsL, tsR);
      const clearTs = toTimestamp(mergedDismissedClearedAt[k]);

      if (clearTs > 0 && clearTs >= effTs) {
        return;
      }
      if (clearTs > 0 && effTs > clearTs) {
        delete mergedDismissedClearedAt[k];
      }

      let latest;
      if (tsL > tsR && dL) {
        latest = dL;
      } else if (tsR > tsL && dR) {
        latest = dR;
      } else {
        latest = dL > dR ? dL : dR;
      }

      if (isValidIsoDate(latest)) {
        mergedDismissedRoutine[k] = latest;
        if (effTs > 0) mergedDismissedUpdatedAt[k] = effTs;
        dismissedCount++;
      }
    });

    return {
      household: mergedHousehold,
      sku_catalog: mergedSkuCatalog,
      active_list: mergedActiveList,
      trip_dates: mergedTripDates,
      dismissed_routine: mergedDismissedRoutine,
      dismissed_routine_updated_at: mergedDismissedUpdatedAt,
      dismissed_routine_cleared_at: mergedDismissedClearedAt,
      deleted_item_ids: mergedDeletedItemIds,
      deleted_sku_keys: mergedDeletedSkuKeys,
      list_epoch: listEpoch
    };
  }

  // ---------------------------------------------------------------------------
  // 4. SEMANTIC DIFF & VISIBLE EQUALITY
  // ---------------------------------------------------------------------------

  function activeItemVisiblyEqual(a, b) {
    if (!a || !b) return false;
    return (
      a.item_id === b.item_id &&
      a.sku_key === b.sku_key &&
      a.display_name === b.display_name &&
      a.note === b.note &&
      a.qty === b.qty &&
      a.section === b.section &&
      a.list_category === b.list_category &&
      Boolean(a.is_checked_off) === Boolean(b.is_checked_off) &&
      a.est_price === b.est_price
    );
  }

  function skuVisiblyEqual(a, b) {
    if (!a || !b) return false;
    if (
      a.sku_key !== b.sku_key ||
      a.barcode !== b.barcode ||
      a.display_name !== b.display_name ||
      Boolean(a.brand_specific) !== Boolean(b.brand_specific) ||
      a.section !== b.section ||
      Boolean(a.is_pinned_routine) !== Boolean(b.is_pinned_routine) ||
      a.last_price !== b.last_price
    ) {
      return false;
    }
    const da = a.purchase_history_dates || [];
    const db = b.purchase_history_dates || [];
    if (da.length !== db.length) return false;
    for (let i = 0; i < da.length; i++) {
      if (da[i] !== db[i]) return false;
    }
    return true;
  }

  function sectionOrderEqual(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function sectionCoordsEqual(a, b) {
    if (a === b) return true;
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
      const k = keysA[i];
      if (!isPlainObject(b[k])) return false;
      if (a[k].x !== b[k].x || a[k].y !== b[k].y) return false;
    }
    return true;
  }

  function sectionCoordsSignature(coords) {
    if (!isPlainObject(coords)) return null;
    const out = [];
    for (let i = 0; i < DEFAULT_SECTION_ORDER.length; i++) {
      const id = DEFAULT_SECTION_ORDER[i];
      if (isPlainObject(coords[id])) {
        out.push([id, coords[id].x, coords[id].y]);
      }
    }
    return out.length > 0 ? out : null;
  }

  function sortedKeySignature(obj) {
    if (!isPlainObject(obj)) return '{}';
    const keys = Object.keys(obj).sort();
    const parts = [];
    for (let i = 0; i < keys.length; i++) {
      parts.push(JSON.stringify(keys[i]) + ':' + JSON.stringify(obj[keys[i]]));
    }
    return '{' + parts.join(',') + '}';
  }

  function stateVisibleSignature(state) {
    const s = normalizeState(state);
    const activeSig = s.active_list
      .map(function (it) {
        return [
          it.item_id,
          it.sku_key || '',
          it.display_name,
          it.note,
          it.qty,
          it.section,
          it.list_category,
          it.is_checked_off ? 1 : 0,
          it.est_price
        ];
      })
      .sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });

    const skuSig = s.sku_catalog
      .map(function (sk) {
        return [
          sk.sku_key,
          sk.barcode || '',
          sk.display_name,
          sk.brand_specific ? 1 : 0,
          sk.section,
          sk.is_pinned_routine ? 1 : 0,
          sk.purchase_history_dates.join(','),
          sk.last_price
        ];
      })
      .sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });

    return JSON.stringify({
      list_epoch: s.list_epoch,
      household: [
        s.household.household_id,
        s.household.default_warehouse,
        s.household.warehouse_label,
        s.household.section_order,
        sectionCoordsSignature(s.household.section_coords)
      ],
      sku_catalog: skuSig,
      active_list: activeSig,
      trip_dates: s.trip_dates,
      dismissed_routine: sortedKeySignature(s.dismissed_routine)
    });
  }

  function statesVisiblyEqual(a, b) {
    return stateVisibleSignature(a) === stateVisibleSignature(b);
  }

  // ---------------------------------------------------------------------------
  // 5. LIVE SYNC ENGINE INSTANCE
  // ---------------------------------------------------------------------------

  function createSyncEngine() {
    let endpoint = DEFAULT_ENDPOINT;
    let debounceMs = DEFAULT_DEBOUNCE_MS;
    let pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
    let fetchImpl = null;
    let getLocalStateFn = null;

    let statusListeners = [];
    let remoteUpdateListeners = [];

    let rev = 0;
    let lastSyncedAt = null;
    let lastUpdatedBy = null;
    let pendingChanges = false;
    let pendingState = null;
    let lastSnapshot = null;
    let syncStateStr = 'unpaired'; // 'unpaired' | 'synced' | 'syncing' | 'offline' | 'error'
    let lastError = null;
    let authRejected = false;

    let debounceTimer = null;
    let pollTimer = null;
    let pullInFlight = false;
    let pushInFlight = false;
    let pushGeneration = 0;
    let applyingRemote = false;
    let listenersBound = false;

    let trackedListEpoch = 0;
    let trackedDeletedItemIds = {};
    let trackedDeletedSkuKeys = {};
    let trackedDismissedUpdatedAt = {};
    let trackedDismissedClearedAt = {};

    function loadPersistedMeta() {
      const raw = lsGet(SYNC_STORAGE_KEYS.META);
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw);
        if (!isPlainObject(parsed)) return;
        if (Number.isInteger(parsed.rev) && parsed.rev >= 0) rev = parsed.rev;
        if (typeof parsed.lastSyncedAt === 'string') lastSyncedAt = parsed.lastSyncedAt;
        if (typeof parsed.lastUpdatedBy === 'string') lastUpdatedBy = parsed.lastUpdatedBy;
        if (typeof parsed.pendingChanges === 'boolean') pendingChanges = parsed.pendingChanges;
        if (isPlainObject(parsed.pendingState)) pendingState = normalizeState(parsed.pendingState);
        if (isPlainObject(parsed.lastSnapshot)) lastSnapshot = normalizeState(parsed.lastSnapshot);
        if (toTimestamp(parsed.trackedListEpoch) > 0) trackedListEpoch = toTimestamp(parsed.trackedListEpoch);
        if (isPlainObject(parsed.trackedDeletedItemIds)) trackedDeletedItemIds = sanitizeTimestampMap(parsed.trackedDeletedItemIds);
        if (isPlainObject(parsed.trackedDeletedSkuKeys)) trackedDeletedSkuKeys = sanitizeTimestampMap(parsed.trackedDeletedSkuKeys);
        if (isPlainObject(parsed.trackedDismissedUpdatedAt)) trackedDismissedUpdatedAt = sanitizeTimestampMap(parsed.trackedDismissedUpdatedAt);
        if (isPlainObject(parsed.trackedDismissedClearedAt)) trackedDismissedClearedAt = sanitizeTimestampMap(parsed.trackedDismissedClearedAt);
      } catch (e) {}
    }

    function persistMeta() {
      lsSet(SYNC_STORAGE_KEYS.META, JSON.stringify({
        rev: rev,
        lastSyncedAt: lastSyncedAt,
        lastUpdatedBy: lastUpdatedBy,
        pendingChanges: pendingChanges,
        pendingState: pendingChanges ? pendingState : null,
        lastSnapshot: lastSnapshot,
        trackedListEpoch: trackedListEpoch,
        trackedDeletedItemIds: trackedDeletedItemIds,
        trackedDeletedSkuKeys: trackedDeletedSkuKeys,
        trackedDismissedUpdatedAt: trackedDismissedUpdatedAt,
        trackedDismissedClearedAt: trackedDismissedClearedAt
      }));
    }

    function getPairKey() {
      return validateToken(lsGet(SYNC_STORAGE_KEYS.PAIR_KEY) || '');
    }

    function isPaired() {
      return Boolean(getPairKey());
    }

    function getDeviceLabel() {
      return sanitizeLabel(lsGet(SYNC_STORAGE_KEYS.DEVICE_LABEL) || '') || 'Phone';
    }

    function setDeviceLabel(label) {
      const clean = sanitizeLabel(label);
      if (clean) {
        lsSet(SYNC_STORAGE_KEYS.DEVICE_LABEL, clean);
      } else {
        lsRemove(SYNC_STORAGE_KEYS.DEVICE_LABEL);
      }
      notifyStatus();
      return getDeviceLabel();
    }

    function getStatus() {
      const paired = isPaired();
      let effectiveState = syncStateStr;
      if (!paired) {
        effectiveState = 'unpaired';
      } else if (!isOnline() && effectiveState !== 'error') {
        effectiveState = 'offline';
      }
      return {
        paired: paired,
        state: effectiveState,
        lastSyncedAt: lastSyncedAt,
        lastUpdatedBy: lastUpdatedBy,
        pendingChanges: Boolean(pendingChanges),
        rev: rev,
        deviceLabel: getDeviceLabel(),
        error: lastError
      };
    }

    function notifyStatus() {
      const snapshot = getStatus();
      const listeners = statusListeners.slice();
      for (let i = 0; i < listeners.length; i++) {
        try {
          listeners[i](snapshot);
        } catch (e) {}
      }
    }

    function setSyncState(nextState, errorMsg) {
      const nextErr = errorMsg !== undefined ? errorMsg : (nextState === 'error' ? lastError : null);
      if (syncStateStr === nextState && lastError === nextErr) return;
      syncStateStr = nextState;
      lastError = nextErr;
      notifyStatus();
    }

    function onStatusChange(cb) {
      if (typeof cb !== 'function') return function () {};
      statusListeners.push(cb);
      return function unsubscribe() {
        statusListeners = statusListeners.filter(function (fn) { return fn !== cb; });
      };
    }

    function onRemoteUpdate(cb) {
      if (typeof cb !== 'function') return function () {};
      remoteUpdateListeners.push(cb);
      return function unsubscribe() {
        remoteUpdateListeners = remoteUpdateListeners.filter(function (fn) { return fn !== cb; });
      };
    }

    function emitRemoteUpdate(mergedState, meta) {
      const listeners = remoteUpdateListeners.slice();
      applyingRemote = true;
      try {
        for (let i = 0; i < listeners.length; i++) {
          try {
            listeners[i](deepClone(mergedState), meta);
          } catch (e) {}
        }
      } finally {
        applyingRemote = false;
      }
    }

    function getFetch() {
      if (typeof fetchImpl === 'function') return fetchImpl;
      if (typeof global.fetch === 'function') return global.fetch.bind(global);
      return null;
    }

    function prepareLocalState(rawState, opts) {
      const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
      const replaceList = Boolean(opts && opts.replaceList);
      const pruneCutoff = now - TOMBSTONE_TTL_MS;
      const norm = normalizeState(rawState, { now: now });

      // 1. Handle list_epoch & weekly reset
      if (replaceList) {
        const nextEpoch = Math.max(now, trackedListEpoch + 1, norm.list_epoch + 1);
        trackedListEpoch = nextEpoch;
        trackedDeletedItemIds = {};
        norm.list_epoch = nextEpoch;
        norm.deleted_item_ids = {};
      } else {
        if (norm.list_epoch > trackedListEpoch) {
          trackedListEpoch = norm.list_epoch;
        } else if (trackedListEpoch > norm.list_epoch) {
          norm.list_epoch = trackedListEpoch;
        }
      }

      const prev = lastSnapshot;
      const sameEpoch = Boolean(prev && prev.list_epoch === norm.list_epoch);

      // 2. Household section_order & section_coords auto-stamping
      if (prev) {
        norm.household.section_order_updated_at = Math.max(
          norm.household.section_order_updated_at,
          prev.household.section_order_updated_at
        );
        const orderChanged = !sectionOrderEqual(prev.household.section_order, norm.household.section_order) ||
          prev.household.warehouse_label !== norm.household.warehouse_label ||
          prev.household.default_warehouse !== norm.household.default_warehouse;
        if (orderChanged && norm.household.section_order_updated_at <= prev.household.section_order_updated_at) {
          norm.household.section_order_updated_at = Math.max(now, prev.household.section_order_updated_at + 1);
        }

        norm.household.section_coords_updated_at = Math.max(
          norm.household.section_coords_updated_at,
          prev.household.section_coords_updated_at
        );
        const coordsChanged = !sectionCoordsEqual(prev.household.section_coords, norm.household.section_coords);
        if (coordsChanged && norm.household.section_coords_updated_at <= prev.household.section_coords_updated_at) {
          norm.household.section_coords_updated_at = Math.max(now, prev.household.section_coords_updated_at + 1);
        }
      }

      // 3. active_list diffing & tombstone tracking
      if (sameEpoch) {
        const carryDel = Object.assign({}, prev.deleted_item_ids, trackedDeletedItemIds, norm.deleted_item_ids);
        const cleanDel = {};
        Object.keys(carryDel).forEach(function (id) {
          const ts = toTimestamp(carryDel[id]);
          if (ts > 0 && ts >= pruneCutoff) cleanDel[id] = ts;
        });
        norm.deleted_item_ids = cleanDel;
      }

      const prevActiveById = new Map();
      if (prev && sameEpoch) {
        for (let i = 0; i < prev.active_list.length; i++) {
          prevActiveById.set(prev.active_list[i].item_id, prev.active_list[i]);
        }
      }

      const nextActiveIds = new Set();
      for (let i = 0; i < norm.active_list.length; i++) {
        const it = norm.active_list[i];
        nextActiveIds.add(it.item_id);
        const prevItem = prevActiveById.get(it.item_id) || null;
        if (!prevItem) {
          const delTs = toTimestamp(norm.deleted_item_ids[it.item_id]);
          if (delTs > 0) {
            it.updatedAt = Math.max(now, delTs + 1, it.updatedAt);
            delete norm.deleted_item_ids[it.item_id];
            delete trackedDeletedItemIds[it.item_id];
          } else if (it.updatedAt === 0) {
            it.updatedAt = now;
          }
        } else if (!activeItemVisiblyEqual(prevItem, it)) {
          if (it.updatedAt <= prevItem.updatedAt) {
            it.updatedAt = Math.max(now, prevItem.updatedAt + 1);
          }
        } else if (it.updatedAt === 0 && prevItem.updatedAt > 0) {
          it.updatedAt = prevItem.updatedAt;
        }
      }

      if (prev && sameEpoch && !replaceList) {
        for (let i = 0; i < prev.active_list.length; i++) {
          const oldId = prev.active_list[i].item_id;
          if (!nextActiveIds.has(oldId) && !norm.deleted_item_ids[oldId]) {
            norm.deleted_item_ids[oldId] = now;
            trackedDeletedItemIds[oldId] = now;
          }
        }
      }

      // 4. sku_catalog diffing & tombstone tracking
      const carrySkuDel = Object.assign(
        {},
        prev ? prev.deleted_sku_keys : {},
        trackedDeletedSkuKeys,
        norm.deleted_sku_keys
      );
      const cleanSkuDel = {};
      Object.keys(carrySkuDel).forEach(function (k) {
        const ts = toTimestamp(carrySkuDel[k]);
        if (ts > 0 && ts >= pruneCutoff) cleanSkuDel[k] = ts;
      });
      norm.deleted_sku_keys = cleanSkuDel;

      const prevSkuByKey = new Map();
      if (prev) {
        for (let i = 0; i < prev.sku_catalog.length; i++) {
          prevSkuByKey.set(prev.sku_catalog[i].sku_key, prev.sku_catalog[i]);
        }
      }

      const nextSkuKeys = new Set();
      for (let i = 0; i < norm.sku_catalog.length; i++) {
        const sk = norm.sku_catalog[i];
        nextSkuKeys.add(sk.sku_key);
        const prevSku = prevSkuByKey.get(sk.sku_key) || null;
        if (!prevSku) {
          const delTs = toTimestamp(norm.deleted_sku_keys[sk.sku_key]);
          if (delTs > 0) {
            sk.updatedAt = Math.max(now, delTs + 1, sk.updatedAt);
            delete norm.deleted_sku_keys[sk.sku_key];
            delete trackedDeletedSkuKeys[sk.sku_key];
          } else if (sk.updatedAt === 0) {
            sk.updatedAt = now;
          }
        } else if (!skuVisiblyEqual(prevSku, sk)) {
          if (sk.updatedAt <= prevSku.updatedAt) {
            sk.updatedAt = Math.max(now, prevSku.updatedAt + 1);
          }
        } else if (sk.updatedAt === 0 && prevSku.updatedAt > 0) {
          sk.updatedAt = prevSku.updatedAt;
        }
      }

      if (prev) {
        for (let i = 0; i < prev.sku_catalog.length; i++) {
          const oldKey = prev.sku_catalog[i].sku_key;
          if (!nextSkuKeys.has(oldKey) && !norm.deleted_sku_keys[oldKey]) {
            norm.deleted_sku_keys[oldKey] = now;
            trackedDeletedSkuKeys[oldKey] = now;
          }
        }
      }

      // 5. dismissed_routine diffing & un-dismiss tombstone tracking
      const carryDismissCleared = Object.assign(
        {},
        prev ? prev.dismissed_routine_cleared_at : {},
        trackedDismissedClearedAt,
        norm.dismissed_routine_cleared_at
      );
      const cleanDismissCleared = {};
      Object.keys(carryDismissCleared).forEach(function (k) {
        const ts = toTimestamp(carryDismissCleared[k]);
        if (ts > 0 && ts >= pruneCutoff) cleanDismissCleared[k] = ts;
      });
      norm.dismissed_routine_cleared_at = cleanDismissCleared;

      // Support explicit "" or null sentinel in rawState.dismissed_routine as immediate clear
      if (isPlainObject(rawState) && isPlainObject(rawState.dismissed_routine)) {
        Object.keys(rawState.dismissed_routine).forEach(function (rawKey) {
          const val = rawState.dismissed_routine[rawKey];
          const k = String(rawKey || '').trim().slice(0, 100);
          if (k && (val === '' || val === null)) {
            const prevUpd = Math.max(
              toTimestamp(trackedDismissedUpdatedAt[k]),
              prev ? toTimestamp(prev.dismissed_routine_updated_at[k]) : 0
            );
            const clearTs = Math.max(now, prevUpd + 1);
            norm.dismissed_routine_cleared_at[k] = clearTs;
            trackedDismissedClearedAt[k] = clearTs;
            delete trackedDismissedUpdatedAt[k];
          }
        });
      }

      const prevDismissed = prev ? prev.dismissed_routine : {};
      const prevDismissedUpd = prev ? prev.dismissed_routine_updated_at : {};

      Object.keys(norm.dismissed_routine).forEach(function (k) {
        const curDate = norm.dismissed_routine[k];
        const prevDate = prevDismissed[k] || '';
        const prevTs = Math.max(
          toTimestamp(norm.dismissed_routine_updated_at[k]),
          toTimestamp(prevDismissedUpd[k]),
          toTimestamp(trackedDismissedUpdatedAt[k])
        );
        const clearTs = toTimestamp(norm.dismissed_routine_cleared_at[k]);

        if (!prevDate) {
          if (clearTs > 0) {
            const stamp = Math.max(now, clearTs + 1, prevTs);
            norm.dismissed_routine_updated_at[k] = stamp;
            trackedDismissedUpdatedAt[k] = stamp;
            delete norm.dismissed_routine_cleared_at[k];
            delete trackedDismissedClearedAt[k];
          } else {
            const stamp = prevTs > 0 ? prevTs : now;
            norm.dismissed_routine_updated_at[k] = stamp;
            trackedDismissedUpdatedAt[k] = stamp;
          }
        } else if (curDate !== prevDate) {
          const stamp = Math.max(now, prevTs + 1, clearTs + 1);
          norm.dismissed_routine_updated_at[k] = stamp;
          trackedDismissedUpdatedAt[k] = stamp;
          if (clearTs > 0) {
            delete norm.dismissed_routine_cleared_at[k];
            delete trackedDismissedClearedAt[k];
          }
        } else {
          const stamp = prevTs > 0 ? prevTs : now;
          norm.dismissed_routine_updated_at[k] = stamp;
          trackedDismissedUpdatedAt[k] = stamp;
        }
      });

      if (prev) {
        Object.keys(prevDismissed).forEach(function (k) {
          if (!Object.prototype.hasOwnProperty.call(norm.dismissed_routine, k)) {
            const prevTs = Math.max(
              toTimestamp(prevDismissedUpd[k]),
              toTimestamp(trackedDismissedUpdatedAt[k])
            );
            const clearTs = Math.max(now, prevTs + 1, toTimestamp(norm.dismissed_routine_cleared_at[k]));
            norm.dismissed_routine_cleared_at[k] = clearTs;
            trackedDismissedClearedAt[k] = clearTs;
            delete trackedDismissedUpdatedAt[k];
          }
        });
      }

      return norm;
    }

    function bumpListEpoch(ts) {
      const next = Math.max(toTimestamp(ts) || Date.now(), trackedListEpoch + 1);
      trackedListEpoch = next;
      trackedDeletedItemIds = {};
      persistMeta();
      return next;
    }

    function recordDeletion(itemId, ts) {
      if (typeof itemId !== 'string' || !itemId.trim()) return;
      trackedDeletedItemIds[itemId.trim()] = toTimestamp(ts) || Date.now();
      persistMeta();
    }

    function recordSkuDeletion(skuKey, ts) {
      if (typeof skuKey !== 'string' || !skuKey.trim()) return;
      trackedDeletedSkuKeys[skuKey.trim()] = toTimestamp(ts) || Date.now();
      persistMeta();
    }

    function touchItem(item, ts) {
      if (!isPlainObject(item)) return item;
      const stamp = toTimestamp(ts) || Date.now();
      item.updatedAt = Math.max(stamp, toTimestamp(item.updatedAt) + 1);
      return item;
    }

    function touchSku(sku, ts) {
      if (!isPlainObject(sku)) return sku;
      const stamp = toTimestamp(ts) || Date.now();
      sku.updatedAt = Math.max(stamp, toTimestamp(sku.updatedAt) + 1);
      return sku;
    }

    // -------------------------------------------------------------------------
    // PUSH (DEBOUNCED 700ms + OFFLINE QUEUE + AUTO-FLUSH)
    // -------------------------------------------------------------------------

    async function executePush() {
      if (!isPaired() || authRejected) return { skipped: true, reason: 'unpaired' };
      if (!pendingChanges || !pendingState) return { skipped: true, reason: 'clean' };

      if (!isOnline()) {
        setSyncState('offline', null);
        return { queued: true, reason: 'offline' };
      }

      const fetchFn = getFetch();
      if (!fetchFn) {
        setSyncState('error', 'fetch_unavailable');
        return { ok: false, error: 'fetch_unavailable' };
      }

      if (pushInFlight) {
        return { queued: true, reason: 'in_flight' };
      }

      pushInFlight = true;
      let shouldReschedule = false;
      const myGen = pushGeneration;
      const stateToSend = deepClone(pendingState);
      setSyncState('syncing', null);

      try {
        const res = await fetchFn(endpoint, {
          method: 'PUT',
          headers: {
            'Authorization': 'Bearer ' + getPairKey(),
            'Content-Type': 'application/json'
          },
          cache: 'no-store',
          body: JSON.stringify({
            baseRev: rev,
            updatedBy: getDeviceLabel(),
            state: stateToSend
          })
        });

        if (res.status === 401) {
          authRejected = true;
          setSyncState('error', 'unauthorized');
          persistMeta();
          return { ok: false, status: 401, error: 'unauthorized' };
        }

        if (!res.ok) {
          setSyncState(isOnline() ? 'error' : 'offline', 'http_' + res.status);
          persistMeta();
          return { ok: false, status: res.status, queued: true };
        }

        const data = await res.json();
        const serverRev = Number.isInteger(data.rev) ? data.rev : rev + 1;
        rev = serverRev;
        lastSyncedAt = data.updatedAt || new Date().toISOString();
        lastUpdatedBy = data.updatedBy || getDeviceLabel();

        const serverState = isPlainObject(data.state) ? normalizeState(data.state) : stateToSend;

        if (pushGeneration === myGen) {
          pendingChanges = false;
          pendingState = null;
          lastSnapshot = serverState;
          trackedListEpoch = Math.max(trackedListEpoch, serverState.list_epoch);
          trackedDeletedItemIds = deepClone(serverState.deleted_item_ids);
          trackedDeletedSkuKeys = deepClone(serverState.deleted_sku_keys);
          trackedDismissedUpdatedAt = deepClone(serverState.dismissed_routine_updated_at);
          trackedDismissedClearedAt = deepClone(serverState.dismissed_routine_cleared_at);
          persistMeta();
          setSyncState('synced', null);

          if (data.merged && !statesVisiblyEqual(stateToSend, serverState)) {
            emitRemoteUpdate(serverState, {
              rev: rev,
              updatedAt: lastSyncedAt,
              updatedBy: lastUpdatedBy,
              source: 'push-merge'
            });
          }
        } else {
          const combined = mergeStates(pendingState, serverState);
          pendingState = combined;
          lastSnapshot = serverState;
          persistMeta();
          if (data.merged && !statesVisiblyEqual(stateToSend, combined)) {
            emitRemoteUpdate(combined, {
              rev: rev,
              updatedAt: lastSyncedAt,
              updatedBy: lastUpdatedBy,
              source: 'push-merge'
            });
          }
          shouldReschedule = true;
        }

        return { ok: true, rev: rev, merged: Boolean(data.merged), state: serverState };
      } catch (err) {
        setSyncState(isOnline() ? 'error' : 'offline', 'network_error');
        persistMeta();
        return { ok: false, queued: true, error: 'network_error' };
      } finally {
        pushInFlight = false;
        if (shouldReschedule) {
          schedulePushDebounce();
        }
      }
    }

    function schedulePushDebounce() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (debounceMs <= 0) {
        executePush();
        return;
      }
      debounceTimer = setTimeout(function () {
        debounceTimer = null;
        executePush();
      }, debounceMs);
    }

    function push(state, opts) {
      if (!isPaired()) return false;
      if (applyingRemote && !(opts && opts.force)) return false;
      if (opts && opts.force) {
        authRejected = false;
        lastError = null;
      }

      const prepared = prepareLocalState(state, opts);
      if (lastSnapshot && statesVisiblyEqual(lastSnapshot, prepared) && !pendingChanges && !(opts && opts.force)) {
        return false;
      }

      lastSnapshot = deepClone(prepared);
      pendingState = deepClone(prepared);
      pendingChanges = true;
      pushGeneration++;
      persistMeta();

      if (!isOnline()) {
        setSyncState('offline', null);
        return true;
      }

      if (opts && opts.immediate) {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        return executePush();
      }

      schedulePushDebounce();
      notifyStatus();
      return true;
    }

    function flush(opts) {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (opts && opts.force) {
        authRejected = false;
        lastError = null;
      }
      return executePush();
    }

    // -------------------------------------------------------------------------
    // PULL (LOAD, VISIBILITYCHANGE, ONLINE, 12s VISIBLE POLL)
    // -------------------------------------------------------------------------

    async function pull(localState, opts) {
      if (!isPaired()) return { skipped: true, reason: 'unpaired' };
      if (opts && opts.force) {
        authRejected = false;
        lastError = null;
      }
      if (authRejected) return { skipped: true, reason: 'unauthorized' };
      if (!isOnline()) {
        setSyncState('offline', null);
        return { skipped: true, reason: 'offline' };
      }

      const fetchFn = getFetch();
      if (!fetchFn) {
        setSyncState('error', 'fetch_unavailable');
        return { ok: false, error: 'fetch_unavailable' };
      }

      if (pullInFlight) return { skipped: true, reason: 'in_flight' };
      pullInFlight = true;
      setSyncState('syncing', null);

      try {
        const url = rev > 0 ? endpoint + '?sinceRev=' + encodeURIComponent(String(rev)) : endpoint;
        const res = await fetchFn(url, {
          method: 'GET',
          headers: {
            'Authorization': 'Bearer ' + getPairKey()
          },
          cache: 'no-store'
        });

        if (res.status === 401) {
          authRejected = true;
          setSyncState('error', 'unauthorized');
          return { ok: false, status: 401, error: 'unauthorized' };
        }

        if (res.status === 304) {
          lastSyncedAt = new Date().toISOString();
          persistMeta();
          if (pendingChanges) {
            pullInFlight = false;
            await executePush();
          } else {
            setSyncState('synced', null);
          }
          return { ok: true, unchanged: true, rev: rev };
        }

        if (!res.ok) {
          setSyncState(isOnline() ? 'error' : 'offline', 'http_' + res.status);
          return { ok: false, status: res.status };
        }

        const data = await res.json();
        if (data && data.unchanged === true) {
          if (Number.isInteger(data.rev)) rev = data.rev;
          lastSyncedAt = new Date().toISOString();
          if (data.updatedBy) lastUpdatedBy = data.updatedBy;
          persistMeta();
          if (pendingChanges) {
            pullInFlight = false;
            await executePush();
          } else {
            setSyncState('synced', null);
          }
          return { ok: true, unchanged: true, rev: rev };
        }

        const rawLocal = localState !== undefined
          ? localState
          : (typeof getLocalStateFn === 'function' ? getLocalStateFn() : (pendingState || lastSnapshot || {}));
        const preparedLocal = prepareLocalState(rawLocal);

        const serverRev = Number.isInteger(data.rev) ? data.rev : 0;
        lastSyncedAt = data.updatedAt || new Date().toISOString();
        if (data.updatedBy) lastUpdatedBy = data.updatedBy;

        // Server KV is empty: seed it if local has any household data or pending changes
        if (serverRev === 0 || !isPlainObject(data.state)) {
          rev = 0;
          lastSnapshot = deepClone(preparedLocal);
          persistMeta();

          const hasLocalContent =
            preparedLocal.active_list.length > 0 ||
            preparedLocal.sku_catalog.length > 0 ||
            preparedLocal.trip_dates.length > 0 ||
            Object.keys(preparedLocal.dismissed_routine).length > 0 ||
            preparedLocal.household.section_order_updated_at > 0 ||
            preparedLocal.household.section_coords_updated_at > 0;

          if (pendingChanges || hasLocalContent) {
            pendingState = deepClone(preparedLocal);
            pendingChanges = true;
            persistMeta();
            pullInFlight = false;
            await executePush();
          } else {
            setSyncState('synced', null);
          }
          return { ok: true, rev: rev, changed: false, emptyRemote: true };
        }

        const remoteState = normalizeState(data.state);
        const merged = mergeStates(preparedLocal, remoteState);
        const changedLocal = !statesVisiblyEqual(preparedLocal, merged);
        const needsPushBack = !statesVisiblyEqual(remoteState, merged);

        rev = serverRev;
        lastSnapshot = deepClone(merged);
        trackedListEpoch = Math.max(trackedListEpoch, merged.list_epoch);
        trackedDeletedItemIds = deepClone(merged.deleted_item_ids);
        trackedDeletedSkuKeys = deepClone(merged.deleted_sku_keys);
        trackedDismissedUpdatedAt = deepClone(merged.dismissed_routine_updated_at);
        trackedDismissedClearedAt = deepClone(merged.dismissed_routine_cleared_at);

        if (needsPushBack) {
          pendingState = deepClone(merged);
          pendingChanges = true;
          pushGeneration++;
        } else {
          pendingChanges = false;
          pendingState = null;
        }
        persistMeta();

        if (changedLocal) {
          emitRemoteUpdate(merged, {
            rev: rev,
            updatedAt: lastSyncedAt,
            updatedBy: lastUpdatedBy,
            source: 'pull'
          });
        }

        if (needsPushBack) {
          pullInFlight = false;
          await executePush();
        } else {
          setSyncState('synced', null);
        }

        return { ok: true, rev: rev, changed: changedLocal, state: merged };
      } catch (err) {
        setSyncState(isOnline() ? 'error' : 'offline', 'network_error');
        return { ok: false, error: 'network_error' };
      } finally {
        pullInFlight = false;
      }
    }

    // -------------------------------------------------------------------------
    // PAIRING: #pair= HASH, URL BUILDER, SET KEY, UNPAIR
    // -------------------------------------------------------------------------

    function stripPairHashFromUrl() {
      try {
        if (global.location && global.location.hash && global.history && typeof global.history.replaceState === 'function') {
          const cleanUrl = (global.location.pathname || '/') + (global.location.search || '');
          global.history.replaceState(null, '', cleanUrl);
        }
      } catch (e) {}
    }

    function parsePairHash(hashStr) {
      if (typeof hashStr !== 'string' || !hashStr) return null;
      const trimmed = hashStr.charAt(0) === '#' ? hashStr.slice(1) : hashStr;
      if (!/(?:^|&)pair=/.test(trimmed)) return null;

      const parts = trimmed.split('&');
      let rawKey = null;
      let rawLabel = null;
      for (let i = 0; i < parts.length; i++) {
        const eq = parts[i].indexOf('=');
        if (eq === -1) continue;
        const k = parts[i].slice(0, eq);
        const v = parts[i].slice(eq + 1);
        if (k === 'pair') {
          try {
            rawKey = decodeURIComponent(v);
          } catch (e) {
            rawKey = v;
          }
        } else if (k === 'label') {
          try {
            rawLabel = decodeURIComponent(v);
          } catch (e) {
            rawLabel = v;
          }
        }
      }

      const validKey = validateToken(rawKey || '');
      if (!validKey) return { valid: false, error: 'invalid_token' };
      return {
        valid: true,
        key: validKey,
        label: rawLabel !== null ? sanitizeLabel(rawLabel) : ''
      };
    }

    function setPairKey(key, label) {
      const validKey = validateToken(key);
      if (!validKey) {
        return { ok: false, paired: isPaired(), error: 'invalid_token' };
      }
      const prevKey = getPairKey();
      lsSet(SYNC_STORAGE_KEYS.PAIR_KEY, validKey);
      if (label !== undefined && label !== null && String(label).trim()) {
        lsSet(SYNC_STORAGE_KEYS.DEVICE_LABEL, sanitizeLabel(String(label)));
      }
      authRejected = false;
      lastError = null;
      if (prevKey !== validKey) {
        rev = 0;
        lastSyncedAt = null;
        lastUpdatedBy = null;
        persistMeta();
      }
      setSyncState(isOnline() ? 'syncing' : 'offline', null);
      startPolling();
      if (isOnline()) {
        pull();
      }
      return { ok: true, paired: true, deviceLabel: getDeviceLabel() };
    }

    function unpair() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      stopPolling();
      lsRemove(SYNC_STORAGE_KEYS.PAIR_KEY);
      lsRemove(SYNC_STORAGE_KEYS.META);
      rev = 0;
      lastSyncedAt = null;
      lastUpdatedBy = null;
      pendingChanges = false;
      pendingState = null;
      lastSnapshot = null;
      trackedListEpoch = 0;
      trackedDeletedItemIds = {};
      trackedDeletedSkuKeys = {};
      trackedDismissedUpdatedAt = {};
      trackedDismissedClearedAt = {};
      authRejected = false;
      lastError = null;
      syncStateStr = 'unpaired';
      notifyStatus();
      return { ok: true, paired: false };
    }

    function checkPairHash(hashOverride) {
      const hashStr = hashOverride !== undefined
        ? String(hashOverride || '')
        : (global.location ? String(global.location.hash || '') : '');
      const parsed = parsePairHash(hashStr);
      if (!parsed) return null;

      if (hashOverride === undefined || (global.location && global.location.hash === hashOverride)) {
        stripPairHashFromUrl();
      }

      if (!parsed.valid) {
        return { paired: false, error: parsed.error };
      }

      setPairKey(parsed.key, parsed.label || undefined);
      return {
        paired: true,
        label: parsed.label || getDeviceLabel()
      };
    }

    function buildPairUrl(originAndPath, opts) {
      const key = (opts && validateToken(opts.key)) || getPairKey();
      if (!key) return null;

      let base = typeof originAndPath === 'string' && originAndPath.trim()
        ? originAndPath.trim()
        : '';
      if (!base && global.location) {
        base = (global.location.origin || '') + (global.location.pathname || '/');
      }
      const hashIdx = base.indexOf('#');
      if (hashIdx !== -1) base = base.slice(0, hashIdx);

      let url = base + '#pair=' + encodeURIComponent(key);
      const label = opts && typeof opts.label === 'string' ? sanitizeLabel(opts.label) : '';
      if (label) {
        url += '&label=' + encodeURIComponent(label);
      }
      return url;
    }

    // -------------------------------------------------------------------------
    // BROWSER LIFECYCLE: ONLINE / OFFLINE / VISIBILITY / 12s POLL / HASHCHANGE
    // -------------------------------------------------------------------------

    function handleOnline() {
      if (!isPaired()) return;
      authRejected = false;
      if (pendingChanges) {
        flush().then(function () { pull(); });
      } else {
        pull();
      }
    }

    function handleOffline() {
      if (!isPaired()) return;
      setSyncState('offline', null);
    }

    function handleVisibilityChange() {
      if (!isPaired()) return;
      if (isPageVisible() && isOnline()) {
        if (pendingChanges) {
          flush().then(function () { pull(); });
        } else {
          pull();
        }
      }
    }

    function handleHashChange() {
      checkPairHash();
    }

    function bindBrowserEvents() {
      if (listenersBound) return;
      listenersBound = true;
      try {
        if (typeof global.addEventListener === 'function') {
          global.addEventListener('online', handleOnline);
          global.addEventListener('offline', handleOffline);
          global.addEventListener('hashchange', handleHashChange);
        }
        if (global.document && typeof global.document.addEventListener === 'function') {
          global.document.addEventListener('visibilitychange', handleVisibilityChange);
        }
      } catch (e) {}
    }

    function unbindBrowserEvents() {
      if (!listenersBound) return;
      listenersBound = false;
      try {
        if (typeof global.removeEventListener === 'function') {
          global.removeEventListener('online', handleOnline);
          global.removeEventListener('offline', handleOffline);
          global.removeEventListener('hashchange', handleHashChange);
        }
        if (global.document && typeof global.document.removeEventListener === 'function') {
          global.document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
      } catch (e) {}
    }

    function startPolling() {
      if (pollTimer) return;
      if (!isPaired() || pollIntervalMs <= 0) return;
      if (typeof setInterval !== 'function') return;
      pollTimer = setInterval(function () {
        if (!isPaired() || authRejected) return;
        if (!isPageVisible() || !isOnline()) return;
        if (pendingChanges) {
          flush().then(function () { pull(); });
        } else {
          pull();
        }
      }, pollIntervalMs);
    }

    function stopPolling() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function init(options) {
      const opts = isPlainObject(options) ? options : {};
      if (typeof opts.endpoint === 'string' && opts.endpoint.trim()) {
        endpoint = opts.endpoint.trim();
      }
      if (typeof opts.debounceMs === 'number' && opts.debounceMs >= 0) {
        debounceMs = opts.debounceMs;
      }
      if (typeof opts.pollIntervalMs === 'number' && opts.pollIntervalMs >= 0) {
        pollIntervalMs = opts.pollIntervalMs;
      }
      if (typeof opts.fetch === 'function') {
        fetchImpl = opts.fetch;
      }
      if (typeof opts.getLocalState === 'function') {
        getLocalStateFn = opts.getLocalState;
      }
      if (typeof opts.onRemoteUpdate === 'function') {
        onRemoteUpdate(opts.onRemoteUpdate);
      }
      if (typeof opts.onStatusChange === 'function') {
        onStatusChange(opts.onStatusChange);
      }

      loadPersistedMeta();
      bindBrowserEvents();

      const pairRes = checkPairHash();
      if (isPaired()) {
        syncStateStr = isOnline() ? (pendingChanges ? 'syncing' : 'synced') : 'offline';
        notifyStatus();
        startPolling();
        if (!pairRes && isOnline()) {
          if (pendingChanges) {
            flush().then(function () { pull(); });
          } else {
            pull();
          }
        }
      } else {
        syncStateStr = 'unpaired';
        notifyStatus();
      }

      return getStatus();
    }

    function stop() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      stopPolling();
      unbindBrowserEvents();
    }

    loadPersistedMeta();
    if (isPaired()) {
      syncStateStr = isOnline() ? 'synced' : 'offline';
    }

    return {
      STORAGE_KEYS: SYNC_STORAGE_KEYS,
      DEFAULT_SECTION_ORDER: DEFAULT_SECTION_ORDER,
      TOMBSTONE_TTL_MS: TOMBSTONE_TTL_MS,
      init: init,
      stop: stop,
      checkPairHash: checkPairHash,
      buildPairUrl: buildPairUrl,
      mergeStates: mergeStates,
      normalizeState: normalizeState,
      prepareLocalState: prepareLocalState,
      statesVisiblyEqual: statesVisiblyEqual,
      push: push,
      flush: flush,
      pull: pull,
      getStatus: getStatus,
      onStatusChange: onStatusChange,
      onRemoteUpdate: onRemoteUpdate,
      setPairKey: setPairKey,
      unpair: unpair,
      isPaired: isPaired,
      getDeviceLabel: getDeviceLabel,
      setDeviceLabel: setDeviceLabel,
      bumpListEpoch: bumpListEpoch,
      recordDeletion: recordDeletion,
      recordSkuDeletion: recordSkuDeletion,
      touchItem: touchItem,
      touchSku: touchSku,
      createEngine: createSyncEngine
    };
  }

  CS.Sync = createSyncEngine();
})(typeof window !== 'undefined' ? window : globalThis);
