/* Canvas Gradebook+ - Hidden Gems (pure logic): which effect, if any, today.
 *
 * Three rare effects over the Canvas page (drawn by core/hidden-gems-ui.js
 * and src/gems/*.js): snow when it is really snowing around Philadelphia
 * and Malvern (weather.js asks Open-Meteo), Christmas lights in the
 * Christmas season, and autumn leaves in autumn. Real snow shows once on
 * any day it is falling; otherwise one decision a day, made on the first
 * Canvas page of the day, and most days nothing shows.
 *
 * Never on a fresh install: the first QUIET_DAYS days on a computer show
 * nothing at all (a teacher setting the extension up, or taking the welcome
 * tour, is not shown an effect). And the season's effect plays at most once
 * a season: leaves once each autumn, lights once each Christmas season.
 *
 * Pure JS: no DOM and no chrome.* access at load time, so Node unit tests
 * can load and exercise this module directly. */
(function () {
  'use strict';
  var CGP = (globalThis.CGP = globalThis.CGP || {});
  if (CGP.hiddenGems) return;

  var KINDS = ['snow', 'leaves', 'lights'];

  // On a day without snow, the chance that the day's one roll shows the
  // season's effect (lights or leaves), until it has shown once that season.
  // Low, so the one showing lands on some day well into the season.
  var SEASON_CHANCE = 0.15;

  // Days after Hidden Gems first runs on a computer (a fresh install) on
  // which nothing shows, real snow included.
  var QUIET_DAYS = 7;

  /* The WMO weather codes for the Philadelphia / Malvern area (one per
   * place, as Open-Meteo reports them) to { id: 'snow', heavy }, or null
   * when no snow is falling. Snow in either place counts; the heavier
   * reading wins. */
  function snowKind(codes) {
    var list = Array.isArray(codes) ? codes : [codes];
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var c = Number(list[i]);
      if (!isFinite(c)) continue;
      if (!((c >= 71 && c <= 77) || c === 85 || c === 86)) continue;
      var heavy = c === 75 || c === 86;
      if (!best || (heavy && !best.heavy)) best = { id: 'snow', heavy: heavy };
    }
    return best;
  }

  function dayKey(d) {
    var x = d instanceof Date ? d : new Date(d);
    return x.getFullYear() + '-' + ('0' + (x.getMonth() + 1)).slice(-2) + '-' + ('0' + x.getDate()).slice(-2);
  }

  // Christmas season: 1 December to 6 January. Autumn: 22 September to 30 November.
  function isChristmasSeason(d) {
    var m = d.getMonth(), day = d.getDate();
    return m === 11 || (m === 0 && day <= 6);
  }
  function isAutumn(d) {
    var m = d.getMonth(), day = d.getDate();
    return (m === 8 && day >= 22) || m === 9 || m === 10;
  }

  // Whole days from one dayKey to another.
  function daysBetween(fromKey, toKey) {
    var a = String(fromKey).split('-'), b = String(toKey).split('-');
    var t0 = Date.UTC(+a[0], +a[1] - 1, +a[2]), t1 = Date.UTC(+b[0], +b[1] - 1, +b[2]);
    if (!isFinite(t0) || !isFinite(t1)) return Infinity;
    return Math.round((t1 - t0) / 86400000);
  }

  /* Which season an effect belongs to, so it shows once in it: the autumn's
   * year, or the year the Christmas season began (6 January is still the
   * season that began the December before). */
  function seasonKey(id, d) {
    var y = d.getFullYear();
    if (id === 'lights' && d.getMonth() === 0) y -= 1;
    return String(y);
  }

  /* Is this computer still in its first QUIET_DAYS days? A record with no
   * roll at all is a fresh install. A record from before `since` existed
   * (a roll, but no first day) belongs to a teacher who has had the
   * extension a while. */
  function isQuiet(state, now) {
    if (!state || !state.rolledDay) return true;
    if (!state.since) return false;
    return daysBetween(state.since, dayKey(now)) < QUIET_DAYS;
  }

  /* Has today's one roll not been made yet? */
  function rollDue(state, now, opts) {
    var o = opts || {};
    if (o.enabled === false || o.reducedMotion) return false;
    return !state || state.rolledDay !== dayKey(now || new Date());
  }

  /* Has real snow not shown yet today? Snow keeps its own day apart from
   * the roll, so snow that starts after the day's first page still shows,
   * and a failed weather lookup costs nothing. */
  function weatherDue(state, now) {
    return !state || state.weatherDay !== dayKey(now || new Date());
  }

  /* The day's roll: the season's effect on some days, else nothing. */
  function chooseGem(now, rng) {
    var d = now instanceof Date ? now : new Date(now || Date.now());
    var r = typeof rng === 'function' ? rng() : Math.random();
    if (r >= SEASON_CHANCE) return null;
    if (isChristmasSeason(d)) return { id: 'lights', opts: {} };
    if (isAutumn(d)) return { id: 'leaves', opts: {} };
    return null;
  }

  /* What to play now, given the saved state and the weather (null when it
   * could not be read): { pick: { id, opts } | null, state } to save, or
   * null when there is nothing to decide. */
  function decide(state, now, weather, rng) {
    var d = now instanceof Date ? now : new Date(now || Date.now());
    var today = dayKey(d);
    var since = (state && state.since) || (state && state.rolledDay ? null : today);
    var shown = {};
    if (state && state.shown && typeof state.shown === 'object') {
      for (var k in state.shown) if (Object.prototype.hasOwnProperty.call(state.shown, k)) shown[k] = state.shown[k];
    }
    function next(pick, weatherDay) {
      if (pick && pick.id !== 'snow') shown[pick.id] = seasonKey(pick.id, d);
      var st = { rolledDay: today, weatherDay: weatherDay, shown: shown };
      if (since) st.since = since;
      return { pick: pick, state: st };
    }
    // A fresh install, and the days after it: nothing, real snow included.
    if (isQuiet(state, d)) {
      if (!rollDue(state, d) && !weatherDue(state, d)) return null;
      return next(null, today);
    }
    var snow = weather ? snowKind(weather.codes) : null;
    if (snow && weatherDue(state, d)) return next({ id: 'snow', opts: { heavy: snow.heavy } }, today);
    if (!rollDue(state, d)) return null;
    // Snow that already showed today is not rolled for again, and the
    // season's effect plays once a season.
    var pick = snow ? null : chooseGem(d, rng);
    if (pick && shown[pick.id] === seasonKey(pick.id, d)) pick = null;
    return next(pick, (state && state.weatherDay) || null);
  }

  CGP.hiddenGems = {
    KINDS: KINDS,
    SEASON_CHANCE: SEASON_CHANCE,
    QUIET_DAYS: QUIET_DAYS,
    seasonKey: seasonKey,
    isQuiet: isQuiet,
    snowKind: snowKind,
    dayKey: dayKey,
    isChristmasSeason: isChristmasSeason,
    isAutumn: isAutumn,
    rollDue: rollDue,
    weatherDue: weatherDue,
    chooseGem: chooseGem,
    decide: decide
  };
})();
