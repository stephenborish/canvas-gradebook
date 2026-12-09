/* The Canvas dashboard: course cards in the order the day's classes meet
 * (dashboard/class-order.js, dashboard/dashboard.js), left exactly as Canvas
 * drew them with no calendar connected, and the Find a student box at the
 * top (student-search.js mountInline). */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { suite, assert: a } = require('./harness');
const { loadGradebookDom, domshim } = require('./domharness');
const { pageScripts } = require('./page-scripts');

const ROOT = path.resolve(__dirname, '..');
const NY = 'America/New_York';

let loaded = false;
function load() {
  const CGP = loadGradebookDom();
  if (!loaded) {
    loaded = true;
    globalThis.__cgpNoBoot = true;
    ['src/dashboard/class-order.js', 'src/dashboard/dashboard.js'].forEach((rel) => {
      vm.runInThisContext(fs.readFileSync(path.join(ROOT, rel), 'utf8'), { filename: rel });
    });
  }
  return CGP;
}

/* 10:00 in New York on a day (EST, UTC-5, in Nov/Dec). */
function at(date, hh) {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d, (hh || 10) + 5, 0);
}

// Monday 2026-11-30 and Tuesday 2026-12-01, as the service worker stores them.
const OCC = [
  { d: '2026-11-30', s: '12:30', e: '13:20', z: NY, t: 'Chem 2' },
  { d: '2026-11-30', s: '08:05', e: '08:50', z: NY, t: 'AP Bio P1' },
  { d: '2026-11-30', s: '11:30', e: '12:00', z: NY, t: 'Lunch duty' },
  { d: '2026-11-30', s: '09:10', e: '09:55', z: NY, t: 'Physics' },
  { d: '2026-11-30', t: 'A Day', a: 1 },
  { d: '2026-12-01', s: '08:00', e: '08:45', z: NY, t: 'Spanish 3' },
  { d: '2026-12-01', s: '08:05', e: '08:50', z: NY, t: 'AP Bio P1' },
  // The next Monday, for a weekend
  { d: '2026-12-07', s: '13:00', e: '13:45', z: NY, t: 'Chem 2' },
  { d: '2026-12-07', s: '07:50', e: '08:40', z: NY, t: 'Physics' }
];

// In Canvas's own card order.
const COURSES = [
  { id: '1', names: ['Chemistry 2', 'CHEM-2'] },
  { id: '2', names: ['AP Biology - P1 (2026-27)'] },
  { id: '3', names: ['Physics'] },
  { id: '4', names: ['Faculty Advisory'] },
  { id: '5', names: ['Spanish 3'] }
];

