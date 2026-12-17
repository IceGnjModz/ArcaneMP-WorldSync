// Fase 6: puzzels, met als eindproef vier schakelaars en een geheime deur. Draaien: npm test
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { createRuntime, plain } = require("./runtime");
const RES = "test-res", FX = "/Game/Test/NS_Vonk.NS_Vonk", MODEL = "/Game/Test/SM_Hendel.SM_Hendel";
const at = (x, y = 0, z = 90) => ({ x, y, z });
const puzzle = (rt, id = "p") => plain(rt.api.Get("puzzle", id).state);
const events = (rt) => rt.seen.filter(([n]) => n === "tu-worldsync:puzzle").map(([, e]) => e.event);

/** Het voorbeeld uit de opdracht. */
function fourSwitches(rt, extra = {}) {
  const ids = ["a", "b", "c", "d"];
  ids.forEach((id, i) => {
    rt.api.RegisterObject({ id: `hendel-${id}`, resource: RES, model: MODEL, position: at(i * 100), activeRotation: { roll: 90 }, moveMs: 0 });
    rt.api.RegisterParticle({ id: `gloed-${id}`, resource: RES, path: FX, attach: { object: `hendel-${id}` } });
  });
  rt.api.RegisterDoor({ id: "geheim", resource: RES, model: MODEL, position: at(800), openTo: { offset: { z: -300 } }, locked: true, moveMs: 1000, interact: false });
  rt.api.RegisterPuzzle({ id: "p", resource: RES, type: "sequence", solution: ["c", "a", "d", "b"], announce: true,
    elements: ids.map((id) => ({ id, object: `hendel-${id}`, particle: `gloed-${id}` })), links: { doors: ["geheim"] }, ...extra });
}
const key = (id) => `tu-worldsync:object:hendel-${id}`;

test("vier schakelaars in de juiste volgorde openen de geheime deur, voor iedereen in de buurt en voor wie later komt", async () => {
  const rt = createRuntime();
  fourSwitches(rt, { client: true });
  const a = rt.player(1), b = rt.player(2, at(300)), far = rt.player(3, at(50000));
  await rt.tick(300);
  const lit = () => ["a", "b", "c", "d"].filter((id) => rt.fx.has(`tu-worldsync:particle:gloed-${id}`)).join("");
  const turned = () => ["a", "b", "c", "d"].filter((id) => rt.objects.get(key(id)).rotation.z === 90).join("");
  const press = async (p, id) => { const r = await rt.pick(p, key(id), id); await rt.tick(400); return r; };

  // Twee spelers samen: iedereen ziet dezelfde hendels omgaan.
  await press(a, "c"); await press(b, "a");
  assert.deepStrictEqual([lit(), turned(), puzzle(rt).progress], ["ac", "ac", ["c", "a"]]);
  assert.strictEqual(await press(a, "c"), false, "een omgezette hendel heeft geen knop meer");
  await press(a, "b"); // fout
  assert.deepStrictEqual([lit(), turned(), puzzle(rt).progress], ["", "", []]);
  assert.strictEqual(rt.api.Get("door", "geheim").state.open, false);

  for (const [p, id] of [[a, "c"], [b, "a"], [a, "d"], [b, "b"]]) await press(p, id);
  assert.strictEqual(puzzle(rt).solved, true);
  assert.deepStrictEqual(plain(rt.api.Get("door", "geheim").state), { open: true, locked: false });
  await rt.tick(1500);
  assert.strictEqual(rt.objects.get("tu-worldsync:door:geheim:0").position.z, -210, "de deur is echt weggezakt");
  assert.deepStrictEqual(events(rt), ["input", "input", "failed", "input", "input", "input", "solved"]);
  assert.ok(rt.notes.some(([id, t]) => id === 2 && /opengaan/.test(t)));
  assert.ok(!rt.notes.some(([id]) => id === 3), "ver weg: geen melding");
  assert.strictEqual(far.sent.length, 0, "ver weg: geen verkeer");
  // Nieuwkomer: object en effecten komen van ArcaneMP, de puzzelstand van ons.
  const late = rt.player(4); await rt.tick(400);
  assert.strictEqual(rt.synced(late).at(-1).s[0][3].solved, true);
  // De oplossing staat in geen enkel bericht.
  assert.ok(![a, b, late].some((p) => p.sent.some(([, d]) => /solution/.test(d || ""))));
  assert.strictEqual(await rt.pick(a, key("a"), "a"), false);

  await rt.stop();
  const next = createRuntime({ dir: rt.tmp });
  fourSwitches(next);
  assert.deepStrictEqual([puzzle(next).solved, next.api.Get("door", "geheim").state.open], [true, true], "na een herstart nog open");
  next.api.SetDoorState("geheim", { open: false }); await next.stop();
  const third = createRuntime({ dir: rt.tmp });
  fourSwitches(third);
  assert.deepStrictEqual([puzzle(third).solved, third.api.Get("door", "geheim").state.open], [true, false], "dichtgedaan blijft dicht");
  third.api.ResetPuzzle("p");
  assert.deepStrictEqual([puzzle(third).solved, third.api.Get("door", "geheim").state.locked], [false, true]);
});

