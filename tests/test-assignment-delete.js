/* "Delete Assignment" in an assignment column's menu (assignment-delete.js,
 * placed by score-analysis.js): where it goes, what the confirmation says,
 * that nothing is deleted without the red button, the reload, and Undo.
 *
 * domshim has no events and no innerHTML parsing; enhance() adds both,
 * locally, as test-comments-ui.js does. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { suite, assert: a } = require('./harness');
const { loadGradebookDom, domshim } = require('./domharness');

const ROOT = path.resolve(__dirname, '..');
const FakeElement = domshim.FakeElement;
const VOID = new Set(['input', 'br', 'img', 'hr', 'meta', 'link']);

function decode(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

function enhance(el) {
  el._listeners = {};
  el.addEventListener = function (type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); };
  el.removeEventListener = function () {};
  el.focus = function () {};
  let html = '';
  Object.defineProperty(el, 'innerHTML', {
    configurable: true,
    get() { return html; },
    set(v) {
      html = String(v);
      this.children.slice().forEach((c) => this.removeChild(c));
      this._text = '';
      const stack = [this];
      const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
      let m;
      while ((m = re.exec(html))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) { top._text = (top._text || '') + decode(m[4]); continue; }
        if (m[0][1] === '/') { if (stack.length > 1) stack.pop(); continue; }
        const child = enhance(new FakeElement(m[1]));
        const attrRe = /([^\s=]+)(?:="([^"]*)")?/g;
        let am;
        while ((am = attrRe.exec(m[2] || ''))) {
          const val = am[2] === undefined ? '' : decode(am[2]);
          if (am[1] === 'class') child.className = val; else child.setAttribute(am[1], val);
        }
        top.appendChild(child);
        if (!m[3] && !VOID.has(m[1].toLowerCase())) stack.push(child);
      }
    }
  });
  return el;
}

const flush = () => new Promise((r) => setImmediate(r));
const click = (el) => (el._listeners.click || []).forEach((f) => f({ preventDefault() {}, stopPropagation() {} }));

let loaded = false;
function load() {
  const CGP = loadGradebookDom();
  if (!loaded) {
    loaded = true;
    ['src/gradebook/assignment-delete.js', 'src/gradebook/score-analysis.js'].forEach((f) => {
      vm.runInThisContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), { filename: f });
    });
  }
  return CGP;
}

function setup() {
  const CGP = load();
  const doc = domshim.install();
  doc.createElement = (tag) => enhance(new FakeElement(tag));
  if (!doc.addEventListener) doc.addEventListener = () => {};
  if (!doc.removeEventListener) doc.removeEventListener = () => {};
  const origUi = CGP.ui;
  const said = [];
  CGP.ui = Object.assign({}, origUi, {
    toast: (m, o) => said.push({ level: 'info', text: String(m), opts: o || {} }),
    error: (m) => said.push({ level: 'error', text: String(m) }),
    notice: (m, o) => { said.push({ level: 'notice', text: String(m), opts: o || {} }); return () => {}; }
  });
  return { CGP, doc, said, undo() { CGP.ui = origUi; } };
}

/* Three students: one turned in, one graded, one with nothing; plus the
 * Test Student, who never counts. */
function model(meta) {
  const students = new Map([
    ['1', { name: 'Ann' }], ['2', { name: 'Bo' }], ['3', { name: 'Cy' }], ['9', { name: 'Test Student' }]
  ]);
  const cells = new Map([
    ['7:1', { submittedAt: '2026-12-01T10:00:00Z', score: null }],
    ['7:2', { submittedAt: null, score: 8 }],
    ['7:3', { submittedAt: null, score: null }],
    ['7:9', { submittedAt: '2026-12-01T10:00:00Z', score: 10 }]
  ]);
  return {
    assignment: (id) => (String(id) === '7' ? Object.assign({ name: 'Lab 4', submissionTypes: ['online_upload'] }, meta || {}) : null),
    loadedAssignments: new Set(['7']), ensureAssignments: () => Promise.resolve(),
    studentOrder: ['1', '2', '3', '9'], students, cells, key: (x, y) => x + ':' + y
  };
}

function memSession() {
  const m = {};
  return { mem: m, getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } };
}

function deleter(CGP, opts) {
  opts = opts || {};
  const calls = [];
  const api = {
    deleteAssignment: (c, id) => { calls.push(['delete', c, id]); return opts.deleteFails ? Promise.reject(opts.deleteFails) : Promise.resolve({}); },
    restoreAssignment: (c, id) => { calls.push(['restore', c, id]); return Promise.resolve({}); },
    assignmentExists: (c, id) => { calls.push(['exists', c, id]); return Promise.resolve(opts.exists !== false); }
  };
  let reloads = 0;
  const session = opts.session || memSession();
  const d = new CGP.AssignmentDeleteController({
    model: model(opts.meta), api, courseId: '11', session, writer: opts.writer || null,
    reload: () => { reloads++; }, now: opts.now
  });
  return { d, calls, session, reloads: () => reloads };
}