suite('dashboard: the order the day’s classes meet', (test) => {
  test('the first class of the day is first; a course the calendar never names is last of all', () => {
    const CGP = load();
    const p = CGP.classOrder.plan(OCC, COURSES, { tz: NY, now: at('2026-11-30') });
    a.eq(p.day, '2026-11-30');
    a.deep(p.order, ['2', '3', '1', '5', '4'], 'Bio 8:05, Physics 9:10, Chem 12:30, then Spanish (not taught Monday), then Advisory (never named)');
    a.eq(p.slots['2'].start, '08:05');
    a.eq(p.slots['5'].offset, 1, 'Spanish next meets the day after');
    a.ok(!p.slots['4'], 'a course the calendar never names has no time');
  });

  test('a day with no classes (the weekend) uses the next day that has some', () => {
    const CGP = load();
    const p = CGP.classOrder.plan(OCC, COURSES, { tz: NY, now: at('2026-12-05') });
    a.eq(p.day, '2026-12-07');
    a.eq(p.today, '2026-12-05');
    a.deep(p.order.slice(0, 2), ['3', '1'], 'Monday: Physics 7:50, then Chem 1:00');
  });

  test('section numbers must agree: "AP Bio P3" is not "AP Biology - P1"', () => {
    const CGP = load();
    const occ = [{ d: '2026-11-30', s: '08:05', e: '08:50', z: NY, t: 'AP Bio P3' }];
    const p = CGP.classOrder.plan(occ, COURSES, { tz: NY, now: at('2026-11-30') });
    a.ok(!p.slots['2']);
    a.deep(p.order, ['1', '2', '3', '4', '5'], 'nothing matched: Canvas order, unchanged');
  });

  test('courses not taught today follow today\'s, the soonest-meeting first; never-named ones last', () => {
    const CGP = load();
    const occ = [
      { d: '2026-11-30', s: '10:00', e: '10:45', z: NY, t: 'Physics' },
      { d: '2026-12-02', s: '08:00', e: '08:45', z: NY, t: 'Chem 2' },
      { d: '2026-12-01', s: '13:00', e: '13:45', z: NY, t: 'Spanish 3' }
    ];
    const p = CGP.classOrder.plan(occ, COURSES, { tz: NY, now: at('2026-11-30') });
    a.deep(p.order, ['3', '5', '1', '2', '4'], 'Physics today; Spanish (Tue) then Chem (Wed); Bio, Advisory never named, last');
  });

  test('a course whose semester has not started goes after the classes that meet later in the week', () => {
    const CGP = load();
    // A Saturday: Monday has the Integrated Science sections, Tuesday the AP
    // Bio ones, and the second-semester course is not on the calendar yet.
    const occ = [
      { d: '2026-12-07', s: '12:30', e: '13:35', z: NY, t: 'Integrated Science I - 3' },
      { d: '2026-12-07', s: '13:45', e: '14:50', z: NY, t: 'Integrated Science I - 4' },
      { d: '2026-12-08', s: '08:55', e: '10:00', z: NY, t: 'AP Biology - 2' },
      { d: '2026-12-08', s: '13:00', e: '14:05', z: NY, t: 'AP Biology - 1' }
    ];
    const list = [
      { id: 'm', names: ['Modern Medicine (Honors) - 1'] },
      { id: 'b1', names: ['AP Biology - 1'] },
      { id: 'b2', names: ['AP Biology - 2'] },
      { id: 'i3', names: ['Integrated Science I - 3'] },
      { id: 'i4', names: ['Integrated Science I - 4'] }
    ];
    const p = CGP.classOrder.plan(occ, list, { tz: NY, now: at('2026-12-05') });
    a.deep(p.order, ['i3', 'i4', 'b2', 'b1', 'm']);
  });

  test('a meeting that names two courses equally well gives both its time', () => {
    const CGP = load();
    const occ = [{ d: '2026-11-30', s: '10:00', e: '10:45', z: NY, t: 'Physics' }];
    const two = [{ id: 'a', names: ['Algebra'] }, { id: 'b', names: ['Physics'] }, { id: 'c', names: ['Physics'] }];
    const p = CGP.classOrder.plan(occ, two, { tz: NY, now: at('2026-11-30') });
    a.deep(p.order, ['b', 'c', 'a']);
  });

  test('no meetings at all: Canvas order, no times', () => {
    const CGP = load();
    const p = CGP.classOrder.plan([], COURSES, { tz: NY, now: at('2026-11-30') });
    a.deep(p.order, ['1', '2', '3', '4', '5']);
    a.deep(Object.keys(p.slots), []);
  });

  test('a card locked last stays last, even when its class is the first of the day', () => {
    const CGP = load();
    // "Service Squad" (a homework block) is on the calendar before every class.
    const occ = OCC.concat([{ d: '2026-11-30', s: '07:30', e: '08:00', z: NY, t: 'Service Squad' }]);
    const list = COURSES.concat([{ id: '6', names: ['Service Squad'] }]);
    const free = CGP.classOrder.plan(occ, list, { tz: NY, now: at('2026-11-30') });
    a.eq(free.order[0], '6', 'by class time it would be first');
    const p = CGP.classOrder.plan(occ, list, { tz: NY, now: at('2026-11-30'), pins: { 6: 'last' } });
    a.deep(p.order, ['2', '3', '1', '5', '4', '6']);
    a.eq(p.slots['6'].start, '07:30', 'its time is still known');
  });

  test('locked first goes before every class; several locked cards keep Canvas’s order', () => {
    const CGP = load();
    const p = CGP.classOrder.plan(OCC, COURSES, { tz: NY, now: at('2026-11-30'), pins: { 4: 'first', 5: 'last', 3: 'last', 1: 'first' } });
    // locked first (Canvas order 1, 4), Bio today, then locked last (3, 5).
    a.deep(p.order, ['1', '4', '2', '3', '5']);
  });

  test('locking does not depend on a match: an unnamed course can be locked too', () => {
    const CGP = load();
    const p = CGP.classOrder.plan(OCC, COURSES, { tz: NY, now: at('2026-11-30'), pins: { 4: 'last' } });
    a.deep(p.order, ['2', '3', '1', '5', '4'], 'Advisory now after even Spanish (not today)');
  });
});

/* ------------------------------------------------------------- the page */

function dashboardPage(doc, F, opts) {
  const dash = new F('div'); dash.setAttribute('id', 'dashboard');
  doc.body.appendChild(dash);
  const header = new F('div'); header.classList.add('ic-Dashboard-header');
  dash.appendChild(header);
  // Canvas's heading row: the title, then the options (⋮) button.
  let row = null, title = null, actions = null;
  if (!(opts && opts.noRow)) {
    row = new F('div'); row.classList.add('ic-Dashboard-header__layout');
    title = new F('h1'); title.classList.add('ic-Dashboard-header__title'); title.textContent = 'Dashboard';
    actions = new F('div'); actions.classList.add('ic-Dashboard-header__actions');
    row.appendChild(title); row.appendChild(actions);
    header.appendChild(row);
  }
  const box = new F('div'); box.classList.add('ic-DashboardCard__box');
  dash.appendChild(box);
  const cards = {};
  [['1', 'Chemistry 2', 'CHEM-2'], ['2', 'AP Biology - P1 (2026-27)', 'BIO'], ['3', 'Physics', 'PHYS'],
    ['4', 'Faculty Advisory', 'ADV']].forEach(([id, name, code]) => {
    const card = new F('div'); card.classList.add('ic-DashboardCard');
    const link = new F('a'); link.classList.add('ic-DashboardCard__link'); link.setAttribute('href', '/courses/' + id);
    const head = new F('div'); head.classList.add('ic-DashboardCard__header');
    const title = new F('h3'); title.classList.add('ic-DashboardCard__header-title'); title.textContent = name;
    const sub = new F('div'); sub.classList.add('ic-DashboardCard__header-subtitle'); sub.textContent = code;
    head.appendChild(title); head.appendChild(sub);
    card.appendChild(head); card.appendChild(link);
    box.appendChild(card);
    cards[id] = card;
  });
  return { dash, header, row, title, actions, box, cards };
}