test("registratievolgorde maakt niet uit: deur en objecten mogen later komen", () => {
  const rt = createRuntime();
  rt.api.RegisterPuzzle({ id: "p", resource: RES, type: "sequence", solution: ["a"], elements: [{ id: "a", object: "hendel-a", particle: "gloed-a" }], links: { doors: ["geheim"], objects: [{ id: "kist", solved: { visible: true }, unsolved: { visible: false } }] } });
  assert.strictEqual(rt.api.CompletePuzzle("p"), true);
  assert.strictEqual(rt.api.CompletePuzzle("p"), false);
  rt.api.RegisterObject({ id: "hendel-a", resource: RES, model: MODEL, position: at(0) });
  rt.api.RegisterParticle({ id: "gloed-a", resource: RES, path: FX, position: at(0) });
  rt.api.RegisterDoor({ id: "geheim", resource: RES, door: "d", locked: true });
  rt.api.RegisterObject({ id: "kist", resource: RES, model: MODEL, position: at(0), visible: false });
  assert.deepStrictEqual([rt.api.Get("object", "hendel-a").state.active, rt.fx.size, rt.doors.get("d").open, rt.api.Get("object", "kist").state.visible], [true, 1, true, true]);
  // Bij een puzzel verdwijnt de eigen aan/uit-knop van het object.
  assert.deepStrictEqual(rt.regs.get("tu-worldsync:object:hendel-a").options.map((o) => o.name), ["a"]);
  rt.api.Unregister("puzzle", "p");
  assert.deepStrictEqual(rt.regs.get("tu-worldsync:object:hendel-a").options.map((o) => o.name), ["activate", "deactivate"]);
});

test("drukplaten: samen erop staan, met minimaal aantal spelers; eraf stappen telt weer af", async () => {
  const rt = createRuntime(), hits = [];
  rt.api.RegisterPuzzle({ id: "p", resource: RES, type: "all", minPlayers: 2, resetAfterMs: 5000, onSolve: (e) => hits.push(e.players),
    elements: [{ id: "links", kind: "plate", position: at(0, 0, 0) }, { id: "rechts", kind: "plate", position: at(150, 0, 0) }] });
  const a = rt.player(1, at(0)); await rt.tick(200);
  assert.strictEqual(puzzle(rt).values.links, true);
  const b = rt.player(2, at(150)); await rt.tick(200);
  assert.deepStrictEqual([puzzle(rt).solved, plain(hits)], [true, [[1, 2]]]);
  a.position = at(1000); await rt.tick(5200);
  assert.deepStrictEqual([puzzle(rt).solved, puzzle(rt).values], [false, { links: false, rechts: true }], "na de reset telt wie er nog staat");
  a.position = at(0); await rt.tick(200);
  assert.strictEqual(puzzle(rt).solved, true);
  rt.leave(a); rt.leave(b); await rt.tick(6000);
  assert.deepStrictEqual(puzzle(rt).values, { links: false, rechts: false });
  // Eén speler op twee overlappende platen is niet genoeg.
  const solo = createRuntime(), p = solo.player(1);
  solo.api.RegisterPuzzle({ id: "p", resource: RES, type: "all", minPlayers: 2, announce: true, elements: ["x", "y"].map((id) => ({ id, kind: "plate", position: at(0, 0, 0) })) });
  await solo.tick(200);
  assert.strictEqual(puzzle(solo).solved, false);
  assert.ok(solo.notes.some(([id, t]) => id === p.id && /meer mensen/.test(t)));
});

test("object op een plek leggen: oppakken en neerzetten lost op", async () => {
  const rt = createRuntime(), p = rt.player(1, at(500));
  rt.api.RegisterObject({ id: "bol", resource: RES, model: MODEL, position: at(500), carry: true });
  rt.api.RegisterPuzzle({ id: "p", resource: RES, type: "all", elements: [{ id: "altaar", kind: "object", object: "bol", position: at(0, 0, 0) }] });
  await rt.api.PickupObject(p, "bol"); p.position = at(50);
  assert.strictEqual(puzzle(rt).solved, false, "vasthouden telt niet");
  assert.strictEqual(rt.api.DropObject(p, at(10, 0, 0)).ok, true);
  assert.strictEqual(puzzle(rt).solved, true);
  // Ligt het object er al bij het registreren, dan telt het ook.
  rt.api.RegisterPuzzle({ id: "q", resource: RES, type: "all", elements: [{ id: "altaar", kind: "plate", objects: true, position: at(0, 0, 0) }] });
  assert.strictEqual(puzzle(rt, "q").solved, true);
});

