// tu-worldsync — gedeelde wandelaars. De menigte van het spel zelf loopt bij elke speler anders en is niet te
// synchroniseren. Deze leerlingen, dorpelingen en spoken zijn van de server: iedereen ziet dezelfde op dezelfde plek.
// Staf zet routes in het spel neer (F7 > Plekken). Hoe meer wandelaars, hoe dunner de eigen menigte van het spel.
"use strict";
const { errText } = require("./util");
const KINDS = { leerling: { label: "Leerlingen", icon: "🎓" }, dorpeling: { label: "Dorpelingen", icon: "🧑‍🌾" }, spook: { label: "Spoken", icon: "👻" } };
const MAX_POINTS = 32; // heen en terug past dan in de 64 punten van ArcaneMP
const range = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);
// Allemaal gecontroleerd met Character.isAllowed en isMovable op ArcaneMP 1.17.4.
const LOOKS = {
  leerling: ["Gryffindor", "Hufflepuff", "Ravenclaw", "Slytherin"].flatMap((h) => [...range(`T3Student${h}Female`, 8), ...range(`T3Student${h}Male`, 8)]),
  dorpeling: [...range("T3TownspersonFemale", 13), ...range("T3TownspersonMale", 14), ...range("T3YoungChildFemale", 6), ...range("T3YoungChildMale", 6)],
  spook: [...range("T3GhostFemale", 3), ...range("T3GhostMale", 3)],
};
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** De hele ronde: een gesloten route gaat rond, een open route heen en terug. */
function circuit(points) {
  if (points.length < 3 || dist(points[0], points[points.length - 1]) > 800) return [...points, ...points.slice(1, -1).reverse()];
  return points;
}

