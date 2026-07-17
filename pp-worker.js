/* pp-worker.js — runs the preprocessing pipeline off the main thread. */
"use strict";
importScripts("pipeline.js");
onmessage = e => {
  try {
    const { imageData, quad, opts } = e.data;
    const r = preprocessImage(imageData, quad, opts || {});
    postMessage({ imageData: r.imageData, dewarpApplied: r.dewarpApplied }, [r.imageData.data.buffer]);
  } catch (err) {
    postMessage({ error: String(err && err.message || err) });
  }
};
