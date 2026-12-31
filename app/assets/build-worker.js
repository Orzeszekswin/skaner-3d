"use strict";
/* Skaner 3D v7 — budowanie modelu w tle (Web Worker).
   UI nigdy nie zamarza: ciężkie obliczenia są tutaj, postęp leci
   komunikatami, anulowanie flagą albo ubiciem workera przez UI. */
/* photo.js+engine.js wstrzykniete przed tym kodem w paczce (Blob Worker) */

var cancelled = false;
var cvState = "none"; // none | loading | ready | failed
var cvObj = null;

function sleep0() { return new Promise(function (r) { setTimeout(r, 0); }); }
function post(id, type, data, transfer) {
  var msg = Object.assign({ id: id, type: type }, data || {});
  if (transfer && transfer.length) self.postMessage(msg, transfer);
  else self.postMessage(msg);
}
function progress(id, phase, frac, label, extra) {
  post(id, "progress", Object.assign(
    { phase: phase, frac: frac, label: label }, extra || {}));
}

function loadOpenCV(id, url) {
  if (cvState === "ready") return Promise.resolve(cvObj);
  if (cvState === "failed") return Promise.resolve(null);
  cvState = "loading";
  progress(id, "opencv", 0.01, "Wczytuję OpenCV (offline)…");
  try { importScripts(url || "opencv.js"); }
  catch (e) { cvState = "failed"; return Promise.resolve(null); }
  return new Promise(function (resolve) {
    var waited = 0;
    var iv = setInterval(function () {
      waited += 200;
      if (self.cv && typeof self.cv.ORB === "function") {
        clearInterval(iv); cvState = "ready"; cvObj = self.cv;
        resolve(cvObj);
      } else if (waited > 12000) {
        clearInterval(iv); cvState = "failed";
        progress(id, "opencv", 0.03,
          "OpenCV nie wystartowało — buduję trybem zapasowym Harris.");
        resolve(null);
      } else if (waited % 2000 === 0) {
        progress(id, "opencv", 0.01 + waited / 12000 * 0.02,
          "Wczytuję OpenCV (offline)… " + Math.round(waited / 1000) + " s");
      }
    }, 200);
  });
}

function trisToFlat(tris) {
  var flat = new Float32Array(tris.length * 9);
  for (var i = 0; i < tris.length; i++) {
    var t = tris[i];
    flat[i * 9] = t[0][0]; flat[i * 9 + 1] = t[0][1]; flat[i * 9 + 2] = t[0][2];
    flat[i * 9 + 3] = t[1][0]; flat[i * 9 + 4] = t[1][1]; flat[i * 9 + 5] = t[1][2];
    flat[i * 9 + 6] = t[2][0]; flat[i * 9 + 7] = t[2][1]; flat[i * 9 + 8] = t[2][2];
  }
  return flat;
}
function sendResult(id, r, kind) {
  var flat = trisToFlat(r.tris);
  var vox = r.model && r.model.vox ? r.model.vox : new Uint8Array(0);
  var payload = Object.assign({}, r, {
    kind: kind, trisFlat: flat,
    model: r.model ? {
      vox: vox, nx: r.model.nx, ny: r.model.ny, nz: r.model.nz,
      W: r.model.W, D: r.model.D, H: r.model.H, count: r.model.count
    } : null
  });
  delete payload.tris;
  post(id, "result", payload, [flat.buffer, vox.buffer]);
}

