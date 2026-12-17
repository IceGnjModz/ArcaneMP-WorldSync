// tu-worldsync — deuren. Een deur heeft één stand (open, op slot) en één of meer delen die samen bewegen:
//   { door: "<deur van de game>" }   Doors.set: ArcaneMP houdt hem vast voor iedereen, ook voor wie later komt
//   { gate: "<poort van de game>" }  Gates.set
//   { hide: "<LevelObjects-sleutel>" } een muur of kast die verdwijnt (ook zonder botsing) zolang de deur open is
//   { model, position, rotation, openTo: { offset, rotation } } een eigen object dat openschuift of opendraait
"use strict";
const { fail, isVec, vec, offset, rot, num, ms, add, turn, dist } = require("./util");

function createDoors(ctx) {
  const { native, core, access, interact, bodies, proximity, log, config, metrics, timers } = ctx;
  const claimed = new Map(); // "door:<selector>" -> sleutel van de deur
  const warned = new Set();
  const once = (k, m) => { if (!warned.has(k)) { warned.add(k); log.warn(m); } };

  function parsePart(p, what) {
    if (!p || typeof p !== "object") fail(`${what} moet een object zijn`);
    for (const kind of ["door", "gate", "hide"]) if (p[kind] !== undefined) {
      if (typeof p[kind] !== "string" || !p[kind] || p[kind].length > 400) fail(`${what}.${kind} moet een naam of pad zijn`);
      return { kind, name: p[kind] };
    }
    const o = p.openTo || {}, rotation = rot(p.rotation, `${what}.rotation`), r = o.rotation || {};
    const position = vec(p.position, `${what}.position`), turned = rot(r, `${what}.openTo.rotation`);
    const opened = {
      position: add(position, turn(offset(o.offset, `${what}.openTo.offset`), rotation.yaw)),
      rotation: { pitch: rotation.pitch + turned.pitch, yaw: rotation.yaw + turned.yaw, roll: rotation.roll + turned.roll },
    };
    return { kind: "object", look: bodies.look(p, config.ranges.door, what), closed: { position, rotation }, opened };
  }
  const claims = (def) => def.parts.filter((p) => p.name).map((p) => `${p.kind}:${p.name}`);

  function hold(api, kind, name, patch) {
    if (!api) return once(kind, `deze ArcaneMP-versie heeft geen ${kind === "gate" ? "Gates" : "Doors"}: de stand wordt wel bijgehouden, maar niet getoond`);
    metrics.nativeCalls++;
    if (api.set(name, patch) === false) log.warn(`${kind} '${name}': ArcaneMP weigerde de stand`);
  }
  function applyPart(entry, part, i, previous) {
    const { open, locked } = entry.state;
    if (part.kind === "door") return hold(native.Doors, "door", part.name, { locked, open });
    if (part.kind === "gate") return hold(native.Gates, "gate", part.name, { locked, open });
    if (part.kind === "hide") {
      if (!native.LevelObjects) return once("hide", "deze ArcaneMP-versie heeft geen LevelObjects: verborgen doorgangen werken niet");
      if (previous && previous.open === open) return undefined;
      metrics.nativeCalls++;
      return open ? native.LevelObjects.hide(part.name) : native.LevelObjects.show(part.name);
    }
    const pose = open ? part.opened : part.closed;
    if (entry.bodies[i]) return bodies.move(entry.bodies[i], pose, entry.def.moveMs);
    entry.bodies[i] = bodies.spawn(`${entry.key}:${i}`, part.look, pose, entry.space);
    return undefined;
  }
  function autoClose(entry) {
    if (entry.closeTimer) { timers.clearTimeout(entry.closeTimer); entry.closeTimer = null; }
    if (!entry.state.open || !entry.def.autoCloseMs) return;
    entry.closeTimer = timers.setTimeout(() => {
      entry.closeTimer = null;
      core.set(entry, { open: false, ...(entry.def.autoLock ? { locked: true } : {}) }, { cause: "auto" });
    }, entry.def.autoCloseMs);
  }

  core.define("door", {
    apply(entry, previous, cause) {
      if (!previous) { entry.bodies = []; for (const c of claims(entry.def)) claimed.set(c, entry.key); }
      entry.def.parts.forEach((p, i) => core.guard(`${entry.key} deel ${i + 1}`, () => applyPart(entry, p, i, previous)));
      if (!previous || previous.open !== entry.state.open) autoClose(entry);
      if (!previous) buttons(entry);
      if (cause !== "register" && cause !== "restore" && previous && entry.def.sounds) {
        const s = entry.state.open !== previous.open ? (entry.state.open ? "open" : "close") : entry.state.locked ? "lock" : "unlock";
        ctx.sound(entry.def.sounds[s], entry.def.position, entry.space);
      }
    },
    remove(entry) {
      if (entry.closeTimer) timers.clearTimeout(entry.closeTimer);
      interact.remove(entry.key);
      for (const b of entry.bodies || []) bodies.destroy(b);
      for (const p of entry.def.parts) {
        // Alleen onze eigen assen loslaten: hmp-doors kan op dezelfde deur een slotniveau vasthouden.
        if (p.kind === "door" && native.Doors) native.Doors.set(p.name, { locked: null, open: null });
        if (p.kind === "gate" && native.Gates) native.Gates.set(p.name, { locked: null, open: null });
        if (p.kind === "hide" && native.LevelObjects && entry.state.open) native.LevelObjects.show(p.name);
      }
      for (const c of claims(entry.def)) if (claimed.get(c) === entry.key) claimed.delete(c);
    },
    restore: (raw) => { const locked = Boolean(raw.locked); return { locked, open: Boolean(raw.open) && !locked }; },
    persist: (s) => ({ open: s.open, locked: s.locked }),
  });

  function buttons(entry) {
    const { def, id } = entry;
    if (!def.interact) return;
    const entities = (entry.bodies || []).filter(Boolean).map((b) => b.entity.id);
    if (!entities.length && !def.position) return;
    const { labels, icon, distance, radius } = def.interact;
    const base = { icon, distance };
    const use = (action) => async (player) => { const r = await api.UseDoor(player, id, action); if (!r.ok) ctx.notify(player, r.reason, "warning"); };
    const mayLock = async (player) => def.lockAccess !== undefined && (await access.check(player, def.lockAccess, { id, action: "lock" })) === true;
    interact.set(entry.key, {
      where: entities.length ? { entities } : { position: def.position, radius }, space: entry.space,
      options: [
        { ...base, name: "open", label: labels.open, can: () => !entry.state.open, run: use("open") },
        { ...base, name: "close", label: labels.close, can: () => entry.state.open, run: use("close") },
        { ...base, name: "lock", label: labels.lock, icon: "🔒", order: 1, can: async (p) => !entry.state.locked && mayLock(p), run: use("lock") },
        { ...base, name: "unlock", label: labels.unlock, icon: "🔓", order: 1, can: async (p) => entry.state.locked && mayLock(p), run: use("unlock") },
      ],
    });
  }

  const api = {
    RegisterDoor(d) {
      if (!d || typeof d !== "object") fail("RegisterDoor: geef een object mee");
      const what = `deur '${d.id}'`;
      for (const k of ["open", "locked"]) if (d[k] !== undefined && typeof d[k] !== "boolean") fail(`${what}: ${k} is de beginstand en moet true of false zijn${k === "open" ? "; de open houding van een object heet openTo" : ""}`);
      const raw = Array.isArray(d.parts) ? d.parts : [d];
      if (!raw.length || raw.length > 16) fail(`${what}: 1 tot 16 delen`);
      const parts = raw.map((p, i) => parsePart(p, `${what} deel ${i + 1}`));
      const own = parts.find((p) => p.kind === "object");
      const i = d.interact && typeof d.interact === "object" ? d.interact : {};
      const def = {
        parts, persistDefault: true,
        position: isVec(d.position) ? vec(d.position) : own ? own.closed.position : null,
        moveMs: ms(d.moveMs, 1500, `${what}: moveMs`), autoCloseMs: ms(d.autoCloseMs, 0, `${what}: autoCloseMs`), autoLock: Boolean(d.autoLock),
        access: access.normalize(d.access, `${what}: access`),
        // Wie de deur mag gebruiken mag hem ook op slot doen; zonder regels doet alleen de server dat.
        lockAccess: d.lockAccess !== undefined ? access.normalize(d.lockAccess, `${what}: lockAccess`) : d.access !== undefined ? access.normalize(d.access, `${what}: access`) : undefined,
        useDistance: num(d.useDistance, 500, 50, 10000, `${what}: useDistance`), pickable: Boolean(d.pickable), sounds: d.sounds || null,
        interact: d.interact === false ? null : {
          labels: { open: "Openen", close: "Sluiten", lock: "Op slot doen", unlock: "Van slot halen", ...(i.labels || {}) },
          icon: i.icon || "🚪", distance: num(i.distance, 300, 50, 2000, `${what}: interact.distance`), radius: num(i.radius, 150, 10, 2000, `${what}: interact.radius`),
        },
        prepare(key) {
          for (const c of claims(def)) {
            const other = claimed.get(c);
            if (other && other !== key) fail(`${what}: '${c}' hoort al bij ${other}`);
            if (other) continue;
            const [kind, name] = [c.slice(0, 4), c.slice(5)];
            const held = kind === "door" && native.Doors ? native.Doors.get(name) : kind === "gate" && native.Gates ? native.Gates.get(name) : null;
            if (held && (held.locked !== null || held.open !== null)) log.warn(`${what}: een andere resource hield '${name}' al vast; tu-worldsync neemt de stand over. Zet een deur maar in één systeem (let op hmp-doors).`);
          }
        },
      };
      const locked = Boolean(d.locked);
      return core.register("door", d, def, { open: Boolean(d.open) && !locked, locked });
    },
    /** Zet de stand vanaf de server: { open?, locked? }. Op slot doen sluit; openen van een deur op slot doet niets. */
    SetDoorState(id, patch, info) {
      const entry = core.need("door", id), p = patch || {}, next = {};
      for (const k of ["open", "locked"]) if (p[k] !== undefined) { if (typeof p[k] !== "boolean") fail(`deur '${id}': ${k} moet true of false zijn`); next[k] = p[k]; }
      const locked = next.locked !== undefined ? next.locked : entry.state.locked;
      if (locked) { if (next.open && !next.locked) return false; next.open = false; }
      return core.set(entry, next, info);
    },
    /** Een speler gebruikt een deur: open, close, toggle, lock of unlock. Controleert afstand en toegang. */
    async UseDoor(player, id, action) {
      const entry = core.need("door", id), { def } = entry;
      let act = action === "toggle" ? (entry.state.open ? "close" : "open") : action;
      if (!["open", "close", "lock", "unlock"].includes(act)) fail(`deur: onbekende actie '${action}'`);
      const locking = act === "lock" || act === "unlock";
      const no = (reason) => ({ ok: false, reason });
      const reach = () => { const w = player && proximity.where(player); return w && proximity.sameSpace(w, entry.space) && (!def.position || dist(w.position, def.position) <= def.useDistance); };
      if (!reach()) return no("Je staat te ver weg.");
      if (locking && def.lockAccess === undefined) return no("Dit slot kun je niet bedienen.");
      const may = await access.check(player, locking ? def.lockAccess : def.access, { id, action: act });
      if (may !== true) return no(may);
      if (entry.removed || !reach()) return no("Je staat te ver weg."); // de controle kan even duren
      if (act === "open" && entry.state.locked) return no("Deze deur zit op slot.");
      api.SetDoorState(id, locking ? { locked: act === "lock" } : { open: act === "open" }, { cause: "player", player });
      return { ok: true };
    },
  };

  // ------------------------------------------------------------ het slot van de game zelf
  function ownerOf(names) { for (const n of names) { const key = n && claimed.get(`door:${n}`); if (key) return { entry: core.entries.get(key), selector: n }; } return null; }
  return {
    api,
    /** Een speler probeert Alohomora of een sleutel op een deur die wij op slot houden. */
    async unlockRequest(player, request) {
      const found = request && ownerOf([request.selector]);
      if (!found || !found.entry.def.pickable || !native.Doors.allowUnlock) return;
      if ((await access.check(player, found.entry.def.access, { id: found.entry.id, action: "pick" })) === true && !found.entry.removed) native.Doors.allowUnlock(player, found.selector);
    },
    /** Het slot ging open in de game: neem dat over, ook voor de andere delen van de deur. */
    unlocked(player, door) {
      const found = door && door.shared && ownerOf([door.id, door.path, door.name]);
      if (found) core.set(found.entry, { locked: false }, { cause: "picked", player });
    },
  };
}
module.exports = { createDoors };