function withPage(fn, pageOpts) {
  const CGP = load();
  const doc = domshim.install();
  const F = domshim.FakeElement;
  const saved = { location: globalThis.location, chrome: globalThis.chrome, window: globalThis.window };
  const sent = [];
  globalThis.location = { pathname: '/', origin: 'https://school.instructure.com' };
  globalThis.window = { location: { href: '' }, innerWidth: 1200, addEventListener() {} };
  globalThis.chrome = {
    runtime: { sendMessage: (m, cb) => { sent.push(m); if (cb) cb(); } },
    storage: { local: { get: () => Promise.resolve({}), set: () => Promise.resolve() }, onChanged: { addListener() {} } }
  };
  const page = dashboardPage(doc, F, pageOpts);
  const values = Object.assign({}, CGP.DEFAULTS, { courseCalendarUrl: '', dashboardClassOrder: true });
  const ctrl = new CGP.DashboardController({ settings: { values }, api: null, now: () => at('2026-11-30') });
  ctrl.courses = [{ id: '1', name: 'Chemistry 2', course_code: 'CHEM-2' }];
  ctrl.calendarLoaded = true;
  ctrl.tz = NY;
  try {
    return fn({ CGP, doc, page, ctrl, values, sent, F });
  } finally {
    Object.assign(globalThis, saved);
  }
}

const URL = 'https://calendar.google.com/calendar/ical/abc%40group.calendar.google.com/public/basic.ics';

function calendarRecord(CGP) {
  return { url: CGP.courseCalendar.normalizeUrl(URL), ok: true, fetchedAt: at('2026-11-30', 7), occ: OCC };
}

function orders(page) {
  return ['1', '2', '3', '4'].map((id) => page.cards[id].style.order || '');
}

function timeTag(card) {
  return card.querySelector('.cgp-dash-time');
}

function tagText(card) {
  const t = timeTag(card);
  const w = t && t.querySelector('.cgp-dash-time__text');
  return w ? w.textContent : null;
}

