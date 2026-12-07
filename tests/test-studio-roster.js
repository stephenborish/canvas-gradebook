/* Studio's class list: asked for and answered by extension messaging only.
 *
 * It used to travel over window.postMessage between the Studio frame and
 * the Canvas page, where any script on the Studio page could ask for it and
 * read the answer (students' names and emails). Now studio/content.js asks
 * the service worker (studio-roster.js), which checks the asker and asks the
 * Canvas page's own script (studio/canvas-relay.js) in the same tab. */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { pathToFileURL } = require('url');
const { suite, assert: a } = require('./harness');

const ROOT = path.join(__dirname, '..');
const MODULE = pathToFileURL(path.join(ROOT, 'src', 'studio-roster.js')).href;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function fakeChrome(answer) {
  const asked = [];
  return {
    asked,
    chrome: {
      runtime: { id: 'ext' },
      tabs: {
        sendMessage: async (tabId, msg, opts) => {
          asked.push({ tabId, msg, opts });
          if (answer instanceof Error) throw answer;
          return answer;
        }
      }
    }
  };
}

const studioFrame = { id: 'ext', tab: { id: 7 }, frameId: 3, url: 'https://school.instructuremedia.com/lti/launch' };

function call(r, msg, sender) {
  return new Promise((resolve) => {
    const async = r.handle(msg, sender, resolve);
    if (async === false) setTimeout(() => resolve(undefined), 5);
  });
}

suite('Studio class list: the service worker hop', (test) => {
  test('a Studio frame\'s ask goes to its own tab\'s top frame, and the answer comes back', async () => {
    const { createStudioRoster, STUDIO_ROSTER, STUDIO_ROSTER_ASK } = await import(MODULE);
    const f = fakeChrome({ ok: true, courseId: '5', students: [{ id: '1', name: 'A', email: 'a@x.edu' }] });
    const res = await call(createStudioRoster(f.chrome), { type: STUDIO_ROSTER, courseName: 'Bio', courseId: '5' }, studioFrame);
    a.eq(res.ok, true);
    a.eq(res.students.length, 1);
    a.eq(f.asked.length, 1);
    a.eq(f.asked[0].tabId, 7, 'the asking frame\'s own tab');
    a.deep(f.asked[0].opts, { frameId: 0 }, 'the Canvas page itself, not another frame');
    a.deep(f.asked[0].msg, { type: STUDIO_ROSTER_ASK, courseName: 'Bio', courseId: '5' });
  });

  test('refused unless the asker is the extension, in a frame, on a Studio site', async () => {
    const { createStudioRoster, STUDIO_ROSTER } = await import(MODULE);
    const f = fakeChrome({ ok: true, students: [] });
    const r = createStudioRoster(f.chrome);
    const bad = [
      Object.assign({}, studioFrame, { id: 'other-extension' }),
      Object.assign({}, studioFrame, { frameId: 0 }),
      Object.assign({}, studioFrame, { tab: undefined }),
      Object.assign({}, studioFrame, { url: 'https://evil.example.com/' }),
      Object.assign({}, studioFrame, { url: 'https://instructuremedia.com.evil.com/' }),
      Object.assign({}, studioFrame, { url: 'http://school.instructuremedia.com/' }),
      Object.assign({}, studioFrame, { url: 'not a url' }),
      null
    ];
    for (const s of bad) {
      const res = await call(r, { type: STUDIO_ROSTER }, s);
      a.ok(!res || res.ok === false, 'refused: ' + JSON.stringify(s));
    }
    a.eq(f.asked.length, 0, 'the Canvas page was never asked');
  });

  test('the course id must be a number; the name is capped', async () => {
    const { createStudioRoster, STUDIO_ROSTER } = await import(MODULE);
    const f = fakeChrome({ ok: true, students: [] });
    await call(createStudioRoster(f.chrome), { type: STUDIO_ROSTER, courseName: 'x'.repeat(1000), courseId: '5; drop' }, studioFrame);
    a.eq(f.asked[0].msg.courseId, null);
    a.eq(f.asked[0].msg.courseName.length, 300);
  });

  test('no Canvas page script to answer: a plain failure, never a throw', async () => {
    const { createStudioRoster, STUDIO_ROSTER } = await import(MODULE);
    const f = fakeChrome(new Error('Receiving end does not exist.'));
    const res = await call(createStudioRoster(f.chrome), { type: STUDIO_ROSTER }, studioFrame);
    a.eq(res.ok, false);
  });

  test('the service worker routes the message to it', () => {
    const bg = read('src/background.js');
    a.ok(bg.includes("from './studio-roster.js'"));
    a.ok(/msg\.type === STUDIO_ROSTER \|\| msg\.type === STUDIO_TOP\)\) return studioRoster\.handle\(msg, sender, respond\)/.test(bg));
  });
});

