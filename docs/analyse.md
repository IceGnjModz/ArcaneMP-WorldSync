# Analyse en architectuur van tu-worldsync

Stand: 15 december 2026. Alles hieronder is gelezen in de bestanden van dit project; er is niets op een draaiende server uitgeprobeerd.

## Bronnen

| Kortweg | Bestand |
|---|---|
| **S** | `arcane-target/node_modules/@hogwartsmp/types/generated/server-api.d.ts` (ArcaneMP 1.17.4, gegenereerd uit de runtime) |
| **C** | `…/generated/client-api.d.ts` |
| **G** | `…/shared.d.ts` |
| **F** | `foundations-main/resources/hmp-*` (Foundations 0.13.0: README, `types.d.ts`, broncode) |

`foundations-main/types/hogwartsmp.d.ts` is een onvolledige kopie van de API: `Fx`, `Zone`, `Doors`, `Gates`, `Collider` en `Light` aan de serverkant ontbreken daarin. Gebruik bij twijfel de bestanden S, C en G.

## Wat ArcaneMP zelf al synchroniseert

| Onderwerp | API | Bron | Betekenis voor tu-worldsync |
|---|---|---|---|
| Objecten | `WorldObject.create/destroy`, `position`, `rotation`, `setVirtualWorld` | S 2233–2503, G `WorldObjectSpawnOptions` | De server bezit het object. Alleen spelers binnen `streamRange` (standaard 500 m) krijgen het, ook wie later komt. Verplaatsen is toewijzen; clients interpoleren. |
| Effecten | `Fx.create/destroy/catalog`, `attachTo`, `setColor`, `ttl` | S 2518–2611, G `FxSpawnOptions` | Niagara- en Cascade-systemen op pad, met `streamRange`. Wie later in de buurt komt, krijgt het effect ook. Met `ttl` ruimt de server het op. |
| Deuren van de game | `Doors.set/get/clear/allowUnlock`, events `doorUnlocked`, `doorUnlockRequest` | S 3665–3800 | De server houdt slot en stand vast voor iedereen, ook voor wie later komt en als de deur opnieuw inlaadt. |
| Poorten van de game | `Gates.set/get/clear` | S 3805–3886 | Idem voor valhekken, runepoort en dergelijke. |
| Muren en meubels van de game | `LevelObjects.hide/show` | S 4238–4296 | Verbergt een object **en zet de botsing uit**, voor iedereen. Geschikt als geheime doorgang. |
| Wie is waar | `Zone.create`, events `zoneEntered`, `zoneExited` | S 4934–5262 | De server controleert 10 keer per seconde met posities die hij al heeft. Een client kan dit niet vervalsen. Maximaal 4096 zones. |
| Iets in de hand | `player.equipProp/clearProp` met `key` | F `hmp-characters` README, `hogwartsmp.d.ts` | Zichtbaar voor iedereen. `WorldObject.attachTo(speler)` kan alleen met physics-objecten. |
| Bericht aan één speler | `player.emit(naam, json)` | S 7484 | Voor eigen statussen van resources. |
| Bericht aan iedereen | `Events.emitAllClients` | S 7036 | **Niet gebruikt**: dat is precies de onnodige broadcast die we willen vermijden. |

`entity.state` (de `StateBag` van ArcaneMP, S 7522) bestaat ook, maar hoort bij een entity. Deuren, muren en puzzels zijn geen entity, en jullie wilden geen State Bag-architectuur. tu-worldsync gebruikt het niet.

### Hoe spelers en resources nu communiceren

- Client naar server: `Events.emitServer` → `Events.onClient`. De inhoud is niet te vertrouwen.
- Server naar client: `player.emit` of `Events.emitAllClients`.
- Tussen resources op de server: `Exports`/`Imports` en de gedeelde eventbus (`Events.emit`/`Events.on`).
- `playerConnected` komt niet opnieuw voor wie al online is als een resource start (S 246). De client van tu-worldsync meldt zich daarom zelf.

## Wat de bestaande resources al doen

| Resource | Taak | Afspraak met tu-worldsync |
|---|---|---|
| `hmp-doors` | Deurbeleid **per speler** (groepen, sleutels van tuv-wonen) | Blijft daarvoor de baas. Een stand die tu-worldsync vasthoudt, wint van dat beleid (C `DoorPolicy`: "Server-held state beats all of it"). Zet dezelfde deur dus niet in beide. tu-worldsync laat bij het loslaten alleen zijn eigen `locked` en `open` vrij, nooit `lockLevel`. |
| `hmp-worldstate` | Reparo-objecten en leerlingenkamers; een algemene opslag met broadcast naar **alle** clients, waarden tot 256 tekens | Blijft ongemoeid. Niet gebruikt als opslag: puzzels passen niet altijd in 256 tekens, het kent geen gebieden en vereist hmp-core. |
| `hmp-world` | Weer, tijd, bevolking | Geen overlap. |
| `hmp-interact` | F-prompt; via `tu-core` op de target | Geen overlap. |
| `hmp-loot`, `tu-worldloot` | Buit | Geen overlap. |
| `arcane-target` | Aanwijzen met Left Alt; controleert afstand en recht op de server | Gebruikt voor alle interacties. |
| `hmp-mysql` | Database met migraties | Gebruikt als opslag, als hij is ingesteld. |
| `hmp-core`, `hmp-inventory`, `hmp-ui`, `hmp-lib` | Groepen, items, meldingen, commando's | Optioneel gebruikt. |

