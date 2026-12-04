/* Gradebook+ - multi-cell selection.
 *
 * Cmd/Ctrl-click adds a cell, Shift-click extends a rectangle, Escape clears.
 * Selection lives in identity space (assignment id + student id), so it stays
 * correct while rows and columns virtualize. Selected cells get an outline
 * and tint; with two or more selected, a floating bar shows the count and a
 * Comment button (showBar). */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.SelectionController) return;

  function SelectionController(ctx) {
    this.adapter = ctx.adapter;
    this.model = ctx.model;
    this.settings = ctx.settings;
    this.bulkComment = ctx.bulkComment || null;
    this.api = ctx.api || null;
    this.courseId = ctx.courseId || (ctx.model && ctx.model.courseId) || null;
    // Canvas's Student View "Test Student" user ids (see isTestTarget).
    this.testIds = new Set();
    this.requestPaint = ctx.requestPaint;
    this.keys = new Map();   // "assignmentId:userId" -> {assignmentId, userId, rowIndex, colIndex}
    this.anchor = null;
    this.pending = '';
    // When the set of selected cells last actually changed (add/toggle/
    // extend) - read by keyboard.js's C shortcut to tell a stale, leftover-
    // focused editor (predates this) from one genuinely focused since (does
    // not: it is what the teacher is looking at right now, selection or not).
    this.changedAt = 0;
    this.barEl = null;
  }

  var P = SelectionController.prototype;

  P.size = function () { return this.keys.size; };
  P.isEmpty = function () { return this.keys.size === 0; };

  P.targets = function () {
    return Array.from(this.keys.values()).map(function (t) {
      return { assignmentId: t.assignmentId, userId: t.userId };
    });
  };

  P.showBar = function () {
    var count = this.keys.size;
    if (count <= 1) {
      this.hideBar();
      return;
    }
    if (typeof document === 'undefined') return;
    if (!this.barEl || !this.barEl.isConnected) {
      var bar = document.createElement('div');
      bar.id = 'cgp-selection-bar';
      bar.className = 'cgp-selection-bar';
      var self = this;
      bar.addEventListener('mousedown', function (e) {
        // Prevent Canvas from stealing focus or triggering SlickGrid cell selection
        e.stopPropagation();
        var btn = e.target && e.target.closest ? e.target.closest('button') : null;
        if (btn && btn.classList.contains('cgp-selection-bar__close')) {
          e.preventDefault();
          self.clear();
        }
      });
      bar.addEventListener('pointerdown', function (e) {
        e.stopPropagation();
      });
      bar.addEventListener('click', function (e) {
        e.stopPropagation();
        var btn = e.target && e.target.closest ? e.target.closest('button') : null;
        if (!btn) return;
        if (btn.classList.contains('cgp-selection-bar__comment')) {
          e.preventDefault();
          var bc = self.bulkComment || CGP.bulkComment;
          if (bc) bc.open(self.targets());
        } else if (btn.classList.contains('cgp-selection-bar__close')) {
          e.preventDefault();
          self.clear();
        }
      });
      (document.body || document.documentElement).appendChild(bar);
      this.barEl = bar;
    }
    this.barEl.classList.remove('cgp-selection-bar--hidden');
    if (this.barEl.style && this.barEl.style.setProperty) {
      this.barEl.style.setProperty('display', 'flex', 'important');
    } else {
      this.barEl.style.display = 'flex';
    }
    this.barEl.innerHTML =
      '<span class="cgp-selection-bar__count">' + count + ' cells selected</span>' +
      '<button type="button" class="cgp-selection-bar__btn cgp-selection-bar__comment" title="Add comment to selected cells (C)">' +
        '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 10.5a2 2 0 0 1-2 2H5l-3 3V3.5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v7z"/></svg>' +
        '<span>Comment (C)</span>' +
      '</button>' +
      '<button type="button" class="cgp-selection-bar__close" title="Clear selection (Esc)" aria-label="Clear selection">×</button>';
  };

  P.hideBar = function () {
    if (this.barEl) {
      this.barEl.classList.add('cgp-selection-bar--hidden');
      if (this.barEl.style && this.barEl.style.setProperty) {
        this.barEl.style.setProperty('display', 'none', 'important');
      } else {
        this.barEl.style.display = 'none';
      }
      if (this.barEl.parentElement) {
        this.barEl.parentElement.removeChild(this.barEl);
      }
      this.barEl = null;
    }
  };

  P.clear = function (opts) {
    this.hideBar();
    this.anchor = null;
    if (!this.keys.size && !this.pending) return;
    this.keys.clear();
    this.anchor = null;
    this.pending = '';
    this._extendToken = null;
    this.repaint();
    CGP.diag.set('selectionSize', 0);
    if (!(opts && opts.silent)) CGP.diag.log('selection.cleared');
  };

  /* Canvas's Test Student is never part of a selection - not by Ctrl-click,
   * not inside a Shift-click range, not as the seeded active cell - so M / E /
   * L, a typed grade or a bulk comment can never land on it, whether its row
   * is shown or hidden. Two independent signals: its user id (read once from
   * the course's StudentViewEnrollment), and the adapter's own check of the
   * row's name, which needs no request at all. */
  P.loadTestIds = function () {
    var self = this;
    if (this._testIdsLoading || !this.api || typeof this.api.testStudentIds !== 'function' || !this.courseId) {
      return Promise.resolve(this.testIds);
    }
    this._testIdsLoading = Promise.resolve(this.api.testStudentIds(this.courseId)).then(function (ids) {
      (ids || []).forEach(function (id) { self.testIds.add(String(id)); });
      // Anything picked up before the ids arrived comes back out.
      if (self.testIds.size && self.keys.size) self.dropTestTargets();
      return self.testIds;
    }, function () {
      self._testIdsLoading = null;   // try again on the next start/gesture
      return self.testIds;
    });
    return this._testIdsLoading;
  };

  P.isTestTarget = function (t) {
    if (!t) return false;
    var uid = t.userId !== undefined ? t.userId : t.studentId;
    if (uid !== undefined && uid !== null && this.testIds.has(String(uid))) return true;
    var row = t.rowIndex;
    if (row !== null && row !== undefined && this.adapter &&
        typeof this.adapter.isTestStudentRowIndex === 'function') {
      try { if (this.adapter.isTestStudentRowIndex(row)) return true; } catch (err) { /* treat as not test */ }
    }
    return false;
  };

  P.dropTestTargets = function () {
    var self = this;
    var dropped = 0;
    Array.from(this.keys.entries()).forEach(function (entry) {
      if (self.isTestTarget(entry[1])) { self.keys.delete(entry[0]); dropped++; }
    });
    if (dropped) {
      this.changedAt = Date.now();
      CGP.diag.bump('selection.testStudentSkipped', dropped);
      CGP.diag.set('selectionSize', this.keys.size);
      this.showBar();
      this.repaint();
    }
    return dropped;
  };

  P.add = function (info) {
    if (!info || info.columnType !== 'assignment' || !info.assignmentId || !info.studentId) return false;
    if (this.isTestTarget(info)) {
      CGP.diag.bump('selection.testStudentSkipped');
      return false;
    }
    this._extendToken = null;   // a Shift-click range still resolving is now stale
    var key = CGP.gridMap.cellKey(info.assignmentId, info.studentId);
    this.keys.set(key, {
      assignmentId: String(info.assignmentId), userId: String(info.studentId),
      rowIndex: info.rowIndex, colIndex: info.colIndex
    });
    this.anchor = { rowIndex: info.rowIndex, colIndex: info.colIndex };
    this.changedAt = Date.now();
    this.showBar();
    return true;
  };

  P.toggle = function (info) {
    if (!info || info.columnType !== 'assignment' || !info.assignmentId || !info.studentId) return;
    this._extendToken = null;   // a Shift-click range still resolving is now stale
    var key = CGP.gridMap.cellKey(info.assignmentId, info.studentId);
    if (this.keys.has(key)) {
      this.keys.delete(key);
      if (this.keys.size === 0) this.anchor = null;
      this.changedAt = Date.now();
    } else {
      this.add(info);
    }
    this.showBar();
    this.repaint();
    CGP.diag.set('selectionSize', this.keys.size);
  };

  /* Shift-click: select the rectangle from the anchor to this cell.
   *
   * Every row in the rectangle is confirmed live first (see
   * adapter.ensureRowsMapped): rows the grid never rendered, or rows whose
   * cached student is stale after a sort or filter, would otherwise be
   * silently left out of - or, worse, wrongly put into - a selection that
   * M/E/L or a comment is then applied to. */
  P.extendTo = function (info) {
    var self = this;
    if (!info || info.rowIndex === null || info.colIndex === null) return Promise.resolve(false);
    var anchor = this.anchor || { rowIndex: info.rowIndex, colIndex: info.colIndex };
    var focus = { rowIndex: info.rowIndex, colIndex: info.colIndex };
    var r0 = Math.min(anchor.rowIndex, focus.rowIndex);
    var count = Math.abs(anchor.rowIndex - focus.rowIndex) + 1;
    var mapped = typeof this.adapter.ensureRowsMapped === 'function'
      ? this.adapter.ensureRowsMapped(r0, count)
      : Promise.resolve(true);
    var token = this._extendToken = {};
    return Promise.resolve(mapped).then(function (ok) {
      if (token !== self._extendToken) return false;   // a newer gesture won
      if (ok === false) {
        CGP.diag.warn('selection.rangeUnconfirmed', { rows: count });
        CGP.ui.error('Gradebook+ couldn\u2019t confirm every student in that range, so nothing was selected. ' +
          'Scroll so the whole range is on screen and try again.');
        return false;
      }
      self.applyRange(anchor, focus);
      return true;
    });
  };

  P.applyRange = function (anchor, focus) {
    var self = this;
    var targets = CGP.gridMap.rangeTargets(anchor, focus, {
      studentAt: function (r) { return self.adapter.studentAt(r); },
      columnAt: function (c) { return self.adapter.columnAt(c); }
    });
    this.keys.clear();
    var skipped = 0;
    targets.forEach(function (t) {
      if (self.isTestTarget(t)) { skipped++; return; }
      self.keys.set(CGP.gridMap.cellKey(t.assignmentId, t.userId), t);
    });
    if (skipped) CGP.diag.bump('selection.testStudentSkipped', skipped);
    this.anchor = anchor;
    this.changedAt = Date.now();
    this.showBar();
    this.repaint();
    CGP.diag.set('selectionSize', this.keys.size);
  };

  P.setPending = function (text) {
    this.pending = text || '';
    this.repaint();
  };

  /** Applies selection classes to whatever cells are rendered right now. */
  P.paint = function (cells) {
    var self = this;
    if (this.keys.size <= 1 && this.barEl) {
      this.hideBar();
    }
    (cells || []).forEach(function (info) {
      if (!info.el) return;
      var selected = !!(info.assignmentId && info.studentId &&
        self.keys.has(CGP.gridMap.cellKey(info.assignmentId, info.studentId)));
      if (selected !== info.el.classList.contains('cgp-sel')) info.el.classList.toggle('cgp-sel', selected);
      if (selected && self.pending) {
        if (info.el.getAttribute('data-cgp-pending') !== self.pending) {
          info.el.setAttribute('data-cgp-pending', self.pending);
        }
        info.el.classList.add('cgp-has-pending');
      } else if (info.el.hasAttribute('data-cgp-pending')) {
        info.el.removeAttribute('data-cgp-pending');
        info.el.classList.remove('cgp-has-pending');
      }
    });
  };

  P.repaint = function () {
    if (this.requestPaint) this.requestPaint();
  };

  /* Our own controls inside a cell keep their own gestures: Cmd-click on the
   * submission link must still open a tab, a click on the comment bubble
   * still opens its popover. */
  var OWN_CELL_CONTROLS = '.cgp-sub, .cgp-cmt, a[href], button, [role="button"], input, textarea, select';

  /* The cell Canvas is showing as active (its blue outline), as a selection
   * target - or null. See the seeding note in start(). */
  P.activeTarget = function () {
    if (!this.adapter || typeof this.adapter.activeCellInfo !== 'function') return null;
    var info = null;
    try { info = this.adapter.activeCellInfo(); } catch (err) { info = null; }
    if (!info || info.columnType !== 'assignment' || !info.assignmentId || !info.studentId) return null;
    if (info.rowIndex === null || info.colIndex === null) return null;
    if (this.isTestTarget(info)) return null;
    return info;
  };

  /* With nothing selected, the cell Canvas shows as active becomes the
   * reference point (anchor) for the next Cmd/Ctrl-click - exactly as a plain
   * click on it makes it. Called whenever Canvas's active cell moves by
   * keyboard (Enter, Tab, the arrows) or its editor opens on a cell. */
  P.followActive = function (info) {
    if (this.keys.size) return;
    var t = info && info.columnType === 'assignment' && info.assignmentId && info.studentId &&
      info.rowIndex !== null && info.rowIndex !== undefined &&
      info.colIndex !== null && info.colIndex !== undefined && !this.isTestTarget(info)
      ? info : this.activeTarget();
    if (t) this.anchor = { rowIndex: t.rowIndex, colIndex: t.colIndex };
  };

  var NAV_KEYS = { Enter: 1, Tab: 1, ArrowUp: 1, ArrowDown: 1, ArrowLeft: 1, ArrowRight: 1 };
  // The grid itself: its cells, its panes, or the focus holder SlickGrid
  // keeps inside its container while the teacher moves with the keyboard.
  function inGrid(el) {
    return !!(el && el.closest && el.closest('.slick-cell, .slick-viewport, .slick-pane, .grid-canvas, [class*="slickgrid_"], #gradebook_grid'));
  }

  P.start = function () {
    var self = this;
    this.loadTestIds();
    // The cell (and moment) of the last modifier gesture we took over, so the
    // click / dblclick / contextmenu events that the browser fires right
    // after that same mousedown can be kept away from Canvas too.
    this._claimed = null;

    function claimedFor(e) {
      var c = self._claimed;
      if (!c || Date.now() - c.at > 1500) return false;
      var cell = e.target && e.target.closest ? e.target.closest('.slick-cell') : null;
      return !!cell && cell === c.cell;
    }
    function swallow(e) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
    }

    document.addEventListener('mousedown', function (e) {
      if (!self.settings.values.multiCellSelection) return;
      if (e.button !== 0) return;
      var modifierAdd = e.metaKey || e.ctrlKey;
      var modifierRange = e.shiftKey;
      // Every new press ends the previous claim, so a quick Cmd-click on a
      // cell's own submission link right after Cmd-clicking that cell still
      // opens the link (its click is not mistaken for the claimed gesture's).
      self._claimed = null;
      if ((modifierAdd || modifierRange) && e.target && e.target.closest &&
          e.target.closest(OWN_CELL_CONTROLS)) return;
      var info = self.adapter.cellInfo(e.target);
      // Any newer gesture outranks a Shift-click range still waiting on its
      // rows to be confirmed; extendTo issues its own fresh token below.
      self._extendToken = null;

      if (!info) {
        var inOurControls = e.target && e.target.closest &&
          e.target.closest('#cgp-selection-bar, #cgp-bulk-comment, .cgp-pop, [role="dialog"], .ui-dialog');
        if (!inOurControls && !modifierAdd && !modifierRange && self.keys.size) {
          self.clear({ silent: true });
        }
        return;
      }
      if (!modifierAdd && !modifierRange) {
        if (self.keys.size) self.clear({ silent: true });
        // A plain click selects nothing of ours - Canvas activates the cell
        // as usual - but it is still the reference point a teacher expects
        // the NEXT Shift-click to extend a range from, the same way a
        // spreadsheet works. Without this, the range's anchor exists only
        // once a cell has been Cmd/Ctrl-clicked first, so a plain click on
        // one row followed by Shift-click on another selected only the
        // second row - a rectangle of one cell - and which row was clicked
        // first (top or bottom) looked like it mattered, when really
        // neither order actually built a range yet.
        if (info.columnType === 'assignment' && info.rowIndex !== null && info.colIndex !== null) {
          self.anchor = { rowIndex: info.rowIndex, colIndex: info.colIndex };
        }
        return;
      }
      if (info.columnType !== 'assignment') return;
      // Take the gesture away from Canvas so it does not open an editor.
      swallow(e);
      self._claimed = { cell: info.el, at: Date.now() };
      if (modifierRange) {
        // With nothing selected yet, the range starts where Canvas's active
        // cell is now - the teacher may have moved it with the arrow keys or
        // Tab since the last mouse click.
        if (!self.keys.size) {
          var from = self.activeTarget();
          if (from) self.anchor = { rowIndex: from.rowIndex, colIndex: from.colIndex };
        }
        self.extendTo(info);
        return;
      }
      // Spreadsheet behaviour: the cell Canvas is already showing as active
      // (the one plain-clicked first, drawn with the same blue outline a
      // selected cell gets) is part of what the teacher sees as selected, so
      // the first Cmd/Ctrl-click adds to it instead of silently leaving it
      // out - otherwise M / E / L or a comment skipped a cell that looked
      // selected.
      if (!self.keys.size) {
        var active = self.activeTarget();
        // Only the cell the teacher just plain-clicked (the anchor that click
        // recorded, which clear() resets) - never a cell Canvas has kept
        // active from long ago or after Escape.
        var isAnchor = active && self.anchor &&
          active.rowIndex === self.anchor.rowIndex && active.colIndex === self.anchor.colIndex;
        if (isAnchor && !(String(active.assignmentId) === String(info.assignmentId) &&
            String(active.studentId) === String(info.studentId))) {
          self.add(active);
        }
      }
      self.toggle(info);
    }, true);

    // SlickGrid activates (and opens an editor in) a cell on `click`, not on
    // mousedown, so stopping the mousedown alone still let Canvas grab the
    // cell a beat later: the editor covered the cell just selected and the
    // focus moved into it, which made the selection look like it had not
    // happened at all.
    document.addEventListener('click', function (e) {
      if (claimedFor(e)) swallow(e);
    }, true);
    // Two quick modifier clicks on one cell are a double-click, which would
    // otherwise open the grade tray (cell-actions.js) on top of the selection.
    document.addEventListener('dblclick', function (e) {
      if ((e.metaKey || e.ctrlKey || e.shiftKey) && claimedFor(e)) swallow(e);
    }, true);
    // On a Mac, Ctrl-click is also a right-click: the browser's context menu
    // popped up over the cell that had just been selected.
    document.addEventListener('contextmenu', function (e) {
      if (e.ctrlKey && claimedFor(e)) e.preventDefault();
    }, true);

    // The active cell moves by keyboard too - Enter after typing a grade,
    // Tab, the arrows - and keeps the same outline wherever it lands, so it
    // looks just as much a part of the selection as a plain-clicked one.
    // Only a plain click used to set the anchor, so the first Cmd/Ctrl-click
    // after keyboard navigation silently left that outlined cell out: a bulk
    // comment (or M / E / L, or a typed grade) then reached every cell the
    // teacher saw selected but one. (Shift-click already starts from the
    // active cell; see the mousedown handler.) Canvas opens its editor on
    // the cell it moves to, so focusin says where it landed; a navigation
    // key is followed up a moment later in case no editor opened.
    document.addEventListener('focusin', function (e) {
      if (!self.settings.values.multiCellSelection || self.keys.size) return;
      var t = e.target;
      if (!t || !t.closest || !t.closest('.slick-cell')) return;
      var info = null;
      try { info = self.adapter.cellInfo(t); } catch (err) { info = null; }
      self.followActive(info);
    }, true);
    document.addEventListener('keydown', function (e) {
      if (!self.settings.values.multiCellSelection || self.keys.size) return;
      if (!NAV_KEYS[e.key] || e.metaKey || e.ctrlKey || e.altKey) return;
      // Only keys pressed in the grid move Canvas's active cell. An arrow or
      // Enter typed anywhere else (Find student, a dialog, the comment box)
      // must not make a cell Canvas merely kept active - from long ago, or
      // after Escape - the anchor the next Cmd/Ctrl-click adds.
      if (!inGrid(e.target)) return;
      setTimeout(function () { self.followActive(null); }, 200);
    }, true);
  };

  CGP.SelectionController = SelectionController;
})();
