/* DocViewer, the frame SpeedGrader shows a student's file in: Fit page /
 * Fit width (speedgrader/docviewer-tools.js zooms through
 * speedgrader/doc-zoom.js on the SpeedGrader page), a bigger comment box that
 * Ctrl/Cmd+Enter saves, and C for the comment tool. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { suite, assert: a } = require('./harness');
const { loadGradebookDom, domshim } = require('./domharness');

const ROOT = path.resolve(__dirname, '..');
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function el(tag, attrs, kids) {
  const e = new domshim.FakeElement(tag);
  Object.keys(attrs || {}).forEach((k) => {
    if (k === 'class') e.className = attrs[k];
    else if (k === 'text') e.textContent = attrs[k];
    else e.setAttribute(k, attrs[k]);
  });
  (kids || []).forEach((k) => e.appendChild(k));
  return e;
}

let loaded = false;
function load() {
  const CGP = loadGradebookDom();
  if (!loaded) {
    loaded = true;
    globalThis.__cgpDocViewerTest = true;
    globalThis.__cgpDocZoomTest = true;
    ['src/speedgrader/docviewer-tools.js', 'src/speedgrader/doc-zoom.js'].forEach((rel) => {
      vm.runInThisContext(src(rel), { filename: rel });
    });
  }
  return CGP;
}

/* DocViewer's toolbar (zoom - / +, the annotation tools) and a comment box. */
function viewer(opts) {
  const CGP = load();
  const doc = domshim.install();
  const zoomOut = el('button', { 'aria-label': 'Zoom out' });
  const zoomIn = el('button', { 'aria-label': 'Zoom in' });
  const select = el('button', { 'aria-label': 'Select', 'aria-pressed': 'true' });
  const point = el('button', { 'aria-label': 'Point annotation', 'aria-pressed': 'false' });
  const color = el('button', { 'aria-label': 'Annotation markup color Red' });
  const bar = el('div', { role: 'toolbar' }, [zoomOut, zoomIn, select, point, color]);
  bar.setRect({ left: 0, top: 0, width: 1100, height: 52 });
  doc.body.appendChild(bar);
  const box = el('textarea', { 'aria-label': 'Add a comment' });
  box.setRect({ left: 400, top: 300, width: 200, height: 40 });
  const save = el('button', { text: 'Save' });
  const cancel = el('button', { text: 'Cancel' });
  const popup = el('div', { class: 'Popup' }, [box, el('div', {}, [cancel, save])]);
  popup.style.position = 'absolute';            // DocViewer's pop-up floats over the page
  if (!(opts && opts.noPopup)) doc.body.appendChild(popup);
  const freeText = el('textarea', {});
  freeText.setRect({ left: 50, top: 600, width: 300, height: 60 });
  doc.body.appendChild(el('div', { class: 'FreeText' }, [freeText]));
  const sent = [];
  const tools = new CGP.DocViewerTools({
    settings: { values: { docViewerTools: !(opts && opts.off) } }, document: doc, storage: null,
    send: (z) => { sent.push(z); return Promise.resolve({ ok: true, z: z === null ? 1 : z }); }
  });
  tools.canZoom = !(opts && opts.cannotZoom);   // what start() learns from the page's answer
  [point, save, zoomIn].forEach((b) => { b.clicks = 0; b.addEventListener('click', () => { b.clicks++; }); });
  return { CGP, doc, tools, bar, zoomIn, zoomOut, point, box, save, popup, freeText, sent };
}

function key(target, k, mods) {
  const e = Object.assign({ key: k, target, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false }, mods || {});
  e.preventDefault = () => { e.defaultPrevented = true; };
  e.stopPropagation = () => {};
  return e;
}

