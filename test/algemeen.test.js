// Fase 8: client, config, beheer en prestaties. Draaien: npm test
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createRuntime, plain } = require("./runtime");
const ROOT = path.join(__dirname, ".."), RES = "test-res", MODEL = "/Game/Test/SM_Steen.SM_Steen";
const at = (x, y = 0, z = 90) => ({ x, y, z });

test("client: bewaart alleen wat de server stuurt, meldt wijzigingen en ruimt op", async () => {
  const on = {}, api = {}, sent = [], got = [];
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "client/main.js"), "utf8"), { console, Events: { on: (n, f) => { on[n] = f; }, emitServer: (...a) => sent.push(a) }, Exports: { register: (n, f) => { api[n] = f; } } });
  assert.deepStrictEqual(sent, [["tu-worldsync:ready", "{}"]]);
  const off = api.OnChange((e) => got.push([e.type, e.id, e.rev]));
  // Echte berichten van de echte server.
  const rt = createRuntime();
  rt.api.RegisterDoor({ id: "d", resource: RES, door: "x", position: at(0), client: true });
  const p = rt.player(1), pump = () => { for (const [n, d] of p.sent.splice(0)) on[n](d); };
  await rt.tick(300); pump();
  rt.api.SetDoorState("d", { open: true }); await rt.tick(300); pump();
  assert.deepStrictEqual(plain(api.Get("door", "d").state), { open: true, locked: false });
  api.Get("door", "d").state.open = false;
  assert.strictEqual(api.List("door")[0].state.open, true, "een kopie, de bewaarde stand blijft heel");
  p.position = at(99999); await rt.tick(3000); pump();
  assert.strictEqual(api.Get("door", "d"), null);
  assert.deepStrictEqual(got, [["state", "d", 0], ["state", "d", 1], ["gone", "d", 1]]);
  on["tu-worldsync:sync"]("kapot{"); off(); on.resourceStop("tu-worldsync");
});

test("alle exports uit package.json bestaan, en omgekeerd", () => {
  const listed = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).mafiahub.exports;
  assert.deepStrictEqual([...Object.keys(createRuntime().api), "OnChange"].sort(), [...listed].sort());
});

test("config: het voorbeeldbestand werkt zonder code, een foute regel houdt de rest niet tegen", async () => {
  const { world } = JSON.parse(fs.readFileSync(path.join(ROOT, "voorbeelden/vier-schakelaars.json"), "utf8"));
  const rt = createRuntime({ config: { world: { ...world, particles: [{ id: "fout" }] } } });
  assert.ok(rt.logs.some((l) => /world\.particles\[0\]/.test(l)));
  assert.ok(rt.seen.some(([n]) => n === "tu-worldsync:ready"));
  const p = rt.player(1, at(200));
  for (const [o, e] of [["3", "drie"], ["1", "een"], ["4", "vier"], ["2", "twee"]]) { await rt.pick(p, `tu-worldsync:object:kelder-${o}`, e); await rt.tick(400); }
  assert.strictEqual(rt.api.Get("door", "kelder-geheim").state.open, true);
});

test("staffcommando: alleen staf, en het voorbeeld is te spelen", async () => {
  const rt = createRuntime(), p = rt.player(1);
  assert.deepStrictEqual(await rt.run(p, "worldsync status"), ["Alleen voor staf."]);
  rt.groups.set("1:admin", 1);
  assert.match((await rt.run(p, "worldsync voorbeeld"))[0], /3, 1, 4, 2/);
  assert.match((await rt.run(p, "worldsync status"))[0], /4 object, 1 door, 1 puzzle/);
  for (const i of ["3", "1", "4", "2"]) { assert.strictEqual(await rt.pick(p, `tu-worldsync:object:demo-${i}`, i), true); await rt.tick(400); }
  assert.strictEqual(rt.api.Get("door", "demo-deur").state.open, true);
  await rt.tick(31000);
  assert.deepStrictEqual(plain(rt.api.Get("door", "demo-deur").state), { open: false, locked: true });
  assert.deepStrictEqual(await rt.run(p, "worldsync deur demo-deur open"), ["Er veranderde niets (zit hij op slot?)."]);
  await rt.run(p, "worldsync deur demo-deur los");
  assert.deepStrictEqual(await rt.run(p, "worldsync herstel deur demo-deur"), ["Terug naar de beginstand."]);
  assert.match((await rt.run(p, "worldsync deur bestaat-niet open"))[0], /bestaat niet/);
  assert.match((await rt.run(p, "worldsync constructor"))[0], /Kies uit/);
  for (const c of ["lijst", "lijst deur", "info deur demo-deur", "effecten", "positie", "debug", "puzzel demo reset", "effect", "object"]) assert.ok((await rt.run(p, `worldsync ${c}`)).length, c);
  await rt.run(p, "worldsync voorbeeld weg");
  assert.strictEqual(rt.api.List().length, 0);
  assert.deepStrictEqual(await rt.run(p, "neerzetten"), ["Je hebt niets vast."]);
});

test("prestaties: 1000 registraties en 100 spelers; stilstand kost niets, een wijziging gaat alleen naar wie dichtbij is", async () => {
  const rt = createRuntime();
  for (let i = 0; i < 1000; i++) {
    const o = { id: `n${i}`, resource: RES, position: at(i * 1000), client: { radius: 2000 }, persist: true };
    if (i % 2) rt.api.RegisterDoor({ ...o, door: `deur-${i}`, interact: false }); else rt.api.RegisterObject({ ...o, model: MODEL, interact: false });
  }
  for (let i = 1; i <= 100; i++) rt.player(i, at(i * 10000));
  await rt.tick(3000);
  const m = () => rt.api.Status().metrics, before = m(), native = { ...rt.count };
  await rt.tick(20000);
  assert.deepStrictEqual([m().messages, m().nativeCalls, rt.intervals()], [before.messages, before.nativeCalls, 0], "stilstand: geen bericht, geen aanroep, geen timer");
  // Elke deur drie keer heen en weer binnen één bundel: hooguit één bericht per speler, met de laatste stand.
  const start = process.hrtime.bigint();
  for (let k = 0; k < 3; k++) for (let i = 1; i < 1000; i += 2) rt.api.SetDoorState(`n${i}`, { open: k % 2 === 0 });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  for (let i = 1; i < 1000; i += 2) rt.api.SetDoorState(`n${i}`, { open: true }); // zelfde stand
  await rt.tick(3000);
  assert.strictEqual(m().messages - before.messages, 100);
  assert.strictEqual(m().changes - before.changes, 1500);
  assert.strictEqual(rt.count.doors - native.doors, 1500);
  assert.ok(m().saves - before.saves <= 1, "één keer opslaan voor alles");
  assert.ok(ms < 1500, `1500 wijzigingen in ${ms.toFixed(0)} ms`);
  console.log(`      1500 wijzigingen: ${ms.toFixed(0)} ms, ${m().bytes - before.bytes} tekens naar 100 spelers`);
  await rt.stop();
  assert.deepStrictEqual([rt.objects.size, rt.doors.size, rt.zones.size, rt.timers.size], [0, 0, 0, 0], "na stoppen is alles weg");
});
