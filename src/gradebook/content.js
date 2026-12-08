/* Gradebook+ - entry point.
 *
 * Decides which page we are on, waits for Canvas to render its grid, then wires
 * the controllers together. All repainting funnels through one rAF-batched
 * pass, and the MutationObserver ignores mutations caused by our own nodes so
 * Canvas rerenders can never turn into a render loop. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP._booted) return;
  CGP._booted = true;

  var OURS = /(^|\s)cgp-/;
  // Settings that only remember how a panel was last laid out.
  var PANEL_ONLY_SETTINGS = ['rosterPrefs', 'groupPrefs', 'dashboardPins'];

  function isOurNode(node) {
    if (!node) return false;
    if (node.nodeType === 3) return false;
    if (node.classList && OURS.test(node.className || '')) return true;
    if (node.closest && node.closest('.cgp-marks, .cgp-pop, .cgp-course-menu, .cgp-toast')) return true;
    return false;
  }

  function isOurMutation(rec) {
    if (isOurNode(rec.target)) return true;
    var added = Array.prototype.slice.call(rec.addedNodes || []);
    var removed = Array.prototype.slice.call(rec.removedNodes || []);
    var all = added.concat(removed);
    if (!all.length) return false;
    return all.every(isOurNode);
  }

  function waitFor(test, timeoutMs) {
    return new Promise(function (resolve) {
      if (test()) { resolve(true); return; }
      var started = Date.now();
      var timer = setInterval(function () {
        if (test()) { clearInterval(timer); resolve(true); return; }
        if (Date.now() - started > timeoutMs) { clearInterval(timer); resolve(false); }
      }, 200);
    });
  }

  // The page-context bridge (src/page/env-bridge.js) is a MAIN-world
  // content script of its own - declared in manifest.json for
  // *.instructure.com and registered by background.js for self-hosted
  // domains - so it is never injected from here. Injecting a second copy
  // used to run every grid-sizing request twice, and required exposing the
  // file to every website as a web-accessible resource.
  //
  // No web fonts are loaded either: the stylesheets fall back to system
  // fonts, so nothing on a gradebook page is fetched from a third party.

  function startGradebook(courseId) {
    var settings = CGP.settings;
    var api = new CGP.CanvasApi();
    var model = new CGP.GradebookModel(api, courseId);
    var adapter = new CGP.GradebookDomAdapter();
    var registry = new CGP.CellRegistry();

    document.documentElement.classList.add('cgp-gradebook');
    document.documentElement.classList.add('cgp-on');

    // Bound and injected as early as possible - before the model's own first
    // network round trip even starts, ideally - so the grading period Canvas
    // is actually using has the best chance of being known BEFORE init()'s
    // one and only whole-roster Total read, rather than correcting it
    // afterwards. See env-bridge.js and model.setGradingPeriod. A late
    // arrival still self-corrects; it is just one extra read instead of zero.
    // Canvas's current View Options for this course (env-bridge.js), so the
    // sync below opens Canvas's settings dialog only when one differs.
    var canvasViewOptions = null;
    window.addEventListener('message', function (e) {
      if (e.source !== window || !e.data || e.data.source !== 'cgp-env') return;
      var env = e.data.env || {};
      if (env.viewOptions && typeof env.viewOptions === 'object') canvasViewOptions = env.viewOptions;
      if (env.currentUserId) CGP.diag.set('envUserId', String(env.currentUserId));
      if (env.courseId) CGP.diag.set('envCourseId', String(env.courseId));
      if (env.currentGradingPeriodId !== undefined) {
        model.setGradingPeriod(env.currentGradingPeriodId);
        startReadingCourse();
      }
    });

    /* The course's assignments, roster and totals are read straight away -
     * while Canvas is still loading and drawing its own grid, which on a big
     * course takes seconds - instead of only once that grid is on screen.
     * That wait used to sit in front of every read the gradebook makes, so
     * the first comment bubble, status mark or Total could not appear until
     * Canvas's own load AND all of ours had run one after the other.
     *
     * Started on the bridge's first answer (so the grading period Canvas is
     * showing is already known and the Total is read once, for the right
     * period), or after a short wait if no answer comes; a period learned
     * later still corrects itself (model.setGradingPeriod). A failure here
     * is retried, and reported, by initWithRetry once the grid is up. */
    var courseReadStarted = false;
    function startReadingCourse() {
      if (courseReadStarted) return;
      courseReadStarted = true;
      CGP.diag.mark('courseReadStarted');
      CGP.diag.set('modelInitStartedAt', Math.round(typeof performance !== 'undefined' ? performance.now() : 0));
      model.init().catch(function () { /* retried below, after the grid appears */ });
    }
    // Canvas's own in-page store (canvas-store.js) and the other tabs of this
    // course (live-sync.js): where every saved submission goes next.
    var canvasStore = new CGP.CanvasStore({ model: model, requestPaint: function () { paint(); } });
    canvasStore.listen();
    var liveSync = new CGP.LiveSync({ courseId: courseId, settings: settings });

    // A grade, status or comment Canvas saved through its own UI (the Grade
    // Detail Tray, the grid's own editor) - see write-watch.js. Canvas's own
    // store already has it; the model never heard about it, so that one cell
    // is re-read - a burst on the same cell (status, then comment) collapses
    // into one read - and other tabs (an open SpeedGrader) are told.
    var nativeRefresh = {};
    function refreshAfterNativeWrite(assignmentId, userId, gradeMayChange) {
      var k = assignmentId + ':' + userId;
      var pending = nativeRefresh[k];
      if (pending) clearTimeout(pending.timer);
      var totals = gradeMayChange || !!(pending && pending.totals);
      // The cell as it was before the first save of this burst.
      var before = pending ? pending.before : model.cell(assignmentId, userId);
      if (!pending && before) before = Object.assign({}, before, { at: Date.now() });
      model.noteNativeWrite(assignmentId, userId);
      nativeRefresh[k] = { totals: totals, before: before, timer: setTimeout(function () {
        delete nativeRefresh[k];
        CGP.diag.bump('nativeWrite.refresh');
        // A grade typed in the grid has its own follow-up waiting, which
        // re-reads the cell itself - run it now, not on its timer. A grade
        // saved in the Grade Detail Tray gets that same follow-up, so it
        // takes an applied Missing off just as a typed one does.
        if (!(keyboard && keyboard.canvasSaved(assignmentId, userId))) {
          if (keyboard && totals && before) keyboard.followNativeSave(assignmentId, userId, before);
          else model.refreshCell(assignmentId, userId, { commentsAuthoritative: true, staleIfWrittenAfter: Date.now() });
        }
        // A comment edit/delete cannot move the course total.
        if (totals) model.queueTotalRefresh(userId);
      }, 250) };
    }
    window.addEventListener('message', function (e) {
      if (e.source !== window || !e.data || e.data.source !== 'cgp-native-write') return;
      var d = e.data;
      if (d.commentId) {
        var owner = model.cellForComment(d.commentId);
        if (owner) {
          refreshAfterNativeWrite(owner.assignmentId, owner.userId, false);
          liveSync.announce([owner], { commentsOnly: true });
        }
        return;
      }
      if (String(d.courseId) !== String(courseId) || !/^\d+$/.test(String(d.assignmentId))) return;
      if (!/^\d+$/.test(String(d.userId))) {
        // A write naming a column but no student (Canvas's own posting, its
        // Set Default Grade / Curve Grades dialogs): see catchUpColumn.
        // Every cell of the column is stamped like a single native write, so
        // a read of it already in flight (a refocus re-read, say) - served
        // before Canvas committed - cannot land after the catch-up and hand
        // the old grades back to the model and to Canvas's store.
        model.studentOrder.forEach(function (uid) { model.noteNativeWrite(String(d.assignmentId), String(uid)); });
        if (follower) follower.catchUpColumn(String(d.assignmentId));
        liveSync.announce([{ assignmentId: String(d.assignmentId) }]);
        return;
      }
      refreshAfterNativeWrite(String(d.assignmentId), String(d.userId), !d.commentOnly);
      liveSync.announce([{ assignmentId: String(d.assignmentId), userId: String(d.userId) }], { commentsOnly: !!d.commentOnly });
    });
    // The bridge runs from document_start and may have posted before this
    // listener existed; ask it for the current ENV now that we're listening.
    try { window.postMessage({ source: 'cgp-env-request' }, location.origin); } catch (e) { /* ignore */ }
    setTimeout(startReadingCourse, 300);

    var layout = new CGP.CompactLayoutController({ adapter: adapter, settings: settings });
    layout.start();

    var switcher = new CGP.CourseSwitcher({ api: api, courseId: courseId, settings: settings, isGradebookPage: true });
    switcher.start();

    // Started after the switcher so it can seat itself to the right of it in
    // the breadcrumb rather than between the course name and its own control.
    var studentSearch = new CGP.StudentSearch({ api: api, courseId: courseId, settings: settings });
    studentSearch.start();
    // Stands in for Canvas's gear while the utility strip is collapsed; after
    // the two controls above so it seats itself to the right of them.
    layout.mountSettingsGear();
    var sectionCopy = startSectionCopy(api, courseId);
    startSettingsMirror(api);

    if (CGP.CourseMenuController) {
      var courseMenu = new CGP.CourseMenuController({ api: api, courseId: courseId, settings: settings });
      CGP.courseMenu = courseMenu;
      courseMenu.start();
    }

    var requestPaint = function () { paint(); };

    // Cosmetic only: a failure here must not stop the controllers below.
    if (CGP.TrayLayoutController) {
      try { new CGP.TrayLayoutController({ settings: settings }).start(); } catch (e) {
        CGP.diag.error('trayLayout.startFailed', { message: String(e && e.message) });
      }
    }

    var cellActions = new CGP.CellActionsController({ adapter: adapter, settings: settings, courseId: courseId });

    var popover = new CGP.CommentPopoverController({
      model: model, adapter: adapter, settings: settings, requestPaint: requestPaint,
      writer: null, // set below
      // Clicking the hover preview opens Canvas's own Grade Detail Tray for
      // that submission, through the same code path double-click uses.
      openSidePane: function (info) { cellActions.open(info.el, info); }
    });
    var writer = new CGP.GradeWriter({
      api: api, model: model, settings: settings, canvasStore: canvasStore, liveSync: liveSync
    });
    popover.writer = writer;
    // Changes saved in SpeedGrader or another gradebook tab, and whatever
    // changed while this tab was out of view.
    var follower = new CGP.LiveGradebookFollower({
      model: model, canvasStore: canvasStore, liveSync: liveSync, adapter: adapter, requestPaint: requestPaint
    });

    var bulkComment = new CGP.BulkCommentController({
      model: model, writer: writer, settings: settings, requestPaint: requestPaint
    });

    var indicators = new CGP.IndicatorController({
      model: model, adapter: adapter, registry: registry, settings: settings, requestPaint: requestPaint,
      onCommentClick: function (info) { popover.open(info); },
      onCommentHover: function (info) { popover.showPreview(info); },
      onCommentLeave: function () { popover.hidePreviewSoon(); },
      onCommentDismiss: function () { popover.hidePreview(); }
    });
    var selection = new CGP.SelectionController({
      adapter: adapter, model: model, settings: settings, requestPaint: requestPaint, bulkComment: bulkComment,
      api: api, courseId: courseId
    });
    CGP.selection = selection;
    CGP.bulkComment = bulkComment;
    // Keeps Canvas's own Total frozen beside the names (frozen-total.js).
    var frozen = new CGP.FrozenTotalController({ adapter: adapter, settings: settings });
    // Keeps the hidden Test Student row from being typed into, and offers to
    // clear grades that end up there anyway. Started before the keyboard
    // controller so its capture listener runs first.
    var testStudentGuard = new CGP.TestStudentGuard({
      adapter: adapter, model: model, api: api, settings: settings, requestPaint: requestPaint
    });
    var keyboard = new CGP.KeyboardGradingController({
      adapter: adapter, model: model, writer: writer, selection: selection, registry: registry,
      settings: settings, requestPaint: requestPaint, bulkComment: bulkComment
    });
    // Header-level action: post the grades a column is still hiding from
    // students. Painted with the headers, because that is where the state it
    // reports (this column has N grades students cannot see) belongs.
    var posting = new CGP.PostGradesController({
      model: model, adapter: adapter, api: api, settings: settings, requestPaint: requestPaint, liveSync: liveSync
    });
    // "Analyze Scores" in each assignment column's "..." menu and in
    // Canvas's Total column menu.
    // "Delete Assignment" at the end of each assignment column's menu.
    var assignmentDelete = CGP.AssignmentDeleteController
      ? new CGP.AssignmentDeleteController({ model: model, api: api, writer: writer, courseId: courseId, settings: settings })
      : null;
    var scoreAnalysis = new CGP.ScoreAnalysisController({ model: model, adapter: adapter, settings: settings, deleter: assignmentDelete });
    // Clicking a student's name opens their overview.
    var studentInsights = CGP.StudentInsightsController
      ? new CGP.StudentInsightsController({ model: model, api: api, adapter: adapter, settings: settings, courseId: courseId })
      : null;
    // "Copy Roster" in the Student Name column's "..." menu.
    var rosterExport = new CGP.RosterExportController({ api: api, courseId: courseId, adapter: adapter });
    var paste = new CGP.BulkPasteController({
      adapter: adapter, model: model, writer: writer, selection: selection,
      settings: settings, requestPaint: requestPaint
    });

    /* Scroll to one student's row and flash it.
     *
     * Used when arriving from the cross-course student search, and when that
     * search picks someone who is already in this gradebook. Rows are matched
     * by the student link Canvas puts in the frozen pane rather than by
     * computing a top from rowIndex * rowHeight, because the two disagree by a
     * pixel on some Canvas builds and a highlight on the wrong row is worse
     * than none. Both panes share a style.top,
     * so lighting all of them lights the whole row. */
    function rowPartsForStudent(userId) {
      var rows = document.querySelectorAll('.grid-canvas > .slick-row');
      var top = null;
      for (var i = 0; i < rows.length; i++) {
        if (String(adapter.studentIdFromRow(rows[i]) || '') === String(userId)) { top = rows[i].style.top; break; }
      }
      if (top === null) return [];
      var parts = document.querySelectorAll('.grid-canvas > .slick-row');
      var out = [];
      for (var j = 0; j < parts.length; j++) {
        if (parts[j].style && parts[j].style.top === top) out.push(parts[j]);
      }
      return out;
    }

    function flashStudent(userId) {
      var parts = rowPartsForStudent(userId);
      if (!parts.length) return false;
      parts.forEach(function (el) { el.classList.add('cgp-row-flash'); });
      setTimeout(function () {
        parts.forEach(function (el) { el.classList.remove('cgp-row-flash'); });
      }, 3200);
      return true;
    }

    CGP.revealStudent = function (userId) {
      var uid = String(userId);
      adapter.refreshRows();
      var idx = adapter.rowIndexForStudent(uid);
      if (idx !== null) {
        adapter.scrollRowIntoView(idx);
        setTimeout(function () { flashStudent(uid); }, 240);
        return;
      }
      // Not rendered: the row is somewhere off screen, so walk the grid to
      // learn the off-screen row identities before scrolling to it.
      var count = Math.max(model.studentOrder.length, 50);
      adapter.ensureRowsMapped(0, count).then(function () {
        var found = adapter.rowIndexForStudent(uid);
        if (found === null) {
          CGP.ui.error('That student isn\u2019t showing in this gradebook. A Canvas filter or section may be hiding them.');
          CGP.diag.warn('revealStudent.notInGrid');
          return;
        }
        adapter.scrollRowIntoView(found);
        setTimeout(function () { flashStudent(uid); }, 240);
      });
    };

    /* Arriving from the search in another course: the target student rides in
     * on the URL hash. It is stripped immediately so reloading or bookmarking
     * the page does not keep re-triggering the jump. */
    function consumeStudentHash() {
      var m = /^#cgp-student=(\d+)/.exec(location.hash || '');
      if (!m) return null;
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
      return m[1];
    }

    var painting = false;
    var paint = CGP.util.rafBatch(function () {
      painting = true;
      try {
        if (model.ready && model.loadedAssignments.size) CGP.diag.mark('firstPaintWithGrades');
        layout.decorateHeaders(model);
        posting.paint();
        indicators.paint();
        selection.paint(registry.lastCells);
        frozen.paint();
        layout.hideTestStudentRows();
        if (courseMenu && typeof courseMenu.attachDirectListeners === 'function') {
          courseMenu.attachDirectListeners();
        }
      } finally {
        painting = false;
      }
    }, 'render');

    /* observers ---------------------------------------------------------- */
    var boundViewports = new WeakSet();
    function bindScroll() {
      adapter.viewports().forEach(function (vp) {
        if (boundViewports.has(vp)) return;
        boundViewports.add(vp);
        vp.addEventListener('scroll', paint, { passive: true });
      });
    }

    /* Belt-and-braces for bindScroll() above: per-viewport listeners only
     * ever cover whichever `.slick-viewport` ELEMENTS existed at the moment
     * bindScroll() last ran. Canvas can - on a sort, a filter change, or
     * simply re-rendering a pane - tear down and recreate that element
     * outright, which silently orphans the old listener: nothing calls
     * paint() again for that pane's scrolling until the next periodic
     * bindScroll() call (content.js's safetyTick, up to 1500ms later) finds
     * and binds the replacement. That gap is exactly the kind of window
     * where hideTestStudentRows() would not re-run after a scroll and the
     * Test Student's row could sit unhidden for up to a second and a half.
     *
     * A single capture-phase listener on `document` sidesteps needing to
     * know which element scrolled at all: the 'scroll' event does not
     * bubble, but it IS dispatched during the capture phase on every
     * ancestor of the element that scrolled, `document` included, in every
     * browser this extension runs in. */
    function bindDocumentScroll() {
      document.addEventListener('scroll', paint, { passive: true, capture: true });
    }

    // Reconciles column widths. Debounced so a burst of header mutations (Canvas
    // replacing several column nodes in one re-render) triggers exactly one
    // transaction rather than one per mutation record.
    //
    // resizeColumns() can legitimately decline to run this pass - the bridge
    // reports the column model still settling, or a teacher is mid-edit, in
    // a column menu, or mid-drag (see layout.js's isUserBusy()/backoff). None
    // of those states has any OTHER trigger that will ever ask again: with
    // the old unconditional 1.5s tick gone, a visible tab that sees no
    // further header mutation or visibility change would otherwise sit at
    // Canvas's default widths indefinitely. So a decline reschedules its own
    // retry instead of just repainting and giving up - narrowColumns being on
    // is itself the standing request to keep trying until it succeeds (or is
    // turned off).
    var _reconcileRetryTimer = null;
    var _reconcileAttempts = 0;
    var _lastReconcileAttemptAt = 0;
    function scheduleReconcileRetry() {
      if (_reconcileRetryTimer) return;
      if (_reconcileAttempts >= 5 && Date.now() - _lastReconcileAttemptAt < 5000) return;
      if (Date.now() - _lastReconcileAttemptAt >= 5000) _reconcileAttempts = 0;
      _reconcileAttempts++;
      _lastReconcileAttemptAt = Date.now();
      _reconcileRetryTimer = setTimeout(function () {
        _reconcileRetryTimer = null;
        reconcileColumns();
      }, 1500);
    }
    var reconcileColumns = CGP.util.debounce(function () {
      layout.resizeColumns().then(function (sized) {
        if (sized) { _reconcileAttempts = 0; paint(); return; }
        paint();
        if (settings.values.narrowColumns) scheduleReconcileRetry();
      });
    }, 200);

    function mutationTouchesHeader(record) {
      if (record.target && record.target.closest && record.target.closest('.slick-header')) return true;
      // Canvas can replace the `.slick-header` element itself, not just a
      // node inside it - the mutation's target is then the header's PARENT,
      // so target.closest('.slick-header') finds nothing even though the
      // added/removed node IS (or contains) the header. Checking those nodes
      // directly catches that wholesale-replacement case too.
      var moved = Array.prototype.slice.call(record.addedNodes || [])
        .concat(Array.prototype.slice.call(record.removedNodes || []));
      for (var i = 0; i < moved.length; i++) {
        var node = moved[i];
        if (node.nodeType !== 1) continue;
        if (node.classList && node.classList.contains('slick-header')) return true;
        if (node.querySelector && node.querySelector('.slick-header')) return true;
      }
      return false;
    }

    /* Canvas's grid, waited for. Most gradebooks draw it within seconds;
     * a very large one, or a tab opened in the background, can take longer,
     * so the wait goes on after GRID_WAIT_MS - but the teacher is told then,
     * instead of finding the gradebook tools silently missing. Not finding
     * the grid at all usually means Canvas changed its gradebook page, and
     * a teacher who hears nothing cannot report it. Canvas's Individual
     * View has no grid by design and is left alone. Resolves true once the
     * grid is there, false if it never comes. */
    var GRID_WAIT_MS = 30000;
    var GRID_LATE_WAIT_MS = 5 * 60 * 1000;
    function looksLikeIndividualView() {
      // The view switcher's button names the current view; its menu items
      // are only drawn while the menu is open, so they never match here.
      if (document.querySelector('#individual-gradebook, .individual-gradebook, [data-testid="individual-gradebook"]')) return true;
      var buttons = document.querySelectorAll('button, [role="button"]');
      for (var i = 0; i < buttons.length && i < 400; i++) {
        if (/^\s*individual view\b/i.test(buttons[i].textContent || '')) return true;
      }
      return false;
    }
    var gridWarned = false;
    function warnGridMissing() {
      if (adapter.isReady() || looksLikeIndividualView()) return;
      gridWarned = true;
      CGP.diag.error('boot.gridNotFound');
      CGP.ui.error('Gradebook+ couldn’t find Canvas’s gradebook grid on this page, so its gradebook tools are ' +
        'off here for now. If the grid is showing, reload the page. If this keeps happening, Canvas may have ' +
        'changed its gradebook and Gradebook+ needs an update.', {
        action: { label: 'Reload', run: function () { location.reload(); } }
      });
    }
    function waitForGrid() {
      var ready = function () { return adapter.isReady(); };
      return waitFor(ready, GRID_WAIT_MS).then(function (found) {
        if (found) return true;
        // A background tab may simply not have drawn it yet: say so only
        // once the teacher is looking (and a moment after, for the tab to
        // draw), if the grid still is not there.
        var onVisible = function () {
          if (document.visibilityState === 'hidden') return;
          document.removeEventListener('visibilitychange', onVisible);
          setTimeout(warnGridMissing, 5000);
        };
        if (document.visibilityState === 'hidden') document.addEventListener('visibilitychange', onVisible);
        else warnGridMissing();
        return waitFor(ready, GRID_LATE_WAIT_MS).then(function (late) {
          document.removeEventListener('visibilitychange', onVisible);
          if (late) {
            CGP.diag.log('boot.gridLate');
            if (gridWarned) CGP.ui.toast('Canvas’s grid is up now: Gradebook+ is on.');
          }
          else CGP.diag.error('boot.gridNeverFound');
          return late;
        });
      });
    }

    var gridObserver = null;
    var gridObserverRoot = null;
    function observeGrid() {
      var root = adapter.gridRoot() || document.querySelector('#content') || document.body;
      if (gridObserver && gridObserverRoot === root && root.isConnected) return gridObserver;
      if (gridObserver) gridObserver.disconnect();
      gridObserverRoot = root;
      var observer = gridObserver = new MutationObserver(function (records) {
        var relevant = false;
        var headerChanged = false;
        for (var i = 0; i < records.length; i++) {
          if (isOurMutation(records[i])) continue;
          relevant = true;
          if (mutationTouchesHeader(records[i])) headerChanged = true;
        }
        if (relevant) paint();
        // A header replacement is exactly the event narrowColumns needs to
        // react to - Canvas rebuilding the header row is what leaves column
        // widths at their un-narrowed defaults again.
        if (headerChanged) {
          // The header map is reused within a paint pass; a header mutation
          // is exactly when it must be rebuilt.
          if (typeof adapter.invalidateColumns === 'function') adapter.invalidateColumns();
          _reconcileAttempts = 0;
          reconcileColumns();
        }
      });
      observer.observe(root, { childList: true, subtree: true });
      CGP.diag.log('observer.attached');
      return observer;
    }

    /* The assignment columns Canvas is drawing right now. */
    function visibleAssignmentIds() {
      var ids = [];
      adapter.visibleCells().forEach(function (c) {
        if (c.columnType === 'assignment' && c.assignmentId && ids.indexOf(String(c.assignmentId)) < 0) {
          ids.push(String(c.assignmentId));
        }
      });
      return ids;
    }

    return waitForGrid().then(function (ready) {
      if (!ready) return;
      CGP.diag.mark('gridReady');
      // The columns on screen are read as soon as the assignment list is in,
      // alongside the roster rather than after it (model.whenAssignments).
      // They paint once the model is ready; the read below, after init,
      // then finds them loaded or in flight and asks for nothing twice.
      startReadingCourse();
      model.whenAssignments().then(function () {
        if (model.ready) return;
        var early = visibleAssignmentIds();
        if (early.length) model.ensureAssignments(early);
      }).catch(function () { /* init's own retry reports it */ });
      indicators.start();
      follower.start();
      selection.start();
      cellActions.start();
      testStudentGuard.start();
      keyboard.start();
      paste.start();
      scoreAnalysis.start();
      if (assignmentDelete) assignmentDelete.start();
      if (studentInsights) studentInsights.start();
      rosterExport.start();
      frozen.start();
      bindScroll();
      bindDocumentScroll();
      observeGrid();
      paint();
      reconcileColumns();

      // Best-effort, once per page load: push this teacher's preferred View
      // Options into Canvas's own settings so they never have to do it by
      // hand per course. A no-op unless syncViewOptionsToCanvas is on, and
      // Canvas's settings dialog is opened (unseen) only when one differs.
      layout.syncViewOptions(function () { return canvasViewOptions; });

      // Slower safety tick: catches any rerender an observer missed. Cheap,
      // because unchanged cells are skipped by their paint signature. Also
      // retries the name-based column fallback while anything is unresolved.
      function safetyTick() {
        bindScroll();
        // Canvas can replace the grid container wholesale; an observer on the
        // old one would then see nothing, and mutation-driven repaints stop.
        var liveRoot = adapter.gridRoot() || document.querySelector('#content') || document.body;
        if (!gridObserverRoot || !gridObserverRoot.isConnected || gridObserverRoot !== liveRoot) {
          observeGrid();
          paint();
        }
        if (model.ready && adapter._lastUnresolvedColumns) {
          adapter.reconcileColumnsWithModel(model);
        }
        // Cheap and idempotent: recovers a wrapper this session wrongly
        // collapsed because it looked empty at the time but has since had
        // real Canvas content render into it. See recheckCollapsedWrappers.
        if (layout.controlsHidden) layout.recheckCollapsedWrappers();
        // Unconditional, like the initial call in layout.start(): Canvas can
        // re-render the keyboard-shortcuts button with a fresh DOM node
        // (losing our cgp-hidden class) at any point while the gradebook is
        // open. The settings gear is covered by the utility-strip re-hide
        // below, plus a CSS rule that needs no JS at all.
        layout.hideKeyboardShortcutsButton();
        // Canvas can re-render the breadcrumb (and the gear with it).
        layout.mountSettingsGear();
        if (sectionCopy) sectionCopy.start();
        if (settings.values.narrowColumns && document.documentElement.classList.contains('cgp-column-sizing-presentation-only')) {
          reconcileColumns();
        }
      }

      // Slower safety tick: catches any rerender an observer missed.
      setInterval(function () {
        if (document.hidden) return;
        safetyTick();
      }, 1500);

      // A backgrounded tab pauses the tick above entirely (there is nothing
      // to gain from resizing columns or reconciling column names nobody is
      // looking at), so a teacher switching back to this tab after a while
      // could otherwise be looking at a grid up to 1500ms stale before the
      // next tick happens to land. Running the same work the instant the tab
      // becomes visible again removes that wait - the whole point of never
      // needing to notice anything is stale in the first place.
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) return;
        safetyTick();
        // A backgrounded tab is exactly the kind of gap Canvas can use to
        // rebuild the header row (or leave a resize half-settled) with no one
        // watching - reconcile column widths the moment the teacher looks
        // again rather than waiting for the next header-mutation event.
        reconcileColumns();
      });

      // Narrow Canvas's own column widths once the grid has had a moment to
      // settle after boot.
      setTimeout(reconcileColumns, 500);

      // Keep the utility strip collapsed if Canvas re-renders it.
      if (CGP.settings.values.hideCanvasUtilityControls) {
        var reHide = CGP.util.debounce(function () {
          if (!layout.controlsHidden) return;
          layout.hideControls();
          layout.applyGeometry();
        }, 600);
        var contentRoot = document.querySelector('#content') || document.body;
        new MutationObserver(function (records) {
          for (var i = 0; i < records.length; i++) {
            if (isOurMutation(records[i])) continue;
            if (records[i].target && records[i].target.closest &&
              records[i].target.closest('.grid-canvas, .slick-header')) continue;
            reHide();
            return;
          }
        }).observe(contentRoot, { childList: true, subtree: true });
      }

      model.on('cells', paint);
      model.on('cell', paint);
      model.on('totals', paint);

      var jumpTo = consumeStudentHash();

      // One failed read of the course (a network blip, a throttled request,
      // a deploy restarting Canvas) used to leave the whole page without a
      // model - and every shortcut afterwards refused with a misleading
      // reason. Retried on a backoff; only a session or permission problem,
      // which retrying cannot fix, gives up straight away.
      function initWithRetry(attempt) {
        return model.init().catch(function (err) {
          var fatal = CGP.util.isSessionExpiredError(err) || CGP.util.isPermissionDeniedError(err);
          if (fatal || attempt >= 3) throw err;
          CGP.diag.warn('boot.modelRetry', { attempt: attempt + 1, status: err && err.status });
          return CGP.util.sleep(2000 * Math.pow(2, attempt)).then(function () { return initWithRetry(attempt + 1); });
        });
      }

      return initWithRetry(0).then(function () {
        CGP.diag.mark('modelReady');
        CGP.diag.log('model.ready', model.stats());
        if (adapter._lastUnresolvedColumns) adapter.reconcileColumnsWithModel(model);
        if (jumpTo) setTimeout(function () { CGP.revealStudent(jumpTo); }, 350);
        // Background, after the visible columns: one roster read and one
        // submissions read for the Test Student.
        setTimeout(function () { testStudentGuard.scan(); }, 2500);

        // Do not wait for a later paint/scroll cycle to discover comments. Load
        // the assignment columns that are on screen right now immediately.
        // This is the data that drives the in-cell instructor-comment bubble.
        var visibleIds = visibleAssignmentIds();
        CGP.diag.set('visibleAssignmentIds', visibleIds.length);
        // ensureAssignments alone already paints values, comment bubbles and
        // every other indicator for the visible columns - it emits 'cells' as
        // soon as its own (bulk) fetch lands, which model.on('cells', paint)
        // above is already listening for. verifyVisibleComments is a
        // defensive fallback for Canvas builds that do not reliably include
        // comments on that bulk endpoint, and prefetching the rest of the
        // course is background warming - neither is what the teacher is
        // waiting on to see this screenful of the grid, so neither should
        // make the other (or the visible screen) wait on it. Both are still
        // bounded by the same request pool, so this changes nothing about how
        // many requests are in flight at once - only which unrelated things
        // no longer queue behind each other for no reason.
        return model.ensureAssignments(visibleIds).then(function () {
          CGP.diag.mark('visibleColumnsLoaded');
          if (CGP.settings.values.prefetchAllAssignments) {
            setTimeout(function () { model.prefetchRemaining(); }, 1200);
          }
          return model.verifyVisibleComments(visibleIds).then(function () {
            CGP.diag.log('comments.visibleLoaded', model.stats());
            paint();
          });
        });
      }, function (err) {
        CGP.diag.error('boot.modelFailed', { status: err && err.status, message: String(err && err.message) });
        CGP.ui.error(CGP.util.describeApiError(err, { fallback: 'Gradebook+ couldn\u2019t load this course' }) +
          ' Canvas itself works as usual.');
      });
    }).then(function () {
      CGP.settings.onChange(function (values, before) {
        // A panel's own layout choices (Copy Roster's, Make groups') change
        // nothing in the grid. Repainting the whole gradebook for each
        // click in those panels only stalled the page they were open on.
        var changed = CGP.settings.changedKeys ? CGP.settings.changedKeys(values, before) : null;
        if (changed && changed.length && changed.every(function (k) { return PANEL_ONLY_SETTINGS.indexOf(k) >= 0; })) return;
        registry.invalidateAll();
        layout.start();
        // The frozen Total follows the setting on the next paint
        // (frozen.paint()): on moves Canvas's Total beside the names, off
        // moves it back to the far right - see frozen-total.js.
        // Column widths follow the settings too: narrowing is applied, or
        // undone, right away.
        _reconcileAttempts = 0;
        reconcileColumns();
        paint();
      });
      CGP.gradebook = {
        model: model, adapter: adapter, layout: layout, selection: selection,
        writer: writer, posting: posting, bulkComment: bulkComment, paint: paint, diag: CGP.diag,
        canvasStore: canvasStore, liveSync: liveSync, follower: follower
      };
    });
  }

  /* Every other page inside a course - Assignments, Modules, Discussions, a
   * single student's Grades, wherever - gets only the breadcrumb course
   * switcher and Find student, not the gradebook grid. Canvas already renders the same
   * course-name breadcrumb on every one of these pages, so the same "Switch
   * course" control belongs on all of them, not only on the gradebook: a
   * teacher moving between courses is just as often starting from an
   * assignment or a module page as from the gradebook itself. Nothing else in
   * this file runs here - no model, no grid, no writes - so this costs
   * nothing beyond the one API call the switcher itself only makes once its
   * menu is actually opened. */
  /* "Copy to other classes" (sections/sync-dialog.js): beside an item's
   * Edit, in the course home sidebar and on the Modules page; plus finishing
   * any copy a closed tab left half done.
   * Nothing is read from Canvas until the button is used, unless the page is
   * a just-created item in a linked course (the nudge). */
  function startSectionCopy(api, courseId) {
    if (!CGP.SectionCopyController) return null;
    var ctl = new CGP.SectionCopyController({ api: api, courseId: courseId, settings: CGP.settings });
    ctl.start();
    // The panel in Canvas's own editors, and the copies after its Save.
    var inline = CGP.InlineSectionCopy ? new CGP.InlineSectionCopy({ api: api, courseId: courseId, settings: CGP.settings, controller: ctl }) : null;
    if (inline) inline.start();
    CGP.settings.onChange(function () { ctl.start(); if (inline) inline.refresh(); });
    // After the page's own work has started; a leftover job is rare.
    setTimeout(function () { ctl.resume().catch(function () { /* reported in diag */ }); }, 4000);
    CGP.sectionCopy = ctl;
    return ctl;
  }

  /* Settings kept in step with the copy in the teacher's Canvas account
   * (core/settings-mirror.js): shortly after a Canvas page opens, soon after
   * any setting changes, and when the tab comes back into view - at most
   * once a minute unless something changed. */
  var mirrorStarted = false;
  function startSettingsMirror(api) {
    if (mirrorStarted || !CGP.SettingsMirror) return;
    mirrorStarted = true;
    var mirror = new CGP.SettingsMirror({ api: api });
    var go = function (force) {
      if (!CGP.settings.values.settingsInCanvas) return;
      mirror.run(force).catch(function () { /* the status records it */ });
    };
    setTimeout(function () { go(false); }, 2500);
    var soon = CGP.util.debounce(function () { go(true); }, 4000);
    CGP.settings.onChange(function () { soon(); });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) go(false); });
    CGP.settingsMirrorInstance = mirror;
  }

  function startCourseChrome(courseId) {
    document.documentElement.classList.add('cgp-on');
    var settings = CGP.settings;
    var api = new CGP.CanvasApi();
    var switcher = new CGP.CourseSwitcher({ api: api, courseId: courseId, settings: settings, isGradebookPage: false });
    switcher.start();
    // Re-run (idempotent: start() itself refuses to mount a second toggle,
    // and does nothing at all while the setting is off) so flipping the
    // setting on in the options page takes effect without a reload, the same
    // way the full gradebook page already behaves on a settings change.
    // Find student, beside Switch course, on every course page too; picking a
    // student opens their gradebook. Started after the switcher so it seats
    // to the right of it.
    var studentSearch = CGP.StudentSearch ? new CGP.StudentSearch({ api: api, courseId: courseId, settings: settings, isGradebookPage: false }) : null;
    if (studentSearch) studentSearch.start();
    // Canvas draws the breadcrumb late on some pages; looked at for about
    // five seconds.
    if (CGP.tidyCrumbs) {
      var tidyTries = 0;
      (function tidy() {
        if (CGP.tidyCrumbs() || ++tidyTries >= 20) return;
        setTimeout(tidy, 250);
      })();
    }
    CGP.settings.onChange(function () { switcher.start(); if (studentSearch) studentSearch.start(); });
    startSectionCopy(api, courseId);
    startSettingsMirror(api);
    // The teacher's class schedule beside Canvas's Assign To date and time
    // boxes. Always listening; courseScheduleEnabled and the calendar address
    // are read each time a box is focused, so the options page can change
    // them without a reload.
    if (CGP.CanvasCourseSchedule) new CGP.CanvasCourseSchedule({ settings: CGP.settings, api: api, courseId: courseId }).start();
    // Make groups, beside Canvas's "+ Group Set" on the People and Groups
    // pages (groups/group-builder.js). start() does nothing elsewhere, and
    // follows the setting.
    if (CGP.GroupBuilder) {
      var groups = new CGP.GroupBuilder({ api: api, courseId: courseId, settings: CGP.settings });
      groups.start();
      CGP.settings.onChange(function () { groups.start(); });
    }
  }

  function gradingScriptsLoaded() {
    return !!(CGP.GradebookModel && CGP.startSpeedGrader && CGP.GradeWriter);
  }
  function whenGradingScriptsLoaded() {
    return waitFor(gradingScriptsLoaded, 5000);
  }

  function boot() {
    // Only the top-level window should initialize the Gradebook, CourseSwitcher,
    // or CourseMenuController. This script is no longer injected into frames
    // at all (frames get src/frame-gate.js, which adds only what snippets
    // need), but a frame must still never run page boot or mount drawers.
    if (typeof window !== 'undefined' && window.self !== window.top) {
      // Settings still load, though: speedgrader/content.js expands the
      // teacher's own snippets in these frames, not the built-in defaults.
      return CGP.settings.load().then(function () { return null; }, function () { return null; });
    }

    return CGP.settings.load().then(function () {
      var path = location.pathname;
      var isSpeedGrader = /\/gradebook\/speed_grader/i.test(path);
      var isGradebook = !isSpeedGrader && /\/courses\/\d+\/gradebook\/?$/i.test(path);
      var courseId = CGP.util.courseIdFromPath(path);
      CGP.diag.set('page', isSpeedGrader ? 'speedgrader' : (isGradebook ? 'gradebook' : (courseId ? 'course-other' : 'other')));

      if (CGP.HiddenGemsController) {
        try {
          CGP.hiddenGemsController = new CGP.HiddenGemsController({ settings: CGP.settings });
          CGP.hiddenGemsController.start();
        } catch (e) {
          CGP.diag.error('hiddenGems.startFailed', { message: String(e && e.message) });
        }
      }

      // The grading scripts are their own content-script group (grading
      // pages only, injected before this one - see script-manifest.js).
      // Should they ever arrive after this boot, it waits for them.
      if ((isSpeedGrader || (isGradebook && courseId)) && !gradingScriptsLoaded()) {
        return whenGradingScriptsLoaded().then(function (loaded) {
          if (!loaded) {
            // Never leave the page with nothing at all: the tools every
            // course page has still start, and the teacher is told.
            CGP.diag.error('boot.gradingScriptsMissing');
            CGP.ui.error('Gradebook+ didn’t fully load on this page, so its ' + (isSpeedGrader ? 'SpeedGrader' : 'gradebook') +
              ' tools are off. Reload the page to try again.', { action: { label: 'Reload', run: function () { location.reload(); } } });
            return courseId ? startCourseChrome(courseId) : null;
          }
          if (isSpeedGrader) { CGP.startSpeedGrader(courseId); return null; }
          return startGradebook(courseId);
        });
      }
      if (isSpeedGrader) {
        if (CGP.startSpeedGrader) CGP.startSpeedGrader(courseId);
        return null;
      }
      if (isGradebook && courseId) return startGradebook(courseId);
      if (courseId) return startCourseChrome(courseId);
      return null;
    }).catch(function (e) {
      CGP.diag.error('boot.failed', { message: String(e && e.message) });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