function createCrowd({ config, log, imports, Character, world, timers, random = Math.random }) {
  const c = config.crowd;
  const routes = new Map(), alive = new Map(); // id -> { kind, map, points }, id -> [key]
  let timer = null, nextId = 1, loaded = false, density = null, tail = Promise.resolve();
  const storage = () => { const o = (imports("tu-locaties") || {}).opslag; return o && typeof o.load === "function" ? o : null; };

  async function save() {
    const o = storage();
    if (!o) return false;
    tail = tail.catch(() => {}).then(() => o.save("tu-worldsync", { routes: [...routes].map(([id, r]) => ({ id, ...r })) }));
    try { await tail; return true; } catch (e) { log.warn(`routes niet bewaard: ${errText(e)}`); return false; }
  }

  function walkersFor(route) { return route.points.length < 2 ? 1 : Math.max(1, Math.min(c.maxPerRoute, Math.round(route.points.length / 3))); }
  function isAwake(kind) {
    const h = (c.hours || {})[kind];
    if (!h || !world) return true;
    return h[0] <= h[1] ? world.hour >= h[0] && world.hour < h[1] : world.hour >= h[0] || world.hour < h[1];
  }
  function clear(id) {
    for (const key of alive.get(id) || []) { try { Character.destroy(key); } catch (_) { /* al weg */ } }
    alive.delete(id);
  }
  function spawn(id, route) {
    clear(id);
    const keys = [], path = circuit(route.points), n = walkersFor(route), pool = LOOKS[route.kind];
    let total = 0;
    for (const list of alive.values()) total += list.length;
    for (let i = 0; i < n && total + i < c.maxTotal; i++) {
      const key = `tu-worldsync:loper:${id}:${i}`, at = Math.floor((i * path.length) / n), look = pool[Math.floor(random() * pool.length)];
      const turn = [...path.slice(at), ...path.slice(0, at)];
      try {
        const ch = Character.create(key, look, { x: turn[0].x, y: turn[0].y, z: turn[0].z, yaw: turn[0].yaw || 0 });
        if (!ch) continue;
        keys.push(key);
        ch.setVirtualWorld(0, route.map || "");
        // Iedereen begint ergens anders op de route en blijft soms even staan, anders loopt het in colonne.
        if (turn.length > 1) ch.moveAlong([...turn.slice(1), turn[0]].map((p) => ({ x: p.x, y: p.y, z: p.z, wait: random() < c.pauseChance ? 2 + Math.round(random() * 8) : 0 })), { gait: "walk", loop: "loop" });
      } catch (e) { log.warn(`wandelaar ${look}: ${errText(e)}`); }
    }
    alive.set(id, keys);
  }

  /** Maakt de eigen menigte van het spel dunner naarmate er meer gedeelde wandelaars zijn. */
  function thin(restore = false) {
    const w = (imports("tuv-framework") || {}).world;
    if (!c.thinGameCrowd || !w || !w.policy) return;
    let walkers = 0;
    for (const list of alive.values()) walkers += list.length;
    const share = restore ? 1 : Math.max(0, Math.round((1 - walkers / Math.max(1, c.fullCrowd)) * 10) / 10);
    if (share === density || (density === null && share === 1)) return;
    try { const was = w.policy.current().population || {}; w.policy.set({ population: { ...was, density: share } }); density = share; } catch (e) { log.warn(`menigte van het spel: ${errText(e)}`); }
  }

  function step() {
    for (const [id, route] of routes) {
      const want = isAwake(route.kind), has = alive.has(id);
      if (want && !has) spawn(id, route);
      if (!want && has) clear(id);
    }
    thin();
  }

  async function load() {
    const o = storage();
    if (!o) { loaded = true; return; }
    try {
      const data = await o.load("tu-worldsync");
      for (const r of (data && data.routes) || []) {
        if (!KINDS[r.kind] || !Array.isArray(r.points) || !r.points.length) continue;
        routes.set(Number(r.id), { kind: r.kind, map: r.map || "", points: r.points.slice(0, MAX_POINTS) });
        nextId = Math.max(nextId, Number(r.id) + 1);
      }
      loaded = true;
      step();
    } catch (e) { log.warn(`routes laden mislukt, nieuwe poging volgt: ${errText(e)}`); timers.setTimeout(load, 30000); }
  }

  function here(player) {
    const l = player.location && player.location();
    if (!l) throw new Error("Je bent onderweg; probeer het zo nog eens.");
    const r = (n) => Math.round(n * 10) / 10;
    return { map: l.areaId === "Overland" ? "" : l.areaId || "", point: { x: r(l.x), y: r(l.y), z: r(l.z), yaw: Math.round(player.yaw || l.yaw || 0) } };
  }
  const kept = (ok, text) => (ok ? text : `${text} Let op: dit is NIET bewaard (tu-locaties of de database werkt niet) en verdwijnt bij een herstart.`);
  const routeOf = (id) => { const m = /^route:(\d+)$/.exec(String(id)), r = m && routes.get(Number(m[1])); if (!r) throw new Error("Deze route bestaat niet meer."); return [Number(m[1]), r]; };
  const usable = () => { if (!Character || !c.enabled) throw new Error("Wandelaars staan uit."); if (!loaded) throw new Error("De routes zijn nog niet geladen; probeer het zo nog eens."); };

  const plekken = Object.freeze({
    title: "Wandelaars (voor iedereen gelijk)", icon: "🚶",
    list: () => [
      ...[...routes].map(([id, r]) => ({ id: `route:${id}`, label: `${KINDS[r.kind].icon} Route ${id}: ${r.points.length} punt${r.points.length === 1 ? "" : "en"}, ${walkersFor(r)} ${walkersFor(r) === 1 ? "wandelaar" : "wandelaars"} (hier zetten = volgend punt)`, placed: true })),
      ...Object.entries(KINDS).map(([kind, k]) => ({ id: `new:${kind}`, label: `${k.icon} Nieuwe route: ${k.label.toLowerCase()}`, placed: false, extra: true })),
    ],
    async place(player, id) {
      usable();
      const { map, point } = here(player), fresh = /^new:(\w+)$/.exec(String(id));
      if (fresh) {
        if (!KINDS[fresh[1]]) throw new Error("Onbekende soort.");
        if (routes.size >= c.maxRoutes) throw new Error(`Er kunnen hoogstens ${c.maxRoutes} routes zijn.`);
        const n = nextId++;
        routes.set(n, { kind: fresh[1], map, points: [point] });
        step();
        return kept(await save(), `Route ${n} begint hier. Loop naar het volgende punt (in een rechte lijn, zonder muur ertussen) en kies "Route ${n}" om het toe te voegen.`);
      }
      const [n, r] = routeOf(id);
      if (r.points.length >= MAX_POINTS) throw new Error(`Een route heeft hoogstens ${MAX_POINTS} punten.`);
      if (r.map !== map) throw new Error("Dit punt ligt in een ander gebied dan de rest van de route.");
      if (dist(r.points[r.points.length - 1], point) < 100) throw new Error("Dit punt ligt bijna op het vorige. Loop iets verder.");
      r.points.push(point);
      clear(n); step();
      return kept(await save(), `Punt ${r.points.length} van route ${n} gezet. Eindig bij het begin voor een rondje; anders lopen ze heen en terug.`);
    },
    async clear(id) {
      usable();
      const [n] = routeOf(id);
      clear(n); routes.delete(n); thin();
      return kept(await save(), `Route ${n} is weg.`);
    },
  });

  return {
    plekken,
    start() { if (!c.enabled || !Character) return false; load(); timer = timers.setInterval(() => { if (loaded) step(); }, 10000); return true; },
    stop() { if (timer) timers.clearInterval(timer); timer = null; for (const id of [...alive.keys()]) clear(id); if (density !== null) thin(true); },
    status: () => ({ routes: routes.size, walkers: [...alive.values()].reduce((n, l) => n + l.length, 0), gameCrowd: density === null ? 1 : density }),
  };
}
module.exports = { createCrowd, circuit, LOOKS };
