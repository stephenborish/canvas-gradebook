/* Gradebook+ - the content scripts for self-hosted Canvas domains.
 *
 * Self-hosted Canvas gets what *.instructure.com gets from the manifest:
 * the content scripts in the course page, the small frame gate in every
 * frame inside it (comment frames need snippets), the dashboard's scripts,
 * and the page-context bridge in the MAIN world at document_start on
 * gradebook pages, so it can see Canvas's grid being built rather than
 * having to go looking for it afterwards. Chrome keeps them registered
 * across restarts (persistAcrossSessions).
 *
 * sync() brings the registrations in line with the domains granted now.
 * Two rules keep that safe:
 *   - one sync at a time. Granting a domain fires permissions.onAdded AND
 *     the options page's own 'cgp.syncDynamicScripts' message; two runs
 *     unregistering and registering the same ids at once fail part way
 *     ("Duplicate script ID") and can leave a domain with part of the set.
 *   - nothing is touched when the registrations already match. At browser
 *     start they are still registered from the last session; removing them
 *     only to add them back left a moment in which Canvas tabs being
 *     restored loaded without the extension. opts.force (an install or an
 *     update, whose files may have changed) re-registers regardless.
 *
 * Kept apart from background.js so it can be tested with a fake chrome
 * object. */

import { COMMON_JS, GRADING_JS, BOOT_JS, CONTENT_CSS, GRADING_CSS, FRAME_JS, DASHBOARD_JS, DASHBOARD_CSS, isCustomCanvasOrigin, httpsPattern } from './script-manifest.js';

export const DYNAMIC_ID = 'cgp-custom-domains';
export const DYNAMIC_BRIDGE_ID = 'cgp-custom-domains-bridge';
export const DYNAMIC_WATCH_ID = 'cgp-custom-domains-write-watch';
export const DYNAMIC_FRAME_ID = 'cgp-custom-domains-frames';
export const DYNAMIC_GRADING_ID = 'cgp-custom-domains-grading';
export const DYNAMIC_BOOT_ID = 'cgp-custom-domains-boot';
export const DYNAMIC_DASHBOARD_ID = 'cgp-custom-domains-dashboard';
export const DYNAMIC_IDS = [DYNAMIC_ID, DYNAMIC_GRADING_ID, DYNAMIC_BOOT_ID, DYNAMIC_BRIDGE_ID, DYNAMIC_WATCH_ID, DYNAMIC_FRAME_ID, DYNAMIC_DASHBOARD_ID];

function toCoursesPattern(origin) {
  // "https://canvas.school.edu/*" -> "https://canvas.school.edu/courses/*"
  return origin.replace(/\/\*$/, '/courses/*');
}

function toDashboardPatterns(origin) {
  // "https://canvas.school.edu/*" -> the dashboard, Canvas's root page (with or without a query)
  const root = origin.replace(/\/\*$/, '/');
  return [root, root + '?*'];
}

function toGradebookPattern(origin) {
  // "https://canvas.school.edu/*" -> "https://canvas.school.edu/courses/*/gradebook*"
  return origin.replace(/\/\*$/, '/courses/*/gradebook*');
}

function toSpeedGraderPattern(origin) {
  // The gradebook pattern above also matches SpeedGrader's URL, which has no
  // grid for the page-world bridge to work on.
  return origin.replace(/\/\*$/, '/courses/*/gradebook/speed_grader*');
}

/* What should be registered for these granted origins, as registration
 * calls in order: each inner list is one registerContentScripts call (a
 * list registers - and injects - in its own order). */