suite('Studio frame: answers only a page the extension confirms is Canvas', (test) => {
  function topChrome(granted) {
    const f = fakeChrome({ ok: true });
    f.chrome.permissions = { getAll: async () => ({ origins: granted || [] }) };
    return f;
  }
  const inTab = (url) => Object.assign({}, studioFrame, { tab: { id: 7, url } });

  test('a Studio frame in a Canvas tab: confirmed, with the tab\'s origin', async () => {
    const { createStudioRoster, STUDIO_TOP } = await import(MODULE);
    const r = createStudioRoster(topChrome(['*://canvas.school.edu/*']).chrome);
    const yes = await call(r, { type: STUDIO_TOP }, inTab('https://school.instructure.com/courses/5/gradebook'));
    a.deep(yes, { ok: true, origin: 'https://school.instructure.com' });
    const own = await call(r, { type: STUDIO_TOP }, inTab('https://canvas.school.edu/courses/5'));
    a.deep(own, { ok: true, origin: 'https://canvas.school.edu' }, 'a self-hosted Canvas domain the teacher granted');
  });

  test('any other top page, or no readable address, is refused', async () => {
    const { createStudioRoster, STUDIO_TOP } = await import(MODULE);
    // A class-schedule calendar's site is granted as https://host/*: not Canvas.
    const r = createStudioRoster(topChrome(['https://calendar.google.com/*', '*://*/*']).chrome);
    const urls = [
      'https://evil.example.com/', 'https://instructure.com.evil.com/', 'http://school.instructure.com/courses/5',
      'https://calendar.google.com/x', 'https://u:p@school.instructure.com/', undefined, 'not a url'
    ];
    for (const u of urls) {
      const res = await call(r, { type: STUDIO_TOP }, inTab(u));
      a.eq(res.ok, false, 'refused: ' + u);
    }
    const notStudio = await call(r, { type: STUDIO_TOP }, Object.assign(inTab('https://school.instructure.com/'), { url: 'https://evil.example.com/' }));
    a.eq(notStudio.ok, false, 'only a Studio frame may ask');
  });

  /* studio/content.js in a frame whose top page is `top`; the service
   * worker answers the top check with `answer`. Returns what was posted to
   * the top page. */
  function loadStudio(top, answer) {
    const listeners = [];
    const posted = [];
    const asked = [];
    const topWin = { postMessage: (msg, origin) => posted.push({ msg, origin }) };
    const doc = { addEventListener() {}, readyState: 'loading', documentElement: {}, querySelector: () => null, querySelectorAll: () => [] };
    const ctx = {
      location: { origin: 'https://school.instructuremedia.com', href: 'https://school.instructuremedia.com/lti', ancestorOrigins: [top] },
      document: doc,
      chrome: { runtime: { sendMessage: (msg, cb) => { asked.push(msg); setTimeout(() => cb(answer), 0); }, lastError: undefined } },
      addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
      postMessage() {},
      setTimeout, clearTimeout, Promise, String, Object, RegExp, Array, JSON, Math, Date, Number, Error,
      MutationObserver: function () { this.observe = () => {}; }
    };
    ctx.window = ctx; ctx.self = ctx; ctx.top = topWin; ctx.globalThis = ctx;
    ctx.CGP = { studioClass: null };
    vm.runInNewContext(read('src/studio/content.js'), ctx);
    const send = (data, origin, source) => listeners.forEach((fn) => fn({ data, origin, source: source || topWin }));
    return { send, posted, asked, ctx };
  }
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const ask = { source: 'cgp-canvas-ask', type: 'courseVideos', id: 'v1', courseName: 'Bio' };

  test('a question from a confirmed Canvas page is answered', async () => {
    const s = loadStudio('https://school.instructure.com', { ok: true, origin: 'https://school.instructure.com' });
    s.send(ask, 'https://school.instructure.com');
    await settle();
    a.deep(s.asked, [{ type: 'cgp.studio.top' }]);
    a.eq(s.posted.length, 1, 'answered');
    a.eq(s.posted[0].origin, 'https://school.instructure.com');
    a.eq(s.posted[0].msg.source, 'cgp-studio-videos');
  });

  test('a site framing Studio gets no answer and no hello', async () => {
    const s = loadStudio('https://evil.example.com', { ok: false });
    s.send(ask, 'https://evil.example.com');
    s.send({ source: 'cgp-studio-watch', kind: 'auth-ready', key: '1' }, 'https://school.instructuremedia.com', s.ctx);
    await settle();
    a.eq(s.posted.length, 0, 'nothing posted to the framing site');
  });

  test('a "no" is asked again (a domain granted later); a "yes" is kept', async () => {
    const s = loadStudio('https://canvas.school.edu', { ok: false });
    s.send(ask, 'https://canvas.school.edu');
    await settle();
    a.eq(s.posted.length, 0);
    // The teacher grants the domain: the service worker now says yes.
    s.ctx.chrome.runtime.sendMessage = (msg, cb) => { s.asked.push(msg); setTimeout(() => cb({ ok: true, origin: 'https://canvas.school.edu' }), 0); };
    s.send(ask, 'https://canvas.school.edu');
    await settle();
    a.eq(s.posted.length, 1, 'asked again, and answered');
    s.send(ask, 'https://canvas.school.edu');
    await settle();
    a.eq(s.asked.length, 2, 'the yes is kept: not asked a third time');
  });

  test('a confirmation for another origin does not count', async () => {
    const s = loadStudio('https://evil.example.com', { ok: true, origin: 'https://school.instructure.com' });
    s.send(ask, 'https://evil.example.com');
    await settle();
    a.eq(s.posted.length, 0);
  });
});

