/* Grading semantics: the shortcuts that must be exactly right, every time. */
'use strict';

const { suite, assert: a } = require('./harness');
const CGP = globalThis.CGP;

suite('grade shortcuts (M / E / L / 0)', (test) => {
  const ops = () => CGP.gradeOps;

  test('M parses as Missing and sets the status only - no grade at all', () => {
    const parsed = ops().parseToken('M');
    a.eq(parsed.kind, ops().KIND.MISSING);
    const op = ops().operationFor(parsed);
    a.form(op.form, { 'submission[late_policy_status]': 'missing' }, 'M form');
    a.lacksKey(op.form, 'submission[posted_grade]', 'Missing must never write a grade');
    a.eq(op.patch.missing, true, 'optimistic missing flag');
    a.eq(op.patch.latePolicyStatus, 'missing');
    a.eq(op.display, null, 'no display override for a status-only write');
  });

  test('m, mi and missing are all the Missing shortcut', () => {
    ['m', 'MI', 'missing', 'Missing'].forEach((token) => {
      a.eq(ops().parseToken(token).kind, ops().KIND.MISSING, token);
    });
  });

  test('M again on an explicitly Missing cell removes the status and leaves the grade alone', () => {
    const op = ops().operationFor(ops().parseToken('M'), { wasExplicitMissing: true });
    a.form(op.form, { 'submission[late_policy_status]': 'none' }, 'M toggle-off form');
    a.lacksKey(op.form, 'submission[posted_grade]', 'un-marking Missing must not change the grade');
    a.eq(op.toggledOff, true);
    a.eq(op.patch.missing, false, 'Missing is gone');
    a.eq(op.patch.latePolicyStatus, null, 'the raw status the next toggle reads must not stay stale');
    a.eq(op.display, null, 'the grade text is left exactly as it is');
  });

  test('M off on work the student handed in gives it back to Canvas, so late work is Late again', () => {
    // 'none' would pin "no status": Canvas's own Late, and its deduction,
    // would never come back for a submission that really was late.
    const op = ops().operationFor(ops().parseToken('M'), { wasExplicitMissing: true, submitted: true });
    a.form(op.form, { 'submission[late_policy_status]': null });
    a.eq(op.patch.missing, false);
    a.eq(op.patch.latePolicyStatus, null);
    a.lacksKey(op.patch, 'late', 'whether it is late is Canvas\'s to say');
  });

  test('M on a cell Canvas merely computes as missing still APPLIES the status', () => {
    // Canvas reports missing: true for anything past due and not handed in.
    // Only a status somebody actually applied is a thing M can toggle off.
    const op = ops().operationFor(ops().parseToken('M'), {});
    a.form(op.form, { 'submission[late_policy_status]': 'missing' }, 'first M form');
    a.eq(op.patch.missing, true);
  });

  test('M round trip: apply, remove, apply again leaves the same status each time', () => {
    const applied = ops().operationFor(ops().parseToken('M'), {});
    a.eq(applied.patch.latePolicyStatus, 'missing');
    const removed = ops().operationFor(ops().parseToken('M'), { wasExplicitMissing: true });
    a.eq(removed.patch.latePolicyStatus, null);
    a.eq(removed.patch.missing, false);
    // Missing and Late are independent - removing Missing never applies Late.
    a.eq(removed.patch.late, undefined);
  });

  test('E excuses the submission and never sends a score', () => {
    const op = ops().operationFor(ops().parseToken('E'));
    a.form(op.form, { 'submission[excuse]': 'true' }, 'E form');
    a.lacksKey(op.form, 'submission[posted_grade]', 'excusing must not post a grade');
    a.eq(op.patch.excused, true);
    a.eq(op.display, 'EX');
  });

  test('L sets late status only and leaves the grade untouched', () => {
    const op = ops().operationFor(ops().parseToken('L'));
    a.form(op.form, { 'submission[late_policy_status]': 'late' }, 'L form');
    a.lacksKey(op.form, 'submission[posted_grade]', 'late must not change the grade');
    a.eq(op.patch.late, true);
    a.eq(op.patch.latePolicyStatus, 'late');
    a.eq(op.display, null, 'no display override for a status-only write');
  });

  test('L carries how late the work really was, as Canvas\'s own tray does, so the deduction applies', () => {
    // An applied Late counts only seconds_late_override; without one Canvas
    // treats the work as 0 seconds late and deducts nothing.
    const op = ops().operationFor(ops().parseToken('L'), { secondsLate: 90061.4 });
    a.form(op.form, { 'submission[late_policy_status]': 'late', 'submission[seconds_late_override]': '90061' });
    ['0', 0, null, undefined].forEach((v) => {
      a.lacksKey(ops().operationFor(ops().parseToken('L'), { secondsLate: v }).form,
        'submission[seconds_late_override]', 'no lateness known: ' + v);
    });
    a.lacksKey(ops().operationFor(ops().parseToken('L'), { wasLate: true, secondsLate: 500 }).form,
      'submission[seconds_late_override]', 'removing Late sends no lateness');
  });

  test('L on a submission already marked Late removes the status instead', () => {
    const op = ops().operationFor(ops().parseToken('L'), { wasLate: true });
    a.form(op.form, { 'submission[late_policy_status]': 'none' }, 'L toggle-off form');
    a.lacksKey(op.form, 'submission[posted_grade]', 'un-marking Late must not change the grade');
    a.eq(op.patch.late, false);
    a.eq(op.toggledOff, true);
    a.eq(op.patch.latePolicyStatus, null, 'the raw status the next toggle reads must not stay stale');
    // ...and the round trip leaves the submission exactly as it started.
    a.eq(ops().operationFor(ops().parseToken('L'), { wasLate: false }).patch.late, true);
  });

  test('a grade never adds a status: an applied Missing stays unless the lift setting is on', () => {
    // Canvas keeps a Missing somebody applied on a graded submission, and
    // nothing here adds Late - ever.
    const kept = ops().operationFor(ops().parseToken('7'), { wasExplicitMissing: true, latePolicyStatus: 'missing' });
    a.form(kept.form, { 'submission[posted_grade]': '7' }, 'grade over applied Missing, lift off');
    a.eq(kept.patch.missing, true, 'the applied Missing is still there');
    a.eq(kept.patch.latePolicyStatus, 'missing');

    // With the lift on, a grade that earns credit hands the status back to
    // Canvas (null), which marks Late only for work really submitted late.
    const lifted = ops().operationFor(ops().parseToken('7'), { wasExplicitMissing: true, latePolicyStatus: 'missing', liftMissing: true });
    a.form(lifted.form, {
      'submission[posted_grade]': '7',
      'submission[late_policy_status]': null
    }, 'graded-while-missing form');
    a.eq(lifted.patch.missing, false, 'the patch clears missing');
    a.eq(lifted.patch.latePolicyStatus, null, 'no Late is invented');
    a.lacksKey(lifted.patch, 'late', 'whether it is late is Canvas\'s to say');

    const letterOp = ops().operationFor(ops().parseToken('B+'), { wasExplicitMissing: true, liftMissing: true });
    a.form(letterOp.form, {
      'submission[posted_grade]': 'B+',
      'submission[late_policy_status]': null
    });
    a.eq(letterOp.patch.missing, false);

    // A zero is how missing work is recorded: an applied Missing stays.
    const zero = ops().operationFor(ops().parseToken('0'), { wasExplicitMissing: true, latePolicyStatus: 'missing', liftMissing: true });
    a.form(zero.form, { 'submission[posted_grade]': '0' });
    a.eq(zero.patch.missing, true);

    // Grading a Late submission preserves Late without adding late_policy_status
    const lateOp = ops().operationFor(ops().parseToken('80%'), { wasLate: true, liftMissing: true });
    a.lacksKey(lateOp.form, 'submission[late_policy_status]');
    a.eq(lateOp.patch.latePolicyStatus, 'late');
  });

  test('grading drops Canvas\'s own computed Missing - zero included - and sends no status', () => {
    // Submission#missing?: return false if grader_id && late_policy_status.nil?
    ['0', '7'].forEach((v) => {
      const op = ops().operationFor(ops().parseToken(v), { wasExplicitMissing: false, latePolicyStatus: null, liftMissing: true });
      a.form(op.form, { 'submission[posted_grade]': v }, v + ' over computed Missing');
      a.eq(op.patch.missing, false, v + ': Canvas drops its own Missing on grading');
      a.eq(ops().cellStatus(Object.assign({ missing: true }, op.patch)), 'none');
    });
  });

  test('a grade on a submission that was never Missing leaves late policy alone', () => {
    const op = ops().operationFor(ops().parseToken('7'), {});
    a.lacksKey(op.form, 'submission[late_policy_status]',
      'an ordinary grade must not restate a status Canvas already holds');
  });

  test('a plain 0 is an ordinary zero, NOT missing', () => {
    const parsed = ops().parseToken('0');
    a.eq(parsed.kind, ops().KIND.NUMBER);
    const op = ops().operationFor(parsed);
    a.form(op.form, { 'submission[posted_grade]': '0' }, '0 form');
    a.lacksKey(op.form, 'submission[late_policy_status]', 'plain zero must not touch late policy');
    a.eq(op.patch.score, 0);
    a.not(op.patch.missing, 'plain zero must not set missing');
  });

  test('decimals, percents and pass/fail survive parsing', () => {
    a.eq(ops().parseToken('8.5').value, 8.5);
    a.eq(ops().parseToken('92%').kind, ops().KIND.PERCENT);
    a.eq(ops().operationFor(ops().parseToken('92%')).form['submission[posted_grade]'], '92%');
    a.eq(ops().parseToken('pass').value, 'pass');
  });

  test('dash clears the cell and hands its status back to Canvas', () => {
    const op = ops().operationFor(ops().parseToken('--'));
    // null, not 'none': 'none' would pin "no status", so past-due work that
    // never came in could never show Missing again.
    a.form(op.form, {
      'submission[posted_grade]': '',
      'submission[late_policy_status]': null
    }, 'clear form');
    a.eq(op.patch.missing, false);
    a.eq(op.patch.late, false);
    a.eq(op.patch.latePolicyStatus, null);
    // The same whatever status the cell had: an applied Missing or Late goes too.
    [{ wasExplicitMissing: true }, { wasLate: true }, { latePolicyStatus: 'none' }].forEach((o) => {
      a.eq(ops().operationFor(ops().parseToken('-'), o).form['submission[late_policy_status]'], null);
    });
    // An excusal is taken off explicitly.
    a.eq(ops().operationFor(ops().parseToken('-'), { wasExcused: true }).form['submission[excuse]'], 'false');
  });

  test('a clear is confirmed only once Canvas has the status back', () => {
    const form = ops().operationFor(ops().parseToken('-')).form;
    a.ok(ops().formSettledIn(form, { entered_grade: null, late_policy_status: null, missing: true }),
      'back on Canvas rules, showing its automatic Missing');
    a.ok(!ops().formSettledIn(form, { entered_grade: null, late_policy_status: 'missing' }),
      'an applied Missing still there');
    a.ok(!ops().formSettledIn(form, { entered_grade: null, late_policy_status: 'none' }),
      'still pinned to no status');
  });

  test('on a letter-graded assignment, E is the grade E and not Excused', () => {
    a.eq(ops().parseToken('E', { gradingType: 'letter_grade' }).kind, ops().KIND.LETTER);
    a.eq(ops().parseToken('E', { gradingType: 'letter_grade' }).value, 'E');
    a.eq(ops().parseToken('F', { gradingType: 'gpa_scale' }).kind, ops().KIND.LETTER);
    // ...and on a points assignment it is still the Excused shortcut.
    a.eq(ops().parseToken('E', { gradingType: 'points' }).kind, ops().KIND.EXCUSED);
    // The long forms stay available where the single letter is a real grade.
    a.eq(ops().parseToken('EX', { gradingType: 'letter_grade' }).kind, ops().KIND.EXCUSED);
    a.eq(ops().parseToken('MISSING', { gradingType: 'letter_grade' }).kind, ops().KIND.MISSING);
    // M is not part of any Canvas letter scheme, so it keeps its meaning.
    a.eq(ops().parseToken('M', { gradingType: 'letter_grade' }).kind, ops().KIND.MISSING);
  });

  test('empty is skipped and nonsense is invalid; neither produces a write', () => {
    a.eq(ops().parseToken('   ').kind, ops().KIND.SKIP);
    a.eq(ops().operationFor(ops().parseToken('   ')), null);
    a.eq(ops().parseToken('grade me!!').kind, ops().KIND.INVALID);
    a.eq(ops().operationFor(ops().parseToken('grade me!!')), null);
  });

  test('shortcut keys honour the per-shortcut settings', () => {
    a.eq(ops().shortcutToken('m', { enableM: true }), 'M');
    a.eq(ops().shortcutToken('M', { enableM: false }), null);
    a.eq(ops().shortcutToken('e', { enableE: true }), 'E');
    a.eq(ops().shortcutToken('l', { enableL: false }), null);
    a.eq(ops().shortcutToken('x', {}), null);
  });
});

