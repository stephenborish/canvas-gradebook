/* Gradebook+ - shared utilities, settings and diagnostics.
 * Loaded first in every content-script entry. Nothing here touches the DOM or the
 * chrome.* APIs at load time, so the pure logic can also be loaded inside a Node
 * vm for unit tests. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.util) return;

  /* The version comes from manifest.json, its one source: nothing else
   * needs changing when it is bumped. '' where there is no extension
   * (unit tests); reading the manifest is synchronous and safe at load. */
  CGP.VERSION = (function () {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest) {
        return String(chrome.runtime.getManifest().version || '');
      }
    } catch (e) { /* extension context gone */ }
    return '';
  })();

  /* Default letter-grade scale: the lowest rounded percentage (to 0.1) that
   * earns each letter. The last entry is the floor and always has min 0. */
  CGP.DEFAULT_GRADING_SCALE = [
    { letter: 'A+', min: 96.5 }, { letter: 'A', min: 92.5 }, { letter: 'A\u2013', min: 89.5 },
    { letter: 'B+', min: 86.5 }, { letter: 'B', min: 82.5 }, { letter: 'B\u2013', min: 79.5 },
    { letter: 'C+', min: 76.5 }, { letter: 'C', min: 72.5 }, { letter: 'C\u2013', min: 69.5 },
    { letter: 'D', min: 64.5 }, { letter: 'F', min: 0 }
  ];

  /* The named colours a teacher can pick for a Total threshold: the cell's
   * tint and the strip on its leading edge. A threshold can also use any
   * custom colour as "#rrggbb" (see highlightSwatch). */
  CGP.HIGHLIGHT_PALETTE = [
    { id: 'redorange', label: 'Red-orange', bg: '#fdd9cd', edge: '#e0531f' },
    { id: 'red', label: 'Red', bg: '#fde2df', edge: '#d1453b' },
    { id: 'orange', label: 'Orange', bg: '#fde8d4', edge: '#dd7a1f' },
    { id: 'gold', label: 'Golden yellow', bg: '#fcecb0', edge: '#c99a06' },
    { id: 'yellow', label: 'Yellow', bg: '#fdf5c9', edge: '#e0b800' },
    { id: 'green', label: 'Green', bg: '#dcf3e5', edge: '#1f9254' },
    { id: 'blue', label: 'Blue', bg: '#dcebf8', edge: '#0374b5' },
    { id: 'purple', label: 'Purple', bg: '#ebe2f6', edge: '#6b3fa0' },
    { id: 'gray', label: 'Gray', bg: '#e9ecef', edge: '#6b7780' }
  ];
  CGP.HIGHLIGHT_COLORS = CGP.HIGHLIGHT_PALETTE.map(function (c) { return c.id; });

  /* The icons a teacher can pick for a Total threshold, drawn beside the
   * Total in the threshold's colour. Inline SVG rather than emoji, so they
   * look the same in every browser and OS. "currentColor" is the threshold
   * colour; the white parts are the cut-outs (the "!", the pupil). */
  CGP.TOTAL_ICONS = [
    { id: 'alert', label: 'Alert', svg: '<circle cx="10" cy="10" r="9" fill="currentColor"/><path fill="#fff" d="M8.85 4.6h2.3l-.45 7.1H9.3zM10 13.3a1.4 1.4 0 1 1 0 2.8 1.4 1.4 0 0 1 0-2.8z"/>' },
    { id: 'warning', label: 'Warning', svg: '<path fill="currentColor" d="M10 1.3c.5 0 1 .3 1.3.8l7.9 14c.5.9-.1 2-1.2 2H2c-1.1 0-1.7-1.1-1.2-2L8.7 2.1c.3-.5.8-.8 1.3-.8z"/><path fill="#fff" d="M8.95 6.4h2.1l-.35 5.9H9.3zM10 13.7a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5z"/>' },
    { id: 'eye', label: 'Eye', svg: '<path fill="currentColor" d="M10 3.8C5.4 3.8 1.9 6.9.6 10c1.3 3.1 4.8 6.2 9.4 6.2s8.1-3.1 9.4-6.2c-1.3-3.1-4.8-6.2-9.4-6.2z"/><circle cx="10" cy="10" r="3.7" fill="#fff"/><circle cx="10" cy="10" r="2" fill="currentColor"/>' },
    { id: 'megaphone', label: 'Megaphone', svg: '<path fill="currentColor" d="M14.6 2.6 6.8 6.2H3.4A1.6 1.6 0 0 0 1.8 7.8v3.6c0 .9.7 1.6 1.6 1.6h.5l1.3 4.2c.2.5.6.8 1.1.8h1.5c.7 0 1.1-.6.9-1.2L7.4 13l7.2 3.6c.6.3 1.3-.1 1.3-.8V3.4c0-.7-.7-1.1-1.3-.8z"/><path fill="currentColor" d="M17.5 7a.9.9 0 0 1 1.2.3 4 4 0 0 1 0 4.6.9.9 0 1 1-1.5-1 2.2 2.2 0 0 0 0-2.6.9.9 0 0 1 .3-1.3z"/>' },
    { id: 'flag', label: 'Flag', svg: '<path fill="currentColor" d="M4 1.8a1 1 0 0 1 1 1V3h10.3c.8 0 1.2.9.7 1.5l-2.6 3.3 2.6 3.3c.5.6.1 1.5-.7 1.5H5v5.6a1 1 0 1 1-2 0V2.8a1 1 0 0 1 1-1z"/>' },
    { id: 'arrow', label: 'Arrow', svg: '<path fill="currentColor" d="M2 8.6h9V4.5c0-.8 1-1.2 1.6-.7l6 5.5c.4.4.4 1 0 1.4l-6 5.5c-.6.5-1.6.1-1.6-.7v-4.1H2a1 1 0 0 1-1-1V9.6a1 1 0 0 1 1-1z"/>' }
  ];
  CGP.totalIcon = function (id) {
    for (var i = 0; i < CGP.TOTAL_ICONS.length; i++) if (CGP.TOTAL_ICONS[i].id === id) return CGP.TOTAL_ICONS[i];
    return null;
  };
  /* The whole <svg> for an icon id, or '' when there is no such icon. */
  CGP.totalIconSvg = function (id, size) {
    var ic = CGP.totalIcon(id);
    var n = size || 16;
    return ic ? '<svg viewBox="0 0 20 20" width="' + n + '" height="' + n + '" aria-hidden="true" focusable="false">' + ic.svg + '</svg>' : '';
  };
  var HEX_RE = /^#[0-9a-f]{6}$/;

  /* { bg, edge, label } for a threshold colour: a named one from the palette,
   * or a custom "#rrggbb" - its strip in that colour, its tint the colour
   * mixed 75% toward white so the grade on it stays readable. */
  CGP.highlightSwatch = function (color) {
    var c = String(color || '').toLowerCase();
    for (var i = 0; i < CGP.HIGHLIGHT_PALETTE.length; i++) {
      if (CGP.HIGHLIGHT_PALETTE[i].id === c) return CGP.HIGHLIGHT_PALETTE[i];
    }
    if (!HEX_RE.test(c)) return null;
    var mix = function (at) {
      var v = parseInt(c.slice(at, at + 2), 16);
      return ('0' + Math.round(v + (255 - v) * 0.75).toString(16)).slice(-2);
    };
    return { id: c, label: 'Custom', bg: '#' + mix(1) + mix(3) + mix(5), edge: c };
  };

  /* Total thresholds ({ below: 72.5, color: 'redorange', icon: 'alert' }: a
   * Total that rounds to under 72.5 - 72.4 or less - gets that icon, in that
   * colour): usable rules only, lowest threshold first, one rule per
   * threshold. A rule saved before icons existed gets one: the lowest
   * threshold the alert, the others the warning triangle. null when not a
   * list at all. */
  CGP.sanitizeHighlights = function (list) {
    if (!Array.isArray(list)) return null;
    var seen = Object.create(null);
    return list.map(function (r) {
      var below = Number(r && r.below);
      var color = String((r && r.color) || '').toLowerCase().trim();
      var icon = String((r && r.icon) || '').toLowerCase().trim();
      return { below: isFinite(below) ? Math.max(0, Math.min(1000, Math.round(below * 10) / 10)) : NaN, color: color, icon: icon };
    }).filter(function (r) {
      if (!isFinite(r.below) || !CGP.highlightSwatch(r.color) || seen[r.below]) return false;
      seen[r.below] = true;
      return true;
    }).sort(function (a, b) { return a.below - b.below; }).slice(0, 8).map(function (r, i) {
      if (!CGP.totalIcon(r.icon)) r.icon = i === 0 ? 'alert' : 'warning';
      return r;
    });
  };

  /* A letter grade's minus as a dash: "B-" (or "B\u2212") reads as "B\u2013",
   * because a plain hyphen is easy to miss at a glance. */
  CGP.dashLetter = function (letter) {
    return letter === null || letter === undefined ? letter : String(letter).replace(/[-\u2212]$/, '\u2013');
  };

  CGP.DEFAULTS = {
    // layout
    narrowColumns: true,
    assignmentColumnWidth: 124,
    studentColumnWidth: 190,
    hideCanvasUtilityControls: true,
    maximizeHeight: true,
    frozenTotal: true,
    gradingScale: CGP.DEFAULT_GRADING_SCALE,
    // The Total column: shown rounded to 0.1, its letter grade on hover, and
    // flagged with an icon when it falls below a teacher's threshold.
    roundTotals: true,
    totalHighlights: true,
    // 70% or below a red alert, 70.1-77% a yellow flag.
    totalHighlightRules: [{ below: 70.1, color: 'red', icon: 'alert' }, { below: 77.1, color: 'yellow', icon: 'flag' }],
    centerAssignmentColumns: true,
    showAssignmentDueDate: true,
    hideTestStudent: true,
    // Canvas's own "View Options" checkboxes (Gradebook Settings -> View
    // Options), mirrored here so a teacher sets them once in this extension's
    // options page instead of per-course in Canvas's own settings tray. Kept
    // OFF (syncViewOptionsToCanvas) by default: applying them means driving
    // Canvas's real settings tray the same way a click would, which is only
    // worth doing when a teacher has actually opted in.
    syncViewOptionsToCanvas: false,
    gbShowNotes: false,
    gbShowUnpublishedAssignments: false,
    gbSplitStudentNames: false,
    gbHideAssignmentGroupTotals: true,
    gbHideTotalColumn: false,
    gbViewHiddenGradesIndicator: true,
    gbEnableStatusIcons: false,
    // indicators
    commentIndicator: true,
    showCommentCount: true,
    resubmissionIndicator: true,
    hiddenGradeIndicator: true,
    submissionIndicator: true,
    commentPopover: true,
    // reading
    gradeFontSize: 16,
    // input
    enableM: true,
    enableE: true,
    enableL: true,
    // A grade that earns credit, typed or pasted over a Missing somebody
    // APPLIED, hands the status back to Canvas (late_policy_status null), so
    // Canvas marks the work Late only if it really was submitted late. Off
    // means grades never touch a status at all, exactly like Canvas itself.
    liftMissingOnGrade: true,
    // Changes saved in SpeedGrader (or another gradebook tab) reach this
    // gradebook, and this gradebook's reach an open SpeedGrader, without a
    // reload; the gradebook also re-reads its visible columns when its tab
    // comes back into view.
    liveSync: true,
    spreadsheetNavigation: true,
    bulkPaste: true,
    multiCellSelection: true,
    doubleClickOpensTray: true,
    // Grade Detail Tray: Status options in one row of pills, and the comment
    // box's Cancel / Submit above a shorter editor (tray-layout.js).
    trayLayout: true,
    postGradesButton: true,
    hideGradeCellArrow: true,
    rowHoverHighlight: true,
    bulkConfirmThreshold: 25,
    // extras
    courseSwitcher: true,
    studentSearch: true,
    // Canvas's dashboard (dashboard/dashboard.js): a Find a student box at
    // the top, and - with a class calendar connected (courseCalendarUrl) -
    // the course cards in the order the day's classes meet (off until the
    // teacher turns it on: Class Schedule tab). Without a calendar the cards
    // are left exactly as Canvas draws them.
    dashboardStudentSearch: true,
    dashboardClassOrder: false,
    // A Today panel at the top of the dashboard: the day's classes from the
    // connected calendar, each a link to its course (off until turned on).
    dashboardSchedule: false,
    // Cards that keep their place whatever the calendar says (a study hall,
    // a homework block): [{origin, courseId, at: 'first'|'last', name}],
    // set from the card's own clock/lock button on the dashboard.
    dashboardPins: [],
    // Clicking a student's name opens their overview (missing and late work,
    // averages, trend, Canvas activity) instead of Canvas's context card.
    studentInsights: true,
    speedgraderDrafts: true,
    speedgraderStickySubmit: true,
    // SpeedGrader's comment box laid out like the Grade Detail Tray's: all
    // formatting buttons on show, an editor that grows with its text, and
    // the attach / media / speech / Submit row as one tidy bar
    // (speedgrader/comment-layout.js).
    speedgraderTidyComments: true,
    // DocViewer (the annotation tools over a submitted file): Free Draw and
    // Point annotations start in red (speedgrader/annotation-color.js).
    annotationDefaultRed: true,
    // DocViewer: Fit page / Fit width beside its zoom (for files whose pages
    // it will not zoom out far enough), a bigger comment box that Ctrl/Cmd+
    // Enter saves, and C for the Point (comment) tool
    // (speedgrader/docviewer-tools.js, speedgrader/doc-zoom.js).
    docViewerTools: true,
    // Class schedule beside Canvas's Assign To date and time boxes, read from
    // the teacher's own calendar (a Google Calendar's iCal address, or any
    // .ics feed): pick a class on a day and its start (or end) time - and the
    // day - go into the boxes (core/course-calendar.js,
    // assignments/course-schedule.js). The feed itself is fetched by the
    // service worker and kept in chrome.storage.local, never synced.
    courseScheduleEnabled: true,
    courseCalendarUrl: '',
    // Which of a class's times a click on it puts in: 'start' or 'end'.
    courseScheduleTime: 'start',
    // "Not now" on the calendar setup (options page, or the Assign To
    // picker's first-time card): Canvas's date boxes are left as they are
    // until a calendar is connected.
    courseScheduleSetupDismissed: false,
    snippets: [
      { trigger: 'evidence', text: 'Good claim - now tie it back to the evidence in your data so the reasoning is complete.' },
      { trigger: 'units', text: 'Check your units and significant figures; the value is right but the label is missing.' },
      { trigger: 'nice', text: 'Nicely done. Your reasoning here is clear and well supported.' }
    ],
    prefetchAllAssignments: true,
    // Copy to other classes: a button beside an item's Edit, in the course
    // home sidebar and on the Modules page, for courses linked as classes
    // (sections) of the same course
    // (sectionGroups: [{origin, courseIds}], edited from that button).
    sectionCopy: true,
    // On a new item's own page, point out that it is not in the linked
    // sections yet.
    sectionCopyNudge: true,
    sectionGroups: [],
    // Make groups, on the People page (groups/group-builder.js): a button
    // beside Canvas's "+ Group Set" that makes a whole group set at once.
    groupBuilder: true,
    // Its last choices, and the name formats the teacher saved
    // (formats: up to 12, each a template like "Lab {A}" or a list of names).
    groupPrefs: { format: 'Group {n}', formats: [], by: 'count', count: 6, size: 4, mode: 'random' },
    // Copy Roster's layout choices (Student Name column menu).
    // emailStudents / emailGuardians: whose addresses "Copy emails" copies.
    rosterPrefs: { nameFormat: 'first-last', email: true, header: true, sortBy: 'last', separator: 'comma', emailStudents: true, emailGuardians: false, guardianNames: false, guardianEmails: false, view: 'emails' },
    // Also keep these settings in the teacher's own Canvas account, so they
    // reach every computer where the teacher opens Canvas even when Chrome
    // sync is off (core/settings-mirror.js).
    settingsInCanvas: true,
    // Snow on the Canvas page when it is really snowing around Philadelphia,
    // autumn leaves and Christmas lights in season (core/hidden-gems.js).
    hiddenGems: true,
    diagnostics: false
  };

  var util = (CGP.util = {});

  util.sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  util.debounce = function (fn, wait) {
    var t = null, lastArgs = null;
    return function () {
      lastArgs = Array.prototype.slice.call(arguments);
      if (t) clearTimeout(t);
      t = setTimeout(function () { t = null; fn.apply(null, lastArgs); }, wait);
    };
  };

  /* Coalesces many triggers into one animation-frame callback. All painting goes
   * through this so MutationObserver bursts cannot become a render loop. */
  util.rafBatch = function (fn, label) {
    var scheduled = false;
    return function () {
      if (scheduled) return;
      scheduled = true;
      var run = function () {
        scheduled = false;
        try { fn(); } catch (e) { CGP.diag.error((label || 'paint') + '.failed', { message: String(e && e.message) }); }
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run); else setTimeout(run, 16);
    };
  };

  /* Promise pool: bounds concurrent Canvas requests. */
  /* Is `win` the window `root` or a frame anywhere inside it? Cross-origin
   * frames can be walked (window.frames) though not read. */
  util.isFrameWithin = function (win, root, maxDepth) {
    var limit = maxDepth || 5;
    function walk(w, depth) {
      if (depth > limit) return false;
      for (var i = 0; i < w.frames.length; i++) {
        var f = w.frames[i];
        if (f === win) return true;
        try { if (walk(f, depth + 1)) return true; } catch (e) { /* ignore */ }
      }
      return false;
    }
    if (!win || !root) return false;
    try { return root === win || walk(root, 0); } catch (e) { return false; }
  };

  /* At most `limit` tasks at once; the rest wait their turn.
   *
   * gate(task, { priority: 'high' | 'low' }): high-priority tasks (what the
   * teacher is looking at right now) jump the queue, and may use up to
   * opts.reserve extra slots so they never wait for a long background read
   * to finish; low-priority ones (prefetching) run only when nothing else is
   * waiting. Without a priority, tasks run in order as before. */
  util.pool = function (limit, opts) {
    var reserve = (opts && opts.reserve) || 0;
    var active = 0;
    var queues = { high: [], normal: [], low: [] };
    function take() {
      if (queues.high.length && active < limit + reserve) return queues.high.shift();
      if (active >= limit) return null;
      return queues.normal.shift() || queues.low.shift() || null;
    }
    function next() {
      var job;
      while ((job = take())) run(job);
    }
    function run(job) {
      active++;
      Promise.resolve().then(job.task).then(
        function (v) { active--; job.res(v); next(); },
        function (e) { active--; job.rej(e); next(); }
      );
    }
    return function (task, o) {
      var q = queues[(o && o.priority) || 'normal'] || queues.normal;
      return new Promise(function (res, rej) { q.push({ task: task, res: res, rej: rej }); next(); });
    };
  };

  util.chunk = function (arr, n) {
    var out = [];
    for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  };

  util.clampNum = function (v, lo, hi, fallback) {
    var n = Number(v);
    if (!isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  };

  util.escapeHtml = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };

  util.cookie = function (name, cookieString) {
    var src = typeof cookieString === 'string' ? cookieString
      : (typeof document !== 'undefined' ? document.cookie : '');
    var re = new RegExp('(?:^|;\\s*)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '=([^;]*)');
    var m = re.exec(src || '');
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
  };

  util.courseIdFromPath = function (pathname) {
    var m = /\/courses\/(\d+)/.exec(String(pathname || ''));
    return m ? m[1] : null;
  };

  util.fmtPercent = function (score) {
    if (score === null || score === undefined || score === '') return '\u2014';
    var n = Number(score);
    if (!isFinite(n)) return '\u2014';
    return (Math.round(n * 10) / 10) + '%';
  };

  util.fmtDateTime = function (iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    } catch (e) { return d.toISOString().slice(0, 16).replace('T', ' '); }
  };

  /** One short line for an assignment header: "Due Sep 12, 11:59 PM", "Multiple
   * due dates" for differentiated assignments, or "No due date". */
  util.fmtDueDate = function (iso, hasMultipleDueDates) {
    if (hasMultipleDueDates) return 'Multiple due dates';
    if (!iso) return 'No due date';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try {
      return 'Due ' + d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    } catch (e) { return 'Due ' + d.toISOString().slice(0, 16).replace('T', ' '); }
  };

  /* A Canvas session timing out mid-page is a real, recurring edge case - a
   * teacher grading for a while, or coming back to a tab left open overnight
   * - and every write or read after that happened to fail with whatever
   * generic "(Canvas 401)" message that call site already had, which reads
   * as "something is broken here" rather than "log back in and this all
   * works again". One helper, used at the handful of places a failure is
   * actually shown to the teacher, so that specific, fixable case always
   * gets a specific, actionable message instead of guessing why Canvas said
   * no this time.
   * opts.fallback - the generic lead-in for a plain failure ("Couldn't save
   * this grade"); opts.action - what going wrong stopped ("saved", "posted"),
   * folded into the specific messages below where it reads naturally. */
  util.describeApiError = function (err, opts) {
    opts = opts || {};
    // Canvas answered, but not with anything that says what happened (see
    // canvas-api.js unusableAnswer): not a refusal, so never worded as one.
    if (err && err.unconfirmed === true && err.malformed === true) {
      return String(err.message || 'Canvas\u2019s answer couldn\u2019t be read, so this couldn\u2019t be confirmed.') +
        (err.signIn ? ' Canvas showed its sign-in page, so you may be signed out.' : '');
    }
    if (util.isPermissionDeniedError(err)) {
      return 'Canvas says you don\u2019t have permission to change this' +
        ' (the grading period may be closed, the course may have ended, or your role may not allow it).';
    }
    if (err && err.status === 401) {
      return 'Your Canvas session has expired. Reload the page, sign back in, and try again.';
    }
    if (err && err.network === true) {
      return 'Couldn\u2019t reach Canvas. Check your internet connection and try again.';
    }
    var throttled403 = err && err.status === 403 &&
      /rate limit/i.test(String(err.snippet || '') + ' ' + String(err.canvasMessage || ''));
    if (err && (err.status === 429 || throttled403)) {
      var secs = err.retryAfterMs ? Math.ceil(err.retryAfterMs / 1000) : 0;
      return 'Canvas is busy and asked Gradebook+ to slow down. ' +
        (secs > 1 ? 'Wait about ' + secs + ' seconds and try again.' : 'Wait a moment and try again.');
    }
    var base = opts.fallback || 'Canvas rejected this request';
    if (err && err.status) return base + ' (Canvas error ' + err.status + ').';
    if (err && err.message) return base + ': ' + err.message + '.';
    return base + '.';
  };

  /* The write may or may not have reached Canvas: the connection dropped, a
   * 5xx came back, or a 2xx carried something other than the record
   * (canvas-api.js marks those err.unconfirmed). Only a re-read can say what
   * happened. A refusal (any other 4xx, or a throttle) is not this: Canvas
   * said no before acting. */
  util.isUnconfirmedError = function (err) {
    return !!(err && (err.unconfirmed === true || err.network === true ||
      (err.status >= 500 && err.status < 600)));
  };

  /** True for the one error shape every other check above already handles by
   * name - kept separate so a call site that only needs the yes/no (to skip
   * a retry, say, rather than to build a message) does not have to repeat the
   * status check inline. */
  util.isSessionExpiredError = function (err) {
    return !!(err && err.status === 401 && !util.isPermissionDeniedError(err));
  };

  /* Canvas uses 401 for "not allowed" as well as "not logged in"; its body
   * says which ("unauthorized" vs "unauthenticated"). A plain 403 that is
   * not throttling is a refusal too. */
  util.isPermissionDeniedError = function (err) {
    if (!err) return false;
    if (err.status === 401) {
      return err.canvasStatus === 'unauthorized' || /not authorized/i.test(String(err.canvasMessage || ''));
    }
    if (err.status === 403) return !/rate limit/i.test(String(err.snippet || '') + ' ' + String(err.canvasMessage || ''));
    return false;
  };

  /* ---------------------------------------------------------------- settings */

  // Snippets are stored one per chrome.storage.sync item (see
  // CGP.settingsStorage below), so they are bounded by sync's per-item quota
  // (QUOTA_BYTES_PER_ITEM, 8192 bytes, key included) one at a time, and by
  // its whole-extension quota (QUOTA_BYTES, 102400) all together - with room
  // left for every other setting, which share one item of their own.
  var MAX_SNIPPETS = 100;
  var MAX_SNIPPET_TEXT = 2000;
  var MAX_SNIPPET_ITEM_BYTES = 8000;
  // Leaves ~14KB of sync's 100KB for every other setting and the item keys.
  var MAX_SNIPPET_BYTES = 86000;
  // A calendar feed's address (Google's secret ones run ~150 characters).
  var MAX_CALENDAR_URL = 2000;

  /** "8:55", "08:55" -> "08:55"; anything that is not a 24-hour time -> null. */
  function normalizeClock(v) {
    var m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(String(v == null ? '' : v));
    if (!m) return null;
    var h = Number(m[1]), min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return (h < 10 ? '0' : '') + h + ':' + m[2];
  }

  /** UTF-8 byte length - what chrome.storage.sync's quotas actually count. */
  util.byteLength = function (str) {
    var s = String(str == null ? '' : str);
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(s).length;
    return unescape(encodeURIComponent(s)).length;
  };

  var SNIPPET_PREFIX = 'cgp.snippet.';

  /** The sync key a snippet is stored under: one per trigger, lower-cased,
   * since triggers are matched case-insensitively. */
  function snippetKey(trigger) {
    return SNIPPET_PREFIX + String(trigger || '').toLowerCase();
  }

  /** What one snippet's sync item costs against the quotas (key + JSON). */
  function snippetItemBytes(s) {
    return util.byteLength(snippetKey(s.trigger) + JSON.stringify({ trigger: s.trigger, text: s.text, pos: 999 }));
  }

  function sanitizeSettings(raw) {
    var out = {};
    var d = CGP.DEFAULTS;
    var src = raw && typeof raw === 'object' ? raw : {};
    Object.keys(d).forEach(function (k) {
      var v = src[k];
      if (v === undefined) { out[k] = d[k]; return; }
      if (typeof d[k] === 'boolean') { out[k] = !!v; return; }
      if (typeof d[k] === 'number') {
        if (k === 'assignmentColumnWidth') out[k] = Math.round(util.clampNum(v, 70, 260, d[k]));
        else if (k === 'studentColumnWidth') out[k] = Math.round(util.clampNum(v, 120, 400, d[k]));
        else if (k === 'bulkConfirmThreshold') out[k] = Math.round(util.clampNum(v, 1, 2000, d[k]));
        else if (k === 'gradeFontSize') out[k] = Math.round(util.clampNum(v, 11, 24, d[k]));
        else out[k] = util.clampNum(v, -1e9, 1e9, d[k]);
        return;
      }
      if (k === 'gradingScale') {
        // Unusable values fall back to the default scale rather than leaving
        // the Total hover without any letter grade.
        var rows = Array.isArray(v) ? v.map(function (r) {
          return { letter: CGP.dashLetter(String((r && r.letter) || '').trim().slice(0, 6)), min: Number(r && r.min) };
        }).filter(function (r) { return r.letter && isFinite(r.min); }).slice(0, 20) : [];
        if (!rows.length) { out[k] = d[k]; return; }
        rows.forEach(function (r) { r.min = Math.max(0, Math.min(1000, Math.round(r.min * 10) / 10)); });
        rows.sort(function (a, b) { return b.min - a.min; });
        rows[rows.length - 1].min = 0;   // every score maps to some letter
        out[k] = rows;
        return;
      }
      if (k === 'totalHighlightRules') {
        // An empty list is a real choice (no thresholds); junk is not.
        var rules = CGP.sanitizeHighlights(v);
        out[k] = rules || d[k];
        return;
      }
      if (k === 'courseCalendarUrl') {
        // Only an address that could be a feed: an https/webcal link or a
        // bare Google calendar ID. Anything else is no calendar at all.
        var url = typeof v === 'string' ? v.trim() : '';
        out[k] = url.length <= MAX_CALENDAR_URL && (/^(https?|webcals?):\/\/\S+$/i.test(url) || /^[^\s\/:@]+@[^\s\/:@]+\.[a-z]{2,}$/i.test(url)) ? url : '';
        return;
      }
      if (k === 'courseScheduleTime') {
        out[k] = v === 'end' ? 'end' : 'start';
        return;
      }
      if (k === 'dashboardPins') {
        out[k] = cleanDashboardPins(v);
        return;
      }
      if (k === 'sectionGroups') {
        out[k] = cleanSectionGroups(v);
        return;
      }
      if (k === 'groupPrefs') {
        out[k] = cleanGroupPrefs(v, d[k]);
        return;
      }
      if (k === 'rosterPrefs') {
        var rp = {};
        var given = v && typeof v === 'object' ? v : {};
        var choices = { nameFormat: ['first-last', 'last-first', 'split', 'comma-line'], sortBy: ['last', 'first'], separator: ['comma', 'semicolon', 'newline'], view: ['emails', 'table'] };
        Object.keys(d[k]).forEach(function (f) {
          var dv = d[k][f];
          var gv = given[f];
          if (typeof dv === 'boolean') rp[f] = typeof gv === 'boolean' ? gv : dv;
          else rp[f] = choices[f] && choices[f].indexOf(gv) >= 0 ? gv : dv;
        });
        out[k] = rp;
        return;
      }
      if (k === 'snippets') {
        // Unlike every other field above, an unusable stored value here used
        // to be silently coerced to an EMPTY array rather than falling back
        // to the real defaults - so a corrupted or legacy-schema snippets
        // value (null, an object, a string) wiped the whole library,
        // built-in defaults included, on the very next load, and the next
        // save from the options page baked that loss in for good.
        if (!Array.isArray(v)) { out[k] = d[k]; return; }
        // Each snippet is its own sync item (see CGP.settingsStorage), and
        // a write past sync's quota fails as a whole, so the limits are
        // enforced here rather than left to Chrome. Triggers are matched
        // case-insensitively (core/snippets.js), so only the first of any
        // repeat is kept: it is the only one expansion could ever reach.
        var seenTrigger = Object.create(null);
        var list = v.map(function (s) {
          return {
            trigger: String((s && s.trigger) || '').trim().replace(/^\//, '').replace(/[^\w-]/g, '').slice(0, 32),
            text: String((s && s.text) || '').slice(0, MAX_SNIPPET_TEXT)
          };
        }).filter(function (s) {
          var t = s.trigger.toLowerCase();
          if (!s.trigger || !s.text || seenTrigger[t]) return false;
          seenTrigger[t] = true;
          return true;
        }).slice(0, MAX_SNIPPETS);
        // The quotas are in UTF-8 BYTES, not characters: accented letters
        // take 2, emoji 4. A snippet too big for one item is cut to fit, and
        // snippets past the overall budget are dropped from the end, rather
        // than letting the whole save be refused.
        list.forEach(function (s) {
          while (s.text && snippetItemBytes(s) > MAX_SNIPPET_ITEM_BYTES) s.text = s.text.slice(0, -50);
        });
        var total = list.reduce(function (t, s) { return t + snippetItemBytes(s); }, 0);
        while (list.length && total > MAX_SNIPPET_BYTES) total -= snippetItemBytes(list.pop());
        out[k] = list;
        return;
      }
      out[k] = v;
    });
    return out;
  }
  CGP.sanitizeSettings = sanitizeSettings;

  /* Linked sections: groups of courses (on one Canvas) that are the same
   * course taught to different sections - course ids, plus their names for
   * the options page. A course is in at most one group, and a group of
   * fewer than two courses is no group. Newest group first. The list is one
   * sync item (8KB per item): past the budget, the oldest groups lose their
   * names first, then the oldest groups go. */
  var MAX_SECTION_GROUPS = 30;
  var MAX_SECTION_GROUP_COURSES = 12;
  var MAX_SECTION_GROUP_BYTES = 6500;

  function cleanSectionGroups(v) {
    if (!Array.isArray(v)) return [];
    var seen = Object.create(null);
    var out = [];
    v.forEach(function (g) {
      if (!g || typeof g !== 'object') return;
      var origin = String(g.origin || '').trim().toLowerCase().replace(/\/+$/, '');
      if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(origin)) return;
      var ids = [];
      (Array.isArray(g.courseIds) ? g.courseIds : []).forEach(function (id) {
        var s = String(id == null ? '' : id).trim();
        if (!/^\d+$/.test(s) || seen[origin + '|' + s]) return;
        if (ids.length >= MAX_SECTION_GROUP_COURSES) return;
        seen[origin + '|' + s] = true;
        ids.push(s);
      });
      if (ids.length < 2 || out.length >= MAX_SECTION_GROUPS) return;
      // Course names, only so the options page can say what is linked.
      var names = {};
      var given = g.names && typeof g.names === 'object' ? g.names : {};
      ids.forEach(function (id) { if (given[id]) names[id] = String(given[id]).slice(0, 80); });
      out.push({ origin: origin, courseIds: ids, names: names });
    });
    var size = function () { return util.byteLength(JSON.stringify(out)); };
    for (var i = out.length - 1; i >= 0 && size() > MAX_SECTION_GROUP_BYTES; i--) out[i].names = {};
    while (out.length && size() > MAX_SECTION_GROUP_BYTES) out.pop();
    return out;
  }
  CGP.cleanSectionGroups = cleanSectionGroups;

  /* Dashboard cards locked first or last (dashboard/dashboard.js): one
   * entry per course on one Canvas, the latest choice winning. */
  var MAX_DASHBOARD_PINS = 60;

  function cleanDashboardPins(v) {
    if (!Array.isArray(v)) return [];
    var seen = Object.create(null);
    var out = [];
    v.forEach(function (p) {
      if (!p || typeof p !== 'object') return;
      var origin = String(p.origin || '').trim().toLowerCase().replace(/\/+$/, '');
      if (!/^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(origin)) return;
      var id = String(p.courseId == null ? '' : p.courseId).trim();
      if (!/^\d+$/.test(id) || (p.at !== 'first' && p.at !== 'last')) return;
      if (seen[origin + '|' + id] || out.length >= MAX_DASHBOARD_PINS) return;
      seen[origin + '|' + id] = true;
      var pin = { origin: origin, courseId: id, at: p.at };
      if (p.name) pin.name = String(p.name).replace(/\s+/g, ' ').trim().slice(0, 60);
      out.push(pin);
    });
    return out;
  }
  CGP.cleanDashboardPins = cleanDashboardPins;

  /* Make groups' remembered choices. A saved format is a name template
   * ("Lab {A}") or a list of names; at most MAX_GROUP_FORMATS, no repeats. */
  var MAX_GROUP_FORMATS = 12;
  var MAX_GROUP_FORMAT = 400;

  function cleanGroupPrefs(v, defaults) {
    var d = defaults || CGP.DEFAULTS.groupPrefs;
    var g = v && typeof v === 'object' ? v : {};
    var formats = [];
    (Array.isArray(g.formats) ? g.formats : []).forEach(function (f) {
      var s = String(f == null ? '' : f).trim().slice(0, MAX_GROUP_FORMAT);
      if (s && formats.indexOf(s) < 0 && formats.length < MAX_GROUP_FORMATS) formats.push(s);
    });
    var num = function (x, lo, hi, dv) {
      var n = Math.floor(Number(x));
      return isFinite(n) && n >= lo && n <= hi ? n : dv;
    };
    return {
      format: typeof g.format === 'string' && g.format.trim() ? g.format.trim().slice(0, MAX_GROUP_FORMAT) : d.format,
      formats: formats,
      by: g.by === 'size' ? 'size' : 'count',
      count: num(g.count, 1, 100, d.count),
      size: num(g.size, 1, 50, d.size),
      mode: ['random', 'manual', 'signup'].indexOf(g.mode) >= 0 ? g.mode : d.mode
    };
  }
  CGP.cleanGroupPrefs = cleanGroupPrefs;
  CGP.SETTINGS_LIMITS = {
    MAX_SNIPPETS: MAX_SNIPPETS, MAX_SNIPPET_TEXT: MAX_SNIPPET_TEXT, MAX_SNIPPET_BYTES: MAX_SNIPPET_BYTES,
    MAX_SNIPPET_ITEM_BYTES: MAX_SNIPPET_ITEM_BYTES,
    MAX_CALENDAR_URL: MAX_CALENDAR_URL,
    MAX_SECTION_GROUPS: MAX_SECTION_GROUPS, MAX_SECTION_GROUP_COURSES: MAX_SECTION_GROUP_COURSES,
    MAX_GROUP_FORMATS: MAX_GROUP_FORMATS
  };
  CGP.normalizeClock = normalizeClock;

  /* How settings are laid out in chrome.storage.sync, which is what carries
   * them between every computer signed in to the same Chrome profile.
   *
   *  - 'cgp.setting.<name>': one item per setting (snippets aside).
   *  - 'cgp.snippet.<trigger>': one item per snippet, {trigger, text, pos},
   *    pos being its place in the list.
   *  - 'cgp.snippetStore': 'keys' once the snippets live in those items.
   *
   * Sync settles a conflict per item, last write wins. Everything used to be
   * one item ('cgp.settings'), rewritten whole on every save, so a save from
   * any computer that had not yet received the latest settings (an options
   * page opened before sync caught up, or left open, or a laptop offline)
   * put its stale values back everywhere, and the 8KB item limit capped the
   * snippets at 15 short ones. Now a save writes only what the teacher
   * changed in that form, each setting and snippet on its own (plan()
   * below), so changes made on two computers to different settings, or
   * different snippets, both survive.
   *
   * 'cgp.settings' from older versions is still read, for any setting with
   * no item of its own, and for the snippets until 'cgp.snippetStore' is
   * set. The first save moves everything in it to its own item and removes
   * it. A computer that has never stored anything and changed nothing
   * writes nothing, so it never puts the built-in defaults over settings a
   * teacher saved elsewhere. Pure apart from read()/write(): unit tested. */
  var LEGACY_KEY = 'cgp.settings';
  var SETTING_PREFIX = 'cgp.setting.';
  var SNIPPET_STORE_KEY = 'cgp.snippetStore';

  /** JSON with object keys in sorted order: the same value always gives the
   * same text, whatever order its keys were stored in (Canvas's database
   * hands objects back with their keys reordered). */
  function stableStringify(v) {
    if (v === undefined) return 'undefined';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(function (x) { return x === undefined ? 'null' : stableStringify(x); }).join(',') + ']';
    return '{' + Object.keys(v).sort().filter(function (k) { return v[k] !== undefined; }).map(function (k) {
      return JSON.stringify(k) + ':' + stableStringify(v[k]);
    }).join(',') + '}';
  }
  util.stableStringify = stableStringify;

  /** FNV-1a of a value's stable JSON. */
  util.valueHash = function (v) {
    var str = stableStringify(v);
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  };

  function sameJson(a, b) { return stableStringify(a) === stableStringify(b); }

  /* When each settings item last changed, kept in chrome.storage.sync
   * alongside the items - so whichever way a change travels (Chrome sync, or
   * the copy in the teacher's Canvas account, core/settings-mirror.js) its
   * real time travels with it - packed into a few items, because Chrome
   * sync allows only 512 items in all: 'cgp.tm.s' for the settings, and
   * 'cgp.tm.0'..'cgp.tm.7' for the snippets (by a hash of the key). Each
   * holds {<item key without "cgp.">: "<time base 36>|<hash>[|<flags>]"},
   * hash "-" for an item removed (a tombstone, so a computer that still has
   * it does not bring it back; kept for 90 days).
   * Times are on Canvas's clock. Flags: "u" - timed by this computer's own
   * clock before it learned how far off that is (settled on its first
   * Canvas visit); "d" - a built-in default written out, not anybody's
   * change, which gives way to everything. 0 is a value stored before times
   * were kept. */
  var TIMES_PREFIX = 'cgp.tm.';
  var TIME_SHARDS = 8;
  var TOMBSTONE_DAYS = 90;

  function shortKey(itemKey) { return String(itemKey).replace(/^cgp\./, ''); }

  CGP.settingsTimes = {
    PREFIX: TIMES_PREFIX,
    isTimesKey: function (k) { return String(k).indexOf(TIMES_PREFIX) === 0; },
    shardOf: function (itemKey) {
      if (String(itemKey).indexOf(SNIPPET_PREFIX) !== 0) return TIMES_PREFIX + 's';
      return TIMES_PREFIX + (parseInt(util.valueHash(String(itemKey)), 16) % TIME_SHARDS);
    },
    // "<time>|<hash or ->|<flags>|<computer id>": the id says which
    // computer's own clock a "u" time was taken by - the only one that can
    // put it on Canvas's clock.
    encode: function (rec) {
      var s = Math.max(0, Math.round(Number(rec.a) || 0)).toString(36) + '|' + (rec.d ? '-' : String(rec.h || ''));
      var f = (rec.u ? 'u' : '') + (rec.def ? 'd' : '');
      if (!f) return s;
      return s + '|' + f + (rec.u && typeof rec.u === 'string' ? '|' + rec.u.replace(/[^0-9a-z]/g, '') : '');
    },
    decode: function (v) {
      var m = /^([0-9a-z]+)\|([^|]*)(?:\|([a-z]*)(?:\|([0-9a-z]*))?)?$/.exec(String(v == null ? '' : v));
      if (!m) return null;
      var a = parseInt(m[1], 36);
      if (!isFinite(a)) return null;
      var rec = m[2] === '-' ? { a: a, d: true } : { a: a, h: m[2] };
      if (m[3] && m[3].indexOf('u') >= 0) rec.u = m[4] || true;
      if (m[3] && m[3].indexOf('d') >= 0) rec.def = true;
      return rec;
    },
    /** Every item's time: {item key: rec}. */
    readAll: function (all) {
      var out = {};
      var self = this;
      Object.keys(all || {}).forEach(function (k) {
        if (!self.isTimesKey(k) || !all[k] || typeof all[k] !== 'object') return;
        Object.keys(all[k]).forEach(function (sk) {
          var rec = self.decode(all[k][sk]);
          if (rec) out['cgp.' + sk] = rec;
        });
      });
      return out;
    },
    /** The shard items to write for these changes ({item key: rec, or
     * null to forget it}), on top of what `all` holds; tombstones older
     * than 90 days (on Canvas's clock `now`) are dropped as it goes. */
    shardWrites: function (all, changes, now) {
      var self = this;
      var touched = {};
      Object.keys(changes || {}).forEach(function (k) { touched[self.shardOf(k)] = 1; });
      var out = {};
      Object.keys(touched).forEach(function (shard) {
        var cur = Object.assign({}, (all && all[shard] && typeof all[shard] === 'object') ? all[shard] : {});
        Object.keys(changes).forEach(function (k) {
          if (self.shardOf(k) !== shard) return;
          if (changes[k] === null) delete cur[shortKey(k)];
          else cur[shortKey(k)] = self.encode(changes[k]);
        });
        Object.keys(cur).forEach(function (sk) {
          var rec = self.decode(cur[sk]);
          if (rec && rec.d && !rec.u && now - rec.a > TOMBSTONE_DAYS * 86400000) delete cur[sk];
        });
        // Chrome sync's per-item limit: past it, the oldest tombstones go
        // first (a removal that old has long reached every computer).
        var tombs = Object.keys(cur).filter(function (sk) { var r = self.decode(cur[sk]); return r && r.d; })
          .sort(function (x, y) { return self.decode(cur[x]).a - self.decode(cur[y]).a; });
        while (tombs.length && util.byteLength(shard + JSON.stringify(cur)) > 7000) delete cur[tombs.shift()];
        out[shard] = cur;
      });
      return out;
    }
  };

  // The teacher's order for the snippets, as its own item, so moving one
  // snippet changes only this - never another computer's edit to a
  // snippet's text. (Each snippet's pos stays for older versions.)
  var SNIPPET_ORDER_KEY = 'cgp.snippetOrder';

  function storedSnippetItems(all) {
    var items = [];
    Object.keys(all || {}).forEach(function (k) {
      if (k.indexOf(SNIPPET_PREFIX) !== 0) return;
      var v = all[k];
      if (v && typeof v === 'object') items.push({ key: k, trigger: v.trigger, text: v.text, pos: Number(v.pos) });
    });
    items.sort(function (a, b) {
      var pa = isFinite(a.pos) ? a.pos : 1e9, pb = isFinite(b.pos) ? b.pos : 1e9;
      return (pa - pb) || String(a.trigger).localeCompare(String(b.trigger));
    });
    return items;
  }

  function legacyOf(all) {
    var v = all && all[LEGACY_KEY];
    return v && typeof v === 'object' ? v : null;
  }

  /** Every stored item -> the raw settings object sanitizeSettings expects. */
  function assemble(all) {
    all = all || {};
    var raw = Object.assign({}, legacyOf(all) || {});
    Object.keys(all).forEach(function (k) {
      if (k.indexOf(SETTING_PREFIX) === 0) raw[k.slice(SETTING_PREFIX.length)] = all[k];
    });
    if (all[SNIPPET_STORE_KEY] === 'keys') {
      var items = storedSnippetItems(all);
      var order = Array.isArray(all[SNIPPET_ORDER_KEY]) ? all[SNIPPET_ORDER_KEY].map(function (t) { return String(t).toLowerCase(); }) : null;
      if (order) {
        var at = function (it) { var i = order.indexOf(String(it.trigger).toLowerCase()); return i < 0 ? 1e6 : i; };
        items = items.map(function (it, i) { return { it: it, i: i }; }).sort(function (x, y) {
          return (at(x.it) - at(y.it)) || (x.i - y.i);
        }).map(function (x) { return x.it; });
      }
      raw.snippets = items.map(function (it) { return { trigger: it.trigger, text: it.text }; });
    }
    return raw;
  }

  /* The writes that turn `all` (everything stored right now) into what the
   * teacher meant: the settings and snippets that differ between `base`
   * (what their form started from, or null to replace everything) and
   * `next` (what it holds now), and nothing else. Returns
   * {set: {key: value}, remove: [key], problem: string|null}; a problem
   * means nothing may be written. */
  function plan(all, base, next) {
    all = all || {};
    // stamps: why each item is written - 'edit' (the teacher changed it, or
    // replaced everything) or 'keep' (a default written out, a move, a
    // place shifted by another snippet's removal: no change of the
    // teacher's, so the item keeps the time it had, or 0);
    // removed: items the teacher removed.
    var out = { set: {}, remove: [], problem: null, stamps: {}, removed: [] };
    var legacy = legacyOf(all);
    var migrated = all[SNIPPET_STORE_KEY] === 'keys';

    Object.keys(CGP.DEFAULTS).forEach(function (k) {
      if (k === 'snippets') return;
      var key = SETTING_PREFIX + k;
      var value, stamp;
      if (!base || !sameJson(base[k], next[k])) { value = next[k]; stamp = 'edit'; }
      else if (Object.prototype.hasOwnProperty.call(all, key)) return;      // untouched, already its own item
      else if (legacy && legacy[k] !== undefined) { value = sanitizeSettings(assemble(all))[k]; stamp = 'keep'; }   // moved out of cgp.settings
      else return;                                                         // never stored: the default stays implicit
      if (!sameJson(all[key], value)) out.set[key] = value;
      // Replacing everything (Restore defaults, Import) is a change to every
      // setting, even one that already had this value: it must win over a
      // different value elsewhere.
      if (out.set[key] !== undefined || (!base && stamp === 'edit')) out.stamps[key] = stamp;
    });

    var snippetsChanged = !base || !sameJson(base.snippets, next.snippets);
    var legacySnippets = !migrated && legacy && Array.isArray(legacy.snippets);
    if (snippetsChanged || legacySnippets) {
      // The snippets as stored now (the built-in ones when none ever were,
      // since that is what every computer shows), keyed by lower-cased trigger.
      var current = {};
      var currentList = migrated
        ? storedSnippetItems(all)
        : sanitizeSettings(assemble(all)).snippets.map(function (s, i) { return { trigger: s.trigger, text: s.text, pos: i }; });
      currentList.forEach(function (it) { current[String(it.trigger).toLowerCase()] = { trigger: it.trigger, text: it.text, pos: it.pos }; });
      if (snippetsChanged) {
        var mine = {};
        (next.snippets || []).forEach(function (s, i) { mine[s.trigger.toLowerCase()] = { trigger: s.trigger, text: s.text, pos: i }; });
        var before = {};
        if (base) (base.snippets || []).forEach(function (s, i) { before[s.trigger.toLowerCase()] = { trigger: s.trigger, text: s.text, pos: i }; });
        // Removed in this form: removed. Added or edited (text, case or
        // place): written. Untouched: whatever is stored stays.
        Object.keys(before).forEach(function (t) { if (!mine[t]) delete current[t]; });
        Object.keys(mine).forEach(function (t) { if (!base || !sameJson(before[t], mine[t])) current[t] = mine[t]; });
        // A form that started from nothing stored (base null) replaces it all.
        if (!base) Object.keys(current).forEach(function (t) { if (!mine[t]) delete current[t]; });
      }
      // Snippets saved on another computer meanwhile count too: the merged
      // library must still fit, or the save is refused rather than leaving
      // items stored that every reader then quietly drops.
      var triggers = Object.keys(current);
      var bytes = triggers.reduce(function (t, k) { return t + snippetItemBytes(current[k]); }, 0);
      if (triggers.length > MAX_SNIPPETS || bytes > MAX_SNIPPET_BYTES) {
        out.problem = 'With the snippets saved on your other computers, that makes ' + triggers.length +
          ' snippets (' + Math.ceil(bytes / 1024) + ' KB), more than Chrome sync can hold (at most ' + MAX_SNIPPETS +
          ' snippets and ' + Math.floor(MAX_SNIPPET_BYTES / 1024) + ' KB in all). Delete some snippets, then save again.';
        out.set = {};
        return out;
      }
      // The teacher's own snippet changes: new, retitled or rewritten - and
      // moved, but only when they really reordered them (a removal or an
      // addition shifts every later snippet's place without that being a
      // change to those snippets).
      var editedSnip = {};
      if (snippetsChanged) {
        var common = function (list, other) { return list.filter(function (t) { return other[t]; }); };
        var orderBefore = common((base ? base.snippets : []).map(function (x) { return x.trigger.toLowerCase(); }), mine);
        var orderNow = common((next.snippets || []).map(function (x) { return x.trigger.toLowerCase(); }), before);
        var reordered = orderBefore.join('\n') !== orderNow.join('\n');
        Object.keys(mine).forEach(function (t) {
          var b = before[t], m = mine[t];
          if (!base || !b || b.trigger !== m.trigger || b.text !== m.text) editedSnip[t] = 1;
        });
        // The order is its own item, written whenever it differs from the
        // stored one - a change of the teacher's, unless it is just the
        // built-in snippets' order written out by a computer that never had
        // any stored (that gives way to a real order elsewhere).
        var order = (next.snippets || []).map(function (x) { return x.trigger.toLowerCase(); });
        if (!sameJson(all[SNIPPET_ORDER_KEY], order) || !base) {
          if (!sameJson(all[SNIPPET_ORDER_KEY], order)) out.set[SNIPPET_ORDER_KEY] = order;
          out.stamps[SNIPPET_ORDER_KEY] = (reordered || !base || migrated || legacySnippets) ? 'edit' : 'default';
        }
      }
      triggers.forEach(function (t) {
        var key = snippetKey(t);
        var changed = !sameJson(all[key], current[t]);
        if (changed) out.set[key] = current[t];
        // A snippet written only because it was a built-in default (or moved
        // out of the old single item) is no change of the teacher's.
        if (changed || (!base && editedSnip[t])) {
          out.stamps[key] = editedSnip[t] ? 'edit' : (!migrated && !legacySnippets ? 'default' : 'keep');
        }
      });
      Object.keys(all).forEach(function (k) {
        if (k.indexOf(SNIPPET_PREFIX) === 0 && !current[k.slice(SNIPPET_PREFIX.length)]) { out.remove.push(k); out.removed.push(k); }
      });
      // The teacher removed one that was never stored here (a built-in
      // default): still a removal, so another computer's copy goes too.
      if (snippetsChanged) {
        Object.keys(before).forEach(function (t) {
          if (!mine[t] && out.removed.indexOf(snippetKey(t)) < 0) out.removed.push(snippetKey(t));
        });
      }
      if (!migrated) { out.set[SNIPPET_STORE_KEY] = 'keys'; out.stamps[SNIPPET_STORE_KEY] = 'keep'; }
    }
    // Everything in the old single item now has an item of its own.
    if (legacy) out.remove.push(LEGACY_KEY);
    return out;
  }

  function isSettingsKey(k) {
    k = String(k);
    return k === LEGACY_KEY || k === SNIPPET_STORE_KEY || k === SNIPPET_ORDER_KEY || k.indexOf(SETTING_PREFIX) === 0 || k.indexOf(SNIPPET_PREFIX) === 0;
  }

  CGP.settingsStorage = {
    LEGACY_KEY: LEGACY_KEY,
    SETTING_PREFIX: SETTING_PREFIX,
    SNIPPET_PREFIX: SNIPPET_PREFIX,
    SNIPPET_ORDER_KEY: SNIPPET_ORDER_KEY,
    snippetKey: snippetKey,
    snippetItemBytes: snippetItemBytes,
    assemble: assemble,
    plan: plan,
    isSettingsKey: isSettingsKey,
    /** Everything stored, as one sanitized settings object, plus the raw items. */
    read: function () {
      return chrome.storage.sync.get(null).then(function (all) {
        all = all || {};
        return { all: all, values: sanitizeSettings(assemble(all)) };
      });
    },
    /* Write what changed between base and next on top of what is stored
     * now. Resolves with the settings as stored afterwards; rejects, having
     * written nothing, when the result would not fit. */
    write: function (base, next) {
      var self = this;
      var offset = (chrome.storage.local && chrome.storage.local.get)
        ? chrome.storage.local.get(['cgp.clockOffset', 'cgp.deviceId']).then(function (r) {
          deviceId = (r && r['cgp.deviceId']) || null;
          return r && r['cgp.clockOffset'] !== undefined && isFinite(Number(r['cgp.clockOffset'])) ? Number(r['cgp.clockOffset']) : null;
        }, function () { return null; })
        : Promise.resolve(null);
      var deviceId = null;
      return Promise.all([chrome.storage.sync.get(null), offset]).then(function (got) {
        var all = got[0];
        var p = plan(all || {}, base, next);
        if (p.problem) throw new Error(p.problem);
        // Each written item's time goes in the same write as the item. A
        // computer that has never been to Canvas does not know how far off
        // its clock is yet: its times say so ("u") and are settled there.
        var known = got[1] !== null;
        var now = Date.now() + (got[1] || 0);
        var T = CGP.settingsTimes;
        var times = T.readAll(all || {});
        var changes = {};
        Object.keys(p.stamps).forEach(function (k) {
          var v = Object.prototype.hasOwnProperty.call(p.set, k) ? p.set[k] : (all || {})[k];
          var had = times[k];
          var st = p.stamps[k];
          if (st === 'edit') changes[k] = { a: now, h: util.valueHash(v), u: known ? false : (deviceId || true) };
          else if (st === 'default') changes[k] = { a: 0, h: util.valueHash(v), def: true };
          else changes[k] = had && !had.d ? { a: had.a, h: util.valueHash(v), u: had.u, def: had.def } : { a: 0, h: util.valueHash(v) };
        });
        p.removed.forEach(function (k) { changes[k] = { a: now, d: true, u: known ? false : (deviceId || true) }; });
        Object.assign(p.set, T.shardWrites(all || {}, changes, now));
        // Set before remove: the two never share a key, and a refused set
        // must not leave the old values already deleted.
        var work = Promise.resolve();
        if (Object.keys(p.set).length) work = work.then(function () { return chrome.storage.sync.set(p.set); });
        if (p.remove.length) work = work.then(function () { return chrome.storage.sync.remove(p.remove); });
        return work.then(function () { return self.read(); }).then(function (r) { return r.values; });
      });
    }
  };

  CGP.settings = {
    values: sanitizeSettings({}),
    _cbs: [],
    STORAGE_KEY: LEGACY_KEY,
    load: function () {
      var self = this;
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.sync) {
        return Promise.resolve(self.values);
      }
      return CGP.settingsStorage.read().then(function (r) {
        self.values = r.values;
        self._heard = r.values;
        CGP.diag.enabled = !!self.values.diagnostics;
        if (chrome.storage.onChanged && !self._bound) {
          self._bound = true;
          chrome.storage.onChanged.addListener(function (changes, area) {
            if (area !== 'sync' || !Object.keys(changes).some(isSettingsKey)) return;
            // A change can span several items (a snippet and the settings
            // object, say), so the whole set is read back rather than patched.
            CGP.settingsStorage.read().then(function (fresh) {
              // Listeners also get the values from before, so one can skip
              // work a change cannot affect (changedKeys).
              var before = self._heard || self.values;
              self.values = fresh.values;
              self._heard = fresh.values;
              CGP.diag.enabled = !!self.values.diagnostics;
              self._cbs.forEach(function (cb) { try { cb(self.values, before); } catch (e) { /* ignore */ } });
            }, function () { /* keep what we have */ });
          });
        }
        return self.values;
      }, function () { return self.values; });
    },
    save: function (patch) {
      var self = this;
      var prior = this.values;
      var next = sanitizeSettings(Object.assign({}, this.values, patch || {}));
      this.values = next;
      if (typeof chrome === 'undefined' || !chrome.storage) return Promise.resolve(next);
      // After the extension is updated or reloaded, a tab opened before
      // still runs this (orphaned) copy, and every chrome.* call throws
      // "Extension context invalidated" synchronously. A save must never
      // throw out of its caller - a panel that saves a choice and then
      // redraws would stop redrawing - so that becomes a rejection too.
      var written;
      try {
        if (chrome.runtime && !chrome.runtime.id) throw new Error('Extension context invalidated.');
        written = CGP.settingsStorage.write(prior, next);
      } catch (e) {
        written = Promise.reject(e);
      }
      return written.then(function (stored) {
        self.values = stored;
        return stored;
      }, function (err) {
        // The in-memory value was already optimistically updated above; a
        // rejected write (quota exceeded, a sync conflict) must not leave
        // this tab believing the change took when nothing was actually
        // persisted. Rolled back so this tab matches what is really saved.
        self.values = prior;
        CGP.diag.error('settings.saveFailed', { message: String(err && err.message) });
        throw err;
      });
    },
    onChange: function (cb) { this._cbs.push(cb); },
    /* The top-level settings that differ between two values objects (an
     * onChange listener's two arguments). */
    changedKeys: function (next, prev) {
      if (!prev || !next) return Object.keys(next || prev || {});
      var keys = Object.keys(Object.assign({}, prev, next));
      return keys.filter(function (k) { return JSON.stringify(next[k]) !== JSON.stringify(prev[k]); });
    }
  };

  /* ------------------------------------------------------------ diagnostics */

  var flushTimer = null;
  CGP.diag = {
    enabled: false,
    counters: Object.create(null),
    facts: Object.create(null),
    events: [],
    maxEvents: 160,
    bump: function (k, n) { this.counters[k] = (this.counters[k] || 0) + (n === undefined ? 1 : n); this._flushSoon(); },
    set: function (k, v) { this.facts[k] = v; this._flushSoon(); },
    /* A page-load milestone: ms since the page started loading, recorded the
     * first time only, as fact "load.<k>" - so a snapshot shows where a slow
     * gradebook load spent its time. */
    mark: function (k) {
      var key = 'load.' + k;
      if (this.facts[key] !== undefined) return;
      var ms = 0;
      try { ms = Math.round(performance.now()); } catch (e) { ms = 0; }
      this.set(key, ms);
    },
    log: function (k, data) { this._push('info', k, data); },
    warn: function (k, data) { this._push('warn', k, data); },
    error: function (k, data) { this.counters.errors = (this.counters.errors || 0) + 1; this._push('error', k, data); },
    _push: function (level, k, data) {
      this.events.push({ t: Date.now(), level: level, k: k, data: data === undefined ? null : data });
      if (this.events.length > this.maxEvents) this.events.shift();
      // Printed with console.log whatever the level: Chrome lists every
      // console.warn / console.error from an extension on its Errors page,
      // which made routine notes look like crashes (and showed their data
      // as "[object Object]"). The level is in the line; the Diagnostics
      // tab is where the log is read.
      if (this.enabled && typeof console !== 'undefined') {
        var shown = '';
        if (data !== undefined && data !== null) {
          try { shown = JSON.stringify(data); } catch (e) { shown = String(data); }
        }
        try { console.log('[Gradebook+] ' + level.toUpperCase() + ' ' + k + (shown ? ' ' + shown : '')); } catch (e) { /* ignore */ }
      }
      this._flushSoon();
    },
    snapshot: function () {
      var page = '';
      try { page = typeof location !== 'undefined' ? location.origin + location.pathname : ''; } catch (e) { page = ''; }
      return {
        version: CGP.VERSION, at: Date.now(), page: page,
        counters: Object.assign({}, this.counters),
        facts: Object.assign({}, this.facts),
        events: this.events.slice(-90)
      };
    },
    _flushSoon: function () {
      var self = this;
      if (!self.enabled) return;
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
      if (flushTimer) return;
      flushTimer = setTimeout(function () {
        flushTimer = null;
        try { chrome.storage.local.set({ 'cgp.diag': self.snapshot() }); } catch (e) { /* ignore */ }
      }, 1500);
    }
  };
})();
