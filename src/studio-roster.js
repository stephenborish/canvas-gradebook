/* Gradebook+ - Studio's class list, passed between frames of a tab.
 *
 * Studio (a frame on <school>.instructuremedia.com inside a Canvas page)
 * knows who watched a video but not who is in the class. The extension's
 * script in that frame (studio/content.js) asks here with
 * 'cgp.studio.roster'; this asks the Canvas page's own script in the same
 * tab's top frame (studio/canvas-relay.js), which reads the class with the
 * teacher's Canvas session, and passes its answer back.
 *
 * It used to go over window.postMessage, where any script on the Studio
 * page could send the question and read the answer: students' names and
 * emails. Extension messages can only come from the extension's own
 * scripts, so here the asker is checked (a frame, on a Studio site, in a
 * tab) and nothing passes through a page. Nothing is stored. Kept apart
 * from background.js so it can be tested with a fake chrome object.
 *
 * It also answers 'cgp.studio.top': is the page this Studio frame sits in
 * really Canvas? The frame's script answers the Canvas page's questions
 * about Studio videos (who watched each one: names, emails) over
 * window.postMessage, to the top page's origin - and any site can frame a
 * Studio page. location.ancestorOrigins says only which site is on top, not
 * that it is Canvas; the service worker can tell, from the tab's address
 * (readable only on hosts the extension may read): an https page on
 * instructure.com, or on a self-hosted Canvas domain the teacher granted. */

import { isCustomCanvasOrigin } from './script-manifest.js';

export const STUDIO_TOP = 'cgp.studio.top';
export const STUDIO_ROSTER = 'cgp.studio.roster';
export const STUDIO_ROSTER_ASK = 'cgp.studio.roster.ask';
const STUDIO_ORIGIN = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.instructuremedia\.com$/i;

export function createStudioRoster(chrome) {
  /* The extension's own script, in a frame (never the page itself) of a
   * tab, on a Canvas Studio site. */
  function isStudioFrame(sender) {
    if (!sender || sender.id !== chrome.runtime.id || !sender.tab || sender.tab.id === undefined || !sender.frameId) return false;
    try { return STUDIO_ORIGIN.test(new URL(sender.url).origin); } catch (e) { return false; }
  }

  /* The origin of the Canvas page at `url`, or null when it is not one. */
  async function canvasOriginOf(url) {
    let u;
    try { u = new URL(String(url || '')); } catch (e) { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const host = u.hostname.toLowerCase();
    if (host === 'instructure.com' || host.endsWith('.instructure.com')) return u.origin;
    try {
      const perms = await chrome.permissions.getAll();
      const granted = (perms.origins || []).filter(isCustomCanvasOrigin);
      return granted.indexOf('*://' + host + '/*') >= 0 ? u.origin : null;
    } catch (e) { return null; }
  }

  /* 'cgp.studio.top': {ok: true, origin} when the asking Studio frame's tab
   * shows a Canvas page, else {ok: false}. */
  function handleTop(msg, sender, respond) {
    if (!isStudioFrame(sender)) { respond({ ok: false, error: 'refused' }); return false; }
    canvasOriginOf(sender.tab.url).then(
      (origin) => respond(origin ? { ok: true, origin } : { ok: false }),
      () => respond({ ok: false }));
    return true;
  }

  /** chrome.runtime.onMessage handler: returns true when it will answer
   *  asynchronously, as onMessage expects. */
  function handle(msg, sender, respond) {
    if (msg && msg.type === STUDIO_TOP) return handleTop(msg, sender, respond);
    if (!msg || msg.type !== STUDIO_ROSTER) return false;
    if (!isStudioFrame(sender)) { respond({ ok: false, error: 'refused' }); return false; }
    const ask = {
      type: STUDIO_ROSTER_ASK,
      courseName: String(msg.courseName || '').slice(0, 300),
      courseId: /^\d+$/.test(String(msg.courseId || '')) ? String(msg.courseId) : null
    };
    Promise.resolve()
      .then(() => chrome.tabs.sendMessage(sender.tab.id, ask, { frameId: 0 }))
      .then((answer) => respond(answer || { ok: false }), () => respond({ ok: false }));
    return true;
  }

  return { handle, isStudioFrame, canvasOriginOf };
}