Geen enkele resource in dit project maakt een `Fx`. Er is dus geen bestaand effectensysteem dat dubbel wordt gedaan.

## Architectuur

```text
 andere resource / config / staf / target
                 │  RegisterDoor, SetDoorState, …
                 ▼
        core.js: één status per id, alleen wijzigingen gaan door
     ┌───────────┼──────────────────┬───────────────────┐
     ▼           ▼                  ▼                   ▼
 native laag   opslag           eventbus          client-sync (alleen op verzoek)
 Doors, Gates  MySQL/bestand    tu-worldsync:*    player.emit naar wie in het gebied is
 WorldObject   gebundeld                          (Zone, met korte uitlooptijd)
 Fx, LevelObjects
```

1. **De server is de baas.** Clients sturen nooit een status. Ze kunnen alleen via arcane-target iets aanwijzen; afstand en rechten controleert de server opnieuw.
2. **Geen tweede netwerklaag.** Deuren, objecten en effecten lopen via de replicatie van ArcaneMP. Die stuurt al alleen naar wie dichtbij is en geeft nieuwe spelers de actuele stand.
3. **Eigen berichten alleen waar ArcaneMP niets heeft:** `RegisterState` en alles met een `client`-blok. Dan gaat er één gebundeld bericht naar de spelers in het gebied.
4. **Geen polling.** Zones komen van ArcaneMP. Op een versie zonder `Zone` meet een eigen timer, en alleen zolang er gebieden zijn. De beweegtimer draait alleen als er iets beweegt.

## Beperkingen die gevonden zijn

| Beperking | Gevolg of alternatief |
|---|---|
| Er is geen server-API om te lezen of een speler een gewone deur openduwt. | De server kent alleen de stand die hij zelf oplegt. "Dicht maar niet op slot" kan een speler nog openlopen (S 3747). Wil je dat een deur echt dicht blijft, zet hem op slot. |
| Deurnamen kunnen vaker voorkomen. | Gebruik het id `<naam>:<guid>` of het volledige pad uit `/doors list`. |
| Puzzels van de game zelf zijn niet aan te sturen; er is alleen `gateSolved` (S 551) als melding. | tu-worldsync bouwt eigen puzzels met objecten, zones en de target. |
| Een dragende speler kan alleen een mesh vasthouden, geen Blueprint. | `carry` weigert een Blueprint-model (`…_C`). |
| Physics-objecten worden door de dichtstbijzijnde client berekend. | Niet server-authoritative, dus niet ondersteund in `RegisterObject`. |
| Effectnamen staan alleen in `Fx.catalog()` op de server zelf. | `/worldsync effecten [zoekwoord]` toont ze. De documentatie noemt daarom geen verzonnen namen. |
| Een effect dat maar één keer afspeelt, begint bij een late speler waarschijnlijk opnieuw. | Niet beschreven in de API; testen in het spel. |
| Soepel bewegen over langere tijd bestaat niet als opdracht (`motion` kent alleen een vaste richting zonder eindpunt). | De server verzet het object in stapjes (standaard 10 per seconde), alleen tijdens de beweging. |
| Of objecten en effecten vanzelf verdwijnen als een resource stopt, staat alleen voor `Zone` en `Collider` beschreven. | tu-worldsync ruimt alles zelf op. |
| De volgorde van een hoek als `Vector3` is afgeleid uit `Quaternion.toEuler` ("Pitch, yaw, and roll as a Vector3"). | Controleren in het spel met een object dat draait (testlijst in de README). |

## Wat er tijdens het bouwen is bijgekomen

- **Puzzels sturen gewone objecten en effecten aan.** Daardoor is er voor de zichtbare voortgang geen eigen netwerkverkeer nodig.
- **`Fx.attachTo` accepteert ook een speler** (S 2570). Een effect aan een object loopt daarom door als iemand het oppakt.
- **arcane-target meldt elke wijziging in zijn registratie aan alle clients.** Knoppen blijven daarom staan; of je ze ziet, beslist de server met `canInteract`. Alleen als een object opnieuw wordt neergezet, komt er een nieuwe registratie.
- **De typings zeggen niet of `player.position` bij de voeten of het midden ligt.** Drukplaten meten daarom ruim naar onder en boven, en `carry.dropHeight` (standaard -90) is instelbaar.
- **Een late database** (MySQL is vaak pas na de resources klaar) zet de bewaarde stand alsnog terug, behalve voor wat in de tussentijd al blijvend is gewijzigd.