suite('bulk write deduplication', (test) => {
  const t = (assignmentId, userId, token) => ({
    assignmentId,
    userId,
    parsed: CGP.gradeOps.parseToken(token)
  });

  test('repeated cells collapse to one write and the last value wins', () => {
    const out = CGP.gradeOps.dedupe([
      t('1', '10', '5'),
      t('1', '11', '6'),
      t('1', '10', 'M') // same cell again
    ]);
    a.eq(out.ops.length, 2, 'one write per cell');
    a.eq(out.duplicates, 1);
    const cell = out.ops.find((o) => o.userId === '10');
    a.eq(cell.parsed.kind, CGP.gradeOps.KIND.MISSING, 'last value wins');
  });

  test('targets missing an id are dropped rather than written blindly', () => {
    const out = CGP.gradeOps.dedupe([
      t('1', '10', '5'),
      { assignmentId: null, userId: '11', parsed: CGP.gradeOps.parseToken('5') },
      { assignmentId: '1', userId: null, parsed: CGP.gradeOps.parseToken('5') }
    ]);
    a.eq(out.ops.length, 1);
  });

  test('op keys distinguish value changes on the same cell', () => {
    a.eq(CGP.gradeOps.opKey(t('1', '10', '5')) === CGP.gradeOps.opKey(t('1', '10', '5')), true);
    a.eq(CGP.gradeOps.opKey(t('1', '10', '5')) === CGP.gradeOps.opKey(t('1', '10', '6')), false);
  });
});

