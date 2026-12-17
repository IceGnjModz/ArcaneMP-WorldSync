// Nagebootste ArcaneMP-server, gemaakt naar de officiële typings (@hogwartsmp/types 1.17.4).
// Bewust streng: een verkeerd pad, een gewone { x, y, z } als positie of een object als bericht geeft een fout.
"use strict";
const fakeFramework = require("../../../../tuv-framework/test/fake.cjs");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const ROOT = path.join(__dirname, "..");
const PATH = /^\/[^/]+(\/[^/]+)*\/[^/.]+\.[^/.]+$/;
const plain = (v) => JSON.parse(JSON.stringify(v));

function createRuntime({ config = {}, dir, without = [], mysql = null, core = true, target = true, catalog } = {}) {
  const tmp = dir || fs.mkdtempSync(path.join(os.tmpdir(), "tu-worldsync-"));
  let now = 1_800_000_000_000, nextTimer = 1, nextNet = 1000;
  const timers = new Map();
  const setTimer = (fn, ms, every) => { const id = nextTimer++; timers.set(id, { fn, at: now + Math.max(0, ms || 0), every }); return id; };
  const handlers = new Map(), clientHandlers = new Map(), exported = {}, logs = [], notes = [], commands = new Map(), groups = new Map(), seen = [];
  const count = { doors: 0, gates: 0, objects: 0, fx: 0, moves: 0, level: 0 };
  const on = (n, f) => { if (!handlers.has(n)) handlers.set(n, []); handlers.get(n).push(f); };
  const fire = (n, ...a) => { for (const f of [...(handlers.get(n) || [])]) f(...a); };

  // ------------------------------------------------------------ spelers
  const players = new Map();
  const PlayerManager = { getAll: () => [...players.values()], getById: (id) => players.get(id) || null };
  function player(id, pos = { x: 0, y: 0, z: 90 }, extra = {}) {
    const p = {
      id, nickname: `Speler${id}`, accountId: `acc${id}`, house: "Ravenclaw", virtualWorld: 0, area: "Overland", yaw: 0, connected: true,
      position: { ...pos }, sent: [], props: new Map(), chat: [], character: { id: id * 10 },
      emit(n, d) { if (d !== undefined && typeof d !== "string") throw new TypeError("payloadJson"); this.sent.push([n, d]); },
      sendChat(t) { this.chat.push(t); },
      location() { return this.area === null ? null : { areaId: this.area, ...this.position, yaw: this.yaw }; },
      equipProp(model, o) { this.props.set((o && o.key) || "", { model, ...o }); },
      clearProp(key) { this.props.delete(key || ""); },
      ...extra,
    };
    players.set(id, p);
    fire("playerConnected", p); fire("playerConnect", p);
    const ready = clientHandlers.get("tu-worldsync:ready");
    if (ready) ready(p);
    return p;
  }
  function leave(p) { fire("playerDisconnected", p); fire("playerDisconnect", p); p.connected = false; players.delete(p.id); zoneTick(); }

  // ------------------------------------------------------------ zones
  const zones = new Map();
  const inShape = (s, p) => {
    const dx = p.x - s.center.x, dy = p.y - s.center.y, dz = p.z - s.center.z;
    if (s.type === "sphere") return Math.hypot(dx, dy, dz) <= s.radius;
    if (s.type === "cylinder") return dz >= 0 && dz <= s.height && Math.hypot(dx, dy) <= s.radius;
    return Math.abs(dx) <= s.size.x / 2 && Math.abs(dy) <= s.size.y / 2 && Math.abs(dz) <= s.size.z / 2;
  };
  const Zone = {
    create(key, shape, o = {}) {
      if (zones.size >= 4096) throw new Error("4096 zones");
      const z = { key, shape: plain(shape), map: o.map === "Overland" ? "" : o.map || "", world: o.virtualWorld || 0, inside: new Set() };
      zones.set(key, z);
      return z;
    },
    destroy: (key) => zones.delete(key),
  };
  function zoneTick() {
    for (const z of [...zones.values()]) {
      for (const p of players.values()) {
        const area = p.area === "Overland" ? "" : p.area;
        const inside = p.area !== null && area === z.map && p.virtualWorld === z.world && inShape(z.shape, p.position);
        if (inside && !z.inside.has(p.id)) { z.inside.add(p.id); fire("zoneEntered", z, p); fire("zoneEnter", z, p); }
        if (!inside && z.inside.delete(p.id)) { fire("zoneExited", z, p, "left", p.id); fire("zoneExit", z, p, "left", p.id); }
      }
      for (const id of [...z.inside]) if (!players.has(id)) { z.inside.delete(id); fire("zoneExited", z, null, "gone", id); fire("zoneExit", z, null, "gone", id); }
    }
  }

  // ------------------------------------------------------------ objecten en effecten
  class Vector3 { constructor(x, y, z) { if (![x, y, z].every(Number.isFinite)) throw new TypeError("Vector3"); this.x = x; this.y = y; this.z = z; } }
  const objects = new Map(), fx = new Map();
  function entity(store, key, data, kind) {
    let position = { x: data.x || 0, y: data.y || 0, z: data.z || 0 }, rotation = { x: data.pitch || 0, y: data.yaw || 0, z: data.roll || 0 };
    const e = {
      id: nextNet++, key, data: plain(data), virtualWorld: 0, map: "", alive: true,
      get position() { return position; },
      set position(v) { if (!(v instanceof Vector3)) throw new TypeError("position"); position = { x: v.x, y: v.y, z: v.z }; count.moves++; },
      get rotation() { return rotation; },
      set rotation(v) { if (!(v instanceof Vector3)) throw new TypeError("rotation"); rotation = { x: v.x, y: v.y, z: v.z }; },
      setVirtualWorld(w, map) { this.virtualWorld = w; this.map = map; },
      destroy() {
        if (!this.alive) return false;
        this.alive = false;
        if (store.get(key) === e) store.delete(key);
        if (kind === "object") for (const f of [...fx.values()]) if (f.attachedTo === e.id) f.destroy(); // zoals de typings zeggen
        return true;
      },
    };
    if (store.has(key)) store.get(key).destroy();
    store.set(key, e);
    return e;
  }
  const WorldObject = {
    create(key, model, o) {
      if (!PATH.test(model)) throw new TypeError("model");
      count.objects++;
      const e = entity(objects, key, { model, ...o }, "object");
      e.modelPath = model;
      return e;
    },
    destroy(key) { const e = objects.get(key); return e ? e.destroy() : false; },
  };
  const Fx = {
    create(key, p, o) {
      if (!PATH.test(p)) throw new TypeError("fx path");
      count.fx++;
      const e = entity(fx, key, { path: p, ...o }, "fx");
      e.colors = {}; e.attachedTo = 0;
      e.setColor = (n, c) => { e.colors[n] = c; return true; };
      e.attachTo = (t, off) => { if (!t || !t.id) return false; e.attachedTo = t.id; e.offset = off; return true; };
      if (o.ttl) setTimer(() => e.destroy(), o.ttl * 1000);
      return e;
    },
    destroy(key) { const e = fx.get(key); return e ? e.destroy() : false; },
    catalog: () => catalog || [{ category: "magic", name: "TestVonk", path: "/Game/Test/NS_Vonk.NS_Vonk" }],
  };

  // ------------------------------------------------------------ deuren, poorten en het level
  // Alleen genoemde assen wijzigen; null laat los; een selector zonder assen verdwijnt.
  const hold = (store, c, axes) => ({
    set(sel, patch) {
      count[c]++;
      const s = { ...(store.get(sel) || Object.fromEntries(axes.map((a) => [a, null]))), ...plain(patch) };
      if (axes.every((a) => s[a] === null)) store.delete(sel); else store.set(sel, s);
      return true;
    },
    get: (sel) => (store.has(sel) ? { selector: sel, ...store.get(sel) } : null),
  });
  const doors = new Map(), gates = new Map(), allowed = [], hidden = new Set(), sounds = [];
  const Doors = { ...hold(doors, "doors", ["locked", "open", "lockLevel"]), allowUnlock: (p, sel) => { allowed.push([p.id, sel]); return true; } };
  const Gates = hold(gates, "gates", ["locked", "open"]);
  const LevelObjects = { hide: (k) => { count.level++; hidden.add(k); return true; }, show: (k) => { count.level++; return hidden.delete(k); } };
  const Audio = { playSoundAt: (e, x, y, z, o) => { sounds.push({ e, x, y, z, o }); return sounds.length; } };

  // ------------------------------------------------------------ andere resources
  const regs = new Map();
  const imports = {
    "fw-lib": { command: { createRouter: () => ({ register: (n, o, h) => { commands.set(n, { o, h }); return () => true; }, handle: () => {} }) } },
    "fw-ui": { notify: (p, n) => { notes.push([p.id, n.description]); return true; } },
    "hmp-inventory": { inventory: { has: async (p, n, a) => ((p.items || {})[n] || 0) >= (a || 1) } },
  };
  if (core) imports["hmp-core"] = { characters: { active: (p) => p.character }, groups: { has: async (p, k, g = 0) => (groups.has(`${p.id}:${k}`) ? groups.get(`${p.id}:${k}`) : -1) >= g } };
  if (mysql) imports["fw-db"] = mysql;
  const reg = (type) => (spec, options, meta) => { regs.set(meta.id, { type, spec: plain(spec), options: [].concat(options) }); return meta.id; };
  const Target = { addEntity: reg("entity"), addSphereZone: reg("sphere"), addBoxZone: reg("box"), addLevelObject: reg("levelObject"), remove: (id) => regs.delete(id) };
  if (target) imports["arcane-target"] = Target;

  const sandbox = {
    console: { log: (...a) => logs.push(a.join(" ")), warn: (...a) => logs.push(`WARN ${a.join(" ")}`), error: (...a) => logs.push(`ERR ${a.join(" ")}`), debug() {} },
    Events: { on, onClient: (n, f) => clientHandlers.set(n, f), emit: async (n, ...a) => { seen.push([n, ...a]); fire(n, ...a); } },
    Exports: { register: (n, v) => { exported[n] = v; return true; } },
    Imports: fakeFramework({ get: (n) => imports[n] || {} }),
    PlayerManager, Vector3,
    setTimeout: (f, ms) => setTimer(f, ms), clearTimeout: (id) => timers.delete(id),
    setInterval: (f, ms) => setTimer(f, ms, Math.max(1, ms)), clearInterval: (id) => timers.delete(id),
    Date: class extends Date { static now() { return now; } },
  };
  for (const [n, v] of Object.entries({ Zone, WorldObject, Fx, Doors, Gates, LevelObjects, Audio })) if (!without.includes(n)) sandbox[n] = v;

  // ------------------------------------------------------------ laden
  // Eigen config in de tijdelijke map; elke start heeft een eigen module-cache, net als een herstart.
  const configFile = path.join(tmp, "config.json");
  if (!dir || Object.keys(config).length) {
    const base = JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
    fs.writeFileSync(configFile, JSON.stringify({ ...base, ...config, storage: { ...base.storage, file: path.join(tmp, "state.json"), ...(config.storage || {}) } }));
  }
  const fsProxy = { ...fs, readFileSync: (f, ...a) => fs.readFileSync(path.basename(f) === "config.json" ? configFile : f, ...a) };
  const context = vm.createContext(sandbox), cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} };
    cache.set(file, module);
    const req = (n) => (n.startsWith(".") ? load(path.join(path.dirname(file), n.endsWith(".js") ? n : `${n}.js`)) : n === "fs" ? fsProxy : require(n));
    vm.runInContext(`(function(require,module,exports,__dirname){${fs.readFileSync(file, "utf8")}\n})`, context, { filename: file })(req, module, module.exports, path.dirname(file));
    return module.exports;
  }
  load(path.join(ROOT, "server", "main.js"));

  // ------------------------------------------------------------ bediening voor de tests
  const flush = async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r)); };
  /** Laat de klok lopen; ArcaneMP controleert zones tien keer per seconde. */
  async function tick(ms = 100) {
    const end = now + ms;
    while (now < end) {
      now = Math.min(end, now + 50);
      if (now % 100 === 0) zoneTick();
      for (const [id, t] of [...timers]) {
        if (!timers.has(id) || t.at > now) continue;
        if (t.every) t.at = now + t.every; else timers.delete(id);
        t.fn();
        if (ms > 5000) await flush();
      }
      if (ms <= 5000) await new Promise((r) => setImmediate(r));
    }
    await flush();
  }
  /** Doet wat arcane-target doet: canInteract, dan onSelect. Geeft false als de optie niet zichtbaar was. */
  async function pick(p, id, name, hit = {}) {
    const o = regs.get(id) && regs.get(id).options.find((x) => x.name === name);
    if (!o) throw new Error(`optie ${id}/${name} bestaat niet; wel: ${[...regs].map(([k, r]) => `${k}[${r.options.map((x) => x.name)}]`).join(" ")}`);
    const c = { player: p, entity: null, hit: { location: { ...p.position }, ...hit }, distance: 0 };
    if (o.canInteract && (await o.canInteract(c)) !== true) return false;
    await o.onSelect(c);
    await flush();
    return true;
  }
  async function run(p, text) {
    const out = [], [n, ...args] = text.split(" "), c = commands.get(n);
    const g = c.o.guard ? await c.o.guard({ player: p, args }) : true;
    if (g !== true) return [g];
    await c.h({ player: p, args, reply: (t) => out.push(t) });
    await flush();
    return out;
  }
  const synced = (p) => p.sent.filter(([n]) => n === "tu-worldsync:sync").map(([, d]) => JSON.parse(d));
  const intervals = () => [...timers.values()].filter((t) => t.every).length;
  return { api: exported, tmp, fire, player, leave, players, zones, objects, fx, doors, gates, hidden, allowed, sounds, regs, notes, logs, seen, count, groups, imports, Target, Doors,
    commands, timers, clientHandlers, tick, flush, pick, run, synced, intervals, now: () => now, stop: async () => { fire("resourceStop", "tu-worldsync"); await flush(); } };
}
module.exports = { createRuntime, plain };
