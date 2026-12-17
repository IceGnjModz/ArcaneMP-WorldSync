// tu-worldsync — het weer. De server kiest en ArcaneMP stuurt het naar iedereen, dus elke speler ziet hetzelfde.
// Past bij het seizoen (schooldatum), wisselt vanzelf en wijkt voor staf: wie het weer zelf zet, houdt het een tijd.
"use strict";
const { errText } = require("./util");
const SEASON = [3, 3, 0, 0, 0, 1, 1, 1, 2, 2, 2, 3]; // maand -> 0 lente, 1 zomer, 2 herfst, 3 winter

/** Gewogen keuze, nooit twee keer hetzelfde achter elkaar als er iets anders is. */
function pick(table, previous, random) {
  let list = Object.entries(table || {}).filter(([, w]) => Number(w) > 0);
  if (list.length > 1) list = list.filter(([name]) => name !== previous);
  let at = random() * list.reduce((n, [, w]) => n + Number(w), 0);
  for (const [name, w] of list) { at -= Number(w); if (at < 0) return name; }
  return list.length ? list[list.length - 1][0] : null;
}

function createWeather({ config, log, imports, world, now, timers, random = Math.random }) {
  const c = config.weather;
  let ours = null, nextAt = 0, timer = null, startedAt = 0;
  const env = () => { const w = (imports("tuv-framework") || {}).world; return w && w.environment ? w.environment : world; };
  const span = () => { const lo = Math.max(1, c.minMinutes), hi = Math.max(lo, c.maxMinutes); return (lo + random() * (hi - lo)) * 60000; };

  function month() {
    const school = imports("tuv-school");
    try { const d = school && school.beheer && school.beheer.summary().date; const m = /^\d{4}-(\d\d)-/.exec(d || ""); if (m) return Number(m[1]); } catch (_) { /* school start nog */ }
    if (school && school.beheer && now() - startedAt < 60000) return null; // even wachten tot de schooldatum er is
    return Number(world.month) || 9;
  }
  const season = () => { const m = month(); return m === null ? null : SEASON[(m + 11) % 12]; };

  function step() {
    try {
      const s = season();
      if (s === null) return;
      if (c.followSeason && world.season !== s) { if (env().setSeason(s) !== false) nextAt = 0; }
      if (ours !== null && world.weather !== ours) { // door staf of een andere resource gezet
        ours = world.weather;
        nextAt = now() + c.staffPauseMinutes * 60000;
        log.debug(`weer door iemand anders op ${ours} gezet; automaat wacht ${c.staffPauseMinutes} min`);
        return;
      }
      if (now() < nextAt) return;
      const name = pick((c.seasons || {})[["lente", "zomer", "herfst", "winter"][s]], world.weather, random);
      nextAt = now() + span();
      if (!name) return;
      if (env().setWeather(name)) { ours = world.weather; log.debug(`weer: ${name}`); } else log.warn(`weer "${name}" geweigerd`);
    } catch (e) { log.warn(`weer: ${errText(e)}`); }
  }
  return {
    start() { if (!c.enabled || !world || timer) return false; startedAt = now(); step(); timer = timers.setInterval(step, 10000); return true; },
    stop() { if (timer) timers.clearInterval(timer); timer = null; },
    /** Meteen weer automatisch verder. */
    auto() { ours = null; nextAt = 0; step(); return world ? world.weather : null; },
    status: () => ({ enabled: Boolean(timer), weather: world ? world.weather : null, nextInMinutes: timer ? Math.max(0, Math.round((nextAt - now()) / 60000)) : null }),
  };
}
module.exports = { createWeather, pick };
