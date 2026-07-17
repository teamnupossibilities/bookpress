/* app.js — Bookpress main application. */
"use strict";

/* ---------------- IndexedDB ---------------- */
const DB = (() => {
  let db;
  function open() {
    return new Promise((res, rej) => {
      const rq = indexedDB.open("bookpress", 1);
      rq.onupgradeneeded = () => {
        const d = rq.result;
        d.createObjectStore("books", { keyPath: "id" });
        const pg = d.createObjectStore("pages", { keyPath: "id" });
        pg.createIndex("byBook", "bookId");
      };
      rq.onsuccess = () => { db = rq.result; res(); };
      rq.onerror = () => rej(rq.error);
    });
  }
  const tx = (store, mode, fn) => new Promise((res, rej) => {
    const t = db.transaction(store, mode), s = t.objectStore(store);
    const out = fn(s);
    t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
    t.onerror = () => rej(t.error);
  });
  return {
    open,
    put: (st, v) => tx(st, "readwrite", s => s.put(v)),
    get: (st, k) => tx(st, "readonly", s => s.get(k)).then(r => r.result ?? r),
    del: (st, k) => tx(st, "readwrite", s => s.delete(k)),
    all: st => new Promise((res, rej) => {
      const t = db.transaction(st, "readonly");
      const rq = t.objectStore(st).getAll();
      rq.onsuccess = () => res(rq.value ?? rq.result); rq.onerror = () => rej(rq.error);
    }),
    pagesOf: bookId => new Promise((res, rej) => {
      const t = db.transaction("pages", "readonly");
      const rq = t.objectStore("pages").index("byBook").getAll(bookId);
      rq.onsuccess = () => res(rq.result.sort((a, b) => a.idx - b.idx));
      rq.onerror = () => rej(rq.error);
    })
  };
})();

/* ---------------- state + boot ---------------- */
const S = { book: null, dict: null, tess: null, ppWorker: null, queue: [], busy: false, stream: null, pendingShot: null };
const $ = id => document.getElementById(id);
const uuid = () => crypto.randomUUID();

window.addEventListener("load", async () => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  await DB.open();
  loadDict();
  route();
});
window.addEventListener("hashchange", route);
$("backBtn").onclick = () => history.back();

function loadDict() {
  fetch("words_en.txt").then(r => r.text())
    .then(t => { S.dict = new Set(t.split("\n")); })
    .catch(() => { S.dict = new Set(); toast("Dictionary failed to load — spell flagging disabled for now."); });
}

async function route() {
  const [v, a, b] = location.hash.replace("#", "").split("/");
  stopCam();
  $("backBtn").hidden = !v;
  $("topStamp").hidden = true;
  if (!v) return renderLibrary();
  if (v === "book") return renderBook(a);
  if (v === "capture") return startCapture(a);
  if (v === "review") return renderReview(a, b);
  if (v === "export") return renderExport(a);
  if (v === "settings") return renderSettings(a);
}
function setTitle(t) { $("topTitle").textContent = t; }
function toast(msg) {
  const d = document.createElement("div");
  d.className = "honest"; d.style.cssText = "position:fixed;left:14px;right:14px;bottom:80px;z-index:70";
  d.textContent = msg; document.body.appendChild(d);
  setTimeout(() => d.remove(), 4000);
}

