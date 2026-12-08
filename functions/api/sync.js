// =============================================================================
// AisleLooper (aislelooper.com) — Cloudflare Pages Function: /api/sync
// Backed by Cloudflare KV binding `AISLELOOPER_KV` and secret `FAMILY_SYNC_KEY`
// Zero external dependencies; strict constant-time bearer auth & conflict-free
// server-side merge for concurrent two-phone household sync.
// =============================================================================

export const KV_KEY = 'household_state_v1';
export const MAX_PAYLOAD_BYTES = 256 * 1024; // 256 KB hard cap
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_ITEMS = 500;
const STORES = ['costco', 'sams'];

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
// 3. STATE NORMALIZATION & DETERMINISTIC CONFLICT-FREE MERGE
//    (Mirrors sync.js window.ClubShopper.Sync.mergeStates 100%)
// -----------------------------------------------------------------------------

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function deepClone(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

function toTimestamp(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function sanitizeCoordsMap(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const pt = raw[k];
    if (isPlainObject(pt)) {
      const x = Number(pt.x);
      const y = Number(pt.y);
      if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 100 && y >= 0 && y <= 100) {
        out[k] = { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
      }
    }
  }
  return out;
}

function sanitizeDictMap(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (typeof raw[k] === 'string' && raw[k].trim()) {
      out[k] = raw[k].trim();
    }
  }
  return out;
}

function sanitizePriceMap(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const n = Number(raw[k]);
    if (Number.isFinite(n) && n >= 0 && n <= 99999.99) {
      out[k] = Number(n.toFixed(2));
    }
  }
  return out;
}

