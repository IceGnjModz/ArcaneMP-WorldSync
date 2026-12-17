// tu-worldsync — wie mag iets gebruiken. Altijd op de server gecontroleerd, op het moment van gebruik.
"use strict";
const { fail, errText } = require("./util");

function createAccess({ imports, log }) {
  /** Zet toegangsregels klaar. Niets opgegeven = null (iedereen). */
  function normalize(raw, what) {
    if (raw === undefined || raw === null || raw === true) return null;
    if (raw === false) return { nobody: true };
    if (typeof raw === "function") return { mode: "all", check: raw, message: null };
    if (typeof raw !== "object" || Array.isArray(raw)) fail(`${what} moet een object, functie, true of false zijn`);
    const list = (k) => { if (raw[k] === undefined) return []; if (!Array.isArray(raw[k])) fail(`${what}.${k} moet een lijst zijn`); return raw[k]; };
    const known = ["groups", "characters", "accounts", "houses", "items", "check", "mode", "message"];
    const odd = Object.keys(raw).filter((k) => !known.includes(k) && !k.startsWith("_"));
    if (odd.length) fail(`${what}: onbekend veld '${odd[0]}' (wel: ${known.join(", ")})`); // een tikfout mag een deur niet openzetten
    const out = {
      groups: list("groups").map((g) => (typeof g === "string" ? { key: g, minimumGrade: 0 } : { key: String(g.key), minimumGrade: Number(g.minimumGrade) || 0 })),
      characters: list("characters").map(Number),
      accounts: list("accounts").map(String),
      houses: list("houses").map(String),
      items: list("items").map((i) => (typeof i === "string" ? { name: i, amount: 1 } : { name: String(i.name), amount: Number(i.amount) || 1 })),
      check: raw.check === undefined ? null : typeof raw.check === "function" ? raw.check : fail(`${what}.check moet een functie zijn`),
      mode: raw.mode === "all" ? "all" : "any",
      message: typeof raw.message === "string" ? raw.message : null,
    };
    if (!out.check && !["groups", "characters", "accounts", "houses", "items"].some((k) => out[k].length)) fail(`${what} heeft geen enkele regel; laat het weg als iedereen mag`);
    return out;
  }
  async function rules(player, a) {
    const tests = [];
    const core = imports("tuv-framework");
    for (const g of a.groups) tests.push(async () => Boolean(core && core.groups && (await core.groups.has(player, g.key, g.minimumGrade))));
    if (a.characters.length) tests.push(async () => { const c = core && core.characters && core.characters.active(player); return Boolean(c) && a.characters.includes(Number(c.id)); });
    if (a.accounts.length) tests.push(async () => Boolean(player.accountId) && a.accounts.includes(player.accountId));
    if (a.houses.length) tests.push(async () => a.houses.includes(player.house));
    for (const i of a.items) tests.push(async () => { const inv = imports("tuv-framework"); return Boolean(inv && inv.inventory && (await inv.inventory.has(player, i.name, i.amount))); });
    for (const t of tests) { const ok = await t(); if (ok && a.mode === "any") return true; if (!ok && a.mode === "all") return false; }
    return tests.length === 0 || a.mode === "all";
  }
  /** true, of de reden waarom niet. Gaat er iets mis (geen framework, databasefout), dan is het antwoord nee. */
  async function check(player, a, info) {
    if (!a) return true;
    const no = a.message || "Je hebt hier geen toegang toe.";
    if (a.nobody) return no;
    try {
      // 'check' is een extra voorwaarde; een tekst teruggeven is een weigering met die tekst.
      if (a.check) { const r = await a.check({ player, ...info }); if (r !== true) return typeof r === "string" && r ? r : no; if (!a.groups) return true; }
      return (await rules(player, a)) ? true : no;
    } catch (e) { log.warn(`toegang van ${player.nickname || player.id}: ${errText(e)}`); return no; }
  }
  return { normalize, check };
}
module.exports = { createAccess };
