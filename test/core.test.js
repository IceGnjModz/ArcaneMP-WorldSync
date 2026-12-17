// Fase 2 en 3: gebieden, centrale status en opslag. Draaien: npm test
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { createRuntime, plain } = require("./runtime");
const RES = "test-res";
const at = (x, y = 0, z = 90) => ({ x, y, z });
const state = (extra = {}) => ({ id: "fontein", resource: RES, position: at(0), client: { radius: 1000 }, initial: { kleur: "blauw" }, ...extra });

for (const without of [[], ["Zone"]]) {
  const name = without.length ? "eigen meting (zonder Zone)" : "Zone van ArcaneMP";
  test(`gebied via ${name}: alleen wie dichtbij is krijgt de status, en alleen wijzigingen`, async () => {
    const rt = createRuntime({ without });
    rt.api.RegisterState(state());
    const near = rt.player(1, at(500)), far = rt.player(2, at(9000));
    const other = rt.player(3, at(100), { virtualWorld: 7 }), dungeon = rt.player(4, at(100), { area: "Kerker" });
    await rt.tick(1000);
    assert.deepStrictEqual(rt.synced(near), [{ s: [["state", "fontein", 0, { kleur: "blauw" }]], r: [] }]);
    assert.strictEqual(far.sent.length + other.sent.length + dungeon.sent.length, 0);
    // Dezelfde waarde: niets de deur uit. Drie snelle wijzigingen: één bericht met de laatste stand.
    assert.strictEqual(rt.api.SetState("fontein", { kleur: "blauw" }), false);
    rt.api.SetState("fontein", { kleur: "rood" });
    rt.api.SetState("fontein", { stand: 1 });
    rt.api.SetState("fontein", { stand: 2 });
    await rt.tick(1000);
    assert.deepStrictEqual(rt.synced(near).slice(1), [{ s: [["state", "fontein", 3, { kleur: "rood", stand: 2 }]], r: [] }]);
    // Wie later komt krijgt de actuele stand; wie weggaat krijgt niets meer.
    far.position = at(200);
    near.position = at(9000);
    await rt.tick(4000);
    assert.deepStrictEqual(rt.synced(far), [{ s: [["state", "fontein", 3, { kleur: "rood", stand: 2 }]], r: [] }]);
    assert.deepStrictEqual(rt.synced(near).at(-1), { s: [], r: ["state:fontein"] });
    const before = near.sent.length;
    rt.api.SetState("fontein", { stand: null });
    await rt.tick(1000);
    assert.strictEqual(near.sent.length, before);
    assert.deepStrictEqual(plain(rt.api.GetState("fontein")), { kleur: "rood" });
  });
}

test("heen en weer lopen op de grens kost niets; verbinding weg ruimt meteen op", async () => {
  const rt = createRuntime();
  rt.api.RegisterState(state());
  const p = rt.player(1, at(900));
  await rt.tick(500);
  for (let i = 0; i < 5; i++) { p.position = at(1100); await rt.tick(500); p.position = at(900); await rt.tick(500); }
  assert.strictEqual(rt.synced(p).length, 1);
  rt.leave(p);
  rt.api.SetState("fontein", { x: 1 });
  await rt.tick(500);
  assert.strictEqual(rt.synced(p).length, 1);
  const again = rt.player(1, at(0));
  await rt.tick(500);
  assert.strictEqual(rt.synced(again).length, 1);
  rt.clientHandlers.get("tu-worldsync:ready")(again); // client herstart
  await rt.tick(500);
  assert.strictEqual(rt.synced(again).length, 2);
});

