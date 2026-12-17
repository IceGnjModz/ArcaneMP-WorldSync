// tu-worldsync — server. Centrale status van deuren, effecten, puzzels en objecten.
// ArcaneMP verspreidt deuren, objecten en effecten zelf naar wie in de buurt is; deze resource houdt bij wat de stand is.
// De globals van ArcaneMP worden hier één keer opgehaald en doorgegeven, zodat de modules er niet zelf naar zoeken.
"use strict";
const fs = require("fs");
const path = require("path");
const { errText, clone, fail, vec, isVec, shape, space, num } = require("./lib/util");
const { createProximity } = require("./lib/proximity");
const { createStorage } = require("./lib/storage");
const { createCore } = require("./lib/core");
const { createAccess } = require("./lib/access");
const { createInteract } = require("./lib/interact");
const { createBodies } = require("./lib/bodies");
const { createStates } = require("./lib/states");
const { createDoors } = require("./lib/doors");
const { createParticles } = require("./lib/particles");
const { createObjects } = require("./lib/objects");
const { createPuzzles } = require("./lib/puzzles");
const { createAdmin } = require("./lib/admin");
const { createWeather } = require("./lib/weather");
const { createCrowd } = require("./lib/crowd");

const RES = "tu-worldsync";
const ROOT = typeof __dirname !== "undefined" ? path.join(__dirname, "..") : path.resolve("resources", RES);

const native = {
  PlayerManager,
  Vector3: typeof Vector3 !== "undefined" ? Vector3 : null,
  Zone: typeof Zone !== "undefined" ? Zone : null,
  WorldObject: typeof WorldObject !== "undefined" ? WorldObject : null,
  Fx: typeof Fx !== "undefined" ? Fx : null,
  Doors: typeof Doors !== "undefined" ? Doors : null,
  Gates: typeof Gates !== "undefined" ? Gates : null,
  LevelObjects: typeof LevelObjects !== "undefined" ? LevelObjects : null,
  Audio: typeof Audio !== "undefined" ? Audio : null,
};

// ---------------------------------------------------------------- config

const DEFAULTS = {
  debug: false,
  command: "worldsync",
  staff: { group: "admin", minimumGrade: 1 },
  ranges: { door: 10000, particle: 8000, object: 10000, puzzle: 3000, state: 5000 },
  proximity: { scanMs: 500, leaveGraceMs: 2000, groupRange: 1500 },
  network: { batchMs: 100, moveTickMs: 100 },
  storage: { mode: "auto", file: "data/tu-worldsync.json", saveDelayMs: 2000, retryMs: 30000 },
  limits: { entries: 2000, oneShotParticles: 128, cooldownMs: 300 },
  weather: { enabled: true, minMinutes: 20, maxMinutes: 45, staffPauseMinutes: 60, followSeason: true, seasons: {} },
  crowd: { enabled: true, maxRoutes: 40, maxPerRoute: 4, maxTotal: 80, pauseChance: 0.25, thinGameCrowd: true, fullCrowd: 40, hours: {} },
  world: { doors: [], particles: [], objects: [], puzzles: [] },
};
function loadConfig() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8")); }
  catch (e) { console.warn(`[${RES}] config.json onleesbaar, standaardwaarden gebruikt: ${errText(e)}`); }
  const out = { ...DEFAULTS, ...raw };
  for (const k of ["staff", "ranges", "proximity", "network", "storage", "limits", "weather", "crowd", "world"]) {
    out[k] = { ...DEFAULTS[k], ...(raw[k] || {}) };
    // Een tikfout in een getal mag de timers en limieten niet slopen.
    for (const [name, value] of Object.entries(DEFAULTS[k])) {
      if (typeof value !== "number" || (typeof out[k][name] === "number" && out[k][name] >= 0)) continue;
      console.warn(`[${RES}] config ${k}.${name} is geen getal, standaard ${value} gebruikt`);
      out[k][name] = value;
    }
  }
  out.proximity.scanMs = Math.max(100, out.proximity.scanMs);
  out.network.moveTickMs = Math.max(50, out.network.moveTickMs);
  out.storage.retryMs = Math.max(1000, out.storage.retryMs);
  if (!["auto", "mysql", "file", "none"].includes(out.storage.mode)) out.storage.mode = "auto";
  return out;
}

