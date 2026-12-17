// tu-worldsync — objecten in de wereld neerzetten en bewegen. ArcaneMP stuurt ze naar wie in de buurt is.
// Eén timer beweegt alles wat op dat moment beweegt; staat alles stil, dan is er geen timer.
"use strict";
const { equal, asset, num, vec, isVec, fail, errText } = require("./util");

function createBodies({ native, timers, log, config, metrics, now }) {
  const live = new Map();   // sleutel -> body
  const moving = new Map(); // body -> { from, to, start, ms, done }
  let timer = null, warned = false;

  /** Uiterlijk van een object, gecontroleerd voordat het de API in gaat. */
  function look(d, range, what) {
    const model = asset(d.model, `${what}: model`);
    const scale = isVec(d.scale) ? vec(d.scale, "scale") : num(d.scale, 1, 0.001, 1000, `${what}: scale`);
    const out = { scale, collision: d.collision !== false, streamRange: num(d.streamRange, range, 100, 200000, `${what}: streamRange`) };
    if (d.drawDistance !== undefined) out.drawDistance = num(d.drawDistance, 0, 0, 10000000, `${what}: drawDistance`);
    for (const k of ["animation", "material"]) if (d[k] !== undefined) out[k] = asset(d[k], `${what}: ${k}`);
    if (d.sound !== undefined) out.sound = typeof d.sound === "string" ? d.sound : fail(`${what}: sound moet de naam van een geluid zijn`);
    if (d.physics || d.simulated) fail(`${what}: physics wordt niet ondersteund; dan bepaalt een client de plek en niet de server`);
    return { model, options: out };
  }
  function spawn(key, look, pose, space) {
    if (!native.WorldObject) { if (!warned) { warned = true; log.warn("deze ArcaneMP-versie heeft geen WorldObject: objecten zijn niet zichtbaar"); } return null; }
    const entity = native.WorldObject.create(`tu-worldsync:${key}`, look.model, { ...look.options, ...pose.position, ...pose.rotation });
    metrics.nativeCalls++;
    if (!entity) { log.warn(`${key}: ArcaneMP maakte het object niet`); return null; }
    if (space.world || space.map) entity.setVirtualWorld(space.world, space.map);
    const body = { key, entity, pose: { position: { ...pose.position }, rotation: { ...pose.rotation } } };
    live.set(key, body);
    return body;
  }
  function place(body, pose) {
    const { entity } = body, { Vector3 } = native;
    if (!equal(pose.position, body.pose.position)) { entity.position = new Vector3(pose.position.x, pose.position.y, pose.position.z); metrics.moves++; }
    if (!equal(pose.rotation, body.pose.rotation)) { entity.rotation = new Vector3(pose.rotation.pitch, pose.rotation.yaw, pose.rotation.roll); metrics.moves++; }
    body.pose = { position: { ...pose.position }, rotation: { ...pose.rotation } };
  }
  const mix = (a, b, t) => a + (b - a) * t;
  function step() {
    const t = now();
    for (const [body, m] of [...moving]) {
      const f = Math.min(1, (t - m.start) / m.ms);
      try {
        place(body, f >= 1 ? m.to : {
          position: { x: mix(m.from.position.x, m.to.position.x, f), y: mix(m.from.position.y, m.to.position.y, f), z: mix(m.from.position.z, m.to.position.z, f) },
          rotation: { pitch: mix(m.from.rotation.pitch, m.to.rotation.pitch, f), yaw: mix(m.from.rotation.yaw, m.to.rotation.yaw, f), roll: mix(m.from.rotation.roll, m.to.rotation.roll, f) },
        });
      } catch (e) { metrics.errors++; moving.delete(body); log.warn(`${body.key} bewegen: ${errText(e)}`); continue; }
      if (f >= 1) moving.delete(body);
    }
    if (!moving.size && timer) { timers.clearInterval(timer); timer = null; }
  }
  /** Beweegt naar een plek. Halverwege van richting veranderen mag: hij gaat verder vanaf waar hij is. */
  function move(body, pose, ms) {
    moving.delete(body);
    if (equal(pose, body.pose)) return;
    if (!ms) return place(body, pose);
    moving.set(body, { from: body.pose, to: pose, start: now(), ms });
    if (!timer) timer = timers.setInterval(step, config.network.moveTickMs);
  }
  function destroy(body) {
    if (!body) return;
    moving.delete(body);
    if (live.get(body.key) === body) live.delete(body.key);
    metrics.nativeCalls++;
    try { body.entity.destroy(); } catch (e) { log.warn(`${body.key} weghalen: ${errText(e)}`); }
  }
  function stop() { for (const b of [...live.values()]) destroy(b); moving.clear(); if (timer) { timers.clearInterval(timer); timer = null; } }
  return { look, spawn, move, destroy, stop, status: () => ({ spawned: live.size, moving: moving.size }) };
}
module.exports = { createBodies };
