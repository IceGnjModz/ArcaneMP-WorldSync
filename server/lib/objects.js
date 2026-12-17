// tu-worldsync — interactieve objecten: aan/uit, verplaatsen, draaien, tonen/verbergen, oppakken en neerzetten.
// Met 'model' is het een WorldObject van ArcaneMP, met 'levelObject' iets uit de game zelf, zonder beide een plek.
"use strict";
const { fail, isVec, vec, offset, rot, num, ms, add, turn, dist } = require("./util");

const PROP = "tu-worldsync"; // sleutel van het voorwerp in de hand; raakt props van andere resources niet

function createObjects(ctx) {
  const { native, core, access, interact, bodies, proximity, log, config, metrics, timers } = ctx;
  const carriers = new Map(); // speler-id -> sleutel van het object
  const links = new Map();    // effect-id -> Set(sleutels van objecten die het sturen)
  const extras = new Map();   // object-id -> Map(eigenaar -> knoppen), voor puzzels
  let carriable = 0, carryTimer = null;

  function pose(entry) {
    const { def, state } = entry;
    if (!state.position) return null;
    if (!state.active) return { position: state.position, rotation: state.rotation };
    const r = def.activeRotation;
    return {
      position: add(state.position, turn(def.activeOffset, state.rotation.yaw)),
      rotation: { pitch: state.rotation.pitch + r.pitch, yaw: state.rotation.yaw + r.yaw, roll: state.rotation.roll + r.roll },
    };
  }
  function applyParticles(entry, only) {
    for (const [when, id] of Object.entries(entry.def.particles)) {
      if ((only && id !== only) || !core.get("particle", id)) continue;
      const on = entry.state.visible && (when === "active") === entry.state.active;
      const running = core.get("particle", id).state.running;
      if (on && !running) ctx.particles.api.StartParticle(id, null, { cause: entry.key });
      if (!on && running) ctx.particles.api.StopParticle(id, { cause: entry.key });
    }
  }
  function hand(entry, previous) {
    const was = previous && previous.carriedBy, is = entry.state.carriedBy;
    if (was === is || (!was && !is)) return;
    if (was) {
      carriers.delete(was);
      const p = proximity.byId(was);
      if (p) try { p.clearProp(PROP); } catch (e) { log.debug(`clearProp: ${e.message}`); }
    }
    if (is) {
      carriers.set(is, entry.key);
      const c = entry.def.carry, p = proximity.byId(is);
      metrics.nativeCalls++;
      if (p) p.equipProp(entry.def.look.model, { key: PROP, socket: c.socket, offset: c.offset });
      if (!carryTimer) carryTimer = timers.setInterval(checkCarriers, 1000);
    }
  }

  core.define("object", {
    apply(entry, previous, cause) {
      const { def, state, id } = entry;
      if (!previous) {
        for (const p of Object.values(def.particles)) { if (!links.has(p)) links.set(p, new Set()); links.get(p).add(entry.key); }
        if (def.carry && carriable++ === 0) dropButton(true);
      }
      hand(entry, previous);
      const wanted = Boolean(def.look) && state.visible && !state.carriedBy, had = Boolean(entry.body);
      const speed = entry.nextMoveMs === undefined ? def.moveMs : entry.nextMoveMs;
      entry.nextMoveMs = undefined;
      if (had && !wanted) { bodies.destroy(entry.body); entry.body = null; }
      else if (had) bodies.move(entry.body, pose(entry), speed);
      else if (wanted) entry.body = bodies.spawn(entry.key, def.look, pose(entry), entry.space);
      if (def.levelObject && native.LevelObjects && (previous ? previous.visible !== state.visible : !state.visible)) {
        metrics.nativeCalls++;
        if (state.visible) native.LevelObjects.show(def.levelObject); else native.LevelObjects.hide(def.levelObject);
      }
      // Knoppen hangen aan het object zelf: alleen opnieuw zetten als het object opnieuw is gemaakt.
      if (!previous || had !== Boolean(entry.body) || (!def.look && previous.position !== state.position)) { buttons(entry); ctx.particles.refresh(id); }
      applyParticles(entry);
      if (previous && cause !== "restore" && def.sounds) {
        const s = previous.carriedBy !== state.carriedBy ? (state.carriedBy ? "pickup" : "drop") : previous.active !== state.active ? (state.active ? "activate" : "deactivate") : null;
        if (s) ctx.sound(def.sounds[s], state.position, entry.space);
      }
    },
    remove(entry, replacing) {
      const { def, id } = entry;
      interact.remove(entry.key);
      if (entry.state.carriedBy) hand({ state: { carriedBy: null } }, entry.state);
      bodies.destroy(entry.body);
      entry.body = null;
      if (def.levelObject && !entry.state.visible && native.LevelObjects) native.LevelObjects.show(def.levelObject);
      for (const p of Object.values(def.particles)) { const set = links.get(p); if (set) { set.delete(entry.key); if (!set.size) links.delete(p); } }
      if (def.carry && --carriable === 0) dropButton(false);
      if (!replacing && ctx.particles.isAttached(id)) timers.setTimeout(() => ctx.particles.refresh(id), 0); // na het weghalen: effecten eraan verdwijnen mee
    },
    // Wie iets vasthield is na een herstart niet meer bekend: het object staat dan weer op zijn laatste plek.
    restore(raw) {
      const out = { active: Boolean(raw.active), visible: raw.visible !== false, carriedBy: null };
      if (raw.position) { out.position = raw.position; out.rotation = raw.rotation; }
      return out;
    },
    persist(s, entry) {
      const out = { active: s.active, visible: s.visible };
      // Alleen bewaren als het verplaatst is; anders blijft een nieuwe plek in de code gewoon gelden.
      const i = entry.initial;
      if (s.position && JSON.stringify([s.position, s.rotation]) !== JSON.stringify([i.position, i.rotation])) { out.position = s.position; out.rotation = s.rotation; }
      return out;
    },
  });

  // ------------------------------------------------------------ knoppen
  const answer = (player, r) => { if (!r.ok) ctx.notify(player, r.reason, "warning"); };
  function buttons(entry) {
    const { def, id } = entry, i = def.interact;
    const options = [];
    if (i) {
      const base = { icon: i.icon, distance: i.distance };
      const use = (action) => async (p) => answer(p, await api.UseObject(p, id, action));
      const shown = () => entry.state.visible && !entry.state.carriedBy;
      // Hoort het object bij een puzzel, dan bedient alleen de puzzel het.
      if (def.toggle && !extras.has(id)) options.push(
        { ...base, name: "activate", label: i.labels.activate, can: () => shown() && !entry.state.active, run: use("activate") },
        { ...base, name: "deactivate", label: i.labels.deactivate, can: () => shown() && entry.state.active, run: use("deactivate") });
      if (def.carry) options.push({ ...base, name: "pickup", label: i.labels.pickup, icon: "✋", order: 1, can: shown, run: async (p) => answer(p, await api.PickupObject(p, id)) });
    }
    for (const list of (extras.get(id) || new Map()).values()) options.push(...list.map((o) => ({ ...o, can: async (p) => entry.state.visible && !entry.state.carriedBy && (!o.can || (await o.can(p)) === true) })));
    const where = entry.body ? { entities: entry.body.entity.id } : def.levelObject ? { levelObject: def.levelObject } : entry.state.position && !def.look ? { position: entry.state.position, radius: i ? i.radius : 100 } : null;
    if (!where || !options.length) return interact.remove(entry.key);
    return interact.set(entry.key, { where, space: entry.space, options });
  }
  /** 'Neerzetten' werkt overal waar je naartoe kijkt, dus één gebied over de hele wereld, alleen voor wie iets vasthoudt. */
  function dropButton(on) {
    if (!on) return interact.remove("neerzetten");
    return interact.set("neerzetten", { where: { everywhere: true }, space: null, options: [{
      name: "drop", label: "Neerzetten", icon: "👇", distance: 300, order: 5, can: (p) => carriers.has(p.id),
      run: (p, hit) => answer(p, api.DropObject(p, isVec(hit.location) ? hit.location : undefined)),
    }] });
  }

  // ------------------------------------------------------------ dragen
  const carriedBy = (playerId) => core.entries.get(carriers.get(playerId)) || null;
  /** Loslaten zonder dat de speler het vraagt: op de plek zelf, of terug als hij in een ander gebied is. */
  function release(playerId, player) {
    const entry = carriedBy(playerId);
    if (!entry) return;
    const w = player && proximity.where(player);
    const here = w && proximity.sameSpace(w, entry.space) ? ahead(entry, w, 0) : {};
    core.set(entry, { carriedBy: null, ...here }, { cause: "released" });
  }
  function ahead(entry, w, distance) {
    const loc = w.yaw || 0, c = entry.def.carry;
    return { position: add(w.position, { ...turn({ x: distance, y: 0, z: 0 }, loc), z: c.dropHeight }), rotation: { pitch: 0, yaw: loc, roll: 0 } };
  }
  /** Draait alleen zolang iemand iets vasthoudt: wie naar een andere map of wereld gaat, neemt het object niet mee. */
  function checkCarriers() {
    for (const [playerId, key] of [...carriers]) {
      const p = proximity.byId(playerId), e = core.entries.get(key), w = p && proximity.where(p);
      if (!p || (w && e && !proximity.sameSpace(w, e.space))) release(playerId, p);
    }
    if (!carriers.size) { timers.clearInterval(carryTimer); carryTimer = null; }
  }
  function reach(player, entry) {
    const w = player && proximity.where(player), at = pose(entry);
    return Boolean(w) && proximity.sameSpace(w, entry.space) && (!at || dist(w.position, at.position) <= entry.def.useDistance);
  }
  const no = (reason) => ({ ok: false, reason });

  const api = {
    RegisterObject(d) {
      if (!d || typeof d !== "object") fail("RegisterObject: geef een object mee");
      const what = `object '${d.id}'`;
      for (const k of ["active", "visible"]) if (d[k] !== undefined && typeof d[k] !== "boolean") fail(`${what}: ${k} moet true of false zijn`);
      if (d.model && d.levelObject) fail(`${what}: kies 'model' of 'levelObject', niet beide`);
      if (!d.levelObject && !isVec(d.position)) fail(`${what}: geef 'position' mee`);
      let carry = null;
      if (d.carry) {
        const c = d.carry === true ? {} : d.carry;
        if (!d.model) fail(`${what}: alleen een object met 'model' kan worden opgepakt`);
        if (/_C$/.test(d.model)) fail(`${what}: een Blueprint (_C) kan niet in de hand; gebruik een mesh`);
        carry = { socket: typeof c.socket === "string" ? c.socket : "SKT_LeftHandSocket", offset: c.offset || {}, access: c.access === undefined ? undefined : access.normalize(c.access, `${what}: carry.access`),
          dropDistance: num(c.dropDistance, 80, 0, 300, `${what}: carry.dropDistance`), dropHeight: num(c.dropHeight, -90, -300, 300, `${what}: carry.dropHeight`) };
      }
      const i = d.interact && typeof d.interact === "object" ? d.interact : {}, p = d.particles || {};
      for (const k of Object.keys(p)) if (!["active", "inactive"].includes(k) || typeof p[k] !== "string") fail(`${what}: particles kent alleen active en inactive, met het id van een effect`);
      const def = {
        look: d.model ? bodies.look(d, config.ranges.object, what) : null, levelObject: d.levelObject || null, carry,
        position: isVec(d.position) ? vec(d.position) : null, toggle: d.toggle === undefined ? !carry : Boolean(d.toggle),
        activeOffset: offset(d.activeOffset, `${what}: activeOffset`), activeRotation: rot(d.activeRotation, `${what}: activeRotation`), moveMs: ms(d.moveMs, 500, `${what}: moveMs`),
        access: access.normalize(d.access, `${what}: access`), useDistance: num(d.useDistance, 500, 50, 10000, `${what}: useDistance`), particles: { ...p }, sounds: d.sounds || null,
        interact: d.interact === false ? null : {
          labels: { activate: "Activeren", deactivate: "Uitzetten", pickup: "Oppakken", ...(i.labels || {}) }, icon: i.icon || "✨",
          distance: num(i.distance, 300, 50, 2000, `${what}: interact.distance`), radius: num(i.radius, 100, 10, 2000, `${what}: interact.radius`),
        },
      };
      return core.register("object", d, def, { active: Boolean(d.active), visible: d.visible !== false, position: def.position, rotation: rot(d.rotation, `${what}: rotation`), carriedBy: null });
    },
    /** Vanaf de server: { active?, visible?, position?, rotation?, moveMs? }. Een nieuwe plek haalt het object uit iemands handen. */
    SetObjectState(id, patch, info) {
      const entry = core.need("object", id), p = patch || {}, next = {};
      for (const k of ["active", "visible"]) if (p[k] !== undefined) { if (typeof p[k] !== "boolean") fail(`object '${id}': ${k} moet true of false zijn`); next[k] = p[k]; }
      if (entry.def.levelObject && (p.position || p.rotation)) fail(`object '${id}': een object uit de game zelf kan niet verplaatst worden, alleen verborgen`);
      if (p.position) next.position = vec(p.position, `object '${id}': position`);
      if (p.rotation) next.rotation = rot({ ...entry.state.rotation, ...p.rotation }, `object '${id}': rotation`);
      if (entry.state.carriedBy && (p.position || next.visible === false)) next.carriedBy = null;
      const speed = p.moveMs === undefined ? undefined : ms(p.moveMs, 0, `object '${id}': moveMs`);
      entry.nextMoveMs = speed;
      const changed = core.set(entry, next, info);
      entry.nextMoveMs = undefined;
      return changed;
    },
    /** Een speler gebruikt een object: activate, deactivate of toggle. */
    async UseObject(player, id, action) {
      const entry = core.need("object", id);
      const act = action === "toggle" ? (entry.state.active ? "deactivate" : "activate") : action;
      if (!["activate", "deactivate"].includes(act)) fail(`object: onbekende actie '${action}'`);
      const ready = () => !entry.removed && entry.state.visible && !entry.state.carriedBy && reach(player, entry);
      if (!ready()) return no("Je kunt hier niet bij.");
      const may = await access.check(player, entry.def.access, { id, action: act });
      if (may !== true) return no(may);
      if (!ready()) return no("Je kunt hier niet bij.");
      core.set(entry, { active: act === "activate" }, { cause: "player", player });
      return { ok: true };
    },
    async PickupObject(player, id) {
      const entry = core.need("object", id), { def } = entry;
      if (!def.carry) return no("Dit kun je niet oppakken.");
      const problem = () => (carriers.has(player.id) ? "Je hebt al iets vast." : entry.state.carriedBy ? "Iemand anders heeft dit vast." : entry.removed || !entry.state.visible || !reach(player, entry) ? "Je kunt hier niet bij." : null);
      if (problem()) return no(problem());
      const may = await access.check(player, def.carry.access === undefined ? def.access : def.carry.access, { id, action: "pickup" });
      if (may !== true) return no(may);
      if (problem()) return no(problem()); // twee spelers tegelijk: de eerste wint
      core.set(entry, { carriedBy: player.id }, { cause: "player", player });
      return { ok: true };
    },
    /** Zet neer wat de speler vasthoudt: op 'position' als dat binnen bereik is, anders vlak voor hem. */
    DropObject(player, position) {
      const entry = player && carriedBy(player.id);
      if (!entry) return no("Je hebt niets vast.");
      const w = proximity.where(player);
      if (!w) return no("Dat kan nu niet.");
      if (!proximity.sameSpace(w, entry.space)) { release(player.id, player); return { ok: true, id: entry.id }; }
      const place = ahead(entry, w, entry.def.carry.dropDistance);
      if (isVec(position)) { if (dist(w.position, position) > 350) return no("Dat is te ver weg."); place.position = vec(position); }
      core.set(entry, { carriedBy: null, ...place }, { cause: "player", player });
      return { ok: true, id: entry.id };
    },
  };
  core.on((type, entry) => {
    if (type !== "registered" || entry.kind !== "particle") return;
    for (const key of links.get(entry.id) || []) { const o = core.entries.get(key); if (o) applyParticles(o, entry.id); }
  });

  return {
    api, release, carriedBy,
    /** Waar een effect aan vast moet zitten: het object, zijn drager, of alleen een plek. */
    anchor(id) {
      const entry = core.get("object", id);
      if (!entry || entry.removed || !entry.state.visible) return null;
      const holder = entry.state.carriedBy && proximity.byId(entry.state.carriedBy);
      if (holder) { const w = proximity.where(holder); return { entity: holder, position: w ? w.position : entry.state.position }; }
      const at = pose(entry);
      if (entry.body) return { entity: entry.body.entity, position: at.position };
      return at && !entry.def.look ? { position: at.position } : null;
    },
    /** Puzzels zetten hun eigen knoppen op een object. Zonder lijst worden ze weggehaald. */
    setExtra(objectId, owner, options) {
      if (!extras.has(objectId)) extras.set(objectId, new Map());
      if (options) extras.get(objectId).set(owner, options); else extras.get(objectId).delete(owner);
      if (!extras.get(objectId).size) extras.delete(objectId);
      const entry = core.get("object", objectId);
      if (entry) buttons(entry);
    },
    stop() { if (carryTimer) timers.clearInterval(carryTimer); carryTimer = null; carriers.clear(); },
  };
}
module.exports = { createObjects };