test("eigen meting draait alleen als het nodig is; gelijke gebieden delen één zone", async () => {
  const rt = createRuntime({ without: ["Zone"] });
  await rt.tick(1000);
  assert.strictEqual(rt.intervals(), 0);
  rt.api.RegisterState(state());
  assert.strictEqual(rt.intervals(), 1);
  rt.api.Unregister("state", "fontein");
  assert.strictEqual(rt.intervals(), 0);
  const z = createRuntime();
  z.api.RegisterState(state());
  z.api.RegisterState(state({ id: "tweede" }));
  assert.strictEqual(z.zones.size, 1);
  z.api.Unregister("state", "fontein");
  assert.strictEqual(z.zones.size, 1);
  z.api.Unregister("state", "tweede");
  assert.strictEqual(z.zones.size, 0);
});

test("spelers bij elkaar: dichtbij, groepen die meebewegen en een eigen gebied", async () => {
  const rt = createRuntime();
  const a = rt.player(1, at(0)); rt.player(2, at(1000)); const c = rt.player(3, at(2000)); rt.player(4, at(50000)); rt.player(5, at(10), { virtualWorld: 2 });
  assert.deepStrictEqual(plain(rt.api.GetNearbyPlayers(a, 1500).map((n) => [n.player.id, n.distance])), [[2, 1000]]);
  assert.deepStrictEqual(plain(rt.api.GetProximityGroups(1200)), [[1, 2, 3], [4], [5]]);
  const changes = [], area = [];
  const off = rt.api.WatchProximityGroups((g) => changes.push(plain(g)), { range: 1200, intervalMs: 500 });
  rt.api.WatchArea({ resource: RES, position: at(9000), radius: 300 }, { onEnter: (id, p) => area.push(["in", id, p.nickname]), onLeave: (id) => area.push(["uit", id]) });
  await rt.tick(2000);
  assert.strictEqual(changes.length, 1);
  c.position = at(9000);
  await rt.tick(1000);
  assert.deepStrictEqual(changes[1], [[1, 2], [3], [4], [5]]);
  rt.leave(c);
  assert.deepStrictEqual(area, [["in", 3, "Speler3"], ["uit", 3]]);
  off();
  assert.strictEqual(rt.intervals(), 0);
  rt.fire("resourceStop", RES);
  assert.strictEqual(rt.zones.size, 0);
});

test("eigendom: een id is van één resource, en stoppen ruimt alles van die resource op", async () => {
  const rt = createRuntime();
  rt.api.RegisterState(state());
  assert.throws(() => rt.api.RegisterState(state({ resource: "ander" })), /al van resource/);
  assert.throws(() => rt.api.RegisterState(state({ id: "Fout Id" })), /ongeldig/);
  assert.throws(() => rt.api.RegisterState({ id: "x" }), /resource/);
  assert.throws(() => rt.api.SetState("bestaat-niet", {}), /bestaat niet/);
  rt.api.SetState("fontein", { stand: 5 });
  rt.api.RegisterState(state()); // opnieuw registreren houdt de stand
  assert.strictEqual(rt.api.GetState("fontein").stand, 5);
  rt.fire("resourceStop", "ander");
  assert.ok(rt.api.GetState("fontein"));
  rt.fire("resourceStop", RES);
  assert.strictEqual(rt.api.GetState("fontein"), null);
  assert.strictEqual(rt.zones.size, 0);
});

test("tijdelijke status verdwijnt vanzelf en wordt niet bewaard", async () => {
  const rt = createRuntime();
  rt.api.RegisterState(state({ ttlMs: 3000 }));
  rt.api.SetState("fontein", { a: 1 });
  const p = rt.player(1, at(0));
  await rt.tick(5000);
  assert.strictEqual(rt.api.GetState("fontein"), null);
  assert.deepStrictEqual(rt.synced(p).at(-1), { s: [], r: ["state:fontein"] });
  await rt.stop();
  assert.ok(!fs.existsSync(path.join(rt.tmp, "state.json")));
});