suite('DocViewer: fit the page', (test) => {
  test('fit page and fit width: the zoom that fits a page in the viewer, never above 1', () => {
    const { CGP } = viewer();
    const fit = CGP.docViewer.fitZoom;
    // A phone scan: 2550 x 3300 px at DocViewer's smallest zoom, in a 1120 x 836 viewer.
    const page = { width: 1275, height: 1650 };
    const view = { width: 1120, height: 836, bar: 52 };
    a.eq(fit(page, view, 'page'), Math.round((836 - 52 - 48) / 1650 * 1000) / 1000, 'the whole page');
    a.eq(fit(page, view, 'width'), Math.round((1120 - 48) / 1275 * 1000) / 1000, 'its width');
    a.eq(fit({ width: 500, height: 600 }, view, 'page'), 1, 'a page that already fits is left to DocViewer');
    a.eq(fit({ width: 90000, height: 90000 }, view, 'page'), 0.1, 'never smaller than 10%');
    a.eq(fit(null, view, 'page'), 1);
  });

  test('Fit page / Fit width sit right after DocViewer’s zoom-in button', () => withShim(() => {
    const t = viewer();
    t.tools.scan();
    const g = t.doc.querySelector('.cgp-dv-fit');
    a.ok(g, 'added');
    a.eq(t.zoomIn.nextElementSibling, g);
    a.deep(g.querySelectorAll('button').map((b) => b.textContent), ['Fit page', 'Fit width']);
    t.tools.scan();
    a.eq(t.doc.querySelectorAll('.cgp-dv-fit').length, 1, 'once');
  }));

  test('choosing one remembers it; pressing it again goes back to DocViewer’s zoom', () => withShim(async () => {
    const t = viewer();
    const stored = {};
    t.tools.storage = { get: async () => stored, set: async (o) => Object.assign(stored, o) };
    t.tools.scan();
    t.tools.choose('page');
    a.eq(stored[t.CGP.docViewer.MODE_KEY], 'page');
    a.eq(t.doc.querySelector('[data-fit="page"]').getAttribute('aria-pressed'), 'true');
    t.tools.z = 0.5;
    t.tools.choose('');
    a.eq(stored[t.CGP.docViewer.MODE_KEY], '');
    a.eq(t.sent[t.sent.length - 1], 1, 'zoom back to 1');
  }));

  test('the next file asks how its frame is zoomed before measuring anything', () => withShim(async () => {
    const t = viewer();
    t.tools.storage = { get: async () => ({ [t.CGP.docViewer.MODE_KEY]: 'page' }), set: async () => {} };
    t.tools.send = (z) => { t.sent.push(z); return Promise.resolve({ ok: true, z: z === null ? 0.45 : z }); };
    await t.tools.start();
    a.eq(t.sent[0], null, 'a question first');
    a.eq(t.tools.z, 0.45);
    a.eq(t.tools.mode, 'page');
    a.eq(t.bar.style.zoom, String(Math.round(1000 / 0.45) / 1000), 'the toolbar keeps its normal size');
  }));

  test('a toolbar inside a fixed-height header: the header is zoomed back, so the toolbar is not cut off', () => withShim(async () => {
    const t = viewer();
    // DocViewer: <header 56px><toolbar/></header>, and the document beside it.
    const header = el('div', { class: 'Header' });
    header.setRect({ left: 0, top: 0, width: 1100, height: 56 });
    t.doc.body.insertBefore(header, t.bar);
    header.appendChild(t.bar);
    const pageImg = el('canvas', {});
    pageImg.setRect({ left: 100, top: 80, width: 800, height: 1000 });
    const viewerBox = el('div', { class: 'Viewer' }, [pageImg]);
    viewerBox.setRect({ left: 0, top: 56, width: 1100, height: 900 });
    t.doc.body.appendChild(viewerBox);
    t.tools.storage = { get: async () => ({ [t.CGP.docViewer.MODE_KEY]: 'page' }), set: async () => {} };
    t.tools.send = (z) => { t.sent.push(z); return Promise.resolve({ ok: true, z: z === null ? 0.5 : z }); };
    t.tools.fit = () => {};   // hold the zoom at 0.5 for this check
    await t.tools.start();
    a.eq(header.style.zoom, '2', 'the header strip grows with the toolbar');
    a.eq(t.bar.style.zoom || '', '', 'the toolbar itself is not zoomed twice');
    a.eq(viewerBox.style.zoom || '', '', 'the document is not');
    t.tools.choose('');
    for (let i = 0; i < 5; i++) await Promise.resolve();
    a.eq(t.tools.z, 1);
    a.eq(header.style.zoom || '', '', 'back to normal at zoom 1');
  }));

  test('a zoomed-back header measures bigger, as in Chrome: it stays zoomed, scan after scan (no flicker)', () => withShim(async () => {
    const t = viewer();
    const header = el('div', { class: 'Header' });
    header.setRect({ left: 0, top: 0, width: 1100, height: 56 });
    t.doc.body.insertBefore(header, t.bar);
    header.appendChild(t.bar);
    // Chrome reports a zoomed box (and everything in it) at its zoomed size.
    [header, t.bar, t.zoomIn, t.zoomOut].forEach((n) => {
      const plain = n.getBoundingClientRect.bind(n);
      n.getBoundingClientRect = () => {
        const r = plain();
        const k = Number(header.style.zoom) || 1;
        return { left: r.left, top: r.top * k, width: r.width, height: r.height * k, right: r.right, bottom: (r.top + r.height) * k };
      };
    });
    t.tools.storage = { get: async () => ({ [t.CGP.docViewer.MODE_KEY]: 'page' }), set: async () => {} };
    t.tools.send = (z) => { t.sent.push(z); return Promise.resolve({ ok: true, z: z === null ? 0.3 : z }); };
    t.tools.fit = () => {};
    await t.tools.start();
    const want = String(Math.round(1000 / 0.3) / 1000);
    a.eq(header.style.zoom, want);
    for (let i = 0; i < 4; i++) {
      t.tools.scan();
      a.eq(header.style.zoom, want, 'still zoomed back after scan ' + (i + 1));
      a.ok(t.doc.querySelector('.cgp-dv-fit'), 'the Fit buttons stay too');
    }
  }));

  test('DocViewer’s own + / - after a fit: back to its own zoom, from where the fit left it', () => withShim(() => {
    const t = viewer();
    t.tools.scan();
    t.tools.mode = 'page';
    t.tools.z = 0.45;
    t.sent.length = 0;
    t.tools.onClick({ target: t.zoomIn, isTrusted: true });
    a.eq(t.tools.mode, '');
    a.ok(t.sent.indexOf(1) < 0, 'the frame is not zoomed back to 1 (its - would make the page bigger)');
  }));

  test('no Fit buttons where the page around DocViewer cannot zoom it (not SpeedGrader)', () => withShim(async () => {
    const t = viewer({ cannotZoom: true });
    t.tools.send = (z) => { t.sent.push(z); return Promise.resolve(null); };   // nobody answers
    await t.tools.start();
    a.eq(t.doc.querySelector('.cgp-dv-fit'), null, 'no buttons that would do nothing');
    t.tools.canZoom = true;
    t.tools.scan();
    a.ok(t.doc.querySelector('.cgp-dv-fit'), 'shown once the page can zoom');
  }));
});

