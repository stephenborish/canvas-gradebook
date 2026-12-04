/* Gradebook+ - SpeedGrader draft protection.
 *
 * Typed-but-unsent submission comments are the easiest thing to lose in
 * SpeedGrader: one stray navigation and the text is gone. This autosaves the
 * comment box to local extension storage, keyed by host + course + assignment +
 * student, restores it when you come back, and deletes it only once Canvas has
 * actually confirmed the comment. Nothing leaves the browser.
 *
 * Also: type /trigger then Tab to expand a saved snippet. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});

  var TEXTAREA_SELECTORS = [
    '#speed_grader_comment_textarea',
    'textarea[name="comment[text_comment]"]',
    '#comment_textarea',
    'textarea#speedgrader_comment_textarea',
    '#add_a_comment textarea',
    '#discussion textarea',
    '.comment_area textarea',
    'textarea[data-testid*="comment" i]',
    'textarea[name*="comment" i]',
    'textarea[aria-label*="comment" i]',
    'textarea[placeholder*="comment" i]'
  ].join(', ');

  var SUBMIT_SELECTORS = CGP.SPEEDGRADER_SUBMIT_SELECTOR = [
    '#comment_submit_button',
    'button[data-testid="comment-submit-button"]',
    'button[data-testid*="submit-comment" i]',
    '#submit_comment_button'
  ].join(', ');

  /** Last resort when none of the selectors above match: SpeedGrader normally
   * has exactly one meaningful, visible comment box on the page. */
  function findTextareaFallback() {
    var areas = Array.prototype.filter.call(document.querySelectorAll('textarea'), function (t) {
      if (t.disabled || t.readOnly) return false;
      var r = t.getBoundingClientRect();
      return r.width > 60 && r.height > 14 && t.offsetParent !== null;
    });
    return areas.length === 1 ? areas[0] : null;
  }

  /* Canvas's rich comment editor (TinyMCE) has no visible textarea: the
   * teacher types into the <body> of its own same-origin iframe, inside
   * SpeedGrader's comment panel. That body, or null. */
  var COMMENT_EDITOR_HOMES =
    '#speedgrader_comment_textarea_mount_point, #speed_grader_comment_textarea_mount_point, #add_a_comment, ' +
    '.comment_area, #comment-form';

  function editableBodyOf(frame) {
    var body = null;
    try { body = frame.contentDocument && frame.contentDocument.body; } catch (e) { body = null; }
    return body && (body.isContentEditable || body.getAttribute('contenteditable') === 'true') ? body : null;
  }

  /* The submission comment's editor, never another rich editor in the side
   * panel (a rubric's free-form comment, a dialog's message): one in
   * SpeedGrader's comment area; failing that, the panel's only one. */
  function findRichCommentBody() {
    var frames = document.querySelectorAll('iframe');
    var loose = [];
    for (var i = 0; i < frames.length; i++) {
      if (!frames[i].closest || !frames[i].closest(COMMENT_CONTAINERS)) continue;
      var body = editableBodyOf(frames[i]);
      if (!body) continue;
      if (frames[i].closest(COMMENT_EDITOR_HOMES)) return body;
      if (frames[i].closest('.rubric_container, #rubric_assessments, [class*="rubric" i]')) continue;
      loose.push(body);
    }
    return loose.length === 1 ? loose[0] : null;
  }

  /** The comment box: a plain textarea, or the rich editor's body. */
  function findCommentEditor() {
    return document.querySelector(TEXTAREA_SELECTORS) || findTextareaFallback() || findRichCommentBody();
  }

  function isRich(el) {
    return !!(el && el.tagName && el.tagName.toLowerCase() !== 'textarea' && el.tagName.toLowerCase() !== 'input');
  }

  /** What is typed in a comment box, either kind. */
  function editorText(el) {
    if (!el) return '';
    if (!isRich(el)) return String(el.value || '');
    var t = typeof el.innerText === 'string' ? el.innerText
      : (el.children && el.children.length
        ? Array.prototype.map.call(el.children, function (c) { return c.textContent || ''; }).join('\n')
        : el.textContent);
    return String(t || '').replace(/\u00a0/g, ' ').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
  }

  /* Puts text in a comment box: the value of a textarea; for the rich editor,
   * one paragraph per line, then the input event its editor listens for. */
  function setEditorText(el, text) {
    if (!isRich(el)) { el.value = text; return; }
    var doc = el.ownerDocument;
    var esc = function (t) { return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
    el.innerHTML = String(text).split('\n').map(function (line) {
      return '<p>' + (line ? esc(line) : '<br>') + '</p>';
    }).join('');
    // input, then keyup and change: the editor records an edit (an undo
    // level, Canvas's "has content") on those, not on the text alone.
    var view = doc.defaultView || window;
    ['input', 'keyup', 'change'].forEach(function (type) {
      try { el.dispatchEvent(new view.Event(type, { bubbles: true })); } catch (e) { /* ignore */ }
    });
  }

  var COMMENTS_SELECTORS = ['#comments', '#comment_list', '.comment_list', '.comments'].join(', ');

  var COMMENT_CONTAINERS =
    '#speedgrader_comment_textarea_mount_point, #speed_grader_comment_textarea_mount_point, #add_a_comment, ' +
    '#discussion, .comment_area, ' +
    '#right_side, .rubric_container, #rubric_assessments, .grade-detail-tray, [data-testid*="comment" i], ' +
    '.cgp-pop, .cgp-comment-popover, #comment-form, .comments, .comment_list, [class*="grade-detail" i], ' +
    // The Grade Detail Tray's comment box carries no comment-ish id or
    // label; it is only identifiable as a field inside the tray's dialog.
    '[role="dialog"]';

  /** The <iframe> element holding `el`'s document, when that document is a
   * same-origin frame's (the RCE's); null in the top document. */
  function frameOf(el) {
    try {
      var doc = el.ownerDocument;
      var win = doc && doc.defaultView;
      return (win && win.frameElement) || null;
    } catch (e) { return null; }
  }

  /* Canvas may render SpeedGrader comments with the RCE-lite editor instead of
   * a textarea. In that mode the editable surface is contenteditable and the
   * old textarea-only Tab handler never runs. Expand /trigger at the caret in
   * the current text node without flattening the rest of the rich-text DOM. */
  function isCommentEditor(el) {
    if (!el || !el.matches) return false;
    if (el.matches(TEXTAREA_SELECTORS)) return true;
    var tag = el.tagName ? el.tagName.toLowerCase() : '';
    // Any free-text surface (textarea, rich-text editor, single-line input)
    // must prove it is a comment/feedback box: it sits in one of the comment
    // containers below (SpeedGrader's right-hand panel, the Gradebook's Grade
    // Detail Tray, the comment popover) or says so in an attribute. A text
    // submission view or a stray field never expands snippets.
    if (tag === 'textarea' || el.matches('[contenteditable="true"]') || el.matches('input[type="text"]')) {
      if (el.closest(COMMENT_CONTAINERS)) return true;
      // Canvas's rich comment editor (TinyMCE) types into the <body> of its
      // own iframe, a separate document with none of the containers above
      // and only a generic "Rich Text Area" label. It is a comment box when
      // the IFRAME sits in one of those containers (SpeedGrader's comment
      // mount point, the Grade Detail Tray's dialog...).
      var frame = frameOf(el);
      if (frame && frame.closest && frame.closest(COMMENT_CONTAINERS)) return true;
      var label = ((el.getAttribute('aria-label') || '') + ' ' +
        (el.getAttribute('placeholder') || '') + ' ' +
        (el.getAttribute('name') || '') + ' ' +
        (el.getAttribute('id') || '') + ' ' +
        (el.getAttribute('data-testid') || '') + ' ' +
        (el.getAttribute('class') || '') + ' ' +
        (el.getAttribute('role') || '')).toLowerCase();
      if (/comment|feedback|message|rubric|note/i.test(label)) return true;
    }
    return false;
  }

  function pointAtTextOffset(root, offset) {
    var doc = root.ownerDocument || document;
    var walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n, used = 0, last = null;
    while ((n = walker.nextNode())) {
      last = n;
      var len = (n.nodeValue || '').length;
      if (used + len >= offset) return { node: n, offset: Math.max(0, offset - used) };
      used += len;
    }
    if (!last) { last = doc.createTextNode(''); root.appendChild(last); }
    return { node: last, offset: (last.nodeValue || '').length };
  }

  /* The editor's OWN document and window: the RCE's editable body lives in
   * an iframe, whose selection and ranges are not the top page's. */
  function expandRichSnippet(editor, snippets) {
    var doc = editor.ownerDocument || document;
    var win = doc.defaultView || window;
    var sel = win.getSelection && win.getSelection();
    if (!sel || !sel.rangeCount || !editor.contains(sel.anchorNode)) return false;
    var caret = sel.getRangeAt(0);
    if (!caret.collapsed) return false;
    var before = doc.createRange();
    before.selectNodeContents(editor);
    before.setEnd(caret.endContainer, caret.endOffset);
    var prefix = before.toString();
    var hit = CGP.snippets.findTrigger(prefix, prefix.length);
    if (!hit) return false;
    var snip = CGP.snippets.lookup(hit.name, snippets);
    if (!snip) return false;
    var a = pointAtTextOffset(editor, hit.start);
    var b = pointAtTextOffset(editor, hit.end);
    var replace = doc.createRange();
    replace.setStart(a.node, a.offset);
    replace.setEnd(b.node, b.offset);
    // Typed in through the browser's own editing: select "/trigger" and
    // insert the text over it. The editor (TinyMCE) sees real input - its
    // content, undo and Canvas's copy of the comment all follow - exactly as
    // if the teacher had typed the snippet.
    sel.removeAllRanges();
    sel.addRange(replace);
    var inserted = false;
    try { inserted = typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, snip.text); } catch (e) { inserted = false; }
    if (inserted) return true;
    // Fallback: edit the DOM directly and announce it.
    replace.deleteContents();
    var tn = doc.createTextNode(snip.text);
    replace.insertNode(tn);
    var next = doc.createRange();
    next.setStart(tn, tn.nodeValue.length);
    next.collapse(true);
    sel.removeAllRanges();
    sel.addRange(next);
    var IE = win.InputEvent || InputEvent;
    editor.dispatchEvent(new IE('input', { bubbles: true, inputType: 'insertText', data: snip.text }));
    return true;
  }

  function expandTextareaSnippet(editor, snippets) {
    var out = CGP.snippets.expand(editor.value, editor.selectionStart, snippets);
    if (!out) return false;
    var proto = editor.tagName.toLowerCase() === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(editor, out.text); else editor.value = out.text;
    editor.setSelectionRange(out.caret, out.caret);
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: null }));
    return true;
  }

  function handleSnippetKeydown(e) {
    if (e.__cgpSnippetHandled || e.key !== 'Tab' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    var editor = e.target && e.target.closest ? e.target.closest('textarea, input, [contenteditable="true"]') : null;
    if (!isCommentEditor(editor)) return false;
    var snippets = (CGP.settings && CGP.settings.values && CGP.settings.values.snippets) || [];
    var ok = editor.isContentEditable ? expandRichSnippet(editor, snippets)
      : expandTextareaSnippet(editor, snippets);
    // Tab is only kept when a snippet was actually expanded. A "/word" with
    // no matching snippet (a URL, "and/or") must let Tab move focus as usual.
    if (!ok) return false;
    e.__cgpSnippetHandled = true;
    e.preventDefault();
    e.stopImmediatePropagation();
    CGP.diag.bump(editor.isContentEditable ? 'snippet.expanded.rich' : 'snippet.expanded');
    return true;
  }

  function bindSnippetCapture() {
    if (CGP._snippetCaptureInstalled) return;
    CGP._snippetCaptureInstalled = true;
    document.addEventListener('keydown', handleSnippetKeydown, true);
    bindFrameSnippetCapture();
  }

  /* Canvas's rich comment editor types inside its own iframe, and a
   * keydown there never reaches this document. The extension is not
   * reliably running inside that blank frame either (it may never be
   * injected, and the editor rewrites the frame's document after it is
   * created, which drops listeners added to the first one). So from here,
   * the same Tab handler is added to every same-origin iframe's document -
   * again whenever an editor appears or its document is replaced. */
  function bindFrameSnippetCapture() {
    if (typeof window === 'undefined' || window.top !== window.self) return;
    function scan() {
      var frames = document.querySelectorAll('iframe');
      for (var i = 0; i < frames.length; i++) {
        var doc = null;
        try { doc = frames[i].contentDocument; } catch (e) { doc = null; }   // cross-origin
        if (!doc || !doc.addEventListener) continue;
        // Added every time, never "once per document": the editor's
        // document.open() keeps the same document but ERASES its listeners,
        // so a remembered "already bound" would be wrong. Adding the same
        // listener again is a no-op while it is still there.
        doc.addEventListener('keydown', handleSnippetKeydown, true);
      }
    }
    var timer = null;
    function schedule() {
      if (timer) return;
      timer = setTimeout(function () { timer = null; scan(); }, 200);
    }
    if (typeof MutationObserver !== 'undefined' && document.body) {
      // Only additions that are, or hold, an iframe: the gradebook grid
      // rewrites rows on every scroll frame and must not re-arm the scan.
      new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var added = records[i].addedNodes || [];
          for (var j = 0; j < added.length; j++) {
            var n = added[j];
            if (n.nodeType === 1 && (n.tagName === 'IFRAME' || (n.querySelector && n.querySelector('iframe')))) { schedule(); return; }
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    }
    // A frame's document can be replaced without any change to the page
    // around it (the editor writing its content in): check now and then.
    setInterval(scan, 1500);
    // Focus moving into an editor is the moment it matters most.
    document.addEventListener('focusin', schedule, true);
    scan();
  }

  function isGradingPath(path) {
    return /\/gradebook(\/|$)|\/speed_grader/i.test(String(path || ''));
  }

  /* Only SpeedGrader, the gradebook, and frames inside them. This script is
   * injected into every frame of every course page, and a capture-phase Tab
   * handler that matches any "comment|feedback|message|note" field has no
   * business on a discussion reply or an inbox message. Canvas can put the
   * rich comment editor in a same-origin/about:blank iframe, which inherits
   * its parent's origin, so the parent's (or top's) path is readable there;
   * cross-origin frames throw and fall back to the referrer. */
  function onGradingPage() {
    if (typeof location === 'undefined') return false;
    if (isGradingPath(location.pathname)) return true;
    if (typeof window === 'undefined' || window.top === window.self) return false;
    try { if (window.parent && isGradingPath(window.parent.location.pathname)) return true; } catch (e) { /* cross-origin */ }
    try { if (window.top && isGradingPath(window.top.location.pathname)) return true; } catch (e) { /* cross-origin */ }
    try {
      if (document.referrer && isGradingPath(new URL(document.referrer).pathname)) return true;
    } catch (e) { /* unparsable referrer */ }
    return false;
  }

  if (onGradingPage()) bindSnippetCapture();

  function studentIdFromHash() {
    var hash = location.hash || '';
    var raw = hash.replace(/^#/, '');
    if (!raw) return null;
    try {
      var decoded = decodeURIComponent(raw);
      var m = /"student_id"\s*:\s*"?(\d+)"?/.exec(decoded);
      if (m) return m[1];
      var obj = JSON.parse(decoded);
      if (obj && obj.student_id) return String(obj.student_id);
    } catch (e) { /* fall through */ }
    var m2 = /student_id[^0-9]*(\d+)/.exec(raw);
    return m2 ? m2[1] : null;
  }

  function assignmentIdFromUrl() {
    var m = /[?&]assignment_id=(\d+)/.exec(location.search || '');
    return m ? m[1] : null;
  }

  /* The element to pin: the child of the lowest block holding BOTH the editor
   * and the button that contains the button. Pinning anything higher (the whole
   * form) leaves sticky with no room to move; anything lower (the button
   * itself) is bounded by its own thin row. Null when the two are not siblings
   * under a common block, or the button's row also holds the editor - pinning
   * a row that contains the editor would stick the editor, not the button. */
  CGP.speedgraderUi = {
    stickyTarget: function (button, editor) {
      if (!button || !editor || button === editor) return null;
      var node = button;
      while (node && node.parentElement) {
        var parent = node.parentElement;
        if (parent.contains(editor)) {
          return node.contains(editor) ? null : node;
        }
        node = parent;
      }
      return null;
    }
  };

  function normalize(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function startSpeedGrader(courseId) {
    var settings = CGP.settings.values;
    document.documentElement.classList.add('cgp-speedgrader');

    var state = { key: null, textarea: null, pendingSubmit: null, confirmTimer: null, pendingSave: null, focus: null };
    bindSnippetCapture();

    function draftKey() {
      var studentId = studentIdFromHash();
      var assignmentId = assignmentIdFromUrl();
      if (!studentId || !assignmentId) return null;
      return ['cgp.draft', location.host, courseId || 'course', assignmentId, studentId].join(':');
    }

    // chrome.storage.local.set/remove return promises that can reject
    // asynchronously (quota pressure, "Extension context invalidated" during
    // an auto-update mid-session); a bare try/catch only ever caught a
    // SYNCHRONOUS throw, so a rejected save previously vanished silently -
    // CGP.diag.bump('draft.saved') fired unconditionally right after,
    // reporting success even when nothing was actually persisted. Warned
    // once per page load rather than every keystroke, so a genuine outage
    // does not spam the teacher while they are trying to finish grading.
    function warnSaveFailedOnce() {
      if (state.saveWarned) return;
      state.saveWarned = true;
      CGP.ui.error('Gradebook+ couldn’t save a draft of your comment. ' +
        'Copy your text somewhere safe before you leave this page.');
    }

    // Always saved under the key the caller captured when the text was typed
    // (or the box focused) - never whatever state.key holds by the time a
    // debounce fires, which may already be the NEXT student's.
    function saveDraft(text, key) {
      if (!CGP.settings.values.speedgraderDrafts) return;
      if (!key || typeof chrome === 'undefined' || !chrome.storage) return;
      var value = String(text || '');
      if (!value.trim()) { removeDraft(key); return; }
      var payload = {};
      payload[key] = { text: value, at: Date.now() };
      try {
        var result = chrome.storage.local.set(payload);
        CGP.diag.bump('draft.saved');
        if (result && typeof result.catch === 'function') {
          result.catch(function (e) {
            CGP.diag.error('draft.saveRejected', { message: String(e && e.message) });
            warnSaveFailedOnce();
          });
        }
      } catch (e) {
        CGP.diag.warn('draft.saveFailed');
        warnSaveFailedOnce();
      }
    }

    function removeDraft(key) {
      if (!key || typeof chrome === 'undefined' || !chrome.storage) return;
      try {
        var result = chrome.storage.local.remove(key);
        if (result && typeof result.catch === 'function') {
          result.catch(function (e) { CGP.diag.warn('draft.removeFailed', { message: String(e && e.message) }); });
        }
      } catch (e) { /* ignore */ }
    }

    function inlineNote(textarea, message) {
      // The rich editor's body is in its frame: the note goes under the
      // editor, in this page, where its styles are.
      var frame = frameOf(textarea);
      if (frame) textarea = frame.closest('.tox-tinymce') || frame;
      var parent = textarea.parentElement;
      var note = parent ? parent.querySelector('.cgp-draft-note') : null;
      if (!note) {
        note = document.createElement('div');
        note.className = 'cgp-draft-note';
        textarea.insertAdjacentElement('afterend', note);
      }
      note.textContent = message;
      note.classList.add('cgp-draft-note--on');
      setTimeout(function () { note.classList.remove('cgp-draft-note--on'); }, 4000);
    }

    function restoreDraft(textarea) {
      if (!CGP.settings.values.speedgraderDrafts) return;
      var key = state.key;
      if (!key || typeof chrome === 'undefined' || !chrome.storage) return;
      chrome.storage.local.get(key).then(function (got) {
        // A teacher clicking through students quickly is the ordinary case,
        // not an edge one: this read is async, and by the time it resolves
        // the student (and therefore which key/textarea a draft belongs to)
        // may have moved on again - Canvas can also reuse the same textarea
        // DOM node across students. Applying a stale result here landed one
        // student's saved draft in a DIFFERENT student's comment box, with
        // the "Unsent draft restored" note making it look legitimate.
        if (state.key !== key || state.textarea !== textarea) return;
        var box = got && got[key];
        if (!box || !box.text) return;
        if (editorText(textarea).trim()) return;   // never clobber live typing
        setEditorText(textarea, box.text);
        inlineNote(textarea, 'Unsent draft restored');
        CGP.diag.bump('draft.restored');
      }).catch(function () { /* ignore */ });
    }

    /* Debounced autosave that remembers WHICH draft the text belongs to: the
     * key and the text are both captured at input time. Reading them when
     * the 400ms timer fires instead meant moving to the next student quickly
     * saved A's text under B's key (or deleted B's draft). */
    function scheduleSave(textarea) {
      var key = draftKey();
      if (state.pendingSave && state.pendingSave.key !== key) flushPendingSave();
      if (state.pendingSave) clearTimeout(state.pendingSave.timer);
      var pending = { key: key, text: editorText(textarea) };
      pending.timer = setTimeout(function () {
        if (state.pendingSave !== pending) return;
        state.pendingSave = null;
        saveDraft(pending.text, pending.key);
      }, 400);
      state.pendingSave = pending;
    }

    function flushPendingSave() {
      var pending = state.pendingSave;
      if (!pending) return;
      state.pendingSave = null;
      clearTimeout(pending.timer);
      saveDraft(pending.text, pending.key);
    }

    function isDraftTextarea(el) {
      if (!el || !el.matches) return false;
      if (el === state.textarea || el.matches(TEXTAREA_SELECTORS)) return true;
      // The rich editor's body, in its frame inside the comment panel.
      return !!(frameOf(el) && el === findRichCommentBody());
    }

    function attach(textarea) {
      if (!textarea) return;
      state.textarea = textarea;
      if (textarea.dataset.cgpBound === '1') return;
      textarea.dataset.cgpBound = '1';
      state.key = draftKey();
      restoreDraft(textarea);
      CGP.diag.log('speedgrader.bound', { hasKey: !!state.key });
    }

    /* Delegated, document-level listeners rather than per-textarea ones, so
     * a comment box Canvas replaces at any point in the session (long after
     * the startup poll below has stopped) is covered exactly once, with no
     * duplicate listeners on boxes that were already seen. Snippet Tab is
     * already handled by the document capture listener (bindSnippetCapture). */
    function onDraftInput(e) {
      var t = e.target;
      if (t && t.nodeType !== 1) t = t.parentElement;
      // In the rich editor, input lands on whatever is inside its body.
      if (t && !isDraftTextarea(t)) {
        var inFrame = (t.ownerDocument && t.ownerDocument !== document && t.ownerDocument.body) || (t.closest && t.closest('body'));
        if (inFrame) t = inFrame;
      }
      if (!isDraftTextarea(t)) return;
      attach(t);
      scheduleSave(t);
    }
    function onDraftFocusIn(e) {
      var t = e.target;
      if (t && t.ownerDocument && t.ownerDocument !== document && t.ownerDocument.body) t = t.ownerDocument.body;
      if (!isDraftTextarea(t)) return;
      attach(t);
      state.focus = { textarea: t, key: draftKey() };
    }
    function onDraftFocusOut(e) {
      var f = state.focus;
      var t = e.target;
      if (t && t.ownerDocument && t.ownerDocument !== document && t.ownerDocument.body) t = t.ownerDocument.body;
      if (!f || t !== f.textarea) return;
      state.focus = null;
      flushPendingSave();
      // The student changed while this box had focus: its content may
      // already be the next student's, so it is not saved under the key
      // captured at focus. The flush above already kept what was typed.
      if (!f.key || draftKey() !== f.key) return;
      saveDraft(editorText(f.textarea), f.key);
    }
    function listenOn(doc) {
      doc.addEventListener('input', onDraftInput, true);
      doc.addEventListener('focusin', onDraftFocusIn, true);
      doc.addEventListener('focusout', onDraftFocusOut, true);
    }

    /* Delegated, document-level listeners rather than per-textarea ones, so
     * a comment box Canvas replaces at any point in the session (long after
     * the startup poll below has stopped) is covered exactly once, with no
     * duplicate listeners on boxes that were already seen. Snippet Tab is
     * already handled by the document capture listener (bindSnippetCapture).
     *
     * The rich editor types inside its own frame, whose events never reach
     * this document, and its editor can rewrite that frame's document (which
     * drops listeners): the same listeners go on the frame's document
     * whenever one is found, and again every so often. Adding a listener that
     * is still there does nothing. */
    function bindDraftListeners() {
      listenOn(document);
      var rebind = function () {
        var body = findRichCommentBody();
        if (body) listenOn(body.ownerDocument);
      };
      rebind();
      setInterval(rebind, 1500);
      document.addEventListener('focusin', function () { setTimeout(rebind, 0); }, true);
    }

    /* The outermost elements under the comments panel whose whole normalized
     * text is exactly `target` - one per rendered comment with that text. */
    function commentNodesWithText(host, target) {
      var out = [];
      if (!host || !target) return out;
      var all = host.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        var raw = el.textContent || '';
        if (raw.length < target.length || normalize(raw) !== target) continue;
        var p = el.parentElement;
        if (p && p !== host && normalize(p.textContent) === target) continue;
        out.push(el);
      }
      return out;
    }

    /* Confirmed only by a NEW comment node (not one that existed when Save
     * was clicked) whose text is exactly the pending text, and only while
     * SpeedGrader is still on the student the comment was posted for. A
     * substring match anywhere in the panel used to let an identical earlier
     * comment "confirm" a post Canvas never made, deleting the only copy. */
    function checkConfirmation() {
      var p = state.pendingSubmit;
      if (!p || draftKey() !== p.key) return false;
      var target = normalize(p.text);
      var nodes = commentNodesWithText(document.querySelector(COMMENTS_SELECTORS), target);
      if (nodes.length <= p.seenCount) return false;
      var fresh = nodes.some(function (n) { return !p.seen.has(n); });
      if (!fresh) return false;
      removeDraft(p.key);
      if (state.confirmTimer) clearTimeout(state.confirmTimer);
      state.pendingSubmit = null;
      CGP.diag.bump('comment.confirmed');
      return true;
    }

    function watchSubmit() {
      document.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest(SUBMIT_SELECTORS) : null;
        if (!btn || !state.textarea) return;
        var text = editorText(state.textarea);
        if (!text.trim()) return;
        var key = draftKey() || state.key;
        var existing = commentNodesWithText(document.querySelector(COMMENTS_SELECTORS), normalize(text));
        var seen = new WeakSet();
        existing.forEach(function (n) { seen.add(n); });
        state.pendingSubmit = { text: text, key: key, at: Date.now(), seen: seen, seenCount: existing.length };
        saveDraft(text, key);
        if (state.confirmTimer) clearTimeout(state.confirmTimer);
        state.confirmTimer = setTimeout(function () {
          if (!state.pendingSubmit) return;
          CGP.diag.error('comment.unconfirmed');
          CGP.ui.error('Canvas did not confirm that comment. Your text is saved and will come back here.');
        }, 15000);
      }, true);
    }

    // Re-checked on every poll tick (see the setInterval below) rather than
    // attached once: this used to grab whichever #comments-shaped container
    // existed the FIRST time any textarea was found, and never looked again.
    // If Canvas replaces that whole panel element (rather than mutating it
    // in place) when switching submissions - plausible for a per-submission
    // feed - the observer went on watching a now-detached node forever.
    // Every later confirmation was then missed: removeDraft() never ran, so
    // an already-posted comment's local draft lingered and could be offered
    // back as "unsent" and resubmitted as a duplicate. Cheap to re-check
    // (one querySelector) and a no-op whenever the container has not changed.
    function watchConfirmation() {
      var container = document.querySelector(COMMENTS_SELECTORS) || document.body;
      if (state.confirmContainer === container && state.confirmObserver) return;
      if (state.confirmObserver) state.confirmObserver.disconnect();
      state.confirmContainer = container;
      state.confirmObserver = new MutationObserver(function () {
        if (state.pendingSubmit) checkConfirmation();
      });
      state.confirmObserver.observe(container, { childList: true, subtree: true, characterData: true });
    }

    function onStudentChange() {
      // Deliberately NOT "if (state.textarea) saveDraft(state.textarea.value)"
      // here any more. This runs 250ms after the hash already changed, with
      // no guarantee Canvas has not already repopulated this same reused
      // textarea node for the NEW student by then - reading its value now
      // could be the new student's content, saved under the OLD student's
      // key (still in state.key at this point), silently overwriting or
      // deleting the old student's real draft. The focusout listener already
      // saves the outgoing textarea's value at the correct moment (navigating
      // away blurs it first), and any debounced input save still pending was
      // flushed, under its own captured key, synchronously on hashchange.
      state.key = draftKey();
      var textarea = findCommentEditor();
      if (textarea) {
        var fresh = textarea.dataset.cgpBound !== '1';
        attach(textarea);   // a replacement box restores inside attach()
        if (!fresh && !editorText(textarea).trim()) restoreDraft(textarea);
      }
      // Also re-checked here, not just from the polling loop below: that
      // loop stops itself after 60 seconds (it exists only to catch
      // SpeedGrader's own async initial load), while a real grading session
      // routinely runs for many minutes and switches students - via this
      // same hashchange - well past that window. Confined to the poll
      // alone, a comments panel Canvas replaces wholesale after the first
      // minute would never be re-attached to again for the rest of the
      // session: the exact stale-observer bug this was fixing, just
      // delayed instead of prevented.
      watchConfirmation();
    }

    window.addEventListener('hashchange', function () {
      // Synchronously, before anything can repopulate the box for the next
      // student: a pending debounced save goes out under the OLD key it
      // captured, never late under the new one.
      flushPendingSave();
      setTimeout(onStudentChange, 250);
    });

    /* Keep "Submit Comment" in reach.
     *
     * SpeedGrader's comment editor is a tall box, and the Submit Comment
     * button sits below it, so every comment meant scrolling the panel down
     * to find it. The button's row is pinned to the bottom edge of whatever
     * scrolls (position: sticky; see speedgrader.css) - it stays where Canvas
     * put it when the panel is long enough to show it, and rides along at the
     * bottom of the visible area when it is not.
     *
     * Sticky is bounded by the element's PARENT, so the row that gets the
     * class has to be a direct child of a block that also holds the editor;
     * stickyTarget finds exactly that. Canvas re-renders this panel on every
     * student change, hence the observer instead of a one-off lookup. */
    var cachedSubmit = null;
    var lastTextScan = 0;
    function findSubmitButton() {
      if (cachedSubmit && cachedSubmit.isConnected) return cachedSubmit;
      cachedSubmit = document.querySelector(SUBMIT_SELECTORS);
      if (cachedSubmit) return cachedSubmit;
      // The text scan walks every button on the page: not on every mutation.
      var now = Date.now();
      if (now - lastTextScan < 2000) return null;
      lastTextScan = now;
      var buttons = document.querySelectorAll('button');
      for (var i = 0; i < buttons.length; i++) {
        if (buttons[i].closest && buttons[i].closest('[data-cgp-sg-own]')) continue;   // our footer's stand-in
        if (/^\s*submit comment\s*$/i.test(buttons[i].textContent || '')) { cachedSubmit = buttons[i]; return cachedSubmit; }
      }
      return null;
    }

    function unpinAll(except) {
      var pinned = document.querySelectorAll('.cgp-sticky-submit');
      for (var i = 0; i < pinned.length; i++) if (pinned[i] !== except) pinned[i].classList.remove('cgp-sticky-submit');
    }

    function pinSubmitButton() {
      if (!CGP.settings.values.speedgraderStickySubmit) {
        unpinAll(null);
        return;
      }
      var btn = findSubmitButton();
      if (!btn) return;
      var editor = document.querySelector(TEXTAREA_SELECTORS) ||
        document.querySelector('iframe[id*="comment" i], .tox-tinymce, [class*="rce" i]') ||
        findTextareaFallback();
      var target = CGP.speedgraderUi.stickyTarget(btn, editor);
      if (!target) return;
      unpinAll(target);
      if (!target.classList.contains('cgp-sticky-submit')) {
        target.classList.add('cgp-sticky-submit');
        CGP.diag.bump('speedgrader.submitPinned');
      }
    }

    function watchSubmitButton() {
      var timer = null;
      var observer = new MutationObserver(function () {
        if (timer) return;
        timer = setTimeout(function () { timer = null; pinSubmitButton(); }, 300);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      pinSubmitButton();
    }

    // The comment box laid out like the Grade Detail Tray's (comment-layout.js).
    if (CGP.SpeedGraderCommentLayout) {
      try { new CGP.SpeedGraderCommentLayout({ settings: CGP.settings }).start(); } catch (e) {
        CGP.diag.error('speedgraderLayout.startFailed', { message: String(e && e.message) });
      }
    }
    // The sidebar as cards (sidebar-layout.js), on the same setting.
    if (CGP.SpeedGraderSidebarLayout) {
      try { new CGP.SpeedGraderSidebarLayout({ settings: CGP.settings }).start(); } catch (e) {
        CGP.diag.error('speedgraderSidebar.startFailed', { message: String(e && e.message) });
      }
    }
    // Document-level and bound once, so neither needs the poll below.
    bindDraftListeners();
    watchSubmit();
    watchSubmitButton();
    // SpeedGrader's saves reach an open gradebook, and the gradebook's reach
    // this SpeedGrader, without a reload (live-sync.js).
    var follower = null;
    if (courseId && CGP.LiveSync && CGP.LiveSpeedGraderFollower) {
      follower = new CGP.LiveSpeedGraderFollower({
        liveSync: new CGP.LiveSync({ courseId: courseId, settings: CGP.settings })
      });
      follower.start();
    }
    // The options page can flip this while a SpeedGrader tab sits idle: apply (or
    // lift) the pin straight away instead of waiting for Canvas to mutate the page.
    if (CGP.settings && typeof CGP.settings.onChange === 'function') CGP.settings.onChange(pinSubmitButton);

    var startedAt = Date.now();
    var poll = setInterval(function () {
      var textarea = findCommentEditor();
      if (textarea) {
        if (isRich(textarea) && !state.notedRich) { state.notedRich = true; CGP.diag.set('speedgrader.commentBox', 'rich'); }
        attach(textarea);
        // watchConfirmation is cheap and re-checks/re-attaches to whatever
        // the CURRENT comments container is on every tick - see its own
        // comment for why that must not be a one-time thing.
        watchConfirmation();
      } else if (!state.sampledMiss && Date.now() - startedAt > 15000) {
        // Only after SpeedGrader has had time to draw its comment box.
        state.sampledMiss = true;
        var all = Array.prototype.map.call(document.querySelectorAll('textarea'), function (t) {
          return { id: t.id || null, name: t.getAttribute('name'), className: t.className || null };
        });
        CGP.diag.log('speedgrader.commentBoxNotFound', { visibleTextareas: all.length, samples: all.slice(0, 5) });
      }
    }, 700);
    setTimeout(function () { clearInterval(poll); }, 60000);
    void settings;
    // For tests: a handle on the live state and the confirmation check.
    return { state: state, checkConfirmation: checkConfirmation, flushPendingSave: flushPendingSave, follower: follower };
  }

  CGP.startSpeedGrader = startSpeedGrader;
})();