function sanitizeAvailMap(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  const keys = Object.keys(raw);
  for (let i = 0; i < keys.length; i++) {
    if (raw[keys[i]] === false) out[keys[i]] = false;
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

function sanitizeItem(it) {
  if (!isPlainObject(it) || typeof it.id !== 'string' || !it.id.trim()) return null;
  const name = typeof it.name === 'string' ? it.name.trim().slice(0, 200) : '';
  if (!name) return null;

  const qtyRaw = Number(it.qty);
  const qty = Number.isFinite(qtyRaw) ? Math.max(1, Math.min(99, Math.round(qtyRaw))) : 1;

  const zones = isPlainObject(it.zones)
    ? {
        costco: typeof it.zones.costco === 'string' ? it.zones.costco : 'pantry_baking',
        sams: typeof it.zones.sams === 'string' ? it.zones.sams : 'pantry_baking'
      }
    : { costco: 'pantry_baking', sams: 'pantry_baking' };

  const parseNullablePrice = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : null;
  };

  const prices = isPlainObject(it.prices)
    ? { costco: parseNullablePrice(it.prices.costco), sams: parseNullablePrice(it.prices.sams) }
    : { costco: null, sams: null };

  const dictPrices = isPlainObject(it.dictPrices)
    ? { costco: parseNullablePrice(it.dictPrices.costco), sams: parseNullablePrice(it.dictPrices.sams) }
    : { costco: null, sams: null };

  const tags = isPlainObject(it.tags)
    ? {
        costco: typeof it.tags.costco === 'string' ? it.tags.costco.slice(0, 80) : 'Unpriced',
        sams: typeof it.tags.sams === 'string' ? it.tags.sams.slice(0, 80) : 'Unpriced'
      }
    : { costco: 'Unpriced', sams: 'Unpriced' };

  const updatedAt = toTimestamp(it.updatedAt);
  const createdAt = toTimestamp(it.createdAt) || updatedAt;

  return {
    id: it.id.trim().slice(0, 100),
    name,
    note: typeof it.note === 'string' ? it.note.trim().slice(0, 300) : '',
    qty,
    checked: Boolean(it.checked),
    needsReview: Boolean(it.needsReview),
    isEstimatedUnknown: Boolean(it.isEstimatedUnknown),
    sizeDiff: typeof it.sizeDiff === 'string' && it.sizeDiff.trim() ? it.sizeDiff.trim().slice(0, 80) : null,
    zones,
    prices,
    dictPrices,
    tags,
    updatedAt,
    createdAt
  };
}

export function normalizeState(raw, opts) {
  const src = isPlainObject(raw) ? raw : {};
  const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
  const pruneCutoff = now - TOMBSTONE_TTL_MS;

  const rawItems = Array.isArray(src.items) ? src.items : [];
  const items = [];
  const seenIds = new Set();
  for (let i = 0; i < rawItems.length && items.length < MAX_ITEMS; i++) {
    const clean = sanitizeItem(rawItems[i]);
    if (clean && !seenIds.has(clean.id)) {
      seenIds.add(clean.id);
      items.push(clean);
    }
  }

  const deletedIds = {};
  if (isPlainObject(src.deletedIds)) {
    const delKeys = Object.keys(src.deletedIds);
    for (let i = 0; i < delKeys.length; i++) {
      const id = delKeys[i];
      const ts = toTimestamp(src.deletedIds[id]);
      if (ts > 0 && ts >= pruneCutoff) {
        deletedIds[id] = ts;
      }
    }
  }

  const coords = {
    costco: sanitizeCoordsMap(src.coords && src.coords.costco),
    sams: sanitizeCoordsMap(src.coords && src.coords.sams)
  };
  const customDict = {
    costco: sanitizeDictMap(src.customDict && src.customDict.costco),
    sams: sanitizeDictMap(src.customDict && src.customDict.sams)
  };
  const priceMem = {
    costco: sanitizePriceMap(src.priceMem && src.priceMem.costco),
    sams: sanitizePriceMap(src.priceMem && src.priceMem.sams)
  };
  const availMem = {
    costco: sanitizeAvailMap(src.availMem && src.availMem.costco),
    sams: sanitizeAvailMap(src.availMem && src.availMem.sams)
  };

  const rawMeta = isPlainObject(src.meta) ? src.meta : {};
  const pruneMetaMap = (metaStoreMap, activeStoreMap) => {
    const clean = sanitizeTimestampMap(metaStoreMap);
    const out = {};
    const keys = Object.keys(clean);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (hasOwn(activeStoreMap, k) || clean[k] >= pruneCutoff) {
        out[k] = clean[k];
      }
    }
    return out;
  };

  const meta = {
    coords: {
      costco: toTimestamp(rawMeta.coords && rawMeta.coords.costco),
      sams: toTimestamp(rawMeta.coords && rawMeta.coords.sams)
    },
    coordsZones: {
      costco: sanitizeTimestampMap(rawMeta.coordsZones && rawMeta.coordsZones.costco),
      sams: sanitizeTimestampMap(rawMeta.coordsZones && rawMeta.coordsZones.sams)
    },
    samsMirrored: toTimestamp(rawMeta.samsMirrored),
    samsScanAndGo: toTimestamp(rawMeta.samsScanAndGo),
    customDict: {
      costco: pruneMetaMap(rawMeta.customDict && rawMeta.customDict.costco, customDict.costco),
      sams: pruneMetaMap(rawMeta.customDict && rawMeta.customDict.sams, customDict.sams)
    },
    priceMem: {
      costco: pruneMetaMap(rawMeta.priceMem && rawMeta.priceMem.costco, priceMem.costco),
      sams: pruneMetaMap(rawMeta.priceMem && rawMeta.priceMem.sams, priceMem.sams)
    },
    availMem: {
      costco: pruneMetaMap(rawMeta.availMem && rawMeta.availMem.costco, availMem.costco),
      sams: pruneMetaMap(rawMeta.availMem && rawMeta.availMem.sams, availMem.sams)
    }
  };

  return {
    listEpoch: toTimestamp(src.listEpoch),
    items,
    deletedIds,
    coords,
    samsMirrored: Boolean(src.samsMirrored),
    samsScanAndGo: Boolean(src.samsScanAndGo),
    customDict,
    priceMem,
    availMem,
    meta
  };
}

