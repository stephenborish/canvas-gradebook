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
    CGP.ui.toast('Deleted “' + (rec.name || 'the assignment') + '”.', {
      action: { label: 'Undo', run: function () { self.undo(rec); } }
    });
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
      '<div class="cgp-roster__row cgp-roster__actions cgp-delete__actions">' +
      '<button type="button" class="cgp-roster__btn" data-act="cancel">Cancel</button>' +
      '<button type="button" class="cgp-roster__btn cgp-delete__go" data-act="delete">Delete</button></div>' +
      '<p class="cgp-delete__err" role="alert"></p>');
    var cancel = root.querySelector('[data-act="cancel"]');
    var go = root.querySelector('[data-act="delete"]');
    try { cancel.focus(); } catch (e) { /* ignore */ }
    this.impact(id).then(function (n) {
      if (self._dialog !== root) return;
      var box = root.querySelector('.cgp-delete__impact');
      if (n === null) {
        box.setAttribute('data-impact', 'unknown');
        box.textContent = 'Student work in it couldn’t be checked.';
      } else if (n > 0) {
        box.setAttribute('data-impact', 'work');
        box.textContent = n + (n === 1 ? ' student has' : ' students have') + ' turned it in or been graded.';
        go.textContent = 'Delete with ' + (n === 1 ? '1 student’s' : n + ' students’') + ' work';
      } else {
        box.setAttribute('data-impact', 'none');
        box.textContent = 'No student has turned it in or been graded.';
      }
    });
    return new Promise(function (resolve) {
      cancel.addEventListener('click', function () { self.close(); resolve(false); });
      go.addEventListener('click', function () {
        if (go.disabled) return;
        go.disabled = true;
        cancel.disabled = true;
        go.textContent = 'Deleting…';
        self.remove(id, name).then(function (r) {
          if (r.ok) { resolve(true); return; }
          if (self._dialog !== root) { resolve(false); return; }
          root.querySelector('.cgp-delete__err').textContent = r.error;
          go.disabled = false;
          cancel.disabled = false;
          go.textContent = 'Try again';
          resolve(false);
        });
      });
    });
  };

  /* Send the delete; on success, reload once saves in flight have landed. */
  P.remove = function (id, name) {
    var self = this;
    return this.api.deleteAssignment(this.courseId, id).then(function () { return true; }, function (err) {
      // Already gone (another tab, or a lost answer to this one): the same
      // as deleted, as far as this column is concerned.
      if (err && err.status === 404) return true;
      throw err;
    }).then(function () {
      CGP.diag.bump('assignment.deleted');
      try {
        if (self.session) self.session.setItem(self.pendingKey(), JSON.stringify({ id: id, name: name, at: self.now() }));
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

  P.undo = function (rec) {
    var self = this;
    var name = rec.name || 'the assignment';
    CGP.ui.toast('Restoring “' + name + '”…');
    return this.api.restoreAssignment(this.courseId, rec.id).then(null, function () { return null; }).then(function () {
      return self.api.assignmentExists(self.courseId, rec.id);
    }).then(function (back) {
      if (!back) throw new Error('not restored');
      CGP.ui.toast('Restored “' + name + '”. Reloading…');
      setTimeout(function () { self.reload(); }, 900);
      return true;
    }).then(null, function () {
      var where = '/courses/' + encodeURIComponent(self.courseId) + '/undelete';
      CGP.ui.notice('“' + name + '” couldn’t be restored from here. Canvas’s Restore Deleted Items page can bring it back.', {
        actions: [{ label: 'Open Restore Deleted Items', run: function () { location.href = where; } }]
      });
      return false;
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
      self.close();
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
    if (this._onKey) document.removeEventListener('keydown', this._onKey, true);
    this._onKey = null;
    if (this._dialog && this._dialog.parentNode) this._dialog.parentNode.removeChild(this._dialog);
    this._dialog = null;
  };

  AssignmentDeleteController.TRASH_SVG = TRASH_SVG;
  AssignmentDeleteController.UNDO_MS = UNDO_MS;
  CGP.AssignmentDeleteController = AssignmentDeleteController;
})();
