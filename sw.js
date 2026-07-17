/* sw.js — offline support. App shell + dictionary + CDN libs are precached;
   the Tesseract worker/core/wasm/traineddata are cached on first use so OCR
   works offline after one online run. */
const SHELL = "bookpress-shell-v1";
const RUNTIME = "bookpress-runtime-v1";
const PRECACHE = [
  "./", "index.html", "app.css", "app.js", "pipeline.js", "exports.js",
  "pp-worker.js", "manifest.json", "words_en.txt", "icon-192.png", "icon-512.png",
  "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.1.1/tesseract.min.js"
];
self.addEventListener("install", e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== SHELL && k !== RUNTIME).map(k => caches.delete(k)))
  ).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request).then(resp => {
      // runtime cache-first for tesseract engine assets (jsdelivr/unpkg/github) so OCR works offline later
      const u = e.request.url;
      if (resp.ok && /jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|tessdata/.test(u)) {
        const copy = resp.clone();
        caches.open(RUNTIME).then(c => c.put(e.request, copy));
      }
      return resp;
    }).catch(() => caches.match("index.html")))
  );
});
