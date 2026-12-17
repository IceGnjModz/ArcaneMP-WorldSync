// tu-worldsync — bewaren van statussen: MySQL via tuv-framework, of een JSON-bestand als er geen database is ingesteld.
// Schrijven gebeurt gebundeld; een mislukte schrijfactie blijft staan en wordt later opnieuw geprobeerd.
"use strict";
const { errText } = require("./util");

// Migraties hebben een checksum: alleen toevoegen, nooit wijzigen.
const MIGRATIONS = [{
  version: 1,
  name: "status van deuren, effecten, puzzels en objecten",
  statements: [`CREATE TABLE IF NOT EXISTS tu_worldsync_state (
    kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    entry_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    state_json TEXT NOT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (kind, entry_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`],
}];
const CHUNK = 100;
const split = (key) => { const i = key.indexOf(":"); return [key.slice(0, i), key.slice(i + 1)]; };

function createStorage(ctx, { resource, fs, path }) {
  const { timers, log, config, imports, metrics } = ctx;
  const saved = new Map();   // "soort:id" -> status
  const dirty = new Map();   // "soort:id" -> json, of null om te wissen
  const file = path.resolve(config.storage.file);
  let backend = "starting";  // starting | mysql | file | none
  let timer = null, writing = null, stopped = false;

  const mysql = () => { const m = (imports("tuv-framework") || {}).db; return m && typeof m.ready === "function" && typeof m.migrate === "function" ? m : null; };

  function schedule(delay = config.storage.saveDelayMs) {
    if (timer || stopped || !dirty.size || backend === "starting" || backend === "none") return;
    timer = timers.setTimeout(() => { timer = null; flush(); }, delay);
  }
  function put(key, state) { saved.set(key, state); dirty.set(key, JSON.stringify(state)); schedule(); }
  function remove(key) { if (saved.delete(key) || dirty.has(key)) { dirty.set(key, null); schedule(); } }

  async function writeMysql(batch) {
    const m = mysql();
    if (!m) throw new Error("tuv-framework is weg");
    const sets = batch.filter(([, v]) => v !== null), dels = batch.filter(([, v]) => v === null);
    for (let i = 0; i < sets.length; i += CHUNK) {
      const part = sets.slice(i, i + CHUNK);
      await m.update(`INSERT INTO tu_worldsync_state (kind, entry_id, state_json) VALUES ${part.map(() => "(?, ?, ?)").join(", ")}
        ON DUPLICATE KEY UPDATE state_json = VALUES(state_json)`, part.flatMap(([k, v]) => [...split(k), v]));
    }
    for (let i = 0; i < dels.length; i += CHUNK) {
      const part = dels.slice(i, i + CHUNK);
      await m.update(`DELETE FROM tu_worldsync_state WHERE ${part.map(() => "(kind = ? AND entry_id = ?)").join(" OR ")}`, part.flatMap(([k]) => split(k)));
    }
  }
  const fileText = () => JSON.stringify(Object.fromEntries(saved));
  async function writeFile() {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(`${file}.tmp`, fileText());
    if (stopped) return; // flushSync heeft dan al de laatste stand geschreven
    await fs.promises.rename(`${file}.tmp`, file); // nooit een half bestand
  }
  /** Schrijft alles wat openstaat. Er loopt hooguit één schrijfactie tegelijk. */
  function flush() {
    if (writing) return writing.then(() => (dirty.size ? flush() : undefined));
    if (!dirty.size || backend === "starting" || backend === "none") return Promise.resolve();
    const batch = [...dirty.entries()];
    dirty.clear();
    let wait;
    writing = (backend === "mysql" ? writeMysql(batch) : writeFile())
      .then(() => { metrics.saves++; metrics.rowsSaved += batch.length; })
      .catch((e) => {
        for (const [k, v] of batch) if (!dirty.has(k)) dirty.set(k, v); // een nieuwere stand gaat voor
        wait = config.storage.retryMs;
        log.warn(`opslaan mislukt (${batch.length} statussen), volgt later: ${errText(e)}`);
      })
      .finally(() => { writing = null; schedule(wait); });
    return writing;
  }

  function accept(rows) {
    for (const [key, state] of rows) if (!dirty.has(key) && state && typeof state === "object") saved.set(key, state);
  }
  function loadFile() {
    try { return Object.entries(JSON.parse(fs.readFileSync(file, "utf8"))); }
    catch (e) {
      if (e && e.code === "ENOENT") return [];
      const bad = `${file}.kapot`;
      try { fs.copyFileSync(file, bad); } catch (_) {}
      log.warn(`${file} is onleesbaar (kopie: ${bad}): ${errText(e)}`);
      return [];
    }
  }
  /** Kiest de opslag en leest alles in. Is de database ingesteld maar onbereikbaar, dan blijft hij proberen. */
  async function load(onLoaded) {
    if (stopped) return;
    const mode = config.storage.mode;
    if (mode === "none") { backend = "none"; return onLoaded(); }
    const m = mode === "file" ? null : mysql();
    const disabled = !m || (typeof m.status === "function" && m.status().state === "disabled");
    if (mode !== "mysql" && disabled) {
      backend = "file";
      accept(loadFile());
      onLoaded();
      return schedule();
    }
    try {
      if (!m || !(await m.ready())) throw new Error("database niet bereikbaar");
      await m.migrate(resource, MIGRATIONS);
      const rows = [];
      for (const r of await m.query("SELECT kind, entry_id, state_json FROM tu_worldsync_state")) {
        try { rows.push([`${r.kind}:${r.entry_id}`, JSON.parse(r.state_json)]); } catch (_) { log.warn(`status van ${r.kind}:${r.entry_id} is onleesbaar en wordt overgeslagen`); }
      }
      if (stopped) return;
      accept(rows);
      backend = "mysql";
      onLoaded();
      schedule();
    } catch (e) {
      log.warn(`opslag nog niet beschikbaar (${errText(e)}); nieuwe poging over ${Math.round(config.storage.retryMs / 1000)} s. Tot die tijd blijft alles in het geheugen.`);
      if (!stopped) timers.setTimeout(() => load(onLoaded), config.storage.retryMs);
    }
  }
  /** Bij het stoppen: het bestand direct, de database zo goed als het kan. */
  function stop() {
    if (timer) { timers.clearTimeout(timer); timer = null; }
    if (backend === "file" && (dirty.size || writing)) {
      stopped = true;
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, fileText()); dirty.clear(); }
      catch (e) { log.warn(`opslaan bij stoppen mislukt: ${errText(e)}`); }
      return Promise.resolve();
    }
    const last = flush();
    stopped = true;
    return last;
  }
  return { saved, put, remove, flush, load, stop, status: () => ({ backend, saved: saved.size, waiting: dirty.size }) };
}
module.exports = { createStorage, MIGRATIONS };