suite('DocViewer: comments', (test) => {
  test('a comment box (a text box with Save) is made bigger; a Free Text box on the page is not', () => withShim(() => {
    const t = viewer();
    t.tools.scan();
    a.ok(t.box.hasAttribute('data-cgp-dv-comment'));
    a.ok(t.popup.hasAttribute('data-cgp-dv-popup'));
    a.not(t.freeText.hasAttribute('data-cgp-dv-comment'), 'Free Text left alone');
    a.ok(/Enter saves/.test(t.box.getAttribute('title')));
    a.ok(/textarea\[data-cgp-dv-comment\]\{[^}]*min-height:120px/.test(t.doc.getElementById('cgp-dv-style').textContent));
  }));

  test('a reply box in the comment list (not floating) grows taller but keeps its width', () => withShim(() => {
    const t = viewer({ noPopup: true });
    t.popup.style.position = 'static';
    t.doc.body.appendChild(t.popup);
    t.tools.scan();
    a.ok(t.box.hasAttribute('data-cgp-dv-comment'), 'Ctrl/Cmd+Enter still saves it');
    a.not(t.popup.hasAttribute('data-cgp-dv-popup'), 'not widened');
    const css = t.doc.getElementById('cgp-dv-style').textContent;
    a.ok(/\[data-cgp-dv-popup\] textarea\[data-cgp-dv-comment\]\{[^}]*min-width/.test(css), 'the wider box only inside a pop-up');
  }));

  test('Ctrl/Cmd+Enter in a comment box presses its Save', () => withShim(() => {
    const t = viewer();
    t.tools.scan();
    const e = key(t.box, 'Enter', { ctrlKey: true });
    t.tools.onKey(e);
    a.eq(t.save.clicks, 1);
    a.ok(e.defaultPrevented, 'no new line typed');
    t.tools.onKey(key(t.box, 'Enter', { metaKey: true }));
    a.eq(t.save.clicks, 2, 'Cmd on a Mac');
    t.tools.onKey(key(t.box, 'Enter'));
    a.eq(t.save.clicks, 2, 'plain Enter is a new line');
  }));

  /* A pin's pop-up over the page, with DocViewer's Delete in it (or in its
   * ⋯ menu), and the "are you sure?" box Delete opens. */
  function pinPopup(t, opts) {
    const del = el('button', { 'aria-label': 'Delete' });
    del.setRect({ left: 700, top: 200, width: 24, height: 24 });
    const pop = el('div', { class: 'PinPopup', 'aria-label': 'Comment thread' });
    pop.style.position = opts && opts.inList ? 'static' : 'absolute';
    pop.setRect({ left: 500, top: 190, width: 300, height: 160 });
    let more = null;
    if (opts && opts.inMenu) {
      more = el('button', { 'aria-label': 'More options' });
      more.setRect({ left: 760, top: 200, width: 24, height: 24 });
      pop.appendChild(more);
      more.addEventListener('click', () => {
        const menu = el('div', { role: 'menu' }, [del]);
        menu.style.position = 'absolute';
        menu.setRect({ left: 760, top: 230, width: 120, height: 60 });
        t.doc.body.appendChild(menu);
      });
    } else {
      pop.appendChild(del);
    }
    t.doc.body.appendChild(pop);
    const yes = el('button', { text: 'Delete' });
    yes.setRect({ left: 400, top: 400, width: 80, height: 30 });
    const dialog = el('div', { role: 'alertdialog' }, [el('p', { text: 'Delete this annotation?' }), yes]);
    dialog.setRect({ left: 300, top: 300, width: 400, height: 200 });
    del.clicks = 0; yes.clicks = 0;
    del.addEventListener('click', () => { del.clicks++; t.doc.body.appendChild(dialog); });
    yes.addEventListener('click', () => { yes.clicks++; });
    return { del, yes, pop, more };
  }
  const settle = () => new Promise((r) => setTimeout(r, 160));

  test('the Delete key presses DocViewer’s Delete, and leaves “are you sure?” to the teacher', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const p = pinPopup(t);
    t.tools.scan();
    const e = key(t.doc.body, 'Delete');
    t.tools.onKey(e);
    a.ok(e.defaultPrevented);
    a.eq(p.del.clicks, 1, 'DocViewer’s own Delete');
    await settle();
    a.eq(p.yes.clicks, 0, 'the confirm box is never answered for a key press');
  }));

  test('Backspace never deletes an annotation (pressed by habit after typing)', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const p = pinPopup(t);
    t.tools.scan();
    const e = key(t.doc.body, 'Backspace');
    t.tools.onKey(e);
    await settle();
    a.eq(p.del.clicks, 0);
    a.eq(p.yes.clicks, 0);
    a.not(e.defaultPrevented, 'the key is left to DocViewer');
  }));

  test('Delete inside a ⋯ menu: the menu is opened first', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const p = pinPopup(t, { inMenu: true });
    t.tools.scan();
    t.tools.onKey(key(t.doc.body, 'Delete'));
    await settle();
    a.eq(p.del.clicks, 1);
    await settle();
    a.eq(p.yes.clicks, 0, 'still left to the teacher');
  }));

  test('a trash button on the open pop-up deletes with one click', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const p = pinPopup(t);
    t.tools.scan();
    const trash = p.pop.querySelector('.cgp-dv-trash');
    a.ok(trash, 'shown on the pop-up');
    trash.click();
    a.eq(p.del.clicks, 1);
    await settle();
    a.eq(p.yes.clicks, 1);
  }));

  test('a floating box that is not an annotation’s (a menu with Options / Remove) is left alone', () => withShim(() => {
    const t = viewer({ noPopup: true });
    const remove = el('button', { text: 'Remove' });
    remove.setRect({ left: 700, top: 200, width: 60, height: 24 });
    const menu = el('div', { class: 'Menu' }, [remove]);
    menu.style.position = 'absolute';
    menu.setRect({ left: 650, top: 190, width: 200, height: 80 });
    t.doc.body.appendChild(menu);
    remove.clicks = 0; remove.addEventListener('click', () => { remove.clicks++; });
    t.tools.scan();
    const e = key(t.doc.body, 'Backspace');
    t.tools.onKey(e);
    a.eq(remove.clicks, 0);
    a.not(e.defaultPrevented);
    a.eq(menu.querySelector('.cgp-dv-trash'), null, 'no trash on it');
  }));

  test('an “are you sure?” box already showing is never answered', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const ok = el('button', { text: 'OK' });
    ok.setRect({ left: 10, top: 10, width: 40, height: 20 });
    const notice = el('div', { role: 'dialog' }, [ok]);
    notice.setRect({ left: 0, top: 0, width: 200, height: 100 });
    t.doc.body.appendChild(notice);
    ok.clicks = 0; ok.addEventListener('click', () => { ok.clicks++; });
    const p = pinPopup(t);
    t.tools.scan();
    p.pop.querySelector('.cgp-dv-trash').click();
    await settle();
    a.eq(p.del.clicks, 1);
    a.eq(p.yes.clicks, 1, 'the new confirm box is answered');
    a.eq(ok.clicks, 0, 'the old one is not');
  }));

  test('the hover trash deletes the pin pointed at, even with another pin’s pop-up open', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const p = pinPopup(t);            // pin A's pop-up, open
    const pinB = el('div', { 'aria-label': 'Point annotation' });
    pinB.setRect({ left: 200, top: 500, width: 20, height: 20 });
    t.doc.body.appendChild(pinB);
    let opened = 0;
    pinB.dispatchEvent = () => { opened++; return true; };
    t.tools.win.MouseEvent = function (type) { this.type = type; };
    t.tools.scan();
    t.tools.onHover({ target: pinB });
    const trash = t.doc.querySelector('.cgp-dv-trash--hover');
    a.ok(trash, 'shown beside the pin');
    a.eq(p.del.clicks, 0);
    trash.click();
    a.eq(opened, 1, 'pin B is opened first');
    a.eq(p.del.clicks, 0, 'pin A is not deleted straight away');
    // The click opened nothing: pin A's pop-up, open all along, is not pin
    // B's, so nothing is deleted at all.
    await new Promise((r) => setTimeout(r, 1900));
    a.eq(p.del.clicks, 0, 'pin A is never deleted in pin B’s place');
    a.eq(p.yes.clicks, 0);
  }));

  test('the hover trash deletes the pop-up that opened for its pin, and confirms it', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const pinB = el('div', { 'aria-label': 'Point annotation' });
    pinB.setRect({ left: 200, top: 500, width: 20, height: 20 });
    t.doc.body.appendChild(pinB);
    let b = null;
    pinB.dispatchEvent = () => { b = pinPopup(t); return true; };   // DocViewer opens pin B
    t.tools.win.MouseEvent = function (type) { this.type = type; };
    t.tools.scan();
    t.tools.onHover({ target: pinB });
    t.doc.querySelector('.cgp-dv-trash--hover').click();
    await new Promise((r) => setTimeout(r, 300));
    a.ok(b, 'pin B opened');
    a.eq(b.del.clicks, 1, 'pin B’s Delete');
    await settle();
    a.eq(b.yes.clicks, 1, 'and its “are you sure?”');
  }));

  test('the hover trash deletes nothing when the open pop-up box is only redrawn (a box DocViewer reuses)', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const p = pinPopup(t);            // pin A's pop-up, open
    const pinB = el('div', { 'aria-label': 'Point annotation' });
    pinB.setRect({ left: 200, top: 500, width: 20, height: 20 });
    t.doc.body.appendChild(pinB);
    // DocViewer redraws the same box with a new Delete button: it may well
    // still be pin A's, so it is not deleted.
    pinB.dispatchEvent = () => {
      const fresh = el('button', { 'aria-label': 'Delete' });
      fresh.setRect({ left: 700, top: 200, width: 24, height: 24 });
      fresh.clicks = 0; fresh.addEventListener('click', () => { fresh.clicks++; });
      p.pop.removeChild(p.del);
      p.pop.appendChild(fresh);
      p.fresh = fresh;
      return true;
    };
    t.tools.win.MouseEvent = function (type) { this.type = type; };
    t.tools.scan();
    t.tools.onHover({ target: pinB });
    t.doc.querySelector('.cgp-dv-trash--hover').click();
    await new Promise((r) => setTimeout(r, 1900));
    a.eq(p.del.clicks, 0);
    a.eq(p.fresh.clicks, 0, 'not a new pop-up, so nothing deleted');
  }));

  test('a box whose only “Remove” is its button label does not count as asking about deleting', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const del = el('button', { 'aria-label': 'Delete' });
    del.setRect({ left: 700, top: 200, width: 24, height: 24 });
    const pop = el('div', { class: 'PinPopup', 'aria-label': 'Comment thread' }, [del]);
    pop.style.position = 'absolute';
    pop.setRect({ left: 500, top: 190, width: 300, height: 160 });
    t.doc.body.appendChild(pop);
    const remove = el('button', { text: 'Remove' });
    remove.setRect({ left: 400, top: 400, width: 80, height: 30 });
    const box = el('div', { role: 'dialog' }, [el('p', { text: 'Discard unsaved reply?' }), remove]);
    box.setRect({ left: 300, top: 300, width: 400, height: 200 });
    remove.clicks = 0; remove.addEventListener('click', () => { remove.clicks++; });
    del.addEventListener('click', () => { t.doc.body.appendChild(box); });
    t.tools.scan();
    pop.querySelector('.cgp-dv-trash').click();
    await new Promise((r) => setTimeout(r, 1700));
    a.eq(remove.clicks, 0);
  }));

  test('a trash button answers only a box that asks about deleting, never a plain OK', () => withShim(async () => {
    const t = viewer({ noPopup: true });
    const del = el('button', { 'aria-label': 'Delete' });
    del.setRect({ left: 700, top: 200, width: 24, height: 24 });
    const pop = el('div', { class: 'PinPopup', 'aria-label': 'Comment thread' }, [del]);
    pop.style.position = 'absolute';
    pop.setRect({ left: 500, top: 190, width: 300, height: 160 });
    t.doc.body.appendChild(pop);
    const ok = el('button', { text: 'OK' });
    ok.setRect({ left: 400, top: 400, width: 80, height: 30 });
    const notice = el('div', { role: 'dialog' }, [el('p', { text: 'Your session will end soon.' }), ok]);
    notice.setRect({ left: 300, top: 300, width: 400, height: 200 });
    ok.clicks = 0; ok.addEventListener('click', () => { ok.clicks++; });
    del.addEventListener('click', () => { t.doc.body.appendChild(notice); });
    t.tools.scan();
    pop.querySelector('.cgp-dv-trash').click();
    await new Promise((r) => setTimeout(r, 1700));
    a.eq(ok.clicks, 0);
  }));

  test('never a Delete outside a pop-up (a list of comments), nor while typing', () => withShim(() => {
    const t = viewer({ noPopup: true });
    const p = pinPopup(t, { inList: true });
    t.tools.scan();
    const e = key(t.doc.body, 'Delete');
    t.tools.onKey(e);
    a.eq(p.del.clicks, 0);
    a.not(e.defaultPrevented, 'the key is left to DocViewer');
    a.eq(t.doc.querySelector('.cgp-dv-trash'), null, 'no trash button');
    const t2 = viewer();
    const p2 = pinPopup(t2);
    t2.tools.scan();
    t2.tools.onKey(key(t2.box, 'Backspace'));
    a.eq(p2.del.clicks, 0, 'Backspace in a comment box is typing');
  }));

  test('C picks the comment (Point) tool, but not while typing', () => withShim(() => {
    const t = viewer();
    t.tools.scan();
    t.tools.onKey(key(t.doc.body, 'c'));
    a.eq(t.point.clicks, 1);
    t.tools.onKey(key(t.box, 'c'));
    a.eq(t.point.clicks, 1, 'typing a c in a comment');
    t.tools.onKey(key(t.doc.body, 'c', { metaKey: true }));
    a.eq(t.point.clicks, 1, 'Cmd+C is copy');
  }));

  test('the setting off: nothing added, no keys taken', () => withShim(() => {
    const t = viewer({ off: true });
    t.tools.scan();
    a.eq(t.doc.querySelector('.cgp-dv-fit'), null);
    a.not(t.box.hasAttribute('data-cgp-dv-comment'));
    t.tools.onKey(key(t.doc.body, 'c'));
    a.eq(t.point.clicks, 0);
  }));
});

