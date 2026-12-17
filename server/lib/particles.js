// tu-worldsync — deeltjeseffecten. Een lopend effect is een Fx van ArcaneMP: die komt vanzelf bij iedereen in de buurt,
// ook bij wie later aankomt. Deze module weet wat hoort te lopen, hoe lang nog, en aan welk object het vastzit.
"use strict";
const { fail, isVec, vec, offset, rot, num, ms, asset, space, errText, MAX_TIMER } = require("./util");

const PLACE = ["position", "rotation", "scale"];

function createParticles(ctx) {
  const { native, core, log, config, metrics, timers, now } = ctx;
  const attached = new Map(); // object-id -> Set(sleutels van effecten)
  const shots = new Set();    // losse effecten: timers
  let warned = false, shotId = 0;

  function resolve(d, what) {
    if (d.path !== undefined) return asset(d.path, `${what}: path`);
    if (typeof d.effect !== "string") fail(`${what}: geef 'path' (volledig pad) of 'effect' (naam uit Fx.catalog) mee`);
    const list = native.Fx && typeof native.Fx.catalog === "function" ? native.Fx.catalog() : null;
    if (!list) fail(`${what}: deze ArcaneMP-versie heeft geen effectcatalogus; gebruik 'path'`);
    const name = d.effect.toLowerCase();
    const hits = list.filter((c) => c.name.toLowerCase() === name || `${c.category}/${c.name}`.toLowerCase() === name);
    if (hits.length !== 1) fail(`${what}: effect '${d.effect}' ${hits.length ? "komt vaker voor; gebruik 'categorie/naam'" : "staat niet in de catalogus"} (zie /${config.command} effecten)`);
    return hits[0].path;
  }
  function colors(raw, what) {
    if (!raw) return [];
    const list = Object.entries(raw);
    if (list.length > 4) fail(`${what}: hoogstens 4 kleuren`);
    for (const [name, c] of list) if (name.length > 64 || !c || ![c.r, c.g, c.b].every(Number.isFinite)) fail(`${what}: kleur '${name}' moet { r, g, b } zijn`);
    return list.map(([name, c]) => [name, { r: c.r, g: c.g, b: c.b, a: Number.isFinite(c.a) ? c.a : 1 }]);
  }
  function view(d, what) {
    const out = { streamRange: num(d.streamRange, config.ranges.particle, 100, 200000, `${what}: streamRange`) };
    if (d.drawDistance !== undefined) out.drawDistance = num(d.drawDistance, -1, -1, 10000000, `${what}: drawDistance`);
    return out;
  }
  const scaleOf = (v, fallback, what) => num(v, fallback, 0.01, 100, `${what}: scale`);

  /** Maakt het effect in de game. Een kapotte naam of volle server mag de rest niet stoppen. */
  function create(key, path, place, opts, tint, target, where, leftMs) {
    if (!native.Fx) { if (!warned) { warned = true; log.warn("deze ArcaneMP-versie heeft geen Fx: effecten zijn niet zichtbaar"); } return null; }
    const o = { ...opts, ...place.position, ...place.rotation, scale: place.scale };
    // Vangnet: loopt onze eigen timer niet meer, dan ruimt ArcaneMP het effect zelf op.
    if (leftMs) o.ttl = Math.ceil(leftMs / 1000) + 1;
    metrics.nativeCalls++;
    const fx = native.Fx.create(`tu-worldsync:${key}`, path, o);
    if (!fx) { log.warn(`${key}: ArcaneMP maakte het effect niet`); return null; }
    if (where.world || where.map) fx.setVirtualWorld(where.world, where.map || undefined);
    for (const [name, c] of tint) fx.setColor(name, c);
    if (target && !fx.attachTo(target.entity, target.offset)) { log.warn(`${key}: vastmaken lukte niet`); fx.destroy(); return null; }
    return fx;
  }
  function render(entry) {
    const { def, state } = entry;
    if (entry.fx) { metrics.nativeCalls++; try { entry.fx.destroy(); } catch (_) {} entry.fx = null; }
    if (!state.running) return;
    let position = state.position, target = null;
    if (def.attach) {
      const anchor = ctx.objects.anchor(def.attach.object);
      if (!anchor) return; // het object is er (nog) niet; refresh() komt terug zodra het verschijnt
      if (anchor.entity) { target = { entity: anchor.entity, offset: def.attach.offset }; position = anchor.position; }
      else position = { x: anchor.position.x + def.attach.offset.x, y: anchor.position.y + def.attach.offset.y, z: anchor.position.z + def.attach.offset.z };
    }
    entry.fx = create(entry.key, def.path, { position, rotation: state.rotation, scale: state.scale }, def.view, def.colors, target, entry.space, state.until ? Math.max(1, state.until - now()) : 0);
  }
  function schedule(entry) {
    if (entry.endTimer) { timers.clearTimeout(entry.endTimer); entry.endTimer = null; }
    const { running, until } = entry.state;
    if (!running || !until) return;
    entry.endTimer = timers.setTimeout(() => { entry.endTimer = null; core.set(entry, { running: false, until: 0 }, { cause: "expired" }); }, Math.min(MAX_TIMER, Math.max(0, until - now())));
  }

  core.define("particle", {
    apply(entry, previous) {
      if (!previous && entry.def.attach) { const o = entry.def.attach.object; if (!attached.has(o)) attached.set(o, new Set()); attached.get(o).add(entry.key); }
      schedule(entry); // eerst: ook als het tonen misgaat, moet de stand op tijd aflopen
      render(entry);
    },
    remove(entry) {
      if (entry.endTimer) timers.clearTimeout(entry.endTimer);
      const set = entry.def.attach && attached.get(entry.def.attach.object);
      if (set) { set.delete(entry.key); if (!set.size) attached.delete(entry.def.attach.object); }
      if (entry.fx) entry.fx.destroy();
    },
    restore(raw) {
      if (raw.running && raw.until && raw.until <= now()) return { running: false, until: 0 }; // afgelopen terwijl de server uit stond
      const out = { running: Boolean(raw.running), until: raw.running ? raw.until || 0 : 0 };
      for (const k of PLACE) if (raw[k]) out[k] = raw[k]; // alleen plekken die bij het starten zijn meegegeven
      return out;
    },
    persist(s, entry) {
      const out = { running: s.running, until: s.until };
      for (const k of PLACE) if (JSON.stringify(s[k]) !== JSON.stringify(entry.initial[k])) out[k] = s[k];
      return out;
    },
  });

  function placeOf(o, base, what) {
    const out = { ...base };
    if (o.position !== undefined) out.position = vec(o.position, `${what}: position`);
    if (o.rotation !== undefined) out.rotation = rot(o.rotation, `${what}: rotation`);
    if (o.scale !== undefined) out.scale = scaleOf(o.scale, 1, what);
    return out;
  }
  const api = {
    RegisterParticle(d) {
      if (!d || typeof d !== "object") fail("RegisterParticle: geef een object mee");
      const what = `effect '${d.id}'`;
      let attach = null;
      if (d.attach) {
        if (typeof d.attach.object !== "string") fail(`${what}: attach.object moet het id van een object zijn`);
        attach = { object: d.attach.object, offset: offset(d.attach.offset, `${what}: attach.offset`) };
      } else if (!isVec(d.position)) fail(`${what}: geef 'position' of 'attach' mee`);
      const def = { path: resolve(d, what), attach, position: isVec(d.position) ? vec(d.position) : null, durationMs: ms(d.durationMs, 0, `${what}: durationMs`), colors: colors(d.colors, what), view: view(d, what) };
      const auto = Boolean(d.autostart);
      return core.register("particle", d, def, {
        running: auto, until: auto && def.durationMs ? now() + def.durationMs : 0,
        position: def.position, rotation: rot(d.rotation, `${what}: rotation`), scale: scaleOf(d.scale, 1, what),
      });
    },
    /** Start een effect. Loopt het al zonder eindtijd, dan verandert er niets; met eindtijd begint de tijd opnieuw. */
    StartParticle(id, options, info) {
      const entry = core.need("particle", id), o = options || {};
      const duration = o.durationMs === undefined ? entry.def.durationMs : ms(o.durationMs, 0, `effect '${id}': durationMs`);
      // Elke start zonder opties gaat weer uit van de plek waarmee het effect is geregistreerd.
      const base = { position: entry.initial.position, rotation: entry.initial.rotation, scale: entry.initial.scale };
      return core.set(entry, { running: true, until: duration ? now() + duration : 0, ...placeOf(o, base, `effect '${id}'`) }, info);
    },
    StopParticle(id, info) { return core.set(core.need("particle", id), { running: false, until: 0 }, info); },
    /** Eenmalig effect zonder registratie, bijvoorbeeld een vonk bij een spreuk. Verdwijnt altijd vanzelf. */
    PlayParticle(d) {
      if (!d || typeof d !== "object") fail("PlayParticle: geef een object mee");
      const what = "PlayParticle", duration = num(d.durationMs, 3000, 100, 60000, `${what}: durationMs`);
      if (shots.size >= config.limits.oneShotParticles) { log.debug("PlayParticle: limiet bereikt (limits.oneShotParticles)"); return false; }
      let target = null;
      if (d.player) { if (typeof d.player.equipProp !== "function" && !d.player.id) fail(`${what}: player is geen speler`); target = { entity: d.player, offset: offset(d.offset, `${what}: offset`) }; }
      const w = target && ctx.proximity.where(d.player);
      if (target && !w) return false; // speler is onderweg of weg
      const position = target ? w.position : vec(d.position, `${what}: position`);
      const fx = create(`shot:${++shotId}`, resolve(d, what), { position, rotation: rot(d.rotation, `${what}: rotation`), scale: scaleOf(d.scale, 1, what) }, view(d, what), colors(d.colors, what), target,
        target ? { world: w.world, map: w.map } : space(d), duration);
      if (!fx) return false;
      const shot = { fx, timer: timers.setTimeout(() => { shots.delete(shot); try { fx.destroy(); } catch (e) { log.debug(errText(e)); } }, duration) };
      shots.add(shot);
      return true;
    },
  };
  return {
    api,
    /** Een object verscheen, verdween of wisselde van drager: zet de effecten die eraan vastzitten opnieuw neer. */
    refresh(objectId) { for (const key of [...(attached.get(objectId) || [])]) { const e = core.entries.get(key); if (e) core.guard(key, () => render(e)); } },
    isAttached: (objectId) => attached.has(objectId),
    stop() { for (const s of shots) { timers.clearTimeout(s.timer); try { s.fx.destroy(); } catch (_) {} } shots.clear(); },
    count: () => shots.size,
  };
}
module.exports = { createParticles };
