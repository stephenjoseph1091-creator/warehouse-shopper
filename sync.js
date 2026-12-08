// =============================================================================
// AisleLooper (aislelooper.com) — Offline-First Household Live Sync Engine
// Classic browser script attaching `window.ClubShopper.Sync`
// Load order: maps.js -> parser.js -> pricing.js -> sync.js -> app.js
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
    META: 'aislelooper_sync_meta'
  };

  const DEFAULT_ENDPOINT = '/api/sync';
  const DEFAULT_DEBOUNCE_MS = 700;
  const DEFAULT_POLL_INTERVAL_MS = 12000;
  const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
  const MAX_ITEMS = 500;
  const STORES = ['costco', 'sams'];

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
  // 3. STATE SANITIZATION & DETERMINISTIC CONFLICT-FREE MERGE
  //    (Mirrors functions/api/sync.js 100%)
  // ---------------------------------------------------------------------------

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
    const zoneMap = CS.ZONE_MAP || null;
    const keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const val = typeof raw[k] === 'string' ? raw[k].trim() : '';
      if (val && (!zoneMap || zoneMap[val])) {
        out[k] = val;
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

  function parseNullablePrice(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(2)) : null;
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
      name: name,
      note: typeof it.note === 'string' ? it.note.trim().slice(0, 300) : '',
      qty: qty,
      checked: Boolean(it.checked),
      needsReview: Boolean(it.needsReview),
      isEstimatedUnknown: Boolean(it.isEstimatedUnknown),
      sizeDiff: typeof it.sizeDiff === 'string' && it.sizeDiff.trim() ? it.sizeDiff.trim().slice(0, 80) : null,
      zones: zones,
      prices: prices,
      dictPrices: dictPrices,
      tags: tags,
      updatedAt: updatedAt,
      createdAt: createdAt
    };
  }

  function normalizeState(raw, opts) {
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
    function pruneMetaMap(metaStoreMap, activeStoreMap) {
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
    }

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
      items: items,
      deletedIds: deletedIds,
      coords: coords,
      samsMirrored: Boolean(src.samsMirrored),
      samsScanAndGo: Boolean(src.samsScanAndGo),
      customDict: customDict,
      priceMem: priceMem,
      availMem: availMem,
      meta: meta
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

    allKeys.forEach(function (k) {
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

    allZones.forEach(function (zid) {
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
   * Deterministic conflict-free state merge (pure function).
   * Matches functions/api/sync.js mergeStates() semantics 100%.
   */
  function mergeStates(localState, remoteState, opts) {
    const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
    const pruneCutoff = now - TOMBSTONE_TTL_MS;

    const L = normalizeState(localState, { now: now });
    const R = normalizeState(remoteState, { now: now });

    // 1. Merge active shopping list (listEpoch replacement vs per-item LWW + tombstones)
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

      const delKeySet = new Set([
        ...Object.keys(L.deletedIds),
        ...Object.keys(R.deletedIds)
      ]);
      delKeySet.forEach(function (id) {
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
            chosen = itemL.checked ? itemL : itemR;
          } else {
            chosen = itemR;
          }
        } else {
          chosen = itemL || itemR;
        }

        const chosenTs = toTimestamp(chosen.updatedAt) || toTimestamp(chosen.createdAt);
        if (delTs > 0 && delTs >= chosenTs) {
          continue;
        }
        if (delTs > 0 && chosenTs > delTs) {
          delete mergedDeletedIds[id];
        }
        mergedItems.push(deepClone(chosen));
      }
    }

    // 2. Sam's Club orientation & Scan & Go toggles
    const mirroredTsL = toTimestamp(L.meta.samsMirrored);
    const mirroredTsR = toTimestamp(R.meta.samsMirrored);
    let samsMirrored;
    let samsMirroredTs;
    let mirroredWinner = 'remote';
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

    // 3. Per-store map coordinates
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

    // 4. Per-store customDict, priceMem, availMem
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
      listEpoch: listEpoch,
      items: mergedItems,
      deletedIds: mergedDeletedIds,
      coords: {
        costco: costcoCoordsRes.coords,
        sams: samsCoordsRes.coords
      },
      samsMirrored: samsMirrored,
      samsScanAndGo: samsScanAndGo,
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

  // ---------------------------------------------------------------------------
  // 4. SEMANTIC DIFF & AUTOMATIC TIMESTAMPING (SNAPSHOT DIFFING)
  // ---------------------------------------------------------------------------

  function itemVisiblyEqual(a, b) {
    if (!a || !b) return false;
    return (
      a.id === b.id &&
      a.name === b.name &&
      a.note === b.note &&
      a.qty === b.qty &&
      Boolean(a.checked) === Boolean(b.checked) &&
      Boolean(a.needsReview) === Boolean(b.needsReview) &&
      a.sizeDiff === b.sizeDiff &&
      a.zones.costco === b.zones.costco &&
      a.zones.sams === b.zones.sams &&
      a.prices.costco === b.prices.costco &&
      a.prices.sams === b.prices.sams
    );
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
    const itemsSig = s.items.map(function (it) {
      return [
        it.id,
        it.name,
        it.note,
        it.qty,
        it.checked ? 1 : 0,
        it.needsReview ? 1 : 0,
        it.sizeDiff || '',
        it.zones.costco,
        it.zones.sams,
        it.prices.costco,
        it.prices.sams
      ];
    });
    return JSON.stringify({
      listEpoch: s.listEpoch,
      items: itemsSig,
      coordsC: sortedKeySignature(s.coords.costco),
      coordsS: sortedKeySignature(s.coords.sams),
      samsMirrored: s.samsMirrored,
      samsScanAndGo: s.samsScanAndGo,
      dictC: sortedKeySignature(s.customDict.costco),
      dictS: sortedKeySignature(s.customDict.sams),
      priceC: sortedKeySignature(s.priceMem.costco),
      priceS: sortedKeySignature(s.priceMem.sams),
      availC: sortedKeySignature(s.availMem.costco),
      availS: sortedKeySignature(s.availMem.sams)
    });
  }

  function statesVisiblyEqual(a, b) {
    return stateVisibleSignature(a) === stateVisibleSignature(b);
  }

  function diffKeyedMap(prevMap, nextMap, prevMeta, nextMeta, now) {
    const outMeta = Object.assign({}, prevMeta, nextMeta);
    const allKeys = new Set([...Object.keys(prevMap), ...Object.keys(nextMap)]);
    allKeys.forEach(function (k) {
      const hadPrev = hasOwn(prevMap, k);
      const hasNext = hasOwn(nextMap, k);
      if (hadPrev !== hasNext || (hasNext && prevMap[k] !== nextMap[k])) {
        if (!toTimestamp(nextMeta[k]) || toTimestamp(nextMeta[k]) <= toTimestamp(prevMeta[k])) {
          outMeta[k] = now;
        }
      }
    });
    return outMeta;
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

    // Explicit local tracking buffers for app.js helpers
    let trackedListEpoch = 0;
    let trackedDeletedIds = {};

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
        if (isPlainObject(parsed.trackedDeletedIds)) trackedDeletedIds = sanitizeTimestampMap(parsed.trackedDeletedIds);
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
        trackedDeletedIds: trackedDeletedIds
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
      const norm = normalizeState(rawState, { now: now });

      // Apply tracked listEpoch & deletions if rawState didn't specify newer ones
      if (replaceList) {
        const nextEpoch = Math.max(now, trackedListEpoch + 1, norm.listEpoch + 1);
        trackedListEpoch = nextEpoch;
        trackedDeletedIds = {};
        norm.listEpoch = nextEpoch;
        norm.deletedIds = {};
      } else {
        if (norm.listEpoch > trackedListEpoch) {
          trackedListEpoch = norm.listEpoch;
        } else if (trackedListEpoch > norm.listEpoch) {
          norm.listEpoch = trackedListEpoch;
        }
      }

      const prev = lastSnapshot;
      const sameEpoch = Boolean(prev && prev.listEpoch === norm.listEpoch);

      // Carry forward tracked tombstones on same epoch
      if (sameEpoch) {
        const pruneCutoff = now - TOMBSTONE_TTL_MS;
        const carryDel = Object.assign({}, prev.deletedIds, trackedDeletedIds, norm.deletedIds);
        const cleanDel = {};
        Object.keys(carryDel).forEach(function (id) {
          const ts = toTimestamp(carryDel[id]);
          if (ts > 0 && ts >= pruneCutoff) cleanDel[id] = ts;
        });
        norm.deletedIds = cleanDel;
      }

      // Diff items against lastSnapshot to auto-stamp updatedAt and detect deletions/resurrections
      const prevById = new Map();
      if (prev && sameEpoch) {
        for (let i = 0; i < prev.items.length; i++) {
          prevById.set(prev.items[i].id, prev.items[i]);
        }
      }

      const nextIds = new Set();
      for (let i = 0; i < norm.items.length; i++) {
        const it = norm.items[i];
        nextIds.add(it.id);
        const prevItem = prevById.get(it.id) || null;
        if (!prevItem) {
          // Brand-new item (or resurrected after undo-delete)
          const delTs = toTimestamp(norm.deletedIds[it.id]);
          if (delTs > 0) {
            it.updatedAt = Math.max(now, delTs + 1, it.updatedAt);
            delete norm.deletedIds[it.id];
            delete trackedDeletedIds[it.id];
          } else if (it.updatedAt === 0) {
            it.updatedAt = now;
          }
          if (it.createdAt === 0) it.createdAt = it.updatedAt;
        } else if (!itemVisiblyEqual(prevItem, it)) {
          // Item mutated locally
          if (it.updatedAt <= prevItem.updatedAt) {
            it.updatedAt = Math.max(now, prevItem.updatedAt + 1);
          }
        } else if (it.updatedAt === 0 && prevItem.updatedAt > 0) {
          it.updatedAt = prevItem.updatedAt;
          if (it.createdAt === 0) it.createdAt = prevItem.createdAt;
        }
      }

      // Items present in prev snapshot but missing now (same epoch) => record tombstone
      if (prev && sameEpoch && !replaceList) {
        for (let i = 0; i < prev.items.length; i++) {
          const oldId = prev.items[i].id;
          if (!nextIds.has(oldId) && !norm.deletedIds[oldId]) {
            norm.deletedIds[oldId] = now;
            trackedDeletedIds[oldId] = now;
          }
        }
      }

      // Diff store settings & keyed maps against lastSnapshot
      if (prev) {
        // Sam's booleans
        norm.meta.samsMirrored = Math.max(norm.meta.samsMirrored, prev.meta.samsMirrored);
        if (norm.samsMirrored !== prev.samsMirrored && norm.meta.samsMirrored <= prev.meta.samsMirrored) {
          norm.meta.samsMirrored = Math.max(now, prev.meta.samsMirrored + 1);
          norm.meta.coords.sams = Math.max(now, prev.meta.coords.sams + 1);
        }

        norm.meta.samsScanAndGo = Math.max(norm.meta.samsScanAndGo, prev.meta.samsScanAndGo);
        if (norm.samsScanAndGo !== prev.samsScanAndGo && norm.meta.samsScanAndGo <= prev.meta.samsScanAndGo) {
          norm.meta.samsScanAndGo = Math.max(now, prev.meta.samsScanAndGo + 1);
        }

        // Per-store coords & per-zone coordsZones
        for (let sIdx = 0; sIdx < STORES.length; sIdx++) {
          const st = STORES[sIdx];
          norm.meta.coords[st] = Math.max(norm.meta.coords[st], prev.meta.coords[st]);
          const mergedZoneMeta = Object.assign({}, prev.meta.coordsZones[st], norm.meta.coordsZones[st]);
          const zKeys = new Set([...Object.keys(prev.coords[st]), ...Object.keys(norm.coords[st])]);
          zKeys.forEach(function (zid) {
            const pPt = prev.coords[st][zid];
            const nPt = norm.coords[st][zid];
            const changed = !pPt || !nPt || pPt.x !== nPt.x || pPt.y !== nPt.y;
            if (changed && (!toTimestamp(norm.meta.coordsZones[st][zid]) || toTimestamp(norm.meta.coordsZones[st][zid]) <= toTimestamp(prev.meta.coordsZones[st][zid]))) {
              mergedZoneMeta[zid] = now;
            }
          });
          norm.meta.coordsZones[st] = mergedZoneMeta;

          // Keyed store maps
          norm.meta.customDict[st] = diffKeyedMap(
            prev.customDict[st], norm.customDict[st],
            prev.meta.customDict[st], norm.meta.customDict[st],
            now
          );
          norm.meta.priceMem[st] = diffKeyedMap(
            prev.priceMem[st], norm.priceMem[st],
            prev.meta.priceMem[st], norm.meta.priceMem[st],
            now
          );
          norm.meta.availMem[st] = diffKeyedMap(
            prev.availMem[st], norm.availMem[st],
            prev.meta.availMem[st], norm.meta.availMem[st],
            now
          );
        }
      } else {
        // First snapshot ever: preserve explicit timestamps, stamp non-empty keyed overrides
        for (let sIdx = 0; sIdx < STORES.length; sIdx++) {
          const st = STORES[sIdx];
          ['customDict', 'priceMem', 'availMem'].forEach(function (mapName) {
            const mapObj = norm[mapName][st];
            const metaObj = norm.meta[mapName][st];
            Object.keys(mapObj).forEach(function (k) {
              if (!metaObj[k]) metaObj[k] = now;
            });
          });
        }
      }

      return norm;
    }

    function bumpListEpoch(ts) {
      const next = Math.max(toTimestamp(ts) || Date.now(), trackedListEpoch + 1);
      trackedListEpoch = next;
      trackedDeletedIds = {};
      persistMeta();
      return next;
    }

    function recordDeletion(itemId, ts) {
      if (typeof itemId !== 'string' || !itemId.trim()) return;
      trackedDeletedIds[itemId.trim()] = toTimestamp(ts) || Date.now();
      persistMeta();
    }

    function touchItem(item, ts) {
      if (!isPlainObject(item)) return item;
      const stamp = toTimestamp(ts) || Date.now();
      item.updatedAt = Math.max(stamp, toTimestamp(item.updatedAt) + 1);
      if (!toTimestamp(item.createdAt)) item.createdAt = item.updatedAt;
      return item;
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
          // No newer local edits occurred while PUT was in-flight
          pendingChanges = false;
          pendingState = null;
          lastSnapshot = serverState;
          trackedListEpoch = Math.max(trackedListEpoch, serverState.listEpoch);
          trackedDeletedIds = deepClone(serverState.deletedIds);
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
          // Newer local edits arrived while PUT was in-flight -> merge them on top and re-push!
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

    function flush() {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      return executePush();
    }

    // -------------------------------------------------------------------------
    // PULL (LOAD, VISIBILITYCHANGE, ONLINE, 12s VISIBLE POLL)
    // -------------------------------------------------------------------------

    async function pull(localState) {
      if (!isPaired()) return { skipped: true, reason: 'unpaired' };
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

        // Server KV is empty: seed it if local has any data or pending changes
        if (serverRev === 0 || !isPlainObject(data.state)) {
          rev = 0;
          lastSnapshot = deepClone(preparedLocal);
          persistMeta();
          const hasLocalContent =
            preparedLocal.items.length > 0 ||
            Object.keys(preparedLocal.customDict.costco).length > 0 ||
            Object.keys(preparedLocal.customDict.sams).length > 0 ||
            Object.keys(preparedLocal.priceMem.costco).length > 0 ||
            Object.keys(preparedLocal.priceMem.sams).length > 0 ||
            Object.keys(preparedLocal.availMem.costco).length > 0 ||
            Object.keys(preparedLocal.availMem.sams).length > 0;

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
        trackedListEpoch = Math.max(trackedListEpoch, merged.listEpoch);
        trackedDeletedIds = deepClone(merged.deletedIds);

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
      trackedDeletedIds = {};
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
      // Strip any existing hash fragment on base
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

    // Load persisted metadata immediately on script boot
    loadPersistedMeta();
    if (isPaired()) {
      syncStateStr = isOnline() ? 'synced' : 'offline';
    }

    return {
      STORAGE_KEYS: SYNC_STORAGE_KEYS,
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
      touchItem: touchItem,
      createEngine: createSyncEngine
    };
  }

  CS.Sync = createSyncEngine();
})(typeof window !== 'undefined' ? window : globalThis);
