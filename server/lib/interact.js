// tu-worldsync — knoppen via arcane-target. Elke wijziging in de registratie meldt arcane-target aan alle clients;
// daarom blijven de knoppen staan en bepaalt 'can' of een speler ze ziet.
"use strict";
const { errText } = require("./util");

function createInteract({ imports, log, config, now, proximity, resource }) {
  const specs = new Map(); // sleutel -> { where, space, options }
  const last = new Map();  // speler-id -> tijdstip van de laatste actie
  let missing = false;

  function cooled(player) {
    const t = now();
    if (t - (last.get(player.id) || 0) < config.limits.cooldownMs) return false;
    last.set(player.id, t);
    return true;
  }
  function bind(key, spec) {
    const target = imports("arcane-target");
    if (!target) { if (!missing) { missing = true; log.warn("arcane-target niet gevonden: knoppen in de wereld werken niet, de API wel"); } return; }
    const options = spec.options.map((o) => ({
      name: o.name, label: o.label, icon: o.icon, distance: o.distance, order: o.order || 0,
      canInteract: async (ctx) => {
        const w = proximity.where(ctx.player);
        if (!w || (spec.space && !proximity.sameSpace(w, spec.space))) return false; // arcane-target kent geen virtuele werelden
        return !o.can || (await o.can(ctx.player)) === true;
      },
      onSelect: async (ctx) => {
        if (!cooled(ctx.player)) return;
        try { await o.run(ctx.player, ctx.hit || {}); } catch (e) { log.warn(`${key}/${o.name}: ${errText(e)}`); }
      },
    }));
    const meta = { resource, id: `tu-worldsync:${key}` }, w = spec.where, areaId = (spec.space && spec.space.map) || undefined;
    try {
      if (w.entities) target.addEntity(w.entities, options, meta);
      else if (w.levelObject) target.addLevelObject(w.levelObject, options, meta);
      else if (w.everywhere) target.addBoxZone({ center: { x: 0, y: 0, z: 0 }, size: { x: 1e8, y: 1e8, z: 1e8 } }, options, meta);
      else target.addSphereZone({ center: w.position, radius: w.radius, areaId }, options, meta);
    } catch (e) { log.warn(`knoppen voor ${key}: ${errText(e)}`); }
  }
  function unbind(key) { const t = imports("arcane-target"); if (t) try { t.remove(`tu-worldsync:${key}`); } catch (_) {} }
  return {
    set(key, spec) { if (!spec.options.length) return this.remove(key); specs.set(key, spec); bind(key, spec); },
    remove(key) { if (specs.delete(key)) unbind(key); },
    /** arcane-target is (opnieuw) gestart en kent onze knoppen niet meer. */
    rebind() { missing = false; for (const [k, s] of specs) bind(k, s); },
    cooled,
    forget: (playerId) => last.delete(playerId),
    stop() { for (const k of [...specs.keys()]) this.remove(k); last.clear(); },
  };
}
module.exports = { createInteract };