test("bestand: blijvende status overleeft een herstart, gebundeld geschreven", async () => {
  const rt = createRuntime();
  rt.api.RegisterState(state({ persist: true }));
  rt.api.RegisterState(state({ id: "los" }));
  rt.api.SetState("fontein", { stand: 1 });
  rt.api.SetState("fontein", { stand: 2 });
  rt.api.SetState("los", { stand: 9 });
  await rt.tick(3000);
  await new Promise((r) => setTimeout(r, 80)); // echte schijf
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(rt.tmp, "state.json"), "utf8")), { "state:fontein": { kleur: "blauw", stand: 2 } });
  assert.strictEqual(rt.api.Status().metrics.saves, 1);
  rt.api.SetState("fontein", { stand: 3 });
  await rt.stop(); // vóór de schrijftimer
  const next = createRuntime({ dir: rt.tmp });
  next.api.RegisterState(state({ persist: true }));
  assert.strictEqual(next.api.GetState("fontein").stand, 3);
  next.api.Unregister("state", "fontein", { forget: true });
  next.api.RegisterState(state({ persist: true }));
  assert.strictEqual(next.api.GetState("fontein").stand, undefined);
});

test("kapot bestand: kopie bewaren en doorgaan", async () => {
  const rt = createRuntime();
  fs.writeFileSync(path.join(rt.tmp, "state.json"), "{half");
  const next = createRuntime({ dir: rt.tmp });
  next.api.RegisterState(state({ persist: true }));
  assert.ok(fs.existsSync(path.join(rt.tmp, "state.json.kapot")));
  assert.ok(next.logs.some((l) => /onleesbaar/.test(l)));
});

/** hmp-mysql nagebootst: alleen de opdrachten die tu-worldsync gebruikt. test/db/mysql.cjs gebruikt een echte database. */
function fakeMysql() {
  const rows = new Map();
  const db = {
    rows, up: true, writes: 0,
    status: () => ({ state: db.up ? "ready" : "degraded" }), ready: async () => db.up, migrate: async () => ({ applied: [] }),
    query: async () => [...rows].map(([k, v]) => ({ kind: k.split("|")[0], entry_id: k.split("|")[1], state_json: v })),
    update: async (sql, v) => {
      if (!db.up) throw new Error("verbinding weg");
      db.writes++;
      if (/^INSERT/.test(sql)) for (let i = 0; i < v.length; i += 3) rows.set(`${v[i]}|${v[i + 1]}`, v[i + 2]);
      else for (let i = 0; i < v.length; i += 2) rows.delete(`${v[i]}|${v[i + 1]}`);
      return 1;
    },
  };
  return db;
}

test("database: gebundeld schrijven, storing overleven, en een late start wist geen nieuwe wijzigingen", async () => {
  const db = fakeMysql();
  const rt = createRuntime({ mysql: db });
  await rt.flush();
  for (let i = 0; i < 150; i++) { rt.api.RegisterState(state({ id: `s${i}`, persist: true, client: false })); rt.api.SetState(`s${i}`, { n: i }); }
  await rt.tick(2500);
  assert.strictEqual(db.rows.size, 150);
  assert.strictEqual(db.writes, 2);
  db.up = false;
  rt.api.SetState("s1", { n: "storing" });
  await rt.tick(3000);
  assert.match(db.rows.get("state|s1"), /"n":1/);
  db.up = true;
  await rt.tick(31000);
  assert.match(db.rows.get("state|s1"), /storing/);

  db.up = false;
  const late = createRuntime({ mysql: db });
  late.api.RegisterState(state({ id: "s1", persist: true }));
  late.api.RegisterState(state({ id: "s2", persist: true }));
  late.api.SetState("s2", { n: "nieuw" });
  await late.tick(1000);
  assert.ok(!fs.existsSync(path.join(late.tmp, "state.json")), "ingestelde database: nooit stilletjes naar een bestand");
  db.up = true;
  await late.tick(33000);
  assert.strictEqual(late.api.GetState("s1").n, "storing");
  assert.strictEqual(late.api.GetState("s2").n, "nieuw");
  assert.match(db.rows.get("state|s2"), /nieuw/);
});
