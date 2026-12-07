/* Gradebook+ - copying items to linked sections: what is there now,
 * and doing the copy.
 *
 * survey()  looks at each linked section before anything is written: is the
 *           item already there (and was that copy changed there since?), is
 *           there a same-titled item from somewhere else that a copy would
 *           duplicate, which module and assignment group a copy belongs in.
 * run()     copies one item into one section and then gives the copy that
 *           section's dates, note and published state.
 *
 * The order inside run() is what makes it reliable:
 *   1. Canvas's own selective course copy (core/section-sync.js copyRequest).
 *   2. Wait for that job to finish - Canvas runs copies into one course one
 *      at a time, so a job can sit queued behind another.
 *   3. Ask Canvas where the copy is (asset_id_mapping). Never guessed from a
 *      title: a section can hold another item with the same name.
 *   4. Dates, through the same date_details call Canvas's Assign To tray
 *      makes; the note; the published state. Each step is checked, and one
 *      that Canvas refuses is reported against that section and item.
 * A job is written to this computer (chrome.storage.local) as soon as Canvas
 * has accepted it, and removed only once step 4 is done, so a tab closed
 * while Canvas is still copying finishes the job the next time a Canvas
 * course page opens (resumePending) - at once if the job is recent, else
 * only once the teacher says "Finish now", since they may have changed the
 * copy by hand meanwhile. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.SectionCopier) return;

  var JOB_PREFIX = 'cgp.sections.job.';
  var FP_PREFIX = 'cgp.sections.fp.';
  var JOB_MAX_AGE_MS = 3 * 24 * 3600 * 1000;
  var CLAIM_MS = 2 * 60 * 1000;
  // A job left by a closed tab is finished on the next course page without
  // asking only while it is this fresh. An older one sets dates, a note and
  // the published state on a copy the teacher may have changed by hand
  // since, so they are asked first (resumePending's `waiting`), and asked
  // again no more often than OFFER_AGAIN_MS until the job expires.
  var ASK_AFTER_MS = 30 * 60 * 1000;
  var OFFER_AGAIN_MS = 6 * 3600 * 1000;
  // Claiming a job is "write the claim, wait, read it back": storage has no
  // compare-and-set, and two tabs restored together would otherwise both
  // read the job as free and both finish it. The last claim written wins,
  // and both tabs read back the same winner.
  var CLAIM_SETTLE_MS = 300;

  function S() { return CGP.sectionSync; }

  /* chrome.storage.local, or an in-memory stand-in (tests, or a page with no
   * extension storage). One key per job and per tracked copy, so two tabs
   * never overwrite each other's entries. */
  function defaultStore() {
    var local = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
    if (local) {
      // Once the extension is updated or reloaded, this tab's storage calls
      // throw ("Extension context invalidated") instead of rejecting: turned
      // into rejections, so every caller's .catch sees them.
      var call = function (fn) {
        try { return Promise.resolve(fn()); } catch (e) { return Promise.reject(e); }
      };
      return {
        get: function (key) { return call(function () { return local.get(key); }).then(function (r) { return r || {}; }); },
        set: function (obj) { return call(function () { return local.set(obj); }); },
        remove: function (keys) { return call(function () { return local.remove(keys); }); }
      };
    }
    var mem = {};
    return {
      get: function (key) {
        if (key === null) return Promise.resolve(Object.assign({}, mem));
        var out = {};
        [].concat(key).forEach(function (k) { if (k in mem) out[k] = mem[k]; });
        return Promise.resolve(out);
      },
      set: function (obj) { Object.assign(mem, obj); return Promise.resolve(); },
      remove: function (keys) { [].concat(keys).forEach(function (k) { delete mem[k]; }); return Promise.resolve(); }
    };
  }

  function SectionCopier(opts) {
    opts = opts || {};
    this.api = opts.api;
    this.origin = opts.origin || (typeof location !== 'undefined' ? location.origin : '');
    this.store = opts.store || defaultStore();
    this.sleep = opts.sleep || CGP.util.sleep;
    this.now = opts.now || function () { return Date.now(); };
    this.pollMs = opts.pollMs || 1500;
    this.maxWaitMs = opts.maxWaitMs || 20 * 60 * 1000;
    this.tabId = Math.random().toString(36).slice(2);
    // Jobs this tab is finishing right now: resumePending leaves them alone.
    this.active = {};
    // Has this tab been cut off from the extension (updated or reloaded)?
    this.isOrphaned = opts.isOrphaned || function () {
      try { return typeof chrome !== 'undefined' && !!chrome.runtime && !chrome.runtime.id; } catch (e) { return true; }
    };
  }

  /* A tab cut off from the extension can still reach Canvas, but can no
   * longer record a copy's progress: carrying on, it would finish a copy
   * whose job record stays behind, and the next course page would set the
   * copy up a second time. So it stops at the next safe point and leaves
   * the job, still saved, for that page to finish (resumePending). */
  var ORPHANED_MSG = 'Gradebook+ was updated while Canvas was copying this. It will finish setting it up the next time you open a Canvas course page.';
  function orphanedError() {
    var e = new Error(ORPHANED_MSG);
    e.orphaned = true;
    return e;
  }

  var P = SectionCopier.prototype;

  function describe(err, fallback) {
    if (err && err.status === 404) return (fallback || 'Canvas could not find it') + ' (Canvas 404).';
    var msg = CGP.util.describeApiError(err, { fallback: fallback });
    if (err && err.canvasMessage && msg.indexOf(err.canvasMessage) < 0 && !CGP.util.isPermissionDeniedError(err)) {
      msg += ' Canvas said: ' + err.canvasMessage;
    }
    return msg;
  }

  /* ------------------------------------------------------------- survey */

  /* What every linked section has, for every chosen item. Nothing is
   * written. Per destination:
   *   {courseId, error, mappingFrom, items: {itemKey: {...}}}
   * and per item in it:
   *   {destId, status: 'new'|'restore'|'same'|'stale'|'edited'|'differs',
   *    note, lookalike, module, assignmentGroupId, groupMissing}
   * `source` carries what is read once from the source course. */
  P.survey = function (srcCourseId, items, destCourseIds, opts) {
    var self = this;
    opts = opts || {};
    var sync = S();
    var src = { modules: null, groups: null };
    var needModules = !!opts.placeInModules && items.some(function (it) { return sync.TYPES[it.type].insert; });
    var needGroups = items.some(function (it) { return it.type === 'assignment' || it.type === 'quiz' || (it.type === 'discussion' && it.graded); });

    var sourceReads = Promise.all([
      needModules ? this.api.modulesWithItems(srcCourseId).catch(function () { return null; }) : null,
      needGroups ? this.api.assignmentGroups(srcCourseId).catch(function () { return null; }) : null,
      Promise.all(items.map(function (it) { return self.ensureSourceHtml(srcCourseId, it); }))
    ]).then(function (r) {
      src.modules = r[0];
      src.groups = r[1];
      src.moduleIndex = r[0] ? sync.moduleIndex(r[0]) : null;
    });

    return sourceReads.then(function () {
      var gate = CGP.util.pool(3);
      return Promise.all(destCourseIds.map(function (destId) {
        return gate(function () { return self.surveyOne(srcCourseId, items, String(destId), src, opts); });
      }));
    }).then(function (dests) { return { source: src, dests: dests }; });
  };

  /* The source item's instructions, read once (lists leave them out). */
  P.ensureSourceHtml = function (srcCourseId, item) {
    if (!S().TYPES[item.type].body || item.htmlLoaded) return Promise.resolve(item);
    return this.api.sectionItem(srcCourseId, item.type, item.id).then(function (o) {
      var full = S().toItem(item.type === 'announcement' ? 'discussion' : item.type, o);
      if (full) {
        item.html = full.html;
        // The settings a copy carries (points, attempts...), compared too.
        if (full.settings !== undefined) item.settings = full.settings;
      }
      item.htmlLoaded = true;
      return item;
    }, function () { return item; });
  };

  P.surveyOne = function (srcCourseId, items, destId, src, opts) {
    var self = this;
    var sync = S();
    var out = { courseId: destId, error: null, mappingFrom: null, items: {} };
    var mapping = {};
    var cache = {};
    function listOf(type) {
      if (!cache[type]) cache[type] = self.api.courseItems(destId, type).catch(function () { return []; });
      return cache[type];
    }

    return this.api.contentMigrations(destId).then(function (migs) {
      var last = sync.latestCopyFrom(migs, srcCourseId);
      if (!last) return null;
      out.mappingFrom = String(last.id);
      return self.api.assetIdMapping(destId, last.id).then(function (m) { mapping = m || {}; });
    }).then(function () {
      var reads = [];
      // Items here that are that class's copies: copying one back would
      // give that class a second one (Canvas's copy only goes one way).
      reads.push(self.mappingFor(srcCourseId, destId).then(function (m) { out.back = m || {}; }, function () { out.back = {}; }));
      if (src.moduleIndex) reads.push(listOf('module').then(function (mods) { out.modules = mods; }));
      if (src.groups) reads.push(self.api.assignmentGroups(destId).then(function (g) { out.groups = g || []; }, function () { out.groups = null; }));
      return Promise.all(reads);
    }).then(function () {
      return Promise.all(items.map(function (item) {
        return self.surveyItem(srcCourseId, item, destId, mapping, src, out, listOf, opts).then(function (info) {
          out.items[item.type + ':' + item.id] = info;
        });
      }));
    }).then(function () {
      out.mapping = mapping;
      return out;
    }, function (err) {
      out.error = CGP.util.isPermissionDeniedError(err)
        ? 'You can’t add content to this course in Canvas (your role there may not allow it, or the course may have ended).'
        : describe(err, 'Couldn’t read this class from Canvas');
      return out;
    });
  };

  P.surveyItem = function (srcCourseId, item, destCourseId, mapping, src, dest, listOf, opts) {
    var self = this;
    var sync = S();
    var info = { destId: null, status: 'new', note: '', lookalike: null, module: null, moduleWanted: null, assignmentGroupId: null, groupMissing: null };

    // Module placement for a first copy (a copy already there stays put).
    if (src.moduleIndex && sync.TYPES[item.type].insert) {
      var key = item.type + ':' + item.id;
      var places = src.moduleIndex[key] || (item.url ? src.moduleIndex['pageurl:' + item.url] : null) || [];
      if (places.length) {
        info.moduleWanted = places[0].moduleName;
        info.module = sync.destModuleFor(places[0], mapping, dest.modules || []);
      }
    }
    // Assignment group for a first copy, matched by name.
    if (src.groups && item.assignmentGroupId && dest.groups) {
      var sg = src.groups.filter(function (g) { return String(g.id) === String(item.assignmentGroupId); })[0];
      if (sg) {
        var want = String(sg.name || '').trim().toLowerCase();
        var dg = dest.groups.filter(function (g) { return String(g.name || '').trim().toLowerCase() === want; });
        if (dg.length === 1) info.assignmentGroupId = String(dg[0].id);
        else info.groupMissing = sg.name || '';
      }
    }

    var destId = sync.destIdFor(mapping, item.type, item.id);
    if (item.type === 'module' && destId) return this.surveyModule(srcCourseId, item, destCourseId, destId, mapping, info);
    var cameFrom = !destId && item.type !== 'module' ? sync.srcIdFor(dest.back, item.type, item.id) : null;
    var originCheck = !cameFrom ? Promise.resolve(false) : this.api.sectionItem(destCourseId, item.type, cameFrom).then(function (o) {
      return !!o && o.workflow_state !== 'deleted';
    }, function () { return false; });
    return originCheck.then(function (isCopy) {
      if (isCopy) return self.surveyOrigin(srcCourseId, item, destCourseId, String(cameFrom), info);
      return self.surveyCopy(srcCourseId, item, destCourseId, destId, mapping, info, listOf);
    });
  };

  /* The item here is that class's copy: the class has the item this one was
   * copied from. Canvas's copy only goes one way (copying back would give
   * that class a second one), so updating it there writes this version onto
   * it instead (runBack). For the teacher it is the same as any other class
   * that already has it: same, newer here, newer there or different.
   * info.origin marks it, so the run takes the other road. */
  P.surveyOrigin = function (srcCourseId, item, destCourseId, origId, info) {
    var self = this;
    var sync = S();
    info.origin = { srcId: origId };
    info.destId = origId;
    var ref = { type: item.type, id: origId };
    return this.compare(destCourseId, ref, srcCourseId, item.id).then(function (cmp) {
      if (!cmp.side) { info.status = 'differs'; return info; }
      var there = cmp.orig;
      info.destTitle = there.title;
      info.destDates = there.dates || {};
      info.destPublished = there.published;
      info.note = sync.splitNote(there.html || '').note;
      info.destHtml = sync.splitNote(there.html || '').html;
      info.destSettings = there.settings;
      info.destUpdatedAt = there.updatedAt || null;
      info.diffs = sync.settingsDiff(item.settings || cmp.copy.settings, there.settings);
      // Seen from here: this item is the copy, so "the copy changed" is
      // newer here, "the original changed" newer there.
      var side = cmp.side;
      if (side === 'same') info.status = info.diffs.length ? 'differs' : 'same';
      else if (side === 'copy') info.status = 'stale';
      else if (side === 'unknown') info.status = 'differs';
      else info.status = 'edited';
      info.textStatus = side === 'same' ? 'same' : info.status;
      if (sync.TYPES[item.type].datesVia === 'details' && sync.dateFields(item).length) {
        return self.api.dateDetails(destCourseId, item.type, origId).then(function (dd) {
          var got = {};
          sync.dateFields(item).forEach(function (f) { got[f] = (dd && dd[f]) || null; });
          info.destDates = got;
          return info;
        }, function () { if (item.type === 'page') info.destDates = null; return info; });
      }
      return info;
    }, function () { info.status = 'differs'; return info; });
  };

  /* Update the item a class has that this one was copied from (see
   * surveyOrigin): this version's title and instructions (and an
   * assignment's settings) are written onto it, with a backup for Undo,
   * then its dates. Same result shape as a copy; never rejects. */
  P.runBack = function (task, onStep) {
    var self = this;
    var result = freshResult();
    onStep = onStep || function () {};
    var origRef = { type: task.item.type, id: task.destId };
    onStep('Reading both versions');
    return this.planBack(task.destCourseId, origRef, task.srcCourseId, task.item.id).then(function (plan) {
      return self.applyBack(plan, { title: true, settings: true }, onStep).then(function (r) {
        result.ok = r.ok;
        result.error = r.error;
        result.warnings = r.warnings.slice();
        result.url = r.url;
        result.destId = String(task.destId);
        result.undo = { origCourse: plan.origCourse, type: plan.type, origId: plan.origId };
        if (!r.ok) return result;
        onStep('Setting dates');
        return self.applyDates(task.destCourseId, task.item, task.destId, task.dates || {}, result).then(function (dates) {
          result.dates = dates;
          var p = task.publish || 'match';
          if (p === 'keep' || task.item.type === 'announcement' || plan.orig.published === undefined) return null;
          var want = p === 'published' ? true : (p === 'unpublished' ? false : !!task.item.published);
          if (!!plan.orig.published === want) return null;
          return self.api.setItemPublished(task.destCourseId, task.item.type, task.destId, want).then(null, function (err) {
            result.warnings.push((want ? 'Not published' : 'Still published') + ' there: ' + describe(err, 'Canvas refused'));
          });
        }).then(function () { return result; });
      });
    }, function (err) {
      result.error = describe(err, 'Couldn’t read both versions from Canvas');
      return result;
    }).then(null, function (err) {
      // A later step failed after the original was written: say so, and
      // keep Undo; runPlan's chain for this class must go on either way.
      if (result.ok) result.warnings.push('Updated, but a later step failed: ' + describe(err, 'Canvas refused') + ' Check it there.');
      else result.error = result.error || describe(err, 'Canvas refused the update');
      return result;
    });
  };

  P.surveyCopy = function (srcCourseId, item, destCourseId, destId, mapping, info, listOf) {
    var self = this;
    var sync = S();
    if (!destId) {
      return listOf(item.type).then(function (list) {
        var mine = (list || []).map(function (o) { return sync.toItem(item.type, o) || { title: o.title || o.name }; });
        var hit = sync.lookalike(mine, item.title);
        if (hit) info.lookalike = { id: hit.id, title: hit.title };
        return info;
      });
    }
    info.destId = destId;
    return this.api.sectionItem(destCourseId, item.type, destId).then(function (o) {
      // Canvas keeps a deleted copy in its records (and its mapping); copying
      // again restores it. Reading one answers 404, or reports it deleted.
      if (!o || o.workflow_state === 'deleted') { info.status = 'restore'; return info; }
      var d = sync.toItem(item.type === 'announcement' ? 'discussion' : item.type, o) || {};
      info.destTitle = d.title;
      info.destDates = d.dates || {};
      info.destPublished = d.published;
      // The copy's dates as Canvas's Assign To has them - the same place
      // they are written - so updating it starts from that section's own.
      var pageDates = sync.TYPES[item.type].datesVia === 'details' && sync.dateFields(item).length
        ? self.api.dateDetails(destCourseId, item.type, destId).then(function (dd) {
          var got = {};
          sync.dateFields(item).forEach(function (f) { got[f] = (dd && dd[f]) || null; });
          info.destDates = got;
        }, function () { if (item.type === 'page') info.destDates = null; })
        : Promise.resolve();
      if (!sync.TYPES[item.type].body) { info.status = 'same'; return pageDates.then(function () { return info; }); }
      var split = sync.splitNote(d.html || '');
      info.note = split.note;
      // What that class has, to show beside this version.
      info.destHtml = split.html;
      info.destSettings = d.settings;
      info.destUpdatedAt = o.updated_at || null;
      return pageDates.then(function () { return self.record(srcCourseId, item, destCourseId); }).then(function (rec) {
        var cmp = sync.compareFull({ html: item.html || '', settings: item.settings }, { html: d.html || '', settings: d.settings }, rec);
        info.status = cmp.status;
        info.textStatus = cmp.text;
        info.settingsStatus = cmp.settings;
        info.diffs = cmp.diffs;
        return info;
      });
    }, function (err) {
      if (err && err.status === 404) { info.status = 'restore'; return info; }
      throw err;
    });
  };

  /* Copying a module again copies everything in it again, so a module's
   * copy counts as changed there when any of its items' copies was. */
  P.surveyModule = function (srcCourseId, item, destCourseId, destId, mapping, info) {
    var self = this;
    var sync = S();
    info.destId = destId;
    return this.api.sectionItem(destCourseId, 'module', destId).then(function (o) {
      if (!o || o.workflow_state === 'deleted') { info.status = 'restore'; return info; }
      info.destTitle = o.name;
      // The module's own unlock date in that section, so updating the copy
      // starts from it (seedDates) instead of resetting it to this one's.
      info.destDates = { unlock_at: o.unlock_at || null };
      var kids = (item.children || []).filter(function (c) { return sync.TYPES[c.type].body; });
      return Promise.all(kids.map(function (c) {
        var cid = sync.destIdFor(mapping, c.type, c.id);
        if (!cid) return null;
        return self.api.sectionItem(destCourseId, c.type, cid).then(function (co) {
          var d = sync.toItem(c.type, co) || {};
          info.childDates = info.childDates || {};
          info.childDates[c.type + ':' + c.id] = d.dates || {};
          var dates = self.api.dateDetails(destCourseId, c.type, cid).then(function (dd) {
            var got = {};
            sync.dateFields(d.type ? d : c).forEach(function (f) { got[f] = (dd && dd[f]) || null; });
            info.childDates[c.type + ':' + c.id] = got;
          }, function () { /* the item's own fields stand */ });
          var note = sync.splitNote(d.html || '').note;
          if (note) (info.childNotes = info.childNotes || {})[c.type + ':' + c.id] = note;
          // Text AND settings: copying the module again overwrites both, so
          // points or attempts changed there must stop it as surely as text.
          return dates.then(function () { return self.record(srcCourseId, c, destCourseId); }).then(function (rec) {
            var st = sync.compareFull({ html: c.html || '', settings: c.settings }, { html: d.html || '', settings: d.settings }, rec).status;
            return (st === 'edited' || st === 'differs') ? { title: c.title, status: st } : null;
          });
        }, function () { return null; });
      })).then(function (changed) {
        changed = changed.filter(Boolean);
        info.changedChildren = changed.map(function (c) { return c.title; });
        info.status = !changed.length ? 'same'
          : (changed.some(function (c) { return c.status === 'edited'; }) ? 'edited' : 'differs');
        return self.moduleShape(srcCourseId, item, destCourseId, destId, mapping).then(function (drift) {
          if (!drift) return info;
          info.drift = drift;
          // Items added here since the module was copied: copying it again
          // adds them there (and leaves anything that class added alone).
          if (drift.missing.length && info.status === 'same') info.status = 'stale';
          return info;
        });
      });
    }, function (err) {
      if (err && err.status === 404) { info.status = 'restore'; return info; }
      throw err;
    });
  };

  /* A module's items here against its copy's there (moduleDrift), or null
   * when either list cannot be read. */
  P.moduleShape = function (srcCourseId, item, destCourseId, destId, mapping) {
    var api = this.api;
    if (!api.moduleItems) return Promise.resolve(null);
    var src = item.moduleItems || item.items;
    var srcRead = Array.isArray(src) ? Promise.resolve(src) : api.moduleItems(srcCourseId, item.id);
    return Promise.all([srcRead, api.moduleItems(destCourseId, destId)]).then(function (r) {
      if (!Array.isArray(r[0]) || !Array.isArray(r[1])) return null;
      return S().moduleDrift(r[0], r[1], mapping);
    }, function () { return null; });
  };

  /* ---------------------------------------------------- copy fingerprints */

  /* The record of each copy - a fingerprint of its instructions as copied -
   * is kept in two places: this computer (chrome.storage.local), and the
   * teacher's own Canvas user data (custom_data), so a copy made on one
   * computer is recognised on every other. Canvas's is the one that counts
   * when both exist and differ (the newer of the two wins); a computer that
   * cannot reach it still has its own. Scope: fp/<src>/<type>_<id>/<dest>. */
  P.trackKey = function (srcCourseId, item, destCourseId) {
    return FP_PREFIX + S().trackKey(this.origin, srcCourseId, item.type, item.id, destCourseId);
  };

  function recordScope(srcCourseId, item, destCourseId) {
    return 'fp/' + encodeURIComponent(String(srcCourseId)) + '/' + item.type + '_' + encodeURIComponent(String(item.id)) +
      (destCourseId === undefined ? '' : '/' + encodeURIComponent(String(destCourseId)));
  }

  /* Every record of one source item, all destinations: {destCourseId: rec}.
   * One Canvas read per item per page, shared by every look at it. */
  P.records = function (srcCourseId, item) {
    var self = this;
    var memo = this._records || (this._records = {});
    var key = srcCourseId + '|' + item.type + ':' + item.id;
    if (memo[key]) return memo[key];
    var canvas = this.api && this.api.customData
      ? this.api.customData(recordScope(srcCourseId, item))
      : Promise.resolve(null);
    memo[key] = canvas.then(function (remote) {
      return { ok: true, recs: remote && typeof remote === 'object' ? remote : {} };
    }, function () {
      delete memo[key]; // a failed read is asked again next time
      return { ok: false, recs: {} };
    });
    return memo[key];
  };

  P.record = function (srcCourseId, item, destCourseId) {
    var k = this.trackKey(srcCourseId, item, destCourseId);
    var local = this.store.get(k).then(function (r) { return (r && r[k]) || null; }, function () { return null; });
    return Promise.all([local, this.records(srcCourseId, item)]).then(function (r) {
      var mine = r[0];
      var theirs = r[1].recs[String(destCourseId)];
      // Canvas's record is the shared one, whatever each computer's clock
      // says; this computer's stands in only where Canvas has none, or
      // could not be asked, or never received this computer's last write.
      if (theirs !== undefined && !(mine && mine.unshared)) return theirs || null;
      return mine;
    });
  };

  P.baseline = function (srcCourseId, item, destCourseId) {
    return this.record(srcCourseId, item, destCourseId).then(function (rec) { return (rec && rec.fp) || null; });
  };

  /* settings: the copy's settings as copied (settingsOf), so a later look
   * can tell which side changed its points or attempts, as for its text. */
  P.remember = function (srcCourseId, item, destCourseId, destId, html, settings) {
    var rec = { fp: S().fingerprint(html || ''), destId: String(destId), at: this.now() };
    var sig = S().settingsSig(settings);
    if (sig !== null && sig !== '') rec.sig = sig;
    return this.putRecord(srcCourseId, item, destCourseId, rec);
  };

  /* Write (or, with rec null, clear) one copy record in both places. A
   * Canvas write that fails leaves this computer's record marked unshared,
   * so it keeps counting here until a later write reaches Canvas. */
  P.putRecord = function (srcCourseId, item, destCourseId, rec) {
    var self = this;
    var k = this.trackKey(srcCourseId, item, destCourseId);
    if (this._records) delete this._records[srcCourseId + '|' + item.type + ':' + item.id];
    var scope = recordScope(srcCourseId, item, destCourseId);
    var canvas = !this.api || !this.api.setCustomData || (!rec && !this.api.deleteCustomData) ? Promise.resolve(false)
      : (rec ? this.api.setCustomData(scope, rec) : this.api.deleteCustomData(scope)).then(function () { return true; }, function () {
        CGP.diag.warn('sections.recordNotShared');
        return false;
      });
    return canvas.then(function (shared) {
      if (!rec) return self.store.remove(k).catch(function () { return null; });
      var v = {};
      v[k] = shared ? rec : Object.assign({ unshared: true }, rec);
      return self.store.set(v).catch(function () { return null; });
    }).then(function () { return rec; });
  };

  /* ---------------------------------------------------------------- run */

  /* task: {
   *   srcCourseId, destCourseId, item, mode: 'copy' | 'keep',
   *   dates: {field: iso|null},              (the item's own dates)
   *   children: [{type, id, title, dates}],  (a module's items)
   *   note: string,                          (this section's note; '' none)
   *   publish: 'match' | 'published' | 'unpublished',
   *   module: {id, position} | null,         (first copy only)
   *   assignmentGroupId: string | null,      (first copy only)
   *   destId: string | null                  (an existing copy, for 'keep')
   * }
   * Resolves {ok, destId, url, warnings, pending, error}; never rejects. */
  P.run = function (task, onStep) {
    onStep = onStep || function () {};
    if (task.mode === 'keep') return this.runKeep(task, onStep);
    // The class this item was copied from: updated in place, never copied
    // back (that would add a second one).
    if (task.origin) return this.runBack(task, onStep);
    return this.runBatch({ tasks: [task] }, function (i, step) { onStep(step); }).then(function (r) { return r[0]; });
  };

  function freshResult() {
    return { ok: false, destId: null, url: null, warnings: [], pending: false, error: null };
  }

  /* A copy kept as that section's own: nothing is copied, only its dates
   * (and note, and an explicit publishing choice) change. */
  P.runKeep = function (task, onStep) {
    var result = freshResult();
    onStep = onStep || function () {};
    if (!task.destId) { result.error = 'There is no copy in this class to update.'; return Promise.resolve(result); }
    onStep('Updating dates');
    return this.finish(task, task.destId, task.mapping || {}, result, onStep).then(function () { return result; }, function (err) {
      result.ok = false;
      result.error = 'Something went wrong: ' + String(err && err.message);
      return result;
    });
  };

  /* Several items into ONE section through one Canvas course copy
   * (section-sync.js batchTasks says which may share one). batch:
   * {tasks, assignmentGroupId}. onStep(i, step) for the i-th task.
   * Resolves one result per task, in order; never rejects. */
  P.runBatch = function (batch, onStep) {
    var self = this;
    var tasks = batch.tasks || [];
    onStep = onStep || function () {};
    var results = tasks.map(function () { return freshResult(); });
    if (!tasks.length) return Promise.resolve(results);
    var each = function (step) { tasks.forEach(function (t, i) { onStep(i, step); }); };
    var body;
    try {
      body = tasks.length === 1
        ? S().copyRequest(tasks[0].srcCourseId, tasks[0].item, { module: tasks[0].module, assignmentGroupId: tasks[0].assignmentGroupId })
        : S().copyRequestMany(tasks[0].srcCourseId, tasks.map(function (t) { return t.item; }), { assignmentGroupId: batch.assignmentGroupId });
    } catch (e) {
      results.forEach(function (r) { r.error = String(e.message); });
      return Promise.resolve(results);
    }
    each(tasks.length === 1 ? 'Starting Canvas’s copy' : 'Starting Canvas’s copy of ' + tasks.length + ' items');
    var dest = tasks[0].destCourseId;
    return this.api.startCourseCopy(dest, body).then(function (mig) {
      if (!mig || !mig.id) {
        results.forEach(function (r) { r.error = 'Canvas did not start the copy.'; });
        return results;
      }
      var job = self.jobFor(tasks, mig.id);
      self.forgetCopies(dest);
      if (self.isOrphaned()) {
        // Cut off just as Canvas started the copy: its job can't be saved,
        // so no later page will finish it either. Said so, not promised.
        results.forEach(function (r) {
          r.error = 'Gradebook+ was updated just as Canvas started this copy, so it couldn’t finish setting it up. ' +
            'Check that class: set the copy’s dates and publish it there if needed.';
        });
        return results;
      }
      return self.saveJob(job).then(function (saved) {
        if (!saved && self.isOrphaned()) {
          // Cut off between the check above and the save: nothing saved.
          results.forEach(function (r) {
            r.error = 'Gradebook+ was updated just as Canvas started this copy, so it couldn’t finish setting it up. ' +
              'Check that class: set the copy’s dates and publish it there if needed.';
          });
          return results;
        }
        return self.continueJob(job, results, onStep);
      });
    }, function (err) {
      // No answer at all (a lost connection, or a write that timed out -
      // see canvas-api.js WRITE_TIMEOUT_MS): Canvas may well have started
      // the copy, so it is neither retried item by item nor worded as a
      // refusal - another start would put a second copy in the class.
      var lost = !!(err && err.network === true);
      var msg = lost
        ? describe(err, 'Canvas didn’t answer') + ' The copy may still have started: check that class before copying again.'
        : describe(err, 'Canvas refused to start the copy');
      // One item Canvas cannot take must not sink the rest: a refused
      // request (not a refused person) is tried again item by item.
      var alone = tasks.length > 1 && !lost && !(err && (err.status === 401 || err.status === 403));
      results.forEach(function (r) { r.error = msg; if (alone) r.retryAlone = true; });
      return results;
    }).then(null, function (err) {
      // Never reached by design; a bug here must still not leave a caller waiting.
      results.forEach(function (r) {
        r.ok = false;
        r.error = r.error || ('Something went wrong: ' + String(err && err.message));
      });
      return results;
    });
  };

  /* Every task, run with the fewest Canvas copies that can carry them: per
   * section, one copy for everything that may share one, a copy of its own
   * for each first copy placed in a module, nothing for a kept copy. Up to
   * three sections at once; inside a section one after another (Canvas
   * queues copies into one course behind each other anyway).
   * onStep(task, step), onResult(task, result). Resolves when all are done;
   * never rejects. */
  P.runPlan = function (tasks, onStep, onResult) {
    var self = this;
    onStep = onStep || function () {};
    onResult = onResult || function () {};
    var byDest = {};
    var order = [];
    (tasks || []).forEach(function (t) {
      var d = String(t.destCourseId);
      if (!byDest[d]) { byDest[d] = []; order.push(d); }
      byDest[d].push(t);
    });
    var gate = CGP.util.pool(3);
    return Promise.all(order.map(function (d) {
      return gate(function () {
        var list = byDest[d];
        // A class whose item this one was copied from is updated by
        // writing onto it, not by a course copy (surveyOrigin).
        var back = list.filter(function (t) { return t.origin && t.mode !== 'keep'; });
        list = list.filter(function (t) { return !(t.origin && t.mode !== 'keep'); });
        var chain = S().batchTasks(list).reduce(function (p, b) {
          return p.then(function () {
            return self.runBatch(b, function (i, step) { onStep(b.tasks[i], step); }).then(function (rs) {
              // A shared copy Canvas failed as a whole: each item on its
              // own, so only the one Canvas cannot take is reported.
              if (rs.length > 1 && rs.every(function (r) { return r.retryAlone; })) {
                return b.tasks.reduce(function (q, t) {
                  return q.then(function () {
                    return self.runBatch({ tasks: [t] }, function (i, step) { onStep(t, step); }).then(function (one) { onResult(t, one[0]); });
                  });
                }, Promise.resolve());
              }
              rs.forEach(function (r, i) { onResult(b.tasks[i], r); });
            });
          });
        }, Promise.resolve());
        chain = back.reduce(function (p, t) {
          return p.then(function () {
            return self.runBack(t, function (step) { onStep(t, step); }).then(function (r) { onResult(t, r); });
          });
        }, chain);
        return list.filter(function (t) { return t.mode === 'keep'; }).reduce(function (p, t) {
          return p.then(function () {
            return self.runKeep(t, function (step) { onStep(t, step); }).then(function (r) { onResult(t, r); });
          });
        }, chain);
      });
    })).then(function () { return null; }, function (err) {
      CGP.diag.error('sections.planFailed', { message: String(err && err.message) });
      return null;
    });
  };

  function jobTasks(job) { return (job && (job.tasks || (job.task ? [job.task] : []))) || []; }

  P.jobFor = function (tasks, migrationId) {
    tasks = [].concat(tasks);
    return {
      id: tasks[0].destCourseId + '-' + migrationId,
      origin: this.origin,
      startedAt: this.now(),
      migrationId: String(migrationId),
      tasks: tasks.map(function (task) {
        return {
          srcCourseId: String(task.srcCourseId), destCourseId: String(task.destCourseId),
          destName: task.destName || '', mode: 'copy',
          item: { type: task.item.type, id: String(task.item.id), title: task.item.title || '', graded: !!task.item.graded,
            published: !!task.item.published, html: task.item.html || '', noDates: !!task.item.noDates,
            newQuiz: !!task.item.newQuiz, url: task.item.url || '' },
          dates: task.dates || {}, children: task.children || [], childNotes: task.childNotes || {},
          note: task.note || '', publish: task.publish || 'match'
        };
      })
    };
  };

  P.saveJob = function (job) {
    job.claimedBy = this.tabId;
    job.claimedAt = this.now();
    var v = {};
    v[JOB_PREFIX + job.id] = job;
    // true once saved, false when it could not be (never rejects).
    return this.store.set(v).then(function () { return true; }, function () { return false; });
  };

  P.dropJob = function (job) {
    return this.store.remove(JOB_PREFIX + job.id).catch(function () { return null; });
  };

  /* Wait for Canvas's copy job, find each copy, apply its section's
   * settings. results: one per task of the job (filled in). A task whose
   * copy is done is taken off the saved job at once, so a tab closed half
   * way through a batch leaves only what is left to do. */
  P.continueJob = function (job, results, onStep, opts) {
    var self = this;
    var tasks = jobTasks(job);
    opts = opts || {};
    onStep = onStep || function () {};
    var each = function (step) { tasks.forEach(function (t, i) { onStep(i, step); }); };
    var all = function (fn) { results.forEach(fn); return results; };
    if (!tasks.length) return this.dropJob(job).then(function () { return results; });
    var dest = tasks[0].destCourseId;
    var jobId = job.id;
    self.active[jobId] = true;
    var release = function (x) { delete self.active[jobId]; return x; };
    each('Canvas is copying');
    return this.waitFor(dest, job.migrationId, opts.maxWaitMs || this.maxWaitMs, job).then(function (mig) {
      var state = S().migrationState(mig);
      if (state === 'running') {
        return all(function (r) {
          r.pending = true;
          r.error = 'Canvas is still copying this. Gradebook+ will finish setting its dates the next time you open a Canvas course page.';
        });
      }
      if (state !== 'completed') {
        return self.issues(dest, job.migrationId).then(function (issues) {
          var msg = 'Canvas could not copy it' + (issues.length ? ': ' + issues.slice(0, 2).join(' ') : '.');
          all(function (r) { r.error = msg; if (tasks.length > 1) r.retryAlone = true; });
          return self.dropJob(job).then(function () { return results; });
        });
      }
      each('Finding the copy');
      // A migration list read while this copy was still running (an item
      // page in another tab, say) must not hide the finished copy.
      self.forgetCopies(dest);
      return Promise.all([
        self.api.assetIdMapping(dest, job.migrationId),
        self.issues(dest, job.migrationId)
      ]).then(function (r) {
        var mapping = r[0];
        var issues = shareIssues(r[1], tasks);
        var left = tasks.slice();
        var settle = function (i, keepJob) {
          if (keepJob) return Promise.resolve();
          left = left.filter(function (t) { return t !== tasks[i]; });
          if (!left.length) return self.dropJob(job);
          job.tasks = left;
          delete job.task;
          return self.saveJob(job);
        };
        // New Quizzes last: their import can go on for minutes after the copy.
        var idx = tasks.map(function (t, i) { return i; }).sort(function (x, y) {
          return ((tasks[x].item.newQuiz ? 1 : 0) - (tasks[y].item.newQuiz ? 1 : 0)) || (x - y);
        });
        return idx.reduce(function (p, i) {
          return p.then(function () {
            var task = tasks[i];
            var result = results[i];
            var step = function (s) { onStep(i, s); };
            if (self.isOrphaned()) {
              result.pending = true;
              result.error = ORPHANED_MSG;
              return settle(i, true);
            }
            var destId = S().destIdFor(mapping, task.item.type, task.item.id);
            if (!destId) {
              result.error = 'Canvas finished, but didn’t say where the copy is. Check this class before copying again.';
              return settle(i, false);
            }
            return self.settled(task, destId, opts.maxWaitMs || self.maxWaitMs, job).then(function (ready) {
              if (ready === 'failed') {
                result.error = 'Canvas could not finish importing the copy (its New Quizzes step failed). Check this class.';
                return settle(i, false);
              }
              if (ready !== 'ready') {
                result.pending = true;
                result.error = 'Canvas is still importing this copy. Gradebook+ will finish setting its dates the next time you open a Canvas course page.';
                return settle(i, true);
              }
              (issues[i] || []).forEach(function (t) { result.warnings.push('Canvas: ' + t); });
              // Setting a copy up (dates, children, notes) can take minutes:
              // the claim is kept fresh meanwhile, so another tab does not
              // take the job over and an update does not cut this tab off
              // (self-update.js BUSY_FRESH_MS).
              var beat = setInterval(function () { if (!self.isOrphaned()) self.saveJob(job); }, CLAIM_MS / 2);
              var stop = function () { clearInterval(beat); };
              return self.finish(task, destId, mapping, result, step, { job: job }).then(function () { stop(); return settle(i, false); }, function (err) {
                stop();
                if (err && err.orphaned) {
                  // Cut off part way: left for the next course page, which
                  // sets the copy up again from the top.
                  result.ok = false;
                  result.pending = true;
                  result.error = ORPHANED_MSG;
                  return settle(i, true);
                }
                // finish() reports Canvas's refusals as warnings; anything
                // reaching here is a bug, and must not stop the other items.
                result.ok = false;
                result.error = 'Something went wrong: ' + String(err && err.message);
                return settle(i, false);
              });
            }, function (err) {
              // The copy could not be read to see whether it is ready: this
              // one waits for a later page, the others carry on.
              result.pending = true;
              result.error = err && err.orphaned ? ORPHANED_MSG
                : describe(err, 'Lost track of the copy') + ' Gradebook+ will check on it again later.';
              return settle(i, true);
            });
          });
        }, Promise.resolve()).then(function () { return results; });
      });
    }).then(null, function (err) {
      // Canvas could not be asked (a network failure, a throttle, the job's
      // state or mapping refused): the job stays saved to try again later.
      var msg = err && err.orphaned ? ORPHANED_MSG
        : describe(err, 'Couldn’t check on Canvas’s copy') + ' Gradebook+ will check again later.';
      return all(function (r) {
        if (r.ok || r.error) return;
        r.pending = true;
        r.error = msg;
      });
    }).then(release);
  };

  /* Canvas's warnings for one copy of several items, each given to the
   * item it names (Canvas names the item in most of them), the rest to the
   * first item. -> [[text]] by task. */
  function shareIssues(issues, tasks) {
    var out = tasks.map(function () { return []; });
    (issues || []).forEach(function (text) {
      var low = String(text).toLowerCase();
      var hit = -1;
      if (tasks.length > 1) {
        tasks.forEach(function (t, i) {
          var title = String(t.item.title || '').trim().toLowerCase();
          if (hit < 0 && title && low.indexOf(title) >= 0) hit = i;
        });
      }
      out[hit < 0 ? 0 : hit].push(text);
    });
    return out;
  }

  /* A New Quiz (an assignment) is still being filled in by Canvas's quiz
   * service after the course copy itself reports completed: the copy sits
   * in "importing" until then, and a publish sent meanwhile would show
   * students an empty quiz. Wait for it. 'ready' | 'failed' | 'waiting'. */
  var BUSY_STATES = ['importing', 'duplicating', 'migrating', 'outcome_alignment_cloning'];
  var FAILED_STATES = ['fail_to_import', 'failed_to_duplicate', 'failed_to_migrate', 'failed_to_clone_outcome_alignment'];
  P.settled = function (task, destId, maxWaitMs, job) {
    var self = this;
    if (task.item.type !== 'assignment') return Promise.resolve('ready');
    var started = this.now();
    var claimed = started;
    var n = 0;
    function check() {
      // As in waitFor: a New Quiz can import for minutes, and the claim must
      // stay fresh meanwhile or another tab starts finishing the job too.
      if (job && self.isOrphaned()) return Promise.reject(orphanedError());
      if (job && self.now() - claimed > CLAIM_MS / 2) { claimed = self.now(); self.saveJob(job); }
      return self.api.sectionItem(task.destCourseId, 'assignment', destId).then(function (o) {
        var st = String((o && o.workflow_state) || '');
        if (FAILED_STATES.indexOf(st) >= 0) return 'failed';
        if (BUSY_STATES.indexOf(st) < 0) return 'ready';
        if (self.now() - started >= maxWaitMs) return 'waiting';
        n++;
        return self.sleep(Math.min(6000, self.pollMs + n * 250)).then(check);
      });
    }
    return check();
  };

  P.waitFor = function (courseId, migrationId, maxWaitMs, job) {
    var self = this;
    var started = this.now();
    var claimed = started;
    var n = 0;
    function check() {
      // Keep this tab's claim on the job fresh, so another tab opened
      // meanwhile does not start finishing it too.
      if (job && self.isOrphaned()) return Promise.reject(orphanedError());
      if (job && self.now() - claimed > CLAIM_MS / 2) { claimed = self.now(); self.saveJob(job); }
      return self.api.contentMigration(courseId, migrationId).then(function (m) {
        var state = S().migrationState(m);
        if (state === 'completed' || state === 'failed' || state === 'stuck') return m;
        if (self.now() - started >= maxWaitMs) return m;
        n++;
        return self.sleep(Math.min(6000, self.pollMs + n * 250)).then(check);
      });
    }
    return check();
  };

  /* Canvas's own warnings about a copy (a link to something not copied, a
   * file it could not bring), as one line each. Never fails the copy. */
  P.issues = function (courseId, migrationId) {
    return this.api.migrationIssues(courseId, migrationId).then(function (list) {
      return (list || []).filter(function (i) { return i && i.workflow_state !== 'resolved'; }).map(function (i) {
        return String(i.description || i.error_message || 'an issue').replace(/\s+/g, ' ').trim();
      });
    }, function () { return []; });
  };

  /* Steps 4+: everything the section gets on top of Canvas's copy. */
  /* opts.job: this setup belongs to a saved job (runBatch). Then a tab cut
   * off from the extension part way through (an update or a reload) stops
   * between steps, rejecting with orphanedError: it can no longer save or
   * drop the job, so the next course page will set the copy up anyway, and
   * every write made here after the cut-off is one made twice. Each step
   * writes the values it wants rather than adding to what is there, so
   * starting again from the top is safe. */
  P.finish = function (task, destId, mapping, result, onStep, opts) {
    var self = this;
    var sync = S();
    var item = task.item;
    var guarded = !!(opts && opts.job);
    function stopIfOrphaned(value) {
      if (guarded && self.isOrphaned()) return Promise.reject(orphanedError());
      return value;
    }
    result.destId = String(destId);
    result.url = sync.itemHtmlPath(task.destCourseId, item.type, destId);

    onStep('Setting dates');
    return Promise.resolve().then(stopIfOrphaned).then(function () {
      return self.applyDates(task.destCourseId, item, destId, task.dates || {}, result);
    }).then(function (dates) {
      // How the item's own dates went (a retry sets only those).
      result.dates = dates;
      // A module's items: their dates, found through the same mapping.
      return (task.children || []).reduce(function (p, child) {
        return p.then(stopIfOrphaned).then(function () {
          var childDest = sync.destIdFor(mapping, child.type, child.id);
          if (!childDest) {
            result.warnings.push('“' + (child.title || child.type) + '” was not found in the copy, so its dates were not set.');
            return null;
          }
          return self.applyDates(task.destCourseId, child, childDest, child.dates || {}, result).then(function () {
            if (task.mode === 'copy' && sync.TYPES[child.type].body) return self.settleChild(task, child, childDest, result);
          });
        });
      }, Promise.resolve());
    }).then(stopIfOrphaned).then(function () {
      if (item.type === 'module') return self.publishModule(task, destId, result);
      if (!sync.TYPES[item.type].body) return null;
      onStep('Class note');
      return self.applyNoteAndPublish(task, destId, result, stopIfOrphaned);
    }).then(function () {
      result.ok = !result.error;
      return result;
    });
  };

  P.applyDates = function (courseId, item, destId, isoDates, result) {
    var sync = S();
    var type = sync.TYPES[item.type];
    var label = '“' + (item.title || type.label) + '”';
    var self = this;
    if (!sync.dateFields(item).length) return Promise.resolve('none');
    var read = type.datesVia === 'details'
      ? this.api.dateDetails(courseId, item.type, destId)
      : this.api.sectionItem(courseId, item.type, destId).then(function (o) {
        var out = {};
        sync.dateFields(item).forEach(function (f) { out[f] = o ? (o[f] || null) : null; });
        return out;
      });
    return read.then(null, function (err) {
      // Without knowing who the copy is assigned to, no dates are written:
      // a base date sent blind can assign it to everyone in that section.
      result.warnings.push(label + ': dates not set, because Canvas did not say how it is assigned there. ' +
        describe(err, 'Canvas refused') + ' Set them in that class.');
      return false;
    }).then(function (details) {
      if (details === false) return 'failed';
      var w = sync.datesWrite(item, isoDates, details);
      if (w.skip) { result.warnings.push(label + ': dates left as copied, because ' + w.skip + '.'); return 'skipped'; }
      if (w.unchanged) return 'unchanged';
      var write = w.via === 'details'
        ? self.api.putDateDetails(courseId, item.type, destId, w.body)
        : self.api.updateSectionItem(courseId, item.type, destId, w.body);
      return write.then(function () {
        // Read back: what Canvas stored, not what was asked for.
        var back = w.via === 'details' ? self.api.dateDetails(courseId, item.type, destId) : self.api.sectionItem(courseId, item.type, destId);
        return back.then(function (stored) {
          var wrong = sync.dateFields(item).filter(function (f) {
            var want = isoDates[f] === undefined ? null : isoDates[f];
            if (want === sync.KEEP_DATE) return false;
            return stored && stored[f] !== undefined && !sync.sameInstant(stored[f], want);
          });
          if (wrong.length) {
            result.warnings.push(label + ': Canvas did not keep the ' + wrong.map(function (f) { return (sync.DATE_LABELS[f] || f).toLowerCase(); }).join(', ') +
              ' date asked for. Check it in this class.');
            return 'failed';
          }
          return 'ok';
        }, function () {
          result.warnings.push(label + ': dates saved, but Canvas could not be asked to confirm them.');
          return 'failed';
        });
      }, function (err) {
        if (err && err.status === 403) {
          result.warnings.push(label + ': Canvas would not change its dates (' +
            'a closed grading period, or dates locked by a Blueprint). They are as copied.');
          return 'failed';
        }
        result.warnings.push(label + ': dates not set. ' + describe(err, 'Canvas refused the dates'));
        return 'failed';
      });
    });
  };

  /* Only the item's dates, onto a copy that already exists: nothing is
   * copied again. Resolves {dates, warnings}; never rejects. */
  P.retryDates = function (courseId, item, destId, isoDates) {
    var result = freshResult();
    return this.applyDates(courseId, item, destId, isoDates || {}, result).then(function (dates) {
      return { dates: dates, warnings: result.warnings };
    }, function (err) {
      return { dates: 'failed', warnings: [describe(err, 'Canvas refused the dates')] };
    });
  };

  /* Canvas's copy gives a module this section's published state, which is
   * "Same as this section". Otherwise the module is (un)published, and
   * Canvas (un)publishes its items with it, as the Modules page does. */
  P.publishModule = function (task, destId, result) {
    var self = this;
    if ((task.publish || 'match') === 'match' || task.publish === 'keep') return Promise.resolve();
    var want = task.publish === 'published';
    return this.api.sectionItem(task.destCourseId, 'module', destId).then(function (o) {
      if (!o || o.published === undefined || !!o.published === want) return null;
      return self.api.updateSectionItem(task.destCourseId, 'module', destId, { module: { published: want } }).then(null, function (err) {
        result.warnings.push('The module is ' + (want ? 'not published' : 'still published') + ' in this class. ' + describe(err, 'Canvas refused'));
      });
    }, function (err) {
      result.warnings.push('Could not read the module back to set its publishing. ' + describe(err, 'Canvas refused'));
    });
  };

  /* A module's item after the module was copied: a note the source section
   * had on it came along and is removed (notes belong to one section), and
   * the copy is remembered so a later look can tell whether it changed. */
  P.settleChild = function (task, child, destId, result) {
    var self = this;
    var sync = S();
    return this.api.sectionItem(task.destCourseId, child.type, destId).then(function (o) {
      var copied = sync.toItem(child.type, o) || {};
      var html = copied.html || '';
      var next = sync.withNote(html, (task.childNotes || {})[child.type + ':' + child.id] || '');
      var write = next === html ? Promise.resolve() : self.api.setItemHtml(task.destCourseId, child.type, destId, next).then(null, function (err) {
        result.warnings.push('“' + (child.title || '') + '”: the other class’s note could not be removed. ' + describe(err, 'Canvas refused'));
      });
      return write.then(function () { return self.remember(task.srcCourseId, child, task.destCourseId, destId, html, copied.settings); });
    }, function () { return null; });
  };

  /* check (optional): run before the publishing step; rejecting stops it. */
  P.applyNoteAndPublish = function (task, destId, result, check) {
    var self = this;
    check = check || function (v) { return v; };
    var sync = S();
    var item = task.item;
    return this.api.sectionItem(task.destCourseId, item.type, destId).then(function (o) {
      var d = sync.toItem(item.type === 'announcement' ? 'discussion' : item.type, o) || {};
      var html = d.html || '';
      // Always rewritten after a copy: the source's own note (if it has one
      // for its section) came along with its instructions and belongs to it.
      var next = sync.withNote(html, task.note || '');
      // A copy kept as that section's own, with its note unchanged: the note
      // block stays exactly as it is there (formatting or links the teacher
      // gave it in Canvas), rather than being rebuilt from its text.
      var split = sync.splitNote(html);
      if (task.mode === 'keep' && split.block && split.note === String(task.note || '').replace(/\r\n?/g, '\n').trim()) next = html;
      var steps = Promise.resolve();
      if (next !== html) {
        steps = steps.then(function () {
          return self.api.setItemHtml(task.destCourseId, item.type, destId, next).then(null, function (err) {
            result.warnings.push('The class note was not saved. ' + describe(err, 'Canvas refused it'));
          });
        });
      }
      if (task.mode === 'copy') {
        steps = steps.then(function () {
          return self.remember(task.srcCourseId, item, task.destCourseId, destId, html, d.settings);
        });
      }
      // "Same as this section" on a copy kept as that section's own leaves
      // its publishing alone too; only an explicit choice changes it.
      var keepState = task.publish === 'keep' || (task.mode === 'keep' && (task.publish || 'match') === 'match');
      if (item.type !== 'announcement' && !keepState) {
        var want = task.publish === 'published' ? true : (task.publish === 'unpublished' ? false : !!item.published);
        if (d.published !== undefined && !!d.published !== want) {
          steps = steps.then(check).then(function () {
            return self.api.setItemPublished(task.destCourseId, item.type, destId, want).then(null, function (err) {
              result.warnings.push((want ? 'Not published' : 'Still published') + ' in this class: ' +
                describe(err, 'Canvas refused') + (want ? '' : ' (Canvas keeps work that students have submitted published.)'));
            });
          });
        }
      }
      return steps;
    }, function (err) {
      result.warnings.push('Couldn’t find the copy to add the note and set publishing. ' + describe(err, 'Canvas refused'));
    });
  };

  /* ------------------------------------------- copies, in both directions */

  /* asset_id_mapping for the newest completed copy from srcCourseId into
   * destCourseId (null when there never was one). A mapping is remembered
   * for the page session under its migration id: a later copy is a new id. */
  /* Both are kept on this computer for a few minutes (ids only), because a
   * page view in a linked course asks them of every linked section and
   * Canvas computes a mapping afresh each time. A copy made from this
   * computer forgets them for its destination (forgetCopies). */
  var MIGS_TTL_MS = 5 * 60 * 1000;
  var MAP_TTL_MS = 10 * 60 * 1000;
  var CACHE_PREFIX = 'cgp.sections.cache.';

  P.cached = function (key, ttl, fetch) {
    var self = this;
    var k = CACHE_PREFIX + this.origin + '|' + key;
    return this.store.get(k).then(function (r) { return r && r[k]; }, function () { return null; }).then(function (hit) {
      if (hit && self.now() - hit.at < ttl) return hit.v;
      return fetch().then(function (v) {
        var o = {};
        o[k] = { at: self.now(), v: v };
        self.store.set(o).catch(function () { return null; });
        return v;
      });
    });
  };

  P.forgetCopies = function (destCourseId) {
    var k = CACHE_PREFIX + this.origin + '|migs.' + destCourseId;
    return this.store.remove(k).catch(function () { return null; });
  };

  P.migrationsOf = function (courseId) {
    var self = this;
    return this.cached('migs.' + courseId, MIGS_TTL_MS, function () {
      return self.api.contentMigrations(courseId).then(function (list) {
        // Only what latestCopyFrom reads, so the cache stays small.
        return (list || []).map(function (m) {
          return { id: m.id, migration_type: m.migration_type, workflow_state: m.workflow_state,
            settings: m.settings ? { source_course_id: m.settings.source_course_id } : null };
        });
      });
    });
  };

  P.mappingFor = function (destCourseId, srcCourseId, migrations) {
    var self = this;
    var list = migrations ? Promise.resolve(migrations) : this.migrationsOf(destCourseId);
    return list.then(function (migs) {
      var last = S().latestCopyFrom(migs, srcCourseId);
      if (!last) return null;
      return self.cached('map.' + destCourseId + '.' + last.id, MAP_TTL_MS, function () {
        return self.api.assetIdMapping(destCourseId, last.id).then(function (m) { return m || {}; });
      });
    });
  };

  /* For one item: the linked courses it was copied FROM (it is their copy)
   * and the ones it was copied TO (they hold copies of it).
   * {from: [{courseId, srcId}], to: [{courseId, destId}]}. Read only. */
  P.relations = function (courseId, item, siblings) {
    var self = this;
    var sync = S();
    var out = { from: [], to: [] };
    var mine = this.migrationsOf(courseId).catch(function () { return []; });
    out.unreadable = [];
    return Promise.all(siblings.map(function (sib) {
      var from = mine.then(function (migs) { return self.mappingFor(courseId, sib, migs); }).then(function (m) {
        var srcId = sync.srcIdFor(m, item.type, item.id);
        if (srcId) out.from.push({ courseId: String(sib), srcId: String(srcId) });
      }).catch(function () { /* that section cannot be read: nothing to say about it */ });
      var to = self.mappingFor(sib, courseId).then(function (m) {
        var destId = sync.destIdFor(m, item.type, item.id);
        if (destId) out.to.push({ courseId: String(sib), destId: String(destId) });
      }).catch(function () { out.unreadable.push(String(sib)); });
      return Promise.all([from, to]);
    })).then(function () { return out; });
  };

  /* Of `courseIds` (linked classes with no copy of this item on record),
   * the ones that already have it all the same, so "this new item is not
   * in your other classes yet" would be wrong there:
   *  - the class has an item of this type with the same title. A teacher who
   *    wants a different due date in each class often makes the item in each
   *    one by hand; Canvas's copy records know nothing of that, but the item
   *    is there (and copying would add a second one);
   *  - the class's students are in THIS course: one of its sections was
   *    cross-listed here (Canvas keeps the course a section came from as
   *    nonxlist_course_id). Each section then gets its own due date in this
   *    item's Assign To, and the class's own course is an empty shell.
   * Resolves [courseId]. Read only; a class that cannot be read is left in. */
  P.alreadyThere = function (courseId, item, courseIds) {
    var self = this;
    var sync = S();
    var ids = (courseIds || []).map(String);
    if (!ids.length || !item) return Promise.resolve([]);
    var xlisted = typeof this.api.courseSections !== 'function' ? Promise.resolve([])
      : this.cached('xlist.' + courseId, MIGS_TTL_MS, function () {
        return self.api.courseSections(courseId).then(function (list) {
          var from = [];
          (list || []).forEach(function (s) {
            var c = s && s.nonxlist_course_id;
            if (c !== null && c !== undefined && String(c) !== String(courseId) && from.indexOf(String(c)) < 0) from.push(String(c));
          });
          return from;
        });
      }).catch(function () { return []; });
    return xlisted.then(function (from) {
      var found = ids.filter(function (d) { return from.indexOf(d) >= 0; });
      var rest = ids.filter(function (d) { return found.indexOf(d) < 0; });
      if (!item.title || item.type === 'module') return found;
      var t = item.type === 'announcement' ? 'discussion' : item.type;
      return Promise.all(rest.map(function (d) {
        return self.api.courseItems(d, item.type).then(function (list) {
          // toItem drops what is not really of this type (the assignment
          // behind a classic quiz or a graded discussion): a quiz named like
          // a new assignment is not that assignment.
          var mine = (list || []).filter(function (o) { return o && o.workflow_state !== 'deleted'; })
            .map(function (o) { return sync.toItem(t, o); })
            .filter(function (it) { return it && it.type === item.type; });
          if (sync.lookalike(mine, item.title)) found.push(d);
        }, function () { /* cannot read that class: say nothing about it */ });
      })).then(function () { return ids.filter(function (d) { return found.indexOf(d) >= 0; }); });
    });
  };

  /* ------------------------------------------------- module links */

  /* Copying external links (module "External URL" items) into linked
   * classes. Canvas's course copy cannot pick one out of a module, so each is
   * added to the matching module there with the Modules API.
   *
   * planLinks reads each class once (its modules with their items, and the
   * record of the newest copy from here) and says, per link, where it would
   * go and whether that class has it already:
   * -> [{ courseId, error, modules: [{id, name}], plans: {linkId: plan} }]
   * (plan as sectionSync.linkPlan). Read only. */
  P.planLinks = function (srcCourseId, links, srcModules, destIds) {
    var self = this;
    var sync = S();
    var srcItems = {};
    (srcModules || []).forEach(function (m) { srcItems[String(m.id)] = m.items || []; });
    return Promise.all((destIds || []).map(function (d) {
      var out = { courseId: String(d), error: null, modules: [], plans: {}, raw: [], mapping: {} };
      return Promise.all([
        self.api.modulesWithItems(d),
        self.mappingFor(d, srcCourseId).catch(function () { return null; })
      ]).then(function (r) {
        out.raw = r[0] || [];
        out.mapping = r[1] || {};
        out.modules = out.raw.map(function (m) { return { id: String(m.id), name: m.name || '' }; });
        links.forEach(function (l) { out.plans[l.id] = sync.linkPlan(l, srcItems[l.moduleId], out.raw, out.mapping); });
        return out;
      }, function (err) {
        out.error = CGP.util.isPermissionDeniedError(err)
          ? 'You can’t change this class’s modules in Canvas (your role there may not allow it, or the course may have ended).'
          : describe(err, 'Couldn’t read this class’s modules from Canvas');
        return out;
      });
    }));
  };

  /* Add the links to one class, in their order here. dest: one entry of
   * planLinks (its modules are kept up to date as links are added, so a run
   * of new links lands in order). choice: {srcModuleId: destModuleId} where
   * the teacher picked a module; a picked module other than the planned one
   * gets the link at its end. Links that class already has are left out
   * unless opts.duplicates. Each link is reported on its own:
   * -> [{ link, ok, skipped, error, destId, moduleId, url, warning }] */
  P.copyLinks = function (srcCourseId, links, srcModules, dest, choice, opts) {
    var self = this;
    var sync = S();
    opts = opts || {};
    choice = choice || {};
    var srcItems = {};
    (srcModules || []).forEach(function (m) { srcItems[String(m.id)] = m.items || []; });
    var results = [];
    return links.reduce(function (chain, link) {
      return chain.then(function () {
        var plan = sync.linkPlan(link, srcItems[link.moduleId], dest.raw, dest.mapping);
        var res = { link: link, ok: false, skipped: false, error: null, destId: null, moduleId: null, url: null, warning: null };
        results.push(res);
        if (plan.already && !opts.duplicates) { res.skipped = true; res.ok = true; return null; }
        var picked = choice[link.moduleId];
        var moduleId = picked || (plan.module && plan.module.id);
        if (!moduleId) { res.error = 'there is no module named “' + link.moduleName + '” there. Pick one.'; return null; }
        var position = (!picked || (plan.module && String(picked) === String(plan.module.id))) ? plan.position : null;
        return self.api.createModuleItem(dest.courseId, moduleId, sync.linkItemBody(link, position)).then(function (made) {
          res.ok = true;
          res.moduleId = String(moduleId);
          res.destId = made && made.id ? String(made.id) : null;
          res.url = '/courses/' + dest.courseId + '/modules#' + (res.destId ? 'context_module_item_' + res.destId : 'context_module_' + moduleId);
          // Keep that class's picture current: the next link may follow this one.
          var mod = (dest.raw || []).filter(function (m) { return String(m.id) === String(moduleId); })[0];
          if (mod) {
            mod.items = mod.items || [];
            var row = { id: res.destId, type: 'ExternalUrl', title: link.title, external_url: link.url, published: made ? made.published : null };
            var at = position ? Math.min(Math.max(position - 1, 0), mod.items.length) : mod.items.length;
            mod.items.splice(at, 0, row);
          }
          var isPub = made && made.published !== undefined ? !!made.published : null;
          if (!res.destId || isPub === null || isPub === !!link.published) return null;
          return self.api.updateModuleItem(dest.courseId, moduleId, res.destId, { module_item: { published: !!link.published } }).catch(function (err) {
            res.warning = 'It was added, but its published state could not be set. ' + describe(err, 'Canvas refused');
          });
        }, function (err) {
          res.error = describe(err, 'Canvas refused');
        });
      });
    }, Promise.resolve()).then(function () { return results; });
  };

  /* An original (in origCourse) and its copy (in copyCourse): which side
   * changed since the copy. {side, orig, copy} with both items read in full
   * (null side when either could not be read, or the copy was deleted). */
  P.compare = function (origCourse, origRef, copyCourse, copyId) {
    var self = this;
    var sync = S();
    var t = origRef.type === 'announcement' ? 'discussion' : origRef.type;
    return Promise.all([
      this.api.sectionItem(origCourse, origRef.type, origRef.id),
      this.api.sectionItem(copyCourse, origRef.type, copyId)
    ]).then(function (r) {
      if (!r[0] || !r[1] || r[1].workflow_state === 'deleted') return { side: null };
      var orig = sync.toItem(t, r[0]);
      var copy = sync.toItem(t, r[1]);
      if (!orig || !copy) return { side: null };
      orig.updatedAt = r[0].updated_at || null;
      copy.updatedAt = r[1].updated_at || null;
      orig.pointsPossible = r[0].points_possible;
      copy.pointsPossible = r[1].points_possible;
      return self.baseline(origCourse, origRef, copyCourse).then(function (base) {
        return {
          side: sync.changeSide(sync.fingerprint(orig.html), sync.fingerprint(copy.html), base),
          orig: orig, copy: copy, hasRecord: !!base
        };
      });
    }, function () { return { side: null }; });
  };

  /* ------------------------------------------------- the whole course */

  /* Compare classes: every assignment, quiz, discussion, page and module of
   * this course against its copy in each linked class, from a handful of
   * list reads per class (never one read per item), so a course of two
   * hundred items is checked in seconds. Read only.
   *
   * -> { items: [item], dests: [{ courseId, error, cells: {itemKey: cell},
   *      orphans: [{type, title, destId, url}] }] }
   * cell: { status: 'same' | 'stale' | 'edited' | 'differs' | 'new' |
   *         'restore' | 'lookalike' | 'unknown',
   *         destId, url, published, publishMismatch, diffs, drift, lookalike }
   * opts.onProgress(done, total) as each class is read. */
  var SCAN_TYPES = ['assignment', 'quiz', 'discussion', 'page', 'module'];

  P.scan = function (srcCourseId, destIds, opts) {
    var self = this;
    var sync = S();
    opts = opts || {};
    var progress = opts.onProgress || function () {};
    var done = 0;
    // Fresh: copies made into this class from another one since (the
    // reverse mappings) must show too.
    this.forgetCopies(srcCourseId);
    // chrome.storage.local, read once for every class's copy records.
    var local = this.store.get(null).then(function (all) { return all || {}; }, function () { return {}; });
    return Promise.all([
      this.courseLists(srcCourseId),
      this.allRecords(srcCourseId, local)
    ]).then(function (r) {
      var src = r[0];
      var recs = r[1];
      if (src.error) throw src.error;
      var items = [];
      SCAN_TYPES.forEach(function (t) { (src.items[t] || []).forEach(function (it) { items.push(it); }); });
      progress(0, destIds.length);
      var gate = CGP.util.pool(2);
      return Promise.all(destIds.map(function (d) {
        return gate(function () {
          return self.scanOne(srcCourseId, String(d), src, recs, local).then(function (out) {
            progress(++done, destIds.length);
            return out;
          });
        });
      })).then(function (dests) { return { items: items, dests: dests, truncated: src.truncated }; });
    });
  };

  /* One course's items of every scanned kind, as dialog items, with their
   * instructions. {items: {type: [item]}, byId: {type: {id: item}},
   * truncated: {type: true}, error}. */
  P.courseLists = function (courseId) {
    var self = this;
    var sync = S();
    var api = this.api;
    var out = { items: {}, byId: {}, truncated: {}, error: null };
    function keep(type, list, raw) {
      out.items[type] = list;
      out.byId[type] = {};
      list.forEach(function (it) { out.byId[type][String(it.id)] = it; });
      if (raw && raw.truncated) out.truncated[type] = true;
    }
    var reads = [
      api.courseItems(courseId, 'assignment').then(function (l) {
        keep('assignment', (l || []).map(function (o) { return sync.toItem('assignment', o); }).filter(Boolean), l);
      }),
      api.courseItems(courseId, 'quiz').then(function (l) {
        keep('quiz', (l || []).map(function (o) { return sync.toItem('quiz', o); }).filter(Boolean), l);
      }),
      api.courseItems(courseId, 'discussion').then(function (l) {
        keep('discussion', (l || []).map(function (o) { return sync.toItem('discussion', o); })
          .filter(function (it) { return it && it.type === 'discussion'; }), l);
      }),
      (api.pagesWithBodies ? api.pagesWithBodies(courseId) : api.courseItems(courseId, 'page')).then(function (l) {
        return self.pageBodies(courseId, l || []).then(function (full) {
          keep('page', full.map(function (o) {
            var it = sync.toItem('page', o);
            if (it && o.cgpUnreadable) it.unreadable = true;
            return it;
          }).filter(Boolean), l);
        });
      }),
      (api.modulesWithItems ? api.modulesWithItems(courseId) : api.courseItems(courseId, 'module')).then(function (l) {
        keep('module', (l || []).map(function (o) {
          var it = sync.toItem('module', o);
          if (it) it.moduleItems = Array.isArray(o.items) ? o.items : null;
          return it;
        }).filter(Boolean), l);
      })
    ];
    return Promise.all(reads).then(function () {
      // An unreadable page is read again by the copy dialog's own survey.
      Object.keys(out.items).forEach(function (t) { out.items[t].forEach(function (it) { it.htmlLoaded = !it.unreadable; }); });
      return out;
    }, function (err) { out.error = err; return out; });
  };

  /* Pages from a Canvas whose pages list ignored include[]=body: each one
   * read on its own (four at a time), so no page is compared on an empty
   * body. */
  P.pageBodies = function (courseId, list) {
    var api = this.api;
    if (!list.length || list.some(function (o) { return o && o.body !== undefined; })) return Promise.resolve(list);
    var gate = CGP.util.pool(4);
    return Promise.all(list.map(function (o) {
      return gate(function () {
        // A page that cannot be read is marked so, never compared as empty.
        return api.sectionItem(courseId, 'page', o.page_id).then(function (full) {
          return full || Object.assign({}, o, { cgpUnreadable: true });
        }, function () { return Object.assign({}, o, { cgpUnreadable: true }); });
      });
    }));
  };

  /* Every record of a copy made from srcCourseId, all items and all
   * classes, in one read: {"type:id": {destCourseId: rec}}. Canvas's
   * record counts where both exist, as in record(). */
  P.allRecords = function (srcCourseId, localRead) {
    var self = this;
    var prefix = FP_PREFIX + S().trackKey(this.origin, srcCourseId, 'x', 'x', 'x').replace(/x:x>x$/, '');
    var canvas = this.api && this.api.customData
      ? this.api.customData('fp/' + encodeURIComponent(String(srcCourseId))).then(function (v) { return v || {}; }, function () { return {}; })
      : Promise.resolve({});
    var local = localRead || this.store.get(null).then(function (all) { return all || {}; }, function () { return {}; });
    return Promise.all([canvas, local]).then(function (r) {
      var out = {};
      Object.keys(r[0] || {}).forEach(function (k) {
        var m = /^([a-z]+)_(.+)$/.exec(k);
        var box = r[0][k];
        if (!m || !box || typeof box !== 'object') return;
        var key = m[1] + ':' + safeDecode(m[2]);
        out[key] = out[key] || {};
        Object.keys(box).forEach(function (d) { out[key][safeDecode(d)] = box[d]; });
      });
      Object.keys(r[1]).forEach(function (k) {
        if (k.indexOf(prefix) !== 0) return;
        var m = /^([a-z]+):(.+)>([^>]+)$/.exec(k.slice(prefix.length));
        if (!m) return;
        var key = m[1] + ':' + m[2];
        var mine = r[1][k];
        out[key] = out[key] || {};
        var theirs = out[key][m[3]];
        if (theirs === undefined || (mine && mine.unshared)) out[key][m[3]] = mine;
      });
      return out;
    });
  };

  function safeDecode(s) { return S().safeDecode(s); }

  P.scanOne = function (srcCourseId, destId, src, recs, local) {
    var self = this;
    var sync = S();
    var out = { courseId: destId, error: null, cells: {}, orphans: [] };
    // Fresh: a copy made from another tab or computer since must show.
    this.forgetCopies(destId);
    out.origins = {};
    return Promise.all([
      this.mappingFor(destId, srcCourseId),
      this.courseLists(destId),
      // The other way: items here that are that class's copies.
      this.mappingFor(srcCourseId, destId).catch(function () { return null; }),
      this.allRecords(destId, local)
    ]).then(function (r) {
      var mapping = r[0] || {};
      var dest = r[1];
      var back = r[2] || {};
      var backRecs = r[3] || {};
      if (dest.error) throw dest.error;
      SCAN_TYPES.forEach(function (type) {
        (src.items[type] || []).forEach(function (item) {
          var key = type + ':' + item.id;
          out.cells[key] = self.scanCell(srcCourseId, item, destId, mapping, dest, recs);
          var from = type === 'module' ? null : sync.srcIdFor(back, type, item.id);
          var orig = from ? (dest.byId[type] || {})[String(from)] : null;
          if (!orig || orig.unreadable || item.unreadable) return;
          // This item is a copy of that class's: compared the other way
          // round, with the record of THAT copy. 'stale' = the original
          // there moved on; 'edited' = this copy was changed here.
          var rec = ((backRecs[type + ':' + from] || {})[String(srcCourseId)]) || null;
          var cmp = sync.compareFull({ html: orig.html, settings: orig.settings }, { html: item.html, settings: item.settings }, rec);
          out.origins[key] = {
            courseId: destId, srcId: String(from), status: cmp.status, diffs: sync.settingsDiff(item.settings, orig.settings),
            url: sync.itemHtmlPath(destId, type, from), item: orig
          };
        });
        // Copies whose original is no longer here (deleted, or this list
        // was cut short - then nothing is said).
        if (src.truncated[type]) return;
        var box = mapping[sync.TYPES[type].map] || {};
        Object.keys(box).forEach(function (srcId) {
          var v = box[srcId];
          if (typeof v !== 'string' && typeof v !== 'number') return;
          if ((src.byId[type] || {})[String(srcId)]) return;
          var there = (dest.byId[type] || {})[String(v)];
          if (!there) return;
          out.orphans.push({ type: type, title: there.title, destId: String(v), url: sync.itemHtmlPath(destId, type, v) });
        });
      });
      return out;
    }).then(null, function (err) {
      out.error = CGP.util.isPermissionDeniedError(err)
        ? 'You can’t read this class’s content in Canvas (your role there may not allow it, or the course may have ended).'
        : describe(err, 'Couldn’t read this class from Canvas');
      return out;
    });
  };

  P.scanCell = function (srcCourseId, item, destCourseId, mapping, dest, recs) {
    var sync = S();
    var type = item.type;
    var cell = { status: 'new', destId: null, url: null, published: null, publishMismatch: false, diffs: [], drift: null, lookalike: null };
    var destId = sync.destIdFor(mapping, type, item.id);
    if (!destId) {
      var hit = sync.lookalike(dest.items[type] || [], item.title);
      if (hit) { cell.status = 'lookalike'; cell.lookalike = { id: hit.id, title: hit.title, url: sync.itemHtmlPath(destCourseId, type, hit.id) }; }
      return cell;
    }
    cell.destId = destId;
    var there = (dest.byId[type] || {})[String(destId)];
    if (!there) {
      // Not in that class's list: deleted there (copying brings it back),
      // unless the list was cut short and it may just not be on it.
      cell.status = dest.truncated[type] ? 'unknown' : 'restore';
      return cell;
    }
    cell.url = sync.itemHtmlPath(destCourseId, type, destId);
    cell.published = !!there.published;
    cell.publishMismatch = !!item.published !== !!there.published;
    cell.title = there.title;
    if (type === 'module') {
      if (Array.isArray(item.moduleItems) && Array.isArray(there.moduleItems)) {
        cell.drift = sync.moduleDrift(item.moduleItems, there.moduleItems, mapping);
        cell.status = cell.drift.missing.length ? 'stale' : 'same';
      } else cell.status = 'same';
      return cell;
    }
    if (item.unreadable || there.unreadable) {
      cell.status = 'unknown';
      cell.unreadable = true;
      return cell;
    }
    var rec = ((recs || {})[type + ':' + item.id] || {})[String(destCourseId)] || null;
    var cmp = sync.compareFull({ html: item.html, settings: item.settings }, { html: there.html, settings: there.settings }, rec);
    cell.status = cmp.status;
    cell.textStatus = cmp.text;
    cell.diffs = cmp.diffs;
    return cell;
  };

  /* Make copies published (or not) like their originals. list: [{courseId,
   * type, destId, want, title}]. Resolves [{ok, error}] in order; never
   * rejects. Canvas keeps work that students have submitted published. */
  P.setPublishing = function (list) {
    var self = this;
    var gate = CGP.util.pool(3);
    return Promise.all((list || []).map(function (x) {
      return gate(function () {
        var write = x.type === 'module'
          ? self.api.updateSectionItem(x.courseId, 'module', x.destId, { module: { published: !!x.want } })
          : self.api.setItemPublished(x.courseId, x.type, x.destId, !!x.want);
        return write.then(function () { return { ok: true, error: null }; }, function (err) {
          return { ok: false, error: describe(err, 'Canvas refused') };
        });
      });
    }));
  };

  /* ------------------------------------------- bringing a change back */

  var BACKUP_PREFIX = 'cgp.sections.backup.';

  /* What writing the copy's version onto the original would do, without
   * doing it: the original's new instructions (links turned into the
   * original course's), files only the copy has, links that cannot be
   * turned, whether the titles or points differ. */
  P.planBack = function (origCourse, origRef, copyCourse, copyId) {
    var self = this;
    var sync = S();
    return Promise.all([
      this.compare(origCourse, origRef, copyCourse, copyId),
      this.mappingFor(copyCourse, origCourse)
    ]).then(function (r) {
      var cmp = r[0];
      if (!cmp.side) throw new CGP.CanvasApiError('Could not read both versions from Canvas', {});
      var inv = sync.invertMapping(r[1] || {});
      var copyBody = sync.splitNote(cmp.copy.html || '').html;
      var tr = sync.translateLinks(copyBody, copyCourse, origCourse, inv, self.origin);
      return {
        origCourse: String(origCourse), copyCourse: String(copyCourse), type: origRef.type,
        origId: String(origRef.id), copyId: String(copyId),
        orig: cmp.orig, copy: cmp.copy, side: cmp.side, hasRecord: cmp.hasRecord,
        inv: inv, copyBody: copyBody, html: tr.html, missingFiles: tr.missingFiles, missingLinks: tr.missingLinks,
        origNote: sync.splitNote(cmp.orig.html || '').note,
        origNoteBlock: sync.splitNote(cmp.orig.html || '').block,
        titleDiffers: String(cmp.orig.title || '') !== String(cmp.copy.title || ''),
        pointsDiffer: cmp.orig.pointsPossible !== undefined && cmp.copy.pointsPossible !== undefined &&
          Number(cmp.orig.pointsPossible) !== Number(cmp.copy.pointsPossible),
        // The update that would make the original's settings match the
        // copy's, and the one that undoes it (assignments only).
        settingsBody: sync.settingsBody(origRef.type, cmp.copy.settings, cmp.orig.settings),
        settingsUndo: sync.settingsBody(origRef.type, cmp.orig.settings, cmp.copy.settings)
      };
    });
  };

  /* Write the copy's version onto the original. opts.title: the title too.
   * Files only the copy's course has are copied over first (Canvas's own
   * course copy of just those files), and their links pointed at the new
   * files. The original as it was is kept on this computer for undoBack.
   * Resolves {ok, error, warnings, url}; never rejects. */
  P.applyBack = function (plan, opts, onStep) {
    var self = this;
    var sync = S();
    opts = opts || {};
    onStep = onStep || function () {};
    var result = { ok: false, error: null, warnings: [], url: sync.itemHtmlPath(plan.origCourse, plan.type, plan.origId) };
    var html = plan.html;

    var files = Promise.resolve();
    if (plan.missingFiles.length) {
      onStep('Copying ' + plan.missingFiles.length + (plan.missingFiles.length === 1 ? ' file' : ' files'));
      files = this.api.startCourseCopy(plan.origCourse, {
        migration_type: 'course_copy_importer',
        select: { files: plan.missingFiles.slice() },
        settings: { source_course_id: plan.copyCourse }
      }).then(function (mig) {
        return self.waitFor(plan.origCourse, mig.id, self.maxWaitMs).then(function (m) {
          if (sync.migrationState(m) !== 'completed') throw new CGP.CanvasApiError('Canvas did not finish copying the files', {});
          return self.api.assetIdMapping(plan.origCourse, mig.id);
        });
      }).then(function (m) {
        var inv = Object.assign({}, plan.inv);
        inv.files = Object.assign({}, plan.inv.files || {});
        Object.keys((m && m.files) || {}).forEach(function (src) {
          var v = m.files[src];
          if (typeof v === 'string' || typeof v === 'number') inv.files[String(src)] = String(v);
        });
        var tr = sync.translateLinks(plan.copyBody, plan.copyCourse, plan.origCourse, inv, self.origin);
        html = tr.html;
        if (tr.missingFiles.length) result.warnings.push(tr.missingFiles.length + ' file link(s) still point to the other class.');
      }, function (err) {
        result.warnings.push('The files only that class has were not copied (' + describe(err, 'Canvas refused') +
          '), so their links still point there.');
      });
    }

    var origRef = { type: plan.type, id: plan.origId };
    var written = false;
    var titleWritten = false;
    var settingsWritten = false;
    var prevSig = null;
    return files.then(function () {
      // The original as it is NOW - not as it was when the review opened -
      // is what is backed up, and if it changed meanwhile (another tab, a
      // co-teacher), nothing is written: the review would be out of date.
      onStep('Checking the original');
      return self.api.sectionItem(plan.origCourse, plan.type, plan.origId);
    }).then(function (o) {
      var now = sync.toItem(plan.type === 'announcement' ? 'discussion' : plan.type, o) || {};
      // The same item read twice: compared exactly - its section note, a
      // link's target or an image changing all count, not only its text.
      if (String(now.html || '') !== String(plan.orig.html || '') || String(now.title || '') !== String(plan.orig.title || '')) {
        result.error = 'The original was changed since this review opened. Nothing was written. Close this and review again.';
        return result;
      }
      var next = sync.withNoteBlock(html, plan.origNoteBlock || '');
      return self.record(plan.origCourse, origRef, plan.copyCourse).then(function (prevRec) {
        prevSig = prevRec && prevRec.sig ? prevRec.sig : null;
        onStep('Saving a backup');
        // `after`: what this writes, so Undo can tell whether the original
        // was edited again since (and then refuse rather than discard that).
        return self.pushBackup(plan, { title: now.title, html: now.html, at: self.now(), from: plan.copyCourse, record: prevRec || null,
          after: sync.fingerprint(next) });
      }).then(function () {
        onStep('Updating the original');
        return self.api.setItemHtml(plan.origCourse, plan.type, plan.origId, next).then(function () {
          written = true;
          if (!opts.title || !plan.titleDiffers) return null;
          return self.api.updateSectionItem(plan.origCourse, plan.type, plan.origId, sync.titleBody(plan.type, plan.copy.title)).then(function () {
            titleWritten = true;
          }, function (err) {
            result.warnings.push('The title was not changed. ' + describe(err, 'Canvas refused'));
          });
        }).then(function () {
          // opts.settings: an assignment's points, grading, submission type
          // and attempts too, so the two really match.
          if (!opts.settings || !plan.settingsBody) return null;
          return self.api.updateSectionItem(plan.origCourse, plan.type, plan.origId, plan.settingsBody).then(function () {
            settingsWritten = true;
          }, function (err) {
            result.warnings.push('The points and settings were not changed. ' + describe(err, 'Canvas refused'));
          });
        }).then(function () {
          return self.api.sectionItem(plan.origCourse, plan.type, plan.origId).then(function (o2) {
            var back = sync.toItem(plan.type === 'announcement' ? 'discussion' : plan.type, o2) || {};
            if (sync.fingerprint(back.html || '') !== sync.fingerprint(next)) {
              result.warnings.push('Canvas saved the instructions with differences. Check them.');
            }
            // Undo compares against exactly what Canvas stored - note, links
            // and title included - and restores the title only if this
            // changed it.
            return self.backups(plan.origCourse, plan.type, plan.origId).then(function (list) {
              if (!list[0]) return null;
              list[0].after = sync.fingerprint(back.html || '');
              list[0].afterHtml = String(back.html || '');
              list[0].afterTitle = String(back.title || '');
              list[0].titleWritten = titleWritten;
              if (settingsWritten) { list[0].settingsUndo = plan.settingsUndo; list[0].settingsAfter = plan.settingsBody; }
              var v = {};
              v[self.backupKey(plan.origCourse, plan.type, plan.origId)] = list;
              return self.store.set(v);
            });
          }, function () {
            result.warnings.push('Saved, but Canvas could not be asked to confirm it. Check the original.');
            return self.backups(plan.origCourse, plan.type, plan.origId).then(function (list) {
              if (!list[0]) return null;
              list[0].titleWritten = titleWritten;
              if (settingsWritten) { list[0].settingsUndo = plan.settingsUndo; list[0].settingsAfter = plan.settingsBody; }
              var v = {};
              v[self.backupKey(plan.origCourse, plan.type, plan.origId)] = list;
              return self.store.set(v);
            });
          });
        }).then(function () {
          // The copy now matches its original again: that is its new record.
          // Only the text came back: the settings keep the record they had,
          // so a copy whose points were changed there still counts as such.
          var rec = { fp: sync.fingerprint(plan.copy.html || ''), destId: String(plan.copyId), at: self.now() };
          if (settingsWritten) rec.sig = sync.settingsSig(plan.copy.settings);
          else if (prevSig) rec.sig = prevSig;
          return self.putRecord(plan.origCourse, origRef, plan.copyCourse, rec);
        });
      }).then(function () {
        plan.missingLinks.forEach(function (l) {
          result.warnings.push('A link to ' + (l.type === 'pages' ? 'the page “' + l.ref + '”'
            : (l.type === 'link' ? '“' + l.ref + '”' : 'a ' + l.type.replace(/_/g, ' ').replace(/s$/, '') + ' (' + l.ref + ')')) +
            ' still points to the other class: it is not in this one.');
        });
        result.ok = true;
        return result;
      });
    }).then(null, function (err) {
      if (written) {
        // The original WAS changed: say so, and keep Undo available.
        result.ok = true;
        result.warnings.push('Updated, but a later step failed: ' + describe(err, 'Canvas refused') + ' Check the original.');
        return result;
      }
      result.error = result.error || describe(err, 'Canvas refused the update');
      return result;
    });
  };

  /* Backups of an original, newest first, kept on this computer: up to five,
   * for thirty days. Each holds the title and instructions it had before a
   * bring-back, and the copy record as it was, so Undo restores both. */
  var MAX_BACKUPS = 5;
  var BACKUP_DAYS = 30;

  P.backupKey = function (origCourse, type, origId) {
    return BACKUP_PREFIX + S().trackKey(this.origin, origCourse, type, origId, 'self');
  };

  P.backups = function (origCourse, type, origId) {
    var self = this;
    var k = this.backupKey(origCourse, type, origId);
    return this.store.get(k).then(function (r) {
      var list = (r && Array.isArray(r[k])) ? r[k] : (r && r[k] ? [r[k]] : []);
      return list.filter(function (b) { return b && self.now() - Number(b.at || 0) < BACKUP_DAYS * 86400000; });
    }, function () { return []; });
  };

  P.pushBackup = function (plan, bk) {
    var self = this;
    var k = this.backupKey(plan.origCourse, plan.type, plan.origId);
    return this.backups(plan.origCourse, plan.type, plan.origId).then(function (list) {
      var v = {};
      v[k] = [bk].concat(list).slice(0, MAX_BACKUPS);
      // A bring-back is never written without its backup in place.
      return self.store.set(v);
    });
  };

  /* Put the original back as it was before the latest bring-back, and the
   * copy's record with it (so the copy counts as changed again, not as
   * the "earlier version"). Rejects with the reason when it cannot. */
  P.undoBack = function (ref) {
    var self = this;
    var sync = S();
    var k = this.backupKey(ref.origCourse, ref.type, ref.origId);
    return this.backups(ref.origCourse, ref.type, ref.origId).then(function (list) {
      var bk = list[0];
      if (!bk) throw new Error('No backup of the original was found on this computer.');
      // Only over what the bring-back wrote: an edit made to the original
      // since then would otherwise be silently thrown away.
      var changedSince = new Error('The original was changed again after that update, so Undo would throw those changes away. Nothing was changed.');
      var check = !bk.after && !bk.settingsAfter ? Promise.resolve() : self.api.sectionItem(ref.origCourse, ref.type, ref.origId).then(function (o) {
        var cur = sync.toItem(ref.type === 'announcement' ? 'discussion' : ref.type, o) || {};
        if (bk.afterHtml !== undefined) {
          if (String(cur.html || '') !== bk.afterHtml || String(cur.title || '') !== bk.afterTitle) throw changedSince;
        } else if (sync.fingerprint(cur.html || '') !== bk.after) {
          throw changedSince;
        }
        // Settings it wrote (points, attempts…) changed again since: same.
        if (bk.settingsUndo && bk.settingsAfter && !sync.settingsStillAre(o, bk.settingsAfter)) throw changedSince;
      });
      // The title goes back only when the bring-back changed it (older
      // backups do not say, and keep the earlier behaviour).
      var restoreTitle = bk.titleWritten !== undefined ? !!bk.titleWritten : true;
      return check.then(function () { return self.api.setItemHtml(ref.origCourse, ref.type, ref.origId, bk.html); }).then(function () {
        if (!restoreTitle) return null;
        return self.api.updateSectionItem(ref.origCourse, ref.type, ref.origId, sync.titleBody(ref.type, bk.title));
      }).then(function () {
        if (!bk.settingsUndo) return null;
        return self.api.updateSectionItem(ref.origCourse, ref.type, ref.origId, bk.settingsUndo);
      }).then(function () {
        return self.putRecord(ref.origCourse, { type: ref.type, id: ref.origId }, bk.from, bk.record || null);
      }).then(function () {
        var v = {};
        v[k] = list.slice(1);
        return self.store.set(v);
      }).then(function () { return bk; });
    });
  };

  /* --------------------------------------------------------- pending jobs */

  /* Jobs a closed tab left behind on this Canvas: finish them. Resolves the
   * results ([{job, result}]) of the ones it could finish or give up on. */
  /* Claim a job for this tab. Resolves the job as stored now, claimed by
   * this tab, or null when it is gone or another tab holds it. */
  P.claimJob = function (job) {
    var self = this;
    var key = JOB_PREFIX + job.id;
    // Read the job as it is now, not as listed when resumePending began: by
    // the time a later job in the list comes up (after earlier ones were
    // finished here), another tab may have claimed it, or finished and
    // removed it - writing it again would run it twice, or bring it back.
    return this.store.get(key).then(function (got) {
      var current = got && got[key];
      if (!current) return false;
      var now = self.now();
      if (current.claimedBy !== self.tabId && current.claimedAt && now - current.claimedAt < CLAIM_MS) return null;
      // The stored record, not the listed copy: tasks another tab already
      // finished stay finished. Only the teacher's "Finish now" is carried.
      if (job.confirmedAt && !current.confirmedAt) current.confirmedAt = job.confirmedAt;
      return current;
    }).then(function (current) {
      if (!current) return null;
      return self.saveJob(current).then(function () {
        return self.sleep(CLAIM_SETTLE_MS);
      }).then(function () {
        return self.store.get(key);
      }).then(function (got) {
        var stored = got && got[key];
        return stored && stored.claimedBy === self.tabId ? current : null;
      });
    }).catch(function () { return null; });
  };

  /* Finish the jobs a closed tab left (see the file's header). Resolves
   * the jobs finished here, [{job: {id, task}, result}], with `waiting`
   * on that list: older jobs not run because the teacher should decide,
   * [{id, startedAt, tasks}]. opts.confirm: ids of jobs the teacher has
   * said to finish, whatever their age. */
  P.resumePending = function (opts) {
    var self = this;
    var confirmed = {};
    ((opts && opts.confirm) || []).forEach(function (id) { confirmed[String(id)] = true; });
    var waiting = [];
    var withWaiting = function (done) { done.waiting = waiting; return done; };
    return this.store.get(null).then(function (all) {
      var jobs = Object.keys(all || {}).filter(function (k) { return k.indexOf(JOB_PREFIX) === 0; }).map(function (k) { return all[k]; });
      var now = self.now();
      var mine = jobs.filter(function (j) {
        return j && (j.task || (j.tasks && j.tasks.length)) && String(j.origin) === String(self.origin) && !self.active[j.id] &&
          !(j.claimedAt && now - j.claimedAt < CLAIM_MS && j.claimedBy !== self.tabId);
      });
      var stale = jobs.filter(function (j) { return j && now - (j.startedAt || 0) > JOB_MAX_AGE_MS; });
      // Cached migration lists and mappings past their time are never read
      // again (a mapping is cached under its migration id, so every new copy
      // adds a key): cleared here, or they would fill chrome.storage.local.
      var expired = Object.keys(all || {}).filter(function (k) {
        var v = all[k];
        return k.indexOf(CACHE_PREFIX) === 0 && !(v && now - Number(v.at || 0) < MAP_TTL_MS);
      });
      if (expired.length) self.store.remove(expired).catch(function () { return null; });
      var live = mine.filter(function (j) { return stale.indexOf(j) < 0; });
      // Too old to finish without asking: offered (and remembered as
      // offered, so a teacher who leaves it is not asked on every page).
      var run = live.filter(function (j) {
        // Once the teacher has said "Finish now", that holds on later pages
        // too (claimJob saves it with the job), e.g. while Canvas is still
        // copying.
        if (confirmed[String(j.id)]) j.confirmedAt = j.confirmedAt || now;
        if (j.confirmedAt || now - (j.startedAt || 0) <= ASK_AFTER_MS) return true;
        if (!(j.offeredAt && now - j.offeredAt < OFFER_AGAIN_MS)) {
          waiting.push({ id: String(j.id), startedAt: j.startedAt || 0, tasks: jobTasks(j).slice() });
          j.offeredAt = now;
          // Stamped on the job as stored now, not the listed copy: another
          // tab may have finished tasks of it, or all of it, since the list
          // was read, and writing the listed copy back would bring those
          // back to be set up a second time.
          var key = JOB_PREFIX + j.id;
          self.store.get(key).then(function (got) {
            var current = got && got[key];
            if (!current) return null;
            current.offeredAt = now;
            var v = {};
            v[key] = current;
            return self.store.set(v);
          }).catch(function () { return null; });
        }
        return false;
      });
      return Promise.all(stale.map(function (j) { return self.dropJob(j); })).then(function () {
        return run.reduce(function (p, job) {
          return p.then(function (done) {
            return self.claimJob(job).then(function (claimed) {
              // Gone, or another tab holds it: that tab finishes it.
              if (!claimed) return done;
              // A job from an earlier version holds one task; a batch, several.
              var list = jobTasks(claimed).slice();
              if (!list.length) return done;
              var results = list.map(function () { return freshResult(); });
              return self.continueJob(claimed, results, function () {}, { maxWaitMs: 1 }).then(function (rs) {
                rs.forEach(function (r, i) {
                  if (!r.pending) done.push({ job: { id: claimed.id, task: list[i] }, result: r });
                });
                return done;
              });
            });
          });
        }, Promise.resolve([]));
      });
    }, function () { return []; }).then(withWaiting);
  };

  CGP.SectionCopier = SectionCopier;
  CGP.SectionCopier.JOB_PREFIX = JOB_PREFIX;
  CGP.SectionCopier.FP_PREFIX = FP_PREFIX;
  CGP.SectionCopier.BACKUP_PREFIX = BACKUP_PREFIX;
  CGP.SectionCopier.ASK_AFTER_MS = ASK_AFTER_MS;
})();
