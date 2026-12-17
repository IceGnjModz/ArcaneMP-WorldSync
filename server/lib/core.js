// tu-worldsync — de centrale status. Elk ding heeft één status onder "soort:id". Alleen echte wijzigingen gaan door naar
// de game, de opslag, de eventbus en (op verzoek) naar clients in het gebied.
"use strict";
const { fail, id: checkId, num, ms, space, equal, clone, errText, shape } = require("./util");

const LABELS = { door: "deur", particle: "effect", object: "object", puzzle: "puzzel", state: "status" };

function createCore(ctx) {
  const { timers, log, config, proximity, storage, metrics } = ctx;
  const entries = new Map();  // "soort:id" -> entry
  const modules = new Map();  // soort -> { apply, remove, restore, persist }
  const listeners = new Set();

  function emit(type, entry, info) {
    for (const l of [...listeners]) try { l(type, entry, info); } catch (e) { log.warn(`${type} ${entry.key}: ${errText(e)}`); }
  }
  function guard(what, fn) { try { return fn(); } catch (e) { metrics.errors++; log.warn(`${what}: ${errText(e)}`); return undefined; } }

  // ------------------------------------------------------------ naar clients, alleen voor wie erom vraagt
  const pending = new Map(); // speler-id -> Map(sleutel -> entry, of null bij weggaan)
  let clientTimer = null;
  function queue(playerId, key, entry) {
    if (!pending.has(playerId)) pending.set(playerId, new Map());
    pending.get(playerId).set(key, entry);
    if (!clientTimer) clientTimer = timers.setTimeout(flushClients, config.network.batchMs);
  }
  function flushClients() {
    clientTimer = null;
    const texts = new Map(); // elke status hoeft maar één keer naar JSON
    for (const [playerId, items] of pending) {
      const player = proximity.byId(playerId);
      if (!player) continue;
      const set = [], gone = [];
      for (const [key, entry] of items) {
        if (!entry) { gone.push(key); continue; }
        if (!texts.has(key)) texts.set(key, JSON.stringify([entry.kind, entry.id, entry.rev, clientState(entry)]));
        set.push(texts.get(key));
      }
      const text = `{"s":[${set.join(",")}],"r":${JSON.stringify(gone)}}`;
      try { player.emit("tu-worldsync:sync", text); metrics.messages++; metrics.bytes += text.length; }
      catch (e) { log.debug(`sturen naar ${playerId}: ${errText(e)}`); }
    }
    pending.clear();
  }
  function clientState(entry) {
    const fields = entry.client.fields;
    return fields ? Object.fromEntries(fields.filter((f) => f in entry.state).map((f) => [f, entry.state[f]])) : entry.state;
  }
  function openClient(entry) {
    if (!entry.client) return;
    entry.watch = proximity.watch(entry.client.shape, entry.space, {
      graceMs: config.proximity.leaveGraceMs,
      onEnter: (p) => queue(p, entry.key, entry),
      onLeave: (p) => queue(p, entry.key, null),
    });
  }
  function closeClient(entry) {
    if (!entry.watch) return;
    for (const p of entry.watch.players) queue(p, entry.key, null);
    entry.watch.close();
    entry.watch = null;
  }
  /** De client van een speler is (opnieuw) gestart: geef alles wat nu in zijn buurt is. */
  function resync(playerId) {
    for (const e of entries.values()) if (e.watch && e.watch.players.has(playerId)) queue(playerId, e.key, e);
  }

  // ------------------------------------------------------------ registreren
  function define(kind, module) { modules.set(kind, module); }
  function persist(entry) {
    if (!entry.persist) return;
    const value = modules.get(entry.kind).persist(entry.state, entry);
    const before = storage.saved.get(entry.key);
    if (before === undefined ? equal(value, entry.initialSaved) : equal(before, value)) return; // niets nieuws te bewaren
    storage.put(entry.key, clone(value));
  }
  function restore(entry) {
    const raw = entry.persist && storage.saved.get(entry.key);
    if (!raw) return null;
    const patch = guard(`bewaarde status van ${entry.key}`, () => modules.get(entry.kind).restore(clone(raw), entry));
    return patch ? { ...entry.initial, ...patch } : null;
  }

  /**
   * Registreert iets. Dezelfde resource mag een id opnieuw registreren (vervangt de oude, de status blijft);
   * een andere resource niet.
   */
  function register(kind, raw, def, initial) {
    const id = checkId(raw.id), key = `${kind}:${id}`, label = LABELS[kind];
    const resource = typeof raw.resource === "string" && raw.resource ? raw.resource : fail(`${label} '${id}': geef 'resource' mee (de naam van je eigen resource)`);
    const old = entries.get(key);
    if (old && old.resource !== resource) fail(`${label} '${id}' is al van resource '${old.resource}'`);
    if (!old && entries.size >= config.limits.entries) fail(`maximum van ${config.limits.entries} registraties bereikt (limits.entries)`);
    if (def.prepare) def.prepare(key); // laatste controles die van andere registraties afhangen
    const entry = {
      key, kind, id, resource, def, space: space(raw), initial, rev: 0, removed: false, watch: null, ttlTimer: null,
      persist: raw.persist === undefined ? Boolean(def.persistDefault) : Boolean(raw.persist),
      onChange: typeof raw.onChange === "function" ? raw.onChange : null,
    };
    const ttl = ms(raw.ttlMs, 0, "ttlMs");
    if (ttl && entry.persist && raw.persist) fail(`${label} '${id}': ttlMs en persist gaan niet samen`);
    if (ttl) entry.persist = false;
    if (raw.client) {
      const c = raw.client === true ? {} : raw.client;
      const center = c.center || def.position || fail(`${label} '${id}': 'client' heeft een 'position' of 'client.center' nodig`);
      entry.client = {
        shape: shape({ type: "sphere", center, radius: num(c.radius, config.ranges[kind], 1, 200000, "client.radius") }),
        fields: Array.isArray(c.fields) ? c.fields.map(String) : null,
      };
    }
    entry.initialSaved = modules.get(kind).persist(initial, entry);
    const carried = old && modules.get(kind).restore(clone(modules.get(kind).persist(old.state, old)), entry);
    if (old) drop(old, { replacing: true });
    entry.state = restore(entry) || (carried ? { ...initial, ...carried } : clone(initial));
    if (old) entry.rev = old.rev + 1;
    entries.set(key, entry);
    guard(key, () => modules.get(kind).apply(entry, null, "register"));
    openClient(entry);
    if (ttl) entry.ttlTimer = timers.setTimeout(() => unregister(kind, id), ttl);
    emit("registered", entry);
    return id;
  }
  function drop(entry, { replacing = false } = {}) {
    entry.removed = true;
    if (entry.ttlTimer) timers.clearTimeout(entry.ttlTimer);
    closeClient(entry);
    guard(entry.key, () => modules.get(entry.kind).remove(entry, replacing));
    entries.delete(entry.key);
    emit("removed", entry, { replacing });
  }
  /** Haalt iets weg. De bewaarde status blijft, tenzij 'forget'. */
  function unregister(kind, id, { forget = false } = {}) {
    const key = `${kind}:${id}`, entry = entries.get(key);
    if (entry) drop(entry);
    if (forget) storage.remove(key);
    return Boolean(entry);
  }
  function removeResource(name) {
    const mine = [...entries.values()].filter((e) => e.resource === name);
    for (const e of mine) if (!e.removed) drop(e);
    return mine.length;
  }

  // ------------------------------------------------------------ wijzigen
  /** Past een status aan. Geeft false als er niets verandert; dan gaat er ook niets de deur uit. */
  function set(entry, patch, info = {}) {
    if (entry.removed) return false;
    const next = info.replace ? patch : { ...entry.state, ...patch };
    if (equal(next, entry.state)) { metrics.skipped++; return false; }
    const previous = entry.state;
    entry.state = next;
    entry.rev++;
    metrics.changes++;
    log.debug(`${entry.key} r${entry.rev} ${JSON.stringify(patch)}${info.cause ? ` (${info.cause})` : ""}`);
    guard(entry.key, () => modules.get(entry.kind).apply(entry, previous, info.cause || "set"));
    if (entry.removed) return true;
    persist(entry);
    if (entry.watch) for (const p of entry.watch.players) queue(p, entry.key, entry);
    const change = { kind: entry.kind, id: entry.id, resource: entry.resource, state: clone(entry.state), previous: clone(previous), rev: entry.rev, cause: info.cause || "set", playerId: info.player ? info.player.id : null };
    if (entry.onChange) guard(`onChange van ${entry.key}`, () => { const r = entry.onChange(change); if (r && typeof r.catch === "function") r.catch((e) => log.warn(`onChange van ${entry.key}: ${errText(e)}`)); });
    emit("changed", entry, { previous, change, ...info });
    ctx.emitEvent("tu-worldsync:change", change);
    return true;
  }
  function get(kind, id) { return entries.get(`${kind}:${id}`) || null; }
  function need(kind, id) { return get(kind, id) || fail(`${LABELS[kind]} '${id}' bestaat niet`); }

  /** De opslag is gelezen. Is er sinds de start niets blijvends gewijzigd, dan geldt de bewaarde stand. */
  function loaded() {
    for (const e of [...entries.values()]) {
      if (e.rev === 0 || (e.persist && equal(modules.get(e.kind).persist(e.state, e), e.initialSaved))) { const state = restore(e); if (state) { set(e, state, { cause: "restore" }); emit("restored", e); } }
      else persist(e);
    }
  }
  function stop() {
    for (const e of [...entries.values()]) if (!e.removed) drop(e);
    if (clientTimer) { timers.clearTimeout(clientTimer); clientTimer = null; } // clients ruimen zelf op bij resourceStop
    pending.clear();
  }
  return { define, register, unregister, removeResource, set, get, need, loaded, resync, stop, guard, entries,
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
}
module.exports = { createCore, LABELS };
