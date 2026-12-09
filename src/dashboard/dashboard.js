/* Gradebook+ - the Canvas dashboard.
 *
 * Two additions, each with its own setting (Course & Domains):
 *
 *  - Find a student (dashboardStudentSearch): a search box at the top of the
 *    dashboard that finds a student in any course the teacher teaches and
 *    opens that course's gradebook on their row - the breadcrumb's "Find
 *    student" (gradebook/student-search.js), in the page itself. Shown only
 *    to someone who teaches at least one course.
 *
 *  - Classes in the order they meet (dashboardClassOrder, off until the
 *    teacher turns it on in the Class Schedule tab): with a class
 *    calendar connected (options page, Class Schedule), the course cards are
 *    put in the order the day's classes meet - first class first - and each
 *    card the calendar names shows when it meets. The order is worked out by
 *    dashboard/class-order.js.
 *
 *    A card can be locked in place - "Always first" or "Always last" - for a
 *    course the calendar would otherwise put somewhere unhelpful every day (a
 *    homework block, a study hall). The card's time is a button that offers
 *    the choice; a locked card, or one with no time, shows only a lock
 *    button when pointed at.
 *    Saved as the dashboardPins setting, so it follows the teacher to other
 *    computers.
 *
 *  - Today's classes (dashboardSchedule, off until the teacher turns it on
 *    in the Class Schedule tab): a panel at the top of the dashboard with the
 *    day's classes from the connected calendar, in the order they meet, each
 *    a link to its course - what is on now, what is next, what is done - and
 *    under them every dashboard course with no class that day, still a link.
 *    Arrows step to other days. Without a calendar it offers to connect one.
 *
 * With no calendar connected - or the setting off - the cards are left
 * exactly as Canvas drew them. The order is a display order only: the cards
 * keep their place in the page (CSS `order`), and Canvas's own saved card
 * order (the one dragging a card changes) is never touched, so turning this
 * off - or disconnecting the calendar - puts Canvas's order straight back.
 *
 * Canvas draws the cards with React, late and sometimes more than once, so
 * everything here is idempotent and re-applied when the cards change. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.DashboardController) return;

  var CAL_KEY = 'cgp.calendar';
  var ZONE_KEY = 'cgp.canvasZone';
  var REFRESH = 'cgp.calendar.refresh';
  var STALE_MS = 6 * 60 * 60 * 1000;
  var CARD = '.ic-DashboardCard';
  // A day changes the order: looked at again this often (cheap, no request).
  var TICK_MS = 5 * 60 * 1000;

  function C() { return CGP.courseCalendar; }

  /** Canvas's dashboard is its root page ("/", with any query). */
  function isDashboardPath(path) {
    return path === '/' || path === '';
  }

  function courseIdOf(card) {
    var links = card.querySelectorAll('a[href*="/courses/"]');
    for (var i = 0; i < links.length; i++) {
      var m = /\/courses\/(\d+)(?:[/?#]|$)/.exec(links[i].getAttribute('href') || '');
      if (m) return m[1];
    }
    return null;
  }

  function textOf(card, sel) {
    var el = card.querySelector(sel);
    return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  /* The element that is the cards' container's direct child for this card
   * (the card itself, or a wrapper Canvas puts around it). */
  function itemFor(card, container) {
    var el = card;
    while (el && el.parentElement !== container) el = el.parentElement;
    return el;
  }

  function commonContainer(cards) {
    var box = cards[0] && cards[0].parentElement;
    while (box && !cards.every(function (c) { return box.contains(c); })) box = box.parentElement;
    return box || null;
  }

  /* `order` works in a flex or grid container; Canvas's card box is one.
   * Should a build lay the cards out some other way, the box is made a
   * wrapping row (the cards keep their own size and margins). */
  function reflowIfNeeded(container) {
    var display = '';
    try { display = getComputedStyle(container).display || ''; } catch (e) { display = ''; }
    if (!/flex|grid/.test(display)) container.classList.add('cgp-dash-reflow');
  }

  var HEADINGS = 'h1, h2, h3, h4, [role="heading"]';

  /* A heading in box that is not part of a card. */
  function ownHeadings(box) {
    return Array.prototype.filter.call(box.querySelectorAll(HEADINGS), function (h) {
      return !(h.closest && h.closest(CARD));
    });
  }

  /* Canvas can split the cards into "Published Courses" and "Unpublished
   * Courses", each with its own heading. The cards are ordered within their
   * own section - never across sections, which would order the sections
   * themselves as though they were cards. Found by shape, not by Canvas's
   * class names: under the box that holds every card, a child holding two
   * or more cards, or holding a card and a heading of its own, is a section.
   * Returns [{el, cards, heads, unpublished}]; one group, el null, when the
   * cards are not split. */
  function sectionsOf(cards) {
    var flat = [{ el: null, cards: cards, heads: [], unpublished: false }];
    var root = commonContainer(cards.map(function (c) { return c.el; }));
    if (!root) return flat;
    var list = [];
    cards.forEach(function (c) {
      var item = itemFor(c.el, root);
      var g = null;
      for (var i = 0; i < list.length; i++) if (list[i].el === item) { g = list[i]; break; }
      if (!g) { g = { el: item, cards: [], heads: [], unpublished: false }; list.push(g); }
      g.cards.push(c);
    });
    var split = list.length >= 2 && list.every(function (g) { return !!g.el; }) && list.some(function (g) {
      return g.cards.length >= 2 || (g.el !== g.cards[0].el && ownHeadings(g.el).length > 0);
    });
    if (!split) return flat;
    // A section's heading: its own, or the headings just before it (Canvas
    // can draw "<h2>Unpublished Courses</h2>" beside the cards' grid).
    var items = list.map(function (g) { return g.el; });
    list.forEach(function (g) {
      var kids = Array.prototype.slice.call(g.el.parentElement.children);
      for (var k = kids.indexOf(g.el) - 1; k >= 0 && items.indexOf(kids[k]) < 0; k--) {
        var sib = kids[k];
        var isHeading = /^H[1-4]$/i.test(sib.tagName || '') || sib.getAttribute('role') === 'heading';
        if (isHeading || ownHeadings(sib).length) g.heads.unshift(sib);
        else break;
      }
      var text = ownHeadings(g.el).concat(g.heads).map(function (h) { return h.textContent || ''; }).join(' ');
      g.unpublished = /\bunpublished\b/i.test(text);
    });
    return list;
  }

  /* The text of the headings over the cards when they are not split into
   * sections: the cards' box's own headings (not a card's), and headings
   * just before it, up to the dashboard. */
  function gridHeadings(cards) {
    var root = commonContainer(cards.map(function (c) { return c.el; }));
    var text = [];
    for (var box = root, up = 0; box && up < 3 && box.id !== 'dashboard'; box = box.parentElement, up++) {
      ownHeadings(box).forEach(function (h) { text.push(h.textContent || ''); });
      for (var sib = box.previousElementSibling; sib; sib = sib.previousElementSibling) {
        var isHeading = /^H[1-4]$/i.test(sib.tagName || '') || (sib.getAttribute && sib.getAttribute('role') === 'heading');
        if (isHeading) text.push(sib.textContent || '');
        else break;
      }
      if (text.length) break;
    }
    return text.join(' ');
  }

  /* Unpublished courses go below the published ones, whatever order Canvas
   * draws the sections in: no class meets in a course students cannot see.
   * A heading beside its section moves with it. */
  function placeSections(groups) {
    if (groups.length < 2 || !groups.some(function (g) { return g.unpublished; })) return;
    var parent = groups[0].el && groups[0].el.parentElement;
    if (!parent) return;
    parent.classList.add('cgp-dash-stack');
    var set = function (el, want) {
      if (el.style.order !== want) el.style.order = want;
      el.setAttribute('data-cgp-dash-order', want);
    };
    groups.forEach(function (g, i) {
      var want = String((g.unpublished ? groups.length : 0) + i);
      g.heads.forEach(function (h) { set(h, want); });
      set(g.el, want);
    });
  }

  function DashboardController(ctx) {
    this.settings = ctx.settings;
    this.api = ctx.api;
    this.now = ctx.now || function () { return Date.now(); };
    this.courses = null;        // the teacher's own courses (names, codes), or [] once known
    this.calendar = null;       // the stored calendar record
    this.calendarLoaded = false;
    this.tz = null;
    this.search = null;
    this.searchEl = null;
    this.ordered = false;       // whether cards currently carry our order
    this._refreshAsked = false;
    this._observer = null;
    this._applySoon = null;
    this.pinMenu = null;        // the open "where this card goes" menu, if any
    this.todayEl = null;        // the Today panel, while shown
    this.todayDay = null;       // the day it shows, once the teacher steps off the default
    this._todayHtml = '';
  }

  var P = DashboardController.prototype;

  P.start = function () {
    var self = this;
    document.documentElement.classList.add('cgp-dash');
    this._applySoon = CGP.util.debounce(function () { self.apply(); }, 120);
    this.loadCourses();
    this.loadCalendar();
    this.loadZone();
    try {
      chrome.storage.onChanged.addListener(function (changes, area) {
        if (area !== 'local') return;
        if (changes[CAL_KEY]) { self.calendar = changes[CAL_KEY].newValue || null; self.apply(); }
        if (changes[ZONE_KEY] && changes[ZONE_KEY].newValue && !self.tz) { self.tz = changes[ZONE_KEY].newValue; self.apply(); }
      });
    } catch (e) { /* storage events unavailable: the next page load catches up */ }
    if (typeof MutationObserver === 'function') {
      this._observer = new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          if (!isOurMutation(records[i])) { self._applySoon(); return; }
        }
      });
      this._observer.observe(document.body, { childList: true, subtree: true });
    }
    var tick = setInterval(function () { self.apply(); }, TICK_MS);
    if (tick && typeof tick.unref === 'function') tick.unref();   // Node (tests) only
    // "Now" and "in 12 min" on the Today panel: redrawn each minute (cheap,
    // and nothing in the page changes unless the text does).
    var minute = setInterval(function () { if (self.todayEl) self.applyToday(); }, 60 * 1000);
    if (minute && typeof minute.unref === 'function') minute.unref();
    this.apply();
    CGP.diag.log('dashboard.ready');
  };

  function isOurNode(n) {
    return !!(n && n.nodeType === 1 && ((n.className && /(^|\s)cgp-/.test(String(n.className))) ||
      (n.closest && n.closest('.cgp-dash-search, .cgp-dash-time, .cgp-course-menu, .cgp-dash-pinmenu, .cgp-today'))));
  }
  function isOurMutation(rec) {
    if (isOurNode(rec.target)) return true;
    var all = Array.prototype.slice.call(rec.addedNodes || []).concat(Array.prototype.slice.call(rec.removedNodes || []));
    return all.length > 0 && all.every(function (n) { return n.nodeType !== 1 || isOurNode(n); });
  }

  /* ------------------------------------------------------------ data */

  P.loadCourses = function () {
    var self = this;
    if (!CGP.teachingCourseList || !this.api) { this.courses = []; return; }
    CGP.teachingCourseList(this.api).then(function (list) {
      self.courses = list || [];
      self.apply();
    }, function () {
      self.courses = [];
      self.apply();
    });
  };

  P.loadCalendar = function () {
    var self = this;
    try {
      chrome.storage.local.get([CAL_KEY, ZONE_KEY]).then(function (got) {
        self.calendar = (got && got[CAL_KEY]) || null;
        if (got && got[ZONE_KEY] && C().validZone(got[ZONE_KEY])) self.tz = self.tz || got[ZONE_KEY];
        self.calendarLoaded = true;
        self.apply();
      }, function () { self.calendarLoaded = true; self.apply(); });
    } catch (e) { this.calendarLoaded = true; }
  };

  /* The teacher's Canvas time zone - what "today" and "8:05" mean on their
   * dashboard - as the Class Schedule picker learns it. */
  P.loadZone = function () {
    var self = this;
    if (!this.api || typeof this.api.profileTimeZone !== 'function') return;
    this.api.profileTimeZone().then(function (z) {
      if (!z || !C().validZone(z)) return;
      var changed = z !== self.tz;
      self.tz = z;
      try { var put = {}; put[ZONE_KEY] = z; chrome.storage.local.set(put).catch(function () { /* next time */ }); } catch (e) { /* ignore */ }
      if (changed) self.apply();
    }, function () { /* the calendar's own zone */ });
  };

  /** The connected calendar's record, or null when none is connected (or
   * what is stored is for an address that has since been replaced). */
  P.connectedCalendar = function () {
    var url = String(this.settings.values.courseCalendarUrl || '').trim();
    if (!url) return null;
    var rec = this.calendar;
    if (!rec || !Array.isArray(rec.occ)) { this.askRefresh(url); return null; }
    var want = C().normalizeUrl(url);
    if (want && rec.url && rec.url !== want) { this.askRefresh(url); return null; }
    if (this.now() - Number(rec.fetchedAt || 0) > STALE_MS) this.askRefresh(url);
    return rec;
  };

  /* Once per page: the service worker reads the feed again; its answer
   * lands in storage, and onChanged above re-applies. */
  P.askRefresh = function (url) {
    if (this._refreshAsked || !this.calendarLoaded) return;
    this._refreshAsked = true;
    try {
      chrome.runtime.sendMessage({ type: REFRESH, url: url }, function () { void (chrome.runtime && chrome.runtime.lastError); });
    } catch (e) { /* the extension was updated: the next page load asks */ }
  };

  P.zone = function (rec) {
    return C().displayZone(rec, this.tz);
  };

  /* ------------------------------------------------------------ drawing */

  P.apply = function () {
    if (!isDashboardPath(location.pathname)) return;
    this.applySearch();
    this.applyOrder();
    this.applyToday();
  };

  /* In the "Dashboard" heading's own row, between the title and Canvas's
   * options (⋮) button, centred on the title's line. Should a Canvas build
   * draw the heading without that row, under the heading instead. */
  P.searchHost = function () {
    var row = document.querySelector('.ic-Dashboard-header__layout');
    if (row) {
      var actions = null;
      for (var i = 0; i < row.children.length; i++) {
        if (row.children[i].classList && row.children[i].classList.contains('ic-Dashboard-header__actions')) { actions = row.children[i]; break; }
      }
      return { parent: row, before: actions, inRow: true };
    }
    var header = document.querySelector('#dashboard .ic-Dashboard-header, .ic-Dashboard-header');
    if (header && header.parentElement) return { parent: header.parentElement, after: header, inRow: false };
    var dash = document.getElementById('dashboard') || document.getElementById('content');
    return dash ? { parent: dash, before: dash.firstElementChild || dash.children[0] || null, inRow: false } : null;
  };

  P.applySearch = function () {
    var want = !!(this.settings.values.dashboardStudentSearch && CGP.StudentSearch && this.courses && this.courses.length);
    var rows = document.querySelectorAll('.cgp-dash-row');
    for (var i = 0; i < rows.length; i++) {
      if (!want || !this.searchEl || this.searchEl.parentElement !== rows[i]) rows[i].classList.remove('cgp-dash-row');
    }
    if (!want) {
      if (this.searchEl && this.searchEl.parentElement) this.searchEl.parentElement.removeChild(this.searchEl);
      if (this.search) this.search.close();
      return;
    }
    var host = this.searchHost();
    if (!host) return;
    if (!this.search) {
      this.search = new CGP.StudentSearch({ api: this.api, courseId: '', settings: this.settings, isGradebookPage: false });
      this.searchEl = this.search.mountInline({ placeholder: 'Find a student in any of your classes\u2026' });
    }
    var el = this.searchEl;
    // Already in place? (Canvas can draw the heading's row after the box was
    // first placed under it; it then moves up into the row.)
    var placed = el.isConnected && el.parentElement === host.parent && (host.after
      ? host.after.nextElementSibling === el
      : (host.before ? el.nextElementSibling === host.before : true));
    if (!placed) {
      if (host.after) {
        if (host.after.nextElementSibling) host.parent.insertBefore(el, host.after.nextElementSibling);
        else host.parent.appendChild(el);
      } else if (host.before && host.before !== el) {
        host.parent.insertBefore(el, host.before);
      } else {
        host.parent.appendChild(el);
      }
    }
    el.classList.toggle('cgp-dash-search--row', !!host.inRow);
    // The heading row it sits in: one line, centred (dashboard.css).
    if (host.inRow) host.parent.classList.add('cgp-dash-row');
  };

  /* The cards Canvas is showing, with what names each one: its title (a
   * nickname, if the teacher gave one), its course code, and the course's
   * own name and code from the teacher's course list. */
  P.cards = function () {
    var byId = Object.create(null);
    (this.courses || []).forEach(function (c) { byId[String(c.id)] = c; });
    var out = [];
    var nodes = document.querySelectorAll(CARD);
    for (var i = 0; i < nodes.length; i++) {
      var id = courseIdOf(nodes[i]);
      if (!id) continue;
      var known = byId[id];
      var names = [
        textOf(nodes[i], '.ic-DashboardCard__header-title'),
        textOf(nodes[i], '.ic-DashboardCard__header-subtitle'),
        known && known.name, known && known.course_code
      ].filter(function (n, k, all) { return n && all.indexOf(n) === k; });
      out.push({ el: nodes[i], id: id, names: names });
    }
    return out;
  };

  /* ------------------------------------------------------------ locked cards */

  function origin() {
    var o = (typeof location !== 'undefined' && location.origin) || '';
    return String(o).toLowerCase().replace(/\/+$/, '');
  }

  /** {courseId: 'first' | 'last'}: the cards locked in place on this Canvas. */
  P.pins = function () {
    var here = origin();
    var out = Object.create(null);
    (this.settings.values.dashboardPins || []).forEach(function (p) {
      if (p && p.origin === here) out[String(p.courseId)] = p.at;
    });
    return out;
  };

  /* at: 'first', 'last', or anything else for "by class time" (no lock). */
  P.setPin = function (courseId, at, name) {
    var here = origin();
    var id = String(courseId);
    var next = (this.settings.values.dashboardPins || []).filter(function (p) {
      return !(p && p.origin === here && String(p.courseId) === id);
    });
    if (at === 'first' || at === 'last') next.unshift({ origin: here, courseId: id, at: at, name: name || '' });
    var self = this;
    var settings = this.settings;
    if (typeof settings.save === 'function') {
      // The values change at once (a save updates them before it writes), so
      // the card moves now; a refused write puts them back.
      settings.save({ dashboardPins: next }).then(null, function () { self.apply(); });
    } else {
      settings.values = Object.assign({}, settings.values, { dashboardPins: next });
    }
    CGP.diag.bump('dashboard.pin.' + (at === 'first' || at === 'last' ? at : 'time'));
    this.apply();
  };

  P.applyOrder = function () {
    var cards = this.cards();
    var rec = (this.settings.values.dashboardClassOrder && cards.length) ? this.connectedCalendar() : null;
    if (!rec) { this.restore(); return; }
    var tz = this.zone(rec);
    var pins = this.pins();
    var plan = CGP.classOrder.plan(rec.occ, cards, { tz: tz, now: this.now(), pins: pins });
    var rank = Object.create(null);
    plan.order.forEach(function (id, i) { rank[id] = i; });
    var groups = sectionsOf(cards);
    var self = this;
    var placed = 0;
    groups.forEach(function (g) {
      var container = commonContainer(g.cards.map(function (c) { return c.el; }));
      if (!container) return;
      reflowIfNeeded(container);
      g.cards.forEach(function (c) {
        var item = itemFor(c.el, container);
        if (!item) return;
        var want = String(rank[c.id] === undefined ? plan.order.length : rank[c.id]);
        if (item.style.order !== want) item.style.order = want;
        item.setAttribute('data-cgp-dash-order', want);
        self.label(c, plan.slots[c.id] || null, plan, tz, pins[c.id] || null);
        placed++;
      });
    });
    if (!placed) { this.restore(); return; }
    placeSections(groups);
    this.ordered = true;
    CGP.diag.set('dashboardOrdered', Object.keys(plan.slots).length + '/' + cards.length);
  };

  /* Puts the cards back exactly as Canvas drew them. */
  P.restore = function () {
    var marked = document.querySelectorAll('[data-cgp-dash-order]');
    for (var i = 0; i < marked.length; i++) {
      marked[i].style.order = '';
      marked[i].removeAttribute('data-cgp-dash-order');
    }
    var reflowed = document.querySelectorAll('.cgp-dash-reflow');
    for (var r = 0; r < reflowed.length; r++) reflowed[r].classList.remove('cgp-dash-reflow');
    var stacked = document.querySelectorAll('.cgp-dash-stack');
    for (var st = 0; st < stacked.length; st++) stacked[st].classList.remove('cgp-dash-stack');
    var labels = document.querySelectorAll('.cgp-dash-time');
    for (var l = 0; l < labels.length; l++) if (labels[l].parentElement) labels[l].parentElement.removeChild(labels[l]);
    var held = document.querySelectorAll('.cgp-dash-anchor');
    for (var h = 0; h < held.length; h++) held[h].classList.remove('cgp-dash-anchor');
    var marks = document.querySelectorAll('.cgp-dash-card');
    for (var k = 0; k < marks.length; k++) marks[k].classList.remove('cgp-dash-card');
    this.closePinMenu(false);
    this.ordered = false;
  };

  /** "8:05 – 8:50 AM" for a class on the day being ordered (with its
   * weekday when that is not today), "Tue 8:05 AM" for a later day. */
  P.timeText = function (slot, plan) {
    var cal = C();
    var clock = slot.offset === 0 && slot.end ? cal.formatRange(slot.start, slot.end) : cal.formatClock(slot.start);
    if (slot.date === plan.today) return clock;
    var wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][cal.weekday(slot.date)];
    return wd + ' ' + clock;
  };

  var LOCK_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M8 1a3.5 3.5 0 0 0-3.5 3.5V6H4a1.5 1.5 0 0 0-1.5 1.5v6A1.5 1.5 0 0 0 4 15h8a1.5 1.5 0 0 0 1.5-1.5v-6A1.5 1.5 0 0 0 12 6h-.5V4.5A3.5 3.5 0 0 0 8 1Zm-2 5V4.5a2 2 0 1 1 4 0V6H6Z"/></svg>';
  var CARET_SVG = '<svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M3.2 5.7a.75.75 0 0 1 1.06 0L8 9.44l3.74-3.74a.75.75 0 1 1 1.06 1.06l-4.27 4.27a.75.75 0 0 1-1.06 0L3.2 6.76a.75.75 0 0 1 0-1.06Z"/></svg>';

  /* When the card's class meets, on its picture: the reason for its place.
   * It is also the button that locks the card in place. A locked card, or
   * one the calendar never names, shows no time: just a lock button when
   * pointed at. */
  P.label = function (card, slot, plan, tz, pin) {
    var head = card.el.querySelector('.ic-DashboardCard__header') || card.el;
    var tag = head.querySelector(':scope > .cgp-dash-time');
    var cal = C();
    var text = !pin && slot ? this.timeText(slot, plan) : '';
    var about;
    if (slot) {
      var when = slot.date === plan.today ? 'today' : cal.formatDay(slot.date);
      var range = slot.end ? cal.formatRange(slot.start, slot.end) : cal.formatClock(slot.start);
      about = (slot.offset === 0 ? 'Meets ' : 'Next meets ') + when + ', ' + range +
        ' (' + slot.title + ', from your class calendar' + (tz ? ', ' + cal.zoneName(tz, this.now()) : '') + ')';
    } else {
      about = 'Not on your class calendar';
    }
    var title = pin
      ? (pin === 'first' ? 'Locked first' : 'Locked last') + ', whatever the time. ' + about + '. Click to change.'
      : about + '. Click to lock this card first or last.';
    if (!tag) {
      tag = document.createElement('button');
      tag.type = 'button';
      tag.className = 'cgp-dash-time';
      tag.setAttribute('aria-haspopup', 'menu');
      tag.setAttribute('aria-expanded', 'false');
      tag.setAttribute('draggable', 'false');
      var icon = document.createElement('span');
      icon.className = 'cgp-dash-time__lock';
      icon.innerHTML = LOCK_SVG;
      var words = document.createElement('span');
      words.className = 'cgp-dash-time__text';
      var caret = document.createElement('span');
      caret.className = 'cgp-dash-time__caret';
      caret.innerHTML = CARET_SVG;
      tag.appendChild(icon);
      tag.appendChild(words);
      tag.appendChild(caret);
      this.wireTag(tag);
      var pos = '';
      try { pos = getComputedStyle(head).position; } catch (e) { pos = ''; }
      if (!pos || pos === 'static') head.classList.add('cgp-dash-anchor');
      head.appendChild(tag);
    }
    if (!card.el.classList.contains('cgp-dash-card')) card.el.classList.add('cgp-dash-card');
    tag.setAttribute('data-cgp-course', card.id);
    tag.setAttribute('data-cgp-name', card.names[0] || '');
    tag.classList.toggle('cgp-dash-time--later', !pin && !!slot && (slot.offset > 0 || slot.date !== plan.today));
    tag.classList.toggle('cgp-dash-time--pinned', !!pin);
    tag.classList.toggle('cgp-dash-time--idle', !text);
    var words = tag.querySelector('.cgp-dash-time__text');
    if (words && words.textContent !== text) words.textContent = text;
    if (tag.title !== title) tag.title = title;
    tag.setAttribute('aria-label', (text ? text + '. ' : '') + title);
  };

  /* The card is a link (and can be dragged): a press on the button must
   * reach neither. */
  P.wireTag = function (tag) {
    var self = this;
    var swallow = function (e) { e.stopPropagation(); };
    ['mousedown', 'pointerdown', 'mouseup', 'pointerup', 'touchstart'].forEach(function (t) { tag.addEventListener(t, swallow); });
    tag.addEventListener('keydown', function (e) {
      e.stopPropagation();
      if (e.key === 'ArrowDown') { e.preventDefault(); self.openPinMenu(tag); }
    });
    tag.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (self.pinMenu && self.pinMenu.anchor === tag) self.closePinMenu(true);
      else self.openPinMenu(tag);
    });
  };

  var PIN_CHOICES = [
    { at: 'time', label: 'Order by class time' },
    { at: 'first', label: 'Always first' },
    { at: 'last', label: 'Always last' }
  ];

  /* "Where this card goes": by class time, always first, always last. */
  P.openPinMenu = function (tag) {
    this.closePinMenu(false);
    var self = this;
    var id = tag.getAttribute('data-cgp-course');
    var name = tag.getAttribute('data-cgp-name') || '';
    var current = this.pins()[id] || 'time';
    var menu = document.createElement('div');
    menu.className = 'cgp-dash-pinmenu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Where ' + (name || 'this card') + ' goes on your dashboard');
    if (name) {
      var head = document.createElement('div');
      head.className = 'cgp-dash-pinmenu__head';
      head.textContent = name;
      menu.appendChild(head);
    }
    var items = PIN_CHOICES.map(function (c) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'cgp-dash-pinmenu__item';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', c.at === current ? 'true' : 'false');
      item.setAttribute('tabindex', '-1');
      item.setAttribute('data-at', c.at);
      item.textContent = c.label;
      item.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        self.closePinMenu(true);
        if (c.at !== current) self.setPin(id, c.at, name);
      });
      menu.appendChild(item);
      return item;
    });
    var note = document.createElement('div');
    note.className = 'cgp-dash-pinmenu__note';
    note.textContent = 'Locked cards keep their place every day.';
    menu.appendChild(note);
    menu.addEventListener('mousedown', function (e) { e.stopPropagation(); });
    menu.addEventListener('keydown', function (e) {
      var at = items.indexOf(document.activeElement);
      var go = function (i) { items[(i + items.length) % items.length].focus(); };
      if (e.key === 'ArrowDown') { e.preventDefault(); go(at + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); go(at < 0 ? -1 : at - 1); }
      else if (e.key === 'Home') { e.preventDefault(); go(0); }
      else if (e.key === 'End') { e.preventDefault(); go(-1); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); self.closePinMenu(true); }
      else if (e.key === 'Tab') { self.closePinMenu(false); }
    });
    document.body.appendChild(menu);
    tag.setAttribute('aria-expanded', 'true');
    var away = function (e) {
      if (!self.pinMenu) return;
      if (menu.contains(e.target) || tag.contains(e.target)) return;
      self.closePinMenu(false);
    };
    var gone = function () { self.closePinMenu(false); };
    document.addEventListener('mousedown', away, true);
    window.addEventListener('resize', gone);
    window.addEventListener('scroll', gone, true);
    this.pinMenu = {
      el: menu, anchor: tag,
      off: function () {
        document.removeEventListener('mousedown', away, true);
        if (window.removeEventListener) {
          window.removeEventListener('resize', gone);
          window.removeEventListener('scroll', gone, true);
        }
      }
    };
    this.placePinMenu();
    var checked = items.filter(function (i) { return i.getAttribute('aria-checked') === 'true'; })[0] || items[0];
    checked.focus();
  };

  /* Under the button, kept on screen. */
  P.placePinMenu = function () {
    var m = this.pinMenu;
    if (!m) return;
    var r = m.anchor.getBoundingClientRect();
    var w = m.el.offsetWidth || 220;
    var h = m.el.offsetHeight || 150;
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 768;
    var left = Math.max(8, Math.min(r.left, vw - w - 8));
    var top = r.bottom + 6;
    if (top + h > vh - 8 && r.top - h - 6 > 8) top = r.top - h - 6;
    m.el.style.left = Math.round(left) + 'px';
    m.el.style.top = Math.round(top) + 'px';
  };

  P.closePinMenu = function (refocus) {
    var m = this.pinMenu;
    if (!m) return;
    this.pinMenu = null;
    m.off();
    if (m.el.parentElement) m.el.parentElement.removeChild(m.el);
    m.anchor.setAttribute('aria-expanded', 'false');
    if (refocus && m.anchor.isConnected !== false) m.anchor.focus();
  };


  /* ------------------------------------------------------------ today's classes */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  /* A course colour Canvas painted on the card, or ''. Only plain colour
   * values are kept: it goes into a style attribute. */
  function cardColor(card) {
    var hero = card.querySelector('.ic-DashboardCard__header_hero, .ic-DashboardCard__header_image');
    var c = hero && hero.style ? String(hero.style.backgroundColor || '') : '';
    return /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(c.trim()) ? c.trim() : '';
  }

  function duration(min) {
    if (min < 60) return min + ' min';
    var h = Math.floor(min / 60), m = min % 60;
    return h + ' hr' + (m ? ' ' + m + ' min' : '');
  }

  var CHEVRON_L = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false"><path d="M12.5 4.5 7 10l5.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var CHEVRON_R = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" focusable="false"><path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var GO = '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false"><path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var CAL_ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 9.5h17M8 3v4M16 3v4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  /* The courses the panel can link to: the dashboard's cards (what the
   * teacher keeps on the dashboard, nickname first), else the courses they
   * teach. Unpublished courses are marked so the panel leaves them out:
   * students can't see them. Canvas files those cards under their own
   * "Unpublished Courses" heading (sectionsOf). With no cards (List View)
   * the course list is used, which holds only published and concluded
   * courses. */
  P.todayCourses = function (cards) {
    var byId = Object.create(null);
    (this.courses || []).forEach(function (c) { byId[String(c.id)] = c; });
    if (cards.length) {
      var hidden = Object.create(null);
      var groups = sectionsOf(cards);
      if (groups.length === 1 && !groups[0].el) {
        // Not split: Canvas shows one section. It is the unpublished one
        // when the headings above the cards say "Unpublished" and never
        // "Published" (every course still unpublished, say, early in a term).
        if (/\bunpublished\b/i.test(gridHeadings(cards)) && !/\bpublished\b/i.test(gridHeadings(cards))) {
          cards.forEach(function (c) { hidden[c.id] = true; });
        }
      } else {
        groups.forEach(function (g) {
          if (g.unpublished) g.cards.forEach(function (c) { hidden[c.id] = true; });
        });
      }
      return cards.map(function (c) {
        var known = byId[c.id];
        var sub = textOf(c.el, '.ic-DashboardCard__header-subtitle') || (known && known.course_code) || '';
        return { id: c.id, names: c.names, name: c.names[0] || (known && known.name) || 'Course', sub: sub, color: cardColor(c.el), unpublished: !!hidden[c.id] };
      });
    }
    return (this.courses || []).map(function (c) {
      return { id: String(c.id), names: [c.name, c.course_code].filter(Boolean), name: c.name || 'Course', sub: c.course_code || '', color: '' };
    });
  };

  /* Above the course cards, under the "Dashboard" heading. */
  P.todayHost = function () {
    var header = document.querySelector('#dashboard .ic-Dashboard-header, .ic-Dashboard-header');
    if (header && header.parentElement) return { parent: header.parentElement, after: header };
    var dash = document.getElementById('dashboard') || document.getElementById('content');
    return dash ? { parent: dash, before: dash.firstElementChild || null } : null;
  };

  P.removeToday = function () {
    if (this.todayEl && this.todayEl.parentElement) this.todayEl.parentElement.removeChild(this.todayEl);
    this.todayEl = null;
    this._todayHtml = '';
  };

  P.applyToday = function () {
    if (!this.settings.values.dashboardSchedule || !isDashboardPath(location.pathname)) { this.removeToday(); return; }
    if (!this.calendarLoaded) return;
    var html = this.todayHtml();
    var host = this.todayHost();
    if (!host) return;
    var el = this.todayEl;
    if (!el) {
      el = document.createElement('section');
      el.className = 'cgp-today';
      el.setAttribute('aria-label', 'Your classes');
      this.wireToday(el);
      this.todayEl = el;
    }
    var placed = el.parentElement === host.parent && (host.after
      ? host.after.nextElementSibling === el
      : el.nextElementSibling === host.before);
    if (!placed) {
      if (host.after) {
        if (host.after.nextElementSibling) host.parent.insertBefore(el, host.after.nextElementSibling);
        else host.parent.appendChild(el);
      } else if (host.before && host.before !== el) host.parent.insertBefore(el, host.before);
      else host.parent.appendChild(el);
    }
    if (html !== this._todayHtml) {
      // Redrawn each minute while a class is on: whatever had keyboard focus
      // in the panel gets it back in the new markup.
      var active = document.activeElement;
      var hadFocus = active && active !== el && el.contains && el.contains(active) ? focusKey(active) : null;
      this._todayHtml = html;
      el.innerHTML = html;
      if (hadFocus) this.focusToday(hadFocus);
    }
  };

  /* What identifies a control across a redraw: its action, or its link. */
  function focusKey(node) {
    var act = node.getAttribute && node.getAttribute('data-cgp-today');
    if (act) return '[data-cgp-today="' + act + '"]';
    var href = node.getAttribute && node.getAttribute('href');
    return href ? '[href="' + href.replace(/["\\]/g, '') + '"]' : null;
  }

  /* Focus the control `sel` names, or - when it is gone or disabled (Today
   * once on today, the jump to a day once there) - the day arrows. */
  P.focusToday = function (sel) {
    var el = this.todayEl;
    if (!el || !sel) return;
    var pick = el.querySelector(sel);
    if (!pick || pick.disabled) pick = el.querySelector('[data-cgp-today="next"]');
    if (pick && typeof pick.focus === 'function') pick.focus();
  };

  P.wireToday = function (el) {
    var self = this;
    el.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-cgp-today]') : null;
      if (!b) return;
      e.preventDefault();
      var act = b.getAttribute('data-cgp-today');
      if (act === 'connect') {
        try { chrome.runtime.sendMessage({ type: 'cgp.openOptions', hash: 'schedule' }); } catch (err) { /* reload needed */ }
        return;
      }
      var cur = self.todayDay || self._todayShown;
      if (!cur) return;
      if (act === 'prev') self.todayDay = C().addDays(cur, -1);
      else if (act === 'next') self.todayDay = C().addDays(cur, 1);
      else if (act === 'today') self.todayDay = null;
      else if (act === 'jump') self.todayDay = b.getAttribute('data-day') || null;
      self.applyToday();
      self.focusToday('[data-cgp-today="' + act + '"]');
    });
  };

  P.todayHtml = function () {
    var url = String(this.settings.values.courseCalendarUrl || '').trim();
    if (!url) {
      return '<div class="cgp-today__setup">' +
        '<span class="cgp-today__setup-icon">' + CAL_ICON + '</span>' +
        '<div class="cgp-today__setup-text"><strong>See today&rsquo;s classes here</strong>' +
        '<span>Connect your class calendar and your day&rsquo;s classes show up at the top of your Dashboard, each one a link to its course.</span></div>' +
        '<button type="button" class="cgp-today__btn cgp-today__btn--primary" data-cgp-today="connect">Connect my calendar</button></div>';
    }
    var rec = this.connectedCalendar();
    if (!rec) {
      return '<div class="cgp-today__setup cgp-today__setup--quiet"><span class="cgp-today__setup-icon">' + CAL_ICON + '</span>' +
        '<div class="cgp-today__setup-text"><strong>Reading your class calendar&hellip;</strong></div></div>';
    }
    var cal = C();
    var tz = this.zone(rec);
    var now = this.now();
    var today = cal.today(tz, now);
    var cards = this.cards();
    var courses = this.todayCourses(cards);
    // Unpublished courses are left out, meetings and all: a meeting that
    // names one (and no published course) is taken out before the day is
    // chosen, so the panel never opens on a day of hidden classes.
    var hiddenCourses = courses.filter(function (c) { return c.unpublished; });
    courses = courses.filter(function (c) { return !c.unpublished; });
    var occ = CGP.classOrder.withoutCourses(rec.occ, courses, hiddenCourses);
    var defaultDay = CGP.classOrder.scheduleDay(occ, tz, now);
    var day = this.todayDay || defaultDay;
    this._todayShown = day;
    if (!cards.length) {
      // No cards on the page (Canvas's List View or Recent Activity): the
      // teacher's course list includes finished courses from past terms, so
      // only the ones the calendar names in the coming weeks are listed.
      var named = CGP.classOrder.plan(occ, courses, { tz: tz, now: now }).slots;
      courses = courses.filter(function (c) { return !!named[c.id]; });
    }
    var byId = Object.create(null);
    courses.forEach(function (c) { byId[c.id] = c; });
    var ag = CGP.classOrder.agenda(occ, courses, { day: day, tz: tz, now: now });
    var h12 = cal.uses12Hour(typeof navigator !== 'undefined' ? navigator.language : undefined);
    var clock = function (c) { return cal.formatClock(c, { hour12: h12 }); };
    var thisYear = today.slice(0, 4);

    // ---- head: which day, and how it relates to today
    var offset = day === today ? 0 : day === cal.addDays(today, 1) ? 1 : day === cal.addDays(today, -1) ? -1 : (day > today ? 2 : -2);
    var eyebrow = offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : offset === -1 ? 'Yesterday'
      : (this.todayDay ? (offset > 0 ? 'Coming up' : 'Earlier') : 'Next class day');
    var longDay = day;
    try {
      var parts = day.split('-').map(Number);
      var o = { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' };
      if (day.slice(0, 4) !== thisYear) o.year = 'numeric';
      longDay = new Intl.DateTimeFormat(undefined, o).format(new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])));
    } catch (e) { longDay = cal.formatDay(day, undefined, thisYear); }
    var n = ag.classes.length;
    // The count is of real courses: a lunch duty or a meeting on the
    // calendar is shown in the list but is not a class. The time range
    // spans the whole day as the calendar has it, to the latest end.
    var courseCount = ag.classes.filter(function (c) { return c.courseId && byId[c.courseId]; }).length;
    var lastEnd = ag.classes.reduce(function (m, c) { var e = c.end && c.end > c.start ? c.end : c.start; return e > m ? e : m; }, '');
    var range = n ? cal.formatRange(ag.classes[0].start, lastEnd, { hour12: h12 }) : '';
    var countText = courseCount
      ? courseCount + (courseCount === 1 ? ' class' : ' classes')
      : 'No classes \u00b7 ' + n + (n === 1 ? ' event' : ' events');
    var summary = n ? countText + ' \u00b7 ' + range : 'No classes';
    if (offset === 0 && courseCount) {
      var left = ag.classes.filter(function (c) {
        return c.courseId && byId[c.courseId] && (c.state === 'next' || c.state === 'later' || c.state === 'now');
      }).length;
      if (!left) summary = countText + ' \u00b7 all done for today';
    }
    var html = '<header class="cgp-today__head">' +
      '<div class="cgp-today__heading">' +
        '<span class="cgp-today__eyebrow' + (offset === 0 ? ' cgp-today__eyebrow--today' : '') + '">' + esc(eyebrow) + '</span>' +
        '<h2 class="cgp-today__title">' + esc(longDay) + '</h2>' +
        '<p class="cgp-today__summary">' + esc(summary) +
          ag.allDay.map(function (t) { return ' <span class="cgp-today__tag">' + esc(t) + '</span>'; }).join('') + '</p>' +
      '</div>' +
      '<nav class="cgp-today__nav" aria-label="Choose a day">' +
        '<button type="button" class="cgp-today__arrow" data-cgp-today="prev" aria-label="Previous day" title="Previous day">' + CHEVRON_L + '</button>' +
        '<button type="button" class="cgp-today__btn" data-cgp-today="today"' + (day === defaultDay ? ' disabled' : '') + '>' +
          (defaultDay === today ? 'Today' : 'Next classes') + '</button>' +
        '<button type="button" class="cgp-today__arrow" data-cgp-today="next" aria-label="Next day" title="Next day">' + CHEVRON_R + '</button>' +
      '</nav></header>';

    if (offset !== 0 && !this.todayDay && defaultDay !== today) {
      html += '<p class="cgp-today__note">No classes today. Here is your next day of classes.</p>';
    }

    // ---- the day's classes, in the order they meet
    var rows = ag.classes.map(function (c) {
      var course = c.courseId ? byId[c.courseId] : null;
      var cls = 'cgp-today__row' + (c.state ? ' is-' + c.state : '') + (course ? '' : ' cgp-today__row--plain');
      var style = course && course.color ? ' style="--cgp-course:' + esc(course.color) + '"' : '';
      var status = '';
      if (c.state === 'now') status = '<span class="cgp-today__status cgp-today__status--now"><span class="cgp-today__pulse"></span>Now · ' + esc(duration(c.minutesLeft)) + ' left</span>';
      else if (c.state === 'next') status = '<span class="cgp-today__status cgp-today__status--next">Next · in ' + esc(duration(c.minutesUntil)) + '</span>';
      else if (c.state === 'past') status = '<span class="cgp-today__status cgp-today__status--past">Done</span>';
      var name = course ? course.name : c.title;
      var meta = [];
      if (course && course.sub && course.sub !== name) meta.push(course.sub);
      if (course && c.title && c.title !== name && meta.indexOf(c.title) < 0) meta.push(c.title);
      if (c.loc) meta.push(c.loc);
      if (!course) meta.unshift('Not a Canvas course');
      var inner = '<span class="cgp-today__time"><span class="cgp-today__start">' + esc(clock(c.start)) + '</span>' +
          (c.end && c.end !== c.start ? '<span class="cgp-today__end">' + esc(clock(c.end)) + '</span>' : '') + '</span>' +
        '<span class="cgp-today__rail" aria-hidden="true"></span>' +
        '<span class="cgp-today__main"><span class="cgp-today__name">' + esc(name) + '</span>' +
          (meta.length ? '<span class="cgp-today__meta">' + esc(meta.join(' · ')) + '</span>' : '') + '</span>' +
        status +
        (course ? '<span class="cgp-today__go" aria-hidden="true">' + GO + '</span>' : '') +
        (c.state === 'now' ? '<span class="cgp-today__progress" aria-hidden="true"><span style="width:' + Math.round(c.progress * 100) + '%"></span></span>' : '');
      return course
        ? '<li><a class="' + cls + '"' + style + ' href="/courses/' + esc(course.id) + '">' + inner + '</a></li>'
        : '<li><div class="' + cls + '">' + inner + '</div></li>';
    });
    if (rows.length) {
      html += '<ol class="cgp-today__list">' + rows.join('') + '</ol>';
    } else {
      var nextDay = cal.nextClassDay(occ, day, tz, 1, 60);
      html += '<div class="cgp-today__empty"><strong>No classes on this day.</strong>' +
        (nextDay ? ' <button type="button" class="cgp-today__link" data-cgp-today="jump" data-day="' + esc(nextDay) + '">See ' +
          esc(cal.formatDay(nextDay, undefined, thisYear)) + ' →</button>' : '') + '</div>';
    }

    // ---- every other course: no class this day, still a link
    var rest = ag.unscheduled.map(function (id) { return byId[id]; }).filter(Boolean);
    if (rest.length) {
      html += '<div class="cgp-today__more"><h3 class="cgp-today__more-title">' +
        (n ? 'No class time ' + (offset === 0 ? 'today' : 'this day') : 'Your courses') + '</h3><ul class="cgp-today__chips">' +
        rest.map(function (c) {
          var style = c.color ? ' style="--cgp-course:' + esc(c.color) + '"' : '';
          return '<li><a class="cgp-today__chip"' + style + ' href="/courses/' + esc(c.id) + '">' +
            '<span class="cgp-today__dot" aria-hidden="true"></span><span class="cgp-today__chip-text">' +
            '<span class="cgp-today__chip-name">' + esc(c.name) + '</span>' +
            (c.sub && c.sub !== c.name ? '<span class="cgp-today__chip-sub">' + esc(c.sub) + '</span>' : '') +
            '</span><span class="cgp-today__go" aria-hidden="true">' + GO + '</span></a></li>';
        }).join('') + '</ul></div>';
    }
    if (tz) {
      html += '<p class="cgp-today__zone">Times in ' + esc(cal.zoneName(tz, now)) + ' from your class calendar.</p>';
    }
    return html;
  };

  CGP.DashboardController = DashboardController;
  CGP.dashboardInternals = { isDashboardPath: isDashboardPath, courseIdOf: courseIdOf, commonContainer: commonContainer };

  /* ------------------------------------------------------------ boot */

  function boot() {
    if (typeof window === 'undefined' || window.self !== window.top) return;
    if (!isDashboardPath(location.pathname)) return;
    if (!CGP.settings || !CGP.CanvasApi || !CGP.classOrder || !C()) return;
    CGP.settings.load().then(function () {
      var ctrl = new DashboardController({ settings: CGP.settings, api: new CGP.CanvasApi() });
      CGP.dashboard = ctrl;
      ctrl.start();
      CGP.settings.onChange(function () { ctrl.apply(); });
    }).catch(function (e) {
      CGP.diag.error('dashboard.startFailed', { message: String(e && e.message) });
    });
  }

  if (typeof document !== 'undefined' && typeof location !== 'undefined' && !globalThis.__cgpNoBoot) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
    else boot();
  }
})();
