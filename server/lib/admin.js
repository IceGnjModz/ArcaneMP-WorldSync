// tu-worldsync — alles uit config.json neerzetten en het staffcommando.
"use strict";
const { errText, clone } = require("./util");

const KINDS = { deur: "door", deuren: "door", effect: "particle", effecten: "particle", object: "object", objecten: "object", puzzel: "puzzle", puzzels: "puzzle", status: "state" };
// Modellen die ook andere resources van deze server gebruiken.
const HENDEL = "/Game/Environment/BanditCamps/Interactables/SM_Int_BCProps_Barrel_001_W.SM_Int_BCProps_Barrel_001_W";
const MUUR = "/Game/Gameplay/Stations/Interaction/MailInteraction/Props/SM_HGW_BulletinBrd.SM_HGW_BulletinBrd";

function createAdmin(ctx, api) {
  const { core, config, log, imports, proximity, resource } = ctx;

  /** Dingen zonder code, uit config.world. Eén fout in de lijst houdt de rest niet tegen. */
  function loadWorld() {
    let count = 0;
    for (const [list, register] of [["particles", api.RegisterParticle], ["objects", api.RegisterObject], ["doors", api.RegisterDoor], ["puzzles", api.RegisterPuzzle]]) {
      (Array.isArray(config.world[list]) ? config.world[list] : []).forEach((d, i) => {
        try { register({ ...d, resource }); count++; } catch (e) { log.warn(`config world.${list}[${i}]: ${errText(e)}`); }
      });
    }
    return count;
  }

  /** Vier tonnen en een 'geheime deur' voor je neus, om alles in het spel te kunnen controleren. */
  function demo(player) {
    const ids = ["1", "2", "3", "4"];
    for (const [kind, id] of [["puzzle", "demo"], ["door", "demo-deur"], ...ids.map((i) => ["object", `demo-${i}`])]) core.unregister(kind, id, { forget: true });
    const w = proximity.where(player);
    if (!w) return "Je bent onderweg; probeer het zo nog eens.";
    const yaw = w.yaw, r = (yaw * Math.PI) / 180, base = { resource, map: w.map || undefined, virtualWorld: w.world, persist: false };
    const at = (ahead, side, up) => ({ x: w.position.x + ahead * Math.cos(r) - side * Math.sin(r), y: w.position.y + ahead * Math.sin(r) + side * Math.cos(r), z: w.position.z - 90 + up });
    ids.forEach((i, n) => api.RegisterObject({ ...base, id: `demo-${i}`, model: HENDEL, position: at(300, (n - 1.5) * 150, 0), rotation: { yaw }, activeOffset: { z: 40 } }));
    api.RegisterDoor({ ...base, id: "demo-deur", model: MUUR, position: at(600, 0, 0), rotation: { yaw }, openTo: { offset: { z: 250 } }, moveMs: 2500, locked: true, interact: false });
    api.RegisterPuzzle({ ...base, id: "demo", type: "sequence", solution: ["3", "1", "4", "2"], announce: true, resetAfterMs: 30000,
      elements: ids.map((i) => ({ id: i, object: `demo-${i}`, label: `Schakelaar ${i}` })), links: { doors: ["demo-deur"] } });
    return "Vier schakelaars staan voor je. Volgorde: 3, 1, 4, 2. Na 30 seconden begint het opnieuw. Opruimen: voorbeeld weg";
  }

  const bool = { open: ["open", true], dicht: ["open", false], slot: ["locked", true], los: ["locked", false], aan: ["active", true], uit: ["active", false], toon: ["visible", true], verberg: ["visible", false] };
  const actions = {
    status: () => {
      const s = api.Status(), m = s.metrics;
      return [`Registraties: ${Object.entries(s.entries).map(([k, n]) => `${n} ${k}`).join(", ") || "geen"}. Opslag: ${s.storage.backend} (${s.storage.waiting} wachten).`,
        `Wijzigingen ${m.changes}, overgeslagen ${m.skipped}, berichten ${m.messages} (${Math.round(m.bytes / 1024)} KB), objecten in beeld ${s.objects.spawned}, bewegend ${s.objects.moving}, fouten ${m.errors}.`,
        s.missing.length ? `Ontbreekt op deze server: ${s.missing.join(", ")}.` : "Alle benodigde functies van ArcaneMP zijn aanwezig."];
    },
    lijst: (a) => {
      const all = api.List(KINDS[a[0]]);
      return [`${all.length} gevonden${all.length > 20 ? ", de eerste 20" : ""}:`, ...all.slice(0, 20).map((e) => `${e.kind} ${e.id} (${e.resource})`)];
    },
    info: (a) => { const e = KINDS[a[0]] && api.Get(KINDS[a[0]], a[1]); return e ? JSON.stringify({ resource: e.resource, bewaard: e.persist, ...e.state }).slice(0, 400) : "Niet gevonden. Gebruik: info <deur|effect|object|puzzel|status> <id>"; },
    deur: (a, player) => { const b = bool[a[1]]; if (!b || !["open", "locked"].includes(b[0])) return "Gebruik: deur <id> open|dicht|slot|los"; return api.SetDoorState(a[0], { [b[0]]: b[1] }, { cause: "staff", player }) ? "Gedaan." : "Er veranderde niets (zit hij op slot?)."; },
    object: (a, player) => { const b = bool[a[1]]; if (!b || !["active", "visible"].includes(b[0])) return "Gebruik: object <id> aan|uit|toon|verberg"; return api.SetObjectState(a[0], { [b[0]]: b[1] }, { cause: "staff", player }) ? "Gedaan." : "Er veranderde niets."; },
    effect: (a, player) => { if (!["aan", "uit"].includes(a[1])) return "Gebruik: effect <id> aan|uit"; return (a[1] === "aan" ? api.StartParticle(a[0], null, { cause: "staff", player }) : api.StopParticle(a[0], { cause: "staff", player })) ? "Gedaan." : "Er veranderde niets."; },
    puzzel: (a, player) => { if (!["oplossen", "reset"].includes(a[1])) return "Gebruik: puzzel <id> oplossen|reset"; return (a[1] === "oplossen" ? api.CompletePuzzle : api.ResetPuzzle)(a[0], { cause: "staff", player }) ? "Gedaan." : "Er veranderde niets."; },
    herstel: (a, player) => {
      const e = KINDS[a[0]] && core.get(KINDS[a[0]], a[1]);
      if (!e) return "Gebruik: herstel <deur|effect|object|puzzel|status> <id>";
      return (e.kind === "puzzle" ? api.ResetPuzzle(e.id, { cause: "staff", player }) : core.set(e, clone(e.initial), { cause: "staff", player, replace: true })) ? "Terug naar de beginstand." : "Stond al in de beginstand.";
    },
    effecten: (a) => {
      const list = ctx.native.Fx && ctx.native.Fx.catalog ? ctx.native.Fx.catalog() : [], q = (a[0] || "").toLowerCase();
      const hits = list.filter((c) => `${c.category}/${c.name}`.toLowerCase().includes(q));
      return [`${hits.length} effecten${hits.length > 25 ? ", de eerste 25 (zoek met: effecten <woord>)" : ""}:`, hits.slice(0, 25).map((c) => `${c.category}/${c.name}`).join(", ")];
    },
    positie: (a, player) => { const w = proximity.where(player); return w ? JSON.stringify({ position: { x: Math.round(w.position.x), y: Math.round(w.position.y), z: Math.round(w.position.z) }, rotation: { yaw: Math.round(w.yaw) }, map: w.map || "", virtualWorld: w.world }) : "Je bent onderweg."; },
    weer: (a) => {
      if (a[0] === "auto") return `Het weer loopt weer vanzelf: ${ctx.weather.auto()}.`;
      const s = ctx.weather.status();
      return s.enabled ? `Weer: ${s.weather}, volgende wissel over ongeveer ${s.nextInMinutes} min. Zelf kiezen kan in F7 > Wereld; 'weer auto' zet de automaat weer aan.` : "Het automatische weer staat uit (config.json, weather.enabled).";
    },
    debug: () => { config.debug = !config.debug; return `Uitgebreid loggen staat ${config.debug ? "aan" : "uit"}.`; },
    voorbeeld: (a, player) => {
      if (a[0] !== "weg") return demo(player);
      for (const [kind, id] of [["puzzle", "demo"], ["door", "demo-deur"], ...["1", "2", "3", "4"].map((i) => ["object", `demo-${i}`])]) core.unregister(kind, id, { forget: true });
      return "Voorbeeld opgeruimd.";
    },
  };

  async function isStaff(player) {
    const c = imports("tuv-framework");
    try { return Boolean(c && c.groups && (await c.groups.has(player, config.staff.group, config.staff.minimumGrade))); } catch (_) { return false; }
  }
  function commands() {
    const lib = imports("tuv-framework");
    if (!lib || !lib.command || !config.command) return null;
    const router = lib.command.createRouter({ prefix: "[tu-worldsync]" });
    router.register(config.command, { description: "Beheer van gesynchroniseerde deuren, effecten, objecten en puzzels", usage: `/${config.command} <${Object.keys(actions).join("|")}>`, guard: async ({ player }) => (await isStaff(player)) || "Alleen voor staf." }, ({ player, args, reply }) => {
      const [name, ...rest] = args || [], run = Object.prototype.hasOwnProperty.call(actions, name || "status") ? actions[name || "status"] : null;
      if (!run) return reply(`Kies uit: ${Object.keys(actions).join(", ")}`);
      let out;
      try { out = run(rest, player); } catch (e) { out = errText(e).replace(/^tu-worldsync: /, ""); }
      for (const line of [].concat(out)) reply(line);
      return undefined;
    });
    router.register("neerzetten", { description: "Zet neer wat je vasthoudt", usage: "/neerzetten" }, ({ player, reply }) => { const r = api.DropObject(player); if (!r.ok) reply(r.reason); });
    return router;
  }
  return { loadWorld, commands };
}
module.exports = { createAdmin };