suite('dashboard: the page', (test) => {
  test('no calendar connected: the cards are exactly as Canvas drew them', () => withPage(({ page, ctrl }) => {
    ctrl.apply();
    a.deep(orders(page), ['', '', '', '']);
    a.eq(page.box.classList.contains('cgp-dash-reflow'), false);
    ['1', '2', '3', '4'].forEach((id) => {
      a.eq(timeTag(page.cards[id]), null, 'no time on card ' + id);
      a.eq(page.cards[id].hasAttribute('data-cgp-dash-order'), false);
    });
  }));

  test('with a calendar, the cards follow the day’s classes and show their times', () => withPage(({ CGP, page, ctrl, values }) => {
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    ctrl.apply();
    // Bio 8:05 -> 0, Physics 9:10 -> 1, Chem 12:30 -> 2, Advisory (never) -> 3
    a.deep(orders(page), ['2', '0', '1', '3']);
    a.eq(tagText(page.cards['2']), '8:05 – 8:50 AM', 'start and end');
    a.ok(/AP Bio P1/.test(timeTag(page.cards['2']).title), 'says which calendar class it is');
    a.eq(tagText(page.cards['4']), '', 'a course the calendar never names gets no time');
    a.ok(timeTag(page.cards['4']).classList.contains('cgp-dash-time--idle'), '...only a lock button, shown on hover');
    ctrl.apply();
    a.eq(page.cards['2'].querySelectorAll('.cgp-dash-time').length, 1, 'applying again adds nothing');
  }));

  test('a card’s time opens “where this card goes”; Always last moves it to the end and is saved', () => withPage(({ CGP, doc, page, ctrl, values }) => {
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    const saved = [];
    ctrl.settings.save = (patch) => {
      saved.push(patch);
      ctrl.settings.values = CGP.sanitizeSettings(Object.assign({}, ctrl.settings.values, patch));
      return Promise.resolve(ctrl.settings.values);
    };
    ctrl.apply();
    a.deep(orders(page), ['2', '0', '1', '3']);
    let clicks = 0;
    page.cards['2'].addEventListener('click', () => { clicks++; });
    timeTag(page.cards['2']).click();
    const menu = doc.querySelector('.cgp-dash-pinmenu');
    a.ok(menu, 'the menu opens');
    a.eq(clicks, 0, 'the card itself (a link) is not clicked');
    a.eq(timeTag(page.cards['2']).getAttribute('aria-expanded'), 'true');
    const items = menu.querySelectorAll('.cgp-dash-pinmenu__item');
    a.deep(items.map((i) => i.textContent), ['Order by class time', 'Always first', 'Always last']);
    a.deep(items.map((i) => i.getAttribute('aria-checked')), ['true', 'false', 'false']);
    a.eq(menu.querySelector('.cgp-dash-pinmenu__head').textContent, 'AP Biology - P1 (2026-27)');
    items[2].click();
    a.eq(doc.querySelector('.cgp-dash-pinmenu'), null, 'the menu closes');
    a.deep(saved[0].dashboardPins, [{ origin: 'https://school.instructure.com', courseId: '2', at: 'last', name: 'AP Biology - P1 (2026-27)' }]);
    // Physics 9:10 -> 0, Chem 12:30 -> 1, Advisory -> 2, Bio (locked last) -> 3
    a.deep(orders(page), ['1', '3', '0', '2']);
    a.eq(tagText(page.cards['2']), '', 'a locked card shows no time');
    a.ok(timeTag(page.cards['2']).classList.contains('cgp-dash-time--pinned'));
    a.ok(timeTag(page.cards['2']).classList.contains('cgp-dash-time--idle'), '...only the lock button, on hover');
    a.ok(/8:05/.test(timeTag(page.cards['2']).title), 'its class time is still in the tooltip');
    // ...and back to class time.
    timeTag(page.cards['2']).click();
    const again = doc.querySelector('.cgp-dash-pinmenu').querySelectorAll('.cgp-dash-pinmenu__item');
    a.eq(again[2].getAttribute('aria-checked'), 'true', 'the current choice is ticked');
    again[0].click();
    a.deep(saved[1].dashboardPins, []);
    a.deep(orders(page), ['2', '0', '1', '3']);
    a.eq(tagText(page.cards['2']), '8:05 – 8:50 AM', 'start and end');
  }));

  test('a card the calendar never names can be locked first from its lock button', () => withPage(({ CGP, doc, page, ctrl, values }) => {
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    ctrl.apply();
    timeTag(page.cards['4']).click();
    doc.querySelector('.cgp-dash-pinmenu').querySelectorAll('.cgp-dash-pinmenu__item')[1].click();
    a.deep(orders(page), ['3', '1', '2', '0'], 'Advisory first, then the day’s classes');
    a.eq(tagText(page.cards['4']), '');
    a.ok(timeTag(page.cards['4']).classList.contains('cgp-dash-time--pinned'), 'marked locked');
  }));

  test('a lock saved on another Canvas is not applied here; Escape closes the menu', () => withPage(({ CGP, doc, page, ctrl, values }) => {
    values.courseCalendarUrl = URL;
    values.dashboardPins = [{ origin: 'https://other.instructure.com', courseId: '2', at: 'last' }];
    ctrl.calendar = calendarRecord(CGP);
    ctrl.apply();
    a.deep(orders(page), ['2', '0', '1', '3']);
    timeTag(page.cards['2']).click();
    const menu = doc.querySelector('.cgp-dash-pinmenu');
    menu.dispatchEvent({ type: 'keydown', key: 'Escape' });
    a.eq(doc.querySelector('.cgp-dash-pinmenu'), null);
    a.eq(timeTag(page.cards['2']).getAttribute('aria-expanded'), 'false');
    a.eq(doc.activeElement, timeTag(page.cards['2']), 'focus goes back to the button');
  }));

  test('the saved locks are cleaned: bad entries dropped, one per course', () => {
    const CGP = load();
    const v = CGP.sanitizeSettings({ dashboardPins: [
      { origin: 'https://School.instructure.com/', courseId: 7, at: 'last', name: '  Service   Squad ' },
      { origin: 'https://school.instructure.com', courseId: '7', at: 'first' },
      { origin: 'javascript:alert(1)', courseId: '8', at: 'last' },
      { origin: 'https://school.instructure.com', courseId: 'abc', at: 'last' },
      { origin: 'https://school.instructure.com', courseId: '9', at: 'middle' },
      null, 'junk'
    ] });
    a.deep(v.dashboardPins, [{ origin: 'https://school.instructure.com', courseId: '7', at: 'last', name: 'Service Squad' }]);
    a.deep(CGP.sanitizeSettings({ dashboardPins: 'junk' }).dashboardPins, []);
    const many = [];
    for (let i = 0; i < 100; i++) many.push({ origin: 'https://a.instructure.com', courseId: String(i), at: 'last' });
    a.eq(CGP.sanitizeSettings({ dashboardPins: many }).dashboardPins.length, 60);
  });

  test('by default (the setting never turned on) a connected calendar changes nothing', () => withPage(({ CGP, page, ctrl, values }) => {
    values.dashboardClassOrder = CGP.DEFAULTS.dashboardClassOrder;
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    ctrl.apply();
    a.deep(orders(page), ['', '', '', '']);
    a.eq(timeTag(page.cards['2']), null, 'no times either');
  }));

  test('disconnecting the calendar (or turning the setting off) puts Canvas’s order back', () => withPage(({ CGP, page, ctrl, values }) => {
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    ctrl.apply();
    values.dashboardClassOrder = false;
    ctrl.apply();
    a.deep(orders(page), ['', '', '', '']);
    a.eq(timeTag(page.cards['2']), null);
    a.eq(page.box.classList.contains('cgp-dash-reflow'), false);
    values.dashboardClassOrder = true;
    ctrl.apply();
    a.deep(orders(page), ['2', '0', '1', '3']);
    values.courseCalendarUrl = '';
    ctrl.apply();
    a.deep(orders(page), ['', '', '', '']);
  }));

  test('Canvas’s Published / Unpublished boxes: cards ordered within each, the unpublished box always last', () => withPage(({ CGP, page, ctrl, values, F }) => {
    // Canvas draws "Unpublished Courses (1)" above "Published Courses (3)".
    const wrap = new F('div'); wrap.classList.add('unpublished_courses_redesign');
    page.dash.removeChild(page.box);
    page.dash.appendChild(wrap);
    const box = (label) => {
      const b = new F('div'); b.classList.add('ic-DashboardCard__box');
      const h = new F('h2'); h.textContent = label; b.appendChild(h);
      const grid = new F('div'); grid.classList.add('ic-DashboardCard__box__container'); b.appendChild(grid);
      wrap.appendChild(b);
      return { b, grid };
    };
    const unpub = box('Unpublished Courses (1)');
    const pub = box('Published Courses (3)');
    unpub.grid.appendChild(page.cards['4']);
    ['1', '2', '3'].forEach((id) => pub.grid.appendChild(page.cards[id]));
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    ctrl.apply();
    a.deep(orders(page).slice(0, 3), ['2', '0', '1'], 'Bio, Physics, Chem within the published box');
    a.ok(wrap.classList.contains('cgp-dash-stack'));
    a.ok(Number(unpub.b.style.order) > Number(pub.b.style.order), 'the unpublished box goes below the published one');
    a.eq(wrap.style.order || '', '', 'the boxes’ container itself is not moved');
    values.dashboardClassOrder = false;
    ctrl.apply();
    a.eq(unpub.b.style.order, '', 'turned off: Canvas’s order back');
    a.eq(wrap.classList.contains('cgp-dash-stack'), false);
  }));

  test('sections drawn as heading + grid side by side (no Canvas box class): the unpublished pair goes last, heading and all', () => withPage(({ CGP, page, ctrl, values, F }) => {
    const wrap = new F('div');
    page.dash.removeChild(page.box);
    page.dash.appendChild(wrap);
    const h = (text) => { const e = new F('h2'); e.textContent = text; wrap.appendChild(e); return e; };
    const grid = () => { const g = new F('div'); wrap.appendChild(g); return g; };
    const uHead = h('Unpublished Courses (1)');
    const uGrid = grid();
    const pHead = h('Published Courses (3)');
    const pGrid = grid();
    uGrid.appendChild(page.cards['4']);
    ['1', '2', '3'].forEach((id) => pGrid.appendChild(page.cards[id]));
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    ctrl.apply();
    a.deep(orders(page).slice(0, 3), ['2', '0', '1'], 'cards ordered within the published grid');
    a.ok(Number(uGrid.style.order) > Number(pGrid.style.order), 'unpublished grid below the published one');
    a.eq(uHead.style.order, uGrid.style.order, 'its heading moves with it');
    a.eq(pHead.style.order, pGrid.style.order);
  }));

  test('a stored calendar for an address since replaced is not used; the new one is asked for once', () => withPage(({ CGP, page, ctrl, values, sent }) => {
    values.courseCalendarUrl = URL;
    ctrl.calendar = Object.assign(calendarRecord(CGP), { url: 'https://example.com/old.ics' });
    ctrl.apply();
    ctrl.apply();
    a.deep(orders(page), ['', '', '', '']);
    a.eq(sent.length, 1);
    a.eq(sent[0].type, 'cgp.calendar.refresh');
  }));

  test('the Find a student box sits in the Dashboard heading\u2019s row, before Canvas\u2019s options button', () => withPage(({ page, ctrl }) => {
    ctrl.apply();
    const box = page.dash.querySelector('.cgp-dash-search');
    a.ok(box, 'shown');
    a.eq(box.parentElement, page.row, 'in the heading row, on the title\u2019s line');
    a.deep(page.row.children.map((c) => c.className.split(' ')[0]),
      ['ic-Dashboard-header__title', 'cgp-dash-search', 'ic-Dashboard-header__actions']);
    a.ok(box.classList.contains('cgp-dash-search--row'), 'laid out for the row');
    a.ok(page.row.classList.contains('cgp-dash-row'), 'the row is held to one centred line');
  }));

  test('a heading drawn without that row: the box goes under it, and moves up once the row appears', () => withPage(({ page, ctrl, F }) => {
    ctrl.apply();
    const box = page.dash.querySelector('.cgp-dash-search');
    a.eq(page.dash.children.indexOf(box), page.dash.children.indexOf(page.header) + 1, 'right after the heading');
    a.ok(!box.classList.contains('cgp-dash-search--row'));
    const row = new F('div'); row.classList.add('ic-Dashboard-header__layout');
    const actions = new F('div'); actions.classList.add('ic-Dashboard-header__actions');
    row.appendChild(actions);
    page.header.appendChild(row);
    ctrl.apply();
    a.eq(box.parentElement, row);
    a.eq(box.nextElementSibling, actions);
    a.eq(page.dash.querySelectorAll('.cgp-dash-search').length, 1);
  }, { noRow: true }));

  test('the Find a student box is for a teacher only, and follows its setting', () => withPage(({ page, ctrl, values }) => {
    ctrl.apply();
    a.ok(page.dash.querySelector('.cgp-dash-search'), 'shown');
    ctrl.apply();
    a.eq(page.dash.querySelectorAll('.cgp-dash-search').length, 1, 'only one');
    values.dashboardStudentSearch = false;
    ctrl.apply();
    a.eq(page.dash.querySelector('.cgp-dash-search'), null, 'setting off: gone');
    a.eq(page.row.classList.contains('cgp-dash-row'), false, '...and Canvas’s row is as Canvas drew it');
    values.dashboardStudentSearch = true;
    ctrl.courses = [];
    ctrl.apply();
    a.eq(page.dash.querySelector('.cgp-dash-search'), null, 'teaches nothing: not shown');
  }));

  test('typing a name lists the student in each class; Enter opens that gradebook on their row', () => withPage(({ CGP, page, ctrl }) => {
    ctrl.apply();
    const search = ctrl.search;
    search.index = [
      { userId: '55', name: 'Tommy Newnam', sortName: 'Newnam, Tommy', courseId: '7', courseName: 'AP Biology', term: '' },
      { userId: '55', name: 'Tommy Newnam', sortName: 'Newnam, Tommy', courseId: '9', courseName: 'Physics', term: '' },
      { userId: '60', name: 'Ada Lovelace', sortName: 'Lovelace, Ada', courseId: '7', courseName: 'AP Biology', term: '' }
    ];
    const input = page.dash.querySelector('.cgp-dash-search__input');
    input.value = 'newn';
    input.dispatchEvent({ type: 'input' });
    a.ok(search.isOpen(), 'results open');
    const list = search.menu.querySelector('.cgp-course-menu__list');
    a.ok(/AP Biology/.test(list.innerHTML) && /Physics/.test(list.innerHTML), 'both of the student’s classes');
    a.ok(!/Lovelace/.test(list.innerHTML));
    input.dispatchEvent({ type: 'keydown', key: 'Enter' });
    a.eq(globalThis.window.location.href, '/courses/7/gradebook' + CGP.StudentSearch.HASH_PREFIX + '55');
  }));
});