// ---------------------------------------------------------------- opbouw

const config = loadConfig();
const log = {
  info: (m) => console.log(`[${RES}] ${m}`),
  warn: (m) => console.warn(`[${RES}] ${m}`),
  debug: (m) => { if (config.debug) console.log(`[${RES}] [debug] ${m}`); },
};
/** Andere resources elke keer vers opzoeken; een ontbrekende resource geeft een leeg object. */
function imports(name) { try { const api = Imports.get(name); return api && Object.keys(api).length ? api : null; } catch (_) { return null; } }
/** Naar de gedeelde eventbus van de server. Er gaat niets naar clients. */
function emitEvent(name, payload) {
  try { const r = Events.emit(name, payload); if (r && typeof r.catch === "function") r.catch((e) => log.warn(`${name}: ${errText(e)}`)); }
  catch (e) { log.warn(`${name}: ${errText(e)}`); }
}
const startedAt = Date.now();
const metrics = { changes: 0, skipped: 0, messages: 0, bytes: 0, saves: 0, rowsSaved: 0, zones: 0, scans: 0, moves: 0, nativeCalls: 0, errors: 0 };
const ctx = {
  native, config, log, imports, emitEvent, metrics, resource: RES, now: () => Date.now(),
  timers: { setTimeout: (f, n) => setTimeout(f, n), clearTimeout: (t) => clearTimeout(t), setInterval: (f, n) => setInterval(f, n), clearInterval: (t) => clearInterval(t) },
};
const proximity = ctx.proximity = createProximity(ctx);
const storage = ctx.storage = createStorage(ctx, { resource: RES, fs, path });
const core = ctx.core = createCore(ctx);
ctx.access = createAccess(ctx);
const interact = ctx.interact = createInteract(ctx);
const bodies = ctx.bodies = createBodies(ctx);
ctx.notify = (player, description, tone = "inform") => {
  const ui = (imports("tuv-framework") || {}).ui;
  try { if (ui && typeof ui.notify === "function") ui.notify(player, { description, tone }); else player.sendChat(description); } catch (_) {}
};
/** Wwise-geluid op een plek, alleen voor spelers in de buurt. Geen naam of geen Audio: stil. */
ctx.sound = (event, position, where) => {
  if (!event || !position || !native.Audio || typeof native.Audio.playSoundAt !== "function") return;
  try { native.Audio.playSoundAt(String(event), position.x, position.y, position.z, { range: config.ranges.puzzle, virtualWorld: where.world, map: where.map }); } catch (e) { log.warn(`geluid ${event}: ${errText(e)}`); }
};
const doors = ctx.doors = createDoors(ctx);
const particles = ctx.particles = createParticles(ctx);
const objects = ctx.objects = createObjects(ctx);
const puzzles = createPuzzles(ctx);
const world = typeof World !== "undefined" ? World : null;
const weather = ctx.weather = createWeather({ ...ctx, world });
const crowd = createCrowd({ ...ctx, world, Character: typeof Character !== "undefined" ? Character : null });

// ---------------------------------------------------------------- API