function mergeKeyedStoreMap(localMap, remoteMap, localMeta, remoteMeta, pruneCutoff) {
  const merged = {};
  const mergedMeta = {};
  const allKeys = new Set([
    ...Object.keys(localMap),
    ...Object.keys(remoteMap),
    ...Object.keys(localMeta),
    ...Object.keys(remoteMeta)
  ]);

  allKeys.forEach((k) => {
    const hasL = hasOwn(localMap, k);
    const hasR = hasOwn(remoteMap, k);
    const tsL = toTimestamp(localMeta[k]) || (hasL ? 1 : 0);
    const tsR = toTimestamp(remoteMeta[k]) || (hasR ? 1 : 0);

    let winnerSide;
    let winnerTs;
    if (tsL > tsR) {
      winnerSide = 'local';
      winnerTs = tsL;
    } else if (tsR > tsL) {
      winnerSide = 'remote';
      winnerTs = tsR;
    } else {
      // Tie-break deterministically: prefer present value over absent, else remote
      if (hasR && !hasL) winnerSide = 'remote';
      else if (hasL && !hasR) winnerSide = 'local';
      else winnerSide = 'remote';
      winnerTs = Math.max(tsL, tsR);
    }

    const winnerHas = winnerSide === 'local' ? hasL : hasR;
    const winnerVal = winnerSide === 'local' ? localMap[k] : remoteMap[k];

    if (winnerHas) {
      merged[k] = deepClone(winnerVal);
      if (winnerTs > 1) mergedMeta[k] = winnerTs;
    } else if (winnerTs > 1 && winnerTs >= pruneCutoff) {
      // Keep deletion/reset tombstone until TTL expires
      mergedMeta[k] = winnerTs;
    }
  });

  return { map: merged, meta: mergedMeta };
}

function mergeStoreCoords(localCoords, remoteCoords, localStoreTs, remoteStoreTs, localZoneMeta, remoteZoneMeta) {
  const merged = {};
  const mergedZoneMeta = {};
  const allZones = new Set([
    ...Object.keys(localCoords),
    ...Object.keys(remoteCoords)
  ]);

  allZones.forEach((zid) => {
    const hasL = hasOwn(localCoords, zid);
    const hasR = hasOwn(remoteCoords, zid);
    const tsL = Math.max(toTimestamp(localZoneMeta[zid]), localStoreTs) || (hasL ? 1 : 0);
    const tsR = Math.max(toTimestamp(remoteZoneMeta[zid]), remoteStoreTs) || (hasR ? 1 : 0);

    if (hasL && (!hasR || tsL > tsR)) {
      merged[zid] = deepClone(localCoords[zid]);
      const zTs = toTimestamp(localZoneMeta[zid]);
      if (zTs > 0) mergedZoneMeta[zid] = zTs;
    } else if (hasR) {
      merged[zid] = deepClone(remoteCoords[zid]);
      const zTs = toTimestamp(remoteZoneMeta[zid]);
      if (zTs > 0) mergedZoneMeta[zid] = zTs;
    }
  });

  return {
    coords: merged,
    storeTs: Math.max(localStoreTs, remoteStoreTs),
    zoneMeta: mergedZoneMeta
  };
}

/**
 * Deterministic conflict-free state merge for household live sync.
 * Pure function — never mutates inputs.
 */
