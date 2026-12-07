/* Gradebook+ - easier controls in DocViewer, the frame SpeedGrader shows a
 * student's file in (PDFs, Word files, scans).
 *
 * With `docViewerTools` on:
 *
 *  - Fit page / Fit width: two buttons beside DocViewer's own zoom. DocViewer
 *    stops zooming out on a file with oversized pages (a phone scan, a
 *    CamScanner "auto fit" PDF): the - button greys out with most of the page
 *    still off screen. These shrink the page to fit the viewer. The choice is
 *    remembered (chrome.storage.local), so the next student's file opens
 *    fitted too; pressing the lit button again, or DocViewer's own + / -,
 *    goes back to DocViewer's own zoom.
 *
 *    How: the SpeedGrader page zooms this frame's <iframe> element, the way
 *    zooming the whole browser out does (speedgrader/doc-zoom.js). That is
 *    the only kind of zoom under which DocViewer's annotation tools still put
 *    a mark exactly where it is clicked; zooming the page inside the frame
 *    would put every mark in the wrong place. DocViewer's toolbar and its
 *    comment boxes are zoomed back to their normal size here, so only the
 *    document gets smaller. The frame asks the page through the service
 *    worker (it is on another site, so it cannot reach the page directly).
 *
 *  - Comment boxes: the box DocViewer opens for a Point comment is made
 *    bigger (wider, taller, larger text), and Ctrl+Enter (Cmd+Enter on a Mac)
 *    saves it - no reaching for the Save button.
 *
 *  - C picks DocViewer's Point (comment) tool, when the teacher is not typing.
 *
 *  - Deleting an annotation with fewer clicks. Each presses DocViewer's own
 *    Delete (opening its menu first, when Delete is in one); only a Delete
 *    inside a pop-up over the page is ever pressed. A deleted annotation
 *    cannot be brought back, so:
 *      - the Delete key (not Backspace, which is pressed by habit after
 *        typing) leaves DocViewer's own "are you sure?" box for the teacher
 *        to answer;
 *      - a red trash button on an open pop-up, and one beside a pin when it
 *        is pointed at, are deliberate clicks on a button that says what it
 *        does, so they also answer that box - but only a box that appeared
 *        after the Delete, asks about deleting, and only with its Delete /
 *        Remove / Yes button;
 *      - the trash beside a pin opens that pin first and deletes only a
 *        pop-up that opened for it, never one that was already open (which
 *        may be another pin's).
 *
 *  - With diagnostics on, where a new pin lands against where the page was
 *    clicked, and the markup around it (docviewer.pinPlaced).
 *
 * DocViewer's markup is not Canvas's and has no stable ids (see
 * annotation-color.js), so everything is found by shape and meaning: the
 * zoom buttons by their labels, the toolbar as the strip that holds them, the
 * pages as the large images, canvases or drawings in the document, a comment box as a
 * text box with a Save (or Post) button beside it. When something is not
 * found, nothing is changed. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.DocViewerTools) return;

  var MODE_KEY = 'cgp.docviewer.fit';
  var ZOOM_MESSAGE = 'cgp.docviewer.zoom';
  var MIN_ZOOM = 0.1;
  var PAD = 24;            // visual px left around a fitted page
  var MIN_PAGE = 150;      // smaller images are not pages
  var SCAN_MS = 150;
  var HEADER_SLACK = 16;    // px a toolbar's header may add around it

  var ZOOM_OUT = /zoom\s*out/i;
  var ZOOM_IN = /zoom\s*in/i;
  var POINT_TOOL = /\bpoint\b|\bcomment\b/i;
  var NOT_POINT = /colou?r|palette|reply|delete|cancel|save|post|close|zoom/i;
  var SAVE = /^\s*(save|post|reply|submit|add( comment)?|done)\s*$/i;
  var CANCEL = /^\s*(cancel|close|discard|delete)\s*$/i;
  var DELETE = /^\s*(delete|remove|trash)(\s+(this\s+)?(annotation|comment|point|pin|mark|reply))?\s*$/i;
  var MORE = /^\s*(more|more options|more actions|options|actions|(annotation|comment) (options|actions|menu)|menu|\u2026|\.\.\.|\u22ee|\u22ef)\s*$/i;
  // The button of an "are you sure?" box that deletes, and the question
  // such a box asks: a box that asks nothing about deleting is never answered.
  var CONFIRM = /^\s*(delete|remove|yes|yes,? delete( it)?|yes,? remove( it)?)\s*$/i;
  var CONFIRM_QUESTION = /\b(delete|remove)\b/i;
  var ANNOTATION_HINT = /comment|annotation|reply|\bpoint\b|\bpin\b/i;
  var PIN = /\bpoint\b|\bpin\b|\bcomment\b|\bannotation\b/i;
  var WAIT_MS = 1500;      // for a menu or "are you sure?" box to show
  var POLL_MS = 50;

  var TRASH_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M6 1h4a1 1 0 0 1 1 1v1h3a.75.75 0 0 1 0 1.5h-.7l-.72 9.2A1.5 1.5 0 0 1 11.08 15H4.92a1.5 1.5 0 0 1-1.5-1.3L2.7 4.5H2A.75.75 0 0 1 2 3h3V2a1 1 0 0 1 1-1Zm.5 2h3v-.5h-3V3Zm-2.3 1.5.7 9h6.2l.7-9H4.2Z"/></svg>';

  /* ------------------------------------------------------------ pure */

  /**
   * The frame zoom that fits a page.
   *   page:  {width, height} of the page in the frame's own CSS px
   *   view:  {width, height} of the frame on screen (visual px), and bar:
   *          the visual height of the toolbar over the document
   *   mode:  'width' or 'page'
   * Never above 1 (that is DocViewer's own zoom's job) nor below MIN_ZOOM.
   */
  function fitZoom(page, view, mode) {
    if (!page || !(page.width > 0) || !(page.height > 0)) return 1;
    var w = Math.max(50, view.width - PAD * 2);
    var h = Math.max(50, view.height - (view.bar || 0) - PAD * 2);
    var z = w / page.width;
    if (mode === 'page') z = Math.min(z, h / page.height);
    z = Math.min(1, Math.max(MIN_ZOOM, z));
    return Math.round(z * 1000) / 1000;
  }

  function labelOf(el) {
    if (!el || !el.getAttribute) return '';
    return [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-tooltip'), el.textContent]
      .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }

  function buttons(root) {
    return Array.prototype.slice.call(root.querySelectorAll('button, [role="button"]'));
  }

  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function isOurs(el) {
    return !!(el && el.closest && el.closest('[data-cgp-dv]'));
  }

  /** DocViewer's zoom buttons: {out, in}, either may be null. */
  function zoomButtons(doc) {
    var out = null, inn = null;
    buttons(doc).forEach(function (b) {
      if (isOurs(b)) return;
      var l = labelOf(b);
      if (!out && ZOOM_OUT.test(l)) out = b;
      else if (!inn && ZOOM_IN.test(l)) inn = b;
    });
    return { out: out, in: inn };
  }

  /** The toolbar strip that holds the zoom buttons: the widest short box
   * around them. */
  function toolbar(doc, zoom) {
    var from = zoom.in || zoom.out;
    if (!from) return null;
    var best = null;
    var vw = (doc.defaultView && doc.defaultView.innerWidth) || 0;
    // Measured at its own size: the header this file zooms back (counterZoom)
    // reports itself, and the toolbar in it, that many times taller. Taken as
    // is, the toolbar was "too tall to be a toolbar" once zoomed back, so the
    // zoom came off, and went on again on the next look - a toolbar flicking
    // between big and small.
    var held = doc.querySelector('[data-cgp-dv-zoomed]');
    var k = held ? (Number(held.style.zoom) || 1) : 1;
    for (var el = from.parentElement; el && el !== doc.body && el !== doc.documentElement; el = el.parentElement) {
      var r = el.getBoundingClientRect();
      var h = held && held.contains(el) ? r.height / k : r.height;
      if (h > 120) break;
      best = el;
      if (vw && r.width >= vw * 0.9) break;
    }
    return best;
  }

  /** The document's pages, as the boxes of its large images, canvases and
   * drawings (a page's picture, or the annotation layer over it; outside the
   * toolbar): [{width, height}] in the frame's CSS px. */
  function pages(doc, bar) {
    var out = [];
    var seen = [];
    Array.prototype.forEach.call(doc.querySelectorAll('canvas, img, svg'), function (el) {
      if (isOurs(el) || (bar && bar.contains(el))) return;
      var r = el.getBoundingClientRect();
      if (r.width < MIN_PAGE || r.height < MIN_PAGE) return;
      // A page drawn in tiles: count the page box around them once.
      var box = el.closest('[class*="page" i], [data-page-number], [data-page]') || el;
      if (seen.indexOf(box) >= 0) return;
      seen.push(box);
      var b = box === el ? r : box.getBoundingClientRect();
      out.push({ width: Math.max(b.width, r.width), height: Math.max(b.height, r.height) });
    });
    return out;
  }

  /* Whether box holds one of the document's pages (outside the toolbar). */
  function holdsPage(box, bar) {
    return Array.prototype.some.call(box.querySelectorAll('canvas, img, svg'), function (el) {
      if (isOurs(el) || (bar && bar.contains(el))) return false;
      var r = el.getBoundingClientRect();
      return r.width >= MIN_PAGE && r.height >= MIN_PAGE;
    });
  }

  /** The largest page: what has to fit. */
  function biggest(list) {
    var w = 0, h = 0;
    (list || []).forEach(function (p) { w = Math.max(w, p.width); h = Math.max(h, p.height); });
    return w && h ? { width: w, height: h } : null;
  }

  /** A comment box: a text box with a Save/Post button (and usually Cancel)
   * near it - not a Free Text annotation typed on the page. Looked for only
   * in the small box around the text box (never the page itself, which may
   * hold some other comment box's Save). Returns {box, save} or null. */
  function commentBox(textarea) {
    var doc = textarea.ownerDocument || document;
    var el = textarea.parentElement;
    for (var i = 0; el && i < 6 && el !== doc.body && el !== doc.documentElement; i++, el = el.parentElement) {
      var r = el.getBoundingClientRect();
      if (r.width > 900 || r.height > 700) return null;
      var save = null, cancel = false;
      buttons(el).forEach(function (b) {
        var l = labelOf(b);
        if (!save && SAVE.test(l)) save = b;
        if (CANCEL.test(l)) cancel = true;
      });
      if (save) return { box: el, save: save, cancel: cancel };
    }
    return null;
  }

  /* Whether el, or one of the few boxes around it, is laid over the page
   * (position absolute or fixed). Unknown (no computed styles): yes. */
  function floats(el, win) {
    var gcs = win && win.getComputedStyle;
    if (typeof gcs !== 'function') return true;
    for (var i = 0; el && i < 4 && el.nodeType === 1; i++, el = el.parentElement) {
      var p = '';
      try { p = gcs.call(win, el).position; } catch (e) { return true; }
      if (p === 'absolute' || p === 'fixed') return true;
    }
    return false;
  }

  function isTyping(el) {
    if (!el) return false;
    var tag = (el.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
  }

  /* ------------------------------------------------------------ the controller */

  function DocViewerTools(ctx) {
    this.settings = ctx && ctx.settings;
    this.doc = (ctx && ctx.document) || document;
    this.win = this.doc.defaultView || globalThis;
    this.send = (ctx && ctx.send) || sendZoom;
    this.storage = ctx && ctx.storage !== undefined ? ctx.storage : localStore();
    this.mode = '';            // 'page' | 'width' | '' (DocViewer's own zoom)
    this.z = 1;                // the zoom the SpeedGrader page has applied
    this.timer = null;
    this.fitTries = 0;
    this.lastAsked = null;
    this.group = null;
    this.fitView = null;
    // Whether the page this frame sits in can zoom it (SpeedGrader answers;
    // DocViewer shown anywhere else - a submission's own page - does not):
    // the Fit buttons appear only once it has said so.
    this.canZoom = false;
  }

  var P = DocViewerTools.prototype;

  P.enabled = function () {
    return !!(this.settings && this.settings.values && this.settings.values.docViewerTools);
  };

  P.start = function () {
    var self = this;
    var doc = this.doc;
    doc.addEventListener('keydown', function (e) { self.onKey(e); }, true);
    doc.addEventListener('click', function (e) { self.onClick(e); }, true);
    doc.addEventListener('mouseover', function (e) { self.onHover(e); }, true);
    if (this.win.addEventListener) this.win.addEventListener('resize', function () { self.schedule(); });
    if (typeof MutationObserver !== 'undefined' && doc.body) {
      new MutationObserver(function (recs) {
        for (var i = 0; i < recs.length; i++) if (!isOurs(recs[i].target)) { self.schedule(); return; }
      }).observe(doc.body, { childList: true, subtree: true });
    }
    var ready = this.storage ? this.storage.get(MODE_KEY).then(function (v) {
      var m = v && v[MODE_KEY];
      self.mode = m === 'page' || m === 'width' ? m : '';
    }, function () { /* no memory: DocViewer's zoom */ }) : Promise.resolve();
    // The next student's file can load into a frame still zoomed for the
    // last one: ask the page how it is zoomed before anything is measured.
    return ready.then(function () { return self.send(null); }).then(function (res) {
      if (res && res.ok) self.canZoom = true;
      if (res && res.ok && typeof res.z === 'number') self.z = res.z;
      if (!self.mode && self.z !== 1) self.applyZoom(1);
      self.scan();
    }, function () { self.scan(); });
  };

  P.schedule = function () {
    var self = this;
    if (this.timer) return;
    this.timer = setTimeout(function () { self.timer = null; self.scan(); }, SCAN_MS);
  };

  P.scan = function () {
    var doc = this.doc;
    if (!this.enabled()) {
      if (this.group && this.group.parentElement) this.group.parentElement.removeChild(this.group);
      if (this.z !== 1) this.applyZoom(1);
      return;
    }
    this.injectStyle();
    var zoom = zoomButtons(doc);
    var bar = toolbar(doc, zoom);
    this.bar = bar;
    if (bar && this.canZoom) this.placeButtons(zoom);
    else if (this.group && this.group.parentElement) this.group.parentElement.removeChild(this.group);
    this.tidyCommentBoxes();
    this.addTrashButtons();
    this.counterZoom(bar);
    if (this.mode && this.canZoom) this.fit();
  };

  /* ------------------------------------------------------------ fitting */

  P.placeButtons = function (zoom) {
    var anchor = zoom.in || zoom.out;
    if (!anchor || !anchor.parentElement) return;
    if (!this.group) this.group = this.buildButtons();
    var g = this.group;
    if (g.parentElement !== anchor.parentElement || g.previousElementSibling !== anchor) {
      anchor.parentElement.insertBefore(g, anchor.nextSibling);
    }
    var mode = this.mode;
    Array.prototype.forEach.call(g.querySelectorAll('button'), function (b) {
      var on = b.getAttribute('data-fit') === mode;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  };

  P.buildButtons = function () {
    var self = this;
    var g = this.doc.createElement('span');
    g.className = 'cgp-dv-fit';
    g.setAttribute('data-cgp-dv', '');
    g.setAttribute('role', 'group');
    g.setAttribute('aria-label', 'Fit the page');
    [['page', 'Fit page', 'Shrink each page to fit the viewer'], ['width', 'Fit width', 'Shrink each page to the viewer’s width']].forEach(function (d) {
      var b = self.doc.createElement('button');
      b.type = 'button';
      b.className = 'cgp-dv-fit__btn';
      b.setAttribute('data-fit', d[0]);
      b.setAttribute('aria-pressed', 'false');
      b.title = d[2] + ' (press again for normal zoom)';
      b.textContent = d[1];
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        self.choose(self.mode === d[0] ? '' : d[0]);
      });
      g.appendChild(b);
    });
    return g;
  };

  /* The teacher's choice: remembered for the next file. keepZoom (DocViewer's
   * own + / - pressed after a fit): stop fitting, but leave the zoom where the
   * fit put it, so its - makes the page smaller from there, not bigger. */
  P.choose = function (mode, keepZoom) {
    this.mode = mode;
    this.fitTries = 0;
    if (this.storage) {
      var o = {};
      o[MODE_KEY] = mode;
      try { Promise.resolve(this.storage.set(o)).catch(function () { /* this tab only */ }); } catch (e) { /* ignore */ }
    }
    if (CGP.diag) CGP.diag.bump('docviewer.fit.' + (mode || 'off'));
    if (!mode && !keepZoom) this.applyZoom(1);
    this.scan();
  };

  /* What the frame looks like on screen, in visual px. */
  P.view = function () {
    var z = this.z;
    var bar = this.bar ? this.bar.getBoundingClientRect().height * z : 0;
    return { width: this.win.innerWidth * z, height: this.win.innerHeight * z, bar: bar };
  };

  P.fit = function () {
    // Mid-request the frame's size and this.z disagree: measure after.
    if (this.lastAsked !== null) return;
    var page = biggest(pages(this.doc, this.bar));
    if (!page) return;
    var view = this.view();
    // The viewer itself changed size (the window, SpeedGrader's panel): a
    // fresh set of tries. A zoom alone leaves its size on screen as it was.
    var last = this.fitView;
    if (last && (Math.abs(view.width - last.width) > 2 || Math.abs(view.height - last.height) > 2)) this.fitTries = 0;
    this.fitView = view;
    var want = fitZoom(page, view, this.mode);
    // DocViewer may re-fit its pages to the wider frame: a few tries, then
    // whatever it settled on.
    if (Math.abs(want - this.z) < 0.01 || this.fitTries > 4) return;
    this.fitTries++;
    this.applyZoom(want);
  };

  P.applyZoom = function (z) {
    var self = this;
    if (this.lastAsked === z) return;
    this.lastAsked = z;
    Promise.resolve(this.send(z)).then(function (res) {
      self.lastAsked = null;
      if (res && res.ok && typeof res.z === 'number') {
        self.z = res.z;
        self.counterZoom(self.bar);
        self.schedule();
      }
    }, function () { self.lastAsked = null; });
  };

  /* The toolbar and the comment boxes keep their normal size. The toolbar
   * is zoomed back (it sits at the top, in its own row); a comment box is
   * scaled back from its corner instead (CSS `scale`, which leaves where
   * DocViewer put it alone - a zoom would move it away from its pin too),
   * from the right-hand corner when it would otherwise run off the viewer.
   *
   * What is zoomed back is the outermost box that is only the toolbar's
   * strip (headerOf): DocViewer holds its toolbar in a header of a fixed
   * height, and zooming the toolbar alone left it taller than that header -
   * cut off to a thin sliver with the document drawn over the rest. */
  P.counterZoom = function (bar) {
    var undo = this.z >= 0.999 ? '' : String(Math.round(1000 / this.z) / 1000);
    var head = bar ? this.headerOf(bar) : null;
    // Anything zoomed back before that is not this header (an earlier
    // file's toolbar, or the toolbar itself before its header was known).
    Array.prototype.forEach.call(this.doc.querySelectorAll('[data-cgp-dv-zoomed]'), function (el) {
      if (undo && el === head) return;
      el.style.zoom = '';
      el.removeAttribute('data-cgp-dv-zoomed');
    });
    var before = head ? head.getBoundingClientRect().height / (Number(head.style.zoom) || 1) : 0;
    if (head && undo) {
      if (head.style.zoom !== undo) head.style.zoom = undo;
      head.setAttribute('data-cgp-dv-zoomed', '');
    }
    var vw = this.win.innerWidth;
    Array.prototype.forEach.call(this.doc.querySelectorAll('[data-cgp-dv-popup]'), function (el) {
      if (el.style.scale !== undo) el.style.scale = undo;
      if (!undo) { el.style.transformOrigin = ''; return; }
      el.style.transformOrigin = 'top left';
      var r = el.getBoundingClientRect();
      if (r.right > vw - 4 && r.left - (r.width - r.width / Number(undo)) >= 4) el.style.transformOrigin = 'top right';
    });
    this.makeRoom(head, before);
  };

  /** The outermost box around the toolbar that is no taller than the
   * toolbar itself (give or take a few px of padding): the header strip it
   * sits in. Measured unzoomed: a header already zoomed back is kept while
   * it still holds the toolbar. */
  P.headerOf = function (bar) {
    var doc = this.doc;
    var held = doc.querySelector('[data-cgp-dv-zoomed]');
    if (held && held !== bar && held.contains(bar)) return held;
    var zoomOf = function (el) { return Number(el.style.zoom) || 1; };
    var h = bar.getBoundingClientRect().height / zoomOf(bar);
    if (!(h > 0)) return bar;
    var best = bar;
    for (var el = bar.parentElement; el && el !== doc.body && el !== doc.documentElement; el = el.parentElement) {
      var r = el.getBoundingClientRect();
      if (!(r.height > 0) || r.height > h + HEADER_SLACK) break;
      // A box sized like the toolbar that also holds the document (which
      // DocViewer may lay over the page): zooming it would undo the fit.
      if (holdsPage(el, bar)) break;
      best = el;
    }
    return best;
  };

  /* The toolbar, back at its normal size, is taller in the zoomed frame's
   * own px. A document area placed under it at a fixed top (DocViewer's
   * scrolling box) is moved down to match, so the toolbar never covers the
   * top of the page; at zoom 1 it goes back. A toolbar in the normal flow
   * pushes the document down by itself. */
  P.makeRoom = function (bar, barHeight) {
    var doc = this.doc;
    var win = this.win;
    var moved = Array.prototype.slice.call(doc.querySelectorAll('[data-cgp-dv-top]'));
    var restore = function (el) {
      el.style.top = el.getAttribute('data-cgp-dv-top');
      el.removeAttribute('data-cgp-dv-top');
    };
    if (!bar || this.z >= 0.999) { moved.forEach(restore); return; }
    var r = bar.getBoundingClientRect();
    var want = r.top + r.height;
    var candidates = [];
    for (var el = bar; el && el !== doc.body && el !== doc.documentElement; el = el.parentElement) {
      for (var sib = el.nextElementSibling; sib; sib = sib.nextElementSibling) candidates.push(sib);
    }
    candidates.forEach(function (c) {
      if (isOurs(c)) return;
      var cs = win.getComputedStyle ? win.getComputedStyle(c) : null;
      if (!cs || (cs.position !== 'absolute' && cs.position !== 'fixed')) return;
      var was = c.hasAttribute('data-cgp-dv-top');
      var top = parseFloat(was ? (c.getAttribute('data-cgp-dv-top') || cs.top) : cs.top);
      // Placed right under the toolbar as Canvas drew it.
      if (!was && !(Math.abs(top - (r.top + barHeight)) <= 3)) return;
      if (!was) c.setAttribute('data-cgp-dv-top', c.style.top || '');
      var px = Math.round(want) + 'px';
      if (c.style.top !== px) c.style.top = px;
    });
  };

  /* ------------------------------------------------------------ comments */

  P.tidyCommentBoxes = function () {
    var self = this;
    Array.prototype.forEach.call(this.doc.querySelectorAll('textarea'), function (t) {
      if (isOurs(t) || t.hasAttribute('data-cgp-dv-comment') || !visible(t)) return;
      var c = commentBox(t);
      if (!c) return;
      t.setAttribute('data-cgp-dv-comment', '');
      // Widened (and kept at its normal size when the frame is zoomed) only
      // when it floats over the page - a pop-up. A reply box in DocViewer's
      // comment list, in the page's flow, keeps its width: only its text
      // box grows taller.
      if (floats(c.box, self.win)) c.box.setAttribute('data-cgp-dv-popup', '');
      var mac = /Mac|iPhone|iPad/.test((self.win.navigator && self.win.navigator.platform) || '');
      if (!t.getAttribute('title')) t.setAttribute('title', (mac ? '⌘' : 'Ctrl') + '+Enter saves this comment');
      if (CGP.diag) CGP.diag.bump('docviewer.commentBox');
    });
  };

  P.onKey = function (e) {
    if (!this.enabled() || !e || e.defaultPrevented) return;
    var t = e.target;
    // Ctrl/Cmd+Enter in a comment box: its Save button.
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && t && t.hasAttribute && t.hasAttribute('data-cgp-dv-comment')) {
      var c = commentBox(t);
      if (c && !c.save.disabled && c.save.getAttribute('aria-disabled') !== 'true') {
        e.preventDefault();
        e.stopPropagation();
        c.save.click();
        if (CGP.diag) CGP.diag.bump('docviewer.saveByKey');
      }
      return;
    }
    // Delete: DocViewer's own Delete for the open annotation. Its "are you
    // sure?" box is left for the teacher to answer: a key pressed by mistake
    // (the pop-up of a comment just saved stays open) must not delete it.
    if (e.key === 'Delete' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey &&
        !isTyping(t) && !isTyping(this.doc.activeElement)) {
      var open = this.openAnnotation();
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        this.deleteAnnotation(open, { confirm: false });
        if (CGP.diag) CGP.diag.bump('docviewer.deleteByKey');
      }
      return;
    }
    // C: the Point (comment) tool.
    if ((e.key === 'c' || e.key === 'C') && !e.ctrlKey && !e.metaKey && !e.altKey && !isTyping(t) && !isTyping(this.doc.activeElement)) {
      var tool = this.pointTool();
      if (tool) {
        e.preventDefault();
        tool.click();
        if (CGP.diag) CGP.diag.bump('docviewer.commentKey');
      }
    }
  };

  P.pointTool = function () {
    var bar = this.bar || this.doc;
    var hit = null;
    buttons(bar).forEach(function (b) {
      if (hit || isOurs(b)) return;
      var l = labelOf(b);
      if (POINT_TOOL.test(l) && !NOT_POINT.test(l)) hit = b;
    });
    return hit;
  };

  /* ------------------------------------------------------------ deleting */

  /* DocViewer's own controls outside its toolbar: the ones a pin's pop-up
   * (or a selected mark's) shows. */
  P.controls = function (root, re) {
    var bar = this.bar;
    return Array.prototype.slice.call((root || this.doc).querySelectorAll('button, [role="button"], [role="menuitem"]'))
      .filter(function (b) {
        if (isOurs(b) || (bar && bar.contains(b)) || !visible(b)) return false;
        return re.test(labelOf(b));
      });
  };

  /* The box laid over the page around a control: the pop-up it is in. */
  P.popupOf = function (el) {
    var win = this.win;
    var gcs = win.getComputedStyle;
    for (var i = 0; el && i < 8 && el !== this.doc.body && el.nodeType === 1; i++, el = el.parentElement) {
      var r = el.getBoundingClientRect();
      if (r.width > 900 || r.height > 700) return null;
      var pos = '';
      try { pos = typeof gcs === 'function' ? gcs.call(win, el).position : ''; } catch (e) { pos = ''; }
      if ((pos === 'absolute' || pos === 'fixed') && !holdsPage(el, this.bar)) return el;
    }
    return null;
  };

  /** The annotation open now: {box, del, more} - its pop-up, and the Delete
   * button in it or the menu button that holds Delete. null when none. */
  P.openAnnotation = function () {
    // Only inside a pop-up over the page: never a Delete in a list of
    // comments elsewhere, which would delete some other annotation.
    var self = this;
    var inPopup = function (el) { var box = self.popupOf(el); return !!(box && self.isAnnotationPopup(box)); };
    var del = this.controls(null, DELETE).filter(inPopup)[0] || null;
    var more = del ? null : (this.controls(null, MORE).filter(inPopup)[0] || null);
    if (!del && !more) return null;
    return { box: this.popupOf(del || more), del: del, more: more };
  };

  /* An annotation's pop-up, not some other floating box (a menu, a
   * notice): it holds a comment box, or something named as a comment,
   * annotation or reply. */
  P.isAnnotationPopup = function (box) {
    if (box.querySelector('textarea')) return true;
    if (ANNOTATION_HINT.test((box.getAttribute('aria-label') || '') + ' ' + String(box.getAttribute('class') || ''))) return true;
    return Array.prototype.some.call(box.querySelectorAll('[aria-label], [role="article"], [class]'), function (el) {
      if (isOurs(el)) return false;
      return ANNOTATION_HINT.test((el.getAttribute('aria-label') || '') + ' ' + String(el.getAttribute('class') || ''));
    });
  };

  /* Waits (up to WAIT_MS) for find() to return something; then do(it). */
  P.when = function (find, done) {
    var self = this;
    var waited = 0;
    (function look() {
      var hit = find.call(self);
      if (hit) { done.call(self, hit); return; }
      if ((waited += POLL_MS) > WAIT_MS) return;
      setTimeout(look, POLL_MS);
    })();
  };

  /* Presses DocViewer's own Delete (opening its menu first if Delete is in
   * one), then - unless opts.confirm is false - the Delete / Yes of the
   * "are you sure?" box this Delete opens, if one shows and asks about
   * deleting. */
  P.deleteAnnotation = function (open, opts) {
    var self = this;
    // A box's question, without its buttons' own labels (a "Delete" button
    // would otherwise make any box look like it asks about deleting).
    var questionOf = function (box) {
      var text = String(box.textContent || '');
      Array.prototype.forEach.call(box.querySelectorAll('button, [role="button"]'), function (b) {
        var label = String(b.textContent || '');
        // The label's last occurrence: buttons follow the question, and the
        // question may use the same word ("Delete this annotation?").
        var at = label ? text.lastIndexOf(label) : -1;
        if (at >= 0) text = text.slice(0, at) + ' ' + text.slice(at + label.length);
      });
      return text;
    };
    var confirm = !(opts && opts.confirm === false);
    var DIALOGS = '[role="dialog"], [role="alertdialog"], dialog';
    var press = function (del) {
      // Only an "are you sure?" box that this Delete opens: never one that
      // was already showing.
      var already = Array.prototype.slice.call(self.doc.querySelectorAll(DIALOGS)).filter(visible);
      del.click();
      if (!confirm) return;
      self.when(function () {
        var dialogs = Array.prototype.slice.call(self.doc.querySelectorAll(DIALOGS));
        for (var i = 0; i < dialogs.length; i++) {
          if (!visible(dialogs[i]) || isOurs(dialogs[i]) || dialogs[i].contains(del) || already.indexOf(dialogs[i]) >= 0) continue;
          if (!CONFIRM_QUESTION.test(questionOf(dialogs[i]))) continue;
          var yes = self.controls(dialogs[i], CONFIRM)[0];
          if (yes) return yes;
        }
        return null;
      }, function (yes) { yes.click(); });
    };
    if (open.del) { press(open.del); return; }
    if (!open.more) return;
    // The menu it opens is a floating box of its own (it need not look like
    // a comment): a Delete in a box that was not there before the click.
    var old = Array.prototype.slice.call(this.doc.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"]'));
    open.more.click();
    this.when(function () {
      return self.controls(null, DELETE).filter(function (d) {
        var box = self.popupOf(d);
        return !!box && (box === open.box || open.box.contains(box) || old.every(function (o) { return !o.contains(d); }));
      })[0] || null;
    }, press);
  };

  /* A trash button on each open pop-up that has a way to delete: one click. */
  P.addTrashButtons = function () {
    var self = this;
    var open = this.openAnnotation();
    var box = open && open.box;
    Array.prototype.forEach.call(this.doc.querySelectorAll('.cgp-dv-trash--popup'), function (b) {
      if (!box || b.parentElement !== box) b.parentElement.removeChild(b);
    });
    if (!box || box.querySelector(':scope > .cgp-dv-trash--popup')) return;
    var b = this.trashButton('cgp-dv-trash--popup');
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      var now = self.openAnnotation();
      if (now) self.deleteAnnotation(now);
      if (CGP.diag) CGP.diag.bump('docviewer.deleteByTrash');
    });
    box.appendChild(b);
  };

  P.trashButton = function (cls) {
    var b = this.doc.createElement('button');
    b.type = 'button';
    b.className = 'cgp-dv-trash ' + cls;
    b.setAttribute('data-cgp-dv', '');
    b.setAttribute('aria-label', 'Delete this annotation');
    b.title = 'Delete this annotation (or select it and press Delete)';
    b.innerHTML = TRASH_SVG;
    return b;
  };

  /* A pin on the page (DocViewer's point annotation, named by its label):
   * pointing at it shows a trash button beside it. Pressing that opens the
   * pin, as a click on it would, and deletes it. */
  P.pinOf = function (el) {
    var bar = this.bar;
    for (var i = 0; el && i < 4 && el.nodeType === 1 && el !== this.doc.body; i++, el = el.parentElement) {
      if (isOurs(el) || (bar && bar.contains(el))) return null;
      if (!el.getAttribute('aria-label') && !el.getAttribute('title')) continue;
      var l = labelOf(el);
      var r = el.getBoundingClientRect();
      if (r.width > 0 && r.width <= 64 && r.height <= 64 && PIN.test(l) && !NOT_POINT.test(l)) return el;
    }
    return null;
  };

  P.onHover = function (e) {
    if (!this.enabled() || !e || !e.target) return;
    if (isOurs(e.target)) return;
    var pin = this.pinOf(e.target);
    var b = this.hoverTrash;
    if (!pin) return;
    var self = this;
    if (!b) {
      b = this.hoverTrash = this.trashButton('cgp-dv-trash--hover');
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var target = b.cgpPin;
        b.style.display = 'none';
        if (!target || !target.isConnected) return;
        // Always this pin's own pop-up: one already open may be another
        // pin's. The pin is opened by a click, and only a pop-up that was
        // not open before that click is deleted - so when the click opens
        // nothing (DocViewer ignored it, or it closed this pin's own pop-up),
        // nothing is deleted rather than whichever pop-up happens to be open.
        var before = self.openAnnotation();
        var beforeBox = before && before.box;
        target.dispatchEvent(new self.win.MouseEvent('click', { bubbles: true, cancelable: true, view: self.win }));
        setTimeout(function () {
          self.when(function () {
            var now = self.openAnnotation();
            // Only a new pop-up box. Where DocViewer reuses one box for every
            // pin, nothing is deleted: new buttons alone don't prove it is
            // this pin's (a redraw of the open pin's pop-up makes new ones).
            return now && now.box !== beforeBox ? now : null;
          }, self.deleteAnnotation);
        }, 200);
        if (CGP.diag) CGP.diag.bump('docviewer.deleteByHover');
      });
      this.doc.body.appendChild(b);
    }
    // Placed on the screen (fixed), and hidden when anything scrolls:
    // DocViewer scrolls its pages in a box of its own, which would leave the
    // button behind while the pin moves away.
    var r = pin.getBoundingClientRect();
    b.cgpPin = pin;
    b.style.display = '';
    b.style.left = Math.round(r.right + 2) + 'px';
    b.style.top = Math.round(r.top - 2) + 'px';
    if (!this.hoverScrollBound) {
      this.hoverScrollBound = true;
      this.doc.addEventListener('scroll', function () { if (self.hoverTrash) self.hoverTrash.style.display = 'none'; }, true);
    }
    clearTimeout(this.hoverTimer);
    var hide = function () { b.style.display = 'none'; };
    this.hoverTimer = setTimeout(hide, 2500);
  };

  /* With diagnostics on: where a new pin landed against where the page was
   * clicked, and the markup around it - what is needed to make pins land
   * where they are put. No text from the document is recorded. */
  P.notePinPlacement = function (e) {
    if (!CGP.diag || !CGP.diag.enabled) return;
    var tool = this.pointTool();
    if (!tool || !/true/.test(String(tool.getAttribute('aria-pressed') || tool.getAttribute('aria-checked') || tool.getAttribute('aria-selected')))) return;
    if (!e.target || isOurs(e.target) || (this.bar && this.bar.contains(e.target))) return;
    var self = this;
    var x = e.clientX, y = e.clientY;
    setTimeout(function () {
      var near = null, best = Infinity;
      Array.prototype.forEach.call(self.doc.querySelectorAll('[aria-label], [title]'), function (el) {
        var p = self.pinOf(el);
        if (!p) return;
        var r = p.getBoundingClientRect();
        var d = Math.hypot(r.left + r.width / 2 - x, r.top + r.height / 2 - y);
        if (d < best) { best = d; near = p; }
      });
      var shape = function (el) {
        var out = [];
        for (var i = 0; el && i < 6 && el.nodeType === 1; i++, el = el.parentElement) {
          var cs = null;
          try { cs = self.win.getComputedStyle(el); } catch (er) { cs = null; }
          out.push([el.tagName.toLowerCase(), String(el.getAttribute('class') || '').slice(0, 60),
            el.getAttribute('role') || '', (el.getAttribute('aria-label') || '').slice(0, 40),
            cs ? cs.position + ' ' + cs.transform + ' zoom ' + cs.zoom : ''].join(' | '));
        }
        return out;
      };
      var r = near && near.getBoundingClientRect();
      CGP.diag.log('docviewer.pinPlaced', {
        click: [Math.round(x), Math.round(y)], frameZoom: self.z, dpr: self.win.devicePixelRatio,
        pin: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null,
        markup: near ? shape(near) : shape(e.target)
      });
    }, 800);
  };

  /* DocViewer's own + / -: its zoom again, from where the fit left it. */
  P.onClick = function (e) {
    if (e && e.isTrusted !== false && this.enabled()) this.notePinPlacement(e);
    if (!this.mode || !e || e.isTrusted === false) return;
    var b = e.target && e.target.closest && e.target.closest('button, [role="button"]');
    if (!b || isOurs(b)) return;
    var l = labelOf(b);
    if (ZOOM_IN.test(l) || ZOOM_OUT.test(l)) this.choose('', true);
  };

  P.injectStyle = function () {
    var doc = this.doc;
    if (doc.getElementById('cgp-dv-style')) return;
    var s = doc.createElement('style');
    s.id = 'cgp-dv-style';
    s.textContent = [
      '.cgp-dv-fit{display:inline-flex!important;align-items:center;gap:4px;margin:0 6px;vertical-align:middle;flex:none!important}',
      '.cgp-dv-fit button.cgp-dv-fit__btn{all:unset;box-sizing:border-box!important;display:inline-block!important;width:auto!important;',
      'min-width:0!important;height:28px!important;margin:0!important;padding:0 10px!important;border:1px solid rgba(255,255,255,.45)!important;',
      'border-radius:4px!important;font:600 12.5px/26px "Lato","Helvetica Neue",Arial,sans-serif!important;text-align:center!important;',
      'color:#fff!important;background:transparent!important;cursor:pointer!important;white-space:nowrap!important}',
      '.cgp-dv-fit button.cgp-dv-fit__btn:hover{background:rgba(255,255,255,.14)!important}',
      '.cgp-dv-fit button.cgp-dv-fit__btn:focus-visible{outline:2px solid #fff!important;outline-offset:2px}',
      '.cgp-dv-fit button.cgp-dv-fit__btn[aria-pressed="true"]{background:#fff!important;color:#2d3b45!important;border-color:#fff!important}',
      '[data-cgp-dv-popup]{min-width:min(380px,90vw)!important;max-width:none!important}',
      'button.cgp-dv-trash{all:unset;box-sizing:border-box!important;display:inline-flex;align-items:center;justify-content:center;',
      'width:28px!important;height:28px!important;border-radius:50%!important;background:#c0392b!important;color:#fff!important;',
      'cursor:pointer!important;box-shadow:0 2px 6px rgba(0,0,0,.3)!important;z-index:2147483000!important}',
      'button.cgp-dv-trash:hover{background:#a5281b!important}',
      'button.cgp-dv-trash:focus-visible{outline:2px solid #fff!important;outline-offset:1px}',
      'button.cgp-dv-trash--popup{position:absolute!important;top:-12px!important;right:-12px!important}',
      'button.cgp-dv-trash--hover{position:fixed!important}',
      'textarea[data-cgp-dv-comment]{box-sizing:border-box!important;min-height:120px!important;font-size:14.5px!important;',
      'line-height:1.45!important;padding:8px 10px!important;resize:vertical!important}',
      '[data-cgp-dv-popup] textarea[data-cgp-dv-comment]{width:100%!important;min-width:min(340px,86vw)!important;resize:both!important}'
    ].join('');
    (doc.head || doc.documentElement).appendChild(s);
  };

  /* ------------------------------------------------------------ wiring */

  function sendZoom(z) {
    return new Promise(function (resolve) {
      try {
        // z null: only asks how the frame is zoomed now.
        chrome.runtime.sendMessage({ type: ZOOM_MESSAGE, z: z }, function (res) {
          void (chrome.runtime && chrome.runtime.lastError);
          resolve(res || null);
        });
      } catch (e) { resolve(null); }
    });
  }

  function localStore() {
    var local = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
    return local ? { get: function (k) { return local.get(k); }, set: function (o) { return local.set(o); } } : null;
  }

  CGP.DocViewerTools = DocViewerTools;
  CGP.docViewer = {
    fitZoom: fitZoom, zoomButtons: zoomButtons, toolbar: toolbar, pages: pages, biggest: biggest,
    commentBox: commentBox, ZOOM_MESSAGE: ZOOM_MESSAGE, MODE_KEY: MODE_KEY
  };

  // Boot: DocViewer only (it has zoom buttons); elsewhere nothing is found.
  if (typeof document !== 'undefined' && typeof chrome !== 'undefined' && chrome.storage && CGP.settings &&
      !globalThis.__cgpDocViewerTest) {
    CGP.settings.load().then(function () {
      var tools = new DocViewerTools({ settings: CGP.settings });
      tools.start();
      if (typeof CGP.settings.onChange === 'function') CGP.settings.onChange(function () { tools.scan(); });
    }, function () { /* no settings, no tools */ });
  }
})();
