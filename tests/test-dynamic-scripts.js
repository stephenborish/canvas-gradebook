/* Self-hosted Canvas: the content scripts registered for a granted domain
 * (src/dynamic-scripts.js). One sync at a time, and nothing touched when the
 * registrations already match - so granting a domain (which fires both
 * permissions.onAdded and the options page's message) cannot leave a
 * domain half registered, and a browser start does not take the scripts
 * away while Canvas tabs are being restored. */
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');
const { suite, assert: a } = require('./harness');

const MODULE = pathToFileURL(path.join(__dirname, '..', 'src', 'dynamic-scripts.js')).href;
const tick = () => new Promise((r) => setTimeout(r, 1));

/* A chrome.scripting that behaves like Chrome's: ids are unique, every call
 * is asynchronous, and registering a taken id or removing a missing one
 * rejects the whole call. */
function fakeChrome(origins) {
  const reg = new Map();
  const log = [];
  const perms = { origins: origins.slice() };
  const chrome = {
    permissions: { getAll: async () => ({ origins: perms.origins.slice() }) },
    scripting: {
      getRegisteredContentScripts: async ({ ids }) => { await tick(); return ids.filter((id) => reg.has(id)).map((id) => JSON.parse(JSON.stringify(reg.get(id)))); },
      unregisterContentScripts: async ({ ids }) => {
        await tick();
        if (ids.some((id) => !reg.has(id))) throw new Error('Nonexistent script ID');
        ids.forEach((id) => reg.delete(id));
        log.push('unregister');
      },
      registerContentScripts: async (list) => {
        await tick();
        if (list.some((s) => reg.has(s.id))) throw new Error('Duplicate script ID');
        list.forEach((s) => reg.set(s.id, s));
        log.push('register');
      }
    }
  };
  return { chrome, reg, log, perms };
}

suite('self-hosted Canvas: registering its content scripts', (test) => {
  test('a granted domain gets the whole set; none without one', async () => {
    const { createDynamicScripts, DYNAMIC_IDS } = await import(MODULE);
    const f = fakeChrome(['*://canvas.school.edu/*', 'https://calendar.google.com/*']);
    const res = await createDynamicScripts(f.chrome).sync();
    a.eq(res.registered, 1, 'the calendar site is not a Canvas domain');
    a.deep([...f.reg.keys()].sort(), DYNAMIC_IDS.slice().sort());
    const none = fakeChrome([]);
    a.eq((await createDynamicScripts(none.chrome).sync()).registered, 0);
    a.eq(none.reg.size, 0);
  });

  test('a domain granted as *://host/* gets scripts on its https pages only', async () => {
    const { createDynamicScripts } = await import(MODULE);
    const f = fakeChrome(['*://canvas.school.edu/*']);
    await createDynamicScripts(f.chrome).sync();
    const all = [...f.reg.values()];
    all.forEach((s) => (s.matches || []).concat(s.excludeMatches || []).forEach((m) => {
      a.ok(m.indexOf('https://canvas.school.edu/') === 0, s.id + ': ' + m);
    }));
    a.deep(f.reg.get('cgp-custom-domains-dashboard').matches, ['https://canvas.school.edu/', 'https://canvas.school.edu/?*']);
  });

  test('two syncs at once (permission added + the options page) both succeed, one after the other', async () => {
    const { createDynamicScripts, DYNAMIC_IDS } = await import(MODULE);
    const f = fakeChrome(['*://canvas.school.edu/*']);
    const d = createDynamicScripts(f.chrome);
    const [x, y, z] = await Promise.all([d.sync(), d.sync(), d.sync({ force: true })]);
    [x, y, z].forEach((r) => a.ok(!r.error, 'no error: ' + JSON.stringify(r)));
    a.eq(y.unchanged, true, 'the second found nothing to do');
    a.eq(f.reg.size, DYNAMIC_IDS.length, 'the whole set, once');
  });

  test('a browser start with everything still registered touches nothing', async () => {
    const { createDynamicScripts } = await import(MODULE);
    const f = fakeChrome(['*://canvas.school.edu/*']);
    await createDynamicScripts(f.chrome).sync();
    f.log.length = 0;
    // A new service worker after a restart: a fresh instance, same registrations.
    const res = await createDynamicScripts(f.chrome).sync();
    a.eq(res.unchanged, true);
    a.deep(f.log, [], 'never unregistered, so restored tabs always find the scripts');
  });

  test('an update re-registers even when nothing looks different', async () => {
    const { createDynamicScripts } = await import(MODULE);
    const f = fakeChrome(['*://canvas.school.edu/*']);
    const d = createDynamicScripts(f.chrome);
    await d.sync();
    f.log.length = 0;
    const res = await d.sync({ force: true });
    a.ok(!res.unchanged && !res.error);
    a.eq(f.log[0], 'unregister');
  });

  test('a second domain, or one removed, is registered afresh', async () => {
    const { createDynamicScripts } = await import(MODULE);
    const f = fakeChrome(['*://canvas.school.edu/*']);
    const d = createDynamicScripts(f.chrome);
    await d.sync();
    f.perms.origins.push('*://lms.other.edu/*');
    const res = await d.sync();
    a.eq(res.registered, 2);
    a.ok(f.reg.get('cgp-custom-domains').matches.includes('https://lms.other.edu/courses/*'));
    f.perms.origins = [];
    await d.sync();
    a.eq(f.reg.size, 0, 'nothing left for a domain no longer granted');
  });

  test('a failure is reported, and the next sync still runs', async () => {
    const { createDynamicScripts } = await import(MODULE);
    const f = fakeChrome(['*://canvas.school.edu/*']);
    const d = createDynamicScripts(f.chrome);
    const real = f.chrome.scripting.registerContentScripts;
    f.chrome.scripting.registerContentScripts = async () => { throw new Error('boom'); };
    a.eq((await d.sync()).error, 'boom');
    f.chrome.scripting.registerContentScripts = real;
    const res = await d.sync();
    a.ok(!res.error && res.registered === 1);
  });

  test('the service worker uses it: forced on install and update, plain otherwise', () => {
    const fs = require('fs');
    const bg = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf8');
    a.ok(bg.includes("from './dynamic-scripts.js'"));
    a.ok(/onInstalled[\s\S]{0,900}syncDynamicScripts\(\{ force: true \}\)/.test(bg));
    a.not(/registerContentScripts/.test(bg), 'no second copy of the registration left in background.js');
  });
});

suite('https only: Canvas is never scripted over http', (test) => {
  test('every Canvas pattern in the manifest is https; only the optional grant and textures say *://', () => {
    const fs = require('fs');
    const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
    m.host_permissions.forEach((p) => a.ok(p.indexOf('https://') === 0, 'host permission ' + p));
    m.content_scripts.forEach((cs) => (cs.matches || []).concat(cs.exclude_matches || []).forEach((p) => {
      a.ok(p.indexOf('https://') === 0, 'content script ' + p);
    }));
    a.deep(m.optional_host_permissions, ['*://*/*'], 'the grant a self-hosted domain is asked under is unchanged');
  });
});