export function mergeStates(localState, remoteState, opts) {
  const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
  const pruneCutoff = now - TOMBSTONE_TTL_MS;

  const L = normalizeState(localState, { now });
  const R = normalizeState(remoteState, { now });

  // 1. Merge active shopping list (respecting listEpoch replacement)
  let listEpoch;
  let mergedItems = [];
  let mergedDeletedIds = {};

  if (L.listEpoch !== R.listEpoch) {
    const winner = L.listEpoch > R.listEpoch ? L : R;
    listEpoch = winner.listEpoch;
    mergedItems = deepClone(winner.items);
    mergedDeletedIds = deepClone(winner.deletedIds);
  } else {
    listEpoch = L.listEpoch;

    // Union tombstones and prune > 30 days
    const delKeySet = new Set([
      ...Object.keys(L.deletedIds),
      ...Object.keys(R.deletedIds)
    ]);
    delKeySet.forEach((id) => {
      const ts = Math.max(toTimestamp(L.deletedIds[id]), toTimestamp(R.deletedIds[id]));
      if (ts > 0 && ts >= pruneCutoff) {
        mergedDeletedIds[id] = ts;
      }
    });

    const localById = new Map();
    const remoteById = new Map();
    const orderedIds = [];
    const seen = new Set();

    for (let i = 0; i < L.items.length; i++) {
      const it = L.items[i];
      localById.set(it.id, it);
      if (!seen.has(it.id)) {
        seen.add(it.id);
        orderedIds.push(it.id);
      }
    }
    for (let i = 0; i < R.items.length; i++) {
      const it = R.items[i];
      remoteById.set(it.id, it);
      if (!seen.has(it.id)) {
        seen.add(it.id);
        orderedIds.push(it.id);
      }
    }

    for (let i = 0; i < orderedIds.length && mergedItems.length < MAX_ITEMS; i++) {
      const id = orderedIds[i];
      const itemL = localById.get(id) || null;
      const itemR = remoteById.get(id) || null;
      const delTs = toTimestamp(mergedDeletedIds[id]);

      let chosen;
      if (itemL && itemR) {
        const tsL = toTimestamp(itemL.updatedAt) || toTimestamp(itemL.createdAt);
        const tsR = toTimestamp(itemR.updatedAt) || toTimestamp(itemR.createdAt);
        if (tsL > tsR) {
          chosen = itemL;
        } else if (tsR > tsL) {
          chosen = itemR;
        } else if (itemL.checked !== itemR.checked) {
          // Deterministic tie-break on exact same millisecond: checked wins
          chosen = itemL.checked ? itemL : itemR;
        } else {
          chosen = itemR;
        }
      } else {
        chosen = itemL || itemR;
      }

      const chosenTs = toTimestamp(chosen.updatedAt) || toTimestamp(chosen.createdAt);
      if (delTs > 0 && delTs >= chosenTs) {
        // Deleted at or after its last update -> keep tombstone, omit item
        continue;
      }
      if (delTs > 0 && chosenTs > delTs) {
        // Resurrected (e.g. Undo delete) after deletion -> clear tombstone
        delete mergedDeletedIds[id];
      }
      mergedItems.push(deepClone(chosen));
    }
  }

  // 2. Merge Sam's Club booleans (always merged by newest timestamp, independent of listEpoch)
  const mirroredTsL = toTimestamp(L.meta.samsMirrored);
  const mirroredTsR = toTimestamp(R.meta.samsMirrored);
  let samsMirrored;
  let samsMirroredTs;
  let mirroredWinner = 'tie';
  if (mirroredTsL > mirroredTsR) {
    samsMirrored = L.samsMirrored;
    samsMirroredTs = mirroredTsL;
    mirroredWinner = 'local';
  } else if (mirroredTsR > mirroredTsL) {
    samsMirrored = R.samsMirrored;
    samsMirroredTs = mirroredTsR;
    mirroredWinner = 'remote';
  } else {
    samsMirrored = R.samsMirrored;
    samsMirroredTs = Math.max(mirroredTsL, mirroredTsR);
    mirroredWinner = 'remote';
  }

  const scanTsL = toTimestamp(L.meta.samsScanAndGo);
  const scanTsR = toTimestamp(R.meta.samsScanAndGo);
  let samsScanAndGo;
  let samsScanAndGoTs;
  if (scanTsL > scanTsR) {
    samsScanAndGo = L.samsScanAndGo;
    samsScanAndGoTs = scanTsL;
  } else if (scanTsR > scanTsL) {
    samsScanAndGo = R.samsScanAndGo;
    samsScanAndGoTs = scanTsR;
  } else {
    samsScanAndGo = R.samsScanAndGo;
    samsScanAndGoTs = Math.max(scanTsL, scanTsR);
  }

  // 3. Merge per-store coords
  const costcoCoordsRes = mergeStoreCoords(
    L.coords.costco,
    R.coords.costco,
    toTimestamp(L.meta.coords.costco),
    toTimestamp(R.meta.coords.costco),
    L.meta.coordsZones.costco,
    R.meta.coordsZones.costco
  );

  let samsCoordsRes;
  if (L.samsMirrored !== R.samsMirrored) {
    // Orientation flipped on one phone: take full Sam's coords from the orientation winner
    const winner = mirroredWinner === 'local' ? L : R;
    if (Object.keys(winner.coords.sams).length > 0) {
      samsCoordsRes = {
        coords: deepClone(winner.coords.sams),
        storeTs: Math.max(toTimestamp(winner.meta.coords.sams), samsMirroredTs),
        zoneMeta: deepClone(winner.meta.coordsZones.sams)
      };
    } else {
      samsCoordsRes = mergeStoreCoords(
        L.coords.sams,
        R.coords.sams,
        toTimestamp(L.meta.coords.sams),
        toTimestamp(R.meta.coords.sams),
        L.meta.coordsZones.sams,
        R.meta.coordsZones.sams
      );
    }
  } else {
    samsCoordsRes = mergeStoreCoords(
      L.coords.sams,
      R.coords.sams,
      toTimestamp(L.meta.coords.sams),
      toTimestamp(R.meta.coords.sams),
      L.meta.coordsZones.sams,
      R.meta.coordsZones.sams
    );
  }

  // 4. Merge per-store dictionaries, price memory, and availability memory
  const mergedCustomDict = { costco: {}, sams: {} };
  const mergedCustomDictMeta = { costco: {}, sams: {} };
  const mergedPriceMem = { costco: {}, sams: {} };
  const mergedPriceMemMeta = { costco: {}, sams: {} };
  const mergedAvailMem = { costco: {}, sams: {} };
  const mergedAvailMemMeta = { costco: {}, sams: {} };

  for (let i = 0; i < STORES.length; i++) {
    const st = STORES[i];
    const dRes = mergeKeyedStoreMap(
      L.customDict[st], R.customDict[st],
      L.meta.customDict[st], R.meta.customDict[st],
      pruneCutoff
    );
    mergedCustomDict[st] = dRes.map;
    mergedCustomDictMeta[st] = dRes.meta;

    const pRes = mergeKeyedStoreMap(
      L.priceMem[st], R.priceMem[st],
      L.meta.priceMem[st], R.meta.priceMem[st],
      pruneCutoff
    );
    mergedPriceMem[st] = pRes.map;
    mergedPriceMemMeta[st] = pRes.meta;

    const aRes = mergeKeyedStoreMap(
      L.availMem[st], R.availMem[st],
      L.meta.availMem[st], R.meta.availMem[st],
      pruneCutoff
    );
    mergedAvailMem[st] = aRes.map;
    mergedAvailMemMeta[st] = aRes.meta;
  }

  return {
    listEpoch,
    items: mergedItems,
    deletedIds: mergedDeletedIds,
    coords: {
      costco: costcoCoordsRes.coords,
      sams: samsCoordsRes.coords
    },
    samsMirrored,
    samsScanAndGo,
    customDict: mergedCustomDict,
    priceMem: mergedPriceMem,
    availMem: mergedAvailMem,
    meta: {
      coords: {
        costco: costcoCoordsRes.storeTs,
        sams: samsCoordsRes.storeTs
      },
      coordsZones: {
        costco: costcoCoordsRes.zoneMeta,
        sams: samsCoordsRes.zoneMeta
      },
      samsMirrored: samsMirroredTs,
      samsScanAndGo: samsScanAndGoTs,
      customDict: mergedCustomDictMeta,
      priceMem: mergedPriceMemMeta,
      availMem: mergedAvailMemMeta
    }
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
  if (st.items !== undefined && !Array.isArray(st.items)) {
    return { ok: false, error: 'invalid_items' };
  }
  if (Array.isArray(st.items) && st.items.length > MAX_ITEMS) {
    return { ok: false, error: 'too_many_items' };
  }
  if (st.deletedIds !== undefined && !isPlainObject(st.deletedIds)) {
    return { ok: false, error: 'invalid_deleted_ids' };
  }
  if (st.coords !== undefined && !isPlainObject(st.coords)) {
    return { ok: false, error: 'invalid_coords' };
  }
  if (st.customDict !== undefined && !isPlainObject(st.customDict)) {
    return { ok: false, error: 'invalid_custom_dict' };
  }
  if (st.priceMem !== undefined && !isPlainObject(st.priceMem)) {
    return { ok: false, error: 'invalid_price_mem' };
  }
  if (st.availMem !== undefined && !isPlainObject(st.availMem)) {
    return { ok: false, error: 'invalid_avail_mem' };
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

  if (!isAuthorized(request, env)) {
    return jsonResponse(request, env, 401, { error: 'unauthorized' }, {
      'WWW-Authenticate': 'Bearer realm="AisleLooper"'
    });
  }

  if (!env || !env.AISLELOOPER_KV) {
    return jsonResponse(request, env, 503, { error: 'kv_not_configured' });
  }

  // Fast reject via Content-Length if oversized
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
    // Concurrent push from another phone: merge server-side so neither phone's edits are lost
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