suite('settings sanitizing', (test) => {
  test('defaults fill in for anything absent', () => {
    const s = CGP.sanitizeSettings(undefined);
    a.eq(s.enableM, true);
    a.eq(s.assignmentColumnWidth, CGP.DEFAULTS.assignmentColumnWidth);
    a.eq(s.diagnostics, false);
  });

  test('out-of-range numbers are clamped, not trusted', () => {
    a.eq(CGP.sanitizeSettings({ assignmentColumnWidth: 5 }).assignmentColumnWidth, 70);
    a.eq(CGP.sanitizeSettings({ assignmentColumnWidth: 9999 }).assignmentColumnWidth, 260);
    a.eq(CGP.sanitizeSettings({ studentColumnWidth: 'wide' }).studentColumnWidth, CGP.DEFAULTS.studentColumnWidth);
    a.eq(CGP.sanitizeSettings({ bulkConfirmThreshold: 0 }).bulkConfirmThreshold, 1);
  });

  test('snippets are cleaned and incomplete ones dropped', () => {
    const s = CGP.sanitizeSettings({
      snippets: [
        { trigger: '/ev idence!', text: 'Tie it to evidence.' },
        { trigger: 'units', text: '' },
        { trigger: '', text: 'orphan' }
      ]
    });
    a.eq(s.snippets.length, 1);
    a.eq(s.snippets[0].trigger, 'evidence', 'slash and punctuation stripped');
  });

  test('a corrupted snippets value falls back to the real defaults, not an empty library', () => {
    // Every other field falls back to its default when the stored value is
    // unusable; snippets used to be the one exception, silently coercing
    // null/an object/a string to [] and wiping the built-in defaults too.
    a.deep(CGP.sanitizeSettings({ snippets: null }).snippets, CGP.DEFAULTS.snippets);
    a.deep(CGP.sanitizeSettings({ snippets: {} }).snippets, CGP.DEFAULTS.snippets);
    a.deep(CGP.sanitizeSettings({ snippets: 'oops' }).snippets, CGP.DEFAULTS.snippets);
  });

  test('snippets are capped inside chrome.storage.sync’s per-item and total quotas', () => {
    const L = CGP.SETTINGS_LIMITS;
    const store = CGP.settingsStorage;
    const many = [];
    for (let i = 0; i < 300; i++) many.push({ trigger: 't' + i, text: 'x'.repeat(4000) });
    const s = CGP.sanitizeSettings({ snippets: many });
    a.eq(s.snippets.length <= L.MAX_SNIPPETS, true, 'snippet count is capped');
    a.eq(s.snippets[0].text.length <= L.MAX_SNIPPET_TEXT, true, 'snippet text length is capped');
    const total = s.snippets.reduce((t, x) => t + store.snippetItemBytes(x), 0);
    a.eq(total <= L.MAX_SNIPPET_BYTES, true, 'all snippets fit the overall budget');
    // Emoji are 4 bytes each: a snippet of them is cut to fit its own item.
    const emoji = CGP.sanitizeSettings({ snippets: [{ trigger: 'e', text: '\u{1F600}'.repeat(2000) }] }).snippets[0];
    a.eq(store.snippetItemBytes(emoji) <= L.MAX_SNIPPET_ITEM_BYTES, true, 'one snippet fits one sync item');
    a.ok(emoji.text.length > 0);
  });

  test('a repeated trigger keeps only its first snippet (triggers ignore capitals)', () => {
    const s = CGP.sanitizeSettings({ snippets: [{ trigger: 'Nice', text: 'one' }, { trigger: 'nice', text: 'two' }] });
    a.deep(s.snippets, [{ trigger: 'Nice', text: 'one' }]);
  });
});

