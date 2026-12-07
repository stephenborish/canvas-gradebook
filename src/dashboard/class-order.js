/* Gradebook+ - the dashboard's course cards in the order the day's classes meet.
 *
 * Given the teacher's class meetings (the calendar the Class Schedule
 * settings connected; see core/course-calendar.js) and the courses on the
 * Canvas dashboard, works out the order a teacher meets them in: the course
 * whose class starts first today is card one, the next is card two, and so on.
 *
 * Which day: today. A day with no classes on it (a weekend, a holiday) uses
 * the next day that has some, within LOOKAHEAD_DAYS, so Monday's order is
 * ready on Sunday evening.
 *
 * A course the teacher does not teach that day (an A/B rotation, a lab day)
 * comes after that day's classes, ordered by when it next meets. Courses the
 * calendar never names within LOOKAHEAD_DAYS (a course whose semester has not
 * started, an advisory, a sandbox) go to the very end, in Canvas's own order:
 * a class that meets later this week is one the teacher is teaching now, and
 * one the calendar never shows likely is not. Calendar events that name no
 * course (lunch, a duty, a meeting) are simply ignored.
 *
 * A card the teacher locked (opts.pins: "Always first" / "Always last" - a
 * homework block the calendar puts first every day, say) keeps that place
 * whatever its class time: locked-first cards before everything, locked-last
 * after everything, each in Canvas's own order.
 *
 * A meeting is matched to a course by its title, the same way the Class
 * Schedule picker does (courseCalendar.matchScore: "AP Bio P1" names "AP
 * Biology - P1"); when it names two courses equally well, both get its time.
 *
 * Pure: no DOM, no chrome.*, so the tests run it in Node. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.classOrder) return;

  var LOOKAHEAD_DAYS = 14;
  var MATCH_AT = 0.66;   // courseCalendar.matches()

  function C() { return CGP.courseCalendar; }

  function minutes(clock) {
    var m = /^(\d{2}):(\d{2})$/.exec(String(clock || ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : Infinity;
  }

  /** The day whose classes set the order: today, or the next day with any
   * class on it (within LOOKAHEAD_DAYS) when today has none. */
  function scheduleDay(occ, tz, nowMs) {
    var cal = C();
    var today = cal.today(tz, nowMs);
    if (cal.dayView(occ, today, tz).classes.length) return today;
    return cal.nextClassDay(occ, today, tz, 1, LOOKAHEAD_DAYS) || today;
  }

  /* The courses a meeting's title names best (score >= MATCH_AT), or none. */
  function courseMatcher(courses) {
    var memo = Object.create(null);
    return function (title) {
      var key = String(title || '');
      if (key in memo) return memo[key];
      var best = 0, hits = [];
      courses.forEach(function (c) {
        var score = C().matchScore(key, c.names || []);
        if (score < MATCH_AT || score < best) return;
        if (score > best) { best = score; hits = []; }
        hits.push(c.id);
      });
      memo[key] = hits;
      return hits;
    };
  }

  /**
   * occ      - the stored class meetings (the calendar record's `occ`)
   * courses  - [{id, names: [name, nickname, course code, ...]}] in Canvas's order
   * opts.tz  - the zone the day and times are read in (the teacher's Canvas zone)
   * opts.now - ms; Date.now() if omitted
   * opts.pins - {id: 'first' | 'last'} for cards locked in place
   *
   * Returns {
   *   day:    'YYYY-MM-DD' whose classes set the order,
   *   today:  'YYYY-MM-DD',
   *   order:  course ids, first class first,
   *   slots:  {id: {date, start, end, title, offset}} for each course the
   *           calendar names (offset: days after `day`; 0 = meets that day)
   * }
   */
  function plan(occ, courses, opts) {
    opts = opts || {};
    var cal = C();
    var tz = opts.tz;
    var now = opts.now === undefined ? Date.now() : opts.now;
    var list = (courses || []).filter(function (c) { return c && c.id !== undefined && c.id !== null; })
      .map(function (c) { return { id: String(c.id), names: (c.names || []).filter(Boolean) }; });
    var meetings = Array.isArray(occ) ? occ : [];
    var today = cal.today(tz, now);
    var day = scheduleDay(meetings, tz, now);
    var slots = Object.create(null);
    var found = 0;
    if (meetings.length && list.length) {
      var namesOf = courseMatcher(list);
      for (var i = 0; i <= LOOKAHEAD_DAYS && found < list.length; i++) {
        var date = cal.addDays(day, i);
        // Sorted by start time, so the first meeting seen is the day's earliest.
        cal.dayView(meetings, date, tz).classes.forEach(function (m) {
          if (!m.start) return;
          namesOf(m.title).forEach(function (id) {
            if (slots[id]) return;
            slots[id] = { date: date, start: m.start, end: m.end || null, title: m.title, offset: i };
            found++;
          });
        });
      }
    }
    var position = Object.create(null);
    list.forEach(function (c, i) { position[c.id] = i; });
    var pins = opts.pins || {};
    // -1: locked first, 0: meets that day, 1: meets another day,
    // 2: the calendar never names it, 3: locked last.
    function group(id) {
      if (pins[id] === 'first') return -1;
      if (pins[id] === 'last') return 3;
      var slot = slots[id];
      if (!slot) return 2;
      return slot.offset === 0 ? 0 : 1;
    }
    var order = list.map(function (c) { return c.id; }).sort(function (a, b) {
      var ga = group(a), gb = group(b);
      if (ga !== gb) return ga - gb;
      var sa = slots[a], sb = slots[b];
      if (sa && sb && ga >= 0 && ga <= 2) {
        if (sa.offset !== sb.offset) return sa.offset - sb.offset;
        var ma = minutes(sa.start), mb = minutes(sb.start);
        if (ma !== mb) return ma - mb;
      }
      return position[a] - position[b];   // Canvas's own order breaks ties
    });
    return { day: day, today: today, order: order, slots: slots };
  }

  CGP.classOrder = {
    plan: plan,
    scheduleDay: scheduleDay,
    LOOKAHEAD_DAYS: LOOKAHEAD_DAYS
  };
})();