suite('dashboard: today’s classes panel', (test) => {
  test('the day’s classes in order, matched to courses; past / now / next on today', () => {
    const CGP = load();
    // 9:30 Monday: Bio (8:05-8:50) is over, Physics (9:10-9:55) is on, Lunch duty is next.
    const nine30 = Date.UTC(2026, 10, 30, 14, 30);
    const g = CGP.classOrder.agenda(OCC, COURSES, { tz: NY, now: nine30 });
    a.eq(g.day, '2026-11-30');
    a.deep(g.classes.map((c) => c.title), ['AP Bio P1', 'Physics', 'Lunch duty', 'Chem 2']);
    a.deep(g.classes.map((c) => c.courseId), ['2', '3', null, '1'], 'lunch duty names no course');
    a.deep(g.classes.map((c) => c.state), ['past', 'now', 'next', 'later']);
    a.eq(g.classes[1].minutesLeft, 25);
    a.eq(g.classes[2].minutesUntil, 120);
    a.deep(g.allDay, ['A Day']);
    a.deep(g.unscheduled, ['4', '5'], 'Advisory and Spanish have no class Monday, in Canvas order');
  });

  test('another day has no past / now / next', () => {
    const CGP = load();
    const g = CGP.classOrder.agenda(OCC, COURSES, { tz: NY, now: at('2026-11-30'), day: '2026-12-01' });
    a.deep(g.classes.map((c) => c.courseId), ['5', '2']);
    a.deep(g.classes.map((c) => c.state), [null, null]);
    a.deep(g.unscheduled, ['1', '3', '4']);
  });

  test('off by default: no panel', () => withPage(({ doc, ctrl, values }) => {
    values.dashboardSchedule = false;
    values.courseCalendarUrl = URL;
    ctrl.apply();
    a.eq(doc.querySelector('.cgp-today'), null);
  }));

  test('on: under the Dashboard heading, classes as course links, the rest of the courses below', () => withPage(({ CGP, doc, page, ctrl, values }) => {
    values.dashboardSchedule = true;
    values.dashboardClassOrder = false;
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    ctrl.apply();
    const panel = doc.querySelector('.cgp-today');
    a.ok(panel, 'shown');
    a.eq(page.header.nextElementSibling, panel, 'right under the heading, above the cards');
    const html = ctrl.todayHtml();
    const links = [...html.matchAll(/href="\/courses\/(\d+)"/g)].map((m) => m[1]);
    a.deep(links, ['2', '3', '1', '4'], 'Bio, Physics, Chem by time; Advisory (no time) last - every one a link');
    a.ok(/<div class="cgp-today__row[^"]*cgp-today__row--plain[^"]*">[^]*?Lunch duty/.test(html), 'a calendar event that names no course is shown, not linked');
    a.ok(/No class time today/.test(html));
    a.ok(/Today/.test(html) && /Monday, November 30/.test(html));
    a.ok(/<span class="cgp-today__tag">A Day<\/span>/.test(html));
    a.ok(/3 classes \u00b7 8:05 AM/.test(html), 'Lunch duty is listed but not counted: Bio, Physics, Chem');
    ctrl.apply();
    a.eq(doc.querySelectorAll('.cgp-today').length, 1, 'applying again adds nothing');
    values.dashboardSchedule = false;
    ctrl.apply();
    a.eq(doc.querySelector('.cgp-today'), null, 'turned off: gone');
  }));

  test('names are escaped; stepping days moves the panel', () => withPage(({ CGP, page, ctrl, values }) => {
    values.dashboardSchedule = true;
    values.courseCalendarUrl = URL;
    const rec = calendarRecord(CGP);
    rec.occ = OCC.concat([{ d: '2026-11-30', s: '15:00', e: '15:30', z: NY, t: '<img src=x onerror=alert(1)>' }]);
    ctrl.calendar = rec;
    ctrl.apply();
    a.ok(!/<img/.test(ctrl.todayHtml()), 'escaped');
    ctrl.todayDay = '2026-12-01';
    const tue = ctrl.todayHtml();
    a.ok(/Tomorrow/.test(tue) && /Spanish 3/.test(tue));
    a.ok(/data-cgp-today="today"(?! disabled)/.test(tue), 'Today button enabled away from today');
  }));

  test('a day with only events, not classes, says so; the range runs to the latest end', () => withPage(({ CGP, ctrl, values }) => {
    values.dashboardSchedule = true;
    values.courseCalendarUrl = URL;
    const rec = calendarRecord(CGP);
    rec.occ = [
      { d: '2026-11-30', s: '09:00', e: '10:00', z: NY, t: 'Faculty meeting' },
      { d: '2026-11-30', s: '08:00', e: '11:30', z: NY, t: 'PD workshop' }
    ];
    ctrl.calendar = rec;
    const html = ctrl.todayHtml();
    a.ok(/No classes \u00b7 2 events \u00b7 8:00 – 11:30 AM/.test(html), 'not "0 classes", and to 11:30, not 10:00');
  }));

  test('unpublished courses are left out of the panel: not linked, not among the other courses', () => withPage(({ CGP, page, ctrl, values, F }) => {
    const wrap = new F('div');
    page.dash.removeChild(page.box);
    page.dash.appendChild(wrap);
    const box = (label) => {
      const b = new F('div'); b.classList.add('ic-DashboardCard__box');
      const h = new F('h2'); h.textContent = label; b.appendChild(h);
      const grid = new F('div'); grid.classList.add('ic-DashboardCard__box__container'); b.appendChild(grid);
      wrap.appendChild(b);
      return grid;
    };
    const pub = box('Published Courses (2)');
    const unpub = box('Unpublished Courses (2)');
    ['1', '3'].forEach((id) => pub.appendChild(page.cards[id]));
    ['2', '4'].forEach((id) => unpub.appendChild(page.cards[id]));
    values.dashboardSchedule = true;
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    const html = ctrl.todayHtml();
    const links = [...html.matchAll(/href="\/courses\/(\d+)"/g)].map((m) => m[1]);
    a.deep(links, ['3', '1'], 'only the published courses, by time');
    a.ok(!/AP Bio/.test(html), 'an unpublished course that meets is left out, not shown as a plain event');
    a.ok(/2 classes/.test(html), 'and not counted');
    a.ok(!/Faculty Advisory/.test(html) && !/No class time today/.test(html), 'no other-courses list: Advisory is unpublished');
  }));

  test('a title naming a published and an unpublished course alike stays, linked to the published one', () => withPage(({ CGP, page, ctrl, values, F }) => {
    const wrap = new F('div');
    page.dash.removeChild(page.box);
    page.dash.appendChild(wrap);
    const box = (label) => {
      const b = new F('div'); b.classList.add('ic-DashboardCard__box');
      const h = new F('h2'); h.textContent = label; b.appendChild(h);
      const grid = new F('div'); grid.classList.add('ic-DashboardCard__box__container'); b.appendChild(grid);
      wrap.appendChild(b);
      return grid;
    };
    // The unpublished box first, so its cards come first in Canvas's order.
    const unpub = box('Unpublished Courses (2)');
    const pub = box('Published Courses (2)');
    ['3', '4'].forEach((id) => unpub.appendChild(page.cards[id]));
    ['1', '2'].forEach((id) => pub.appendChild(page.cards[id]));
    page.cards['3'].querySelector('.ic-DashboardCard__header-title').textContent = 'Physics';
    values.dashboardSchedule = true;
    values.courseCalendarUrl = URL;
    const rec = calendarRecord(CGP);
    // "AP Bio P1" names both Bio (published) and a look-alike unpublished card.
    page.cards['4'].querySelector('.ic-DashboardCard__header-title').textContent = 'AP Biology - P1 (2026-27)';
    ctrl.calendar = rec;
    const html = ctrl.todayHtml();
    const links = [...html.matchAll(/href="\/courses\/(\d+)"/g)].map((m) => m[1]);
    a.deep(links, ['2', '1'], 'Bio (linked to the published course) and Chem; Physics, unpublished, is gone');
    a.ok(!/Physics/.test(html));
  }));

  test('the panel skips a day whose only classes are unpublished; an all-unpublished dashboard shows none', () => withPage(({ CGP, page, ctrl, values }) => {
    values.dashboardSchedule = true;
    values.courseCalendarUrl = URL;
    const rec = calendarRecord(CGP);
    ctrl.calendar = rec;
    // Every card unpublished, under one "Unpublished Courses" heading.
    const h = new (page.box.constructor)('h2'); h.textContent = 'Unpublished Courses (4)';
    page.box.insertBefore(h, page.box.firstChild);
    let html = ctrl.todayHtml();
    a.ok(!/href="\/courses\//.test(html), 'no course links');
    a.ok(!/Physics|Chemistry|AP Bio/.test(html), 'their meetings are gone too');
  }));

  test('the panel skips a day whose only classes are unpublished', () => withPage(({ CGP, page, ctrl, values, F }) => {
    const wrap = new F('div');
    page.dash.removeChild(page.box);
    page.dash.appendChild(wrap);
    const box = (label) => {
      const b = new F('div'); b.classList.add('ic-DashboardCard__box');
      const h = new F('h2'); h.textContent = label; b.appendChild(h);
      const grid = new F('div'); grid.classList.add('ic-DashboardCard__box__container'); b.appendChild(grid);
      wrap.appendChild(b);
      return grid;
    };
    const pub = box('Published Courses (2)');
    const unpub = box('Unpublished Courses (2)');
    ['1', '2'].forEach((id) => pub.appendChild(page.cards[id]));
    ['3', '4'].forEach((id) => unpub.appendChild(page.cards[id]));
    values.dashboardSchedule = true;
    values.courseCalendarUrl = URL;
    const rec = calendarRecord(CGP);
    rec.occ = [
      { d: '2026-11-30', s: '09:10', e: '09:55', z: NY, t: 'Physics' },
      { d: '2026-12-01', s: '08:05', e: '08:50', z: NY, t: 'AP Bio P1' }
    ];
    ctrl.calendar = rec;
    ctrl.now = () => at('2026-11-29');
    const html = ctrl.todayHtml();
    a.ok(/Tuesday, December 1/.test(html), 'Monday has only Physics (unpublished): the next class day is Tuesday');
    a.ok(/href="\/courses\/2"/.test(html) && !/Physics/.test(html));
  }));

  test('no cards on the page (List View): only courses the calendar names are listed', () => withPage(({ CGP, doc, ctrl, values }) => {
    values.dashboardSchedule = true;
    values.courseCalendarUrl = URL;
    ctrl.calendar = calendarRecord(CGP);
    doc.querySelectorAll('.ic-DashboardCard').forEach((c) => c.parentElement.removeChild(c));
    ctrl.courses = [
      { id: '1', name: 'Chemistry 2', course_code: 'CHEM-2' },
      { id: '5', name: 'Spanish 3', course_code: 'SPA-3' },
      { id: '9', name: 'Old Course 2019', course_code: 'OLD' }
    ];
    const html = ctrl.todayHtml();
    a.ok(/href="\/courses\/1"/.test(html) && /href="\/courses\/5"/.test(html), 'today\'s and this week\'s courses');
    a.ok(!/Old Course 2019/.test(html), 'a finished course the calendar never names is not listed');
  }));

  test('a meeting that runs past midnight is on, not done, once it starts', () => {
    const CGP = load();
    const occ = [{ d: '2026-11-30', s: '22:00', e: '00:30', z: NY, t: 'Physics' }];
    const g = CGP.classOrder.agenda(occ, COURSES, { tz: NY, now: Date.UTC(2026, 11, 1, 3, 30) });   // 10:30 PM
    a.eq(g.classes[0].state, 'now');
  });

  test('no calendar connected: offers to connect one', () => withPage(({ doc, ctrl, values }) => {
    values.dashboardSchedule = true;
    values.courseCalendarUrl = '';
    ctrl.apply();
    a.ok(doc.querySelector('.cgp-today'));
    a.ok(/data-cgp-today="connect"/.test(ctrl.todayHtml()));
  }));
});

suite('dashboard: wiring', (test) => {
  test('manifest.json and script-manifest.js give the dashboard the same scripts, on Canvas’s root page only', () => {
    const { manifest } = pageScripts();
    const src = fs.readFileSync(path.join(ROOT, 'src/script-manifest.js'), 'utf8');
    const list = (name) => /export const NAME = \[([\s\S]*?)\];/.source.replace('NAME', name);
    const js = new RegExp(list('DASHBOARD_JS')).exec(src)[1].match(/'[^']+'/g).map((s) => s.slice(1, -1));
    const css = new RegExp(list('DASHBOARD_CSS')).exec(src)[1].match(/'[^']+'/g).map((s) => s.slice(1, -1));
    const entry = manifest.content_scripts.find((cs) => (cs.js || []).indexOf('src/dashboard/dashboard.js') >= 0);
    a.ok(entry, 'in the manifest');
    a.deep(entry.js, js);
    a.deep(entry.css, css);
    a.deep(entry.matches, ['https://*.instructure.com/', 'https://*.instructure.com/?*']);
    js.concat(css).forEach((f) => a.ok(fs.existsSync(path.join(ROOT, f)), f));
    a.ok(!entry.all_frames, 'the page only');
  });

  test('every dashboard style is scoped to the dashboard’s own classes', () => {
    const cssText = fs.readFileSync(path.join(ROOT, 'src/styles/dashboard.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      // An animation of our own (named cgp-...) has frames, not selectors.
      .replace(/@keyframes cgp-[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '')
      // A media query's own rules are checked like any other.
      .replace(/@media[^{]*\{/g, '');
    const selectors = cssText.split('}').map((b) => b.split('{')[0].trim()).filter(Boolean);
    selectors.forEach((group) => group.split(',').forEach((sel) => {
      const s = sel.trim();
      a.ok(s === 'html.cgp-dash' || /^html\.cgp-dash \.cgp-/.test(s), s);
      a.ok(!/@keyframes/.test(s), 'an animation is named cgp-...: ' + s);
    }));
  });

  test('both settings have a switch on the options page; the search is on and the class order off by default', () => {
    const CGP = load();
    const html = fs.readFileSync(path.join(ROOT, 'src/options/options.html'), 'utf8');
    a.eq(CGP.DEFAULTS.dashboardStudentSearch, true);
    a.eq(CGP.DEFAULTS.dashboardClassOrder, false);
    a.eq(CGP.DEFAULTS.dashboardSchedule, false, 'the Today panel is off by default');
    ['dashboardStudentSearch', 'dashboardClassOrder', 'dashboardSchedule'].forEach((k) => {
      a.ok(new RegExp('id="' + k + '" type="checkbox"').test(html), k + ' switch');
    });
    // On the Class Schedule tab, beside the calendar it uses.
    const panel = html.slice(html.indexOf('<h1>Class Schedule</h1>'));
    a.ok(panel.indexOf('id="dashboardClassOrder"') > 0 && panel.indexOf('id="dashboardClassOrder"') < panel.indexOf('class="schedule-connect"'));
    a.ok(panel.indexOf('id="dashboardSchedule"') > panel.indexOf('id="dashboardClassOrder"') &&
      panel.indexOf('id="dashboardSchedule"') < panel.indexOf('class="schedule-connect"'), 'next to the card-times switch');
  });
});