/* ---------------- Library ---------------- */
async function renderLibrary() {
  setTitle("Bookpress");
  const books = await DB.all("books");
  const v = $("view");
  v.innerHTML = `
    <div class="honest">Measured on test pages (see About): on-device OCR reads clean, flat,
    evenly-lit print near-perfectly, but real books vary. Every page goes through your review
    screen, and original photos are kept until you confirm — by default, forever.</div>
    <h2>Your books</h2>
    <div id="bookList"></div>
    <div class="row" style="margin-top:14px">
      <button class="primary" id="newBook">New book</button>
      <button class="ghost" id="aboutBtn">About &amp; measured accuracy</button>
    </div>`;
  const list = $("bookList");
  if (!books.length) list.innerHTML = `<p class="hint">No books yet. Start one, set your tripod, lock the crop once, and shoot page after page.</p>`;
  for (const bk of books) {
    const pages = await DB.pagesOf(bk.id);
    const done = pages.filter(p => p.status === "confirmed").length;
    const el = document.createElement("div");
    el.className = "bookcard";
    el.innerHTML = `<div class="spine"></div><div style="flex:1">
      <h3></h3><div class="meta">${pages.length} pages · ${done} confirmed · ${bk.fontFamily || "serif"}</div>
      <div class="progressline"><i style="width:${pages.length ? done / pages.length * 100 : 0}%"></i></div></div>
      <button class="ghost">Open</button>`;
    el.querySelector("h3").textContent = bk.title;
    el.querySelector("button").onclick = () => location.hash = `book/${bk.id}`;
    list.appendChild(el);
  }
  $("newBook").onclick = async () => {
    const title = prompt("Book title?");
    if (!title) return;
    const bk = { id: uuid(), title, created: Date.now(), quad: null, fontFamily: "serif",
                 fontWeight: "regular", dewarp: true, keepOriginals: true, confThr: 80 };
    await DB.put("books", bk);
    location.hash = `book/${bk.id}`;
  };
  $("aboutBtn").onclick = renderAbout;
}

function renderAbout() {
  setTitle("About");
  $("view").innerHTML = `
   <h2>What was actually measured</h2>
   <p class="hint">These numbers come from running this app's own pipeline code on generated
   test pages with known text (133 words, serif print), scored word-by-word. Your books will differ.</p>
   <div class="honest"><b>OCR word accuracy</b> (on-device Tesseract engine)<br>
   Flat, clean, even light: 100%<br>
   Handheld skew + uneven light, no preprocessing: 75.9%<br>
   Same photo after this app's crop + lighting normalization: 100%<br>
   Curved page (spine bend), preprocessed only: 83.5%<br>
   Curved page after per-line dewarp: 100%</div>
   <div class="honest"><b>Error flagging</b> (confidence + dictionary + fragment + neighbor rules)<br>
   Caught 90% of errors on the skewed test page, 74% on the curved one before dewarp.
   Errors that form valid English words cannot be flagged by any local check —
   this is why your original photos are retained as ground truth.</div>
   <div class="honest"><b>Honest limitations</b><br>
   · Fonts are substituted with a similar serif/sans — never reproduced. Auto-detecting
   serif vs sans was tested and did not work reliably, so you choose it per book.<br>
   · Bold/italic are not reliably reported by this OCR engine and are not claimed.
   Headings are detected by size (assistive, always reviewable).<br>
   · Dewarp was validated on smooth synthetic curvature. Sharp spine gutters, shadows,
   and 3-D foreshortening are harder — press pages as flat as you can.<br>
   · Speed on phones is estimated at roughly 4–10 s per page for OCR (not measured on
   your device).<br>
   · This tool is for digitizing books for your own personal use.</div>
   <p class="hint">Sample test pages are included in the app folder (samples/) — import them
   into a book to try the correction workflow immediately.</p>`;
}