function menuWith(labels) {
  const menu = enhance(new FakeElement('div'));
  menu.setAttribute('role', 'menu');
  labels.forEach((label) => {
    const it = enhance(new FakeElement('div'));
    it.setAttribute('role', 'menuitem');
    it.textContent = label;
    menu.appendChild(it);
  });
  return menu;
}

suite('Delete Assignment: in the column menu', (test) => {
  test('it goes last, after a divider, below Analyze Scores', () => {
    const env = setup();
    try {
      const menu = menuWith(['Sort by', 'SpeedGrader', 'Message Students Who', 'Curve Grades', 'Set Default Grade', 'Download Submissions']);
      env.doc.body.appendChild(menu);
      const { d } = deleter(env.CGP);
      const ctrl = new env.CGP.ScoreAnalysisController({ model: model(), adapter: {}, settings: { values: {} }, deleter: d });
      ctrl._lastTrigger = { kind: 'assignment', assignmentId: '7', at: Date.now() };
      ctrl.decorateMenu(menu);
      const del = menu.querySelector('.cgp-delete-item');
      const an = menu.querySelector('.cgp-analyze-item');
      a.ok(del && an);
      a.eq(menu.children.indexOf(an), 5, 'Analyze Scores after Set Default Grade');
      a.eq(menu.children.indexOf(del), menu.children.length - 1, 'Delete last');
      a.ok(del.classList.contains('cgp-menu-separated'));
      a.eq(del.getAttribute('aria-label'), 'Delete Assignment');
      ctrl.decorateMenu(menu);
      a.eq(menu.querySelectorAll('.cgp-delete-item').length, 1, 'never twice');
    } finally { env.undo(); }
  });

  test('an anonymous column still offers Delete (no names are shown), but not Analyze Scores', () => {
    const env = setup();
    try {
      const menu = menuWith(['Message Students Who', 'Curve Grades']);
      env.doc.body.appendChild(menu);
      const { d } = deleter(env.CGP);
      const ctrl = new env.CGP.ScoreAnalysisController({ model: model({ anonymous: true }), adapter: {}, settings: { values: {} }, deleter: d });
      ctrl._lastTrigger = { kind: 'assignment', assignmentId: '7', at: Date.now() };
      ctrl.decorateMenu(menu);
      a.ok(menu.querySelector('.cgp-delete-item'));
      a.eq(menu.querySelector('.cgp-analyze-item'), null);
    } finally { env.undo(); }
  });

  test('the Total column’s menu never offers Delete', () => {
    const env = setup();
    try {
      const menu = menuWith(['Display as Points', 'Move to End']);
      env.doc.body.appendChild(menu);
      const { d } = deleter(env.CGP);
      const ctrl = new env.CGP.ScoreAnalysisController({ model: model(), adapter: {}, settings: { values: {} }, deleter: d });
      ctrl._lastTrigger = { kind: 'total', assignmentId: null, at: Date.now() };
      ctrl.decorateMenu(menu);
      a.ok(menu.querySelector('.cgp-analyze-item'));
      a.eq(menu.querySelector('.cgp-delete-item'), null);
    } finally { env.undo(); }
  });
});

suite('Delete Assignment: the confirmation', (test) => {
  test('it counts students with work (not the Test Student) and says so on the button', async () => {
    const env = setup();
    try {
      const { d, calls } = deleter(env.CGP);
      d.confirm('7');
      await flush();
      const root = d._dialog;
      a.eq(root.querySelector('#cgp-delete-title').textContent, 'Lab 4');
      const impact = root.querySelector('.cgp-delete__impact');
      a.eq(impact.getAttribute('data-impact'), 'work');
      a.eq(impact.textContent, '2 students have turned it in or been graded.');
      a.eq(root.querySelector('[data-act="delete"]').textContent, 'Delete with 2 students’ work');
      a.eq(calls.length, 0, 'nothing sent by opening it');
    } finally { env.undo(); }
  });

  test('a quiz says its quiz goes with it; an empty column says no work is lost', async () => {
    const env = setup();
    try {
      const { d } = deleter(env.CGP, { meta: { quizId: '55', submissionTypes: ['online_quiz'] } });
      d.model.cells = new Map();
      d.confirm('7');
      await flush();
      a.ok(/Its quiz is deleted with it/.test(d._dialog.querySelector('.cgp-delete__note').textContent));
      a.eq(d._dialog.querySelector('.cgp-delete__impact').getAttribute('data-impact'), 'none');
      a.eq(d._dialog.querySelector('[data-act="delete"]').textContent, 'Delete');
    } finally { env.undo(); }
  });

  test('Cancel deletes nothing', async () => {
    const env = setup();
    try {
      const { d, calls, reloads } = deleter(env.CGP);
      const done = d.confirm('7');
      click(d._dialog.querySelector('[data-act="cancel"]'));
      a.eq(await done, false);
      a.eq(calls.length, 0);
      a.eq(reloads(), 0);
      a.eq(d._dialog, null);
    } finally { env.undo(); }
  });
});

