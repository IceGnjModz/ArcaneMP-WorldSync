// Fase 4: deuren. Draaien: npm test
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { createRuntime, plain } = require("./runtime");
const RES = "test-res";
const at = (x, y = 0, z = 90) => ({ x, y, z });
const WALL = "/Game/Test/SM_Muur.SM_Muur";
const double = (extra = {}) => ({ id: "grote-zaal", resource: RES, position: at(0), parts: [{ door: "BP_Door_L:guid1" }, { door: "BP_Door_R:guid2" }], ...extra });

test("dubbele deur: beide helften krijgen samen één stand, en dezelfde stand kost niets", () => {
  const rt = createRuntime();
  rt.api.RegisterDoor(double({ locked: true }));
  const hold = (locked, open) => ({ locked, open, lockLevel: null });
  assert.deepStrictEqual([...rt.doors.values()], [hold(true, false), hold(true, false)]);
  const before = rt.count.doors;
  assert.strictEqual(rt.api.SetDoorState("grote-zaal", { locked: true }), false);
  assert.strictEqual(rt.api.SetDoorState("grote-zaal", { open: true }), false, "op slot gaat niet open");
  assert.strictEqual(rt.count.doors, before);
  assert.strictEqual(rt.api.SetDoorState("grote-zaal", { locked: false, open: true }), true);
  assert.deepStrictEqual([...rt.doors.values()], [hold(false, true), hold(false, true)]);
  rt.api.SetDoorState("grote-zaal", { locked: true });
  assert.deepStrictEqual(plain(rt.api.Get("door", "grote-zaal").state), { open: false, locked: true });
  const change = rt.seen.filter(([n]) => n === "tu-worldsync:change").at(-1)[1];
  assert.deepStrictEqual(plain([change.kind, change.id, change.previous]), ["door", "grote-zaal", { open: true, locked: false }]);
});

test("loslaten raakt alleen onze eigen assen; dezelfde deur kan niet in twee registraties", () => {
  const rt = createRuntime();
  rt.Doors.set("BP_Door_L:guid1", { lockLevel: 3 }); // zoals hmp-doors dat doet
  rt.api.RegisterDoor(double());
  assert.throws(() => rt.api.RegisterDoor({ id: "kopie", resource: RES, door: "BP_Door_R:guid2" }), /hoort al bij/);
  rt.fire("resourceStop", RES);
  assert.deepStrictEqual(rt.doors.get("BP_Door_L:guid1"), { locked: null, open: null, lockLevel: 3 });
  assert.strictEqual(rt.doors.size, 1);
  rt.Doors.set("bezet", { locked: true });
  rt.api.RegisterDoor({ id: "b", resource: RES, door: "bezet" });
  assert.ok(rt.logs.some((l) => /andere resource hield 'bezet' al vast/.test(l)));
});

test("toegang: groep, personage, afdeling, item en eigen controle; fout of geen hmp-core is nee", async () => {
  const rt = createRuntime();
  const p = rt.player(1);
  const tryIt = async (access) => { rt.api.RegisterDoor({ id: "d", resource: RES, position: at(0), door: "x", persist: false, access }); rt.api.SetDoorState("d", { open: false }); return (await rt.api.UseDoor(p, "d", "open")).ok; };
  assert.strictEqual(await tryIt({ groups: [{ key: "staff", minimumGrade: 2 }] }), false);
  rt.groups.set("1:staff", 2);
  assert.strictEqual(await tryIt({ groups: [{ key: "staff", minimumGrade: 2 }] }), true);
  assert.strictEqual(await tryIt({ characters: [10] }), true);
  assert.strictEqual(await tryIt({ characters: [11] }), false);
  assert.strictEqual(await tryIt({ houses: ["Slytherin"], characters: [10] }), true);
  assert.strictEqual(await tryIt({ houses: ["Slytherin"], characters: [10], mode: "all" }), false);
  assert.strictEqual(await tryIt({ items: [{ name: "sleutel", amount: 1 }] }), false);
  p.items = { sleutel: 1 };
  assert.strictEqual(await tryIt({ items: ["sleutel"] }), true);
  assert.strictEqual(await tryIt({ houses: ["Ravenclaw"], check: async () => "Niet nu." }), false);
  assert.strictEqual(await tryIt(() => { throw new Error("stuk"); }), false);
  assert.strictEqual(await tryIt(false), false);
  assert.throws(() => rt.api.RegisterDoor({ id: "d", resource: RES, door: "x", access: { group: ["staff"] } }), /onbekend veld 'group'/);
  const bare = createRuntime({ core: false });
  bare.api.RegisterDoor({ id: "d", resource: RES, position: at(0), door: "x", access: { groups: ["staff"] } });
  assert.strictEqual((await bare.api.UseDoor(bare.player(1), "d", "open")).ok, false);
});

