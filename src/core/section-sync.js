/* Gradebook+ - pure logic for copying course content to a teacher's
 * other sections (parallel courses that are not cross-listed).
 *
 * The copy itself is Canvas's own: a selective course copy
 * (POST /api/v1/courses/:dest/content_migrations, course_copy_importer), the
 * same request Canvas's "Copy To..." tray sends. That is what carries rubrics,
 * linked files, quiz questions and module contents across, and what makes a
 * second copy of the same item update the first instead of duplicating it
 * (Canvas matches on a migration_id derived from the SOURCE item). Everything
 * Canvas's copy cannot do per section - dates, a note for one section only,
 * which module it lands in - is applied to the copy afterwards.
 *
 * This file holds the decisions, not the I/O: which request to send, which
 * destination object Canvas says is the copy, what dates each section gets,
 * how a section note is written into and read back out of the HTML, and
 * whether a section's copy still matches what was copied there. No DOM, no
 * chrome.*, so it is unit tested under node. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.sectionSync) return;

  /* ---------------------------------------------------------------- types */

  /* select: the content_migrations select[] key Canvas's own Copy To sends.
   * map: the key asset_id_mapping reports the copy under.
   * dates: the base ("everyone") date fields, in the order shown.
   * datesVia: 'details' = PUT .../date_details (Canvas's Assign To tray),
   *           'topic'   = PUT discussion_topics/:id (announcements),
   *           'module'  = PUT modules/:id module[unlock_at].
   * body: where the instructions live, for the section note.
   * insert: insert_into_module_type, or null when the type is never placed. */
  var TYPES = {
    assignment: {
      label: 'Assignment', plural: 'Assignments', select: 'assignments', map: 'assignments',
      api: 'assignments', dates: ['due_at', 'unlock_at', 'lock_at'], datesVia: 'details',
      body: { field: 'description', param: 'assignment', key: 'description' }, insert: 'assignments',
      graded: true, path: 'assignments'
    },
    quiz: {
      label: 'Quiz', plural: 'Quizzes', select: 'quizzes', map: 'quizzes',
      api: 'quizzes', dates: ['due_at', 'unlock_at', 'lock_at'], datesVia: 'details',
      body: { field: 'description', param: 'quiz', key: 'description' }, insert: 'quizzes',
      graded: true, path: 'quizzes'
    },
    discussion: {
      label: 'Discussion', plural: 'Discussions', select: 'discussion_topics', map: 'discussion_topics',
      api: 'discussion_topics', dates: ['due_at', 'unlock_at', 'lock_at'], datesVia: 'details',
      body: { field: 'message', param: null, key: 'message' }, insert: 'discussion_topics',
      graded: false, path: 'discussion_topics'
    },
    announcement: {
      label: 'Announcement', plural: 'Announcements', select: 'announcements', map: 'announcements',
      api: 'discussion_topics', dates: ['delayed_post_at', 'lock_at'], datesVia: 'topic',
      body: { field: 'message', param: null, key: 'message' }, insert: null,
      graded: false, path: 'discussion_topics'
    },
    page: {
      label: 'Page', plural: 'Pages', select: 'pages', map: 'pages',
      api: 'pages', dates: ['unlock_at', 'lock_at'], datesVia: 'details',
      body: { field: 'body', param: 'wiki_page', key: 'body' }, insert: 'pages',
      graded: false, path: 'pages'
    },
    module: {
      label: 'Module', plural: 'Modules', select: 'modules', map: 'modules',
      api: 'modules', dates: ['unlock_at'], datesVia: 'module',
      body: null, insert: null, graded: false, path: 'modules'
    }
  };

  /* In a destination's dates: "leave this one as that class has it". Used
   * for a date the editor could not read, so it was never shown, and is
   * therefore never overwritten unless the teacher types a new one. */
  var KEEP_DATE = 'keep';

  var DATE_LABELS = {
    due_at: 'Due', unlock_at: 'Available from', lock_at: 'Until', delayed_post_at: 'Post at'
  };

  /** The base date fields one item actually has. An ungraded discussion has
   * no due date (Canvas refuses due_at for it); a graded one does. */
  function dateFields(item) {
    var t = TYPES[item && item.type];
    if (!t || item.noDates) return [];
    if (item.type === 'discussion' && !item.graded) return ['unlock_at', 'lock_at'];
    return t.dates.slice();
  }

  /* -------------------------------------------------------- linked groups */

  /* A group is the set of courses that are "the same course" for this
   * teacher. Stored as a setting (CGP.DEFAULTS.sectionGroups), one entry per
   * group: {origin, courseIds}. A course belongs to at most one group. */
  function cleanGroups(v) { return CGP.cleanSectionGroups(v); }

  function normOrigin(o) { return String(o || '').trim().toLowerCase().replace(/\/+$/, ''); }

  function groupFor(groups, origin, courseId) {
    var o = normOrigin(origin), id = String(courseId);
    var list = Array.isArray(groups) ? groups : [];
    for (var i = 0; i < list.length; i++) {
      if (normOrigin(list[i].origin) === o && (list[i].courseIds || []).map(String).indexOf(id) >= 0) return list[i];
    }
    return null;
  }

  /** The other courses linked with courseId (never courseId itself). */
  function siblings(groups, origin, courseId) {
    var g = groupFor(groups, origin, courseId);
    if (!g) return [];
    return g.courseIds.map(String).filter(function (id) { return id !== String(courseId); });
  }

  /** Groups after making `courseIds` (which include the current course) one
   * group: each of them leaves whatever group it was in, and a group left
   * with fewer than two courses goes away. Fewer than two ids unlinks. The
   * new group goes first: it is the last one a full list would give up. */
  function setGroup(groups, origin, courseIds, names) {
    var o = normOrigin(origin);
    var ids = [];
    (courseIds || []).forEach(function (id) {
      var s = String(id);
      if (/^\d+$/.test(s) && ids.indexOf(s) < 0) ids.push(s);
    });
    var out = (Array.isArray(groups) ? groups : []).map(function (g) {
      if (normOrigin(g.origin) !== o) return g;
      return { origin: g.origin, names: g.names, courseIds: (g.courseIds || []).map(String).filter(function (id) { return ids.indexOf(id) < 0; }) };
    }).filter(function (g) { return g.courseIds.length >= 2; });
    if (ids.length >= 2) out.unshift({ origin: o, courseIds: ids, names: names || {} });
    return cleanGroups(out);
  }

  /* Words that tell parallel sections apart rather than name the course:
   * "AP Chemistry - Period 2", "AP Chemistry (P4)" and "AP Chemistry Sec. 7B"
   * are the same course. A bare number is kept - "Algebra 1" and "Algebra 2"
   * are not - unless it trails a dash at the end. */
  var SECTION_TAG = /\b(period|per|pd|p|section|sect|sec|s|block|blk|b|hour|hr|h|class|cohort|group|grp)\.?\s*\d+[a-z]?\b/g;
  var SECTION_WORD = /\b(period|section|block|hour|cohort)\b/g;

  function baseName(name) {
    return String(name || '').toLowerCase()
      .replace(/[()\[\]]/g, ' ')
      .replace(SECTION_TAG, ' ')
      .replace(SECTION_WORD, ' ')
      // "Biology - 3" ends in a section; "Algebra 2" is a different course.
      .replace(/\s[-\u2013\u2014,:|/]\s*\d+[a-z]?\s*$/, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim().replace(/\s+/g, ' ');
  }

  /** Courses that look like other sections of `current`: the same name once
   * period / section / block numbers are taken out, in the same term. Only a
   * suggestion - the teacher ticks the boxes. */
  function suggestSiblings(courses, current) {
    if (!current) return [];
    var base = baseName(current.name);
    var term = current.term && current.term.name ? current.term.name : '';
    if (!base) return [];
    return (courses || []).filter(function (c) {
      if (!c || String(c.id) === String(current.id)) return false;
      var t = c.term && c.term.name ? c.term.name : '';
      return t === term && baseName(c.name) === base;
    }).map(function (c) { return String(c.id); });
  }

  /* ------------------------------------------------------------- requests */

  /** The content_migrations body for copying one item into `dest`.
   * opts.module {id, position}: place the copy in that destination module
   * (Canvas's own insert_into_module; position is 1-based, null = end).
   * opts.assignmentGroupId: a destination assignment group for a NEW copy -
   * without it Canvas puts a first copy in "Imported Assignments". */
  function copyRequest(srcCourseId, item, opts) {
    opts = opts || {};
    var t = TYPES[item.type];
    if (!t) throw new Error('Unknown item type: ' + item.type);
    var select = {};
    select[t.select] = [String(item.id)];
    var settings = { source_course_id: String(srcCourseId) };
    if (opts.module && opts.module.id && t.insert) {
      settings.insert_into_module_id = String(opts.module.id);
      // Always sent with the id: without a type Canvas inserts every item the
      // copy brought along, files referenced from the description included.
      settings.insert_into_module_type = t.insert;
      if (opts.module.position) settings.insert_into_module_position = Number(opts.module.position);
    }
    if (opts.assignmentGroupId) settings.move_to_assignment_group_id = String(opts.assignmentGroupId);
    return { migration_type: 'course_copy_importer', select: select, settings: settings };
  }

  /** One course copy for several items at once (into one destination): the
   * same request with more ids under each select key. Used for items that
   * need no per-item placement (an existing copy being updated, or a first
   * copy with no module to go into), so a sync of twenty items into a class
   * is one Canvas job there, not twenty queued behind each other.
   * opts.assignmentGroupId applies to every assignment in it, so only first
   * copies that all belong in that group may share one. */
  function copyRequestMany(srcCourseId, items, opts) {
    opts = opts || {};
    var select = {};
    (items || []).forEach(function (item) {
      var t = TYPES[item && item.type];
      if (!t) throw new Error('Unknown item type: ' + (item && item.type));
      var list = select[t.select] = select[t.select] || [];
      if (list.indexOf(String(item.id)) < 0) list.push(String(item.id));
    });
    var settings = { source_course_id: String(srcCourseId) };
    if (opts.assignmentGroupId) settings.move_to_assignment_group_id = String(opts.assignmentGroupId);
    return { migration_type: 'course_copy_importer', select: select, settings: settings };
  }

  /* Tasks for one destination, grouped into the course copies that carry
   * them: a first copy placed in a module is a copy of its own (Canvas's
   * insert_into_module applies to the whole copy); first copies headed for
   * the same assignment group share one; everything else - updates of
   * existing copies, first copies with nowhere particular to go - shares
   * one. 'keep' tasks copy nothing and are left out. Returns
   * [{key, tasks, assignmentGroupId, module}] in a stable order: the
   * shared batch first, then groups, then module placements. */
  function batchTasks(tasks) {
    var out = [];
    var byKey = {};
    (tasks || []).forEach(function (task) {
      if (!task || task.mode === 'keep') return;
      var key, group = null, module = null;
      if (task.module && task.module.id && TYPES[task.item.type] && TYPES[task.item.type].insert) {
        key = 'm:' + out.length + ':' + task.item.type + ':' + task.item.id;
        module = task.module;
      } else if (task.assignmentGroupId) {
        key = 'g:' + task.assignmentGroupId;
        group = String(task.assignmentGroupId);
      } else key = 'plain';
      if (!byKey[key]) { byKey[key] = { key: key, tasks: [], assignmentGroupId: group, module: module }; out.push(byKey[key]); }
      byKey[key].tasks.push(task);
    });
    var rank = function (b) { return b.key === 'plain' ? 0 : (b.key.charAt(0) === 'g' ? 1 : 2); };
    return out.map(function (b, i) { return { b: b, i: i }; })
      .sort(function (x, y) { return (rank(x.b) - rank(y.b)) || (x.i - y.i); })
      .map(function (x) { return x.b; });
  }

  /** Canvas's own state names for a migration (lib/api/v1/content_migration.rb). */
  function migrationState(m) {
    var s = String((m && m.workflow_state) || '');
    if (s === 'completed' || s === 'imported') return 'completed';
    if (s === 'failed' || s === 'pre_process_error') return 'failed';
    if (s === 'waiting_for_select') return 'stuck';
    return 'running';
  }

  /** The newest completed course copy from srcCourseId among a destination's
   * migrations (Canvas lists them newest first). Its asset_id_mapping covers
   * EVERY object in the destination copied from that source, not just what
   * that one migration brought. */
  function latestCopyFrom(migrations, srcCourseId) {
    var list = (migrations || []).filter(function (m) {
      return m && m.migration_type === 'course_copy_importer' && migrationState(m) === 'completed' &&
        m.settings && String(m.settings.source_course_id) === String(srcCourseId);
    });
    list.sort(function (a, b) { return Number(b.id) - Number(a.id); });
    return list[0] || null;
  }

  /** Destination id of the copy of (type, srcId), or null. asset_id_mapping
   * also holds migration_id -> {source, destination} objects under the same
   * key; only the plain "srcId": "destId" strings are read here. */
  function destIdFor(mapping, type, srcId) {
    var t = TYPES[type];
    if (!t || !mapping) return null;
    var box = mapping[t.map];
    if (!box || typeof box !== 'object') return null;
    var v = box[String(srcId)];
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    return null;
  }

  /** The reverse: which source item a destination object is the copy of. */
  function srcIdFor(mapping, type, destId) {
    var t = TYPES[type];
    if (!t || !mapping) return null;
    var box = mapping[t.map];
    if (!box || typeof box !== 'object') return null;
    var keys = Object.keys(box);
    for (var i = 0; i < keys.length; i++) {
      var v = box[keys[i]];
      if ((typeof v === 'string' || typeof v === 'number') && String(v) === String(destId)) return keys[i];
    }
    return null;
  }

  /** The URL path segment the APIs take for an item. Pages go by
   * "page_id:<id>", which every wiki lookup accepts (Wiki#find_page). */
  function itemRef(type, id) {
    return type === 'page' ? 'page_id:' + String(id) : encodeURIComponent(String(id));
  }

  function itemApiPath(courseId, type, id) {
    var t = TYPES[type];
    return '/api/v1/courses/' + encodeURIComponent(String(courseId)) + '/' + t.api + '/' + itemRef(type, id);
  }

  function itemHtmlPath(courseId, type, id) {
    var t = TYPES[type];
    if (type === 'announcement') return '/courses/' + courseId + '/discussion_topics/' + id;
    return '/courses/' + courseId + '/' + t.path + '/' + (type === 'page' ? itemRef(type, id) : id);
  }

  /* ---------------------------------------------------------------- dates */

  /* The date boxes show wall-clock time in the teacher's Canvas time zone
   * (their profile's, as Canvas itself shows dates), not the computer's. */

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function zoneParts(ms, tz) {
    var f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    var out = {};
    f.formatToParts(new Date(ms)).forEach(function (p) { if (p.type !== 'literal') out[p.type] = Number(p.value); });
    if (out.hour === 24) out.hour = 0;
    return out;
  }

  function validZone(tz) {
    if (!tz) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
  }

  /** ISO instant -> "YYYY-MM-DDTHH:MM" wall time in tz ('' for none). */
  function isoToLocal(iso, tz) {
    if (!iso) return '';
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return '';
    var p = validZone(tz) ? zoneParts(ms, tz) : null;
    if (!p) {
      var d = new Date(ms);
      p = { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() };
    }
    return p.year + '-' + pad(p.month) + '-' + pad(p.day) + 'T' + pad(p.hour) + ':' + pad(p.minute);
  }

  var LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

  /** "YYYY-MM-DDTHH:MM" wall time in tz -> ISO instant (null for blank,
   * undefined for something that is not a date). A wall time that a DST
   * change skips is moved forward by the length of the gap. */
  function localToIso(local, tz) {
    var s = String(local == null ? '' : local).trim();
    if (!s) return null;
    var m = LOCAL_RE.exec(s);
    if (!m) return undefined;
    var y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5];
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return undefined;
    var wall = Date.UTC(y, mo - 1, d, h, mi);
    var check = new Date(wall);
    if (check.getUTCDate() !== d) return undefined; // Feb 30th and friends
    if (!validZone(tz)) return new Date(y, mo - 1, d, h, mi).toISOString();
    // The zone's offset a little before and after that wall time. Read with
    // the earlier one first, an ambiguous (repeated) time is its first
    // occurrence; a time a DST change skips matches neither and is read
    // with the earlier offset, which lands the same distance past the gap.
    var before = offsetAt(wall - 12 * 3600000, tz);
    var after = offsetAt(wall + 12 * 3600000, tz);
    var tries = [wall - before, wall - after];
    for (var i = 0; i < tries.length; i++) {
      var p = zoneParts(tries[i], tz);
      if (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) === wall) return new Date(tries[i]).toISOString();
    }
    return new Date(wall - before).toISOString();
  }

  /** The zone's UTC offset at an instant, in ms (east positive). */
  function offsetAt(ms, tz) {
    var p = zoneParts(ms, tz);
    var asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second || 0);
    return asUtc - Math.floor(ms / 1000) * 1000;
  }

  /** localToIso, keeping the seconds of `base` (the date the box started
   * from) when the clock time is the same: an 11:59:59 PM deadline moved
   * to another day stays 11:59:59, not 11:59:00. */
  function localToIsoKeeping(local, tz, base) {
    var iso = localToIso(local, tz);
    if (!iso || !base) return iso;
    var b = Date.parse(base);
    if (!isFinite(b) || isoToLocal(base, tz).slice(11) !== String(local).trim().slice(11)) return iso;
    var sec = new Date(b).getUTCSeconds();
    if (!sec) return iso;
    return new Date(Date.parse(iso) + sec * 1000).toISOString();
  }

  /** Move a wall time by whole days, keeping its clock time. */
  function shiftLocal(local, days) {
    var m = LOCAL_RE.exec(String(local || ''));
    if (!m || !days) return local || '';
    var t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + Number(days)));
    return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()) + 'T' + m[4] + ':' + m[5];
  }

  /** Same day, another clock time ("HH:MM"). */
  function withTime(local, clock) {
    var m = LOCAL_RE.exec(String(local || ''));
    var c = CGP.normalizeClock ? CGP.normalizeClock(clock) : null;
    if (!m || !c) return local || '';
    return m[1] + '-' + m[2] + '-' + m[3] + 'T' + c;
  }

  /* "Also post to your other classes" remembers, per course, which classes
   * were ticked and each one's usual due time. Every course's choices share
   * one chrome.storage.sync item, so they follow the teacher to every
   * computer signed in to the same Chrome profile:
   *   {"<origin>.<courseId>": {at, p: {"<class course id>": {on, time}}}}
   * A class ticked with no usual time is the default and is left out. The
   * item is kept small - Chrome sync's 100KB is shared with the settings and
   * snippets - by dropping the courses used longest ago. */
  var CLASS_PREFS_KEY = 'cgp.classPrefs';
  var CLASS_PREFS_BYTES = 2500;

  function cleanClassPrefs(p) {
    var out = {};
    Object.keys(p && typeof p === 'object' ? p : {}).forEach(function (d) {
      if (!/^\d+$/.test(d)) return;
      var e = p[d] || {};
      var time = String(e.time == null ? '' : e.time).trim().slice(0, 20);
      if (e.on !== false && !time) return;
      out[d] = { on: e.on !== false, time: time };
    });
    return out;
  }

  /** `map` (the stored item) with `key`'s choices set to `prefs`, trimmed to fit. */
  function fitClassPrefs(map, key, prefs, now) {
    var out = {};
    Object.keys(map && typeof map === 'object' ? map : {}).forEach(function (k) {
      var e = map[k];
      if (e && typeof e === 'object' && e.p && typeof e.p === 'object') out[k] = { at: Number(e.at) || 0, p: cleanClassPrefs(e.p) };
    });
    if (key) out[key] = { at: Number(now) || 0, p: cleanClassPrefs(prefs) };
    var size = function () { return CGP.util.byteLength(CLASS_PREFS_KEY + JSON.stringify(out)); };
    var oldest = Object.keys(out).filter(function (k) { return k !== key; }).sort(function (x, y) { return out[x].at - out[y].at; });
    while (oldest.length && size() > CLASS_PREFS_BYTES) delete out[oldest.shift()];
    if (key && size() > CLASS_PREFS_BYTES) out[key].p = {};
    return out;
  }

  /** One course's choices from the stored item, or null if it has none. */
  function classPrefsFor(map, key) {
    var e = map && typeof map === 'object' ? map[key] : null;
    return e && e.p && typeof e.p === 'object' ? cleanClassPrefs(e.p) : null;
  }

  /** What a teacher types (or the class-schedule picker puts in) as a
   * time: "13:45", "1:45 pm", "9am". -> "HH:MM" or null. */
  function parseClock(text) {
    var raw = String(text == null ? '' : text).trim().toLowerCase();
    if (!raw) return null;
    var m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s*m?\.?$/.exec(raw);
    if (m) {
      var h = Number(m[1]), min = m[2] ? Number(m[2]) : 0;
      if (h < 1 || h > 12 || min > 59) return null;
      if (m[3] === 'p' && h < 12) h += 12;
      if (m[3] === 'a' && h === 12) h = 0;
      return pad(h) + ':' + pad(min);
    }
    return CGP.normalizeClock ? CGP.normalizeClock(raw) : null;
  }

  /** Problems with one section's dates for one item: unreadable boxes, and
   * the order Canvas enforces (available from <= due <= until). */
  function checkDates(values, tz) {
    var errs = [];
    var iso = {};
    Object.keys(values || {}).forEach(function (k) {
      var v = localToIso(values[k], tz);
      if (v === undefined) errs.push((DATE_LABELS[k] || k) + ' is not a date');
      else iso[k] = v;
    });
    var from = iso.unlock_at || iso.delayed_post_at;
    function before(a, b) { return a && b && Date.parse(a) > Date.parse(b); }
    if (before(from, iso.due_at)) errs.push('Available from is after Due');
    if (before(iso.due_at, iso.lock_at)) errs.push('Due is after Until');
    if (!iso.due_at && before(from, iso.lock_at)) errs.push('Available from is after Until');
    return { errors: errs, iso: iso };
  }

  /** Same instant, ignoring seconds and formatting. */
  function sameInstant(a, b) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    var x = Date.parse(a), y = Date.parse(b);
    return isFinite(x) && isFinite(y) && Math.floor(x / 60000) === Math.floor(y / 60000);
  }

  /* The write that gives a copy its section's dates, given the copy's own
   * date_details (null when the type has none). Never touches overrides
   * (no assignment_overrides key: Canvas leaves them exactly as they are),
   * so a student extension added in that section survives. Returns
   * {skip: reason} instead when there is nothing it may safely write. */
  function datesWrite(item, isoDates, destDetails) {
    var t = TYPES[item.type];
    var fields = dateFields(item);
    if (t.datesVia === 'details' && destDetails) {
      if (destDetails.checkpoints && destDetails.checkpoints.length) {
        return { skip: 'it has checkpoint due dates (reply to topic / required replies), which Gradebook+ leaves to Canvas' };
      }
      if (destDetails.visible_to_everyone === false && !destDetails.only_visible_to_overrides) {
        // An older section-specific discussion: any date_details write would
        // clear its section restriction (update_ungraded_object).
        return { skip: 'it is open only to particular sections there, so its dates are set in its Assign To' };
      }
      if (destDetails.only_visible_to_overrides) {
        // Base dates do not apply to anyone then, and sending due_at alone
        // would make Canvas assign it to everyone (handle_only_visible_to_overrides!).
        return { skip: 'it is assigned only to particular students or sections there, so its dates are set in its Assign To' };
      }
    }
    var body = {};
    var changed = false;
    fields.forEach(function (f) {
      var want = isoDates[f] === undefined ? null : isoDates[f];
      var have = destDetails ? destDetails[f] : undefined;
      // A date that could not be read before Save, and was not changed:
      // whatever the copy has now is written back as it is.
      if (want === KEEP_DATE) { if (have !== undefined) body[f] = have; return; }
      body[f] = want;
      if (have === undefined || !sameInstant(have, want)) changed = true;
    });
    if (!changed) return { unchanged: true };
    if (t.datesVia === 'details') {
      body.only_visible_to_overrides = false;
      return { via: 'details', body: body };
    }
    if (t.datesVia === 'topic') return { via: 'topic', body: body };
    return { via: 'module', body: { module: body } };
  }

  /* --------------------------------------------------------- section note */

  /* A note for one section is written at the top of the copy's
   * instructions as a <div data-cgp-section-note>. Canvas's sanitizer keeps
   * data-* attributes and inline styles, so the block can be found again:
   * re-copying replaces the instructions with this section's, and the note
   * is put back; the dialog reads it to show what that section already has. */
  var NOTE_ATTR = 'data-cgp-section-note';
  var NOTE_OPEN = /<div\b[^>]*\bdata-cgp-section-note\b[^>]*>/i;
  var NOTE_STYLE = 'border-left: 4px solid #0770a3; background: #eef6fb; padding: 8px 12px; margin: 0 0 12px 0; border-radius: 4px;';

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function noteHtml(text) {
    var t = String(text == null ? '' : text).replace(/\r\n?/g, '\n').trim();
    if (!t) return '';
    var paras = t.split(/\n{2,}/).map(function (p) {
      return '<p>' + escapeHtml(p).replace(/\n/g, '<br>') + '</p>';
    });
    return '<div ' + NOTE_ATTR + '="1" style="' + NOTE_STYLE + '">' + paras.join('') + '</div>';
  }

  /** Where the note block starts and ends in html (balanced <div>s), or null. */
  function findNote(html) {
    var s = String(html || '');
    var m = NOTE_OPEN.exec(s);
    if (!m) return null;
    var depth = 1;
    var re = /<(\/?)div\b[^>]*>/gi;
    re.lastIndex = m.index + m[0].length;
    var x;
    while ((x = re.exec(s))) {
      depth += x[1] ? -1 : 1;
      if (depth === 0) return { start: m.index, innerStart: m.index + m[0].length, innerEnd: x.index, end: re.lastIndex };
    }
    return { start: m.index, innerStart: m.index + m[0].length, innerEnd: s.length, end: s.length };
  }

  var ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

  function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, function (all, e) {
      var k = e.toLowerCase();
      if (ENTITIES[k] !== undefined) return ENTITIES[k];
      if (k.charAt(0) === '#') {
        var n = k.charAt(1) === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        if (isFinite(n) && n > 0 && n < 0x110000) { try { return String.fromCodePoint(n); } catch (er) { return all; } }
      }
      return all;
    });
  }

  function htmlToText(html, keepBreaks) {
    var s = String(html || '')
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ');
    if (keepBreaks) {
      s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6])>/gi, '\n\n');
    }
    s = decodeEntities(s.replace(/<[^>]*>/g, keepBreaks ? '' : ' '));
    if (keepBreaks) {
      return s.split('\n').map(function (l) { return l.replace(/[ \t ]+/g, ' ').trim(); })
        .join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    return s.replace(/[\s ]+/g, ' ').trim();
  }

  /** {html: without the note, note: its text ('' for none)}. */
  function splitNote(html) {
    var s = String(html || '');
    var at = findNote(s);
    if (!at) return { html: s, note: '', block: '' };
    var rest = s.slice(0, at.start) + s.slice(at.end);
    return { html: rest.replace(/^\s+/, ''), note: htmlToText(s.slice(at.innerStart, at.innerEnd), true), block: s.slice(at.start, at.end) };
  }

  /** html with its note replaced by an existing note block, unchanged
   * (formatting and links the teacher gave it there included). */
  function withNoteBlock(html, block) {
    var base = splitNote(html).html;
    return block ? block + base : base;
  }

  /** html with its section note replaced by `text` (removed when blank). */
  function withNote(html, text) {
    var base = splitNote(html).html;
    var block = noteHtml(text);
    return block ? block + base : base;
  }

  /* -------------------------------------------------------- copy tracking */

  /* Whether a section's copy has been changed THERE since it was copied is
   * the one thing that decides if updating it is safe. Canvas keeps no such
   * record for a course copy (only Blueprint does), so after every copy the
   * copy's text is fingerprinted and kept on this computer; a later look
   * compares the copy as it is now against that. Text, not HTML: the same
   * content links to different file and course ids in every course. */
  function fingerprint(html) {
    var t = htmlToText(splitNote(html).html, false);
    var h = 0x811c9dc5;
    for (var i = 0; i < t.length; i++) {
      h ^= t.charCodeAt(i);
      h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8) + ':' + t.length;
  }

  /** How a section's existing copy relates to the item being copied:
   *  'same'    - same text as the item now (only dates/settings can differ)
   *  'stale'   - unchanged there since it was copied; the item has moved on
   *  'edited'  - changed there since it was copied
   *  'differs' - different text, and this computer has no record of the
   *              copy to say which side changed. */
  function compareCopy(srcHtml, destHtml, baseline) {
    var src = fingerprint(srcHtml);
    var dest = fingerprint(destHtml);
    if (src === dest) return 'same';
    if (!baseline) return 'differs';
    return baseline === dest ? 'stale' : 'edited';
  }

  /* ------------------------------------------------------ settings drift */

  /* The text is not all a copy carries: a teacher who changes Lab 4 to 20
   * points, or a quiz to two attempts, has changed it as surely as one who
   * rewrites its instructions. These are the settings Canvas's copy brings
   * along and that are the same in every class unless someone changed them
   * (not the assignment group, which belongs to each course). null = this
   * object does not say (a list left the field out): nothing is compared. */
  var SETTING_LABELS = {
    points: 'Points', grading: 'Display grade as', submit: 'Submission type', attempts: 'Allowed attempts',
    questions: 'Questions', quizType: 'Quiz type', timeLimit: 'Time limit', graded: 'Graded'
  };

  function num(v) { return v === null || v === undefined || v === '' ? null : Number(v); }

  function settingsOf(type, o) {
    if (!o) return null;
    if (type === 'assignment') {
      if (o.points_possible === undefined && o.grading_type === undefined) return null;
      return {
        points: num(o.points_possible), grading: o.grading_type || null,
        submit: (o.submission_types || []).slice().sort().join(', ') || null,
        attempts: o.allowed_attempts === undefined ? null : (Number(o.allowed_attempts) < 0 ? 'unlimited' : num(o.allowed_attempts))
      };
    }
    if (type === 'quiz') {
      if (o.points_possible === undefined && o.question_count === undefined) return null;
      return {
        points: num(o.points_possible), questions: num(o.question_count), quizType: o.quiz_type || null,
        timeLimit: num(o.time_limit),
        attempts: o.allowed_attempts === undefined ? null : (Number(o.allowed_attempts) < 0 ? 'unlimited' : num(o.allowed_attempts))
      };
    }
    if (type === 'discussion') {
      if (o.is_announcement) return {};
      var graded = !!(o.assignment_id || o.assignment);
      if (!graded) return { graded: 'no' };
      if (!o.assignment) return null;
      return { graded: 'yes', points: num(o.assignment.points_possible), grading: o.assignment.grading_type || null };
    }
    return {};
  }

  /** A short, stable string for a settings object (null stays null). */
  function settingsSig(s) {
    if (!s) return null;
    return Object.keys(s).sort().map(function (k) { return k + '=' + (s[k] === null ? '' : String(s[k])); }).join(';');
  }

  /** The settings that differ, each side on its own:
   * [{label: 'Points', a: '10', b: '20'}]. */
  function settingsPairs(src, dest) {
    if (!src || !dest) return [];
    var show = function (v) { return v === null || v === undefined || v === '' ? 'none' : String(v).replace(/_/g, ' '); };
    return Object.keys(src).filter(function (k) { return k in dest && String(src[k]) !== String(dest[k]); }).map(function (k) {
      return { label: SETTING_LABELS[k] || k, a: show(src[k]), b: show(dest[k]) };
    });
  }

  /** What differs, in words: ["Points: 10 here, 20 there"]. */
  function settingsDiff(src, dest, here, there) {
    if (!src || !dest) return [];
    here = here || 'here';
    there = there || 'there';
    return settingsPairs(src, dest).map(function (p) {
      return p.label + ': ' + p.a + ' ' + here + ', ' + p.b + ' ' + there;
    });
  }

  /** The update that gives an item `want`'s settings, writing only the
   * ones that differ from `have` (null when none differ, or the type's
   * settings are not written this way: only an assignment's are). */
  function settingsBody(type, want, have) {
    if (type !== 'assignment' || !want || !have) return null;
    var out = {};
    if (String(want.points) !== String(have.points) && 'points' in want) out.points_possible = want.points === null ? null : Number(want.points);
    if (want.grading && want.grading !== have.grading) out.grading_type = want.grading;
    if (want.submit && want.submit !== have.submit) out.submission_types = String(want.submit).split(', ');
    if (want.attempts !== null && want.attempts !== undefined && String(want.attempts) !== String(have.attempts)) {
      out.allowed_attempts = want.attempts === 'unlimited' ? -1 : Number(want.attempts);
    }
    return Object.keys(out).length ? { assignment: out } : null;
  }

  /** Two texts with what differs marked, for showing two versions side by
   * side: {a, b} as HTML (escaped), words only in a (or only in b) wrapped
   * in <mark>. Word-level longest common subsequence; texts too long to
   * compare quickly come back unmarked (changed: null). */
  var DIFF_MAX_WORDS = 1500;
  function wordDiff(a, b) {
    var esc = function (t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
    var split = function (t) { return String(t || '').match(/\s+|[^\s]+/g) || []; };
    var ta = split(a), tb = split(b);
    var wa = ta.filter(function (x) { return /\S/.test(x); }).length;
    var wb = tb.filter(function (x) { return /\S/.test(x); }).length;
    if (wa > DIFF_MAX_WORDS || wb > DIFF_MAX_WORDS) return { a: esc(a), b: esc(b), changed: null };
    var n = ta.length, m = tb.length;
    var key = function (x) { return /\S/.test(x) ? x : ' '; };
    // lcs[i][j]: common length of ta[i..] and tb[j..], in one flat array.
    var w = m + 1;
    var lcs = new Uint16Array((n + 1) * w);
    for (var i = n - 1; i >= 0; i--) {
      for (var j = m - 1; j >= 0; j--) {
        lcs[i * w + j] = key(ta[i]) === key(tb[j]) ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
      }
    }
    var outA = [], outB = [], changed = 0;
    var push = function (out, tok, marked) {
      if (marked && /\S/.test(tok)) { out.push('<mark>' + esc(tok) + '</mark>'); changed++; } else out.push(esc(tok));
    };
    var x = 0, y = 0;
    while (x < n && y < m) {
      if (key(ta[x]) === key(tb[y])) { push(outA, ta[x++], false); push(outB, tb[y++], false); }
      else if (lcs[(x + 1) * w + y] >= lcs[x * w + y + 1]) push(outA, ta[x++], true);
      else push(outB, tb[y++], true);
    }
    while (x < n) push(outA, ta[x++], true);
    while (y < m) push(outB, tb[y++], true);
    // Neighbouring marks read as one change.
    var join = function (h) { return h.join('').replace(/<\/mark>(\s+)<mark>/g, '$1'); };
    return { a: join(outA), b: join(outB), changed: changed };
  }

  /** Does a Canvas object still have the settings an update (settingsBody)
   * wrote? False when any of them was changed since. */
  function settingsStillAre(o, body) {
    var want = body && body.assignment;
    if (!o || !want) return true;
    var same = function (a, b) { return String(a === undefined || a === null ? '' : a) === String(b === undefined || b === null ? '' : b); };
    return Object.keys(want).every(function (k) {
      if (k === 'submission_types') return (o[k] || []).slice().sort().join(',') === (want[k] || []).slice().sort().join(',');
      if (k === 'points_possible' || k === 'allowed_attempts') {
        return same(o[k] === null || o[k] === undefined ? null : Number(o[k]), want[k] === null ? null : Number(want[k]));
      }
      return same(o[k], want[k]);
    });
  }

  var STATUS_RANK = { same: 0, stale: 1, differs: 2, edited: 3 };

  /** compareCopy, for the text AND the settings. rec: the record of the
   * copy ({fp, sig}; null when there is none). A record from before
   * settings were recorded has no sig: a settings difference then follows
   * what its text record says (the copy untouched there since it was
   * copied -> the original moved on), and with no text verdict either it
   * is "differs" (no record of which side changed).
   * -> {status, text, settings, diffs: [words]} */
  function compareFull(src, dest, rec) {
    var text = compareCopy(src.html || '', dest.html || '', rec && rec.fp);
    var a = settingsSig(src.settings), b = settingsSig(dest.settings);
    var settings;
    if (a === null || b === null || a === b) settings = 'same';
    else if (rec && rec.sig) settings = rec.sig === b ? 'stale' : 'edited';
    else if (rec && rec.fp && text === 'stale') settings = 'stale';
    else settings = 'differs';
    var status = STATUS_RANK[settings] > STATUS_RANK[text] ? settings : text;
    return { status: status, text: text, settings: settings, diffs: settings === 'same' ? [] : settingsDiff(src.settings, dest.settings) };
  }

  /* -------------------------------------------------- module structure */

  /* A module copied last week, and since then a page added to it here: its
   * copy in the other classes does not have that page. Copying the module
   * again adds what is missing (Canvas matches the items already there);
   * it never removes an item that class added on its own.
   * srcItems/destItems: Canvas module items. A source item is found in the
   * copy through Canvas's record of the copy (module_items in
   * asset_id_mapping), else by its kind and title.
   * -> {missing: [title], extra: [title], reordered: bool} */
  function moduleDrift(srcItems, destItems, mapping) {
    var mi = (mapping && mapping.module_items) || {};
    var dest = (destItems || []).map(function (d, i) { return { id: String(d.id), key: itemTitleKey(d), title: d.title || '', i: i }; });
    var used = {};
    var missing = [];
    var order = [];
    (srcItems || []).forEach(function (s) {
      var mapped = mi[String(s.id)];
      var hit = null;
      if (typeof mapped === 'string' || typeof mapped === 'number') {
        hit = dest.filter(function (d) { return d.id === String(mapped) && !used[d.i]; })[0] || null;
      }
      if (!hit) {
        var k = itemTitleKey(s);
        hit = dest.filter(function (d) { return d.key === k && !used[d.i]; })[0] || null;
      }
      if (!hit) { missing.push(s.title || '(untitled)'); return; }
      used[hit.i] = true;
      order.push(hit.i);
    });
    var extra = dest.filter(function (d) { return !used[d.i]; }).map(function (d) { return d.title || '(untitled)'; });
    var reordered = order.some(function (v, i) { return i > 0 && v < order[i - 1]; });
    return { missing: missing, extra: extra, reordered: reordered };
  }

  function itemTitleKey(it) {
    return String((it && it.type) || '') + '|' + String((it && it.title) || '').trim().toLowerCase();
  }

  /** Updating overwrites the copy unless it was edited there; when it is
   * unknown which side changed, the safe default keeps the section's own. */
  function defaultReplace(status) {
    return status === 'same' || status === 'stale' || status === 'new';
  }

  /** A same-titled item already in the destination that is NOT a copy of
   * this one (it came from another course - last year's, say). Canvas's copy
   * cannot know they are the same thing, so copying adds a second one. */
  function lookalike(destItems, title) {
    var want = String(title || '').trim().toLowerCase();
    if (!want) return null;
    for (var i = 0; i < (destItems || []).length; i++) {
      var d = destItems[i];
      if (d && String(d.title || d.name || '').trim().toLowerCase() === want) return d;
    }
    return null;
  }

  function trackKey(origin, srcCourseId, type, srcId, destCourseId) {
    return normOrigin(origin) + '|' + srcCourseId + '|' + type + ':' + srcId + '>' + destCourseId;
  }

  /** What changed between an original and one of its copies, from three
   * fingerprints: the original now, the copy now, and the copy as it was
   * copied (null when no record of the copy exists).
   *  'same'      - same text
   *  'copy'      - the copy was changed (the original was not)
   *  'original'  - the original was changed (the copy was not)
   *  'both'      - both were changed since the copy
   *  'unknown'   - different, and no record says which side changed */
  function changeSide(origFp, copyFp, baseFp) {
    if (origFp === copyFp) return 'same';
    if (!baseFp) return 'unknown';
    if (copyFp === baseFp) return 'original';
    if (origFp === baseFp) return 'copy';
    return 'both';
  }

  /* ---------------------------------------------- bringing a change back */

  /* Canvas's course copy only goes one way: copying a section's copy back
   * into the course it came from creates a NEW item there (Canvas matches a
   * copy by the item it was copied from, and the original was not copied
   * from the copy). So a change made in a copy is brought back by writing
   * the copy's title and instructions onto the original itself - with every
   * link that points inside the copy's course turned into the matching link
   * in the original's course. These functions are that translation. */

  /** asset_id_mapping of a copy (original course -> copy's course), turned
   * around: copy's ids -> original's ids, plus page urls copy -> original. */
  function invertMapping(mapping) {
    var out = { pageUrls: {} };
    Object.keys(mapping || {}).forEach(function (key) {
      var box = mapping[key];
      if (!box || typeof box !== 'object' || key === 'verifiers') return;
      out[key] = out[key] || {};
      Object.keys(box).forEach(function (k) {
        var v = box[k];
        if (typeof v === 'string' || typeof v === 'number') out[key][String(v)] = String(k);
        else if (v && v.source && v.destination && key === 'pages') {
          if (v.destination.url && v.source.url) out.pageUrls[String(v.destination.url)] = String(v.source.url);
        }
      });
    });
    return out;
  }

  // A Canvas URL, absolute or relative, only where a URL can start (an
  // attribute value, after a quote or "=", or text after a space): a path
  // like "https://other.site/x/courses/5/..." is someone else's.
  var LINK_RE = /(^|["'=\s(,>])((?:https?:)?\/\/[^\/"'\s<>]+)?(\/api\/v1)?\/courses\/(\d+)((?:\/[^"'\s<>?#]*)?)((?:\?[^"'\s<>#]*)?)((?:#[^"'\s<>]*)?)/g;
  var INDEX_ROUTES = /^(\/(assignments|quizzes|discussion_topics|announcements|pages|wiki|modules|files|grades|syllabus|outcomes|rubrics|users|calendar_events|assignments\/syllabus))?\/?$/;
  // An LTI tool launched by its URL is found again in the other course by
  // that URL (an account-wide tool, or the same tool installed there).
  var TOOL_BY_URL = /^\/external_tools\/retrieve\/?$/;
  // Canvas's own media player for a video or audio file - the id is a file
  // of the course the recording was uploaded to.
  var MEDIA_RE = /(^|["'=\s(,>])((?:https?:)?\/\/[^\/"'\s<>]+)?\/media_attachments_iframe\/(\d+)((?:\?[^"'\s<>#]*)?)/g;

  function hostOf(u) { return String(u || '').replace(/^(https?:)?\/\//i, '').replace(/\/.*$/, '').toLowerCase(); }

  function safeDecode(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

  /** html from the copy's course -> html for the original's course.
   * Returns {html, missingFiles: [copy file id], missingLinks: [{type, ref}]}:
   * a file only the copy's course has must be copied over first (and the
   * call repeated with it in the mapping); any other link to something only
   * the copy's course has is left pointing there, and reported. Links to
   * other courses and to other sites are left exactly as they are. */
  function translateLinks(html, fromCourse, toCourse, inv, origin) {
    var host = hostOf(origin);
    var missingFiles = [];
    var missingLinks = [];
    var maps = inv || {};
    function lookup(key, id) { return maps[key] && maps[key][String(id)] ? maps[key][String(id)] : null; }
    function moduleHash(hash) {
      // "#module_22" names a module of the copy's course.
      var hm = /^#module_(\d+)$/.exec(hash || '');
      if (!hm) return hash || '';
      var mm = lookup('modules', hm[1]);
      return mm ? '#module_' + mm : hash;
    }
    var out = String(html || '').replace(LINK_RE, function (all, pre, h, api, course, path, query, hash) {
      if (String(course) !== String(fromCourse)) return all;
      if (h && hostOf(h) !== host) return all;
      var p = path || '';
      var m = /^\/(files|assignments|quizzes|discussion_topics|announcements|pages|wiki|modules)(\/items)?\/([^\/]+)(.*)$/.exec(p);
      var target;
      if (m && !INDEX_ROUTES.test(p)) {
        var kind = m[1], sub = m[2] || '', ref = m[3], tail = m[4] || '';
        var mapped = null;
        if (kind === 'files') mapped = /^\d+$/.test(ref) ? lookup('files', ref) : null;
        else if (kind === 'assignments') mapped = lookup('assignments', ref);
        else if (kind === 'quizzes') mapped = lookup('quizzes', ref);
        else if (kind === 'discussion_topics' || kind === 'announcements') mapped = lookup('discussion_topics', ref) || lookup('announcements', ref);
        else if (kind === 'modules') mapped = sub ? lookup('module_items', ref) : lookup('modules', ref);
        else if (kind === 'pages' || kind === 'wiki') {
          var pid = /^page_id:(\d+)$/.exec(safeDecode(ref));
          if (pid) mapped = lookup('pages', pid[1]) ? 'page_id:' + lookup('pages', pid[1]) : null;
          else {
            var u = maps.pageUrls && maps.pageUrls[safeDecode(ref)];
            mapped = u ? encodeURIComponent(u) : null;
          }
        }
        if (!/^\d+$/.test(ref) && kind !== 'pages' && kind !== 'wiki') mapped = null; // "new", "edit"...
        // A module's own item ("/modules/22/items/33", the API's form).
        if (mapped && kind === 'modules' && !sub) {
          var it = /^\/items\/(\d+)(.*)$/.exec(tail);
          if (it) {
            var mi = lookup('module_items', it[1]);
            if (!mi) { missingLinks.push({ type: 'module item', ref: it[1] }); return all; }
            tail = '/items/' + mi + it[2];
          }
        }
        if (!mapped) {
          if (kind === 'files' && /^\d+$/.test(ref)) { if (missingFiles.indexOf(ref) < 0) missingFiles.push(ref); }
          else missingLinks.push({ type: kind, ref: safeDecode(ref) });
          return all;
        }
        target = '/' + kind + sub + '/' + mapped + tail;
      } else if (INDEX_ROUTES.test(p) || TOOL_BY_URL.test(p)) {
        target = p;
      } else {
        missingLinks.push({ type: 'link', ref: p });
        return all;
      }
      // A file's verifier belongs to the copy's file; course members never need one.
      var q = String(query || '').replace(/^\?/, '').split(/&amp;|&/).filter(function (kv) {
        return kv && !/^verifier=/.test(kv);
      });
      var amp = /&amp;/.test(query || '') ? '&amp;' : '&';
      return pre + (api || '') + '/courses/' + toCourse + target + (q.length ? '?' + q.join(amp) : '') + moduleHash(hash);
    });
    // Media players carry no course in their URL, so only a file id this
    // copy's course is known to hold (or one only it has - copied over, like
    // any other file, and then found in the mapping) is moved.
    out = out.replace(MEDIA_RE, function (all, pre, h, id, query) {
      if (h && hostOf(h) !== host) return all;
      var mapped = lookup('files', id);
      if (!mapped) {
        if (missingFiles.indexOf(id) < 0) missingFiles.push(id);
        return all;
      }
      return pre + '/media_attachments_iframe/' + mapped + (query || '');
    });
    return { html: out, missingFiles: missingFiles, missingLinks: missingLinks };
  }

  /** The title field each type's update takes. */
  function titleBody(type, title) {
    if (type === 'assignment') return { assignment: { name: title } };
    if (type === 'quiz') return { quiz: { title: title } };
    if (type === 'page') return { wiki_page: { title: title } };
    if (type === 'discussion' || type === 'announcement') return { title: title };
    if (type === 'module') return { module: { name: title } };
    return null;
  }

  /* --------------------------------------------------------- module index */

  /** Where each piece of content sits in a course's modules:
   * "type:id" -> [{moduleId, moduleName, position}] (1-based position among
   * the module's items). Pages are indexed by page id and by url. */
  function moduleIndex(modules) {
    var idx = Object.create(null);
    (modules || []).forEach(function (mod) {
      (mod.items || []).forEach(function (it, i) {
        var key = null, alt = null;
        if (it.type === 'Assignment') key = 'assignment:' + it.content_id;
        else if (it.type === 'Quiz') key = 'quiz:' + it.content_id;
        else if (it.type === 'Discussion') key = 'discussion:' + it.content_id;
        else if (it.type === 'Page') { key = it.content_id ? 'page:' + it.content_id : null; alt = it.page_url ? 'pageurl:' + it.page_url : null; }
        var place = { moduleId: String(mod.id), moduleName: mod.name || '', position: i + 1 };
        [key, alt].forEach(function (k) { if (k) (idx[k] = idx[k] || []).push(place); });
      });
    });
    return idx;
  }

  /** Where the copy should go in the destination: the destination module
   * that IS the copy of the source module (asset_id_mapping), else the one
   * destination module with exactly the same name. null when neither. */
  function destModuleFor(place, mapping, destModules) {
    if (!place) return null;
    var mapped = destIdFor(mapping, 'module', place.moduleId);
    var list = destModules || [];
    if (mapped) {
      for (var i = 0; i < list.length; i++) if (String(list[i].id) === mapped) return { id: mapped, name: list[i].name, position: place.position };
    }
    var want = String(place.moduleName || '').trim().toLowerCase();
    var hits = list.filter(function (m) { return String(m.name || '').trim().toLowerCase() === want; });
    if (hits.length === 1) return { id: String(hits[0].id), name: hits[0].name, position: place.position };
    return null;
  }

  /* ------------------------------------------------- module links */

  /* External links (Canvas's "External URL" module items) are not content of
   * their own: Canvas's selective course copy has nothing to select for one
   * short of the whole module. They are copied by adding the same item to
   * the matching module there (POST .../modules/:id/items). */

  function normUrl(u) {
    return String(u || '').trim().replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
  }

  /** Every external link in a course's modules, in module order:
   * [{type:'link', id, moduleId, moduleName, title, url, newTab, indent,
   *   published, position}] (position 1-based among its module's items). */
  function moduleLinks(modules) {
    var out = [];
    (modules || []).forEach(function (mod) {
      (mod.items || []).forEach(function (it, i) {
        if (!it || it.type !== 'ExternalUrl' || !it.external_url) return;
        out.push({
          type: 'link', id: String(it.id), moduleId: String(mod.id), moduleName: mod.name || '',
          title: it.title || it.external_url, url: it.external_url, newTab: !!it.new_tab,
          indent: Number(it.indent) || 0, published: it.published !== false, position: i + 1
        });
      });
    });
    return out;
  }

  /** Where one link goes in one destination class, and whether it is there
   * already. destModules: that class's modules with their items; mapping:
   * the asset_id_mapping of the newest copy from the link's course into it.
   * -> { module: {id, name} | null, position: number | null (null = end),
   *      already: {id, moduleName} | null }
   * The module is the copy of the link's module, else the one module there
   * with the same name. The link goes right after the copy of the item it
   * follows here (by Canvas's record, else the same kind and title), else
   * at the end. "Already" is a link to the same address anywhere there. */
  function linkPlan(link, srcItems, destModules, mapping) {
    var list = destModules || [];
    var want = normUrl(link.url);
    var already = null;
    list.forEach(function (m) {
      (m.items || []).forEach(function (it) {
        if (!already && it && it.type === 'ExternalUrl' && normUrl(it.external_url) === want) already = { id: String(it.id), moduleName: m.name || '' };
      });
    });
    var mod = destModuleFor({ moduleId: link.moduleId, moduleName: link.moduleName, position: link.position }, mapping, list);
    var plan = { module: mod ? { id: mod.id, name: mod.name } : null, position: null, already: already };
    if (!mod) return plan;
    var dest = null;
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(mod.id)) dest = list[i];
    var destItems = (dest && dest.items) || [];
    var src = srcItems || [];
    var at = -1;
    for (var j = 0; j < src.length; j++) if (String(src[j].id) === String(link.id)) at = j;
    var mi = (mapping && mapping.module_items) || {};
    for (var k = at - 1; k >= 0; k--) {
      var prev = src[k];
      var mapped = mi[String(prev.id)];
      var title = String(prev.title || '').trim().toLowerCase();
      for (var d = 0; d < destItems.length; d++) {
        var di = destItems[d];
        var hit = (typeof mapped === 'string' || typeof mapped === 'number') ? String(di.id) === String(mapped)
          : (di.type === prev.type && String(di.title || '').trim().toLowerCase() === title && title);
        if (hit) { plan.position = d + 2; return plan; }
      }
    }
    if (at === 0) plan.position = 1;
    return plan;
  }

  /** The module_items body that adds a link (Canvas's Modules API). */
  function linkItemBody(link, position) {
    var body = { type: 'ExternalUrl', title: String(link.title || link.url), external_url: String(link.url),
      new_tab: !!link.newTab, indent: Number(link.indent) || 0 };
    if (position) body.position = Number(position);
    return { module_item: body };
  }

  /* -------------------------------------------------------- course items */

  /** One Canvas object (from its list API) -> the item the dialog works with.
   * An assignment that is really a classic quiz or a discussion is offered
   * as that quiz or discussion instead, which is what Canvas copies. */
  function toItem(type, o) {
    if (!o) return null;
    if (type === 'assignment') {
      var st = o.submission_types || [];
      if (o.quiz_id || st.indexOf('online_quiz') >= 0) return null;
      if (st.indexOf('discussion_topic') >= 0) return null;
      return {
        type: 'assignment', id: String(o.id), title: o.name || '', published: !!o.published,
        newQuiz: !!o.is_quiz_lti_assignment, assignmentGroupId: o.assignment_group_id ? String(o.assignment_group_id) : null,
        html: o.description || '', dates: pick(o, ['due_at', 'unlock_at', 'lock_at']),
        hasOverrides: !!(o.has_overrides || o.only_visible_to_overrides),
        settings: settingsOf('assignment', o)
      };
    }
    if (type === 'quiz') {
      return {
        type: 'quiz', id: String(o.id), title: o.title || '', published: !!o.published,
        assignmentGroupId: o.assignment_group_id ? String(o.assignment_group_id) : null,
        html: o.description || '', dates: pick(o, ['due_at', 'unlock_at', 'lock_at']),
        hasOverrides: !!o.only_visible_to_overrides,
        settings: settingsOf('quiz', o)
      };
    }
    if (type === 'discussion' || type === 'announcement') {
      var isAnn = !!o.is_announcement || type === 'announcement';
      var a = o.assignment || null;
      var item = {
        type: isAnn ? 'announcement' : 'discussion', id: String(o.id), title: o.title || '',
        published: o.published !== false, html: o.message || '', graded: !isAnn && !!(o.assignment_id || a),
        assignmentGroupId: a && a.assignment_group_id ? String(a.assignment_group_id) : null,
        settings: isAnn ? {} : settingsOf('discussion', o)
      };
      if (isAnn) item.dates = pick(o, ['delayed_post_at', 'lock_at']);
      else if (item.graded && a) item.dates = pick(a, ['due_at', 'unlock_at', 'lock_at']);
      else item.dates = { unlock_at: o.delayed_post_at || o.unlock_at || null, lock_at: o.lock_at || null };
      return item;
    }
    if (type === 'page') {
      return {
        type: 'page', id: String(o.page_id), url: o.url || '', title: o.title || '', published: !!o.published,
        html: o.body || '', dates: {}, settings: {}
      };
    }
    if (type === 'module') {
      return {
        type: 'module', id: String(o.id), title: o.name || '', published: o.published !== false,
        html: '', dates: pick(o, ['unlock_at']), items: o.items || null
      };
    }
    return null;
  }

  function pick(o, keys) {
    var out = {};
    keys.forEach(function (k) { out[k] = o[k] || null; });
    return out;
  }

  /** The gradable or dated things inside a module that get their own
   * per-section dates when the module is copied (its items' contents are
   * copied with it). Sub-headers, links and files carry no dates here. */
  function moduleChildren(moduleItems) {
    var out = [];
    (moduleItems || []).forEach(function (it) {
      if (it.type === 'Assignment') out.push({ type: 'assignment', id: String(it.content_id), title: it.title || '' });
      else if (it.type === 'Quiz') out.push({ type: 'quiz', id: String(it.content_id), title: it.title || '' });
      else if (it.type === 'Discussion') out.push({ type: 'discussion', id: String(it.content_id), title: it.title || '' });
    });
    return out;
  }

  /* ------------------------------------------------------ the current page */

  /** What item, if any, the current course page is. */
  function itemFromPath(pathname) {
    var p = String(pathname || '');
    var m;
    if ((m = /^\/courses\/(\d+)\/assignments\/(\d+)(\/edit)?\/?$/.exec(p))) return { courseId: m[1], type: 'assignment', id: m[2] };
    if ((m = /^\/courses\/(\d+)\/quizzes\/(\d+)(\/edit)?\/?$/.exec(p))) return { courseId: m[1], type: 'quiz', id: m[2] };
    if ((m = /^\/courses\/(\d+)\/(discussion_topics|announcements)\/(\d+)(\/edit)?\/?$/.exec(p))) {
      return { courseId: m[1], type: m[2] === 'announcements' ? 'announcement' : 'discussion', id: m[3] };
    }
    if ((m = /^\/courses\/(\d+)\/(pages|wiki)\/([^\/]+?)(\/edit)?\/?$/.exec(p))) {
      if (m[3] === 'new') return null;
      var slug;
      try { slug = decodeURIComponent(m[3]); } catch (e) { slug = m[3]; }
      return { courseId: m[1], type: 'page', slug: slug };
    }
    return null;
  }

  /* ------------------------------------------------- the editor pages */

  /** Canvas's own create/edit page for an item: {courseId, type, id|null}
   * (id null for a new one), or null. Quizzes are created through their
   * edit page, so only edit counts there. */
  function editPageFromPath(pathname) {
    var p = String(pathname || '');
    var m;
    if ((m = /^\/courses\/(\d+)\/assignments\/new\/?$/.exec(p))) return { courseId: m[1], type: 'assignment', id: null };
    if ((m = /^\/courses\/(\d+)\/assignments\/(\d+)\/edit\/?$/.exec(p))) return { courseId: m[1], type: 'assignment', id: m[2] };
    if ((m = /^\/courses\/(\d+)\/discussion_topics\/new\/?$/.exec(p))) return { courseId: m[1], type: 'discussion', id: null };
    if ((m = /^\/courses\/(\d+)\/discussion_topics\/(\d+)\/edit\/?$/.exec(p))) return { courseId: m[1], type: 'discussion', id: m[2] };
    if ((m = /^\/courses\/(\d+)\/quizzes\/(\d+)\/edit\/?$/.exec(p))) return { courseId: m[1], type: 'quiz', id: m[2] };
    if ((m = /^\/courses\/(\d+)\/(?:pages|wiki)\/new\/?$/.exec(p))) return { courseId: m[1], type: 'page', id: null };
    if ((m = /^\/courses\/(\d+)\/(?:pages|wiki)\/([^\/]+)\/edit\/?$/.exec(p))) {
      var slug;
      try { slug = decodeURIComponent(m[2]); } catch (e) { slug = m[2]; }
      return { courseId: m[1], type: 'page', id: null, slug: slug };
    }
    return null;
  }

  /* One section's dates from the editor panel. For each field the teacher
   * gives a date ("YYYY-MM-DD") and/or a time (anything parseClock reads):
   *   both blank  -> the same as this section's (as saved)
   *   date only   -> that date, at this section's time of day (11:59 PM
   *                  when this section has none)
   *   time only   -> this section's day, at that time
   *   both        -> exactly that
   * src: this section's ISO dates. Returns {iso: {field: iso|null}, errors}. */
  function resolveInline(fields, src, entry, tz) {
    src = src || {};
    entry = entry || {};
    var iso = {};
    var errors = [];
    var keep = [];
    fields.forEach(function (f) {
      var e = entry[f] || {};
      var d = String(e.date || '').trim();
      var t = String(e.time || '').trim();
      var base = src[f] || null;
      var baseLocal = isoToLocal(base, tz);
      var label = DATE_LABELS[f] || f;
      // A copy that has no such date keeps having none, unless one is
      // typed in (e.none: what the box showed for it).
      // A date that could not be read there stays exactly as it is.
      if (!d && !t && e.unreadable) { iso[f] = KEEP_DATE; keep.push(f); return; }
      if (!d && !t) { iso[f] = e.none ? null : base; return; }
      var clock = t ? parseClock(t) : null;
      if (t && !clock) { errors.push(label + ': “' + t + '” is not a time'); return; }
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) { errors.push(label + ': not a date'); return; }
      if (!d && !baseLocal) { errors.push(label + ': this section has no date to put that time on; pick a date too'); return; }
      var day = d || baseLocal.slice(0, 10);
      var hm = clock || (baseLocal ? baseLocal.slice(11) : '23:59');
      var local = day + 'T' + hm;
      var out = localToIsoKeeping(local, tz, clock ? null : base);
      if (!out) { errors.push(label + ': not a date'); return; }
      if (!clock && !baseLocal) out = new Date(Date.parse(out) + 59000).toISOString();   // 11:59:59 PM
      iso[f] = out;
    });
    var from = iso.unlock_at || iso.delayed_post_at;
    function after(a, b) { return a && b && a !== KEEP_DATE && b !== KEEP_DATE && Date.parse(a) > Date.parse(b); }
    if (after(from, iso.due_at)) errors.push('Available from is after Due');
    if (after(iso.due_at, iso.lock_at)) errors.push('Due is after Until');
    return { iso: iso, errors: errors, keep: keep };
  }

  /* ------------------------------------------ the editor panel's rows */

  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /** "2026-11-20" -> "Fri, Nov 20" ('' when not a date). */
  function dayLabel(ymd) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || '').trim());
    if (!m) return '';
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return WEEKDAYS[d.getUTCDay()] + ', ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate();
  }

  function sameBox(a, b) {
    a = a || {}; b = b || {};
    return String(a.date || '').trim() === String(b.date || '').trim() &&
      String(a.time || '').trim().toLowerCase() === String(b.time || '').trim().toLowerCase();
  }

  /** What one destination's date will be once Save is pressed.
   * entry: the boxes ({date, time, none, unreadable}); read: what the
   * destination's copy had when the editor opened ({date, time} | {none}
   * | {unreadable}), or null when it has no copy yet.
   * -> {kind, text}: kind is
   *   'inherit'    blank boxes: the same as this class's date
   *   'keep'       the destination's own date, unchanged
   *   'none'       the destination has none and keeps having none
   *   'set'        a date or time typed here
   *   'unreadable' the destination's date could not be read: left as it is */
  function inlineDatePlan(entry, read) {
    var e = entry || {};
    var d = String(e.date || '').trim();
    var t = String(e.time || '').trim();
    var typed = !!(d || t);
    if (!typed && (e.unreadable || (read && read.unreadable))) {
      return { kind: 'unreadable', text: 'couldn’t read its date there, so it stays as it is unless you type one' };
    }
    if (!typed && e.none) return { kind: 'none', text: 'stays without one' };
    if (!typed) return { kind: 'inherit', text: 'same as this class' };
    if (read && !read.unreadable && !read.none && sameBox(e, read)) {
      return { kind: 'keep', text: 'keeps ' + dayLabel(d) + (t ? ' at ' + t : '') };
    }
    var what = d && t ? dayLabel(d) + ' at ' + t
      : (d ? dayLabel(d) + ', at this class’s time' : 'this class’s day at ' + t);
    return { kind: 'set', text: 'set to ' + what };
  }

  /** One destination row before Save: what happens to its item, and its
   * due date. row: {on, entry, read}; existing: {differs} | null when it
   * has no copy; unknown: whether that class could not be checked.
   * -> {action, actionKind, due: inlineDatePlan(...) | null} */
  function inlineRowSummary(row, existing, field, unknown) {
    row = row || {};
    if (!row.on) return { action: 'Not copied', actionKind: 'off', due: null };
    var action, kind;
    if (existing && existing.differs) { kind = 'dates'; action = 'Edited there: keeps its own version, only its dates change'; }
    else if (existing) { kind = 'update'; action = 'Has it already: updated to this version'; }
    else if (unknown) { kind = 'unknown'; action = 'Couldn’t check that course: gets a copy, or its copy is updated'; }
    else { kind = 'new'; action = 'Gets a new copy'; }
    var due = field ? inlineDatePlan((row.entry || {})[field], (row.read || {})[field] || null) : null;
    return { action: action, actionKind: kind, due: due };
  }

  /** One destination after Save, from what the banner knows about it:
   * line: {error, step, result, mode, skipped}. -> {state, label, detail}
   *   state: 'working' | 'copying' | 'copied' | 'updated' | 'dates' |
   *          'date-failed' | 'failed' | 'unknown'
   * The copy existing is what "copied" means: never "published", which
   * only Canvas's own record of what students can see may say. */
  function inlineOutcome(line) {
    line = line || {};
    var r = line.result;
    if (line.unknown) return { state: 'unknown', label: 'Check that course', detail: line.unknown };
    if (line.error) return { state: 'failed', label: 'Not copied', detail: line.error };
    if (!r) return { state: 'working', label: line.step || 'Waiting', detail: '' };
    if (r.pending) return { state: 'copying', label: 'Still copying', detail: r.error || '' };
    // A refused update still names the item it was meant for (destId):
    // only Canvas's success says it changed.
    if (!r.ok) {
      var not = line.mode === 'keep' ? 'Dates not updated' : (line.mode === 'update' ? 'Not updated' : 'Not copied');
      return { state: 'failed', label: not, detail: r.error || 'Canvas did not make the copy.' };
    }
    var base = line.mode === 'keep' ? 'Dates updated' : (line.mode === 'update' ? 'Updated' : 'Copied');
    if (r.dates === 'failed') return { state: 'date-failed', label: base + ' · due date not set', detail: r.error || '' };
    // Left alone on purpose (assigned to particular students or sections
    // there, checkpoints): not a date update, and retrying won't change it.
    if (r.dates === 'skipped') {
      return { state: 'date-skipped', label: line.mode === 'keep' ? 'Dates left unchanged' : base + ' · due date left unchanged',
        detail: (r.warnings || []).filter(function (w) { return /dates left as copied/.test(w); })[0] || '' };
    }
    return { state: line.mode === 'keep' ? 'dates' : (line.mode === 'update' ? 'updated' : 'copied'), label: base, detail: r.error || '' };
  }

  /** The banner's headline, from the same outcomes its rows show.
   * outcomes: [inlineOutcome]; final: whether every row is settled. */
  function inlineHeadline(outcomes, title) {
    var n = outcomes.length;
    var count = function (states) { return outcomes.filter(function (o) { return states.indexOf(o.state) >= 0; }).length; };
    var there = count(['copied', 'updated', 'dates', 'date-failed', 'date-skipped']);
    var working = count(['working']);
    var copying = count(['copying']);
    var failed = count(['failed']);
    var unknown = count(['unknown']);
    var dateBad = count(['date-failed']);
    var dateSkipped = count(['date-skipped']);
    var cls = function (k) { return k + ' ' + (k === 1 ? 'class' : 'classes'); };
    var what = title ? '“' + title + '”' : 'it';
    if (working) return { text: 'Copying ' + what + ' to ' + cls(n) + '…', final: false, ok: false };
    var parts = [];
    if (copying) parts.push(copying + ' still copying');
    if (dateBad) parts.push(dateBad + ' due date' + (dateBad === 1 ? '' : 's') + ' not set');
    if (dateSkipped) parts.push(dateSkipped + ' due date' + (dateSkipped === 1 ? '' : 's') + ' left unchanged');
    if (unknown) parts.push(unknown + ' to check');
    if (failed) parts.push(failed + ' not copied');
    var text = (there === n ? 'Copied ' + what + ' to ' + cls(n) : 'Copied to ' + there + ' of ' + cls(n)) +
      (parts.length ? ' · ' + parts.join(' · ') : '');
    return { text: text, final: true, ok: there === n && !dateBad && !dateSkipped };
  }

  /** How far one class's copy has got, 0..1, for the progress bar.
   * step: the runner's step text; result: its outcome once known. Only a
   * rough guide: Canvas's own copy is the long part, so it sits mid-way. */
  function copyFraction(step, result) {
    if (result) return result.pending ? 0.6 : 1;
    if (!step || /^Waiting/.test(step)) return 0;
    if (/^Canvas is copying/.test(step)) return 0.45;
    if (/^(Setting dates|Updating dates|Class note|Finding the copy)/.test(step)) return 0.8;
    return 0.2;
  }

  /** The copy's state at a glance, shared by the dialog and the page banner:
   * a badge (spinning ring, then a check or "!") and a bar along the bottom.
   * phase: 'running' | 'done' | 'attention'; frac: 0..1. No words: the
   * headline beside it says what is happening. */
  function copyBadgeHtml() {
    return '<span class="cgp-copyprog__badge" aria-hidden="true"><svg viewBox="0 0 24 24">' +
      '<circle class="cgp-copyprog__track" cx="12" cy="12" r="10"/>' +
      '<circle class="cgp-copyprog__arc" cx="12" cy="12" r="10"/>' +
      '<path class="cgp-copyprog__check" d="M7 12.5l3.2 3.2L17 9"/>' +
      '<path class="cgp-copyprog__bang" d="M12 7v6.2M12 16.6v.2"/></svg></span>';
  }
  function copyBarHtml(frac) {
    var pct = Math.round(Math.max(0, Math.min(1, frac || 0)) * 100);
    return '<span class="cgp-copyprog__bar" aria-hidden="true"><span class="cgp-copyprog__fill" style="width:' + pct + '%"></span></span>';
  }
  /** A spinner restarts when its element is redrawn; starting it part-way
   * round, by the clock, keeps every redraw in step with the last. */
  function spinDelay() { return '--cgp-spin-delay:-' + (Date.now() % 1000) + 'ms'; }

  /** While a copy runs, leaving the page (a link, Back, closing the tab)
   * asks first: the copy is driven from this page, and leaving part-way
   * can leave a class with a half set-up copy. Chrome shows its own "Leave
   * site?" question; a page may not word it. Each running copy holds the
   * page under its own key; the question stops once none is held.
   * Chrome only asks once the teacher has clicked or typed on the page. */
  var leaveHolds = {};
  function onLeave(e) { e.preventDefault(); e.returnValue = ''; return ''; }
  function holdPage(key, on) {
    var w = typeof window !== 'undefined' ? window : null;
    if (!w || typeof w.addEventListener !== 'function') return;
    var was = Object.keys(leaveHolds).length > 0;
    if (on) leaveHolds[key] = true; else delete leaveHolds[key];
    var now = Object.keys(leaveHolds).length > 0;
    if (now && !was) w.addEventListener('beforeunload', onLeave);
    else if (!now && was) w.removeEventListener('beforeunload', onLeave);
  }
  function pageHeld() { return Object.keys(leaveHolds).length > 0; }

  /** The reminder beside a running copy's headline. */
  function stayHtml() { return '<span class="cgp-copyprog__stay">Keep this page open</span>'; }

  CGP.sectionSync = {
    editPageFromPath: editPageFromPath,
    resolveInline: resolveInline,
    KEEP_DATE: KEEP_DATE,
    dayLabel: dayLabel,
    inlineDatePlan: inlineDatePlan,
    inlineRowSummary: inlineRowSummary,
    inlineOutcome: inlineOutcome,
    inlineHeadline: inlineHeadline,
    copyFraction: copyFraction,
    copyBadgeHtml: copyBadgeHtml,
    copyBarHtml: copyBarHtml,
    spinDelay: spinDelay,
    holdPage: holdPage,
    pageHeld: pageHeld,
    stayHtml: stayHtml,
    TYPES: TYPES,
    DATE_LABELS: DATE_LABELS,
    dateFields: dateFields,
    cleanGroups: cleanGroups,
    groupFor: groupFor,
    siblings: siblings,
    setGroup: setGroup,
    baseName: baseName,
    suggestSiblings: suggestSiblings,
    copyRequest: copyRequest,
    copyRequestMany: copyRequestMany,
    batchTasks: batchTasks,
    settingsOf: settingsOf,
    settingsSig: settingsSig,
    settingsDiff: settingsDiff,
    settingsBody: settingsBody,
    settingsPairs: settingsPairs,
    settingsStillAre: settingsStillAre,
    wordDiff: wordDiff,
    compareFull: compareFull,
    moduleDrift: moduleDrift,
    safeDecode: safeDecode,
    migrationState: migrationState,
    latestCopyFrom: latestCopyFrom,
    destIdFor: destIdFor,
    srcIdFor: srcIdFor,
    itemRef: itemRef,
    itemApiPath: itemApiPath,
    itemHtmlPath: itemHtmlPath,
    isoToLocal: isoToLocal,
    localToIso: localToIso,
    localToIsoKeeping: localToIsoKeeping,
    shiftLocal: shiftLocal,
    withTime: withTime,
    parseClock: parseClock,
    CLASS_PREFS_KEY: CLASS_PREFS_KEY,
    CLASS_PREFS_BYTES: CLASS_PREFS_BYTES,
    fitClassPrefs: fitClassPrefs,
    classPrefsFor: classPrefsFor,
    checkDates: checkDates,
    sameInstant: sameInstant,
    datesWrite: datesWrite,
    noteHtml: noteHtml,
    splitNote: splitNote,
    withNote: withNote,
    withNoteBlock: withNoteBlock,
    htmlToText: htmlToText,
    fingerprint: fingerprint,
    compareCopy: compareCopy,
    defaultReplace: defaultReplace,
    changeSide: changeSide,
    invertMapping: invertMapping,
    translateLinks: translateLinks,
    titleBody: titleBody,
    lookalike: lookalike,
    trackKey: trackKey,
    moduleIndex: moduleIndex,
    destModuleFor: destModuleFor,
    moduleLinks: moduleLinks,
    linkPlan: linkPlan,
    linkItemBody: linkItemBody,
    toItem: toItem,
    moduleChildren: moduleChildren,
    itemFromPath: itemFromPath
  };
})();
