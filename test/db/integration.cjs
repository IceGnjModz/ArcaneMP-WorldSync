// Bewaren tegen een echte MariaDB. Draaien: node test/db/integration.cjs (poort: TUV_TEST_DB_PORT, standaard 33099).
"use strict";
const path = require("path");
const assert = require("assert/strict");
const { createRuntime, plain } = require("../runtime");
let mysql;
try { mysql = require("mysql2/promise"); } catch (_) { mysql = require(path.join(__dirname, "../../../../../foundations-main/node_modules/mysql2/promise")); }

(async () => {
  const DB = { host: "127.0.0.1", port: Number(process.env.TUV_TEST_DB_PORT || 33099), user: "root", password: "" };
  const a = await mysql.createConnection(DB);
  await a.query("DROP DATABASE IF EXISTS tu_worldsync_test"); await a.query("CREATE DATABASE tu_worldsync_test"); await a.end();
  const pool = mysql.createPool({ ...DB, database: "tu_worldsync_test" });
  let broken = false, busy = 0;
  const q = async (s, v) => { busy++; try { if (broken) throw new Error("verbinding weg"); return (await pool.query(s, v))[0]; } finally { busy--; } };
  const M = { status: () => ({ state: "ready" }), ready: async () => !broken, query: q, update: async (s, v) => (await q(s, v)).affectedRows, migrate: async (_, migs) => { for (const m of migs) for (const s of m.statements) await q(s); } };
  const settle = async () => { for (let calm = 0; calm < 5;) { await new Promise((r) => setTimeout(r, 10)); calm = busy ? 0 : calm + 1; } };
  const rows = async () => (await pool.query("SELECT kind, entry_id, state_json FROM tu_worldsync_state ORDER BY kind, entry_id"))[0];
  const fill = (rt) => {
    for (let i = 0; i < 250; i++) rt.api.RegisterDoor({ id: `deur-${i}`, resource: "t", door: `d${i}`, interact: false });
    rt.api.RegisterPuzzle({ id: "p", resource: "t", type: "sequence", solution: ["a", "b"], elements: ["a", "b"].map((id) => ({ id, position: { x: 0, y: 0, z: 0 } })), links: { doors: ["deur-0"] } });
    rt.api.RegisterState({ id: "quiz", resource: "t", persist: true, state: { tekst: "" } });
  };
  let n = 0; const ok = (name) => console.log(`✔ ${++n}. ${name}`);

  const one = createRuntime({ mysql: M }); await settle(); fill(one);
  assert.equal(one.api.Status().storage.backend, "mysql"); assert.equal((await rows()).length, 0);
  ok("tabel aangemaakt; registreren alleen schrijft niets");

  for (let i = 1; i < 250; i++) one.api.SetDoorState(`deur-${i}`, { open: true });
  one.api.UpdatePuzzle("p", { input: "a" }); one.api.SetState("quiz", { tekst: "'; DROP TABLE x; -- ✨ é" });
  await one.tick(2500); await settle();
  assert.equal((await rows()).length, 251); assert.equal(one.api.Status().metrics.saves, 1);
  ok("251 statussen in één ronde, ook met aanhalingstekens en emoji");

  broken = true; one.api.UpdatePuzzle("p", { input: "b" }); await one.tick(2500); await settle();
  assert.ok(one.api.Status().storage.waiting > 0); broken = false; await one.tick(31000); await settle();
  assert.equal(one.api.Status().storage.waiting, 0); assert.equal(JSON.parse((await rows()).find((r) => r.entry_id === "p").state_json).solved, true);
  ok("storing: niets kwijt, later alsnog geschreven");

  one.api.SetDoorState("deur-9", { open: false }); one.stop(); await settle();
  const two = createRuntime({ mysql: M }); fill(two); await settle(); // registreren vóór de database klaar is
  assert.deepEqual([two.api.Get("door", "deur-8").state.open, two.api.Get("door", "deur-9").state.open, two.api.Get("door", "deur-0").state.open], [true, false, true]);
  assert.equal(two.api.Get("puzzle", "p").state.solved, true); assert.equal(plain(two.api.Get("state", "quiz").state).tekst, "'; DROP TABLE x; -- ✨ é");
  ok("herstart: deuren, puzzel en status terug, ook wat vlak voor het stoppen veranderde");

  two.api.Unregister("door", "deur-8", { forget: true }); await two.tick(2500); await settle();
  assert.equal((await rows()).some((r) => r.entry_id === "deur-8"), false);
  ok("vergeten wist de rij");
  await two.stop(); await settle(); await pool.end();
  console.log(`${n} databasecontroles geslaagd`);
})().catch((e) => { console.error(e); process.exit(1); });
