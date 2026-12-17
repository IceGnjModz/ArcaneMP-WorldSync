// tu-worldsync — wie is waar. Gebruikt de Zone van ArcaneMP (de server meet, clients kunnen niets vervalsen).
// Zonder Zone meet een eigen timer, en alleen zolang er gebieden in gebruik zijn.
"use strict";
const { contains, dist, errText, normalMap } = require("./util");

const PREFIX = "tu-worldsync:zone:";

function createProximity(ctx) {
  const { native, timers, log, config, metrics } = ctx;
  const groups = new Map();  // sleutel -> { key, shape, space, inside:Set, subs:Set, zone }
  const byZone = new Map();  // zone-sleutel -> groep
  let nextZone = 1;
  let scanTimer = null;

  function online() { try { return native.PlayerManager.getAll() || []; } catch (_) { return []; } }
  function byId(id) { try { return native.PlayerManager.getById(id) || null; } catch (_) { return null; } }
  /** Waar een speler is, of null tijdens het reizen. */
  function where(player) {
    let loc;
    try { loc = typeof player.location === "function" ? player.location() : undefined; } catch (_) { loc = undefined; }
    if (loc === null) return null;
    const p = player.position;
    if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return null;
    return { position: { x: p.x, y: p.y, z: p.z }, map: loc ? normalMap(loc.areaId) : null, world: player.virtualWorld || 0, yaw: loc ? loc.yaw || 0 : 0 };
  }
  // map null: de server meldt het gebied (nog) niet; dan telt alleen de virtuele wereld.
  const sameSpace = (w, space) => w.world === space.world && (w.map === null || space.map === null || w.map === space.map);

  // ------------------------------------------------------------ binnenkomen en weggaan
  function call(fn, id) { if (!fn) return; try { fn(id); } catch (e) { log.warn(`gebied: ${errText(e)}`); } }
  function subEnter(sub, id) {
    const t = sub.leaving.get(id);
    if (t) { timers.clearTimeout(t); sub.leaving.delete(id); return; } // was nog binnen de uitlooptijd
    if (sub.players.has(id)) return;
    sub.players.add(id);
    call(sub.onEnter, id);
  }
  function subLeave(sub, id, now) {
    if (!sub.players.has(id)) return;
    const drop = () => { sub.leaving.delete(id); if (sub.players.delete(id)) call(sub.onLeave, id); };
    if (now || !sub.graceMs) { const t = sub.leaving.get(id); if (t) timers.clearTimeout(t); return drop(); }
    if (!sub.leaving.has(id)) sub.leaving.set(id, timers.setTimeout(drop, sub.graceMs));
  }
  function enter(group, id) { if (group.inside.has(id)) return; group.inside.add(id); for (const s of [...group.subs]) subEnter(s, id); }
  function leave(group, id, now) { if (!group.inside.delete(id) && !now) return; for (const s of [...group.subs]) subLeave(s, id, now); }

  // ------------------------------------------------------------ Zone van ArcaneMP
  function openZone(group) {
    if (!native.Zone) return false;
    const key = PREFIX + nextZone++;
    byZone.set(key, group); // vóór create: spelers die er al staan melden zich bij de eerste controle
    try {
      native.Zone.create(key, group.shape, { map: group.space.map, virtualWorld: group.space.world, track: ["player"] });
      group.zone = key;
      metrics.zones++;
      return true;
    } catch (e) {
      byZone.delete(key);
      log.warn(`zone maken mislukt, dit gebied wordt zelf gemeten: ${errText(e)}`);
      return false;
    }
  }
  function zoneEntered(zone, entity) { const g = zone && byZone.get(zone.key); if (g && entity) enter(g, entity.id); }
  function zoneExited(zone, entity, reason, entityId) {
    const g = zone && byZone.get(zone.key);
    const id = entityId !== undefined ? entityId : entity && entity.id;
    if (g && id !== undefined) leave(g, id, reason === "gone");
  }

  // ------------------------------------------------------------ eigen meting (zonder Zone)
  function scan() {
    metrics.scans++;
    const players = online().map((p) => ({ id: p.id, w: where(p) }));
    for (const g of groups.values()) {
      if (g.zone) continue;
      for (const { id, w } of players) if (w && sameSpace(w, g.space) && contains(g.shape, w.position)) enter(g, id); else leave(g, id);
    }
  }
  function updateScanner() {
    const need = [...groups.values()].some((g) => !g.zone);
    if (need && !scanTimer) scanTimer = timers.setInterval(scan, config.proximity.scanMs);
    if (!need && scanTimer) { timers.clearInterval(scanTimer); scanTimer = null; }
  }

  /** Volgt wie er in een gebied is. Gelijke gebieden delen één zone. */
  function watch(shape, space, { onEnter, onLeave, graceMs = 0 } = {}) {
    const key = JSON.stringify([shape, space]);
    let group = groups.get(key);
    if (!group) {
      group = { key, shape, space, inside: new Set(), subs: new Set(), zone: null };
      groups.set(key, group);
      openZone(group);
      updateScanner();
    }
    const sub = { onEnter, onLeave, graceMs, players: new Set(), leaving: new Map() };
    group.subs.add(sub);
    for (const id of group.inside) subEnter(sub, id);
    return {
      players: sub.players,
      close() {
        if (!group.subs.delete(sub)) return;
        for (const t of sub.leaving.values()) timers.clearTimeout(t);
        sub.leaving.clear();
        if (group.subs.size) return;
        groups.delete(key);
        if (group.zone) { byZone.delete(group.zone); try { native.Zone.destroy(group.zone); } catch (_) {} }
        updateScanner();
      },
    };
  }
  function disconnect(id) { for (const g of groups.values()) leave(g, id, true); }

  // ------------------------------------------------------------ spelers bij elkaar
  /** Spelers binnen 'radius' van een punt, dichtstbijzijnde eerst. Rekent alleen als het gevraagd wordt. */
  function near(point, radius, space) {
    const out = [];
    for (const player of online()) {
      const w = where(player);
      if (!w || (space && !sameSpace(w, space))) continue;
      const d = dist(w.position, point);
      if (d <= radius) out.push({ player, distance: d });
    }
    return out.sort((a, b) => a.distance - b.distance);
  }
  /** Groepen van spelers die via elkaar verbonden zijn: A bij B en B bij C is één groep. */
  function groupsOf(range) {
    const cells = new Map(), list = [];
    for (const p of online()) {
      const w = where(p);
      if (!w) continue;
      const item = { id: p.id, p: w.position, root: list.length, s: `${w.world}|${w.map || ""}`, c: [Math.floor(w.position.x / range), Math.floor(w.position.y / range)] };
      const k = `${item.s}|${item.c}`;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(list.length);
      list.push(item);
    }
    const find = (i) => { while (list[i].root !== i) { list[i].root = list[list[i].root].root; i = list[i].root; } return i; };
    list.forEach((a, i) => {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const j of cells.get(`${a.s}|${[a.c[0] + dx, a.c[1] + dy]}`) || []) if (j > i && dist(a.p, list[j].p) <= range) list[find(j)].root = find(i);
      }
    });
    const out = new Map();
    list.forEach((a, i) => { const r = find(i); if (!out.has(r)) out.set(r, []); out.get(r).push(a.id); });
    return [...out.values()].map((g) => g.sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
  }
  const groupWatchers = new Set();
  /** Meldt wijzigingen in de groepen. De timer bestaat alleen zolang iemand luistert. */
  function watchGroups(handler, { range = config.proximity.groupRange, intervalMs = 1000 } = {}) {
    const w = { last: "[]", groups: [] };
    const tick = () => {
      const next = groupsOf(range), text = JSON.stringify(next);
      if (text === w.last) return;
      const previous = w.groups;
      w.last = text; w.groups = next;
      try { handler(next, previous); } catch (e) { log.warn(`groepen: ${errText(e)}`); }
    };
    w.timer = timers.setInterval(tick, Math.max(250, intervalMs));
    groupWatchers.add(w);
    tick();
    return () => { if (groupWatchers.delete(w)) timers.clearInterval(w.timer); };
  }

  function stop() {
    for (const g of groups.values()) {
      for (const s of g.subs) for (const t of s.leaving.values()) timers.clearTimeout(t);
      if (g.zone) try { native.Zone.destroy(g.zone); } catch (_) {}
    }
    groups.clear(); byZone.clear();
    for (const w of groupWatchers) timers.clearInterval(w.timer);
    groupWatchers.clear();
    if (scanTimer) { timers.clearInterval(scanTimer); scanTimer = null; }
  }
  return { watch, disconnect, near, groupsOf, watchGroups, where, sameSpace, online, byId, zoneEntered, zoneExited, stop,
    status: () => ({ zones: byZone.size, areas: groups.size, ownScan: Boolean(scanTimer) }) };
}
module.exports = { createProximity };