test("runen draaien tot de juiste combinatie; draaiing en effect per waarde volgen", async () => {
  const rt = createRuntime(), p = rt.player(1);
  for (const id of ["r1", "r2"]) rt.api.RegisterObject({ id, resource: RES, model: MODEL, position: at(0), rotation: { yaw: 10 }, moveMs: 0 });
  rt.api.RegisterParticle({ id: "zon", resource: RES, path: FX, position: at(0) });
  const values = ["maan", "zon", "ster"];
  rt.api.RegisterPuzzle({ id: "p", resource: RES, type: "combination", solution: { r1: "zon", r2: "ster" },
    elements: [{ id: "r1", kind: "rune", object: "r1", values, rotateStep: 120, particles: { zon: "zon" } }, { id: "r2", kind: "rune", object: "r2", values, rotateStep: 120 }] });
  const use = async (id, v) => { const r = await rt.api.UsePuzzle(p, "p", id, v); return r.ok; };
  await use("r1");
  assert.deepStrictEqual([rt.objects.get("tu-worldsync:object:r1").rotation.y, rt.fx.size], [130, 1]);
  await use("r1"); assert.strictEqual(rt.fx.size, 0);
  await use("r1"); await use("r1"); // weer rond
  assert.strictEqual(puzzle(rt).values.r1, "zon");
  await assert.rejects(use("r2", "komeet"), /past niet/);
  await use("r2", "ster");
  assert.strictEqual(puzzle(rt).solved, true);
  const bad = (d) => () => rt.api.RegisterPuzzle({ id: "x", resource: RES, type: "combination", elements: [{ id: "r", position: at(0), values }], ...d });
  assert.throws(bad({ solution: { r: "maan" } }), /al de oplossing/);
  assert.throws(bad({ solution: { r: "komeet" } }), /kan niet voorkomen/);
  assert.throws(bad({ solution: { z: "maan" } }), /bestaat niet/);
});

test("tijd: terugspringende schakelaars en een tijdslimiet", async () => {
  const rt = createRuntime(), fails = [];
  rt.api.RegisterPuzzle({ id: "p", resource: RES, type: "all", elements: ["a", "b"].map((id) => ({ id, position: at(0), holdMs: 1000 })) });
  rt.api.UpdatePuzzle("p", { input: "a" }); await rt.tick(1100);
  assert.strictEqual(puzzle(rt).values.a, false);
  rt.api.UpdatePuzzle("p", { input: "b" }); rt.api.UpdatePuzzle("p", { input: "a" }); await rt.tick(1500);
  assert.deepStrictEqual([puzzle(rt).solved, puzzle(rt).values], [true, { a: true, b: true }]);
  rt.api.RegisterPuzzle({ id: "t", resource: RES, type: "sequence", solution: ["a", "b"], timeLimitMs: 3000, elements: ["a", "b"].map((id) => ({ id, position: at(0) })), onFail: (e) => fails.push(e.reason) });
  await rt.tick(4000);
  assert.deepStrictEqual(fails, [], "de tijd loopt pas vanaf de eerste handeling");
  rt.api.UpdatePuzzle("t", { input: "a" }); await rt.tick(3100);
  assert.deepStrictEqual([fails, puzzle(rt, "t").progress], [["timeout"], []]);
  assert.strictEqual([...rt.timers.values()].length, 1, "alleen de opslagtimer of niets blijft over");
});

test("eigen puzzel, weigeren, toegang en afstand", async () => {
  const rt = createRuntime(), p = rt.player(1), far = rt.player(2, at(9000));
  let count = 0;
  rt.api.RegisterPuzzle({ id: "p", resource: RES, type: "custom", access: { houses: ["Ravenclaw"] }, elements: [{ id: "bel", position: at(0) }, { id: "nep", position: at(0) }],
    onInput: ({ id, element }) => { if (element === "nep") return false; count++; rt.api.UpdatePuzzle(id, { data: { slagen: count } }); if (count === 3) rt.api.CompletePuzzle(id); return true; } });
  assert.strictEqual((await rt.api.UsePuzzle(p, "p", "nep")).ok, false);
  assert.strictEqual((await rt.api.UsePuzzle(far, "p", "bel")).ok, false);
  p.house = "Slytherin"; assert.strictEqual((await rt.api.UsePuzzle(p, "p", "bel")).ok, false);
  p.house = "Ravenclaw";
  for (let i = 0; i < 3; i++) await rt.pick(p, "tu-worldsync:puzzle:p/bel", "bel").then(() => rt.tick(400));
  assert.deepStrictEqual([puzzle(rt).solved, puzzle(rt).data], [true, { slagen: 3 }]);
});

test("late database: bewaarde voortgang wint ook als er al iemand op een plaat staat", async () => {
  let up = false;
  const rows = [{ kind: "puzzle", entry_id: "p", state_json: JSON.stringify({ solved: false, progress: [], values: { s: true }, by: {}, data: {}, until: 0 }) }];
  const rt = createRuntime({ mysql: { status: () => ({ state: up ? "ready" : "error" }), ready: async () => up, migrate: async () => {}, query: async () => rows, update: async () => {} } });
  rt.api.RegisterPuzzle({ id: "p", resource: RES, type: "all", elements: [{ id: "plaat", kind: "plate", position: at(0, 0, 0) }, { id: "s", position: at(0) }, { id: "z", position: at(0) }] });
  rt.player(1); await rt.tick(300);
  assert.deepStrictEqual(puzzle(rt).values, { plaat: true, s: false, z: false });
  up = true; await rt.tick(31000);
  assert.deepStrictEqual(puzzle(rt).values, { plaat: true, s: true, z: false });
});
