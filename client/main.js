// tu-worldsync — client. Deuren, objecten en effecten toont ArcaneMP zelf; hier is niets nodig om ze te zien.
// Dit bestand bewaart alleen de statussen die een resource met 'client' heeft aangezet, voor andere clientscripts.
// De client kan niets wijzigen: hij meldt alleen dat hij klaar is.
"use strict";
const RES = "tu-worldsync";
const states = new Map(); // "soort:id" -> { kind, id, rev, state }
const handlers = new Set();

const copy = (e) => (e ? { ...e, state: JSON.parse(JSON.stringify(e.state)) } : null);
function tell(type, entry) {
  for (const h of [...handlers]) try { h({ type, ...copy(entry) }); } catch (e) { console.warn(`[${RES}] OnChange: ${e && e.message}`); }
}
Events.on("tu-worldsync:sync", (raw) => {
  let data;
  try { data = typeof raw === "string" ? JSON.parse(raw) : raw; } catch (_) { return; }
  if (!data) return;
  for (const key of data.r || []) { const old = states.get(key); if (states.delete(key)) tell("gone", old); }
  for (const [kind, id, rev, state] of data.s || []) {
    const key = `${kind}:${id}`, old = states.get(key), entry = { kind, id, rev, state };
    if (old && old.rev === rev) continue; // al bekend, bijvoorbeeld na een herhaalde 'ready'
    states.set(key, entry);
    tell("state", entry);
  }
});
Events.on("resourceStop", (name) => { if (!name || name === RES) { states.clear(); handlers.clear(); } });

/** Status van iets in de buurt, of null als het te ver weg is of geen 'client' heeft. */
Exports.register("Get", (kind, id) => copy(states.get(`${kind}:${id}`)));
Exports.register("List", (kind) => [...states.values()].filter((e) => !kind || e.kind === kind).map(copy));
/** Roept handler({ type: "state" | "gone", kind, id, rev, state }) aan bij elke wijziging. Geeft een stopfunctie terug. */
Exports.register("OnChange", (handler) => {
  if (typeof handler !== "function") throw new TypeError("tu-worldsync: OnChange heeft een functie nodig");
  handlers.add(handler);
  return () => handlers.delete(handler);
});
Events.emitServer("tu-worldsync:ready", "{}");