export function plan(origins) {
  if (!origins.length) return [];
  const page = { runAt: 'document_idle', allFrames: false, persistAcrossSessions: true };   // frames get the gate below
  return [
    [{
      id: DYNAMIC_BRIDGE_ID,
      matches: origins.map(toGradebookPattern),
      excludeMatches: origins.map(toSpeedGraderPattern),
      js: ['src/page/env-bridge.js'],
      world: 'MAIN',
      runAt: 'document_start',
      allFrames: false,
      persistAcrossSessions: true
    }],
    // Canvas's own submission writes, on the gradebook and SpeedGrader both.
    [{
      id: DYNAMIC_WATCH_ID,
      matches: origins.map(toGradebookPattern),
      js: ['src/page/write-watch.js'],
      world: 'MAIN',
      runAt: 'document_start',
      allFrames: false,
      persistAcrossSessions: true
    }],
    // The page's scripts in three groups, as in manifest.json (see
    // script-manifest.js): every course page, grading pages only, then the
    // boot. One call, so they are registered - and injected - in order.
    [
      Object.assign({ id: DYNAMIC_ID, matches: origins.map(toCoursesPattern), js: COMMON_JS, css: CONTENT_CSS }, page),
      Object.assign({ id: DYNAMIC_GRADING_ID, matches: origins.map(toGradebookPattern), js: GRADING_JS, css: GRADING_CSS }, page),
      Object.assign({ id: DYNAMIC_BOOT_ID, matches: origins.map(toCoursesPattern), js: BOOT_JS }, page)
    ],
    [{
      id: DYNAMIC_FRAME_ID,
      matches: origins.map(toCoursesPattern),
      js: FRAME_JS,
      runAt: 'document_idle',
      // Real (same-URL-scheme) frames only: the scripting API's
      // matchOriginAsFallback, which would also reach about:blank frames,
      // only accepts a "/*" path, i.e. every page on the school's domain.
      allFrames: true,
      persistAcrossSessions: true
    }],
    // The dashboard: its own small group (script-manifest.js DASHBOARD_JS).
    [Object.assign({
      id: DYNAMIC_DASHBOARD_ID,
      matches: [].concat.apply([], origins.map(toDashboardPatterns)),
      js: DASHBOARD_JS,
      css: DASHBOARD_CSS
    }, page)]
  ];
}

/* The parts of a registration that say where it runs and what it loads,
 * comparable between what is wanted and what Chrome reports. */
function shape(s) {
  const list = (v) => (Array.isArray(v) ? v.slice() : []);
  return JSON.stringify({
    id: s.id,
    matches: list(s.matches).sort(),
    excludeMatches: list(s.excludeMatches).sort(),
    js: list(s.js),
    css: list(s.css),
    world: s.world || 'ISOLATED',
    runAt: s.runAt || 'document_idle',
    allFrames: !!s.allFrames
  });
}

export function createDynamicScripts(chrome) {
  let chain = Promise.resolve();

  async function run(opts) {
    try {
      const perms = await chrome.permissions.getAll();
      // A class-schedule calendar's site is granted too, and gets no scripts.
      // Granted as "*://host/*"; scripts go to its https pages only.
      const origins = (perms.origins || []).filter(isCustomCanvasOrigin).map(httpsPattern);
      const calls = plan(origins);
      const wanted = [].concat.apply([], calls);
      const existing = await chrome.scripting.getRegisteredContentScripts({ ids: DYNAMIC_IDS }).catch(() => []);
      const result = origins.length ? { registered: origins.length, matches: origins.map(toCoursesPattern) } : { registered: 0 };
      if (!(opts && opts.force) && existing.length === wanted.length) {
        const have = {};
        existing.forEach((s) => { have[s.id] = shape(s); });
        if (wanted.every((s) => have[s.id] === shape(s))) return Object.assign(result, { unchanged: true });
      }
      if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
      for (const call of calls) await chrome.scripting.registerContentScripts(call);
      return result;
    } catch (e) {
      return { error: String(e && e.message) };
    }
  }

  /** Resolves {registered, matches, unchanged?} or {error}; never rejects.
   *  Calls run one after another, never at once. */
  function sync(opts) {
    const p = chain.then(() => run(opts));
    chain = p.catch(() => null);
    return p;
  }

  return { sync };
}
