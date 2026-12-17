// Fase 5: deeltjeseffecten. Draaien: npm test
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { createRuntime, plain } = require("./runtime");
const RES = "test-res", FX = "/Game/Test/NS_Vonk.NS_Vonk", MODEL = "/Game/Test/SM_Steen.SM_Steen";
const at = (x, y = 0, z = 90) => ({ x, y, z });
const KEY = (id) => `tu-worldsync:particle:${id}`;

test("starten en stoppen, met plek, draaiing, schaal, kleur en bereik; dubbel starten kost niets", () => {
  const rt = createRuntime();
  rt.api.RegisterParticle({ id: "vuur", resource: RES, path: FX, position: at(10), rotation: { yaw: 45 }, scale: 2, colors: { "User.Color": { r: 1, g: 0, b: 0 } }, virtualWorld: 2, map: "Kerker" });
  assert.strictEqual(rt.fx.size, 0);
  assert.strictEqual(rt.api.StartParticle("vuur"), true);
  const f = rt.fx.get(KEY("vuur"));
  assert.deepStrictEqual([f.data.path, f.data.x, f.data.yaw, f.data.scale, f.data.streamRange, f.data.ttl], [FX, 10, 45, 2, 8000, undefined]);
  assert.deepStrictEqual([f.virtualWorld, f.map, plain(f.colors)], [2, "Kerker", { "User.Color": { r: 1, g: 0, b: 0, a: 1 } }]);
  assert.strictEqual(rt.api.StartParticle("vuur"), false);
  assert.strictEqual(rt.count.fx, 1);
  rt.api.StartParticle("vuur", { position: at(99), scale: 3 });
  assert.deepStrictEqual([rt.fx.size, rt.fx.get(KEY("vuur")).data.x, rt.fx.get(KEY("vuur")).data.scale], [1, 99, 3]);
  rt.api.StopParticle("vuur");
  assert.strictEqual(rt.fx.size, 0);
  assert.strictEqual(rt.api.StopParticle("vuur"), false);
  rt.api.StartParticle("vuur");
  assert.strictEqual(rt.fx.get(KEY("vuur")).data.x, 10, "zonder opties weer op de eigen plek");
});

test("tijdelijk effect loopt af, opnieuw starten verlengt, en niets blijft achter", async () => {
  const rt = createRuntime();
  rt.api.RegisterParticle({ id: "rook", resource: RES, effect: "testvonk", position: at(0), durationMs: 2000 });
  rt.api.StartParticle("rook");
  assert.strictEqual(rt.fx.get(KEY("rook")).data.ttl, 3, "vangnet van ArcaneMP ligt net na onze eigen tijd");
  await rt.tick(1500);
  assert.strictEqual(rt.api.StartParticle("rook"), true);
  await rt.tick(1500);
  assert.strictEqual(rt.fx.size, 1);
  await rt.tick(700);
  assert.strictEqual(rt.fx.size, 0);
  assert.strictEqual(rt.api.Get("particle", "rook").state.running, false);
  assert.throws(() => rt.api.RegisterParticle({ id: "x", resource: RES, effect: "bestaat-niet", position: at(0) }), /staat niet in de catalogus/);
  assert.throws(() => rt.api.RegisterParticle({ id: "x", resource: RES, path: "/Game/Fout", position: at(0) }), /volledig pad/);
});

test("bewaard effect loopt na een herstart alleen de resterende tijd door", async () => {
  const rt = createRuntime();
  const def = { id: "gloed", resource: RES, path: FX, position: at(0), durationMs: 60000, persist: true };
  rt.api.RegisterParticle(def);
  rt.api.StartParticle("gloed");
  await rt.tick(3000);
  await rt.stop();
  assert.strictEqual(rt.fx.size, 0, "bij stoppen opgeruimd");
  const next = createRuntime({ dir: rt.tmp }); // klok begint weer bij nul: hele minuut over
  next.api.RegisterParticle(def);
  assert.strictEqual(next.fx.size, 1);
  await next.tick(61000);
  assert.strictEqual(next.fx.size, 0);
});

test("vast aan een object: volgt het object, zijn drager, en verdwijnt en komt terug met het object", async () => {
  const rt = createRuntime();
  rt.api.RegisterParticle({ id: "aura", resource: RES, path: FX, attach: { object: "steen", offset: { z: 50 } }, autostart: true });
  assert.strictEqual(rt.fx.size, 0, "object bestaat nog niet");
  const obj = { id: "steen", resource: RES, model: MODEL, position: at(0), carry: true };
  rt.api.RegisterObject(obj);
  const body = () => rt.objects.get("tu-worldsync:object:steen");
  assert.deepStrictEqual([rt.fx.get(KEY("aura")).attachedTo, plain(rt.fx.get(KEY("aura")).offset)], [body().id, { x: 0, y: 0, z: 50 }]);
  const p = rt.player(1);
  await rt.api.PickupObject(p, "steen");
  assert.strictEqual(rt.fx.get(KEY("aura")).attachedTo, 1, "volgt de speler");
  rt.api.DropObject(p);
  assert.strictEqual(rt.fx.get(KEY("aura")).attachedTo, body().id);
  rt.api.SetObjectState("steen", { visible: false });
  assert.strictEqual(rt.fx.size, 0);
  rt.api.SetObjectState("steen", { visible: true });
  assert.strictEqual(rt.fx.size, 1);
  rt.api.RegisterObject(obj); await rt.tick(100);
  assert.strictEqual(rt.fx.get(KEY("aura")).attachedTo, body().id);
  rt.api.Unregister("object", "steen"); await rt.tick(100);
  assert.strictEqual(rt.fx.size, 0);
  assert.strictEqual(rt.api.Get("particle", "aura").state.running, true);
});

test("losse effecten: verplichte eindtijd, limiet, aan een speler vast, opgeruimd bij stoppen", async () => {
  const rt = createRuntime({ config: { limits: { oneShotParticles: 2 } } });
  const p = rt.player(1, at(500), { virtualWorld: 7 });
  assert.strictEqual(rt.api.PlayParticle({ path: FX, position: at(0), durationMs: 1000 }), true);
  assert.strictEqual(rt.api.PlayParticle({ path: FX, player: p }), true);
  const onPlayer = [...rt.fx.values()][1];
  assert.deepStrictEqual([onPlayer.attachedTo, onPlayer.virtualWorld], [1, 7]);
  assert.strictEqual(rt.api.PlayParticle({ path: FX, position: at(0) }), false, "limiet");
  await rt.tick(1100);
  assert.strictEqual(rt.fx.size, 1);
  assert.throws(() => rt.api.PlayParticle({ path: FX, position: at(0), durationMs: 0 }), /durationMs/);
  await rt.stop();
  assert.strictEqual(rt.fx.size, 0);
});