suite('Delete Assignment: deleting, the reload, and Undo', (test) => {
  test('Delete sends one request, keeps Undo for the reloaded page, and reloads', async () => {
    const env = setup();
    try {
      const { d, calls, session, reloads } = deleter(env.CGP);
      const done = d.confirm('7');
      click(d._dialog.querySelector('[data-act="delete"]'));
      a.eq(await done, true);
      a.deep(calls, [['delete', '11', '7']]);
      a.eq(reloads(), 1);
      const rec = JSON.parse(session.mem['cgp.deletedAssignment.11']);
      a.deep([rec.id, rec.name], ['7', 'Lab 4']);
    } finally { env.undo(); }
  });

  test('a second click while it is on its way sends nothing more', async () => {
    const env = setup();
    try {
      const { d, calls } = deleter(env.CGP);
      const done = d.confirm('7');
      const go = d._dialog.querySelector('[data-act="delete"]');
      click(go);
      click(go);
      await done;
      a.eq(calls.filter((c) => c[0] === 'delete').length, 1);
    } finally { env.undo(); }
  });

  test('grades still being saved land before the reload', async () => {
    const env = setup();
    try {
      const writer = { inflight: new Set(['save']) };
      const { d, reloads } = deleter(env.CGP, { writer });
      const done = d.confirm('7');
      click(d._dialog.querySelector('[data-act="delete"]'));
      await new Promise((r) => setTimeout(r, 50));
      a.eq(reloads(), 0, 'not while a grade is saving');
      writer.inflight.clear();
      await done;
      a.eq(reloads(), 1);
    } finally { env.undo(); }
  });

  test('Canvas refusing: the reason shows in the dialog, nothing reloads, no Undo is kept', async () => {
    const env = setup();
    try {
      const err = new env.CGP.CanvasApiError('Canvas 403', { status: 403, canvasMessage: 'This item is locked by the blueprint course.' });
      const { d, session, reloads } = deleter(env.CGP, { deleteFails: err });
      const done = d.confirm('7');
      click(d._dialog.querySelector('[data-act="delete"]'));
      a.eq(await done, false);
      a.eq(reloads(), 0);
      a.eq(Object.keys(session.mem).length, 0);
      const msg = d._dialog.querySelector('.cgp-delete__err').textContent;
      a.ok(/^Not deleted: /.test(msg), msg);
      a.eq(d._dialog.querySelector('[data-act="delete"]').disabled, false, 'it can be tried again');
    } finally { env.undo(); }
  });

  test('already gone (404) counts as deleted', async () => {
    const env = setup();
    try {
      const err = new env.CGP.CanvasApiError('Canvas 404', { status: 404 });
      const { d, reloads } = deleter(env.CGP, { deleteFails: err });
      const done = d.confirm('7');
      click(d._dialog.querySelector('[data-act="delete"]'));
      a.eq(await done, true);
      a.eq(reloads(), 1);
    } finally { env.undo(); }
  });

  test('the reloaded page offers Undo once, and only for a while', () => {
    const env = setup();
    try {
      const session = memSession();
      const T = 1000000;
      session.setItem('cgp.deletedAssignment.11', JSON.stringify({ id: '7', name: 'Lab 4', at: T }));
      const { d } = deleter(env.CGP, { session, now: () => T + 60000 });
      d.start();
      const t = env.said.filter((x) => x.level === 'info');
      a.eq(t.length, 1);
      a.eq(t[0].text, 'Deleted “Lab 4”.');
      a.eq(t[0].opts.action.label, 'Undo');
      a.eq(session.getItem('cgp.deletedAssignment.11'), null, 'offered once');
      env.said.length = 0;
      session.setItem('cgp.deletedAssignment.11', JSON.stringify({ id: '7', name: 'Lab 4', at: T }));
      const late = deleter(env.CGP, { session, now: () => T + env.CGP.AssignmentDeleteController.UNDO_MS + 1 }).d;
      late.start();
      a.eq(env.said.length, 0, 'too late: nothing offered');
      a.eq(session.getItem('cgp.deletedAssignment.11'), null);
    } finally { env.undo(); }
  });

  test('Undo restores, checks Canvas has it back, then reloads', async () => {
    const env = setup();
    try {
      const { d, calls } = deleter(env.CGP);
      let reloaded = 0;
      d.reload = () => { reloaded++; };
      a.eq(await d.undo({ id: '7', name: 'Lab 4' }), true);
      a.deep(calls, [['restore', '11', '7'], ['exists', '11', '7']]);
      a.ok(env.said.some((x) => x.text === 'Restored “Lab 4”. Reloading…'));
      await new Promise((r) => setTimeout(r, 1000));
      a.eq(reloaded, 1);
    } finally { env.undo(); }
  });

  test('an Undo Canvas did not carry out points to Restore Deleted Items, never says restored', async () => {
    const env = setup();
    try {
      const { d } = deleter(env.CGP, { exists: false });
      a.eq(await d.undo({ id: '7', name: 'Lab 4' }), false);
      a.not(env.said.some((x) => /^Restored/.test(x.text)));
      const n = env.said.filter((x) => x.level === 'notice')[0];
      a.ok(n && /couldn’t be restored/.test(n.text));
      a.eq(n.opts.actions[0].label, 'Open Restore Deleted Items');
    } finally { env.undo(); }
  });
});
