// Fase 7: interactieve objecten. Draaien: npm test
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { createRuntime, plain } = require("./runtime");
const RES = "test-res", FX = "/Game/Test/NS_Vonk.NS_Vonk", MODEL = "/Game/Test/SM_Steen.SM_Steen";
const at = (x, y = 0, z = 90) => ({ x, y, z });
const KEY = "tu-worldsync:object:steen";
const reg = (rt, extra = {}) => rt.api.RegisterObject({ id: "steen", resource: RES, model: MODEL, position: at(0), ...extra });
const state = (rt) => plain(rt.api.Get("object", "steen").state);

test("aan en uit via de knop: object beweegt, effecten wisselen mee, ook als die later worden geregistreerd", async () => {
  const rt = createRuntime(), p = rt.player(1);
  reg(rt, { activeOffset: { z: 100 }, activeRotation: { yaw: 90 }, moveMs: 400, particles: { active: "aan", inactive: "uit" } });
  for (const id of ["aan", "uit"]) rt.api.RegisterParticle({ id, resource: RES, path: FX, position: at(0) });
  const running = () => ["aan", "uit"].map((id) => rt.api.Get("particle", id).state.running);
  assert.deepStrictEqual(running(), [false, true]);
  assert.strictEqual(await rt.pick(p, KEY, "deactivate"), false);
  await rt.pick(p, KEY, "activate");
  assert.deepStrictEqual(running(), [true, false]);
  await rt.tick(600);
  const o = rt.objects.get(KEY);
  assert.deepStrictEqual([o.position.z, o.rotation.y, rt.intervals()], [190, 90, 0]);
  assert.strictEqual(rt.regs.size, 1);
});

test("verplaatsen, draaien en verbergen vanaf de server; gelijke stand kost niets", async () => {
  const rt = createRuntime();
  reg(rt);
  assert.strictEqual(rt.api.SetObjectState("steen", { position: at(1000), rotation: { yaw: 180 }, moveMs: 0 }), true);
  const o = rt.objects.get(KEY), moves = rt.count.moves;
  assert.deepStrictEqual([o.position.x, o.rotation.y], [1000, 180]);
  assert.strictEqual(rt.api.SetObjectState("steen", { position: at(1000) }), false);
  assert.strictEqual(rt.count.moves, moves);
  rt.api.SetObjectState("steen", { visible: false });
  assert.deepStrictEqual([rt.objects.size, rt.regs.size], [0, 0]);
  rt.api.SetObjectState("steen", { visible: true });
  assert.strictEqual(rt.objects.get(KEY).data.x, 1000);
  assert.throws(() => rt.api.SetObjectState("steen", { active: 1 }), /true of false/);
  assert.throws(() => reg(rt, { physics: true }), /physics/);
});

test("oppakken en neerzetten: één drager, één object per speler, zichtbaar in de hand", async () => {
  const rt = createRuntime(), a = rt.player(1), b = rt.player(2), far = rt.player(3, at(9000));
  reg(rt, { carry: { offset: { z: 5 } } });
  rt.api.RegisterObject({ id: "tweede", resource: RES, model: MODEL, position: at(50), carry: true });
  assert.strictEqual((await rt.api.PickupObject(far, "steen")).ok, false);
  const both = await Promise.all([rt.api.PickupObject(a, "steen"), rt.api.PickupObject(b, "steen")]);
  assert.deepStrictEqual(both.map((r) => r.ok), [true, false], "tegelijk: de eerste wint");
  assert.deepStrictEqual(plain(a.props.get("tu-worldsync")), { model: MODEL, key: "tu-worldsync", socket: "SKT_LeftHandSocket", offset: { z: 5 } });
  assert.strictEqual(rt.objects.has(KEY), false);
  assert.strictEqual((await rt.api.PickupObject(a, "tweede")).ok, false);
  const drop = "tu-worldsync:neerzetten";
  assert.strictEqual(await rt.pick(b, drop, "drop"), false, "knop alleen voor wie iets vasthoudt");
  await rt.pick(a, drop, "drop", { location: at(5000) });
  assert.strictEqual(state(rt).carriedBy, 1, "te ver weg: blijft in de hand");
  await rt.tick(400);
  await rt.pick(a, drop, "drop", { location: at(200, 10, 0) });
  assert.deepStrictEqual([state(rt).position, state(rt).carriedBy, a.props.size], [at(200, 10, 0), null, 0]);
  assert.strictEqual(rt.objects.get(KEY).position.x, 200);
  a.yaw = 90;
  await rt.api.PickupObject(a, "steen"); rt.api.DropObject(a);
  assert.deepStrictEqual([Math.round(state(rt).position.x), state(rt).position.y, state(rt).position.z, state(rt).rotation.yaw], [0, 80, 0, 90]);
  await rt.tick(1100);
  assert.strictEqual(rt.intervals(), 0, "geen controle meer als niemand iets vasthoudt");
  rt.api.Unregister("object", "steen"); rt.api.Unregister("object", "tweede");
  assert.strictEqual(rt.regs.size, 0);
});