suite('Studio class list: the Canvas page answers the service worker only', (test) => {
  function loadRelay(opts) {
    const listeners = [];
    const ctx = {
      location: { pathname: '/courses/5/external_tools/9', origin: 'https://x.instructure.com' },
      chrome: { runtime: { id: 'ext', onMessage: { addListener: (fn) => listeners.push(fn) } } },
      window: null,
      CGP: {
        util: { describeApiError: () => 'failed' },
        CanvasApi: function () {
          this.teachingCourses = () => Promise.resolve([{ id: '5', name: 'Bio', workflow_state: 'available' }]);
          this.courseRoster = () => Promise.resolve([{ id: '1', name: 'Ann', sortable_name: 'Ann', email: 'ann@x.edu', login_id: 'ann' }]);
        }
      },
      Promise, String, Object, RegExp
    };
    ctx.window = ctx;
    ctx.self = ctx; ctx.top = ctx;
    ctx.globalThis = ctx;
    vm.runInNewContext(read('src/studio/canvas-relay.js'), ctx);
    return { listeners, ctx };
  }

  test('answers the service worker (no tab) with the class', async () => {
    const { listeners } = loadRelay();
    a.eq(listeners.length, 1);
    const res = await new Promise((resolve) => {
      a.eq(listeners[0]({ type: 'cgp.studio.roster.ask', courseName: 'Bio', courseId: '5' }, { id: 'ext' }, resolve), true);
    });
    a.eq(res.ok, true);
    a.eq(res.courseId, '5');
    a.eq(res.students[0].email, 'ann@x.edu');
  });

  test('ignores a content script in some tab, another extension, and other messages', () => {
    const { listeners } = loadRelay();
    let answered = false;
    const respond = () => { answered = true; };
    a.eq(listeners[0]({ type: 'cgp.studio.roster.ask' }, { id: 'ext', tab: { id: 1 } }, respond), false);
    a.eq(listeners[0]({ type: 'cgp.studio.roster.ask' }, { id: 'other' }, respond), false);
    a.eq(listeners[0]({ type: 'something.else' }, { id: 'ext' }, respond), false);
    a.not(answered);
  });

  test('neither side uses window.postMessage for the class list any more', () => {
    const relay = read('src/studio/canvas-relay.js');
    const studio = read('src/studio/content.js');
    a.not(/addEventListener\('message'/.test(relay), 'the Canvas page no longer listens to frames for it');
    a.not(/cgp-studio-ask|cgp-canvas-relay/.test(relay + studio), 'the old postMessage names are gone');
    a.ok(/runtime\.sendMessage\(\{ type: ROSTER_MESSAGE/.test(studio), 'Studio asks through the extension');
  });
});