suite('describing a failed Canvas request', (test) => {
  test('a 401 is always a session expiry, worded so the teacher knows to log back in', () => {
    a.eq(CGP.util.isSessionExpiredError({ status: 401 }), true);
    a.ok(/sign back in/i.test(CGP.util.describeApiError({ status: 401 })));
  });

  test('other statuses are not mistaken for a session expiry', () => {
    [403, 429, 500, undefined].forEach((status) => {
      a.eq(CGP.util.isSessionExpiredError({ status }), false, 'status ' + status);
    });
    a.eq(CGP.util.isSessionExpiredError(null), false);
  });

  test('a network failure and a rate limit each get their own specific wording', () => {
    a.ok(/internet connection/i.test(CGP.util.describeApiError({ network: true })));
    a.ok(/slow down|rate limit/i.test(CGP.util.describeApiError({ status: 429 })));
  });

  test('anything else falls back to the caller’s own message, with the status folded in', () => {
    const msg = CGP.util.describeApiError({ status: 422 }, { fallback: 'Could not save this' });
    a.eq(msg, 'Could not save this (Canvas error 422).');
    const noStatus = CGP.util.describeApiError({ message: 'boom' }, { fallback: 'Could not save this' });
    a.eq(noStatus, 'Could not save this: boom.');
    a.eq(CGP.util.describeApiError(null), 'Canvas rejected this request.');
  });
});
