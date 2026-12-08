/* Gradebook+ - compact layout.
 *
 * Three jobs:
 *  1. Collapse Canvas's utility strip (searches, filters, Import/Export/Sync/
 *     View Options). Hiding the buttons is not enough: their wrappers are
 *     collapsed too, but only when nothing visible is left inside them.
 *  2. Give the grid the rest of the viewport.
 *  3. Narrow the assignment columns through SlickGrid's public column API. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.CompactLayoutController) return;

  var CONTROL_SELECTORS = [
    '#gradebook-actions',
    '.gradebook-menus',
    '.gradebook_menu',
    '[data-component="EnhancedActionMenu"]',
    '[data-component="ActionMenu"]',
    '[data-component="ViewOptionsMenu"]',
    '[data-testid="view-options-menu"]',
    '[data-testid="enhanced-actions-menu"]',
    '[data-testid="apply-filters-button"]',
    '[data-testid="gradebook-student-filter"]',
    '[data-testid="gradebook-assignment-filter"]',
    '#gradebook-student-search',
    '#gradebook-assignment-search',
    '.gradebook-filter-container',
    '.enhanced-gradebook-filters',
    '.gradebook_filters',
    '#gradebook_filters',
    '.Gradebook__FilterRow',
    '.gradebook-filters'
  ];

  var SEARCH_SELECTORS = [
    'input[placeholder*="Student Names" i]',
    'input[placeholder*="Assignment Names" i]',
    'input[aria-label*="Student Names" i]',
    'input[aria-label*="Assignment Names" i]',
    'input[placeholder*="Search Students" i]',
    'input[placeholder*="Search Assignments" i]'
  ];

  var BUTTON_LABELS = [
    'import', 'export', 'sync', 'sync to sis', 'view options', 'apply filters',
    'actions', 'export current gradebook view'
  ];

  // Canvas's own gradebook-settings gear. Hidden with the rest of the
  // utility strip (the searches, the filters, Import/Export/Sync/View
  // Options) whenever that setting is on, and brought back by Alt+Shift+H
  // along with everything else - see candidates() below.
  //
  // It used to be kept visible and repositioned instead (position:fixed,
  // computed from Apply Filters' rect) so it sat on the same line as Apply
  // Filters. That could only ever run AFTER Canvas had laid both buttons
  // out, so the gear was painted in its natural spot first and then jumped,
  // and Canvas re-renders the toolbar often enough that the jump kept
  // recurring while the page otherwise looked settled. The alignment was
  // never the point - getting the utility strip out of the teacher's way
  // was - so the gear is now simply hidden like the search fields beside it.
  // No measuring, no polling, nothing to jump.
  var SETTINGS_SELECTORS = [
    '#gradebook_settings_modal_button',
    '#gradebook-settings',
    '[data-testid="gradebook-settings-button"]',
    '[data-component="GradebookSettingsButton"]',
    'button[aria-label*="gradebook settings" i]',
    'button[title*="gradebook settings" i]'
  ];

  // Canvas's own "keyboard shortcuts" icon button. These selectors only catch
  // the accessible name when Canvas exposes it as an aria-label/title
  // attribute on the button itself - findKeyboardShortcutsButton() below adds
  // a text-scan fallback for builds that instead put it in a visually-hidden
  // child node (an INSTUI IconButton screen-reader-only span), which no CSS
  // attribute selector can reach.
  var KEYBOARD_SHORTCUTS_SELECTORS = [
    '[data-testid="keyboard-shortcuts-button"]',
    'button[aria-label*="keyboard shortcut" i]',
    'button[title*="keyboard shortcut" i]',
    'a[aria-label*="keyboard shortcut" i]'
  ];

  function CompactLayoutController(ctx) {
    this.adapter = ctx.adapter;
    this.settings = ctx.settings;
    this.hidden = [];
    this._lastHidePass = 0;
    this.controlsHidden = false;
    this.applyGeometry = CGP.util.debounce(this._applyGeometry.bind(this), 120);
    this._gridTop = null;
    this._gridHeight = null;
    this._selfResize = false;
  }

  var P = CompactLayoutController.prototype;

  P.start = function () {
    var s = this.settings.values;
    var root = document.documentElement;
    root.classList.add('cgp-on');
    root.classList.toggle('cgp-narrow', !!s.narrowColumns);
    root.classList.toggle('cgp-center', !!s.centerAssignmentColumns);
    root.classList.toggle('cgp-max-height', !!s.maximizeHeight);
    // Never hide Canvas's tray arrow unless double-click-to-open is there to
    // replace it; otherwise the action would have no way in at all.
    root.classList.toggle('cgp-hide-arrow', !!(s.hideGradeCellArrow && s.doubleClickOpensTray));
    root.style.setProperty('--cgp-student-w', s.studentColumnWidth + 'px');
    root.style.setProperty('--cgp-assignment-w', s.assignmentColumnWidth + 'px');
    root.style.setProperty('--cgp-grade-font', s.gradeFontSize + 'px');
    var headerH = (s.narrowColumns ? 72 : 48) + (s.showAssignmentDueDate ? 14 : 0);
    root.style.setProperty('--cgp-header-h', headerH + 'px');

    // Set before hideControls() so the CSS rules keyed off it apply on the
    // very first paint - Canvas's gear can otherwise flash in its natural
    // spot before the JS pass below reaches it.
    root.classList.toggle('cgp-hide-utility', !!s.hideCanvasUtilityControls);
    if (s.hideCanvasUtilityControls) this.hideControls();
    this.hideKeyboardShortcutsButton();
    this.settleQuickly();
    this.applyGeometry();
    this.bindShortcut();
    this.bindTrayOutsideClose();
    this.bindResizeTracking();
    if (!this._resizeBound) {
      this._resizeBound = this.onWindowResize.bind(this);
      window.addEventListener('resize', this._resizeBound);
    }
  };

  /* Canvas's own "Arrange columns by" - due date, name, points, module, or a
   * manual drag order - lives inside the gear/Settings modal's View Options
   * tab, reached through the exact gear hideCanvasUtilityControls hides to
   * keep the gradebook clean. This used to be replaced with a substitute
   * control of this extension's own, mounted in normal document flow right
   * above the grid - but that put a second "arrange" control directly over
   * the gradebook a teacher had not asked for. A teacher who wants to arrange
   * columns while the utility strip is hidden uses the breadcrumb gear
   * (mountSettingsGear below), which opens Canvas's own settings dialog;
   * Alt+Shift+H still brings the whole strip back for the page visit. */

  /* Open Canvas's own gear/Settings modal and land on its View Options tab -
   * used internally by syncViewOptions() below to push a teacher's saved
   * preferences into Canvas without them ever seeing the modal. Canvas's own
   * modal actually moves the columns - nothing here reimplements that by
   * moving DOM nodes around in a virtualized grid, which is exactly the kind
   * of thing that would corrupt SlickGrid's own row/column bookkeeping.
   *
   * Clicking the gear alone only opens the modal on whichever tab it last
   * had active (Late Policies, on a first open) - it never selects View
   * Options itself, which used to be the whole bug. The tab is only clicked
   * once it actually exists in the DOM, since the modal mounts asynchronously
   * after the gear click. */
  P.openArrangeMenu = function () {
    if (this.controlsHidden) this.restoreControls();
    this.applyGeometry();
    var gear = this.findSettingsButton();
    if (!gear || !gear.isConnected) {
      CGP.diag.warn('layout.arrangeMenu.gearNotFound');
      CGP.ui.error('Couldn’t find Canvas’s gradebook settings. To sort assignments, click the gear icon, then ' +
        'View Options → Arrange By.');
      return Promise.resolve(false);
    }
    gear.click();
    CGP.diag.bump('layout.arrangeMenuOpened');
    return this.selectViewOptionsTab();
  };

  /* With the utility strip collapsed, Canvas's own gear goes with it - and
   * with the gear go Gradebook Settings and, inside it, Arrange By: the only
   * way to sort the assignment columns by due date, name, points or module.
   * So the strip's gear is stood in for by one in the breadcrumb, beside Find
   * student, where nothing Canvas re-renders can move it (the old in-strip
   * gear jumped - see SETTINGS_SELECTORS). It is the same control, not a
   * copy: a click presses Canvas's own (hidden) gear, so Canvas's own dialog
   * opens and Canvas's own code saves whatever is changed there. gradebook.css
   * only shows it while the strip is collapsed, since otherwise Canvas's gear
   * is right there. Idempotent; content.js calls it after the breadcrumb
   * controls mount and again on its safety tick. */
  var GEAR_SVG =
    '<svg class="cgp-settings-gear__glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" ' +
      'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<circle cx="12" cy="12" r="3"/>' +
      '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 ' +
      '1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83' +
      'l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82' +
      'l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 ' +
      '1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09' +
      'a1.65 1.65 0 0 0-1.51 1z"/></svg>';

  P.mountSettingsGear = function () {
    var anchor = document.querySelector('#breadcrumbs .cgp-find-student, .ic-app-crumbs .cgp-find-student') ||
      document.querySelector('#breadcrumbs .cgp-crumb-toggle:not(.cgp-settings-gear), ' +
        '.ic-app-crumbs .cgp-crumb-toggle:not(.cgp-settings-gear)');
    var existing = document.querySelector('.cgp-settings-gear');
    if (existing && existing.isConnected) {
      // Mounted before Switch course / Find student were (the switcher retries
      // while Canvas is still drawing the breadcrumb), so it fell back to the
      // last crumb, right up against "Grades". Move it beside them once
      // they're there.
      if (anchor && existing.previousElementSibling !== anchor) anchor.insertAdjacentElement('afterend', existing);
      return existing;
    }
    var crumbs = anchor ? null : document.querySelectorAll('#breadcrumbs li, .ic-app-crumbs li');
    var host = crumbs && crumbs.length ? crumbs[crumbs.length - 1] : null;
    if (!anchor && !host) return null;

    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cgp-crumb-toggle cgp-settings-gear';
    btn.setAttribute('aria-label', 'Gradebook settings');
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.title = 'Gradebook settings: sort assignment columns, late policies, grade posting';
    btn.innerHTML = GEAR_SVG;
    var self = this;
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      self.openCanvasSettings();
    });
    if (anchor) anchor.insertAdjacentElement('afterend', btn);
    else host.appendChild(btn);
    return btn;
  };

  /* Open Canvas's own Gradebook Settings from the breadcrumb gear, exactly
   * as Canvas's gear would (same dialog, same opening tab), and leave it with
   * the teacher. Unlike openArrangeMenu() this never brings the utility strip
   * back: a click on the hidden gear opens the dialog just the same, since
   * the dialog is not drawn inside the strip. */
  P.openCanvasSettings = function () {
    var gear = this.findSettingsButton();
    if (!gear || !gear.isConnected) {
      CGP.diag.warn('layout.settingsGear.gearNotFound');
      if (this.controlsHidden) {
        this.restoreControls();
        this.applyGeometry();
      }
      CGP.ui.error('Couldn’t open Canvas’s gradebook settings from here, so Canvas’s toolbar is back. To sort ' +
        'assignments, click its gear, then View Options → Arrange By.');
      return Promise.resolve(false);
    }
    gear.click();
    CGP.diag.bump('layout.settingsGearOpened');
    return Promise.resolve(true);
  };

  /* Text this Canvas build might use for the tab; scanned the same way
   * findSettingsButton()/findKeyboardShortcutsButton() scan for their own
   * targets, since the tab is not guaranteed a stable id/test-id either. */
  P.findViewOptionsTab = function () {
    var tabs = document.querySelectorAll('[role="tab"], .ui-tabs-anchor, a[href*="view-options" i]');
    for (var i = 0; i < tabs.length; i++) {
      var label = (tabs[i].textContent || '').trim().toLowerCase();
      if (label.indexOf('view options') >= 0) return tabs[i];
    }
    return null;
  };

  /* Polls briefly for the settings modal to actually mount (it appears
   * asynchronously after the gear click) and then for the View Options tab
   * inside it, clicking it the moment it is found. Resolves true/false so
   * callers (openArrangeMenu, syncViewOptions) can chain
   * further automation once the right tab is showing. */
  P.selectViewOptionsTab = function () {
    var self = this;
    return new Promise(function (resolve) {
      var attempts = 0;
      var tick = function () {
        var tab = self.findViewOptionsTab();
        attempts++;
        if (tab) {
          tab.click();
          CGP.diag.bump('layout.viewOptionsTabOpened');
          setTimeout(function () { resolve(true); }, 80);
          return;
        }
        if (attempts >= 25) {
          CGP.diag.warn('layout.arrangeMenu.viewOptionsTabNotFound');
          resolve(false);
          return;
        }
        setTimeout(tick, 100);
      };
      setTimeout(tick, 80);
    });
  };

  /* The tray (Canvas's Gradebook Settings dialog) the View Options tab lives
   * in, so the buttons below are looked up inside it and never matched
   * against some other "Close" on the page - the old document-wide lookup
   * found the wrong one, which left the tray sitting open on every load. */
  P.findSettingsTray = function () {
    var tab = this.findViewOptionsTab();
    if (!tab) return null;
    return tab.closest('[role="dialog"], [aria-modal="true"]') || null;
  };

  function buttonLabel(btn) {
    return ((btn.textContent || '') + ' ' + (btn.getAttribute('aria-label') || '') + ' ' +
      (btn.getAttribute('title') || '')).trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /* Canvas's own Apply button for the View Options tray ("Apply Settings" on
   * current builds) - scanned by label text, not a fixed id, for the same
   * reason as everything else in this file. */
  P.findTrayApplyButton = function (tray) {
    var buttons = (tray || document).querySelectorAll('button, [role="button"]');
    for (var i = 0; i < buttons.length; i++) {
      var label = buttonLabel(buttons[i]);
      if (label.indexOf('apply') === 0 || label === 'update' || label === 'done' || label === 'save') return buttons[i];
    }
    return null;
  };

  /* The tray's own X (its name is often only in a screen-reader span, hence
   * textContent) or, failing that, its Cancel button. */
  P.findTrayCloseButton = function (tray) {
    if (!tray) return null;
    var buttons = tray.querySelectorAll('button, [role="button"]');
    var cancel = null;
    for (var i = 0; i < buttons.length; i++) {
      var label = buttonLabel(buttons[i]);
      if (label === 'close' || label.indexOf('close ') === 0) return buttons[i];
      if (!cancel && label === 'cancel') cancel = buttons[i];
    }
    return cancel;
  };

  /* Close the tray if it is still showing, whichever way is available. */
  P.closeSettingsTray = function () {
    var tray = this.findSettingsTray();
    if (!tray) return;
    var btn = this.findTrayCloseButton(tray);
    if (btn) { btn.click(); return; }
    try {
      var opts = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
      tray.dispatchEvent(new KeyboardEvent('keydown', opts));
    } catch (e) { /* nothing else to try */ }
  };

  /* Canvas's Gradebook Settings tray closes only from its own X or Cancel.
   * A press anywhere outside it now closes it too, as a side panel should:
   *  - not while it holds changes not yet applied (Canvas's Apply button is
   *    enabled then): closing would throw them away without a word, so its
   *    Apply and Cancel buttons pulse instead, pointing at the two ways out;
   *  - never for a press in something the tray opened elsewhere on the page
   *    (a select's list of options, a tooltip), on either gear that opens it,
   *    in one of this extension's own panels or messages, or on the page's
   *    scrollbar;
   *  - never while View Options are being synced out of sight.
   * The press itself still does what it was for (a grade cell is still
   * selected): the tray is beside the gradebook, not over it. */
  var TRAY_SIDE_PARTS = '[role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="tooltip"], ' +
    '[data-position-content], .cgp-settings-gear, .cgp-stats, .cgp-toast, .cgp-notice';

  P.bindTrayOutsideClose = function () {
    if (this._trayOutside) return;
    var self = this;
    this._trayOutside = function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      var root = document.documentElement;
      if (root.classList.contains('cgp-syncing-view-options')) return;
      var t = e.target;
      if (!t || t.nodeType !== 1 || t === root || !t.closest) return;
      var tray = self.findSettingsTray();
      if (!tray || tray.contains(t) || t.closest(TRAY_SIDE_PARTS)) return;
      // Inside another dialog (one Canvas opened over the tray, say): that is
      // not the page beside the tray.
      var other = t.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]');
      if (other && other !== tray) return;
      var gear = self.findSettingsButton();
      if (gear && gear.contains(t)) return;
      var apply = self.findTrayApplyButton(tray);
      if (apply && !apply.disabled && apply.getAttribute('aria-disabled') !== 'true') {
        self.nudgeTray(tray, apply);
        return;
      }
      CGP.diag.bump('layout.settingsTray.closedOutside');
      self.closeSettingsTray();
      self.keepFocusAfterTray();
    };
    document.addEventListener('mousedown', this._trayOutside, true);
  };

  /* Canvas's tray gives focus back to the gear that opened it as it closes,
   * which lands after the press that closed it has focused what it was on (a
   * grade cell, ready for a score). Focus goes back to that. */
  P.keepFocusAfterTray = function () {
    var self = this;
    var wanted = null;
    setTimeout(function () { wanted = document.activeElement; }, 0);
    setTimeout(function () {
      var now = document.activeElement;
      if (!wanted || wanted === document.body || !wanted.isConnected || now === wanted) return;
      var gear = self.findSettingsButton();
      var stolen = !now || now === document.body ||
        (now.closest && now.closest('.cgp-settings-gear')) || (gear && gear.contains(now));
      if (!stolen) return;
      try { wanted.focus({ preventScroll: true }); } catch (e) { /* it may not take focus */ }
    }, 450);
  };

  /* Unsaved changes: Apply and Cancel pulse once, the only ways out. */
  P.nudgeTray = function (tray, apply) {
    var buttons = [apply];
    var all = tray.querySelectorAll('button, [role="button"]');
    for (var i = 0; i < all.length; i++) if (buttonLabel(all[i]) === 'cancel') buttons.push(all[i]);
    buttons.forEach(function (b) {
      b.classList.remove('cgp-tray-nudge');
      void b.offsetWidth;   // restart the pulse on a second press
      b.classList.add('cgp-tray-nudge');
      setTimeout(function () { b.classList.remove('cgp-tray-nudge'); }, 1300);
    });
  };

  /* Canvas's own "View Options" checkboxes, mirrored in this extension's
   * options page (see options.html "Layout & Display") so a teacher sets
   * them once instead of per course in Canvas's own settings dialog. Off by
   * default (syncViewOptionsToCanvas).
   *
   * Canvas's current values come from its page data (env-bridge.js), and
   * the dialog is opened only when one of them differs from the teacher's
   * choice - after the first sync in a course, never again until something
   * changes. Opening it used to happen on every gradebook load, and the
   * dialog showed for a moment each time. When it must be opened, it is
   * opened through Canvas's hidden gear (the utility strip stays collapsed)
   * and every layer Canvas adds to the page is hidden before it is drawn,
   * until the change is applied and the dialog is closed.
   *
   * Labels are Canvas's (ViewOptionsTabPanel.tsx); "Hide Total and Override
   * Columns" is the Total label where grade overrides are on. An option this
   * Canvas does not show is left alone, never guessed at, and remembered for
   * the course so it does not reopen the dialog on every load. */
  var VIEW_OPTION_CHECKBOXES = [
    { labels: ['notes'], key: 'gbShowNotes' },
    { labels: ['unpublished assignments'], key: 'gbShowUnpublishedAssignments' },
    { labels: ['split student names'], key: 'gbSplitStudentNames' },
    { labels: ['hide assignment group totals'], key: 'gbHideAssignmentGroupTotals' },
    { labels: ['hide total column', 'hide total and override columns'], key: 'gbHideTotalColumn' },
    { labels: ['view hidden grades indicator'], key: 'gbViewHiddenGradesIndicator' },
    { labels: ['enable gradebook status icons'], key: 'gbEnableStatusIcons' }
  ];

  function checkboxLabel(box) {
    var labelledEl = box.labels && box.labels[0];
    return ((box.getAttribute('aria-label') || '') + ' ' +
      (labelledEl ? labelledEl.textContent || '' : '')).trim().toLowerCase().replace(/\s+/g, ' ');
  }

  /** The View Options checkbox with one of these labels, inside `scope`
   * (the settings dialog): an exact label first, so "Notes" never matches
   * some other box that merely mentions notes. */
  P.findViewOptionCheckbox = function (labels, scope) {
    var list = [].concat(labels);
    var boxes = (scope || document).querySelectorAll('input[type="checkbox"]');
    var loose = null;
    for (var i = 0; i < boxes.length; i++) {
      var text = checkboxLabel(boxes[i]);
      for (var j = 0; j < list.length; j++) {
        if (text === list[j]) return boxes[i];
        if (!loose && text.indexOf(list[j]) >= 0) loose = boxes[i];
      }
    }
    return loose;
  };

  function courseKey() {
    var m = /\/courses\/(\d+)/.exec(String((typeof location !== 'undefined' && location.pathname) || ''));
    return 'cgp.viewOptions.notOffered.' + (m ? m[1] : 'unknown');
  }

  /** Options this course's settings dialog did not show last time:
   * {key: the value that was wanted}. */
  P.notOfferedViewOptions = function () {
    try { return JSON.parse(localStorage.getItem(courseKey()) || '{}') || {}; } catch (e) { return {}; }
  };

  P.rememberNotOffered = function (map) {
    try {
      if (Object.keys(map).length) localStorage.setItem(courseKey(), JSON.stringify(map));
      else localStorage.removeItem(courseKey());
    } catch (e) { /* storage blocked: it is only asked again */ }
  };

  /** The options whose Canvas value differs from the teacher's choice.
   * `current` is Canvas's {key: bool, or null when not offered here}; an
   * option Canvas's dialog lacked last time, for the same wanted value, is
   * not asked again. */
  P.viewOptionsToChange = function (current) {
    var s = this.settings.values;
    var notOffered = this.notOfferedViewOptions();
    return VIEW_OPTION_CHECKBOXES.filter(function (spec) {
      var have = current ? current[spec.key] : undefined;
      if (typeof have !== 'boolean') return false;
      var want = !!s[spec.key];
      return have !== want && notOffered[spec.key] !== want;
    });
  };

  /** Hides every layer added to <body> from now until the returned function
   * is called: Canvas's dialog and its backdrop are mounted there, and a
   * MutationObserver runs before the page is next drawn, so they are never
   * seen. The function puts back whatever is still on the page. */
  P.hideNewLayers = function () {
    var hidden = [];
    var hide = function (el) {
      if (!el || el.nodeType !== 1 || !el.style) return;
      hidden.push({ el: el, opacity: el.style.getPropertyValue('opacity'), events: el.style.getPropertyValue('pointer-events') });
      el.style.setProperty('opacity', '0', 'important');
      el.style.setProperty('pointer-events', 'none', 'important');
    };
    var mo = typeof MutationObserver === 'function' && document.body ? new MutationObserver(function (records) {
      records.forEach(function (r) { Array.prototype.forEach.call(r.addedNodes || [], hide); });
    }) : null;
    if (mo) mo.observe(document.body, { childList: true });
    return function () {
      if (mo) mo.disconnect();
      hidden.forEach(function (h) {
        h.el.style.removeProperty('opacity');
        h.el.style.removeProperty('pointer-events');
        if (h.opacity) h.el.style.setProperty('opacity', h.opacity);
        if (h.events) h.el.style.setProperty('pointer-events', h.events);
      });
    };
  };

  function waitForValue(get, ms) {
    return new Promise(function (resolve) {
      var start = Date.now();
      (function poll() {
        var v = null;
        try { v = get ? get() : null; } catch (e) { v = null; }
        if (v || Date.now() - start >= ms) { resolve(v || null); return; }
        setTimeout(poll, 100);
      })();
    });
  }

  /** getCurrent() -> Canvas's current View Options (env-bridge.js), or null
   * while not yet known. Resolves true when something was changed. */
  P.syncViewOptions = function (getCurrent) {
    var s = this.settings.values;
    if (!s.syncViewOptionsToCanvas) return Promise.resolve(false);
    var self = this;
    return waitForValue(getCurrent, typeof this.viewOptionsWaitMs === 'number' ? this.viewOptionsWaitMs : 4000).then(function (current) {
      if (!current) {
        // Canvas's values unknown: nothing is opened blind.
        CGP.diag.set('layout.viewOptionsSynced', { skipped: 'canvas values unknown' });
        return false;
      }
      var todo = self.viewOptionsToChange(current);
      if (!todo.length) {
        CGP.diag.set('layout.viewOptionsSynced', { changed: 0, upToDate: true });
        return false;
      }
      return self.applyViewOptions(todo);
    });
  };

  /* Opens Canvas's settings dialog unseen, sets these options, applies. */
  P.applyViewOptions = function (todo) {
    var s = this.settings.values;
    var self = this;
    var gear = this.findSettingsButton();
    if (!gear || !gear.isConnected) {
      CGP.diag.warn('layout.viewOptions.gearNotFound');
      return Promise.resolve(false);
    }
    var root = document.documentElement;
    var showLayers = this.hideNewLayers();
    root.classList.add('cgp-syncing-view-options');
    var finish = function (changed) {
      return new Promise(function (resolve) {
        // Canvas closes the dialog itself after Apply; anything still open
        // by now is closed here, still unseen.
        setTimeout(function () {
          self.closeSettingsTray();
          setTimeout(function () {
            showLayers();
            root.classList.remove('cgp-syncing-view-options');
            resolve(changed);
          }, 250);
        }, 400);
      });
    };
    gear.click();   // Canvas's own (hidden) gear: the dialog is not drawn inside the strip
    return this.selectViewOptionsTab().then(function (onTab) {
      if (!onTab) return finish(false);
      var tray = self.findSettingsTray();
      var changed = 0;
      var notOffered = self.notOfferedViewOptions();
      todo.forEach(function (spec) {
        var want = !!s[spec.key];
        var box = self.findViewOptionCheckbox(spec.labels, tray);
        if (!box) { notOffered[spec.key] = want; return; }
        delete notOffered[spec.key];
        if (box.checked === want) return;
        box.click();
        changed++;
      });
      self.rememberNotOffered(notOffered);
      if (changed) {
        var apply = self.findTrayApplyButton(tray);
        if (apply) apply.click();
      } else {
        self.closeSettingsTray();
      }
      CGP.diag.set('layout.viewOptionsSynced', { changed: changed, notOffered: Object.keys(notOffered) });
      return finish(changed > 0);
    }, function () {
      showLayers();
      root.classList.remove('cgp-syncing-view-options');
      return false;
    });
  };

  P.bindShortcut = function () {
    var self = this;
    document.addEventListener('keydown', function (e) {
      // Alt+Shift+H (Option+Shift+H on a Mac): show or hide Canvas's utility
      // controls for this page visit. e.code, because on a Mac Option+Shift+H
      // types "Ó" and e.key never reads "h".
      if (e.altKey && e.shiftKey && (e.code === 'KeyH' || String(e.key).toLowerCase() === 'h')) {
        e.preventDefault();
        self.toggleControls();
      }
    }, true);
  };

  P.toggleControls = function () {
    if (this.controlsHidden) {
      this.restoreControls();
      CGP.ui.toast('Canvas gradebook controls shown');
    } else {
      this.hideControls();
      CGP.ui.toast('Canvas gradebook controls hidden');
    }
    this.applyGeometry();
  };

  P.restoreControls = function () {
    this.hidden.forEach(function (el) {
      el.classList.remove('cgp-hidden');
      el.classList.remove('cgp-collapsed');
    });
    this.hidden = [];
    this.controlsHidden = false;
    document.documentElement.classList.remove('cgp-hide-utility');
  };

  P.candidates = function () {
    var found = [];
    var push = function (el) {
      if (el && found.indexOf(el) < 0) found.push(el);
    };

    CONTROL_SELECTORS.forEach(function (sel) {
      Array.prototype.slice.call(document.querySelectorAll(sel)).forEach(push);
    });
    SEARCH_SELECTORS.forEach(function (sel) {
      Array.prototype.slice.call(document.querySelectorAll(sel)).forEach(function (input) {
        // hide the labelled field wrapper, not just the bare input
        var wrap = input.closest('span[class*="TextInput"], div[class*="TextInput"], .ic-Form-control') || input;
        push(wrap);
      });
    });
    // The gear is matched by id/test-id rather than by BUTTON_LABELS below,
    // because Canvas renders it as an icon button whose accessible name lives
    // in a visually-hidden child span on some builds.
    var gear = this.findSettingsButton();
    if (gear) push(gear);
    Array.prototype.slice.call(document.querySelectorAll('#content button, #content [role="button"]')).forEach(function (btn) {
      if (btn.closest('.slick-header') || btn.closest('.grid-canvas') || btn.closest('#breadcrumbs')) return;
      if (btn.closest('.cgp-course-menu') || btn.closest('#left-side') || btn.classList.contains('cgp-crumb-toggle')) return;
      if (btn.id === 'courseMenuToggle' || btn.classList.contains('ic-app-course-nav-toggle')) return;
      if (btn.classList.contains('cgp-find-student')) return;
      var label = ((btn.textContent || '') + ' ' + (btn.getAttribute('aria-label') || '') + ' ' +
        (btn.getAttribute('title') || '')).trim().toLowerCase().replace(/\s+/g, ' ');
      if (!label) return;
      for (var i = 0; i < BUTTON_LABELS.length; i++) {
        if (label === BUTTON_LABELS[i] || label.indexOf(BUTTON_LABELS[i]) === 0) { push(btn); return; }
      }
    });
    return found;
  };

  /* Find Canvas's own gradebook-settings gear, wherever this Canvas build
   * currently renders it, so candidates() can hide it along with the rest of
   * the utility strip. */
  P.findSettingsButton = function () {
    for (var i = 0; i < SETTINGS_SELECTORS.length; i++) {
      // Never this extension's own breadcrumb gear (mountSettingsGear), whose
      // label also says "gradebook settings".
      var matches = document.querySelectorAll(SETTINGS_SELECTORS[i]);
      for (var k = 0; k < matches.length; k++) {
        var el = matches[k].closest('button, [role="button"]') || matches[k];
        if (!el.classList.contains('cgp-settings-gear')) return el;
      }
    }
    // Fallback: anything actually labelled "settings" inside the gradebook's
    // own action area, in case this Canvas build uses none of the ids/test
    // ids above.
    var area = document.querySelectorAll(
      '#gradebook-actions button, .gradebook-menus button, [data-component="EnhancedActionMenu"] button');
    for (var j = 0; j < area.length; j++) {
      var candidate = area[j];
      var label = ((candidate.getAttribute('aria-label') || '') + ' ' +
        (candidate.getAttribute('title') || '') + ' ' + (candidate.textContent || '')).toLowerCase();
      if (label.indexOf('settings') >= 0) return candidate;
    }
    return null;
  };

  /* Find Canvas's own "keyboard shortcuts" icon button, wherever this Canvas
   * build renders it and however it exposes its accessible name. The CSS
   * attribute selectors in KEYBOARD_SHORTCUTS_SELECTORS only match a build
   * that sets aria-label/title on the button itself; some builds instead put
   * the name in a visually-hidden child span (same pattern as
   * findSettingsButton()'s fallback below), so this scans by combined
   * textContent/aria-label/title the same way candidates() matches
   * BUTTON_LABELS. */
  P.findKeyboardShortcutsButton = function () {
    for (var i = 0; i < KEYBOARD_SHORTCUTS_SELECTORS.length; i++) {
      var el = document.querySelector(KEYBOARD_SHORTCUTS_SELECTORS[i]);
      if (el) return el.closest('button, [role="button"], a') || el;
    }
    var area = document.querySelectorAll(
      '#gradebook-actions button, #gradebook-actions a, .gradebook-menus button, ' +
      '[data-component="EnhancedActionMenu"] button, [data-component="EnhancedActionMenu"] a');
    for (var j = 0; j < area.length; j++) {
      var candidate = area[j];
      var label = ((candidate.getAttribute('aria-label') || '') + ' ' +
        (candidate.getAttribute('title') || '') + ' ' + (candidate.textContent || '')).toLowerCase();
      if (label.indexOf('keyboard shortcut') >= 0) return candidate;
    }
    return null;
  };

  /* Unconditional - there is no setting for this one and Alt+Shift+H does
   * not bring it back (unlike the settings gear, which is part of the
   * utility strip). The CSS rule in
   * gradebook.css already hides it the instant it matches, with no JS
   * involved; this only covers the builds that CSS attribute selectors can't
   * reach (see findKeyboardShortcutsButton() above). Re-resolved on every
   * call since Canvas can re-render the button with a fresh DOM node at any
   * point while the gradebook is open. */
  P.hideKeyboardShortcutsButton = function () {
    var btn = this.findKeyboardShortcutsButton();
    if (btn && btn.isConnected) btn.classList.add('cgp-hidden');
  };

  /* Right after boot, Canvas has often not rendered the whole gradebook
   * toolbar yet - start() runs before content.js's own grid-readiness wait -
   * so the hide pass in start() can land before the keyboard-shortcuts
   * button exists to be hidden. Without this, the only thing left to retry
   * it is content.js's 1500ms safety tick, which reads to a teacher as the
   * button sitting there for a second and a half after the page looks done
   * loading. Polling fast for a few seconds right after start (and stopping
   * as soon as the hide has taken, or the budget runs out) gets it right
   * within a tenth of a second in the common case instead, without leaving a
   * fast interval running for the life of the page. */
  P.settleQuickly = function () {
    if (this._settling) return;
    this._settling = true;
    var self = this;
    var attempts = 0;
    var tick = function () {
      self.hideKeyboardShortcutsButton();
      attempts++;
      // A control that has not mounted yet is NOT settled - Canvas can still
      // render it on a later tick, so "not found" on an early tick usually
      // means "not there yet", not "never coming". Only an affirmative
      // hidden state counts as settled; everything else keeps polling until
      // the budget runs out.
      var kbdBtn = self.findKeyboardShortcutsButton();
      if ((kbdBtn && kbdBtn.classList.contains('cgp-hidden')) || attempts >= 30) {
        self._settling = false;
        return;
      }
      setTimeout(tick, 100);
    };
    setTimeout(tick, 100);
  };

  P.hideControls = function () {
    var now = Date.now();
    if (now - this._lastHidePass < 400) return;
    this._lastHidePass = now;

    var self = this;
    // Canvas re-renders its toolbar; don't keep detached nodes forever.
    this.hidden = this.hidden.filter(function (el) { return el && el.isConnected; });
    var targets = this.candidates();
    targets.forEach(function (el) {
      if (el.classList.contains('cgp-hidden')) return;
      el.classList.add('cgp-hidden');
      self.hidden.push(el);
    });
    if (targets.length) this.collapseEmptyWrappers(targets);
    this.controlsHidden = true;
    document.documentElement.classList.add('cgp-hide-utility');
    CGP.diag.set('canvasControlsHidden', this.hidden.length);
  };

  P.isProtected = function (el) {
    if (!el || el === document.body || el === document.documentElement) return true;
    if (el.id === 'content' || el.id === 'main' || el.id === 'application' || el.id === 'wrapper') return true;
    if (el.id === 'breadcrumbs' || el.closest('#breadcrumbs') === el) return true;
    if (el.id === 'left-side' || (el.closest && el.closest('#left-side'))) return true;
    if (el.id === 'course-nav' || (el.closest && el.closest('#course-nav'))) return true;
    if (el.id === 'section-tabs' || (el.closest && el.closest('#section-tabs'))) return true;
    if (el.id === 'courseMenuToggle' || el.classList.contains('ic-app-course-nav-toggle') || (el.closest && el.closest('#courseMenuToggle, .ic-app-course-nav-toggle, .cgp-course-menu'))) return true;
    if (el.querySelector('.slick-header, .grid-canvas, #gradebook_grid')) return true;
    if (el.querySelector('select')) return true;                     // gradebook selector
    return false;
  };

  P.hasVisibleSubstance = function (el) {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, null);
    var node = walker.nextNode();
    while (node) {
      if (node.nodeType === 3) {
        if (String(node.nodeValue || '').trim() !== '') {
          var parent = node.parentElement;
          if (parent && !parent.closest('.cgp-hidden, .cgp-collapsed')) return true;
        }
      } else if (node.nodeType === 1) {
        if (node.classList.contains('cgp-hidden') || node.classList.contains('cgp-collapsed')) {
          // skip the hidden subtree entirely
          var skip = node;
          node = walker.nextNode();
          while (node && skip.contains(node)) node = walker.nextNode();
          continue;
        }
        var tag = node.tagName.toLowerCase();
        if (['input', 'select', 'textarea', 'button', 'img', 'svg', 'canvas', 'table', 'a'].indexOf(tag) >= 0) return true;
      }
      node = walker.nextNode();
    }
    return false;
  };

  /* Walk up from each hidden control and collapse wrappers that now hold nothing. */
  P.collapseEmptyWrappers = function (targets) {
    var self = this;
    // All reads first (one layout), then all writes - interleaving
    // getBoundingClientRect with class changes forced a reflow per wrapper.
    // A wrapper planned for collapse holds nothing visible, so treating it as
    // already collapsed while walking further up changes no decision.
    var planned = [];
    targets.forEach(function (el) {
      var node = el.parentElement;
      for (var depth = 0; depth < 5 && node; depth++) {
        if (self.isProtected(node)) break;
        if (node.classList.contains('cgp-collapsed') || planned.indexOf(node) >= 0) { node = node.parentElement; continue; }
        if (self.hasVisibleSubstance(node)) break;
        if (node.getBoundingClientRect().height >= 4) planned.push(node);
        node = node.parentElement;
      }
    });
    planned.forEach(function (node) {
      node.classList.add('cgp-collapsed');
      self.hidden.push(node);
      CGP.diag.bump('layout.wrappersCollapsed');
    });
  };

  /* A wrapper collapsed above only because it looked EMPTY at that moment -
   * never one of the deliberate, direct cgp-hidden matches - can be wrong:
   * Canvas can still be about to render real content into it asynchronously
   * (a lazy-loaded filter panel, say), and nothing before this ever
   * reconsidered a wrapper once collapsed. That made a false-positive
   * permanent - hiding a control the teacher genuinely needs for the rest of
   * the page's life, recoverable only via Alt+Shift+H or turning the whole
   * setting off, neither of which a teacher has any reason to try for this.
   * Cheap to run periodically (see content.js's safety tick): only wrappers
   * already in `hidden` are ever considered, and un-collapsing one that
   * really does have content now is always correct regardless of why it
   * looked empty before. */
  P.recheckCollapsedWrappers = function () {
    var self = this;
    var recovered = 0;
    this.hidden = this.hidden.filter(function (el) { return el && el.isConnected; });
    this.hidden.forEach(function (el) {
      if (!el || !el.isConnected || !el.classList.contains('cgp-collapsed')) return;
      if (self.hasVisibleSubstance(el)) {
        el.classList.remove('cgp-collapsed');
        recovered++;
      }
    });
    if (recovered) CGP.diag.bump('layout.wrappersRecovered', recovered);
  };

  /* Where the grid starts, and therefore how tall it is allowed to be.
   *
   * Both numbers are published as whole pixels and, crucially, only when they
   * have actually CHANGED. Two things depended on that and neither was true
   * before:
   *
   *  1. Nudging Canvas with a synthetic window resize re-entered this method
   *     (it is itself bound to window resize), which nudged again, ~180ms
   *     apart, forever. Every nudge makes SlickGrid recompute its viewport and
   *     re-render, and the row on the boundary of the rendered range - the
   *     LAST row on screen - is the one that gets added and removed each time.
   *     That is exactly the "the last student blinks" behaviour: a feedback
   *     loop, not a rendering quirk of that student's row.
   *  2. The height was a CSS calc() against 100vh, so it landed on fractional
   *     pixels; SlickGrid's "how many rows fit" arithmetic sat right on the
   *     boundary and flipped the same last row in and out. Rounding down to a
   *     whole pixel here settles it. */
  P._applyGeometry = function () {
    var grid = document.querySelector('#gradebook_grid') || this.adapter.gridRoot();
    if (!grid) return;
    var top = Math.round(grid.getBoundingClientRect().top + window.scrollY);
    if (!isFinite(top) || top < 0) return;
    var height = Math.max(340, Math.floor(window.innerHeight - top - 10));
    if (top === this._gridTop && height === this._gridHeight) return;
    this._gridTop = top;
    this._gridHeight = height;
    var root = document.documentElement;
    root.style.setProperty('--cgp-grid-top', top + 'px');
    root.style.setProperty('--cgp-grid-h', height + 'px');
    CGP.diag.set('gridTop', top);
    CGP.diag.set('gridHeight', height);
    this.nudgeCanvasResize();
  };

  /* Canvas recomputes its own viewport heights on resize; ask it to.
   *
   * The flag is not just a throttle: this controller listens for window
   * resize itself, so without ignoring the event it is about to fire, the
   * nudge would answer its own nudge indefinitely. */
  P.nudgeCanvasResize = function () {
    if (this._nudging) return;
    this._nudging = true;
    var self = this;
    setTimeout(function () {
      self._selfResize = true;
      try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
      setTimeout(function () { self._selfResize = false; self._nudging = false; }, 250);
    }, 60);
  };

  P.onWindowResize = function () {
    if (this._selfResize) return;   // our own nudge, not the window actually changing
    this.applyGeometry();
  };

  /* ------------------------------------------------------- column narrowing */

  /* Ask the page-context bridge to transact against Canvas's SlickGrid. The
   * grid object itself cannot cross Chrome's isolated-world boundary. */
  P.requestColumnSizing = function (studentWidth, assignmentWidth, narrow) {
    return new Promise(function (resolve) {
      var id = 'cgp-grid-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      var timer;
      function finish(result) {
        window.removeEventListener('message', onMessage);
        clearTimeout(timer);
        resolve(result || { ok: false, reason: 'unavailable' });
      }
      function onMessage(event) {
        var message = event.data;
        if (event.source !== window || !message || message.source !== 'cgp-grid-response' || message.id !== id) return;
        finish(message.result);
      }
      window.addEventListener('message', onMessage);
      timer = setTimeout(function () { finish({ ok: false, reason: 'timeout' }); }, 5000);
      window.postMessage({
        source: 'cgp-grid-request', id: id,
        studentWidth: studentWidth, assignmentWidth: assignmentWidth,
        // false: put back Canvas's own widths.
        narrow: !!narrow
      }, window.location.origin);
    });
  };

  /* Bind once: tracks a pointer-driven column drag on Canvas's own resize
   * handle so resizeColumns() can hold off while a teacher's own gesture is
   * in flight (see isUserBusy()). A short grace period after mouseup also
   * covers the moment right after the drag ends, before Canvas has finished
   * persisting the width the teacher actually chose. */
  P.bindResizeTracking = function () {
    if (this._resizeTrackBound) return;
    this._resizeTrackBound = true;
    var self = this;
    document.addEventListener('mousedown', function (e) {
      if (e.target && e.target.closest && e.target.closest('.slick-resizable-handle')) {
        self._pointerResizing = true;
      }
    }, true);
    document.addEventListener('mouseup', function () {
      if (!self._pointerResizing) return;
      self._pointerResizing = false;
      self._pointerResizedAt = Date.now();
    }, true);
  };

  /* Any of these mean a teacher is actively doing something the grid would
   * visibly disrupt if this extension rewrote the column model right now: an
   * open grade-cell editor, an open column "..." menu, or a resize drag still
   * (or just) in progress. resizeColumns() simply skips its turn - the next
   * reconciliation, once the interaction ends, catches it up. */
  P.isUserBusy = function () {
    if (this._pointerResizing) return true;
    if (this._pointerResizedAt && Date.now() - this._pointerResizedAt < 500) return true;
    if (this.adapter.isEditing && this.adapter.isEditing()) return true;
    if (this.adapter.isColumnMenuOpen && this.adapter.isColumnMenuOpen()) return true;
    return false;
  };

  /* Update a clone of the COMPLETE column model and submit it in one
   * setColumns call. In particular, never synthesize pointer/mouse gestures:
   * Canvas treats those as teacher actions and may persist an intermediate
   * width when a long drag sequence is interrupted.
   *
   * A transient 'unstable' result (the page bridge could not find a settled
   * column model yet) is not treated as a hard failure: it backs off
   * exponentially instead of being retried on every reconciliation, and only
   * falls through to presentation-only mode after a small bounded number of
   * attempts - never touching whichever columns DID size correctly in an
   * earlier, successful transaction. */
  P.resizeColumns = function () {
    var s = this.settings.values;
    var needSizing = s.narrowColumns;
    if (this._resizing) return Promise.resolve();
    if (!needSizing) {
      // Turned off after sizing ran this page: one last request with
      // nothing wanted lets the bridge restore Canvas's own widths.
      if (!this._sizedOnce) return Promise.resolve();
      this._sizedOnce = false;
      return this.requestColumnSizing(null, null, false).then(function () { return true; }, function () { return false; });
    }
    this._sizedOnce = true;
    if (this.isUserBusy()) return Promise.resolve(false);
    if (this._resizeBackoffUntil && Date.now() < this._resizeBackoffUntil) return Promise.resolve(false);
    var self = this;
    this._resizing = true;
    var studentW = s.studentColumnWidth || 190;
    var assignmentW = s.assignmentColumnWidth || 124;
    return this.requestColumnSizing(studentW, assignmentW, true).then(function (result) {
      if (result && result.ok) {
        document.documentElement.classList.remove('cgp-column-sizing-presentation-only');
        self._resizeAttempts = 0;
        self._resizeBackoffUntil = 0;
        if (result.changed) CGP.diag.bump('layout.columnsResized', result.changed);
        return true;
      }
      if (result && result.reason === 'unstable') {
        self._resizeAttempts = (self._resizeAttempts || 0) + 1;
        self._resizeBackoffUntil = Date.now() + Math.min(30000, 1000 * Math.pow(2, self._resizeAttempts - 1));
        if (self._resizeAttempts >= 5) {
          document.documentElement.classList.add('cgp-column-sizing-presentation-only');
          CGP.diag.warn('layout.columnSizingUnstable');
        }
        return false;
      }
      self._resizeAttempts = 0;
      document.documentElement.classList.add('cgp-column-sizing-presentation-only');
      CGP.diag.warn(result && result.reason === 'failed' ? 'layout.columnSizingFailed' : 'layout.columnApiUnavailable');
      return false;
    }).catch(function () { return false; }).then(function (ok) {
      self._resizing = false;
      if (ok) self.applyGeometry();
      return ok;
    });
  };

  /* Kept as a compatibility surface for callers from older injected bundles.
   * It intentionally performs no action: simulated drags can persist a
   * half-applied teacher preference. */
  P.dragResize = function (item) {
    return Promise.resolve(false);
  };

  /* Render one clean, non-interactive label over Canvas's assignment header.
   * Canvas's own title/points elements use several positioning systems across
   * Gradebook variants; squeezing them into narrow columns caused the overlap
   * shown in the user's screenshot. We leave Canvas's header cell/events intact
   * but visually replace only its text with a stable title + points (+ due
   * date, when enabled) stack. Interactive elements Canvas renders in the same
   * cell (its column options/"..." menu trigger) are left alone entirely -
   * see the CSS for exactly what stays visible - so they still work on hover.
   * The CSS hides every native descendant of the header cell and re-shows only
   * this label plus real interactive controls (by tag/role, at any nesting
   * depth) - not "whichever wrapper happens to contain a button" - because
   * Canvas sometimes puts its title text and its menu button inside the same
   * wrapper, and the older, coarser rule was un-hiding both together. */
  P.decorateHeaders = function (model) {
    var showDue = this.settings.values.showAssignmentDueDate;
    var headers = this.adapter.refreshColumns();
    headers.forEach(function (h) {
      if (!h.el) return;
      var oldLabel = h.el.querySelector(':scope > .cgp-header-label');
      // A header cell Canvas reuses for another kind of column keeps no
      // label built for the old one.
      if (oldLabel && !!oldLabel.querySelector('.cgp-header-total') !== (h.type === 'total')) {
        oldLabel.remove();
        oldLabel = null;
      }
      if (h.type === 'assignment' && h.assignmentId) {
        var a = model ? model.assignment(h.assignmentId) : null;
        if (a) {
          var pointsText = (a.pointsPossible === null || a.pointsPossible === undefined) ? '' : (a.pointsPossible + ' pts');
          var dueText = showDue ? CGP.util.fmtDueDate(a.dueAt, a.hasMultipleDueDates) : '';
          var tooltip = a.name + (pointsText ? ' — ' + pointsText : '') + (dueText ? ' — ' + dueText : '');
          // Runs every paint: only write what actually differs, so an
          // unchanged header costs no DOM mutations (and no observer churn).
          if (h.el.getAttribute('title') !== tooltip) h.el.setAttribute('title', tooltip);
          if (!oldLabel) {
            oldLabel = document.createElement('div');
            oldLabel.className = 'cgp-header-label';
            oldLabel.innerHTML = '<a class="cgp-header-title" target="_blank" rel="noopener"></a>' +
              '<div class="cgp-header-points"></div><div class="cgp-header-due"></div>';
            // Canvas's header reacts to mousedown (sorting, the resize-drag
            // threshold, its own "..." menu); the link lives inside that same
            // header cell, so the gesture has to stop here or clicking the
            // assignment name would also trigger whatever a plain header
            // mousedown does. Only the gesture is stopped - the click itself
            // is left alone, so cmd-click, middle-click and "open link in new
            // tab" all still behave exactly like clicking any other link.
            oldLabel.querySelector('.cgp-header-title').addEventListener('mousedown', function (e) { e.stopPropagation(); });
            h.el.appendChild(oldLabel);
          }
          var titleLink = oldLabel.querySelector('.cgp-header-title');
          if (titleLink.textContent !== a.name) titleLink.textContent = a.name;
          // Straight to Canvas's own assignment page - to re-read or edit it -
          // opened in a new tab so the teacher's place in the gradebook is
          // never lost just to go look at the assignment.
          var href = '/courses/' + encodeURIComponent(String(model.courseId)) +
            '/assignments/' + encodeURIComponent(String(h.assignmentId));
          if (titleLink.getAttribute('href') !== href) titleLink.setAttribute('href', href);
          var pointsEl = oldLabel.querySelector('.cgp-header-points');
          if (pointsEl.textContent !== pointsText) pointsEl.textContent = pointsText;
          var dueEl = oldLabel.querySelector('.cgp-header-due');
          if (dueEl) {
            if (dueEl.textContent !== dueText) dueEl.textContent = dueText;
            if (dueEl.hidden !== !dueText) dueEl.hidden = !dueText;
          }
        }
      } else if (h.type === 'total') {
        // Canvas cuts its own title to "To..." in a narrow column; draw the
        // whole word over it, like the assignment titles. Not a link: a
        // click falls through to Canvas's header (sort, its "..." menu).
        if (!oldLabel) {
          oldLabel = document.createElement('div');
          oldLabel.className = 'cgp-header-label';
          oldLabel.innerHTML = '<span class="cgp-header-total">Total</span>';
          h.el.appendChild(oldLabel);
        }
        if (h.el.getAttribute('title') !== 'Total') h.el.setAttribute('title', 'Total');
      } else if (oldLabel) {
        oldLabel.remove();
      }
      var type = h.type || 'unknown';
      if (h.el.getAttribute('data-cgp-col') !== type) h.el.setAttribute('data-cgp-col', type);
    });
  };

  /* Canvas's Student View ("Test Student") row, hidden so a grade is never
   * typed into it by accident. Run on every paint, not just once: SlickGrid
   * recycles the same row nodes for different students as the grid scrolls
   * or re-sorts, so a node marked hidden on one pass can legitimately hold a
   * real student on the next - this re-derives the answer from the row's own
   * current content every time rather than remembering a stale verdict.
   * Visibility, not display:none, so the row's vertical space (and every
   * other row's SlickGrid-computed offset below it) is left completely
   * alone. */
  P.hideTestStudentRows = function () {
    var want = !!this.settings.values.hideTestStudent;
    var frozen = this.adapter.canvases()[0];
    if (!frozen) return;
    var tops = {};
    var self = this;
    var rows = frozen.querySelectorAll(':scope > .slick-row');
    for (var i = 0; i < rows.length; i++) {
      var isTest = want && self.adapter.isTestStudentRow(rows[i]);
      rows[i].classList.toggle('cgp-hidden-row', isTest);
      // Keyed on the adapter's own normalized rowTop() (parsed and rounded),
      // not the raw style.top STRING - a horizontal scroll can leave the
      // scrolling pane's rows a sub-pixel off from the frozen pane's ("245px"
      // vs "244.98px"), which a plain string match never matches, so the
      // Test Student's grade cells silently lost their cgp-hidden-row class
      // (and became typeable again) the moment that happened even though the
      // frozen pane's own name cell stayed correctly hidden.
      if (isTest) tops[self.adapter.rowTop(rows[i])] = true;
    }
    var others = document.querySelectorAll('.grid-canvas > .slick-row');
    for (var j = 0; j < others.length; j++) {
      var el = others[j];
      // The frozen pane's own rows were toggled above.
      if (el.parentElement === frozen) continue;
      el.classList.toggle('cgp-hidden-row', !!tops[self.adapter.rowTop(el)]);
    }
  };

  CGP.CompactLayoutController = CompactLayoutController;
})();
