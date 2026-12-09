// =============================================================================
// AisleLooper — Offline-First iOS Safari Barcode Decoder (barcode.js)
// Works natively in iOS Safari (no window.BarcodeDetector required, 0 CDNs!)
// Decodes UPC-A (12), EAN-13 (13), and EAN-8 (8) — including Costco
// variable-weight meat/produce barcodes (2XXXXX...) — from live getUserMedia
// video frames or photo canvases using adaptive local thresholding, normalized
// 4-run L/G/R pattern matching, bidirectional scanlines, and strict GS1
// modulo-10 checksum verification.
//
// Attaches to: window.ClubShopper.Barcode
// =============================================================================

(function (global) {
  'use strict';

  const CS = (global.ClubShopper = global.ClubShopper || {});

  // Exact 4-run module widths (sum = 7 modules each) for EAN-13 / UPC-A / EAN-8
  // L-codes (odd parity, start with space-bar-space-bar)
  const L_CODES = [
    [3, 2, 1, 1], // 0
    [2, 2, 2, 1], // 1
    [2, 1, 2, 2], // 2
    [1, 4, 1, 1], // 3
    [1, 1, 3, 2], // 4
    [1, 2, 3, 1], // 5
    [1, 1, 1, 4], // 6
    [1, 3, 1, 2], // 7
    [1, 2, 1, 3], // 8
    [3, 1, 1, 2]  // 9
  ];

  // G-codes (even parity — exact reverse of L-codes)
  const G_CODES = L_CODES.map(function (c) {
    return [c[3], c[2], c[1], c[0]];
  });

  // R-codes (right half, bar-space-bar-space — identical widths to L-codes)
  const R_CODES = L_CODES;

  // EAN-13 first-digit parity table for the 6 left digits (0 = L, 1 = G)
  const FIRST_DIGIT_PARITY = {
    '000000': 0, // UPC-A!
    '001011': 1,
    '001101': 2,
    '001110': 3,
    '010011': 4,
    '011001': 5,
    '011100': 6,
    '010101': 7,
    '010110': 8,
    '011010': 9
  };

  function verifyGs1Checksum(digits) {
    const len = digits.length;
    if (len !== 13 && len !== 12 && len !== 8) return false;
    let sum = 0;
    // Standard GS1: from right-to-left excluding check digit, multiply alternating by 3, 1, 3, 1...
    for (let i = len - 2, pos = 0; i >= 0; i--, pos++) {
      const d = digits.charCodeAt(i) - 48;
      if (d < 0 || d > 9) return false;
      sum += pos % 2 === 0 ? d * 3 : d;
    }
    const expected = (10 - (sum % 10)) % 10;
    const actual = digits.charCodeAt(len - 1) - 48;
    return expected === actual;
  }

  /**
   * Match 4 consecutive run widths against L/G or R code tables using
   * normalized L1 distance (robust against camera blur & slight angle tilt).
   */
  function matchDigit(r0, r1, r2, r3, allowG) {
    const total = r0 + r1 + r2 + r3;
    if (total <= 0) return null;
    const scale = 7 / total;
    const n0 = r0 * scale;
    const n1 = r1 * scale;
    const n2 = r2 * scale;
    const n3 = r3 * scale;

    let bestDigit = -1;
    let bestParity = 0; // 0 = L/R, 1 = G
    let bestErr = 999;

    for (let d = 0; d < 10; d++) {
      const c = L_CODES[d];
      const errL =
        Math.abs(n0 - c[0]) +
        Math.abs(n1 - c[1]) +
        Math.abs(n2 - c[2]) +
        Math.abs(n3 - c[3]);
      // Also guard individual run max deviation to avoid ambiguous matches
      const maxDevL = Math.max(
        Math.abs(n0 - c[0]),
        Math.abs(n1 - c[1]),
        Math.abs(n2 - c[2]),
        Math.abs(n3 - c[3])
      );
      if (maxDevL < 0.72 && errL < bestErr) {
        bestErr = errL;
        bestDigit = d;
        bestParity = 0;
      }

      if (allowG) {
        const g = G_CODES[d];
        const errG =
          Math.abs(n0 - g[0]) +
          Math.abs(n1 - g[1]) +
          Math.abs(n2 - g[2]) +
          Math.abs(n3 - g[3]);
        const maxDevG = Math.max(
          Math.abs(n0 - g[0]),
          Math.abs(n1 - g[1]),
          Math.abs(n2 - g[2]),
          Math.abs(n3 - g[3])
        );
        if (maxDevG < 0.72 && errG < bestErr) {
          bestErr = errG;
          bestDigit = d;
          bestParity = 1;
        }
      }
    }

    if (bestDigit === -1 || bestErr > 1.55) return null;
    return { digit: bestDigit, parity: bestParity, err: bestErr };
  }

  /**
   * Convert a grayscale luminance row into alternating run-lengths using
   * adaptive local thresholding (sliding window mean via prefix sums) so
   * uneven warehouse lighting & glossy plastic wrap never defeat binarization.
   */
  function binarizeToRuns(luma, width, bias) {
    // Prefix sums for O(width) local mean
    const prefix = new Float64Array(width + 1);
    for (let x = 0; x < width; x++) {
      prefix[x + 1] = prefix[x] + luma[x];
    }

    const halfWin = Math.max(12, Math.floor(width * 0.045));
    const runs = [];
    const runIsBar = [];

    let currentBar = false;
    let runLen = 0;

    for (let x = 0; x < width; x++) {
      const lo = x - halfWin < 0 ? 0 : x - halfWin;
      const hi = x + halfWin + 1 > width ? width : x + halfWin + 1;
      const localMean = (prefix[hi] - prefix[lo]) / (hi - lo);
      const isBar = luma[x] < localMean - bias;

      if (x === 0) {
        currentBar = isBar;
        runLen = 1;
      } else if (isBar === currentBar) {
        runLen++;
      } else {
        runs.push(runLen);
        runIsBar.push(currentBar);
        currentBar = isBar;
        runLen = 1;
      }
    }
    if (runLen > 0) {
      runs.push(runLen);
      runIsBar.push(currentBar);
    }

    return { runs: runs, runIsBar: runIsBar };
  }

  function isGuard3(r0, r1, r2) {
    const unit = (r0 + r1 + r2) / 3;
    if (unit < 0.8) return false;
    return (
      Math.abs(r0 - unit) <= unit * 0.55 &&
      Math.abs(r1 - unit) <= unit * 0.55 &&
      Math.abs(r2 - unit) <= unit * 0.55
    );
  }

  function isCenterGuard5(r0, r1, r2, r3, r4, refUnit) {
    const unit = (r0 + r1 + r2 + r3 + r4) / 5;
    if (unit < 0.8) return false;
    if (refUnit && (unit < refUnit * 0.55 || unit > refUnit * 1.65)) return false;
    return (
      Math.abs(r0 - unit) <= unit * 0.6 &&
      Math.abs(r1 - unit) <= unit * 0.6 &&
      Math.abs(r2 - unit) <= unit * 0.6 &&
      Math.abs(r3 - unit) <= unit * 0.6 &&
      Math.abs(r4 - unit) <= unit * 0.6
    );
  }

  /**
   * Attempt to decode an EAN-13 / UPC-A (59 runs) or EAN-8 (43 runs)
   * from an array of alternating runs.
   */
  function decodeFromRuns(runs, runIsBar) {
    const n = runs.length;

    // 1. Try EAN-13 / UPC-A (59 runs starting on a black bar)
    if (n >= 59) {
      for (let i = 0; i <= n - 59; i++) {
        if (!runIsBar[i]) continue;
        // Require quiet zone (white space before start guard) when present
        if (i > 0 && runs[i - 1] < (runs[i] + runs[i + 1] + runs[i + 2]) * 0.85) continue;

        if (!isGuard3(runs[i], runs[i + 1], runs[i + 2])) continue;
        const leftUnit = (runs[i] + runs[i + 1] + runs[i + 2]) / 3;

        // Center guard is at i + 3 + 24 = i + 27 (5 runs: space-bar-space-bar-space)
        if (!isCenterGuard5(runs[i + 27], runs[i + 28], runs[i + 29], runs[i + 30], runs[i + 31], leftUnit)) {
          continue;
        }
        // End guard is at i + 32 + 24 = i + 56 (3 runs: bar-space-bar)
        if (!isGuard3(runs[i + 56], runs[i + 57], runs[i + 58])) continue;

        // Decode 6 left digits (each 4 runs starting at i + 3)
        let parityBits = '';
        let leftDigits = '';
        let ok = true;
        let totalErr = 0;

        for (let d = 0; d < 6; d++) {
          const base = i + 3 + d * 4;
          const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], true);
          if (!m) {
            ok = false;
            break;
          }
          parityBits += String(m.parity);
          leftDigits += String(m.digit);
          totalErr += m.err;
        }
        if (!ok) continue;

        const firstDigit = FIRST_DIGIT_PARITY[parityBits];
        if (firstDigit === undefined) continue;

        // Decode 6 right digits (R-codes only, starting at i + 32)
        let rightDigits = '';
        for (let d = 0; d < 6; d++) {
          const base = i + 32 + d * 4;
          const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], false);
          if (!m) {
            ok = false;
            break;
          }
          rightDigits += String(m.digit);
          totalErr += m.err;
        }
        if (!ok) continue;

        const ean13 = String(firstDigit) + leftDigits + rightDigits;
        if (!verifyGs1Checksum(ean13)) continue;

        // UPC-A is EAN-13 with leading 0 -> return standard 12-digit UPC-A!
        const isUpcA = firstDigit === 0;
        return {
          code: isUpcA ? ean13.slice(1) : ean13,
          format: isUpcA ? 'upc_a' : 'ean_13',
          error: totalErr
        };
      }
    }

    // 2. Try EAN-8 (43 runs starting on a black bar)
    if (n >= 43) {
      for (let i = 0; i <= n - 43; i++) {
        if (!runIsBar[i]) continue;
        if (i > 0 && runs[i - 1] < (runs[i] + runs[i + 1] + runs[i + 2]) * 0.85) continue;

        if (!isGuard3(runs[i], runs[i + 1], runs[i + 2])) continue;
        const leftUnit = (runs[i] + runs[i + 1] + runs[i + 2]) / 3;

        // Center guard at i + 3 + 16 = i + 19 (5 runs)
        if (!isCenterGuard5(runs[i + 19], runs[i + 20], runs[i + 21], runs[i + 22], runs[i + 23], leftUnit)) {
          continue;
        }
        // End guard at i + 24 + 16 = i + 40 (3 runs)
        if (!isGuard3(runs[i + 40], runs[i + 41], runs[i + 42])) continue;

        let digits = '';
        let ok = true;
        let totalErr = 0;

        for (let d = 0; d < 4; d++) {
          const base = i + 3 + d * 4;
          const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], false);
          if (!m) { ok = false; break; }
          digits += String(m.digit);
          totalErr += m.err;
        }
        if (!ok) continue;

        for (let d = 0; d < 4; d++) {
          const base = i + 24 + d * 4;
          const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], false);
          if (!m) { ok = false; break; }
          digits += String(m.digit);
          totalErr += m.err;
        }
        if (!ok) continue;

        if (!verifyGs1Checksum(digits)) continue;
        return {
          code: digits,
          format: 'ean_8',
          error: totalErr
        };
      }
    }

    return null;
  }

  /**
   * Decode a single grayscale luminance row in BOTH forward and reverse
   * directions (handles upside-down packages!) across two contrast biases.
   */
  function decodeLumaRow(luma, width) {
    const biases = [5, 14];
    for (let b = 0; b < biases.length; b++) {
      const bin = binarizeToRuns(luma, width, biases[b]);
      const fwd = decodeFromRuns(bin.runs, bin.runIsBar);
      if (fwd) return fwd;

      // Reverse scanline for upside-down barcode
      const revRuns = bin.runs.slice().reverse();
      const revBars = bin.runIsBar.slice().reverse();
      const rev = decodeFromRuns(revRuns, revBars);
      if (rev) return rev;
    }
    return null;
  }

  /**
   * Decode RGBA ImageData (from a video frame or photo canvas) by sampling
   * multiple horizontal scanlines (with 3-row vertical averaging to reduce
   * camera sensor noise) inside the central targeting band.
   */
  function decodeImageData(imageData) {
    if (!imageData || !imageData.data || !imageData.width || !imageData.height) return null;
    const data = imageData.data;
    const w = imageData.width;
    const h = imageData.height;

    // Sample 9 horizontal scanlines spread across 22%..78% of the ROI height
    const fractions = [0.5, 0.44, 0.56, 0.37, 0.63, 0.3, 0.7, 0.23, 0.77];
    const luma = new Float32Array(w);
    const votes = {};
    let bestHit = null;

    for (let f = 0; f < fractions.length; f++) {
      const cy = Math.max(1, Math.min(h - 2, Math.floor(h * fractions[f])));
      // 3-row vertical average reduces thermal/sensor grain while preserving sharp vertical bars
      for (let x = 0; x < w; x++) {
        const i0 = ((cy - 1) * w + x) * 4;
        const i1 = (cy * w + x) * 4;
        const i2 = ((cy + 1) * w + x) * 4;
        const y0 = 0.299 * data[i0] + 0.587 * data[i0 + 1] + 0.114 * data[i0 + 2];
        const y1 = 0.299 * data[i1] + 0.587 * data[i1 + 1] + 0.114 * data[i1 + 2];
        const y2 = 0.299 * data[i2] + 0.587 * data[i2 + 1] + 0.114 * data[i2 + 2];
        luma[x] = (y0 + y1 + y2) / 3;
      }

      const hit = decodeLumaRow(luma, w);
      if (hit) {
        votes[hit.code] = (votes[hit.code] || 0) + 1;
        if (!bestHit || votes[hit.code] > votes[bestHit.code]) {
          bestHit = hit;
        }
        // Instant lock if 2 scanlines in the same frame agree!
        if (votes[hit.code] >= 2) {
          return hit;
        }
      }
    }

    return bestHit;
  }

  /**
   * Live camera scanner controller:
   * Uses native BarcodeDetector if available, otherwise seamlessly uses our
   * built-in pure-JS iOS Safari 1D UPC-A/EAN-13/EAN-8 decoder with 2-frame
   * consensus verification so there are zero false reads!
   */
  function createCameraScanner(opts) {
    const videoEl = opts.videoEl;
    const onDetected = typeof opts.onDetected === 'function' ? opts.onDetected : function () {};
    const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : function () {};
    const onError = typeof opts.onError === 'function' ? opts.onError : function () {};

    let stream = null;
    let active = false;
    let timer = null;
    let canvas = null;
    let ctx = null;
    let nativeDetector = null;
    let lastCandidate = null;
    let lastCandidateAt = 0;

    function stop() {
      active = false;
      lastCandidate = null;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (stream) {
        try {
          const tracks = stream.getTracks();
          for (let i = 0; i < tracks.length; i++) tracks[i].stop();
        } catch (e) {}
        stream = null;
      }
      if (videoEl) {
        try { videoEl.pause(); } catch (e) {}
        try { videoEl.srcObject = null; } catch (e) {}
      }
    }

    function acceptCode(rawValue, format) {
      const code = String(rawValue || '').replace(/\D/g, '');
      if (code.length < 8) return false;
      const now = Date.now();
      // Require 2 agreeing detections within 1.5s (unless native detector already returned high-confidence)
      if (lastCandidate === code && (now - lastCandidateAt) < 1500) {
        stop();
        onDetected({ code: code, format: format || '1d' });
        return true;
      }
      lastCandidate = code;
      lastCandidateAt = now;
      return false;
    }

    async function tick() {
      if (!active || !videoEl) return;

      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        try {
          if (nativeDetector) {
            const codes = await nativeDetector.detect(videoEl);
            if (active && codes && codes.length > 0 && codes[0].rawValue) {
              const raw = String(codes[0].rawValue).trim();
              if (raw) {
                stop();
                onDetected({ code: raw, format: codes[0].format || 'native' });
                return;
              }
            }
          } else {
            // Pure-JS iOS Safari decoder on centered horizontal ROI band
            const vw = videoEl.videoWidth;
            const vh = videoEl.videoHeight;
            const targetW = Math.min(960, vw);
            const scale = targetW / vw;
            const roiY = Math.floor(vh * 0.22);
            const roiH = Math.max(40, Math.floor(vh * 0.56));
            const targetH = Math.max(40, Math.round(roiH * scale));

            if (!canvas) {
              canvas = global.document.createElement('canvas');
              ctx = canvas.getContext('2d', { willReadFrequently: true });
            }
            if (canvas.width !== targetW || canvas.height !== targetH) {
              canvas.width = targetW;
              canvas.height = targetH;
            }

            ctx.drawImage(videoEl, 0, roiY, vw, roiH, 0, 0, targetW, targetH);
            const imgData = ctx.getImageData(0, 0, targetW, targetH);
            const hit = decodeImageData(imgData);
            if (active && hit && hit.code) {
              if (acceptCode(hit.code, hit.format)) return;
            }
          }
        } catch (e) {
          // Ignore transient frame errors and keep scanning
        }
      }

      if (active) {
        timer = setTimeout(tick, nativeDetector ? 180 : 120);
      }
    }

    async function start() {
      stop();

      if (!global.navigator || !global.navigator.mediaDevices || !global.navigator.mediaDevices.getUserMedia) {
        onError('Camera access is unavailable here — snap a photo or enter the barcode digits below.');
        return false;
      }

      // Check native BarcodeDetector (Chrome/Edge/Android) — otherwise use built-in iOS Safari decoder!
      nativeDetector = null;
      if (typeof global.BarcodeDetector !== 'undefined') {
        try {
          nativeDetector = new global.BarcodeDetector({
            formats: ['upc_a', 'upc_e', 'ean_13', 'ean_8', 'code_128', 'code_39']
          });
        } catch (e) {
          nativeDetector = null;
        }
      }

      onStatus('Requesting rear camera…');

      try {
        try {
          stream = await global.navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 }
            },
            audio: false
          });
        } catch (firstErr) {
          // Fallback constraint for devices rejecting ideal resolution
          stream = await global.navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' },
            audio: false
          });
        }

        // Request continuous autofocus if supported by track capabilities
        try {
          const track = stream.getVideoTracks()[0];
          if (track && typeof track.applyConstraints === 'function') {
            const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
            if (caps && Array.isArray(caps.focusMode) && caps.focusMode.indexOf('continuous') !== -1) {
              await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
            }
          }
        } catch (e) {}

        videoEl.setAttribute('playsinline', 'true');
        videoEl.setAttribute('muted', 'true');
        videoEl.muted = true;
        videoEl.srcObject = stream;
        await videoEl.play();

        active = true;
        onStatus('Hold barcode steady inside the guide box…');
        tick();
        return true;
      } catch (err) {
        stop();
        const msg = err && err.name === 'NotAllowedError'
          ? 'Camera permission denied — allow camera access in Safari Settings or enter the barcode below.'
          : 'Could not open rear camera — snap a barcode photo or enter digits below.';
        onError(msg);
        return false;
      }
    }

    return {
      start: start,
      stop: stop,
      isActive: function () { return active; }
    };
  }

  /**
   * Decode a barcode directly from an uploaded/snapped File image (offline local canvas).
   */
  function decodeImageFile(file) {
    return new Promise(function (resolve) {
      if (!file || typeof FileReader === 'undefined' || typeof Image === 'undefined') {
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onerror = function () { resolve(null); };
      reader.onload = function () {
        const img = new Image();
        img.onerror = function () { resolve(null); };
        img.onload = function () {
          try {
            const maxW = 1200;
            let w = img.naturalWidth || img.width;
            let h = img.naturalHeight || img.height;
            if (w > maxW) {
              h = Math.round((h * maxW) / w);
              w = maxW;
            }
            const c = global.document.createElement('canvas');
            c.width = w;
            c.height = h;
            const context = c.getContext('2d', { willReadFrequently: true });
            context.drawImage(img, 0, 0, w, h);
            const imgData = context.getImageData(0, 0, w, h);
            const hit = decodeImageData(imgData);
            if (hit) {
              resolve(hit);
              return;
            }
            // Try 90-degree rotated canvas in case user snapped barcode vertically
            const c2 = global.document.createElement('canvas');
            c2.width = h;
            c2.height = w;
            const ctx2 = c2.getContext('2d', { willReadFrequently: true });
            ctx2.translate(h / 2, w / 2);
            ctx2.rotate(Math.PI / 2);
            ctx2.drawImage(img, -w / 2, -h / 2, w, h);
            const hitRot = decodeImageData(ctx2.getImageData(0, 0, h, w));
            resolve(hitRot || null);
          } catch (e) {
            resolve(null);
          }
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  CS.Barcode = {
    verifyGs1Checksum: verifyGs1Checksum,
    decodeLumaRow: decodeLumaRow,
    decodeImageData: decodeImageData,
    decodeImageFile: decodeImageFile,
    createCameraScanner: createCameraScanner
  };
})(typeof window !== 'undefined' ? window : globalThis);