async function buildPhoto(id, msg) {
  // v7.3: bryła obrotowa (butelka/walec) budowana od razu z profilu
  // sylwetek — przecięcie sylwetek dawało kwadratowy romb z góry
  try {
    progress(id, "rzut", 0.03,
      "Sprawdzam, czy przedmiot jest bryłą obrotową (butelka/walec)…");
    var rev = PhotoEngine.tryRevolution(msg.views, {
      mode: msg.mode, knownDims: msg.knownDims, reference: msg.reference, coinMm: msg.coinMm
    });
    if (rev) {
      if (cancelled) throw new Error("Anulowano budowanie.");
      if (rev.keptIndices) rev.keptIndices = rev.keptIndices.map(function (i) {
        return msg.views[i] && msg.views[i].index !== undefined
          ? msg.views[i].index : i;
      });
      progress(id, "gotowe", 1, "Model gotowy ✔ (bryła obrotowa)");
      sendResult(id, rev, "photo");
      return;
    }
  } catch (e) {
    if (/Anulowano/.test(String(e && e.message || e))) throw e;
  }
  // v7.2: płaski wydłużony przedmiot obracany na stole (pilot) budujemy
  // z rzutu z góry od razu, bez ładowania OpenCV i ORB — na telefonie
  // pełna fotogrametria potrafiła przekroczyć watchdog i wpadała
  // w fallback sylwetkowy, który dawał płaski „spodek”
  try {
    progress(id, "rzut", 0.04,
      "Sprawdzam, czy przedmiot jest płaski (rzut z góry)…");
    var fp = PhotoEngine.tryFootprint(msg.views, {
      mode: msg.mode, knownDims: msg.knownDims, reference: msg.reference, coinMm: msg.coinMm
    });
    if (fp) {
      if (cancelled) throw new Error("Anulowano budowanie.");
      if (fp.keptIndices) fp.keptIndices = fp.keptIndices.map(function (i) {
        return msg.views[i] && msg.views[i].index !== undefined
          ? msg.views[i].index : i;
      });
      progress(id, "gotowe", 1, "Model gotowy ✔ (rzut z góry)");
      sendResult(id, fp, "photo");
      return;
    }
  } catch (e) {
    if (/Anulowano/.test(String(e && e.message || e))) throw e;
    // rzut z góry się nie nadaje — normalna fotogrametria poniżej
  }
  var cv = await loadOpenCV(id, msg.opencvUrl);
  if (cancelled) throw new Error("Anulowano budowanie.");
  var r = await PhotoEngine.reconstruct(msg.views, {
    cv: cv, mode: msg.mode, knownDims: msg.knownDims,
    reference: msg.reference, coinMm: msg.coinMm,
    yieldFn: sleep0,
    isCancelled: function () { return cancelled; },
    onProgress: function (phase, frac, label, extra) {
      progress(id, phase, frac, label, extra);
    }
  });
  if (r.keptIndices) r.keptIndices = r.keptIndices.map(function (i) {
    return msg.views[i] && msg.views[i].index !== undefined
      ? msg.views[i].index : i;
  });
  sendResult(id, r, "photo");
}