test("weggaan, doodgaan of van wereld wisselen laat het object achter", async () => {
  const rt = createRuntime();
  reg(rt, { carry: true });
  const a = rt.player(1);
  await rt.api.PickupObject(a, "steen"); a.position = at(700); rt.leave(a);
  assert.deepStrictEqual(state(rt).position, at(700, 0, 0));
  const b = rt.player(2, at(700));
  await rt.api.PickupObject(b, "steen"); rt.fire("playerDied", b);
  assert.deepStrictEqual([state(rt).carriedBy, b.props.size], [null, 0]);
  await rt.api.PickupObject(b, "steen"); b.virtualWorld = 5; b.position = at(0); await rt.tick(1100);
  assert.deepStrictEqual(state(rt), { active: false, visible: true, position: at(700, 0, 0), rotation: { pitch: 0, yaw: 0, roll: 0 }, carriedBy: null }, "blijft in zijn eigen wereld");
  b.virtualWorld = 0; b.position = at(700);
  await rt.api.PickupObject(b, "steen"); rt.fire("resourceStop", RES);
  assert.deepStrictEqual([b.props.size, rt.objects.size, rt.regs.size], [0, 0, 0]);
  await rt.tick(1100);
  assert.strictEqual(rt.intervals(), 0);
});

test("bewaren: plek en stand overleven een herstart, wie het vasthield niet", async () => {
  const rt = createRuntime(), p = rt.player(1);
  reg(rt, { persist: true, carry: true, toggle: true });
  rt.api.SetObjectState("steen", { active: true, position: at(400), moveMs: 0 });
  p.position = at(400);
  await rt.api.PickupObject(p, "steen");
  await rt.stop();
  const next = createRuntime({ dir: rt.tmp });
  reg(next, { persist: true, carry: true, toggle: true });
  assert.deepStrictEqual([state(next).active, state(next).position, state(next).carriedBy], [true, at(400), null]);
});

test("iets uit de game zelf en een plek zonder model", async () => {
  const rt = createRuntime(), p = rt.player(1);
  rt.api.RegisterObject({ id: "boekenkast", resource: RES, levelObject: "SUB_B:Kast_3" });
  rt.api.SetObjectState("boekenkast", { visible: false });
  assert.ok(rt.hidden.has("SUB_B:Kast_3"));
  assert.strictEqual(await rt.pick(p, "tu-worldsync:object:boekenkast", "activate"), false);
  rt.api.Unregister("object", "boekenkast");
  assert.strictEqual(rt.hidden.size, 0);
  rt.api.RegisterObject({ id: "altaar", resource: RES, position: at(0), access: { houses: ["Slytherin"] } });
  assert.strictEqual(rt.regs.get("tu-worldsync:object:altaar").type, "sphere");
  await rt.pick(p, "tu-worldsync:object:altaar", "activate");
  assert.strictEqual(rt.api.Get("object", "altaar").state.active, false);
  assert.throws(() => rt.api.RegisterObject({ id: "x", resource: RES, position: at(0), carry: true }), /model/);
});

test("tijdelijk object verdwijnt vanzelf", async () => {
  const rt = createRuntime();
  reg(rt, { ttlMs: 2000 });
  await rt.tick(2100);
  assert.deepStrictEqual([rt.objects.size, rt.regs.size, rt.api.Get("object", "steen")], [0, 0, null]);
});
