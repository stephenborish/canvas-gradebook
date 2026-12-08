/* The breadcrumb gear that stands in for Canvas's hidden gradebook-settings
 * gear (the way in to Arrange By), and score analysis for the course Total. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { suite, assert: a } = require('./harness');
const { loadGradebookDom, domshim } = require('./domharness');

function makeLayout(CGP, controlsHidden) {
  const layout = new CGP.CompactLayoutController({
    adapter: new CGP.GradebookDomAdapter(),
    settings: { values: { hideCanvasUtilityControls: true } }
  });
  layout.controlsHidden = !!controlsHidden;
  layout.applyGeometry = () => {};
  return layout;
}

function breadcrumbs(doc, FakeElement) {
  const crumbs = new FakeElement('nav');
  crumbs.id = 'breadcrumbs';
  const li = new FakeElement('li');
  const find = new FakeElement('button');
  find.classList.add('cgp-crumb-toggle');
  find.classList.add('cgp-find-student');
  li.appendChild(find);
  crumbs.appendChild(li);
  doc.body.appendChild(crumbs);
  return { crumbs, li, find };
}

function canvasGear(doc, FakeElement) {
  const actions = new FakeElement('div');
  actions.id = 'gradebook-actions';
  const gear = new FakeElement('button');
  gear.setAttribute('data-testid', 'gradebook-settings-button');
  gear.classList.add('cgp-hidden');
  actions.appendChild(gear);
  doc.body.appendChild(actions);
  return gear;
}

suite('settings gear: Canvas\'s gradebook settings while the utility strip is collapsed', (test) => {
  test('the gear seats itself right after Find student, once', () => {
    const CGP = loadGradebookDom();
    const doc = domshim.install();
    const { li, find } = breadcrumbs(doc, domshim.FakeElement);
    const layout = makeLayout(CGP, true);
    const btn = layout.mountSettingsGear();
    a.ok(btn && btn.classList.contains('cgp-settings-gear'), 'gear mounted');
    a.eq(li.children.indexOf(btn), li.children.indexOf(find) + 1, 'directly after Find student');
    a.eq(layout.mountSettingsGear(), btn, 'a second call reuses it');
    a.eq(doc.querySelectorAll('.cgp-settings-gear').length, 1);
  });

  test('with no breadcrumb controls of our own, it goes in the last crumb', () => {
    const CGP = loadGradebookDom();
    const doc = domshim.install();
    const FakeElement = domshim.FakeElement;
    const crumbs = new FakeElement('nav');
    crumbs.id = 'breadcrumbs';
    const first = new FakeElement('li');
    const last = new FakeElement('li');
    crumbs.appendChild(first);
    crumbs.appendChild(last);
    doc.body.appendChild(crumbs);
    const btn = makeLayout(CGP, true).mountSettingsGear();
    a.eq(btn.parentElement, last);
  });

  test('mounted in the last crumb before Find student existed, it moves beside Find student once it does', () => {
    const CGP = loadGradebookDom();
    const doc = domshim.install();
    const FakeElement = domshim.FakeElement;
    const crumbs = new FakeElement('nav');
    crumbs.id = 'breadcrumbs';
    const course = new FakeElement('li');
    const grades = new FakeElement('li');
    crumbs.appendChild(course);
    crumbs.appendChild(grades);
    doc.body.appendChild(crumbs);
    const layout = makeLayout(CGP, true);
    const btn = layout.mountSettingsGear();
    a.eq(btn.parentElement, grades, 'falls back to the last crumb');

    const find = new FakeElement('button');
    find.classList.add('cgp-crumb-toggle');
    find.classList.add('cgp-find-student');
    course.appendChild(find);
    a.eq(layout.mountSettingsGear(), btn, 'the same gear, not a second one');
    a.eq(btn.parentElement, course, 'moved out of the Grades crumb');
    a.eq(course.children.indexOf(btn), course.children.indexOf(find) + 1, 'directly after Find student');
    a.eq(doc.querySelectorAll('.cgp-settings-gear').length, 1);
  });

  test('Canvas\'s own gear is found, never the breadcrumb stand-in that shares its label', () => {
    const CGP = loadGradebookDom();
    const doc = domshim.install();
    breadcrumbs(doc, domshim.FakeElement);
    const layout = makeLayout(CGP, true);
    const ours = layout.mountSettingsGear();
    a.ok(/gradebook settings/i.test(ours.getAttribute('aria-label')));
    a.eq(layout.findSettingsButton(), null, 'ours alone is not Canvas\'s gear');
    const gear = canvasGear(doc, domshim.FakeElement);
    // A second selector Canvas's gear would also match, placed after ours.
    gear.setAttribute('aria-label', 'Gradebook Settings');
    a.eq(layout.findSettingsButton(), gear);
  });

  test('clicking it presses Canvas\'s hidden gear, opening Canvas\'s dialog as-is, and leaves the strip collapsed', async () => {
    const CGP = loadGradebookDom();
    const doc = domshim.install();
    breadcrumbs(doc, domshim.FakeElement);
    const gear = canvasGear(doc, domshim.FakeElement);
    let clicks = 0;
    gear.click = () => { clicks++; };
    const layout = makeLayout(CGP, true);
    let restored = 0;
    layout.restoreControls = () => { restored++; };
    let tabbed = 0;
    layout.selectViewOptionsTab = () => { tabbed++; return Promise.resolve(true); };
    a.eq(await layout.openCanvasSettings(), true);
    a.eq(clicks, 1, 'Canvas\'s gear clicked');
    a.eq(tabbed, 0, 'Canvas picks the tab, not us');
    a.eq(restored, 0, 'utility strip not brought back');
    a.ok(layout.controlsHidden);
  });

  test('if Canvas\'s gear cannot be found, Canvas\'s controls come back and the teacher is told', async () => {
    const CGP = loadGradebookDom();
    const doc = domshim.install();
    breadcrumbs(doc, domshim.FakeElement);
    const layout = makeLayout(CGP, true);
    let restored = 0;
    layout.restoreControls = function () { restored++; this.controlsHidden = false; };
    const errors = [];
    const origUi = CGP.ui;
    CGP.ui = { error: (m) => errors.push(m), toast: () => {} };
    try {
      a.eq(await layout.openCanvasSettings(), false);
    } finally {
      CGP.ui = origUi;
    }
    a.eq(restored, 1);
    a.eq(errors.length, 1);
    a.ok(/Arrange By/.test(errors[0]));
  });
});

function loadAnalysis() {
  vm.runInThisContext(fs.readFileSync(path.resolve(__dirname, '../src/gradebook/score-analysis.js'), 'utf8'));
  return globalThis.CGP.ScoreAnalysisController;
}

const SCALE = [
  { letter: 'A', min: 89.5 }, { letter: 'B', min: 79.5 }, { letter: 'C', min: 69.5 },
  { letter: 'D', min: 59.5 }, { letter: 'F', min: 0 }
];

function totalsModel(students) {
  const map = new Map();
  students.forEach((s) => map.set(s.id, s));
  return { ready: true, studentOrder: students.map((s) => s.id), students: map };
}

suite('score analysis: course totals', (test) => {
  test('totals come from each student\'s course score; no total is "not graded", Test Student is left out', async () => {
    const C = loadAnalysis();
    const model = totalsModel([
      { id: '1', name: 'Ann', fullName: 'Ann Lee', currentScore: 95 },
      { id: '2', name: 'Bo', fullName: 'Bo Kim', currentScore: 82.5 },
      { id: '3', name: 'Cy', fullName: 'Cy Fox', currentScore: null },
      { id: '4', name: 'Test Student', fullName: 'Test Student', currentScore: 0 }
    ]);
    const ctrl = new C({ model, adapter: {}, settings: { values: { gradingScale: SCALE } } });
    const bodies = [];
    ctrl.showDialog = function (title) { this.title = title; this._dialog = {}; return this._dialog; };
    ctrl.setBody = (html) => bodies.push(html);
    const s = await ctrl.openTotals();
    a.eq(ctrl.title, 'Total');
    a.eq(s.count, 2);
    a.eq(s.ungraded, 1);
    a.eq(s.mean, 88.75);
    a.eq(s.meanPercent, 88.75, 'a total is already a percentage');
    const html = bodies[bodies.length - 1];
    a.ok(/88\.8%/.test(html), 'mean shown as a percentage');
    a.ok(/1 with no graded work yet/.test(html));
    a.ok(/95%.*\(A\)/.test(html), 'each listed total carries its letter');
    a.ok(html.indexOf('Test Student') < 0);
    a.ok(html.indexOf(' pts') < 0, 'no points figures for totals');
  });

  test('no totals yet says so', () => {
    const C = loadAnalysis();
    const ctrl = new C({ model: {}, adapter: {}, settings: { values: {} } });
    const html = ctrl.render(globalThis.CGP.scoreStats.analyze([], 100, SCALE), { total: true });
    a.ok(/No student has a course total yet/.test(html));
  });

  test('a press on the Total column\'s menu button is remembered as the Total', () => {
    const C = loadAnalysis();
    const header = { tag: 'header' };
    const target = {
      closest: (sel) => (sel === '.slick-header-column' ? header : sel.indexOf('button') >= 0 ? {} : null)
    };
    const ctrl = new C({ model: {}, adapter: { columnIdForHeader: () => 'total_grade' }, settings: { values: {} } });
    ctrl.rememberTrigger(target);
    a.eq(ctrl._lastTrigger && ctrl._lastTrigger.kind, 'total');
    ctrl._lastTrigger = null;
    ctrl.adapter.columnIdForHeader = () => 'total_grade_override';
    ctrl.rememberTrigger(target);
    a.eq(ctrl._lastTrigger, null, 'Final Grade Override is not the Total');
    ctrl.adapter.columnIdForHeader = () => 'assignment_7';
    ctrl.rememberTrigger(target);
    a.deep([ctrl._lastTrigger.kind, ctrl._lastTrigger.assignmentId], ['assignment', '7']);
  });

  test('Canvas\'s Total menu grows Analyze Scores after "Move to End"', () => {
    loadGradebookDom();
    const C = loadAnalysis();
    const doc = domshim.install();
    const FakeElement = domshim.FakeElement;
    const menu = new FakeElement('div');
    menu.setAttribute('role', 'menu');
    ['Grade - Low to High', 'Display as Points', 'Move to End'].forEach((label) => {
      const it = new FakeElement('div');
      it.setAttribute('role', 'menuitem');
      it.textContent = label;
      menu.appendChild(it);
    });
    doc.body.appendChild(menu);
    const ctrl = new C({ model: { assignment: () => null }, adapter: {}, settings: { values: {} } });
    ctrl._lastTrigger = { kind: 'total', assignmentId: null, at: Date.now() };
    ctrl.decorateMenu(menu);
    const added = menu.querySelector('.cgp-analyze-item');
    a.ok(added, 'item added even though the Total has no assignment record');
    a.eq(menu.children.indexOf(added), 3, 'after Move to End');
  });
});

suite('View Options: Canvas’s settings dialog is opened only when something differs', (test) => {
  const WANT = {
    syncViewOptionsToCanvas: true, hideCanvasUtilityControls: true,
    gbShowNotes: false, gbShowUnpublishedAssignments: false, gbSplitStudentNames: false,
    gbHideAssignmentGroupTotals: true, gbHideTotalColumn: false,
    gbViewHiddenGradesIndicator: true, gbEnableStatusIcons: false
  };
  const SAME = {
    gbShowNotes: false, gbShowUnpublishedAssignments: false, gbSplitStudentNames: null,
    gbHideAssignmentGroupTotals: true, gbHideTotalColumn: false,
    gbViewHiddenGradesIndicator: true, gbEnableStatusIcons: false
  };
  function setup(values) {
    const CGP = loadGradebookDom();
    const doc = domshim.install();
    const gear = canvasGear(doc, domshim.FakeElement);
    let clicks = 0;
    gear.click = () => { clicks++; };
    const store = {};
    globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
    const layout = new CGP.CompactLayoutController({ adapter: new CGP.GradebookDomAdapter(), settings: { values: Object.assign({}, WANT, values) } });
    layout.controlsHidden = true;
    layout.applyGeometry = () => {};
    layout.viewOptionsWaitMs = 30;
    return { layout, clicks: () => clicks, store };
  }

  test('when Canvas already matches, the dialog is never opened (nothing flashes on load)', async () => {
    const { layout, clicks } = setup();
    a.eq(await layout.syncViewOptions(() => SAME), false);
    a.eq(clicks(), 0);
    a.eq(layout.controlsHidden, true, 'the utility strip stays collapsed');
  });

  test('an option offered here that differs is the only reason to open it', () => {
    const { layout } = setup();
    a.deep(layout.viewOptionsToChange(Object.assign({}, SAME, { gbEnableStatusIcons: true })).map((s) => s.key), ['gbEnableStatusIcons']);
    a.deep(layout.viewOptionsToChange(Object.assign({}, SAME, { gbSplitStudentNames: null })), [], 'not offered by this Canvas: left alone');
  });

  test('while Canvas’s values are unknown, nothing is opened blind', async () => {
    const { layout, clicks } = setup();
    a.eq(await layout.syncViewOptions(() => null), false);
    a.eq(clicks(), 0);
  });

  test('turned off, nothing is read or opened', async () => {
    const { layout, clicks } = setup({ syncViewOptionsToCanvas: false });
    a.eq(await layout.syncViewOptions(() => Object.assign({}, SAME, { gbHideTotalColumn: true })), false);
    a.eq(clicks(), 0);
  });

  test('an option the dialog did not show is not asked again on every load', () => {
    const { layout } = setup();
    layout.rememberNotOffered({ gbViewHiddenGradesIndicator: true });
    a.deep(layout.viewOptionsToChange(Object.assign({}, SAME, { gbViewHiddenGradesIndicator: false })), []);
    layout.settings.values.gbViewHiddenGradesIndicator = false;
    a.deep(layout.viewOptionsToChange(Object.assign({}, SAME, { gbViewHiddenGradesIndicator: true })).map((s) => s.key),
      ['gbViewHiddenGradesIndicator'], 'a different choice is tried again');
  });

  test('“Hide Total and Override Columns” is the Total option too; exact labels win', () => {
    const { layout } = setup();
    const doc = globalThis.document;
    const mk = (label) => {
      const box = new domshim.FakeElement('input');
      box.setAttribute('type', 'checkbox');
      box.setAttribute('aria-label', label);
      doc.body.appendChild(box);
      return box;
    };
    const other = mk('Show notes in the export');
    const notes = mk('Notes');
    const total = mk('Hide Total and Override Columns');
    a.eq(layout.findViewOptionCheckbox(['notes']), notes);
    a.eq(layout.findViewOptionCheckbox(['hide total column', 'hide total and override columns']), total);
    void other;
  });
});

suite('Gradebook Settings: a press outside the tray closes it', (test) => {
  /* Canvas's tray: a dialog with its tabs, an X, Cancel and Apply Settings;
   * a grade cell beside it; a select's option list in a portal. */
  function setup(opts) {
    opts = opts || {};
    const CGP = loadGradebookDom();
    const doc = domshim.install();
    const F = domshim.FakeElement;
    const mk = (tag, attrs, text) => {
      const el = new F(tag);
      Object.keys(attrs || {}).forEach((k) => (k === 'class' ? el.classList.add(attrs[k]) : el.setAttribute(k, attrs[k])));
      if (text) el.textContent = text;
      return el;
    };
    const tray = mk('div', { role: 'dialog' });
    tray.appendChild(mk('div', { role: 'tab' }, 'Late Policies'));
    tray.appendChild(mk('div', { role: 'tab' }, 'View Options'));
    const field = mk('input', { type: 'text' });
    tray.appendChild(field);
    const x = mk('button', {}, 'Close');
    const cancel = mk('button', {}, 'Cancel');
    const apply = mk('button', {}, 'Apply Settings');
    if (!opts.dirty) apply.disabled = true;
    [x, cancel, apply].forEach((b) => tray.appendChild(b));
    const cell = mk('div', { class: 'slick-cell' });
    const options = mk('ul', { role: 'listbox' });
    const option = mk('li', { role: 'option' }, 'Hour');
    options.appendChild(option);
    [tray, cell, options].forEach((n) => doc.body.appendChild(n));
    const layout = makeLayout(CGP, true);
    let closes = 0;
    x.click = () => { closes++; };
    layout.bindTrayOutsideClose();
    const press = (target) => layout._trayOutside({ target, button: 0 });
    return { doc, layout, press, tray, field, cell, option, apply, cancel, closes: () => closes };
  }

  test('a press on the gradebook closes it, through Canvas’s own X', () => {
    const t = setup();
    t.press(t.cell);
    a.eq(t.closes(), 1);
  });

  test('a press inside the tray, or in its open option list, leaves it open', () => {
    const t = setup();
    t.press(t.field);
    t.press(t.option);
    a.eq(t.closes(), 0);
  });

  test('changes not yet applied: it stays open, and Apply and Cancel pulse instead', () => {
    const t = setup({ dirty: true });
    t.press(t.cell);
    a.eq(t.closes(), 0, 'nothing thrown away');
    a.ok(t.apply.classList.contains('cgp-tray-nudge'));
    a.ok(t.cancel.classList.contains('cgp-tray-nudge'));
  });

  test('focus the tray hands back to its gear as it closes goes back to the cell that was pressed', async () => {
    const t = setup();
    const gear = new domshim.FakeElement('button');
    gear.classList.add('cgp-settings-gear');
    t.doc.body.appendChild(gear);
    t.layout.findSettingsButton = () => null;
    t.press(t.cell);
    t.cell.focus();                                   // the press focuses the cell
    await new Promise((r) => setTimeout(r, 10));
    gear.focus();                                     // the tray, closing, returns focus to its gear
    await new Promise((r) => setTimeout(r, 500));
    a.eq(t.doc.activeElement, t.cell);
  });

  test('a press inside another dialog (one opened over the tray) leaves it open', () => {
    const t = setup();
    const other = new domshim.FakeElement('div');
    other.setAttribute('role', 'alertdialog');
    const ok = new domshim.FakeElement('button');
    other.appendChild(ok);
    t.doc.body.appendChild(other);
    t.press(ok);
    a.eq(t.closes(), 0);
  });

  test('a right-click, a press on the page’s scrollbar, or a sync out of sight never closes it', () => {
    const t = setup();
    t.layout._trayOutside({ target: t.cell, button: 2 });
    t.press(t.doc.documentElement);
    t.doc.documentElement.classList.add('cgp-syncing-view-options');
    t.press(t.cell);
    a.eq(t.closes(), 0);
  });
});