async function buildSilhouette(id, msg) {
  var masks = msg.masks, dims = msg.dims;
  // v7.3: bryła obrotowa (butelka/walec) także w trybie sylwetkowym
  try {
    var revViews = masks.map(function (m) { return { mask: m }; });
    var rev = PhotoEngine.tryRevolution(revViews, {
      mode: "auto", knownDims: msg.knownDims || [0, 0, 0]
    });
    if (rev) {
      if (cancelled) throw new Error("Anulowano budowanie.");
      progress(id, "gotowe", 1, "Model gotowy ✔ (bryła obrotowa)");
      sendResult(id, {
        tris: rev.tris, model: rev.model, dims: rev.dims,
        fidelity: rev.fidelity, dimSource: rev.dimSource,
        tips: (msg.tips || []).concat(rev.tips),
        azimuths: rev.azimuths, footprintAlign: null,
        keptIndices: rev.keptIndices.map(function (i) {
          return (msg.keptIndices || [])[i] !== undefined
            ? msg.keptIndices[i] : i;
        }),
        elevation: 0, scaleGuessed: rev.scaleGuessed,
        azimuthMethod: rev.azimuthMethod, orbit: true, spanDeg: 360
      }, "silhouette");
      return;
    }
  } catch (e) {
    if (/Anulowano/.test(String(e && e.message || e))) throw e;
  }
  // v7.2: płaski wydłużony przedmiot obracany na stole budujemy
  // z rzutu z góry także w trybie sylwetkowym/fallbacku — bryła
  // sylwetkowa przy elewacji kamery kurczyła pilota do „spodka”
  try {
    var fpViews = masks.map(function (m) { return { mask: m }; });
    var fp = PhotoEngine.tryFootprint(fpViews, {
      mode: "auto", knownDims: msg.knownDims || [0, 0, 0]
    });
    if (fp) {
      if (cancelled) throw new Error("Anulowano budowanie.");
      progress(id, "gotowe", 1, "Model gotowy ✔ (rzut z góry)");
      sendResult(id, {
        tris: fp.tris, model: fp.model, dims: fp.dims,
        fidelity: fp.fidelity, dimSource: fp.dimSource,
        tips: (msg.tips || []).concat(fp.tips),
        azimuths: fp.azimuths, footprintAlign: fp.footprintAlign,
        keptIndices: fp.keptIndices.map(function (i) {
          return (msg.keptIndices || [])[i] !== undefined
            ? msg.keptIndices[i] : i;
        }),
        elevation: fp.elevation, scaleGuessed: fp.scaleGuessed,
        azimuthMethod: fp.azimuthMethod, orbit: true, spanDeg: 360
      }, "silhouette");
      return;
    }
  } catch (e) {
    if (/Anulowano/.test(String(e && e.message || e))) throw e;
  }
  var W = dims[0], D = dims[1], H = dims[2];
  var weights = masks.map(function (m) {
    var cov = m.coverage;
    return cov > 0.015 && cov < 0.82 ? 1 : 0.4;
  });
  // v7.2: 0.95 przy niedokładnych azymutach kurczyło bryłę do środka
  var vote = masks.length >= 20 ? 0.9 : (masks.length >= 8 ? 0.88 : 0.82);
  var grid = masks.length >= 16 ? 128 : 144;
  progress(id, "bryla", 0.1, "Tryb sylwetkowy: buduję bryłę z masek AI…");
  await sleep0();
  if (cancelled) throw new Error("Anulowano budowanie.");
  var model = buildHull(masks, W, D, H,
    { weights: weights, grid: grid, vote: vote });
  progress(id, "bryla", 0.45, "Tryb sylwetkowy: wyrównuję kadry…");
  await sleep0();
  if (cancelled) throw new Error("Anulowano budowanie.");
  if (masks.length >= 4) {
    var align = alignFrames(model, masks);
    progress(id, "bryla", 0.6, "Tryb sylwetkowy: dopracowuję bryłę…");
    await sleep0();
    if (cancelled) throw new Error("Anulowano budowanie.");
    model = buildHull(masks, W, D, H,
      { weights: weights, grid: grid, align: align, vote: vote });
    model = carveHull(model, masks, align, 0.25).model;
  }
  progress(id, "siatka", 0.85, "Tryb sylwetkowy: buduję siatkę…");
  await sleep0();
  if (cancelled) throw new Error("Anulowano budowanie.");
  var tris = surfaceTris(model);
  var fid = reprojectionIoU(model, masks);
  progress(id, "gotowe", 1, "Model gotowy ✔");
  sendResult(id, {
    tris: tris, model: model, dims: dims, fidelity: fid,
    dimSource: msg.dimSource || "suwmiarka", tips: msg.tips || [],
    azimuths: masks.map(function (m, i) {
      return masks.length < 3 ? 0 : i / masks.length * Math.PI * 2;
    }),
    keptIndices: msg.keptIndices || masks.map(function (m, i) { return i; }),
    elevation: 0,
    scaleGuessed: /zgad|szacunek/i.test(msg.dimSource || "")
  }, "silhouette");
}

self.onmessage = function (e) {
  var msg = e.data || {};
  if (msg.type === "cancel") { cancelled = true; return; }
  if (msg.type === "ping") { post(msg.id, "pong", {}); return; }
  cancelled = false;
  var work = msg.type === "photo" ? buildPhoto(msg.id, msg)
    : msg.type === "silhouette" ? buildSilhouette(msg.id, msg)
    : Promise.reject(new Error("Nieznany typ zadania: " + msg.type));
  work.catch(function (err) {
    post(msg.id, "error", {
      message: String(err && err.message || err),
      cancelled: /Anulowano/.test(String(err && err.message || err))
    });
  });
};
