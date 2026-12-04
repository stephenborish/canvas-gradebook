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
 *  - Classes in the order they meet (dashboardClassOrder): with a class
 *    calendar connected (options page, Class Schedule), the course cards are
 *    put in the order the day's classes meet - first class first - and each
 *    card the calendar names shows when it meets. The order is worked out by
 *    dashboard/class-order.js.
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
    this.apply();
    CGP.diag.log('dashboard.ready');
  };

  function isOurNode(n) {
    return !!(n && n.nodeType === 1 && ((n.className && /(^|\s)cgp-/.test(String(n.className))) ||
      (n.closest && n.closest('.cgp-dash-search, .cgp-dash-time, .cgp-course-menu'))));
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

  P.applyOrder = function () {
    var cards = this.cards();
    var rec = (this.settings.values.dashboardClassOrder && cards.length) ? this.connectedCalendar() : null;
    if (!rec) { this.restore(); return; }
    var tz = this.zone(rec);
    var plan = CGP.classOrder.plan(rec.occ, cards, { tz: tz, now: this.now() });
    var container = commonContainer(cards.map(function (c) { return c.el; }));
    if (!container) { this.restore(); return; }
    var display = '';
    try { display = getComputedStyle(container).display || ''; } catch (e) { display = ''; }
    // `order` works in a flex or grid container; Canvas's card box is one.
    // Should a build lay the cards out some other way, the box is made a
    // wrapping row (the cards keep their own size and margins).
    if (!/flex|grid/.test(display)) container.classList.add('cgp-dash-reflow');
    var rank = Object.create(null);
    plan.order.forEach(function (id, i) { rank[id] = i; });
    var self = this;
    cards.forEach(function (c) {
      var item = itemFor(c.el, container);
      if (!item) return;
      var want = String(rank[c.id] === undefined ? plan.order.length : rank[c.id]);
      if (item.style.order !== want) item.style.order = want;
      item.setAttribute('data-cgp-dash-order', want);
      self.label(c, plan.slots[c.id] || null, plan, tz);
    });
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
    var labels = document.querySelectorAll('.cgp-dash-time');
    for (var l = 0; l < labels.length; l++) if (labels[l].parentElement) labels[l].parentElement.removeChild(labels[l]);
    var held = document.querySelectorAll('.cgp-dash-anchor');
    for (var h = 0; h < held.length; h++) held[h].classList.remove('cgp-dash-anchor');
    this.ordered = false;
  };

  /** "8:05 AM", or "Tue 8:05 AM" for a day other than today. */
  P.timeText = function (slot, plan) {
    var cal = C();
    var clock = cal.formatClock(slot.start);
    if (slot.date === plan.today) return clock;
    var wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][cal.weekday(slot.date)];
    return wd + ' ' + clock;
  };

  /* When the card's class meets, on its picture: the reason for its place. */
  P.label = function (card, slot, plan, tz) {
    var head = card.el.querySelector('.ic-DashboardCard__header') || card.el;
    var tag = head.querySelector(':scope > .cgp-dash-time');
    if (!slot) { if (tag) tag.parentElement.removeChild(tag); return; }
    var text = this.timeText(slot, plan);
    var cal = C();
    var when = slot.date === plan.today ? 'today' : cal.formatDay(slot.date);
    var range = slot.end ? cal.formatRange(slot.start, slot.end) : cal.formatClock(slot.start);
    var title = (slot.offset === 0 ? 'Meets ' : 'Next meets ') + when + ', ' + range +
      ' (' + slot.title + ', from your class calendar' + (tz ? ', ' + cal.zoneName(tz, this.now()) : '') + ')';
    if (!tag) {
      tag = document.createElement('span');
      tag.className = 'cgp-dash-time';
      var pos = '';
      try { pos = getComputedStyle(head).position; } catch (e) { pos = ''; }
      if (!pos || pos === 'static') head.classList.add('cgp-dash-anchor');
      head.appendChild(tag);
    }
    tag.classList.toggle('cgp-dash-time--later', slot.offset > 0 || slot.date !== plan.today);
    if (tag.textContent !== text) tag.textContent = text;
    if (tag.title !== title) tag.title = title;
    tag.setAttribute('aria-label', title);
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
