/* Gradebook+ - "Delete Assignment" in an assignment column's "..." menu.
 *
 * Canvas's gradebook has no way to delete an assignment: the teacher has to
 * open the assignment, find its own menu and delete it there, then come back.
 * The column's menu (score-analysis.js adds the item, beside Analyze Scores)
 * now offers it, behind a confirmation that says what is at stake before
 * anything is sent:
 *   - how many students have turned it in or have a grade in it,
 *   - that a quiz's or graded discussion's assignment takes its quiz or
 *     discussion with it.
 * Cancel has the focus, so Enter or Escape never deletes.
 *
 * In a course linked with the teacher's other classes (Copy to other
 * classes), each class's copy is looked for the way the copy dialog finds it
 * (sync-runner.js survey(): a copy on Canvas's record, or the item this one
 * was copied from; never a same-titled item that came from elsewhere). The
 * classes that have one are listed, with a mark on those where students
 * turned it in or were graded, under one box, "Also delete it from your
 * other classes", off until ticked. Each copy is deleted the same way as
 * here (its assignment, which takes a quiz or discussion with it), only
 * once this one is, and Undo brings every one of them back.
 *
 * Canvas only marks it deleted: its submissions and grades are kept, and it
 * can be brought back. Canvas's gradebook cannot drop a column on its own,
 * so the page reloads once grades being saved have landed; the reloaded page
 * then offers Undo for a few minutes (kept in this tab's sessionStorage).
 * Undo is read back from Canvas before it says "restored". */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.AssignmentDeleteController) return;

  var esc = function (s) { return CGP.util.escapeHtml(String(s == null ? '' : s)); };
  var PENDING_PREFIX = 'cgp.deletedAssignment.';
  var UNDO_MS = 10 * 60 * 1000;
  var SAVE_WAIT_MS = 15000;

  var TRASH_SVG =
    '<svg class="cgp-delete-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9"' +
    ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    '<path d="M4 6.5h16M9.5 6.5V4.8c0-.7.6-1.3 1.3-1.3h2.4c.7 0 1.3.6 1.3 1.3v1.7"/>' +
    '<path d="M6.2 6.5l.9 12.4c.1 1 .9 1.6 1.8 1.6h6.2c.9 0 1.7-.7 1.8-1.6l.9-12.4"/>' +
    '<path d="M10 10.5v6M14 10.5v6"/></svg>';

  function defaultSession() {
    try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null; } catch (e) { return null; }
  }

  function AssignmentDeleteController(ctx) {
    this.model = ctx.model;
    this.api = ctx.api;
    this.writer = ctx.writer || null;
    this.courseId = String(ctx.courseId);
    this.settings = ctx.settings || (CGP.settings || null);
    this.origin = ctx.origin || (typeof location !== 'undefined' ? location.origin : '');
    this.copier = ctx.copier || (CGP.SectionCopier ? new CGP.SectionCopier({ api: this.api, origin: this.origin }) : null);
    this.courseNames = ctx.courseNames || function (api) {
      return CGP.teachingCourseList ? CGP.teachingCourseList(api) : Promise.resolve([]);
    };
    this.session = ctx.session || defaultSession();
    this.reload = ctx.reload || function () { location.reload(); };
    this.now = ctx.now || function () { return Date.now(); };
    this._dialog = null;
    this._onKey = null;
  }

  var P = AssignmentDeleteController.prototype;

  P.pendingKey = function () { return PENDING_PREFIX + this.courseId; };

  /* After the reload: say it is gone, and offer it back for a while. */
  P.start = function () {
    var ss = this.session;
    if (!ss) return;
    var rec = null;
    try { rec = JSON.parse(ss.getItem(this.pendingKey()) || 'null'); } catch (e) { rec = null; }
    try { ss.removeItem(this.pendingKey()); } catch (e) { /* storage blocked */ }
    if (!rec || !rec.id || this.now() - (rec.at || 0) > UNDO_MS) return;
    var self = this;
    var copies = rec.copies || [];
    var gone = copies.filter(function (c) { return c.ok; });
    var kept = copies.filter(function (c) { return !c.ok; });
    var where = gone.length ? ' here and in ' + (gone.length === 1 ? gone[0].name : gone.length + ' other classes') : '';
    // A notice, not a toast: a toast's Undo is gone in seconds. It stays for
    // the rest of the Undo window, or until the teacher answers it.
    var close = CGP.ui.notice('Deleted “' + (rec.name || 'the assignment') + '”' + where + '.', {
      id: 'cgp-delete-undo',
      actions: [{ label: 'Undo', run: function () { self.undo(rec); } }, { label: 'Dismiss' }]
    });
    var left = UNDO_MS - (this.now() - (rec.at || 0));
    if (typeof close === 'function') setTimeout(close, Math.max(0, left));
    if (kept.length) {
      CGP.ui.notice('Not deleted in ' + kept.map(function (c) { return c.name + (c.error ? ' (' + c.error + ')' : ''); }).join('; ') + '.',
        { id: 'cgp-delete-copies' });
    }
  };

  /* The other classes' copies of this assignment, as the copy dialog finds
   * them. [] when the course is not linked; null when they could not be read.
   * Each: {courseId, assignmentId, name, work} (work: turned in or graded). */
  P.findCopies = function (assignmentId) {
    var sync = CGP.sectionSync;
    var self = this;
    var meta = this.model.assignment(assignmentId);
    if (!meta || !sync || !this.copier || !this.settings) return Promise.resolve([]);
    var sibs = sync.siblings(this.settings.values.sectionGroups, this.origin, this.courseId);
    if (!sibs.length) return Promise.resolve([]);
    var type = meta.quizId ? 'quiz' : (meta.discussionTopicId ? 'discussion' : 'assignment');
    var srcId = type === 'quiz' ? meta.quizId : (type === 'discussion' ? meta.discussionTopicId : String(assignmentId));
    var api = this.api;
    var names = this.courseNames(api).then(null, function () { return []; });
    return api.sectionItem(this.courseId, type, srcId).then(function (o) {
      var item = sync.toItem(type, o);
      if (!item) return null;
      return self.copier.survey(self.courseId, [item], sibs, {}).then(function (sv) {
        var unread = 0;
        return Promise.all(sv.dests.map(function (d) {
          var info = (d.items || {})[type + ':' + item.id];
          if (d.error) { unread++; return null; }
          if (!info || !info.destId || info.status === 'restore') return null;
          // The copy's own assignment: a quiz's or discussion's is named on it.
          var read = type === 'assignment' ? api.sectionItem(d.courseId, 'assignment', info.destId)
            : api.sectionItem(d.courseId, type, info.destId).then(function (x) {
              return x && x.assignment_id ? api.sectionItem(d.courseId, 'assignment', x.assignment_id) : null;
            });
          return read.then(function (a) {
            if (!a || a.workflow_state === 'deleted') return null;
            return { courseId: String(d.courseId), assignmentId: String(a.id), published: a.published !== false,
              work: !!(a.has_submitted_submissions || a.graded_submissions_exist) };
          }, function () { unread++; return null; });
        })).then(function (found) {
          // A class that could not be read may well have a copy: "none" would
          // be a guess, so nothing found there is "couldn't be checked".
          if (unread && !found.some(Boolean)) throw new Error('unread');
          return found;
        });
      });
    }).then(function (found) {
      if (!found) return [];
      return names.then(function (list) {
        return found.filter(Boolean).map(function (c) {
          c.name = self.className(c.courseId, list);
          return c;
        });
      });
    }, function () { return null; });
  };

  P.className = function (id, list) {
    for (var i = 0; i < (list || []).length; i++) if (String(list[i].id) === String(id)) return list[i].name || ('Course ' + id);
    var g = CGP.sectionSync.groupFor(this.settings.values.sectionGroups, this.origin, id);
    return (g && g.names && g.names[String(id)]) || ('Course ' + id);
  };

  /* Students with work in it: turned in, or graded (a grade, or excused). */
  P.impact = function (assignmentId) {
    var self = this;
    var id = String(assignmentId);
    var loaded = this.model.loadedAssignments && this.model.loadedAssignments.has(id);
    var ready = loaded || !this.model.ensureAssignments ? Promise.resolve() : this.model.ensureAssignments([id]);
    return Promise.resolve(ready).then(function () {
      if (self.model.loadedAssignments && !self.model.loadedAssignments.has(id)) return null;
      var n = 0;
      self.model.studentOrder.forEach(function (uid) {
        var st = self.model.students.get(uid);
        if (!st || /^test student$/i.test(st.name || '')) return;
        var rec = self.model.cells.get(self.model.key(id, uid));
        if (rec && (rec.submittedAt || (rec.score !== null && rec.score !== undefined) || rec.excused)) n++;
      });
      return n;
    }, function () { return null; });
  };

  P.confirm = function (assignmentId) {
    var self = this;
    var id = String(assignmentId);
    var meta = this.model.assignment(id);
    if (!meta) return Promise.resolve(false);
    var name = meta.name || 'this assignment';
    var types = meta.submissionTypes || [];
    var goesWith = meta.quizId || types.indexOf('online_quiz') >= 0 ? 'Its quiz is deleted with it.'
      : (meta.discussionTopicId || types.indexOf('discussion_topic') >= 0 ? 'Its discussion is deleted with it, replies included.' : '');
    var root = this.showDialog(name,
      '<div class="cgp-delete__impact" data-impact="loading" role="status">Checking for student work…</div>' +
      (goesWith ? '<p class="cgp-delete__note">' + esc(goesWith) + '</p>' : '') +
      '<div class="cgp-delete__copies" data-copies="loading" role="status"></div>' +
      '<div class="cgp-roster__row cgp-roster__actions cgp-delete__actions">' +
      '<button type="button" class="cgp-roster__btn" data-act="cancel">Cancel</button>' +
      '<button type="button" class="cgp-roster__btn cgp-delete__go" data-act="delete">Delete</button></div>' +
      '<p class="cgp-delete__err" role="alert"></p>');
    var cancel = root.querySelector('[data-act="cancel"]');
    var go = root.querySelector('[data-act="delete"]');
    try { cancel.focus(); } catch (e) { /* ignore */ }
    var baseLabel = 'Delete';
    var copies = [];
    var also = function () {
      var box = root.querySelector('[data-role="also"]');
      return box && box.checked ? copies : [];
    };
    var label = function () {
      var n = also().length;
      return n ? 'Delete from ' + (n + 1) + ' classes' : baseLabel;
    };
    var copiesBox = root.querySelector('.cgp-delete__copies');
    var linked = this.settings && CGP.sectionSync &&
      CGP.sectionSync.siblings(this.settings.values.sectionGroups, this.origin, this.courseId).length;
    if (!linked) copiesBox.parentNode.removeChild(copiesBox);
    else {
      copiesBox.textContent = 'Looking for copies in your other classes…';
      this.findCopies(id).then(function (found) {
        if (self._dialog !== root) return;
        if (found === null) {
          copiesBox.setAttribute('data-copies', 'unknown');
          copiesBox.textContent = 'Copies in your other classes couldn’t be checked.';
          return;
        }
        copies = found;
        if (!found.length) {
          copiesBox.setAttribute('data-copies', 'none');
          copiesBox.textContent = 'Your other classes don’t have a copy.';
          return;
        }
        copiesBox.setAttribute('data-copies', 'some');
        copiesBox.innerHTML = '<label class="cgp-delete__also"><input type="checkbox" data-role="also"> ' +
          'Also delete it from your other classes</label>' +
          '<ul class="cgp-delete__classes">' + found.map(function (c) {
            return '<li>' + esc(c.name) + (c.work ? ' <span class="cgp-delete__work">has student work</span>' : '') + '</li>';
          }).join('') + '</ul>';
        root.querySelector('[data-role="also"]').addEventListener('change', function () {
          copiesBox.classList.toggle('is-on', !!this.checked);
          if (!go.disabled) go.textContent = label();
        });
      });
    }
    this.impact(id).then(function (n) {
      if (self._dialog !== root) return;
      var box = root.querySelector('.cgp-delete__impact');
      if (n === null) {
        box.setAttribute('data-impact', 'unknown');
        box.textContent = 'Student work in it couldn’t be checked.';
      } else if (n > 0) {
        box.setAttribute('data-impact', 'work');
        box.textContent = n + (n === 1 ? ' student has' : ' students have') + ' turned it in or been graded.';
        baseLabel = 'Delete with ' + (n === 1 ? '1 student’s' : n + ' students’') + ' work';
        if (!go.disabled) go.textContent = label();
      } else {
        box.setAttribute('data-impact', 'none');
        box.textContent = 'No student has turned it in or been graded.';
      }
    });
    return new Promise(function (resolve) {
      // ×, the backdrop and Esc answer it as Cancel does.
      self._onDismiss = function () { resolve(false); };
      cancel.addEventListener('click', function () { self.close(); resolve(false); });
      go.addEventListener('click', function () {
        if (go.disabled) return;
        go.disabled = true;
        cancel.disabled = true;
        go.textContent = 'Deleting…';
        var box = root.querySelector('[data-role="also"]');
        if (box) box.disabled = true;
        self.remove(id, name, also()).then(function (r) {
          if (r.ok) { resolve(true); return; }
          if (self._dialog !== root) { resolve(false); return; }
          root.querySelector('.cgp-delete__err').textContent = r.error;
          go.disabled = false;
          cancel.disabled = false;
          if (box) box.disabled = false;
          go.textContent = 'Try again';
          resolve(false);
        });
      });
    });
  };

  /* Send the delete; on success, reload once saves in flight have landed. */
  /* Already gone (another tab, or a lost answer to an earlier try) is the
   * same as deleted. */
  function goneOk(p) {
    return p.then(function () { return true; }, function (err) {
      if (err && err.status === 404) return true;
      throw err;
    });
  }

  /* This one first; the other classes' copies only once it is gone, so a
   * refusal here leaves every class as it was. */
  P.remove = function (id, name, copies) {
    var self = this;
    copies = copies || [];
    return goneOk(this.api.deleteAssignment(this.courseId, id)).then(function () {
      CGP.diag.bump('assignment.deleted');
      var gate = CGP.util.pool ? CGP.util.pool(3) : function (f) { return f(); };
      return Promise.all(copies.map(function (c) {
        return gate(function () {
          return goneOk(self.api.deleteAssignment(c.courseId, c.assignmentId)).then(function () {
            return { courseId: c.courseId, assignmentId: c.assignmentId, name: c.name, ok: true, published: c.published !== false };
          }, function (err) {
            return { courseId: c.courseId, assignmentId: c.assignmentId, name: c.name, ok: false,
              error: CGP.util.describeApiError(err, { fallback: 'Canvas refused' }) };
          });
        });
      }));
    }).then(function (done) {
      try {
        var meta = self.model.assignment(id);
        var rec = { id: id, name: name, at: self.now(), published: !meta || meta.published !== false, copies: done };
        if (self.session) self.session.setItem(self.pendingKey(), JSON.stringify(rec));
      } catch (e) { /* no Undo after the reload, but it is deleted */ }
      return self.whenSaved().then(function () {
        self.close();
        self.reload();
        return { ok: true };
      });
    }, function (err) {
      return { ok: false, error: 'Not deleted: ' + CGP.util.describeApiError(err, { fallback: 'Canvas refused.' }) };
    });
  };

  /* Grades the teacher just typed are still being saved: a reload would
   * drop them. Waits for them (not for ever). */
  P.whenSaved = function () {
    var w = this.writer;
    if (!w || !w.inflight || !w.inflight.size) return Promise.resolve();
    var until = this.now() + SAVE_WAIT_MS;
    var self = this;
    return new Promise(function (resolve) {
      (function check() {
        if (!w.inflight.size || self.now() > until) { resolve(); return; }
        setTimeout(check, 200);
      })();
    });
  };

  /* Bring one back and read it back: only Canvas having it again counts.
   * Canvas restores an assignment as published only when it has student
   * submissions, so one that was published goes back to published: students
   * see it again as they did before the delete. */
  P.restoreOne = function (courseId, assignmentId, wasPublished) {
    var api = this.api;
    return api.restoreAssignment(courseId, assignmentId).then(null, function () { return null; }).then(function () {
      return api.assignmentExists(courseId, assignmentId);
    }).then(function (back) {
      if (!back) return false;
      if (wasPublished && back.published === false && api.setItemPublished) {
        return api.setItemPublished(courseId, 'assignment', assignmentId, true).then(function () { return true; }, function () { return true; });
      }
      return true;
    }).then(null, function () { return false; });
  };

  P.undo = function (rec) {
    var self = this;
    var name = rec.name || 'the assignment';
    var copies = (rec.copies || []).filter(function (c) { return c.ok; });
    CGP.ui.toast('Restoring “' + name + '”…');
    // Every class is tried, whichever fails: a copy is never left deleted
    // because this class's restore was refused.
    return Promise.all([this.restoreOne(this.courseId, rec.id, rec.published !== false)].concat(copies.map(function (c) {
      return self.restoreOne(c.courseId, c.assignmentId, c.published !== false);
    }))).then(function (backs) {
      var here = backs[0];
      var missed = copies.filter(function (c, i) { return !backs[i + 1]; });
      var where = '/courses/' + encodeURIComponent(self.courseId) + '/undelete';
      if (!here) {
        CGP.ui.notice('“' + name + '” couldn’t be restored from here' +
          (missed.length ? ', nor in ' + missed.map(function (c) { return c.name; }).join(', ') : '') +
          '. Canvas’s Restore Deleted Items page can bring it back.', {
          actions: [{ label: 'Open Restore Deleted Items', run: function () { location.href = where; } }]
        });
        return false;
      }
      if (missed.length) {
        CGP.ui.notice('Restored here, but not in ' + missed.map(function (c) { return c.name; }).join(', ') +
          '. Its Restore Deleted Items page can bring it back.', { id: 'cgp-delete-copies' });
      }
      CGP.ui.toast('Restored “' + name + '”' + (copies.length && !missed.length ? ' in every class' : '') + '. Reloading…');
      setTimeout(function () { self.reload(); }, missed.length ? 4000 : 900);
      return true;
    });
  };

  /* --------------------------------------------------------------- dialog */

  P.showDialog = function (title, bodyHtml) {
    this.close();
    var self = this;
    var root = document.createElement('div');
    root.className = 'cgp-stats cgp-delete';
    root.innerHTML =
      '<div class="cgp-stats__backdrop"></div>' +
      '<div class="cgp-stats__panel cgp-delete__panel" role="alertdialog" aria-modal="true" aria-labelledby="cgp-delete-title" tabindex="-1">' +
      '<header><div><div class="cgp-stats__eyebrow cgp-delete__eyebrow">' + TRASH_SVG + 'Delete assignment</div>' +
      '<h2 id="cgp-delete-title">' + esc(title) + '</h2></div>' +
      '<button type="button" class="cgp-stats__close" aria-label="Close">×</button></header>' +
      '<div class="cgp-stats__body">' + bodyHtml + '</div></div>';
    var dismiss = function () {
      // Never while the delete is on its way: its answer is still to come.
      var go = root.querySelector('.cgp-delete__go');
      if (go && go.disabled) return;
      var answer = self._onDismiss;
      self.close();
      if (answer) answer();
    };
    root.querySelector('.cgp-stats__backdrop').addEventListener('click', dismiss);
    root.querySelector('.cgp-stats__close').addEventListener('click', dismiss);
    this._onKey = function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); dismiss(); }
    };
    document.addEventListener('keydown', this._onKey, true);
    document.body.appendChild(root);
    this._dialog = root;
    return root;
  };

  P.close = function () {
    this._onDismiss = null;
    if (this._onKey) document.removeEventListener('keydown', this._onKey, true);
    this._onKey = null;
    if (this._dialog && this._dialog.parentNode) this._dialog.parentNode.removeChild(this._dialog);
    this._dialog = null;
  };

  AssignmentDeleteController.TRASH_SVG = TRASH_SVG;
  AssignmentDeleteController.UNDO_MS = UNDO_MS;
  CGP.AssignmentDeleteController = AssignmentDeleteController;
})();
