/* Gradebook+ - Canvas REST client.
 *
 * Uses the instructor's existing authenticated Canvas session:
 *   - same-origin fetch with credentials, so no API token is ever requested
 *   - X-CSRF-Token taken from Canvas's own _csrf_token cookie for writes
 *   - hard refusal of any non same-origin URL, so no data can leave Canvas
 * Every request is funnelled through a bounded pool with retry/backoff. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.CanvasApi) return;
  var util = CGP.util;

  function CanvasApiError(message, info) {
    var e = Error.call(this, message);
    this.name = 'CanvasApiError';
    this.message = message;
    this.stack = e.stack;
    Object.assign(this, info || {});
  }
  CanvasApiError.prototype = Object.create(Error.prototype);
  CanvasApiError.prototype.constructor = CanvasApiError;

  function parseBody(text) {
    if (!text) return null;
    var body = text.replace(/^while\(1\);\s*/, '');
    try { return JSON.parse(body); } catch (e) { return null; }
  }

  /* A 2xx answer to a write is only evidence of what Canvas did when its
   * body is the record that write was about. Canvas (or something in front
   * of it) can answer 200 with something else entirely: its sign-in page
   * after the session lapsed, a maintenance page, an empty body. Reading
   * any of those as success is how a grade that never saved got reported
   * as saved. */
  /* Was this answer Canvas's sign-in page? Only on real evidence: the
   * request ended up at /login, or the page's title or a form posting to
   * /login says so. A page that merely mentions "log in" (a maintenance
   * page's nav link) is unreadable, not a sign-in page. */
  function looksLikeSignIn(r) {
    var url = String((r && r.url) || '');
    if (/\/login(?:[\/?#]|$)/i.test(url)) return true;
    var page = String((r && r.html && r.snippet) || '');
    return /<title[^>]*>[^<]*(log\s?in|sign\s?in)/i.test(page) || /<form[^>]+action=["'][^"']*\/login/i.test(page);
  }

  /* The error every write operation raises when Canvas answered, but not
   * with something that says what happened. `unconfirmed` is the flag the
   * callers act on: the write may or may not have reached Canvas, so the
   * record has to be re-read before anything is said about it. Deliberately
   * no `status`: a 200 here is not a refusal, and messages built from the
   * status would call it one. */
  function unusableAnswer(r, what) {
    var signIn = looksLikeSignIn(r);
    return new CanvasApiError('Canvas\u2019s answer to ' + what + ' couldn\u2019t be read, so it couldn\u2019t be confirmed.', {
      unconfirmed: true, malformed: true, signIn: signIn,
      httpStatus: r && r.status, path: r && r.path, method: r && r.method,
      contentType: (r && r.contentType) || null
    });
  }

  function nextLink(linkHeader) {
    if (!linkHeader) return null;
    var parts = String(linkHeader).split(',');
    for (var i = 0; i < parts.length; i++) {
      var m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(parts[i]);
      if (m) return m[1];
    }
    return null;
  }

  /* Retry-After, in ms, when Canvas sent one (seconds or an HTTP date). */
  function retryAfterMs(headers) {
    var raw = headers && typeof headers.get === 'function' ? headers.get('Retry-After') : null;
    if (!raw) return null;
    var secs = Number(raw);
    if (isFinite(secs)) return Math.max(0, secs * 1000);
    var at = Date.parse(raw);
    return isFinite(at) ? Math.max(0, at - Date.now()) : null;
  }

  // The longest Retry-After a request will wait out before retrying.
  var MAX_RETRY_AFTER_MS = 30000;

  /* Canvas throttles with 429, and on many instances with a 403 whose body
   * reads "Rate Limit Exceeded". Any other 403 is a real refusal and must
   * not be retried. */
  function isThrottled(err) {
    if (!err) return false;
    if (err.status === 429) return true;
    return err.status === 403 && /rate limit/i.test(String(err.snippet || '') + ' ' + String(err.canvasMessage || ''));
  }

  function CanvasApi(opts) {
    opts = opts || {};
    this.origin = opts.origin || (typeof location !== 'undefined' ? location.origin : '');
    this.fetchImpl = opts.fetch || (typeof fetch === 'function' ? function () { return fetch.apply(null, arguments); } : null);
    // Clients on the page's own fetch share per-page answers (currentUser);
    // a client handed its own fetch (tests, a relay) keeps to itself.
    this._sharePageCache = !opts.fetch;
    // Bulk boot work (assignments + enrollments together, then several
    // 8-assignment submission batches while prefetching) is several
    // independent request chains that all want to run at once; a pool this
    // narrow serialized them more than Canvas itself needs, which is exactly
    // the kind of thing that reads as "slow to load" without any single
    // request actually being slow. 429s and 5xxs already retry with backoff
    // (see request() below), so a modest increase costs nothing on a course
    // that never gets throttled and only means slightly more patience on one
    // that does.
    // Two extra slots for high-priority reads (the student overview the
    // teacher just opened), so they never queue behind background warming.
    this.gate = util.pool(opts.concurrency || 6, { reserve: 2 });
    this._defaults = null;
  }

  /* The same client, with request defaults for everything sent through it:
   *   priority: 'high' | 'low'  - place in the shared queue (see util.pool)
   *   timeoutMs                 - give up on one attempt when Canvas hasn't
   *                               started answering after this long (a
   *                               stalled connection), then retry as for a
   *                               network error
   *   parallel                  - read numbered pages of a list at once
   * It shares the queue, so priorities are honoured across both. */
  CanvasApi.prototype.withDefaults = function (defs) {
    var view = Object.create(this);
    view._defaults = Object.assign({}, this._defaults || {}, defs || {});
    return view;
  };

  CanvasApi.prototype.csrfToken = function () {
    return util.cookie('_csrf_token');
  };

  CanvasApi.prototype.url = function (path, params) {
    var u = /^https?:/i.test(path) ? new URL(path) : new URL(String(this.origin).replace(/\/$/, '') + path);
    if (u.origin !== this.origin) {
      throw new CanvasApiError('Refusing non same-origin Canvas request', { path: String(path) });
    }
    if (params) {
      Object.keys(params).forEach(function (k) {
        var v = params[k];
        if (v === undefined || v === null) return;
        if (Array.isArray(v)) v.forEach(function (x) { u.searchParams.append(k, String(x)); });
        else u.searchParams.set(k, String(v));
      });
    }
    return u;
  };

  CanvasApi.prototype.request = function (path, opts) {
    var self = this;
    opts = Object.assign({}, this._defaults || {}, opts || {});
    var method = (opts.method || 'GET').toUpperCase();
    // Reads wait as long as the caller allows (opts.timeoutMs, else forever).
    // Writes always have a limit (WRITE_TIMEOUT_MS unless the caller gives
    // one; 0 turns it off): a save stalled on a dropped connection would
    // otherwise hold its slot in the writer's pool, and every later save to
    // the same cell, indefinitely. A write that times out is a network
    // failure like any other - never re-sent when not idempotent, and a
    // submission write is then settled by reading the record back
    // (writer.js settleUnconfirmed).
    var isWrite = method !== 'GET' && method !== 'HEAD';
    var timeoutMs = isWrite
      ? (opts.timeoutMs === 0 ? 0 : (opts.timeoutMs > 0 ? opts.timeoutMs : CanvasApi.WRITE_TIMEOUT_MS))
      : (opts.timeoutMs > 0 ? opts.timeoutMs : 0);
    // Once Canvas has answered, the body gets longer: a large list arriving
    // steadily over a slow connection is not a stall.
    var bodyTimeoutMs = timeoutMs ? (opts.bodyTimeoutMs > 0 ? opts.bodyTimeoutMs : Math.max(60000, timeoutMs * 3)) : 0;
    var u = this.url(path, opts.params);
    var headers = {
      'Accept': 'application/json+canvas-string-ids, application/json',
      'X-Requested-With': 'XMLHttpRequest'
    };
    var body;
    if (opts.json) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      var sp = new URLSearchParams();
      Object.keys(opts.form).forEach(function (k) {
        var v = opts.form[k];
        if (v === undefined || v === null) return;
        sp.append(k, String(v));
      });
      body = sp.toString();
    }
    if (isWrite) {
      var token = this.csrfToken();
      if (token) headers['X-CSRF-Token'] = token;
      else CGP.diag.warn('csrf.missing', { method: method, path: u.pathname });
    }

    var maxRetries = opts.retries === undefined ? 2 : opts.retries;

    function attempt(n) {
      return self.gate(function () {
        if (!self.fetchImpl) return Promise.reject(new CanvasApiError('fetch unavailable', { path: u.pathname }));
        // When this attempt actually went out (after any wait for the pool
        // or a retry's backoff), for reading Canvas's clock off its Date.
        var sentAt = Date.now();
        // A read that stalls (a dropped connection that never errors) is
        // abandoned and retried like any network failure: after timeoutMs
        // with no answer at all, or bodyTimeoutMs once the answer started.
        var ctl = timeoutMs && typeof AbortController === 'function' ? new AbortController() : null;
        var timer = ctl ? setTimeout(function () { ctl.abort(); }, timeoutMs) : null;
        var init = {
          method: method, headers: headers, body: body,
          credentials: 'same-origin', redirect: 'follow', cache: 'no-store'
        };
        if (ctl) init.signal = ctl.signal;
        var clear = function () { if (timer) { clearTimeout(timer); timer = null; } };
        return self.fetchImpl(u.toString(), init).then(function (res) {
          if (timer) {
            clearTimeout(timer);
            timer = setTimeout(function () { ctl.abort(); }, bodyTimeoutMs);
          }
          return res.text().then(function (text) {
            if (!res.ok) {
              // Canvas answers 401 both for "not logged in" (status
              // "unauthenticated") and for "logged in, but not allowed to do
              // that" (status "unauthorized": a closed grading period, a
              // concluded course, a role without grading rights). Keeping
              // what the body said lets the message tell those apart.
              var errBody = parseBody(text) || {};
              var firstError = Array.isArray(errBody.errors) && errBody.errors[0] ? errBody.errors[0] : null;
              throw new CanvasApiError('Canvas ' + res.status + ' on ' + method + ' ' + u.pathname, {
                status: res.status, path: u.pathname, method: method,
                canvasStatus: typeof errBody.status === 'string' ? errBody.status : null,
                canvasMessage: (firstError && firstError.message) || (typeof errBody.message === 'string' ? errBody.message : null),
                retryAfterMs: retryAfterMs(res.headers),
                snippet: String(text || '').slice(0, 160)
              });
            }
            CGP.diag.bump('api.requests');
            var contentType = res.headers.get('Content-Type') || res.headers.get('content-type') || '';
            var trimmed = String(text || '').replace(/^\s+/, '');
            return { data: parseBody(text), link: res.headers.get('Link') || res.headers.get('link'),
              date: res.headers.get('Date') || res.headers.get('date') || null, sentAt: sentAt,
              // What a write operation needs to tell "Canvas answered with
              // the record" from "Canvas answered with a page" (see
              // unusableAnswer). Only the start of the body is kept: enough
              // to reach a sign-in page's <title> past its <head> markup.
              status: res.status, method: method, path: u.pathname,
              url: res.url || '', redirected: !!res.redirected, contentType: contentType,
              html: /text\/html/i.test(contentType) || /^</.test(trimmed),
              snippet: trimmed.slice(0, 2000) };
          });
        }).then(function (r) { clear(); return r; }, function (e) {
          clear();
          if (e instanceof CanvasApiError) throw e;
          var timedOut = !!(ctl && ctl.signal.aborted);
          throw new CanvasApiError((timedOut ? 'Timed out on ' : 'Network error on ') + method + ' ' + u.pathname, {
            path: u.pathname, method: method, network: true, timedOut: timedOut, message: String(e && e.message)
          });
        });
      }, { priority: opts.priority }).catch(function (err) {
        // A throttled request was refused before Canvas acted on it, so it is
        // always safe to send again. A network failure or a 5xx is not: the
        // write may already have been applied before the response was lost,
        // which for a non-idempotent request (a new comment) means a second
        // copy. Those are only retried for requests that are safe to repeat.
        var throttled = isThrottled(err);
        var transient = err.network === true || (err.status >= 500 && err.status < 600);
        // A write that timed out may simply be slow and still land: it is
        // never sent again, whatever the request says about idempotence.
        var retriable = throttled || (transient && opts.idempotent !== false && !(isWrite && err.timedOut));
        // Canvas's own Retry-After is honoured in full, up to a limit a
        // teacher can sensibly be kept waiting on. Asked to wait longer, the
        // request is not retried early (it would only be throttled again);
        // it fails at once, and the message says how long to wait.
        var tooLong = throttled && err.retryAfterMs > MAX_RETRY_AFTER_MS;
        if (n < maxRetries && retriable && !tooLong) {
          CGP.diag.bump('api.retries');
          var backoff = 400 * Math.pow(2, n);
          if (throttled) backoff = Math.max(backoff, err.retryAfterMs || 0, 1000 * (n + 1));
          return util.sleep(backoff).then(function () { return attempt(n + 1); });
        }
        CGP.diag.error('api.failed', {
          method: err.method || method, path: err.path || u.pathname,
          status: err.status === undefined ? null : err.status, attempts: n + 1
        });
        throw err;
      });
    }
    return attempt(0);
  };

  CanvasApi.prototype.get = function (path, params) {
    return this.request(path, { params: params }).then(function (r) { return r.data; });
  };

  CanvasApi.prototype.getAll = function (path, params, opts) {
    var self = this;
    opts = Object.assign({}, opts || {});
    var parallel = opts.parallel !== undefined ? opts.parallel : !!(this._defaults && this._defaults.parallel);
    var maxPages = opts.maxPages || 40;
    var merged = Object.assign({ per_page: 100 }, params || {});
    var out = [];

    function add(r) {
      if (Array.isArray(r.data)) out = out.concat(r.data);
      else if (r.data) out.push(r.data);
    }
    function truncated() {
      CGP.diag.warn('api.pagination.truncated', { path: String(path), pages: maxPages });
      // Callers that would otherwise treat a partial list as the whole
      // truth (a column marked loaded, a roster) can check this.
      out.truncated = true;
    }
    function step(target, page) {
      return self.request(target, {}).then(function (r) {
        add(r);
        var next = nextLink(r.link);
        if (next && page + 1 < maxPages) {
          // Numbered pages (page=2 ... page=N, with a "last" link) can all be
          // read at once instead of one after another. Bookmark pagination
          // (page=bookmark:...) has no "last" and is read in order.
          var rest = page === 0 && parallel ? numberedPages(next, lastLink(r.link)) : null;
          if (rest) {
            var want = rest.slice(0, maxPages - 1);
            // A few pages at a time, not all of them: one long list must not
            // fill the shared queue (or set off Canvas's rate limiting).
            var pageGate = util.pool(PARALLEL_PAGES);
            return Promise.all(want.map(function (url) {
              return pageGate(function () { return self.request(url, {}); });
            })).then(function (rs) {
              rs.forEach(add);
              if (rest.length > want.length) truncated();
              return out;
            });
          }
          return step(next, page + 1);
        }
        if (next) truncated();
        return out;
      });
    }
    return step(this.url(path, merged).toString(), 0);
  };

  // How many pages of one list are read at once (see getAll's parallel).
  var PARALLEL_PAGES = 4;

  function lastLink(header) {
    var m = /<([^>]+)>;\s*rel="last"/.exec(String(header || ''));
    return m ? m[1] : null;
  }

  /* Every page URL from `next` to `last`, when both are plain page numbers
   * of the same list; otherwise null (read the list in order instead). */
  function numberedPages(next, last) {
    if (!next || !last) return null;
    var n, l;
    try { n = new URL(next); l = new URL(last); } catch (e) { return null; }
    var a = Number(n.searchParams.get('page')), b = Number(l.searchParams.get('page'));
    if (!(a >= 2) || !(b >= a) || Math.floor(a) !== a || Math.floor(b) !== b || b - a > 200) return null;
    var out = [];
    for (var p = a; p <= b; p++) {
      var u = new URL(next);
      u.searchParams.set('page', String(p));
      out.push(u.toString());
    }
    return out;
  }

  /* ------------------------------------------------------------- endpoints */

  /* Who is signed in cannot change during a page's life, and several parts
   * of the page ask as it opens (the gradebook model, Switch course, the
   * settings copy in Canvas): one read answers them all. A failed read is
   * forgotten, so the next caller tries again. */
  var pageUser = Object.create(null);
  CanvasApi.prototype.currentUser = function () {
    if (!this._sharePageCache) return this._readCurrentUser();
    var key = this.origin;
    if (!pageUser[key]) {
      pageUser[key] = this._readCurrentUser().catch(function (e) { delete pageUser[key]; throw e; });
    }
    return pageUser[key];
  };

  CanvasApi.prototype._readCurrentUser = function () {
    return this.get('/api/v1/users/self').then(function (u) {
      if (!u || u.id === undefined) return null;
      return {
        id: String(u.id),
        name: u.name || '',
        shortName: u.short_name || '',
        sortableName: u.sortable_name || ''
      };
    });
  };

  CanvasApi.prototype.currentUserId = function () {
    return this.currentUser().then(function (u) { return u ? u.id : null; });
  };

  CanvasApi.prototype.assignments = function (courseId) {
    return this.getAll('/api/v1/courses/' + courseId + '/assignments', { order_by: 'position' }, { maxPages: 20 });
  };

  /* gradingPeriodId - scopes the returned grades (current_score,
   * computed_current_score, ...) to one grading period, exactly the way
   * Canvas's own gradebook does when a grading-period filter is active -
   * see model.js's grading-period tracking for why this matters: without it,
   * this Total disagrees with Canvas's own whenever the gradebook is filtered
   * to anything but the whole course. Omitted (null/undefined) means the
   * whole course, same as leaving the parameter off entirely. */
  CanvasApi.prototype.studentEnrollments = function (courseId, gradingPeriodId) {
    return this.getAll('/api/v1/courses/' + courseId + '/enrollments', {
      'type[]': ['StudentEnrollment'],
      'state[]': ['active', 'invited'],
      grading_period_id: (gradingPeriodId === undefined || gradingPeriodId === null) ? undefined : String(gradingPeriodId)
    }, { maxPages: 100 });
  };

  CanvasApi.prototype.enrollmentForUser = function (courseId, userId, gradingPeriodId) {
    return this.getAll('/api/v1/courses/' + courseId + '/enrollments', {
      user_id: String(userId),
      'type[]': ['StudentEnrollment'],
      'state[]': ['active', 'invited'],
      grading_period_id: (gradingPeriodId === undefined || gradingPeriodId === null) ? undefined : String(gradingPeriodId)
    }, { maxPages: 2 }).then(function (list) { return (list && list[0]) || null; });
  };

  /* One request covers many assignments x every student, with comments -
   * unless opts.includeComments is explicitly false, for a caller that only
   * needs grades and posted-state (a Post button's own before/after column
   * re-reads, most of all: comments play no part in what it decides or
   * reports, and asking Canvas to also serialize every comment on every
   * submission, every time, on a column that can run to hundreds of students,
   * is pure added weight on the one action this extension most needs to feel
   * instant). Omitting it here never loses cached comments already held for
   * this column - applySubmission falls back to whatever it already has
   * whenever a response carries no submission_comments field at all - it just
   * skips re-fetching them for a read that was never going to use them. */
  CanvasApi.prototype.submissionsForAssignments = function (courseId, assignmentIds, opts) {
    opts = opts || {};
    var params = {
      'student_ids[]': ['all'],
      'assignment_ids[]': (assignmentIds || []).map(String),
      grouped: false
    };
    var include = [];
    if (opts.includeComments !== false) include.push('submission_comments');
    // Only reads whose submissions go on to Canvas's own store need it.
    if (opts.visibility) include.push('visibility');
    if (include.length) params['include[]'] = include;
    return this.getAll('/api/v1/courses/' + courseId + '/students/submissions', params,
      { maxPages: opts.maxPages || 60 });
  };

  /* Assignment-specific fallback. Canvas's Gradebook itself preloads visible
   * submission comments per assignment; this endpoint mirrors that data source
   * and is used to verify comment presence for the columns currently on screen. */
  CanvasApi.prototype.submissionsForAssignment = function (courseId, assignmentId, opts) {
    opts = opts || {};
    return this.getAll('/api/v1/courses/' + courseId + '/assignments/' + assignmentId + '/submissions', {
      'include[]': ['submission_comments']
    }, { maxPages: opts.maxPages || 100 });
  };

  /* include[]=visibility rides on every single-submission read and write:
   * the answer may be handed to Canvas's own gradebook store (see
   * gradebook/canvas-store.js), and Canvas treats a submission that arrives
   * there without assignment_visible as one the student is no longer
   * assigned. Canvas's own gradebook asks for it on its writes for the same
   * reason. */
  CanvasApi.prototype.submission = function (courseId, assignmentId, userId) {
    return this.request('/api/v1/courses/' + courseId + '/assignments/' + assignmentId + '/submissions/' + userId,
      { params: { 'include[]': ['submission_comments', 'visibility'] } }).then(function (r) {
      // A read is what settles an unconfirmed write (see writer.js), so a
      // sign-in page here must fail rather than read as "no submission".
      if (!isSubmissionFor(r.data, assignmentId, userId)) throw unusableAnswer(r, 'this read');
      return r.data;
    });
  };

  /* Is this body the submission record for this one cell? */
  function isSubmissionFor(data, assignmentId, userId) {
    return !!(data && typeof data === 'object' && !Array.isArray(data) &&
      data.assignment_id !== undefined && data.assignment_id !== null &&
      data.user_id !== undefined && data.user_id !== null &&
      String(data.assignment_id) === String(assignmentId) && String(data.user_id) === String(userId));
  }

  /* "submission[late_policy_status]" -> { submission: { late_policy_status } }.
   * A form body cannot say null - it drops the key, or sends "" which Canvas
   * refuses - and null is how a status is handed back to Canvas's own
   * automatic rules, so a form holding one is sent as JSON instead. */
  function formToJson(form) {
    var out = {};
    Object.keys(form || {}).forEach(function (k) {
      var v = form[k];
      if (v === undefined) return;
      var m = /^([^\[\]]+)\[([^\[\]]+)\]$/.exec(k);
      if (m) (out[m[1]] = out[m[1]] || {})[m[2]] = v;
      else out[k] = v;
    });
    return out;
  }

  function holdsNull(form) {
    return Object.keys(form || {}).some(function (k) { return form[k] === null; });
  }

  /* One grade, status or comment write.
   *
   * Sent once. Only a request Canvas throttled - refused before acting on
   * it - is sent again. A lost response or a 5xx is NOT resent: the write
   * may already have been applied, and the writer re-reads the submission
   * to find out instead (see writer.js settleUnconfirmed), which answers
   * the same question without a second write.
   *
   * Resolves only with the submission record for this exact cell. Any other
   * 2xx answer - Canvas's sign-in page, an empty body, someone else's
   * submission - rejects with err.unconfirmed (see unusableAnswer). */
  CanvasApi.prototype.updateSubmission = function (courseId, assignmentId, userId, form) {
    var req = {
      method: 'PUT',
      params: { 'include[]': ['submission_comments', 'visibility'] },
      retries: 1,
      idempotent: false
    };
    if (holdsNull(form)) req.json = formToJson(form); else req.form = form;
    return this.request('/api/v1/courses/' + courseId + '/assignments/' + assignmentId + '/submissions/' + userId, req)
      .then(function (r) {
        if (!isSubmissionFor(r.data, assignmentId, userId)) {
          var err = unusableAnswer(r, 'this change');
          CGP.diag.error('api.writeAnswerUnusable', { path: r.path, status: r.status, html: !!r.html, signIn: err.signIn });
          throw err;
        }
        return r.data;
      });
  };

  CanvasApi.prototype.addComment = function (courseId, assignmentId, userId, text) {
    return this.updateSubmission(courseId, assignmentId, userId, { 'comment[text_comment]': text });
  };

  /* Delete one submission comment. Canvas only lets a comment's own author
   * remove it, and a 404 means it is already gone (the caller treats that as
   * done). Not retried on a lost connection: the first attempt may have
   * succeeded, and the second would then report a misleading 404. */
  CanvasApi.prototype.deleteComment = function (courseId, assignmentId, userId, commentId) {
    return this.request('/api/v1/courses/' + courseId + '/assignments/' + assignmentId +
      '/submissions/' + userId + '/comments/' + encodeURIComponent(String(commentId)), {
      method: 'DELETE',
      retries: 1,
      idempotent: false
    }).then(function (r) { return r.data; });
  };

  /* Delete an assignment (Canvas's own Delete on the assignment's page).
   * Canvas keeps it, its submissions and grades, as deleted: it can be
   * restored (restoreAssignment, or the course's Restore Deleted Items
   * page). A quiz's or graded discussion's assignment takes its quiz or
   * discussion with it. Sent once: a lost answer may hide a delete that
   * went through, and a second one would then report a misleading 404. */
  CanvasApi.prototype.deleteAssignment = function (courseId, assignmentId) {
    return this.request('/api/v1/courses/' + courseId + '/assignments/' + encodeURIComponent(String(assignmentId)), {
      method: 'DELETE',
      retries: 0,
      idempotent: false
    }).then(function (r) { return r.data; });
  };

  /* Bring a deleted assignment back: the request Canvas's Restore Deleted
   * Items page sends (there is no REST verb for it). Restoring twice changes
   * nothing. Whether it worked is read back (assignmentExists), never taken
   * from this answer: the page's route may answer with a page. */
  CanvasApi.prototype.restoreAssignment = function (courseId, assignmentId) {
    return this.request('/courses/' + courseId + '/undelete/assignment_' + encodeURIComponent(String(assignmentId)), {
      method: 'POST',
      retries: 0
    }).then(function (r) { return r.data; });
  };

  /* The assignment, if it is there (not deleted), else null: Canvas
   * answers 404 for a deleted one. */
  CanvasApi.prototype.assignmentExists = function (courseId, assignmentId) {
    return this.request('/api/v1/courses/' + courseId + '/assignments/' + encodeURIComponent(String(assignmentId)))
      .then(function (r) { return r.data && r.data.id !== undefined && r.data.workflow_state !== 'deleted' ? r.data : null; }, function (err) {
        if (err && err.status === 404) return null;
        throw err;
      });
  };

  /* ------------------------------------------------------- posting grades */

  /* Canvas's GraphQL endpoint, same session and same CSRF token as the REST
   * calls above. Only used for the one thing Canvas's REST API has no verb
   * for: posting (unhiding) an assignment's grades. GraphQL answers 200 with
   * an "errors" array rather than an HTTP error, so that is checked here
   * instead of being left to look like success. */
  CanvasApi.prototype.graphql = function (query, variables, opts) {
    opts = opts || {};
    return this.request('/api/graphql', {
      method: 'POST',
      json: { query: query, variables: variables || {} },
      retries: 1,
      idempotent: opts.idempotent
    }).then(function (r) {
      // Not JSON at all (a sign-in page, an empty body): a mutation's caller
      // must not read that as "no data, so it worked".
      if (!r.data || typeof r.data !== 'object' || Array.isArray(r.data)) {
        if (opts.mutation) throw unusableAnswer(r, 'this request');
        return null;
      }
      var data = r.data;
      if (data.errors && data.errors.length) {
        var first = data.errors[0] || {};
        throw new CanvasApiError('Canvas GraphQL: ' + (first.message || 'request rejected'), {
          graphql: true, message: first.message || null
        });
      }
      return data.data || null;
    });
  };

  var POST_GRADES_MUTATION =
    'mutation PostAssignmentGrades($assignmentId: ID!, $gradedOnly: Boolean) {' +
    '  postAssignmentGrades(input: {assignmentId: $assignmentId, gradedOnly: $gradedOnly}) {' +
    '    progress { _id state }' +
    '    errors { attribute message }' +
    '  }' +
    '}';

  /* Post every grade in one assignment column to the students.
   *
   * This is Canvas's own "Post grades" action, reached the same way Canvas's
   * own Gradebook reaches it. It returns a Progress job id: Canvas posts the
   * submissions in the background, so the caller has to wait for that job
   * before the new posted_at timestamps can be read back.
   *
   * gradedOnly (default true) is the same choice Canvas's own tray offers:
   * post the grades that exist, and leave ungraded submissions hidden rather
   * than showing students an empty grade they were not waiting for.
   */
  /*
   * Resolves with the Progress ({_id, state}) Canvas started, or with null
   * when Canvas answered with the mutation's payload but no job (posting
   * done synchronously). Rejects:
   *   - with Canvas's own reason when it refused (top-level GraphQL errors,
   *     or the payload's errors list): nothing was posted;
   *   - with err.unconfirmed when the answer is not the mutation's payload
   *     at all (a sign-in page, data:null, a progress with no id): the
   *     mutation may have run, so the caller re-reads the column.
   * Sent once: a lost response is not resent (the column is re-read
   * instead); only a throttled request, refused before Canvas acted, is. */
  CanvasApi.prototype.postAssignmentGrades = function (assignmentId, opts) {
    opts = opts || {};
    return this.graphql(POST_GRADES_MUTATION, {
      assignmentId: String(assignmentId),
      gradedOnly: opts.gradedOnly === undefined ? true : !!opts.gradedOnly
    }, { mutation: true, idempotent: false }).then(function (data) {
      var payload = data && typeof data === 'object' ? data.postAssignmentGrades : undefined;
      if (!payload || typeof payload !== 'object') {
        throw unusableAnswer({ path: '/api/graphql', method: 'POST', status: 200 }, 'posting');
      }
      if (payload.errors && payload.errors.length) {
        throw new CanvasApiError('Canvas refused to post these grades: ' +
          (payload.errors[0].message || 'unknown reason'), { message: payload.errors[0].message || null, refused: true });
      }
      var progress = payload.progress;
      if (progress === null || progress === undefined) return null;
      if (typeof progress !== 'object' || progress._id === undefined || progress._id === null || progress._id === '') {
        throw unusableAnswer({ path: '/api/graphql', method: 'POST', status: 200 }, 'posting');
      }
      return progress;
    });
  };

  CanvasApi.prototype.progress = function (progressId) {
    return this.get('/api/v1/progress/' + encodeURIComponent(String(progressId)));
  };

  /* Wait for a Canvas Progress job to finish.
   *
   * Polls on a gentle backoff and gives up rather than waiting forever; a job
   * we stopped watching is not a job that failed, so the caller treats a
   * timeout as "probably done, re-read the column and see" rather than as an
   * error shown to the teacher. */
  CanvasApi.prototype.waitForProgress = function (progressId, opts) {
    var self = this;
    opts = opts || {};
    var maxTries = opts.maxTries || 20;
    function attempt(n) {
      return self.progress(progressId).then(function (p) {
        // Answered, but not with a Progress record (a sign-in page, an
        // empty body): polling on would only read the same page again.
        // Nothing is known about the job, and the caller says so.
        if (!p || typeof p !== 'object' || typeof p.workflow_state !== 'string') {
          return { done: false, progress: null, unreadable: true };
        }
        var state = p.workflow_state;
        if (state === 'completed' || state === 'complete' || (p && p.completion === 100)) return { done: true, progress: p };
        if (state === 'failed') {
          throw new CanvasApiError('Canvas could not finish posting these grades', {
            message: (p && p.message) || null
          });
        }
        if (n + 1 >= maxTries) return { done: false, progress: p };
        return util.sleep(Math.min(2000, 300 + n * 200)).then(function () { return attempt(n + 1); });
      }, function () {
        return { done: false, progress: null };
      });
    }
    return attempt(0);
  };

  /* The student roster for one course, names only.
   *
   * Used by the cross-course student search. Deliberately NOT cached to disk:
   * this is a list of real students' names, and the only things this extension
   * ever persists are settings, SpeedGrader drafts and the diagnostics
   * snapshot. Rosters live in memory for the life of the page and no longer. */
  CanvasApi.prototype.courseStudents = function (courseId) {
    return this.getAll('/api/v1/courses/' + courseId + '/users', {
      'enrollment_type[]': ['student'],
      'enrollment_state[]': ['active', 'invited']
    }, { maxPages: 30 });
  };

  /* The same roster with each student's email, for the Student Name column's
   * "Copy roster" panel. In memory only, like courseStudents above. */
  CanvasApi.prototype.courseRoster = function (courseId) {
    return this.getAll('/api/v1/courses/' + courseId + '/users', {
      'enrollment_type[]': ['student'],
      'enrollment_state[]': ['active', 'invited'],
      'include[]': ['email']
    }, { maxPages: 30 });
  };

  /* The course's Test Student (Student View) user ids. Canvas keeps that
   * pseudo-student in its own enrollment type, which the roster read above
   * deliberately leaves out.
   *
   * Whatever comes back is the list of users whose grades the Test Student
   * guard empties without asking, so each entry has to SAY it is a Student
   * View enrollment: a server that ignored the type[] filter (an old or
   * customised self-hosted Canvas, a proxy dropping the query) would
   * otherwise hand back every student in the course. */
  CanvasApi.prototype.testStudentIds = function (courseId) {
    return this.getAll('/api/v1/courses/' + courseId + '/enrollments', {
      'type[]': ['StudentViewEnrollment']
    }, { maxPages: 2 }).then(function (list) {
      var ids = [];
      (list || []).forEach(function (e) {
        if (!e || e.type !== 'StudentViewEnrollment') return;
        var id = e && e.user && e.user.id !== undefined ? String(e.user.id) : (e && e.user_id !== undefined ? String(e.user_id) : null);
        if (id && ids.indexOf(id) < 0) ids.push(id);
      });
      return ids;
    });
  };

  /* Every submission one student has in a course (no comments). */
  CanvasApi.prototype.submissionsForStudent = function (courseId, userId) {
    return this.getAll('/api/v1/courses/' + courseId + '/students/submissions', {
      'student_ids[]': [String(userId)]
    }, { maxPages: 20 });
  };

  /* Everything the student overview needs about one student's work: every
   * submission in the course, with its comment thread. One student, so the
   * comments cost little. */
  CanvasApi.prototype.studentWork = function (courseId, userId) {
    return this.getAll('/api/v1/courses/' + courseId + '/students/submissions', {
      'student_ids[]': [String(userId)],
      'include[]': ['submission_comments']
    }, { maxPages: 20 });
  };

  /* Canvas course analytics for one student: page views by hour and the
   * list of participations. Courses without analytics answer 401/404, and
   * that is reported as null rather than as a failure. */
  function analyticsOrNull(promise) {
    return promise.then(null, function (err) {
      if (err && (err.status === 401 || err.status === 403 || err.status === 404)) return null;
      throw err;
    });
  }

  CanvasApi.prototype.studentActivity = function (courseId, userId) {
    return analyticsOrNull(this.get('/api/v1/courses/' + courseId + '/analytics/users/' + userId + '/activity'));
  };

  /* One student's Access Report: every page, file, assignment, quiz and
   * discussion they have opened in the course, with how many times and when
   * first and last. The same data as the Access report page (People ->
   * student -> Access Report); it needs the "View usage reports" permission
   * teachers normally have, and answers null when it is refused. */
  CanvasApi.prototype.studentContentAccess = function (courseId, userId) {
    return analyticsOrNull(this.getAll('/courses/' + courseId + '/users/' + userId + '/usage', {}, { maxPages: 10 }));
  };

  /* One student's raw page views since `since` (each request, its URL and
   * how many seconds the page was interacted with), newest first. Canvas
   * only lets some roles see these (it is an account-level permission on
   * many instances); a refusal answers null and the overview goes without
   * time-on-page. */
  CanvasApi.prototype.studentPageViews = function (userId, since) {
    return analyticsOrNull(this.getAll('/api/v1/users/' + userId + '/page_views', {
      start_time: since ? new Date(since).toISOString() : undefined
    }, { maxPages: 15 }));
  };

  /* Every student's page views, participations and on-time / late / missing
   * breakdown, so one student can be placed against the class. */
  CanvasApi.prototype.studentSummaries = function (courseId) {
    return analyticsOrNull(this.getAll('/api/v1/courses/' + courseId + '/analytics/student_summaries', {}, { maxPages: 20 }));
  };

  /* ------------------------------------------- a student's profile tab */

  /* One person in a course: login and SIS ids, pronouns, avatar, bio and
   * links where the school shows them, and their enrollments here. */
  CanvasApi.prototype.courseUser = function (courseId, userId) {
    return this.get('/api/v1/courses/' + courseId + '/users/' + userId, {
      'include[]': ['enrollments', 'avatar_url', 'bio', 'custom_links', 'last_login']
    });
  };

  /* The course's students, most recently logged in first, each with
   * last_login: when they last signed in to Canvas anywhere, not just this
   * course. Needs the "View usage reports" permission. */
  CanvasApi.prototype.recentStudents = function (courseId) {
    return this.getAll('/api/v1/courses/' + courseId + '/recent_students', {}, { maxPages: 30 });
  };

  /* The course's observers (parents and guardians paired with a student),
   * with their email where the teacher may see it and the students each
   * one observes (observed_users, and each enrollment's associated_user_id). */
  CanvasApi.prototype.courseObservers = function (courseId) {
    return this.getAll('/api/v1/courses/' + courseId + '/users', {
      'enrollment_type[]': ['observer'],
      'include[]': ['email', 'enrollments', 'observed_users', 'last_login']
    }, { maxPages: 20 });
  };

  CanvasApi.prototype.courseSections = function (courseId) {
    return this.getAll('/api/v1/courses/' + courseId + '/sections', {}, { maxPages: 5 });
  };

  /* A user's own profile page (time zone, primary email). Canvas often
   * refuses it to teachers; callers treat that as "not shown". */
  CanvasApi.prototype.userProfile = function (userId) {
    return this.get('/api/v1/users/' + userId + '/profile');
  };

  /* The student's active student enrollments that this teacher can see,
   * with grades: their other classes with this teacher. */
  CanvasApi.prototype.userStudentEnrollments = function (userId) {
    return this.getAll('/api/v1/users/' + userId + '/enrollments', {
      'type[]': ['StudentEnrollment'],
      'state[]': ['active']
    }, { maxPages: 3 });
  };

  CanvasApi.prototype.course = function (courseId) {
    return this.get('/api/v1/courses/' + courseId);
  };

  CanvasApi.prototype.teachingCourses = function () {
    return this.getAll('/api/v1/courses', {
      enrollment_state: 'active',
      'include[]': ['term', 'favorites'],
      'state[]': ['available', 'completed']
    }, { maxPages: 6 }).then(function (list) {
      return (list || []).filter(function (c) {
        if (!c || c.access_restricted_by_date) return false;
        var roles = (c.enrollments || []).map(function (e) { return e.type; });
        return roles.some(function (r) { return r === 'teacher' || r === 'ta' || r === 'designer'; });
      });
    });
  };

  /* ------------------------------------------------ copying to sections */

  function cpath(courseId) { return '/api/v1/courses/' + encodeURIComponent(String(courseId)); }

  /* The teacher's Canvas time zone (their profile's, else the account's),
   * as an IANA name - the zone Canvas itself shows every date in. */
  CanvasApi.prototype.profileTimeZone = function () {
    return this.get('/api/v1/users/self/profile').then(function (p) {
      return (p && p.time_zone) ? String(p.time_zone) : null;
    });
  };

  /* Start Canvas's own selective course copy into destCourseId (the request
   * Canvas's "Copy To..." tray sends). Not retried after a lost response:
   * the copy may already have started, and a second one would only repeat
   * it - but it would still be a second job in the teacher's import list. */
  CanvasApi.prototype.startCourseCopy = function (destCourseId, body) {
    return this.request(cpath(destCourseId) + '/content_migrations', {
      method: 'POST', json: body, retries: 1, idempotent: false
    }).then(function (r) { return r.data; });
  };

  CanvasApi.prototype.contentMigration = function (courseId, migrationId) {
    return this.get(cpath(courseId) + '/content_migrations/' + encodeURIComponent(String(migrationId)));
  };

  /* Newest first (Canvas orders them by id, descending). Three pages is
   * well past the last copy from a sibling course in any real course. */
  CanvasApi.prototype.contentMigrations = function (courseId) {
    return this.getAll(cpath(courseId) + '/content_migrations', {}, { maxPages: 3 });
  };

  CanvasApi.prototype.assetIdMapping = function (courseId, migrationId) {
    return this.get(cpath(courseId) + '/content_migrations/' + encodeURIComponent(String(migrationId)) + '/asset_id_mapping');
  };

  CanvasApi.prototype.migrationIssues = function (courseId, migrationId) {
    return this.getAll(cpath(courseId) + '/content_migrations/' + encodeURIComponent(String(migrationId)) + '/migration_issues',
      {}, { maxPages: 2 });
  };

  /* Canvas's Assign To data for one item: base dates, whether it is only
   * for its overrides, and the overrides themselves. */
  CanvasApi.prototype.dateDetails = function (courseId, type, id) {
    return this.get(CGP.sectionSync.itemApiPath(courseId, type, id) + '/date_details');
  };

  /* 204 on success. Idempotent: the same dates sent twice are the same
   * dates. The body never carries assignment_overrides, so Canvas leaves
   * every override as it is. */
  CanvasApi.prototype.putDateDetails = function (courseId, type, id, body) {
    return this.request(CGP.sectionSync.itemApiPath(courseId, type, id) + '/date_details', {
      method: 'PUT', json: body, retries: 1
    }).then(function (r) { return r.data; });
  };

  CanvasApi.prototype.sectionItem = function (courseId, type, id) {
    return this.get(CGP.sectionSync.itemApiPath(courseId, type, id));
  };

  /* The page behind a /pages/<slug> URL. */
  CanvasApi.prototype.pageBySlug = function (courseId, slug) {
    return this.get(cpath(courseId) + '/pages/' + encodeURIComponent(String(slug)));
  };

  function bodyFor(type, html) {
    if (type === 'assignment') return { assignment: { description: html } };
    if (type === 'quiz') return { quiz: { description: html } };
    if (type === 'page') return { wiki_page: { body: html } };
    if (type === 'discussion' || type === 'announcement') return { message: html };
    return null;
  }

  function publishBodyFor(type, on) {
    if (type === 'assignment') return { assignment: { published: !!on } };
    if (type === 'quiz') return { quiz: { published: !!on } };
    if (type === 'page') return { wiki_page: { published: !!on } };
    if (type === 'discussion' || type === 'announcement') return { published: !!on };
    return null;
  }

  CanvasApi.prototype.updateSectionItem = function (courseId, type, id, body) {
    return this.request(CGP.sectionSync.itemApiPath(courseId, type, id), {
      method: 'PUT', json: body, retries: 1
    }).then(function (r) { return r.data; });
  };

  CanvasApi.prototype.setItemHtml = function (courseId, type, id, html) {
    var body = bodyFor(type, html);
    if (!body) return Promise.reject(new CanvasApiError('This kind of item has no instructions', {}));
    return this.updateSectionItem(courseId, type, id, body);
  };

  CanvasApi.prototype.setItemPublished = function (courseId, type, id, on) {
    var body = publishBodyFor(type, on);
    if (!body) return Promise.reject(new CanvasApiError('This kind of item cannot be published here', {}));
    return this.updateSectionItem(courseId, type, id, body);
  };

  /* Every item of one kind in a course, for the item picker and for the
   * same-title check in each section. */
  CanvasApi.prototype.courseItems = function (courseId, type) {
    var base = cpath(courseId);
    if (type === 'assignment') return this.getAll(base + '/assignments', { order_by: 'position' }, { maxPages: 20 });
    if (type === 'quiz') return this.getAll(base + '/quizzes', {}, { maxPages: 20 });
    if (type === 'discussion') return this.getAll(base + '/discussion_topics', { 'include[]': ['all_dates'] }, { maxPages: 20 });
    if (type === 'announcement') return this.getAll(base + '/discussion_topics', { only_announcements: true }, { maxPages: 3 });
    if (type === 'page') return this.getAll(base + '/pages', { sort: 'title', order: 'asc' }, { maxPages: 20 });
    if (type === 'module') return this.getAll(base + '/modules', {}, { maxPages: 10 });
    return Promise.resolve([]);
  };

  /* Every page with its body, for comparing a whole course's pages with
   * another's in one read (Canvas's pages index takes include[]=body).
   * A Canvas that ignores it answers without bodies; the caller checks. */
  CanvasApi.prototype.pagesWithBodies = function (courseId) {
    return this.getAll(cpath(courseId) + '/pages', { sort: 'title', order: 'asc', 'include[]': ['body'] }, { maxPages: 20 });
  };

  /* The class's submissions to some assignments, without comments: where
   * students put Studio videos in their own work (a Studio submission's
   * launch address in `url`, embeds in a text entry's `body`). */
  CanvasApi.prototype.classSubmissionsFor = function (courseId, assignmentIds) {
    if (!assignmentIds || !assignmentIds.length) return Promise.resolve([]);
    return this.getAll(cpath(courseId) + '/students/submissions', {
      'student_ids[]': ['all'],
      'assignment_ids[]': assignmentIds.map(String)
    }, { maxPages: 40 });
  };

  /* A discussion's whole thread: {view: [entries, each with replies]}. */
  CanvasApi.prototype.discussionView = function (courseId, topicId) {
    return this.get(cpath(courseId) + '/discussion_topics/' + encodeURIComponent(String(topicId)) + '/view');
  };

  /* One module's items, in order. */
  CanvasApi.prototype.moduleItems = function (courseId, moduleId) {
    return this.getAll(cpath(courseId) + '/modules/' + encodeURIComponent(String(moduleId)) + '/items', {}, { maxPages: 10 });
  };

  /* Add one item to a module (an external link, when copying one). Not
   * retried after a lost response: it may already have been added. */
  CanvasApi.prototype.createModuleItem = function (courseId, moduleId, body) {
    return this.request(cpath(courseId) + '/modules/' + encodeURIComponent(String(moduleId)) + '/items', {
      method: 'POST', json: body, retries: 1, idempotent: false
    }).then(function (r) { return r.data; });
  };

  CanvasApi.prototype.updateModuleItem = function (courseId, moduleId, itemId, body) {
    return this.request(cpath(courseId) + '/modules/' + encodeURIComponent(String(moduleId)) + '/items/' + encodeURIComponent(String(itemId)), {
      method: 'PUT', json: body
    }).then(function (r) { return r.data; });
  };

  /* Every module with its items. Canvas leaves `items` out of the list for
   * a module with too many of them; those are read on their own. */
  CanvasApi.prototype.modulesWithItems = function (courseId) {
    var self = this;
    var base = cpath(courseId);
    return this.getAll(base + '/modules', { 'include[]': ['items'] }, { maxPages: 10 }).then(function (mods) {
      return Promise.all((mods || []).map(function (m) {
        if (Array.isArray(m.items) && (m.items_count === undefined || m.items.length >= m.items_count)) return m;
        return self.getAll(base + '/modules/' + encodeURIComponent(String(m.id)) + '/items', {}, { maxPages: 10 })
          .then(function (items) { m.items = items || []; return m; });
      }));
    });
  };

  /* The teacher's own Canvas user data (Canvas's custom_data API: per user,
   * per namespace, readable and writable by that user only). Used to keep
   * the record of what was copied where, so every computer the teacher uses
   * sees it. A scope never written answers 400/404: that is "nothing". */
  var CUSTOM_NS = 'com.canvas-gradebook-plus.sections';

  CanvasApi.prototype.customData = function (scope) {
    return this.get('/api/v1/users/self/custom_data/' + scope, { ns: CUSTOM_NS }).then(function (r) {
      return r && r.data !== undefined ? r.data : null;
    }, function (err) {
      if (err && (err.status === 400 || err.status === 404)) return null;
      throw err;
    });
  };

  /* The same read, plus how far this computer's clock is from Canvas's
   * (ms to add to a local time to get Canvas's), from the response's Date
   * header - so times from computers whose clocks disagree compare fairly.
   * {data, offset}; offset 0 when Canvas sent no usable Date. */
  CanvasApi.prototype.customDataTimed = function (scope) {
    var queued = Date.now();
    return this.request('/api/v1/users/self/custom_data/' + scope, { params: { ns: CUSTOM_NS } }).then(function (r) {
      // From the attempt that answered, not from when it was queued: time
      // spent waiting for the pool or a retry would skew the offset.
      var mid = ((r.sentAt || queued) + Date.now()) / 2;
      var server = r.date ? Date.parse(r.date) : NaN;
      return { data: r.data && r.data.data !== undefined ? r.data.data : null, offset: isFinite(server) ? Math.round(server - mid) : 0 };
    }, function (err) {
      if (err && (err.status === 400 || err.status === 404)) return { data: null, offset: 0, missing: true };
      throw err;
    });
  };

  CanvasApi.prototype.setCustomData = function (scope, data) {
    return this.request('/api/v1/users/self/custom_data/' + scope, {
      method: 'PUT', json: { ns: CUSTOM_NS, data: data }, retries: 1
    }).then(function (r) { return r.data; });
  };

  CanvasApi.prototype.deleteCustomData = function (scope) {
    return this.request('/api/v1/users/self/custom_data/' + scope, {
      method: 'DELETE', params: { ns: CUSTOM_NS }, retries: 1
    }).then(function (r) { return r.data; }, function (err) {
      if (err && (err.status === 400 || err.status === 404)) return null;
      throw err;
    });
  };

  CanvasApi.prototype.assignmentGroups = function (courseId) {
    return this.getAll(cpath(courseId) + '/assignment_groups', {}, { maxPages: 3 });
  };

  /* ------------------------------------------------------ student groups */

  function gcpath(categoryId) { return '/api/v1/group_categories/' + encodeURIComponent(String(categoryId)); }
  function gpath(groupId) { return '/api/v1/groups/' + encodeURIComponent(String(groupId)); }

  /* Every group set (group category) of the course, Canvas's own ones
   * included: a new set's name must differ from all of them. Which ones to
   * show the teacher is groupBuilder.teacherSets(). */
  CanvasApi.prototype.groupCategories = function (courseId) {
    return this.getAll(cpath(courseId) + '/group_categories', {}, { maxPages: 5 }).then(function (list) {
      return (list || []).filter(Boolean);
    });
  };

  CanvasApi.prototype.categoryGroups = function (categoryId) {
    return this.getAll(gcpath(categoryId) + '/groups', {}, { maxPages: 5 });
  };

  CanvasApi.prototype.groupUsers = function (groupId) {
    return this.getAll(gpath(groupId) + '/users', {}, { maxPages: 5 });
  };

  /* Active students with their enrollments (for each one's section). In
   * memory only, like courseStudents. */
  CanvasApi.prototype.studentsWithSections = function (courseId) {
    return this.getAll(cpath(courseId) + '/users', {
      'enrollment_type[]': ['student'],
      'enrollment_state[]': ['active', 'invited'],
      'include[]': ['enrollments']
    }, { maxPages: 30 });
  };

  /* Creating a set or a group is not retried after a lost response: it may
   * already exist, and a second one would be a duplicate. */
  CanvasApi.prototype.createGroupCategory = function (courseId, body) {
    return this.request(cpath(courseId) + '/group_categories', {
      method: 'POST', json: body, retries: 1, idempotent: false
    }).then(function (r) { return r.data; });
  };

  CanvasApi.prototype.createGroup = function (categoryId, body) {
    return this.request(gcpath(categoryId) + '/groups', {
      method: 'POST', json: body, retries: 1, idempotent: false
    }).then(function (r) { return r.data; });
  };

  /* Put a student in a group. In a group set a student is in one group at
   * most, so Canvas takes them out of any other group of the set (the
   * request Canvas's own "Move to" sends). Repeating it changes nothing. */
  CanvasApi.prototype.addGroupMember = function (groupId, userId) {
    return this.request(gpath(groupId) + '/memberships', {
      method: 'POST', json: { user_id: String(userId) }
    }).then(function (r) { return r.data; });
  };

  /* Take a student out of a group. Already out is not an error. */
  CanvasApi.prototype.removeGroupMember = function (groupId, userId) {
    return this.request(gpath(groupId) + '/users/' + encodeURIComponent(String(userId)), {
      method: 'DELETE'
    }).then(function (r) { return r.data; }, function (err) {
      if (err && err.status === 404) return null;
      throw err;
    });
  };

  CGP.CanvasApi = CanvasApi;
  // How long one attempt at a write may go without Canvas answering, unless
  // the caller sets its own limit (see request()). A property, not a
  // constant, so tests can shorten it.
  CanvasApi.WRITE_TIMEOUT_MS = 60000;
  CGP.CanvasApiError = CanvasApiError;
  CGP.apiInternals = { parseBody: parseBody, nextLink: nextLink, isThrottled: isThrottled, retryAfterMs: retryAfterMs, formToJson: formToJson, numberedPages: numberedPages };
})();