suite('DocViewer: the SpeedGrader page’s side', (test) => {
  test('finds DocViewer’s frame and zooms it, keeping its size; zoom 1 puts it back', () => withShim(() => {
    const CGP = load();
    const doc = domshim.install();
    const other = el('iframe', { src: '/courses/1/rce_frame' });
    const dv = el('iframe', { src: 'https://canvadocs.instructure.com/1/sessions/abc/view' });
    dv.setRect({ left: 0, top: 64, width: 1120, height: 836 });
    doc.body.appendChild(other);
    doc.body.appendChild(dv);
    const Z = CGP.docZoom;
    a.eq(Z.findFrame(doc, 'https://canvadocs.instructure.com/1/sessions/abc/view'), dv);
    a.eq(Z.findFrame(doc, 'https://canvadocs.instructure.com/1/sessions/zzz/view'), dv, 'by its kind of address');
    a.eq(Z.zoomFrame(dv, 0.5), 0.5);
    a.eq(dv.style.zoom, '0.5');
    a.eq(Z.zoomFrame(dv, 1), 1);
    a.eq(dv.style.zoom, '');
    a.not(dv.hasAttribute('data-cgp-dz'));
  }));

  test('wiring: the frame script in DocViewer, the page script on grading pages, the relay, the setting', () => {
    const CGP = load();
    const manifest = JSON.parse(src('manifest.json'));
    const dvEntry = manifest.content_scripts.find((cs) => (cs.js || []).includes('src/speedgrader/annotation-color.js'));
    a.ok(dvEntry.js.includes('src/speedgrader/docviewer-tools.js'), 'in DocViewer’s frame');
    a.ok(dvEntry.all_frames);
    const grading = manifest.content_scripts.find((cs) => (cs.js || []).includes('src/speedgrader/content.js') && (cs.js || []).length > 5);
    a.ok(grading.js.includes('src/speedgrader/doc-zoom.js'), 'on the SpeedGrader page');
    a.ok(/'src\/speedgrader\/doc-zoom\.js'/.test(src('src/script-manifest.js')), 'and for self-hosted Canvas');
    const bg = src('src/background.js');
    a.ok(/msg\.type === 'cgp\.docviewer\.zoom'[\s\S]{0,700}chrome\.tabs\.sendMessage\(sender\.tab\.id, \{ type: 'cgp\.docviewer\.applyZoom'[\s\S]{0,80}\{ frameId: 0 \}/.test(bg), 'relayed to the page');
    a.eq(CGP.DEFAULTS.docViewerTools, true);
    a.ok(/id="docViewerTools" type="checkbox"/.test(src('src/options/options.html')));
  });
});

/* The fake DOM's document, restored after each test. */
function withShim(fn) {
  const saved = { document: globalThis.document };
  try { return fn(); } finally { if (saved.document) globalThis.document = saved.document; }
}