const areas = new Map(); // resource -> open gebieden van WatchArea
const api = {
  ...createStates(ctx),
  ...doors.api,
  ...particles.api,
  ...objects.api,
  ...puzzles.api,
  /** Eén registratie met zijn status, of null. */
  Get(kind, id) {
    const e = core.get(kind, id);
    return e ? { kind: e.kind, id: e.id, resource: e.resource, rev: e.rev, persist: e.persist, state: clone(e.state) } : null;
  },
  List(kind) { return [...core.entries.values()].filter((e) => !kind || e.kind === kind).map((e) => api.Get(e.kind, e.id)); },
  Unregister: (kind, id, options) => core.unregister(kind, id, options),
  /** Spelers rond een speler (zonder hemzelf) of een punt, dichtstbijzijnde eerst: [{ player, distance }]. */
  GetNearbyPlayers(target, radius, options) {
    const range = num(radius, config.proximity.groupRange, 1, 10000000, "radius");
    if (isVec(target)) return proximity.near(vec(target), range, options ? space(options) : null);
    const w = target && target.position ? proximity.where(target) : null;
    return w ? proximity.near(w.position, range, w).filter((n) => n.player.id !== target.id) : [];
  },
  GetProximityGroups: (range) => proximity.groupsOf(num(range, config.proximity.groupRange, 1, 10000000, "range")),
  WatchProximityGroups(handler, options) {
    if (typeof handler !== "function") fail("WatchProximityGroups: geef een functie mee");
    const o = options || {};
    return proximity.watchGroups(handler, { range: num(o.range, config.proximity.groupRange, 1, 10000000, "range"), intervalMs: num(o.intervalMs, 1000, 250, 600000, "intervalMs") });
  },
  /** Volgt wie er in een gebied is. Geeft een functie terug die het volgen stopt. */
  WatchArea(def, handlers) {
    const d = def || {}, h = handlers || {};
    if (typeof d.resource !== "string" || !d.resource) fail("WatchArea: geef 'resource' mee (de naam van je eigen resource)");
    const call = (fn) => (typeof fn === "function" ? (id) => fn(id, proximity.byId(id)) : null);
    const watch = proximity.watch(shape(d.shape || { type: "sphere", center: d.position, radius: d.radius }), space(d),
      { onEnter: call(h.onEnter), onLeave: call(h.onLeave), graceMs: num(d.graceMs, 0, 0, 600000, "graceMs") });
    if (!areas.has(d.resource)) areas.set(d.resource, new Set());
    areas.get(d.resource).add(watch);
    return () => { const set = areas.get(d.resource); if (set) set.delete(watch); watch.close(); };
  },
  Status() {
    const entries = {};
    for (const e of core.entries.values()) entries[e.kind] = (entries[e.kind] || 0) + 1;
    return { entries, storage: storage.status(), proximity: proximity.status(), objects: bodies.status(), oneShots: particles.count(), weather: weather.status(), crowd: crowd.status(), metrics: { ...metrics }, uptimeMs: Date.now() - startedAt,
      missing: Object.keys(native).filter((k) => !native[k]) };
  },
};

// ---------------------------------------------------------------- events

/** Nieuwe en oude naam van hetzelfde event; de afhandeling kan tegen dubbel. */
const onAny = (names, fn) => { for (const n of names) Events.on(n, fn); };
onAny(["zoneEntered", "zoneEnter"], proximity.zoneEntered);
onAny(["zoneExited", "zoneExit"], proximity.zoneExited);
onAny(["playerDisconnected", "playerDisconnect"], (player) => { if (player) { objects.release(player.id, player); proximity.disconnect(player.id); interact.forget(player.id); } });
Events.on("playerDied", (player) => { if (player) objects.release(player.id, player); });
Events.on("doorUnlockRequest", doors.unlockRequest);
Events.on("doorUnlocked", doors.unlocked);
Events.on("resourceStart", (name) => { if (name === "arcane-target") interact.rebind(); });
Events.onClient("tu-worldsync:ready", (player) => { if (player) core.resync(player.id); });
Events.on("resourceStop", (name) => {
  if (name && name !== RES) {
    const n = core.removeResource(name);
    for (const w of areas.get(name) || []) w.close();
    areas.delete(name);
    if (n) log.info(`${n} registratie(s) van ${name} opgeruimd`);
    return;
  }
  weather.stop();
  crowd.stop();
  core.stop();
  particles.stop();
  objects.stop();
  interact.stop();
  bodies.stop();
  proximity.stop();
  return storage.stop();
});

for (const [name, fn] of Object.entries(api)) Exports.register(name, fn);
Exports.register("plekken", crowd.plekken);
storage.load(() => core.loaded());
weather.start();
crowd.start();

const admin = createAdmin(ctx, api);
const placed = admin.loadWorld();
const router = admin.commands();
if (router) Events.on("chatCommand", router.handle);
// Andere resources luisteren hiernaar om zich na een herstart van tu-worldsync opnieuw te registreren.
emitEvent("tu-worldsync:ready", {});
log.info(`klaar: ${placed} uit config.json, ${api.Status().missing.length ? `niet beschikbaar op deze server: ${api.Status().missing.join(", ")}` : "alle functies beschikbaar"}`);
