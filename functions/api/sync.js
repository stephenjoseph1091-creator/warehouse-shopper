// =============================================================================
// AisleLooper (aislelooper.com) — Cloudflare Pages Function: /api/sync (v2)
// Backed by Cloudflare KV binding `AISLELOOPER_KV` and secret `FAMILY_SYNC_KEY`
// Zero external dependencies; strict constant-time bearer auth & conflict-free
// server-side merge for concurrent two-phone household sync.
// =============================================================================

export const KV_KEY = 'household_v2';
export const MAX_PAYLOAD_BYTES = 256 * 1024; // 256 KB hard cap
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const MAX_ACTIVE_ITEMS = 500;
const MAX_SKUS = 1500;
const MAX_TRIP_DATES = 500;
const MAX_DISMISSED = 1000;

export const DEFAULT_SECTION_ORDER = [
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

// -----------------------------------------------------------------------------
// 1. UTF-8 & CONSTANT-TIME AUTH HELPERS
// -----------------------------------------------------------------------------

function stringToUtf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) {
      bytes.push(cp);
    } else if (cp < 0x800) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

export function utf8ByteLength(str) {
  return stringToUtf8Bytes(String(str || '')).length;
}

/**
 * Constant-time string comparison (never short-circuits on length or byte mismatch).
 * Always rejects empty or non-string inputs so an unconfigured secret fails closed.
 */
export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bytesA = stringToUtf8Bytes(a);
  const bytesB = stringToUtf8Bytes(b);
  const lenA = bytesA.length;
  const lenB = bytesB.length;
  if (lenA === 0 || lenB === 0) return false;

  const maxLen = Math.max(lenA, lenB);
  let diff = lenA ^ lenB;
  for (let i = 0; i < maxLen; i++) {
    const ba = i < lenA ? bytesA[i] : 0;
    const bb = i < lenB ? bytesB[i] : 0;
    diff |= ba ^ bb;
  }
  return diff === 0;
}

function extractBearerToken(request) {
  const header = request && request.headers ? request.headers.get('Authorization') : null;
  if (typeof header !== 'string') return null;
  const match = header.match(/^\s*Bearer\s+([^\s]+)\s*$/i);
  return match ? match[1] : null;
}

function isAuthorized(request, env) {
  const expected = env && typeof env.FAMILY_SYNC_KEY === 'string' ? env.FAMILY_SYNC_KEY.trim() : '';
  if (!expected) return false;
  const provided = extractBearerToken(request);
  if (!provided) return false;
  return constantTimeEqual(provided, expected);
}

// -----------------------------------------------------------------------------
// 2. RESPONSE & CORS HEADERS (SAME-ORIGIN BY DEFAULT)
// -----------------------------------------------------------------------------

function buildHeaders(request, env, extra) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Origin, Authorization'
  };

  const reqOrigin = request && request.headers ? request.headers.get('Origin') : null;
  if (reqOrigin) {
    let selfOrigin = null;
    try {
      selfOrigin = new URL(request.url).origin;
    } catch (e) {}
    const allowedOrigin = env && typeof env.ALLOWED_ORIGIN === 'string' ? env.ALLOWED_ORIGIN.trim() : '';
    if ((selfOrigin && reqOrigin === selfOrigin) || (allowedOrigin && reqOrigin === allowedOrigin)) {
      headers['Access-Control-Allow-Origin'] = reqOrigin;
      headers['Access-Control-Allow-Methods'] = 'GET, PUT, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
      headers['Access-Control-Max-Age'] = '86400';
    }
  }

  if (extra) {
    const keys = Object.keys(extra);
    for (let i = 0; i < keys.length; i++) {
      headers[keys[i]] = extra[keys[i]];
    }
  }
  return headers;
}

function jsonResponse(request, env, status, body, extraHeaders) {
  return new Response(JSON.stringify(body), {
    status,
    headers: buildHeaders(request, env, extraHeaders)
  });
}

// -----------------------------------------------------------------------------
// 3. v2 STATE NORMALIZATION & DETERMINISTIC CONFLICT-FREE MERGE
//    (Mirrors sync.js window.ClubShopper.Sync.mergeStates 100%)
// -----------------------------------------------------------------------------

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
      out[id] = { x, y };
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
    barcode,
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
    qty,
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