test("knoppen via de target: alleen wat kan, met afstand, virtuele wereld en slotrecht", async () => {
  const rt = createRuntime();
  rt.api.RegisterDoor(double({ access: { houses: ["Ravenclaw"] }, persist: false }));
  const key = "tu-worldsync:door:grote-zaal", p = rt.player(1), far = rt.player(2, at(5000)), snake = rt.player(3, at(0), { house: "Slytherin" }), world = rt.player(4, at(0), { virtualWorld: 3 });
  assert.strictEqual(await rt.pick(world, key, "open"), false);
  assert.strictEqual(await rt.pick(p, key, "close"), false);
  await rt.pick(far, key, "open"); await rt.pick(snake, key, "open");
  assert.strictEqual(rt.api.Get("door", "grote-zaal").state.open, false);
  assert.deepStrictEqual(rt.notes.map(([id]) => id), [2, 3]);
  assert.strictEqual(await rt.pick(snake, key, "lock"), false);
  await rt.pick(p, key, "open");
  assert.strictEqual(rt.api.Get("door", "grote-zaal").state.open, true);
  await rt.pick(p, key, "lock"); // binnen de wachttijd: telt niet
  assert.strictEqual(rt.api.Get("door", "grote-zaal").state.locked, false);
  await rt.tick(500);
  await rt.pick(p, key, "lock");
  assert.deepStrictEqual(plain(rt.api.Get("door", "grote-zaal").state), { open: false, locked: true });
  // arcane-target herstart: knoppen komen terug, zonder dubbele.
  rt.regs.clear();
  rt.fire("resourceStart", "arcane-target");
  assert.deepStrictEqual([...rt.regs.keys()], [key]);
  // Zonder regels mag iedereen openen, maar het slot is van de server.
  rt.api.RegisterDoor({ id: "vrij", resource: RES, position: at(0), door: "y" });
  assert.strictEqual((await rt.api.UseDoor(p, "vrij", "open")).ok, true);
  assert.strictEqual((await rt.api.UseDoor(p, "vrij", "lock")).ok, false);
});

test("geheime deur als eigen object: schuift soepel, draait mee met zijn yaw, en de timer stopt daarna", async () => {
  const rt = createRuntime();
  rt.api.RegisterDoor({ id: "geheim", resource: RES, interact: false, model: WALL, position: at(100, 200, 0), rotation: { yaw: 90 }, openTo: { offset: { x: 300 }, rotation: { yaw: 30 } }, moveMs: 1000, virtualWorld: 4, map: "Kerker" });
  const o = rt.objects.get("tu-worldsync:door:geheim:0");
  assert.deepStrictEqual([o.virtualWorld, o.map, o.data.yaw, o.data.streamRange], [4, "Kerker", 90, 10000]);
  assert.strictEqual(rt.regs.size, 0);
  rt.api.SetDoorState("geheim", { open: true });
  await rt.tick(500);
  assert.ok(o.position.y > 300 && o.position.y < 400, `halverwege: ${o.position.y}`);
  await rt.tick(1000);
  assert.deepStrictEqual([Math.round(o.position.x), Math.round(o.position.y), o.rotation.y], [100, 500, 120]);
  assert.strictEqual(rt.intervals(), 0);
  assert.strictEqual(rt.count.objects, 1, "zelfde object, niet opnieuw gemaakt");
  rt.api.SetDoorState("geheim", { open: false }); await rt.tick(300); rt.api.SetDoorState("geheim", { open: true }); await rt.tick(2000);
  assert.strictEqual(Math.round(o.position.y), 500);
  await rt.stop();
  assert.strictEqual(rt.objects.size, 0);
});

test("verdwijnende muur en poort van de game", async () => {
  const rt = createRuntime();
  rt.api.RegisterDoor({ id: "muur", resource: RES, parts: [{ hide: "SUB_A:Wall_1" }, { gate: "BP_Portcullis_2" }], open: true });
  assert.ok(rt.hidden.has("SUB_A:Wall_1"));
  assert.deepStrictEqual(rt.gates.get("BP_Portcullis_2"), { locked: false, open: true });
  rt.api.SetDoorState("muur", { open: false });
  assert.strictEqual(rt.hidden.size, 0);
  rt.api.SetDoorState("muur", { open: true });
  await rt.stop();
  assert.strictEqual(rt.hidden.size + rt.gates.size, 0, "bij stoppen komt de muur terug");
});

test("automatisch dicht en op slot; stand overleeft een herstart", async () => {
  const rt = createRuntime();
  const def = double({ autoCloseMs: 3000, autoLock: true });
  rt.api.RegisterDoor(def);
  rt.api.SetDoorState("grote-zaal", { open: true });
  await rt.tick(2000);
  await rt.stop();
  const next = createRuntime({ dir: rt.tmp });
  next.api.RegisterDoor(def);
  assert.strictEqual(next.doors.get("BP_Door_L:guid1").open, true);
  await next.tick(3500);
  assert.deepStrictEqual(plain(next.api.Get("door", "grote-zaal").state), { open: false, locked: true });
});

test("Alohomora: alleen wie mag krijgt het slot, en daarna is de hele deur van slot", async () => {
  const rt = createRuntime();
  rt.api.RegisterDoor(double({ locked: true, pickable: true, access: { characters: [10] } }));
  const p = rt.player(1), other = rt.player(2);
  for (const x of [p, other]) rt.fire("doorUnlockRequest", x, { selector: "BP_Door_L:guid1", name: "BP_Door_L", id: "BP_Door_L:guid1" });
  await rt.flush();
  assert.deepStrictEqual(rt.allowed, [[1, "BP_Door_L:guid1"]]);
  rt.fire("doorUnlocked", p, { name: "BP_Door_L", id: "BP_Door_L:guid1", path: "", shared: true });
  assert.strictEqual(rt.doors.get("BP_Door_R:guid2").locked, false);
});

test("oudere server zonder Doors: geen fout, stand blijft bijgehouden", () => {
  const rt = createRuntime({ without: ["Doors", "WorldObject"] });
  rt.api.RegisterDoor(double());
  rt.api.RegisterDoor({ id: "eigen", resource: RES, model: WALL, position: at(0) });
  assert.strictEqual(rt.api.SetDoorState("grote-zaal", { open: true }), true);
  assert.strictEqual(rt.logs.filter((l) => /geen Doors/.test(l)).length, 1);
  assert.deepStrictEqual(plain(rt.api.Status().missing), ["WorldObject", "Doors"]);
});