/* ---------------- Book view ---------------- */
async function renderBook(id) {
  const bk = await DB.get("books", id); if (!bk) return location.hash = "";
  S.book = bk;
  setTitle(bk.title);
  const pages = await DB.pagesOf(id);
  const done = pages.filter(p => p.status === "confirmed").length;
  const st = $("topStamp"); st.hidden = false;
  st.textContent = `${done}/${pages.length} OK`;
  const v = $("view");
  v.innerHTML = `
    <div class="row">
      <button class="primary" id="capBtn">Capture pages</button>
      <button class="ghost" id="impBtn">Import photos</button>
      <button class="ghost" id="expBtn">Export</button>
      <button class="ghost" id="setBtn">Settings</button>
    </div>
    ${bk.quad ? `<p class="hint">Crop is locked for this book. Change it in Capture → Corners.</p>` :
                `<p class="hint">First capture will ask you to set page corners once; they're reused for every page.</p>`}
    <h2>Pages</h2>
    <div class="pagegrid" id="grid"></div>`;
  $("capBtn").onclick = () => location.hash = `capture/${id}`;
  $("impBtn").onclick = () => { $("fileInput").onchange = e => importFiles(bk, e.target.files); $("fileInput").click(); };
  $("expBtn").onclick = () => location.hash = `export/${id}`;
  $("setBtn").onclick = () => location.hash = `settings/${id}`;
  const grid = $("grid");
  for (const pg of pages) {
    const b = document.createElement("button");
    b.className = "pagethumb";
    const url = URL.createObjectURL(pg.processedBlob || pg.originalBlob);
    b.innerHTML = `<img alt="Page ${pg.idx + 1}" src="${url}"><span class="st ${pg.status}">${pg.idx + 1} · ${pg.status}</span>`;
    b.onclick = () => {
      if (pg.status === "processing") toast("Still processing — give it a few seconds.");
      else location.hash = `review/${id}/${pg.id}`;
    };
    grid.appendChild(b);
  }
  if (!pages.length) grid.innerHTML = `<p class="hint">No pages yet.</p>`;
}

/* ---------------- Settings ---------------- */
async function renderSettings(id) {
  const bk = await DB.get("books", id); if (!bk) return location.hash = "";
  setTitle("Settings — " + bk.title);
  $("view").innerHTML = `
    <h2>Substituted font</h2>
    <p class="hint">Your book's exact font can't be reproduced from photos — Bookpress re-typesets
    in a similar face. Auto-detection was tested and doesn't work reliably, so pick by eye:</p>
    <div class="row">
      <select id="fam"><option value="serif">Serif (Palatino/Georgia)</option>
      <option value="sans">Sans (Helvetica/Arial)</option></select>
      <select id="wgt"><option value="regular">Regular</option><option value="light">Light</option></select>
    </div>
    <p class="ptext" id="fontPreview" style="border:1px solid var(--rule);border-radius:8px;padding:10px">
      The fishing boats left the harbour before dawn.</p>
    <h2>Processing</h2>
    <label class="opt"><input type="checkbox" id="dw"> Per-line dewarp for curved pages
      <span class="mono">measured: 83.5%→100% on synthetic curve; unproven on sharp spines</span></label>
    <h2>Originals</h2>
    <label class="opt"><input type="checkbox" id="keep"> Keep original photos permanently
      <span class="mono">ground-truth fallback; uses more storage</span></label>
    <p class="hint">Originals are never deleted before you confirm a page, regardless of this setting.
    If off, a page's original photo is removed when you confirm that page.</p>
    <h2>Flagging</h2>
    <label class="opt">Confidence threshold <input type="number" id="thr" min="50" max="95" style="width:70px"></label>
    <h2 style="color:var(--proof)">Danger</h2>
    <button class="danger" id="delBook">Delete this book and all its pages</button>`;
  $("fam").value = bk.fontFamily; $("wgt").value = bk.fontWeight;
  $("dw").checked = bk.dewarp; $("keep").checked = bk.keepOriginals; $("thr").value = bk.confThr;
  const prev = $("fontPreview");
  const upd = async () => {
    bk.fontFamily = $("fam").value; bk.fontWeight = $("wgt").value;
    bk.dewarp = $("dw").checked; bk.keepOriginals = $("keep").checked;
    bk.confThr = +$("thr").value || 80;
    prev.className = "ptext " + (bk.fontFamily === "sans" ? "sans" : "");
    prev.style.fontWeight = bk.fontWeight === "light" ? 300 : 400;
    await DB.put("books", bk);
  };
  ["fam", "wgt", "dw", "keep", "thr"].forEach(i => $(i).onchange = upd);
  upd();
  $("delBook").onclick = async () => {
    if (!confirm(`Delete "${bk.title}" and every page, including originals? This cannot be undone.`)) return;
    for (const p of await DB.pagesOf(id)) await DB.del("pages", p.id);
    await DB.del("books", id);
    location.hash = "";
  };
}

/* ---------------- Capture ---------------- */
async function startCapture(bookId) {
  const bk = await DB.get("books", bookId); if (!bk) return location.hash = "";
  S.book = bk;
  $("captureLayer").hidden = false;
  $("capStatus").textContent = bk.quad ? "Crop locked — shoot away" : "First shot will set the crop corners";
  try {
    S.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 3264 }, height: { ideal: 2448 } }
    });
    $("camVideo").srcObject = S.stream;
  } catch (e) {
    $("capStatus").textContent = "Camera unavailable (" + e.name + "). Use Import photos instead.";
  }
  drawQuadOverlay(bk);
  $("capShoot").onclick = () => shoot(bk);
  $("capImport").onclick = () => { $("fileInput").onchange = e => { closeCam(); importFiles(bk, e.target.files); }; $("fileInput").click(); };
  $("capCorners").onclick = () => shoot(bk, true);
  $("capClose").onclick = closeCam;
}
function closeCam() { stopCam(); $("captureLayer").hidden = true; if (S.book) location.hash = `book/${S.book.id}`; }
function stopCam() { if (S.stream) { S.stream.getTracks().forEach(t => t.stop()); S.stream = null; } $("captureLayer").hidden = true; $("cornerLayer").hidden = true; }

function drawQuadOverlay(bk) {
  const cv = $("camOverlay"), video = $("camVideo");
  const paint = () => {
    if ($("captureLayer").hidden) return;
    cv.width = cv.clientWidth; cv.height = cv.clientHeight;
    const ctx = cv.getContext("2d");
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (bk.quad && video.videoWidth) {
      // map quad (video px) to displayed object-fit:contain box
      const vw = video.videoWidth, vh = video.videoHeight;
      const sc = Math.min(cv.width / vw, cv.height / vh);
      const ox = (cv.width - vw * sc) / 2, oy = (cv.height - vh * sc) / 2;
      ctx.strokeStyle = "#5B8CFF"; ctx.lineWidth = 2; ctx.setLineDash([8, 6]);
      ctx.beginPath();
      bk.quad.forEach(([x, y], i) => i ? ctx.lineTo(ox + x * sc, oy + y * sc) : ctx.moveTo(ox + x * sc, oy + y * sc));
      ctx.closePath(); ctx.stroke();
    }
    requestAnimationFrame(paint);
  };
  paint();
}

async function shoot(bk, cornersOnly = false) {
  const video = $("camVideo");
  if (!video.videoWidth) return toast("No camera frame yet.");
  const c = document.createElement("canvas");
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext("2d").drawImage(video, 0, 0);
  const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.92));
  if (!bk.quad || cornersOnly) {
    S.pendingShot = { blob, w: c.width, h: c.height, cornersOnly };
    openCornerEditor(bk, c);
  } else if (!cornersOnly) {
    addPage(bk, blob, c.width, c.height);
    $("capStatus").textContent = "Captured — processing in background. Keep shooting.";
  }
}

function openCornerEditor(bk, sourceCanvas) {
  $("cornerLayer").hidden = false;
  const cv = $("cornerCanvas");
  const img = sourceCanvas;
  const W = img.width, H = img.height;
  let quad = bk.quad ? bk.quad.map(p => p.slice()) :
    [[W * .06, H * .06], [W * .94, H * .06], [W * .94, H * .94], [W * .06, H * .94]];
  let drag = -1;
  const paint = () => {
    cv.width = cv.clientWidth; cv.height = cv.clientHeight;
    const ctx = cv.getContext("2d");
    const sc = Math.min(cv.width / W, cv.height / H);
    const ox = (cv.width - W * sc) / 2, oy = (cv.height - H * sc) / 2;
    ctx.fillStyle = "#111"; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, ox, oy, W * sc, H * sc);
    ctx.strokeStyle = "#5B8CFF"; ctx.lineWidth = 2;
    ctx.beginPath();
    quad.forEach(([x, y], i) => i ? ctx.lineTo(ox + x * sc, oy + y * sc) : ctx.moveTo(ox + x * sc, oy + y * sc));
    ctx.closePath(); ctx.stroke();
    quad.forEach(([x, y]) => {
      ctx.beginPath(); ctx.arc(ox + x * sc, oy + y * sc, 14, 0, 7);
      ctx.fillStyle = "rgba(91,140,255,.35)"; ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.stroke();
    });
    cv._map = { sc, ox, oy };
  };
  paint();
  window.onresize = paint;
  const pt = e => {
    const r = cv.getBoundingClientRect(), t = e.touches ? e.touches[0] : e;
    const { sc, ox, oy } = cv._map;
    return [(t.clientX - r.left - ox) / sc, (t.clientY - r.top - oy) / sc];
  };
  const down = e => {
    const [x, y] = pt(e);
    drag = quad.findIndex(([qx, qy]) => Math.hypot(qx - x, qy - y) < 60 / cv._map.sc);
    if (drag >= 0) e.preventDefault();
  };
  const move = e => { if (drag < 0) return; e.preventDefault(); const [x, y] = pt(e);
    quad[drag] = [Math.max(0, Math.min(W, x)), Math.max(0, Math.min(H, y))]; paint(); };
  cv.onpointerdown = down; cv.onpointermove = move; cv.onpointerup = () => drag = -1;
  cv.ontouchstart = down; cv.ontouchmove = move; cv.ontouchend = () => drag = -1;

  $("cornerLock").onclick = async () => {
    bk.quad = quad; await DB.put("books", bk);
    finishCorner(bk);
  };
  $("cornerSkip").onclick = async () => {
    bk.quad = null; await DB.put("books", bk);
    finishCorner(bk);
  };
}
async function finishCorner(bk) {
  $("cornerLayer").hidden = true;
  const ps = S.pendingShot; S.pendingShot = null;
  if (ps && !ps.cornersOnly) addPage(bk, ps.blob, ps.w, ps.h);
  else if (ps && ps.importQueue) { for (const f of ps.importQueue) await addPageFromFile(bk, f); location.hash = `book/${bk.id}`; }
  $("capStatus").textContent = "Corners saved.";
}

async function importFiles(bk, files) {
  if (!files || !files.length) return;
  const arr = [...files];
  if (bk.quad === undefined || (bk.quad === null && !bk._quadAsked)) {
    // ask once whether these need cropping
    bk._quadAsked = true;
    const first = await fileToCanvas(arr[0]);
    S.pendingShot = { cornersOnly: false, importQueue: arr };
    const origAdd = $("cornerLock").onclick;
    openCornerEditor(bk, first);
    return;
  }
  for (const f of arr) await addPageFromFile(bk, f);
  location.hash = `book/${bk.id}`;
}
function fileToCanvas(file) {
  return new Promise(res => {
    const img = new Image();
    img.onload = () => { const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
      c.getContext("2d").drawImage(img, 0, 0); URL.revokeObjectURL(img.src); res(c); };
    img.src = URL.createObjectURL(file);
  });
}
async function addPageFromFile(bk, file) {
  const c = await fileToCanvas(file);
  const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.92));
  await addPage(bk, blob, c.width, c.height, true);
}

async function addPage(bk, blob, w, h, silent) {
  const pages = await DB.pagesOf(bk.id);
  const pg = { id: uuid(), bookId: bk.id, idx: pages.length, status: "processing",
               originalBlob: blob, origW: w, origH: h, created: Date.now() };
  await DB.put("pages", pg);
  enqueue(pg.id);
  if (!silent) navigator.vibrate && navigator.vibrate(30);
}

/* ---------------- processing queue ---------------- */
function enqueue(pageId) { S.queue.push(pageId); pump(); }
async function pump() {
  if (S.busy || !S.queue.length) return;
  S.busy = true;
  const id = S.queue.shift();
  try { await processPage(id); }
  catch (e) {
    console.error(e);
    const pg = await DB.get("pages", id);
    if (pg) { pg.status = "error"; pg.error = String(e.message || e); await DB.put("pages", pg); }
    toast("A page failed to process: " + (e.message || e));
  }
  S.busy = false;
  if (location.hash.startsWith("#book/")) route();
  pump();
}

function ppWorker() {
  if (!S.ppWorker) S.ppWorker = new Worker("pp-worker.js");
  return S.ppWorker;
}
async function getTess() {
  if (!S.tess) {
    toast("Loading OCR engine (first time only — needs network once, then cached for offline).");
    S.tess = await Tesseract.createWorker("eng");
  }
  return S.tess;
}

async function processPage(pageId) {
  const pg = await DB.get("pages", pageId); if (!pg) return;
  const bk = await DB.get("books", pg.bookId);
  // 1) preprocess (worker)
  const bmp = await createImageBitmap(pg.originalBlob);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  c.getContext("2d").drawImage(bmp, 0, 0);
  const imgData = c.getContext("2d").getImageData(0, 0, bmp.width, bmp.height);
  const result = await new Promise((res, rej) => {
    const w = ppWorker();
    w.onmessage = e => e.data.error ? rej(new Error(e.data.error)) : res(e.data);
    w.postMessage({ imageData: imgData, quad: bk.quad, opts: { dewarp: bk.dewarp } }, [imgData.data.buffer]);
  });
  const out = result.imageData;
  const oc = new OffscreenCanvas(out.width, out.height);
  oc.getContext("2d").putImageData(out, 0, 0);
  pg.processedBlob = await oc.convertToBlob({ type: "image/jpeg", quality: 0.9 });
  pg.imgW = out.width; pg.imgH = out.height; pg.dewarpApplied = result.dewarpApplied;
  // 2) OCR
  const tess = await getTess();
  const { data } = await tess.recognize(pg.processedBlob, {}, { blocks: true, text: true });
  // 3) structure + flags
  const { paras } = detectStructure(data);
  const flat = paras.flatMap(p => p.words);
  const flags = flagWords(flat, S.dict || new Set(), bk.confThr);
  let k = 0;
  for (const p of paras) for (const w of p.words) { w.flag = flags[k++]; }
  pg.paras = paras;
  pg.meanConf = flat.length ? Math.round(flat.reduce((s, w) => s + w.confidence, 0) / flat.length) : 0;
  pg.flagCount = flags.filter(Boolean).length;
  pg.status = "review";
  await DB.put("pages", pg);
}

/* ---------------- Review ---------------- */
async function renderReview(bookId, pageId) {
  const bk = await DB.get("books", bookId), pg = await DB.get("pages", pageId);
  if (!bk || !pg) return location.hash = "";
  setTitle(`Page ${pg.idx + 1} — review`);
  const st = $("topStamp"); st.hidden = false;
  st.textContent = pg.status === "confirmed" ? "CONFIRMED" : `${pg.flagCount || 0} flags · conf ${pg.meanConf || "?"}`;
  const v = $("view");
  const imgUrl = URL.createObjectURL(pg.originalBlob || pg.processedBlob);
  if (pg.status === "error") {
    v.innerHTML = `<div class="honest">This page failed to process: ${pg.error || "unknown error"}.</div>
      <div class="review-img"><img src="${imgUrl}" alt="Original photo"></div>
      <div class="actionbar"><button class="ghost" id="retryBtn">Retry</button>
      <button class="danger" id="delPage">Delete page</button></div>`;
    $("retryBtn").onclick = () => { pg.status = "processing"; DB.put("pages", pg).then(() => { enqueue(pg.id); location.hash = `book/${bookId}`; }); };
    $("delPage").onclick = () => delPage(bk, pg);
    return;
  }
  v.innerHTML = `
    <div class="review-img"><img src="${imgUrl}" alt="Original page photo"></div>
    <p class="hint">Original photo above · re-typeset text below. Tap any underlined word to fix it.
    Amber = low OCR confidence or neighbor; red = not in dictionary / fragment.
    ${pg.dewarpApplied ? "Dewarp was applied to this page." : ""}
    Flagging catches most but not all errors (measured 74–90% on degraded test pages) —
    skim the whole text against the photo before confirming.</p>
    <div class="prooftext"><div class="gutter" id="gutter"></div>
    <div class="ptext ${bk.fontFamily === "sans" ? "sans" : ""}" id="ptext"></div></div>
    <div class="actionbar">
      <button class="ghost" id="prevPg">‹</button>
      <button class="danger" id="delPage">Delete</button>
      <button class="primary" id="confirmPg">${pg.status === "confirmed" ? "Confirmed ✓" : "Confirm page"}</button>
      <button class="ghost" id="nextPg">›</button>
    </div>`;
  const pt = $("ptext");
  pg.paras.forEach((para, pi) => {
    const el = document.createElement(para.type === "heading" ? "h3" : "p");
    para.words.forEach((w, wi) => {
      let node;
      if (w.flag || w.edited) {
        node = document.createElement("mark");
        node.className = w.edited ? "edited" : w.flag;
        node.onclick = () => openWordEditor(bk, pg, pi, wi);
      } else {
        node = document.createElement("span");
        node.ondblclick = () => openWordEditor(bk, pg, pi, wi);
      }
      node.textContent = w.text;
      el.appendChild(node); el.appendChild(document.createTextNode(" "));
    });
    pt.appendChild(el);
  });
  // proof-margin ticks aligned to flagged words
  requestAnimationFrame(() => {
    const g = $("gutter"); g.innerHTML = "";
    const base = g.getBoundingClientRect().top;
    pt.querySelectorAll("mark:not(.edited)").forEach(m => {
      const i = document.createElement("i");
      i.style.top = (m.getBoundingClientRect().top - base + 6) + "px";
      g.appendChild(i);
    });
    g.style.height = pt.offsetHeight + "px";
  });
  const pages = await DB.pagesOf(bookId);
  const at = pages.findIndex(p => p.id === pageId);
  $("prevPg").onclick = () => at > 0 && (location.hash = `review/${bookId}/${pages[at - 1].id}`);
  $("nextPg").onclick = () => at < pages.length - 1 ? location.hash = `review/${bookId}/${pages[at + 1].id}` : location.hash = `book/${bookId}`;
  $("delPage").onclick = () => delPage(bk, pg);
  $("confirmPg").onclick = async () => {
    pg.status = "confirmed";
    if (!bk.keepOriginals) { delete pg.originalBlob; }
    await DB.put("pages", pg);
    toast(bk.keepOriginals ? "Confirmed. Original photo kept." : "Confirmed. Original photo removed (per your setting); processed image kept.");
    at < pages.length - 1 ? location.hash = `review/${bookId}/${pages[at + 1].id}` : location.hash = `book/${bookId}`;
  };
}
async function delPage(bk, pg) {
  if (!confirm(`Delete page ${pg.idx + 1} and its photos?`)) return;
  await DB.del("pages", pg.id);
  const rest = (await DB.pagesOf(bk.id));
  for (let i = 0; i < rest.length; i++) if (rest[i].idx !== i) { rest[i].idx = i; await DB.put("pages", rest[i]); }
  location.hash = `book/${bk.id}`;
}

async function openWordEditor(bk, pg, pi, wi) {
  const w = pg.paras[pi].words[wi];
  const sheet = $("editSheet"); sheet.hidden = false;
  $("editMeta").textContent = `confidence ${Math.round(w.confidence)} · ${w.flag || "unflagged"}`;
  $("editInput").value = w.text;
  // show the word's actual pixels from the processed image
  const bmp = await createImageBitmap(pg.processedBlob);
  const b = w.bbox, pad = 8;
  const cw = Math.min(bmp.width, b.x1 - b.x0 + pad * 2), ch = Math.min(bmp.height, b.y1 - b.y0 + pad * 2);
  const cv = $("editCrop"); cv.width = cw * 2; cv.height = ch * 2;
  cv.getContext("2d").drawImage(bmp, Math.max(0, b.x0 - pad), Math.max(0, b.y0 - pad), cw, ch, 0, 0, cw * 2, ch * 2);
  $("editInput").focus();
  const close = () => { sheet.hidden = true; };
  $("editSave").onclick = async () => {
    w.text = $("editInput").value.trim();
    w.edited = true; w.flag = null;
    await DB.put("pages", pg); close(); renderReview(bk.id, pg.id);
  };
  $("editDelete").onclick = async () => {
    pg.paras[pi].words.splice(wi, 1);
    await DB.put("pages", pg); close(); renderReview(bk.id, pg.id);
  };
  sheet.onclick = e => { if (e.target === sheet) close(); };
}

/* ---------------- Export ---------------- */
async function renderExport(bookId) {
  const bk = await DB.get("books", bookId); if (!bk) return location.hash = "";
  setTitle("Export — " + bk.title);
  const pages = await DB.pagesOf(bookId);
  const confirmed = pages.filter(p => p.status === "confirmed");
  const unreviewed = pages.length - confirmed.length;
  $("view").innerHTML = `
    ${unreviewed ? `<div class="honest">${unreviewed} page(s) not yet confirmed. Exports below use
    <b>confirmed pages only</b> — unconfirmed OCR text may contain silent errors, and this app
    won't put those in your copy without your sign-off.</div>` : ""}
    <p class="hint">${confirmed.length} confirmed pages will be exported. Text formats use your
    substituted ${bk.fontFamily} font — a lookalike, not the original.</p>
    <h2>Formats</h2>
    <div class="row" style="flex-direction:column">
      <button class="primary" id="epubBtn">EPUB — reflowable (main goal)</button>
      <button class="ghost" id="pdfBtn">Searchable PDF — page images + invisible text layer (safety net)</button>
      <button class="ghost" id="docxBtn">DOCX</button>
      <button class="ghost" id="txtBtn">Plain text</button>
    </div>
    <p class="mono" id="expStatus"></p>`;
  const status = m => $("expStatus").textContent = m;
  const paraPages = confirmed.map(pg => ({
    index: pg.idx,
    paras: pg.paras.map(p => ({ type: p.type, text: p.words.map(w => w.text).join(" ").replace(/\s+([,.;:!?])/g, "$1") }))
  }));
  const dl = (data, name, type) => {
    const blob = data instanceof Blob ? data : new Blob([data], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const safe = bk.title.replace(/[^\w\- ]+/g, "").trim() || "book";
  $("epubBtn").onclick = async () => {
    if (!confirmed.length) return status("Nothing confirmed yet.");
    status("Building EPUB…");
    dl(await BookExports.buildEpub(bk, paraPages), safe + ".epub", "application/epub+zip");
    status("EPUB downloaded.");
  };
  $("txtBtn").onclick = () => { if (!confirmed.length) return status("Nothing confirmed yet.");
    dl(BookExports.buildTxt(bk, paraPages), safe + ".txt", "text/plain"); status("TXT downloaded."); };
  $("docxBtn").onclick = async () => { if (!confirmed.length) return status("Nothing confirmed yet.");
    status("Building DOCX…"); dl(await BookExports.buildDocx(bk, paraPages), safe + ".docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document"); status("DOCX downloaded."); };
  $("pdfBtn").onclick = async () => {
    if (!confirmed.length) return status("Nothing confirmed yet.");
    status("Building searchable PDF (embedding page images)…");
    const pdfPages = [];
    for (const pg of confirmed) {
      const bytes = new Uint8Array(await pg.processedBlob.arrayBuffer());
      const words = pg.paras.flatMap(p => p.words.map(w => ({ text: w.text, bbox: w.bbox })));
      pdfPages.push({ imageBytes: bytes, imgW: pg.imgW, imgH: pg.imgH, words });
    }
    dl(new Blob([await BookExports.buildSearchablePdf(bk, pdfPages)], { type: "application/pdf" }),
       safe + ".pdf", "application/pdf");
    status("PDF downloaded.");
  };
}
