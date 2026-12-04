/* Gradebook+ - zooming DocViewer's frame for Fit page / Fit width
 * (speedgrader/docviewer-tools.js, which runs inside that frame).
 *
 * DocViewer is on another site, so it asks through the service worker, and
 * this - on the SpeedGrader page - zooms the <iframe> element it is shown in.
 * Zooming the frame element is what zooming the whole browser out does for
 * DocViewer: the frame keeps its place and size on the page, and shows more
 * of the document, at a smaller size, with every click still landing where it
 * is drawn (so annotation marks go where the teacher puts them). The frame's
 * own size is held: an iframe sized in pixels would shrink with the zoom, so
 * it is given its on-screen size divided by the zoom.
 *
 * The frame is found by its address (DocViewer's, or Canvas's
 * canvadoc_session link that opens it), on the page or inside a Canvas frame
 * on the page. Zoom 1 puts the element back exactly as it was. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.docZoom) return;

  var APPLY = 'cgp.docviewer.applyZoom';
  var DOCVIEWER_SRC = /canvadoc|docviewer|\/sessions\//i;

  function frames(doc, out) {
    out = out || [];
    var list = doc.querySelectorAll('iframe');
    for (var i = 0; i < list.length; i++) {
      out.push(list[i]);
      var inner = null;
      try { inner = list[i].contentDocument; } catch (e) { inner = null; }
      if (inner && inner !== doc) frames(inner, out);
    }
    return out;
  }

  function srcOf(f) {
    return String((f.getAttribute && f.getAttribute('src')) || f.src || '');
  }

  /** The <iframe> showing DocViewer at `url` (the frame's own address). */
  function findFrame(doc, url) {
    var all = frames(doc);
    var origin = '';
    try { origin = new URL(url).origin; } catch (e) { origin = ''; }
    var exact = all.filter(function (f) { return srcOf(f) === url || (f.src && f.src === url); });
    if (exact.length) return exact[0];
    var likely = all.filter(function (f) {
      var s = srcOf(f);
      if (DOCVIEWER_SRC.test(s)) return true;
      try { return !!origin && new URL(f.src, doc.baseURI).origin === origin; } catch (e) { return false; }
    });
    // The biggest one on screen, should there be more than one.
    likely.sort(function (a, b) {
      var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    return likely[0] || null;
  }

  /* Zooms `frame` by z (1 = as Canvas had it), keeping its size on screen. */
  function zoomFrame(frame, z) {
    var st = frame.style;
    if (!frame.hasAttribute('data-cgp-dz')) {
      if (z === 1) return 1;
      frame.setAttribute('data-cgp-dz', JSON.stringify({ zoom: st.zoom || '', width: st.width || '', height: st.height || '' }));
    }
    var saved = {};
    try { saved = JSON.parse(frame.getAttribute('data-cgp-dz')) || {}; } catch (e) { saved = {}; }
    // Back to Canvas's own size first: that is the size to keep.
    st.zoom = saved.zoom;
    st.width = saved.width;
    st.height = saved.height;
    if (z === 1) { frame.removeAttribute('data-cgp-dz'); return 1; }
    var before = frame.getBoundingClientRect();
    st.zoom = String(z);
    var after = frame.getBoundingClientRect();
    if (Math.abs(after.width - before.width) > 2) st.width = (before.width / z) + 'px';
    if (Math.abs(after.height - before.height) > 2) st.height = (before.height / z) + 'px';
    return z;
  }

  /* The page's answer to the frame: {ok, z}. z null only asks how the
   * frame is zoomed now (a new file can load into a frame still zoomed). */
  function handle(msg) {
    var query = !msg || msg.z === null || msg.z === undefined;
    var z = Number(msg && msg.z);
    if (!query && !(z > 0 && z <= 1)) return { ok: false };
    var frame = findFrame(document, String((msg && msg.frameUrl) || ''));
    if (!frame) {
      if (CGP.diag && !query) CGP.diag.warn('docviewer.frameNotFound', { frames: frames(document).length });
      return { ok: false };
    }
    if (query) return { ok: true, z: frame.hasAttribute('data-cgp-dz') ? (Number(frame.style.zoom) || 1) : 1 };
    var applied = zoomFrame(frame, Math.round(z * 1000) / 1000);
    if (applied !== 1 && !watching.has(frame)) watch(frame);
    return { ok: true, z: applied };
  }

  /* A window or panel resize: the size to keep changes, so the zoom is
   * applied again from Canvas's own size. */
  var watching = new WeakSet();
  function watch(frame) {
    watching.add(frame);
    if (typeof ResizeObserver !== 'function' || !frame.parentElement) return;
    var busy = false;
    var ro = new ResizeObserver(function () {
      if (busy || !frame.isConnected) { if (!frame.isConnected) ro.disconnect(); return; }
      var z = Number(frame.style.zoom) || 1;
      if (z === 1) return;
      busy = true;
      zoomFrame(frame, z);
      setTimeout(function () { busy = false; }, 0);
    });
    ro.observe(frame.parentElement);
  }

  CGP.docZoom = { APPLY: APPLY, findFrame: findFrame, zoomFrame: zoomFrame, handle: handle };

  if (typeof window !== 'undefined' && window.top === window && typeof chrome !== 'undefined' &&
      chrome.runtime && chrome.runtime.onMessage && !globalThis.__cgpDocZoomTest) {
    chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
      if (!msg || msg.type !== APPLY) return false;
      respond(handle(msg));
      return false;
    });
  }
})();
