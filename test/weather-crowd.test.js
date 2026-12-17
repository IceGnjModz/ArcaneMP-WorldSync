"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWeather, pick } = require("../server/lib/weather");
const { createCrowd, circuit, LOOKS } = require("../server/lib/crowd");
const defaults = JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "..", "config.json"), "utf8"));
const log = { debug() {}, warn(m) { throw new Error(m); }, info() {} };
const flush = () => new Promise((r) => setImmediate(() => setImmediate(r)));

test("weer: past bij de schooldatum, wisselt vanzelf en laat staf voorgaan", () => {
  const world = { weather: "Clear", month: 6, season: 2, setWeather(n) { this.weather = n; return true; }, setSeason(s) { this.season = s; return true; } };
  let now = 1e12, tick = null, date = "1980-12-15";
  const w = createWeather({ config: defaults, log, world, now: () => now, random: () => 0.5, timers: { setInterval: (f) => { tick = f; return 1; }, clearInterval() {} },
    imports: (n) => (n === "tuv-school" ? { beheer: { summary: () => ({ date }) } } : null) });
  w.start();
  assert.equal(world.season, 3);
  const first = world.weather;
  assert.ok(first in defaults.weather.seasons.winter && first !== "Clear");
  tick(); assert.equal(world.weather, first, "niet elke tik iets nieuws");
  now += 46 * 60000; tick();
  assert.notEqual(world.weather, first);
  world.weather = "Stormy_01"; tick(); now += 50 * 60000; tick();
  assert.equal(world.weather, "Stormy_01", "keuze van staf blijft een uur");
  now += 11 * 60000; tick();
  assert.notEqual(world.weather, "Stormy_01");
  date = "1981-07-01"; tick();
  assert.equal(world.season, 1);
  assert.ok(world.weather in defaults.weather.seasons.zomer, "nieuw seizoen, meteen passend weer");
  assert.equal(pick({ Clear: 5 }, "Clear", () => 0), "Clear");
  assert.equal(pick({}, "", () => 0), null);
});

function crowdSetup(saved = null) {
  const chars = new Map(), world = { hour: 12 }, policy = { population: { density: 1, exclusions: { names: [], types: [] } } };
  let tick = null, stored = saved;
  const Character = {
    create(key, look, o) { const c = { key, look, o, setVirtualWorld(w, m) { this.map = m; }, moveAlong(p, m) { assert.ok(p.length <= 64); this.path = p; this.loop = m.loop; return true; } }; chars.set(key, c); return c; },
    destroy: (key) => chars.delete(key),
  };
  const imports = (n) => ({ "tu-locaties": { opslag: { load: async () => stored, save: async (_, d) => { stored = JSON.parse(JSON.stringify(d)); } } }, "tuv-framework": { world: { policy: { current: () => policy, set: (p) => Object.assign(policy, p) } } } })[n] || null;
  const crowd = createCrowd({ config: defaults, log, imports, Character, world, random: () => 0.4, timers: { setInterval: (f) => { tick = f; return 1; }, clearInterval() {}, setTimeout() {} } });
  return { crowd, chars, world, policy, tick: () => tick(), stored: () => stored };
}
const at = (x, y = 0, areaId = "Hogwarts") => ({ yaw: 90, location: () => ({ areaId, x, y, z: 100 }) });

test("wandelaars: route zetten, bewaren, 's nachts weg en na een herstart terug", async () => {
  const s = crowdSetup();
  s.crowd.start(); await flush();
  await s.crowd.plekken.place(at(0), "new:leerling");
  assert.equal(s.chars.size, 1);
  for (let i = 1; i < 12; i++) await s.crowd.plekken.place(at(i * 500), "route:1");
  assert.equal(s.chars.size, 4);
  const list = [...s.chars.values()];
  assert.equal(new Set(list.map((c) => c.o.x)).size, 4, "ze beginnen verspreid");
  assert.ok(list.every((c) => c.loop === "loop" && c.map === "Hogwarts" && LOOKS.leerling.includes(c.look)));
  assert.equal(s.policy.population.density, 0.9);
  assert.deepEqual(s.policy.population.exclusions, { names: [], types: [] });
  await assert.rejects(s.crowd.plekken.place(at(0, 0, "Overland"), "route:1"), /ander gebied/);
  await assert.rejects(s.crowd.plekken.place(at(5500), "route:1"), /vorige/);
  s.world.hour = 23; s.tick();
  assert.equal(s.chars.size, 0);
  assert.equal(s.policy.population.density, 1);
  const again = crowdSetup(s.stored());
  again.crowd.start(); await flush();
  assert.equal(again.chars.size, 4);
  await again.crowd.plekken.clear("route:1");
  assert.equal(again.chars.size, 0);
  assert.deepEqual(again.stored(), { routes: [] });
});

test("route: rondje als begin en eind bij elkaar liggen, anders heen en terug", () => {
  const p = (x, y = 0) => ({ x, y, z: 0 });
  assert.equal(circuit([p(0), p(1000), p(1000, 1000), p(0, 300)]).length, 4);
  assert.deepEqual(circuit([p(0), p(1000), p(2000)]).map((q) => q.x), [0, 1000, 2000, 1000]);
  assert.equal(circuit([p(0), p(1000)]).length, 2);
  assert.ok(circuit(Array.from({ length: 32 }, (_, i) => p(i * 1000))).length <= 64);
});
