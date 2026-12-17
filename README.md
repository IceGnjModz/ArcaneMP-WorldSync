# tu-worldsync: gedeelde deuren, effecten, puzzels, objecten, weer en wandelaars

Spelers bij elkaar in de buurt zien dezelfde deuren, objecten, puzzels en effecten. De server bepaalt de stand.
Wie later komt, ziet meteen hoe het er nu voor staat.

Gebouwd op de API van **ArcaneMP 1.17.4**. Die verspreidt deuren, objecten en effecten zelf al naar wie dichtbij is;
tu-worldsync houdt bij wat de stand hoort te zijn en stuurt alleen echte wijzigingen door. Bronnen, keuzes en grenzen
staan in [docs/analyse.md](docs/analyse.md).

> Start en draait op de echte ArcaneMP-server 1.17.4 met MariaDB, maar is **nog niet met spelers getest**. Loop na het installeren de [testlijst](#testlijst-voor-in-het-spel) door.

## Installatie

1. Kopieer `tu-worldsync` naar `<server>/resources/` (de mappen `test/` en `docs/` mogen weg).
2. Herstart. In de console staat `[tu-worldsync] klaar: 0 uit config.json, alle functies beschikbaar`. Staat er
   *niet beschikbaar op deze server*, dan mist je ArcaneMP-versie iets. Dat onderdeel doet dan niets, de rest wel.
3. Typ als staf `/worldsync voorbeeld`: vier schakelaars en een geheime deur verschijnen voor je neus.

Er is geen buildstap. Alle andere resources zijn optioneel:

| Resource | Waarvoor | Zonder |
|---|---|---|
| `arcane-target` | Knoppen op deuren, objecten en puzzels (Left Alt) | Alleen via de API en drukplaten |
| `tuv-framework` (database) | Standen bewaren in de database | Bestand `data/tu-worldsync.json` |
| `tuv-framework` | Groepen, personages, staffcommando | Wie een groep nodig heeft, komt er niet in |
| `hmp-inventory` | Sleutelitems | Wie een item nodig heeft, komt er niet in |
| `tuv-framework` | Meldingen, commando's | Melding in de chat, geen commando's |

Is MySQL ingesteld maar onbereikbaar, dan blijft alles werken en wordt er later alsnog geschreven.

## Config (`config.json`)

Afstanden zijn centimeters, tijden milliseconden.

| Veld | Standaard | Uitleg |
|---|---|---|
| `ranges` | deur 10000, effect 8000, object 10000, puzzel 3000, status 5000 | Hoe dichtbij je moet zijn. Per registratie aan te passen met `streamRange`, `range` of `client.radius` |
| `proximity.leaveGraceMs` | 2000 | Zo lang blijf je bijgewerkt nadat je wegloopt; heen en weer lopen op de grens kost dan niets |
| `proximity.groupRange` | 1500 | Wie zo dicht bij elkaar is, vormt een groep |
| `proximity.scanMs` | 500 | Alleen voor ArcaneMP-versies zonder `Zone` |
| `network.batchMs` | 100 | Wijzigingen voor clients worden zo lang gebundeld |
| `network.moveTickMs` | 100 | Hoe vaak een bewegend object een nieuwe plek krijgt |
| `storage.mode` | `auto` | `auto`, `mysql`, `file` of `none` |
| `limits` | 2000 registraties, 128 losse effecten, 300 ms | Bovengrenzen en de wachttijd tussen twee handelingen |
| `staff`, `command`, `debug` | `admin` niveau 1, `worldsync`, uit | Wie het commando mag gebruiken en hoe het heet |
| `world` | leeg | Deuren, effecten, objecten en puzzels **zonder code**. Zie [voorbeelden/vier-schakelaars.json](voorbeelden/vier-schakelaars.json) |

## Commando's

`/neerzetten` zet neer wat je vasthoudt. De rest is voor staf:

| `/worldsync …` | Wat |
|---|---|
| `status`, `lijst [soort]`, `info <soort> <id>` | Overzicht, tellers en de stand van één ding |
| `deur <id> open\|dicht\|slot\|los` | Deur bedienen |
| `object <id> aan\|uit\|toon\|verberg`, `effect <id> aan\|uit` | Object of effect bedienen |
| `puzzel <id> oplossen\|reset` | Puzzel oplossen of opnieuw |
| `herstel <soort> <id>` | Terug naar de beginstand |
| `effecten [woord]` | Namen van effecten die ArcaneMP kent |
| `positie` | Je plek, klaar om in de config te plakken |
| `voorbeeld`, `voorbeeld weg` | Proefopstelling neerzetten en opruimen |
| `debug` | Elke wijziging in de console tonen |

## API voor andere resources

Zet `{ "name": "tu-worldsync", "optional": true }` in `resourceDependencies` en registreer zo:

```js
const RES = "mijn-resource";
function registreer() {
  const W = Imports.get("tu-worldsync");
  if (typeof W.RegisterDoor !== "function") return; // staat (nog) niet aan
  W.RegisterDoor({ id: "kelder", resource: RES, door: "<deur-id uit /doors list>", locked: true });
}
registreer();
Events.on("tu-worldsync:ready", registreer); // na een herstart van tu-worldsync opnieuw
```

Altijd geldig:

- `id` is per soort uniek (kleine letters, cijfers en `. : _ -`) en `resource` is verplicht. Opnieuw registreren mag:
  de stand blijft. Stopt jouw resource, dan wordt alles ervan opgeruimd.
- Overal mee te geven: `map` (gebied, leeg = Overland), `virtualWorld`, `persist`, `ttlMs` (verdwijnt vanzelf),
  `onChange(wijziging)` en `client` (zie *Eigen statussen*).
- Functies die iets wijzigen geven `true` terug als er echt iets veranderde. Foute invoer geeft een fout met uitleg.

### Deuren

```js
// Dubbele deur van de game, met slot voor medewerkers
W.RegisterDoor({
  id: "grote-zaal", resource: RES, position: { x: 1, y: 2, z: 3 },
  parts: [{ door: "<linkerdeur>" }, { door: "<rechterdeur>" }],
  access: { groups: [{ key: "staff", minimumGrade: 1 }] },
  autoCloseMs: 10000, autoLock: true,
});
// Geheime deur: een eigen object dat omhoog schuift
W.RegisterDoor({ id: "geheim", resource: RES, model: "/Game/…/SM_X.SM_X", position, rotation: { yaw: 90 },
  openTo: { offset: { z: 300 } }, moveMs: 2000, locked: true, interact: false });

W.SetDoorState("geheim", { open: true, locked: false });
const { ok, reason } = await W.UseDoor(player, "grote-zaal", "toggle"); // met controle op afstand en toegang
```

Een deel is `{ door }`, `{ gate }` (valhek), `{ hide }` (muur uit de game die verdwijnt, met botsing) of een eigen
object met `model`. Deuren worden standaard bewaard. Op slot doen sluit de deur; een deur op slot gaat niet open.

| Veld | Uitleg |
|---|---|
| `access` | `groups`, `characters`, `accounts`, `houses`, `items`, `check(ctx)`, `mode: "any"` of `"all"`, `message`. `false` = niemand |
| `lockAccess` | Wie het slot mag bedienen. Standaard gelijk aan `access`; zonder regels alleen de server |
| `pickable` | Wie toegang heeft mag hem ook met Alohomora of een sleutel openen |
| `open`, `locked` | Beginstand |
| `interact` | `false` = geen knoppen, of `{ labels, icon, distance, radius }` |
| `sounds` | `{ open, close, lock, unlock }`: Wwise-namen |

Een deur die alleen dicht is en niet op slot, kan een speler in ArcaneMP nog openduwen. Zet hem op slot als hij echt dicht moet blijven.

### Effecten

```js
W.RegisterParticle({ id: "haard", resource: RES, effect: "<naam uit /worldsync effecten>", position, scale: 1.5, autostart: true });
W.RegisterParticle({ id: "aura", resource: RES, path: "/Game/…/NS_X.NS_X", attach: { object: "steen", offset: { z: 40 } }, durationMs: 8000 });
W.StartParticle("aura");                       // opties: position, rotation, scale, durationMs
W.StopParticle("aura");
W.PlayParticle({ path: "/Game/…/NS_X.NS_X", player, durationMs: 2000 }); // eenmalig, zonder registratie
```

`durationMs: 0` (standaard) loopt door tot je stopt. Verder: `rotation`, `colors` (hoogstens 4), `streamRange`, `drawDistance`.

### Objecten

```js
W.RegisterObject({ id: "steen", resource: RES, model: "/Game/…/SM_X.SM_X", position, persist: true,
  carry: { socket: "SKT_LeftHandSocket", offset: { z: 5 } } });
W.SetObjectState("steen", { position: { x: 10, y: 0, z: 0 }, rotation: { yaw: 90 }, moveMs: 1000 });
W.SetObjectState("steen", { active: true, visible: true });
await W.UseObject(player, "hendel", "toggle");
await W.PickupObject(player, "steen");         // { ok, reason }
W.DropObject(player);                          // of met een plek binnen 3,5 m
```

| Veld | Uitleg |
|---|---|
| `model`, `levelObject` of geen van beide | Eigen object, iets uit de game (alleen verbergen) of alleen een plek met knoppen |
| `activeOffset`, `activeRotation`, `moveMs` | Hoe het beweegt als het aan gaat |
| `particles: { active, inactive }` | Effecten die meewisselen |
| `toggle` | Aan/uit-knop. Standaard aan, behalve bij een object dat je kunt oppakken |
| `carry` | `true` of `{ socket, offset, access, dropDistance, dropHeight }`. Eén object per speler |

Wie weggaat of doodgaat, laat het object vallen. Wie naar een andere map of wereld gaat ook: het blijft op zijn oude plek.

### Puzzels

```js
W.RegisterPuzzle({
  id: "kerker", resource: RES, type: "sequence", solution: ["c", "a", "d", "b"],
  elements: ["a", "b", "c", "d"].map((id) => ({ id, object: `hendel-${id}`, particle: `gloed-${id}` })),
  links: { doors: ["geheim"] },               // opgelost: open; reset: dicht en op slot
  announce: true, onSolve: ({ players }) => beloon(players),
});
```

| `type` | Opgelost als |
|---|---|
| `sequence` | de onderdelen in de volgorde van `solution` zijn gebruikt (fout = opnieuw) |
| `combination` | elk onderdeel de waarde uit `solution: { rune1: "zon" }` heeft |
| `all` | alles tegelijk aan is |
| `custom` | jouw code `CompletePuzzle` aanroept |

| Onderdeel (`kind`) | Werking |
|---|---|
| `switch`, `symbol`, `rune` | Knop op een `object` of `position`. Met `values` draait hij door waarden; `rotateStep` draait het object mee, `particles: { waarde: effect }` toont per waarde een effect |
| `plate` | Aan zolang er iemand op staat (`radius`, `height`); met `objects` telt ook een neergelegd object |
| `object` | Aan als dat object op die plek ligt |

Verder: `timeLimitMs` (vanaf de eerste handeling), `holdMs` per onderdeel (springt terug), `minPlayers`, `resetAfterMs`,
`resetOnError`, `access`, `announce` (`true` of eigen teksten `progress`, `solved`, `failed`, `timeout`, `players`),
`sounds`, `onInput` (geef `false` terug om te weigeren), `onSolve`, `onFail`, `onReset`.

```js
W.UpdatePuzzle("kerker", { input: "a", player }); // handeling vanaf de server, bijvoorbeeld na een spreuk
W.UpdatePuzzle("kerker", { data: { slagen: 2 } }); // eigen voortgang bewaren
await W.UsePuzzle(player, "kerker", "a");          // met controle op afstand en toegang
W.CompletePuzzle("kerker"); W.ResetPuzzle("kerker");
```

Voortgang wordt standaard bewaard. `links` werkt ook met `{ id, solved: {…}, unsolved: {…} }` voor een eigen stand.
De oplossing gaat nooit naar een client.

### Eigen statussen en wie er in de buurt is

```js
W.RegisterState({ id: "quiz", resource: RES, position, client: { radius: 3000 }, initial: { ronde: 1 } });
W.SetState("quiz", { ronde: 2 });                  // null haalt een veld weg
W.GetState("quiz"); W.Get("door", "geheim"); W.List("puzzle"); W.Unregister("door", "geheim", { forget: true });

W.GetNearbyPlayers(player, 1000);                  // [{ player, distance }]
W.GetProximityGroups(1500);                        // wie nu bij elkaar staat
const stop = W.WatchArea({ resource: RES, position, radius: 800 }, { onEnter: (id, speler) => {}, onLeave: (id) => {} });
W.WatchProximityGroups((groepen) => {}, { range: 1500 }); // meet zolang je luistert; gebruik liever WatchArea
```

In een **clientscript** lees je alles wat `client` heeft aangezet en in de buurt is:

```js
const W = Imports.get("tu-worldsync");
W.OnChange(({ type, kind, id, state }) => {});      // type: "state" of "gone"
W.Get("state", "quiz");
```

Events op de server: `tu-worldsync:ready`, `tu-worldsync:change` (`kind, id, state, previous, cause, playerId`) en
`tu-worldsync:puzzle` (`id, event: input|solved|failed|reset, players, reason`).

## Het weer

De server kiest het weer en stuurt het naar iedereen. Het past bij de schooldatum van tuv-school (sneeuw in de winter) en wisselt elke 20 tot 45 minuten.

- Zet staff zelf het weer (F7), dan wacht de automaat een uur. `/worldsync weer auto` zet hem meteen weer aan, `/worldsync weer` toont de stand.
- Kansen per seizoen en de tijden: `weather` in `config.json`.

## Wandelaars

**De menigte van het spel zelf kan niet gelijk gezet worden**: elk spel bedenkt die zelf en ArcaneMP stuurt hem niet door. Daarom zet de server eigen leerlingen, dorpelingen en spoken neer. Die staan wel bij iedereen op dezelfde plek.

1. **F7 → Plekken → Wandelaars** en kies *Nieuwe route* op het beginpunt.
2. Loop naar het volgende punt, in een rechte lijn zonder muur ertussen, en kies de route opnieuw. Herhaal.
3. Eindig bij het begin voor een rondje. Anders lopen ze heen en terug.

Per drie punten loopt er één wandelaar, hoogstens vier per route en 80 in totaal. Leerlingen zijn er van 7 tot 22 uur, dorpelingen van 7 tot 21 uur. Hoe meer wandelaars, hoe dunner de eigen menigte van het spel; bij 40 is die weg. Zonder routes verandert er niets. Alles staat in `crowd` in `config.json`. De routes worden bewaard via tu-locaties.

## Goed om te weten

- **Zet een deur maar in één systeem.** Een stand van tu-worldsync wint van `hmp-doors`, en daarmee van de
  woningsleutels van `tuv-wonen`.
- Een plaat of teruggesprongen schakelaar wordt niet bewaard: na een herstart staat er niemand op.
- Een deur die staf na het oplossen dichtdoet, blijft na een herstart dicht.
- Physics-objecten worden niet ondersteund: daar bepaalt een client de plek en niet de server.

## Tests

| Commando | Wat |
|---|---|
| `npm test` | 47 tests tegen een nagebootste ArcaneMP, ook de vier schakelaars met geheime deur en een proef met 1000 registraties en 100 spelers |
| `node test/db/integration.cjs` | 5 controles tegen een echte MariaDB (poort 33099, of `TUV_TEST_DB_PORT`) |

In de prestatieproef kost stilstand geen enkel bericht, aanroep of timer. 1500 wijzigingen kosten de server
ongeveer 25 ms en geven één bericht per speler, alleen over wat dichtbij is. Dat is gemeten op een pc, zonder echt netwerk.

## Testlijst voor in het spel

Met twee spelers, tenzij anders vermeld:

- [ ] De console meldt `alle functies beschikbaar`.
- [ ] `/worldsync voorbeeld`: allebei zie je vier tonnen en een bord op de grond staan, niet erin of erboven (hoogte).
- [ ] Volgorde 3, 1, 4, 2: beiden zien de tonnen omhoogkomen en de deur openschuiven. Beweegt dat soepel?
- [ ] Verkeerde volgorde: alles gaat bij beiden terug.
- [ ] Een derde speler die daarna komt, ziet de open deur en dezelfde tonnen.
- [ ] Een object met `rotation` en `activeRotation` draait om de juiste as (pitch, yaw, roll).
- [ ] Deur van de game: open, dicht en slot bij beiden gelijk; dubbele deur gaat samen; na een herstart dezelfde stand.
- [ ] `pickable`-deur: Alohomora werkt alleen voor wie toegang heeft.
- [ ] Effect uit `/worldsync effecten`: zichtbaar bij beiden, stopt bij beiden, en ook te zien voor wie later komt.
- [ ] Object oppakken: de ander ziet het in je hand; neerzetten kan op de grond en ligt op de goede hoogte.
- [ ] Drukplaat: reageert als je erop stapt en eraf gaat, ook als je springt.
- [ ] Weglopen tot buiten het bereik en terugkomen: alles staat nog goed.
- [ ] Weer: bij allebei hetzelfde, ook voor wie later komt.
- [ ] Wandelaars: allebei zie je dezelfde op dezelfde plek, en ze lopen niet door muren of door de lucht.
- [ ] `/worldsync status` na een avond spelen: 0 fouten.