export function normalizeState(raw, opts) {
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
    household,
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
        // Deterministic tie-break on exact same ms: checked-off wins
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
 * Deterministic conflict-free v2 state merge for household live sync.
 * Pure function — never mutates inputs.
 */
export function mergeStates(localState, remoteState, opts) {
  const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
  const pruneCutoff = now - TOMBSTONE_TTL_MS;

  const L = normalizeState(localState, { now });
  const R = normalizeState(remoteState, { now });

  // 1. Merge household (independent LWW for section_order & section_coords)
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

  // 2. Merge sku_catalog by sku_key + purchase_history_dates union + tombstones
  const mergedDeletedSkuKeys = {};
  const delSkuKeySet = new Set([
    ...Object.keys(L.deleted_sku_keys),
    ...Object.keys(R.deleted_sku_keys)
  ]);
  delSkuKeySet.forEach((k) => {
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

  // 3. Merge active_list honoring list_epoch + post-epoch edits + tombstones
  let listEpoch;
  let mergedActiveList = [];
  const mergedDeletedItemIds = {};

  if (L.list_epoch !== R.list_epoch) {
    const winner = L.list_epoch > R.list_epoch ? L : R;
    const loser = winner === L ? R : L;
    listEpoch = winner.list_epoch;

    // Start from winner's tombstones + any loser tombstones recorded AFTER winner's list_epoch
    Object.keys(winner.deleted_item_ids).forEach((id) => {
      const ts = toTimestamp(winner.deleted_item_ids[id]);
      if (ts > 0 && ts >= pruneCutoff) mergedDeletedItemIds[id] = ts;
    });
    Object.keys(loser.deleted_item_ids).forEach((id) => {
      const ts = toTimestamp(loser.deleted_item_ids[id]);
      if (ts > listEpoch && ts >= pruneCutoff) {
        mergedDeletedItemIds[id] = Math.max(toTimestamp(mergedDeletedItemIds[id]), ts);
      }
    });

    // Keep items from loser ONLY if they were added/edited strictly AFTER the newer list_epoch
    const loserPostEpochItems = loser.active_list.filter((it) => toTimestamp(it.updatedAt) > listEpoch);

    // Preserve deterministic L-vs-R tie-breaking by passing local candidates first, remote second
    const leftCandidates = winner === L ? L.active_list : loserPostEpochItems;
    const rightCandidates = winner === R ? R.active_list : loserPostEpochItems;
    mergedActiveList = mergeActiveListCandidates(leftCandidates, rightCandidates, mergedDeletedItemIds);
  } else {
    listEpoch = L.list_epoch;

    const delItemKeySet = new Set([
      ...Object.keys(L.deleted_item_ids),
      ...Object.keys(R.deleted_item_ids)
    ]);
    delItemKeySet.forEach((id) => {
      const ts = Math.max(toTimestamp(L.deleted_item_ids[id]), toTimestamp(R.deleted_item_ids[id]));
      if (ts > 0 && ts >= pruneCutoff) {
        mergedDeletedItemIds[id] = ts;
      }
    });

    mergedActiveList = mergeActiveListCandidates(L.active_list, R.active_list, mergedDeletedItemIds);
  }

  // 4. Merge trip_dates (sorted unique union)
  const mergedTripDates = sanitizeDateArray(L.trip_dates.concat(R.trip_dates), MAX_TRIP_DATES);

  // 5. Merge dismissed_routine (LWW with un-dismiss tombstones so cleared items never resurrect)
  const mergedDismissedClearedAt = {};
  const clearedKeySet = new Set([
    ...Object.keys(L.dismissed_routine_cleared_at),
    ...Object.keys(R.dismissed_routine_cleared_at)
  ]);
  clearedKeySet.forEach((k) => {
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
  dismissedKeys.forEach((k) => {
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

// -----------------------------------------------------------------------------
// 4. KV READ / WRITE & PAYLOAD VALIDATION
// -----------------------------------------------------------------------------

async function readCurrentDoc(kv) {
  const raw = await kv.get(KV_KEY);
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return isPlainObject(parsed) ? parsed : null;
    } catch (e) {
      return null;
    }
  }
  return isPlainObject(raw) ? raw : null;
}

function validatePutPayload(body) {
  if (!isPlainObject(body)) return { ok: false, error: 'invalid_json' };
  if (!isPlainObject(body.state)) return { ok: false, error: 'missing_state' };

  if (body.baseRev !== undefined && body.baseRev !== null) {
    if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 0) {
      return { ok: false, error: 'invalid_base_rev' };
    }
  }

  const st = body.state;
  if (st.household !== undefined && !isPlainObject(st.household)) {
    return { ok: false, error: 'invalid_household' };
  }
  if (st.sku_catalog !== undefined && !Array.isArray(st.sku_catalog)) {
    return { ok: false, error: 'invalid_sku_catalog' };
  }
  if (Array.isArray(st.sku_catalog) && st.sku_catalog.length > MAX_SKUS) {
    return { ok: false, error: 'too_many_skus' };
  }
  if (st.active_list !== undefined && !Array.isArray(st.active_list)) {
    return { ok: false, error: 'invalid_active_list' };
  }
  if (Array.isArray(st.active_list) && st.active_list.length > MAX_ACTIVE_ITEMS) {
    return { ok: false, error: 'too_many_active_items' };
  }
  if (st.trip_dates !== undefined && !Array.isArray(st.trip_dates)) {
    return { ok: false, error: 'invalid_trip_dates' };
  }
  if (st.dismissed_routine !== undefined && !isPlainObject(st.dismissed_routine)) {
    return { ok: false, error: 'invalid_dismissed_routine' };
  }
  if (st.dismissed_routine_updated_at !== undefined && !isPlainObject(st.dismissed_routine_updated_at)) {
    return { ok: false, error: 'invalid_dismissed_routine_updated_at' };
  }
  if (st.dismissed_routine_cleared_at !== undefined && !isPlainObject(st.dismissed_routine_cleared_at)) {
    return { ok: false, error: 'invalid_dismissed_routine_cleared_at' };
  }
  if (st.deleted_item_ids !== undefined && !isPlainObject(st.deleted_item_ids)) {
    return { ok: false, error: 'invalid_deleted_item_ids' };
  }
  if (st.deleted_sku_keys !== undefined && !isPlainObject(st.deleted_sku_keys)) {
    return { ok: false, error: 'invalid_deleted_sku_keys' };
  }

  return { ok: true };
}

// -----------------------------------------------------------------------------
// 5. CLOUDFLARE PAGES FUNCTION HANDLERS
// -----------------------------------------------------------------------------

export async function onRequestOptions(context) {
  const { request, env } = context;
  return new Response(null, {
    status: 204,
    headers: buildHeaders(request, env)
  });
}

export async function onRequestGet(context) {
  const { request, env } = context;

  // Constant-time auth BEFORE any KV operation (strangers trigger 0 KV ops)
  if (!isAuthorized(request, env)) {
    return jsonResponse(request, env, 401, { error: 'unauthorized' }, {
      'WWW-Authenticate': 'Bearer realm="AisleLooper"'
    });
  }

  if (!env || !env.AISLELOOPER_KV) {
    return jsonResponse(request, env, 503, { error: 'kv_not_configured' });
  }

  let sinceRev = null;
  try {
    const url = new URL(request.url);
    const rawSince = url.searchParams.get('sinceRev');
    if (rawSince !== null && rawSince !== '') {
      if (!/^\d+$/.test(rawSince)) {
        return jsonResponse(request, env, 400, { error: 'invalid_since_rev' });
      }
      sinceRev = Number(rawSince);
    }
  } catch (e) {}

  const current = await readCurrentDoc(env.AISLELOOPER_KV);
  if (!current) {
    if (sinceRev === 0) {
      return jsonResponse(request, env, 200, {
        unchanged: true,
        rev: 0,
        updatedAt: null,
        updatedBy: null
      });
    }
    return jsonResponse(request, env, 200, {
      rev: 0,
      updatedAt: null,
      updatedBy: null,
      state: null
    });
  }

  const currentRev = Number.isInteger(current.rev) && current.rev >= 0 ? current.rev : 0;
  if (sinceRev !== null && currentRev <= sinceRev) {
    return jsonResponse(request, env, 200, {
      unchanged: true,
      rev: currentRev,
      updatedAt: current.updatedAt || null,
      updatedBy: current.updatedBy || null
    });
  }

  return jsonResponse(request, env, 200, {
    rev: currentRev,
    updatedAt: current.updatedAt || null,
    updatedBy: current.updatedBy || null,
    state: current.state || null
  });
}

export async function onRequestPut(context) {
  const { request, env } = context;

  // Constant-time auth BEFORE reading body or touching KV
  if (!isAuthorized(request, env)) {
    return jsonResponse(request, env, 401, { error: 'unauthorized' }, {
      'WWW-Authenticate': 'Bearer realm="AisleLooper"'
    });
  }

  if (!env || !env.AISLELOOPER_KV) {
    return jsonResponse(request, env, 503, { error: 'kv_not_configured' });
  }

  const contentLengthHeader = request.headers ? request.headers.get('Content-Length') : null;
  if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
    if (Number(contentLengthHeader.trim()) > MAX_PAYLOAD_BYTES) {
      return jsonResponse(request, env, 413, {
        error: 'payload_too_large',
        maxBytes: MAX_PAYLOAD_BYTES
      });
    }
  }

  let rawText;
  try {
    rawText = await request.text();
  } catch (e) {
    return jsonResponse(request, env, 400, { error: 'unreadable_body' });
  }

  if (utf8ByteLength(rawText) > MAX_PAYLOAD_BYTES) {
    return jsonResponse(request, env, 413, {
      error: 'payload_too_large',
      maxBytes: MAX_PAYLOAD_BYTES
    });
  }

  let body;
  try {
    body = JSON.parse(rawText);
  } catch (e) {
    return jsonResponse(request, env, 400, { error: 'invalid_json' });
  }

  const validation = validatePutPayload(body);
  if (!validation.ok) {
    return jsonResponse(request, env, 400, { error: validation.error });
  }

  const now = Date.now();
  const baseRev = typeof body.baseRev === 'number' ? body.baseRev : 0;
  const updatedBy = typeof body.updatedBy === 'string' && body.updatedBy.trim()
    ? body.updatedBy.trim().slice(0, 40)
    : 'Phone';

  const current = await readCurrentDoc(env.AISLELOOPER_KV);
  const currentRev = current && Number.isInteger(current.rev) && current.rev >= 0 ? current.rev : 0;

  let nextState;
  let merged = false;

  if (current && isPlainObject(current.state) && baseRev < currentRev) {
    nextState = mergeStates(current.state, body.state, { now });
    merged = true;
  } else {
    nextState = normalizeState(body.state, { now });
  }

  const nextDoc = {
    rev: currentRev + 1,
    updatedAt: new Date(now).toISOString(),
    updatedBy,
    state: nextState
  };

  const serialized = JSON.stringify(nextDoc);
  if (utf8ByteLength(serialized) > MAX_PAYLOAD_BYTES) {
    return jsonResponse(request, env, 413, {
      error: 'merged_payload_too_large',
      maxBytes: MAX_PAYLOAD_BYTES
    });
  }

  await env.AISLELOOPER_KV.put(KV_KEY, serialized);

  return jsonResponse(request, env, 200, {
    rev: nextDoc.rev,
    updatedAt: nextDoc.updatedAt,
    updatedBy: nextDoc.updatedBy,
    merged,
    state: nextDoc.state
  });
}

export async function onRequest(context) {
  const method = context && context.request ? String(context.request.method || '').toUpperCase() : '';
  if (method === 'OPTIONS') return onRequestOptions(context);
  if (method === 'GET') return onRequestGet(context);
  if (method === 'PUT') return onRequestPut(context);
  return jsonResponse(context.request, context.env, 405, { error: 'method_not_allowed' }, {
    'Allow': 'GET, PUT, OPTIONS'
  });
}
