## HA Omron BPM Card Plus

Et lokalt arkiv og dashboardkort til målinger fra [Omron BLE-integrationen](https://github.com/eigger/hass-omron). Integrationen gemmer individuelle målinger i en separat SQLCipher-krypteret SQLite-fil og viser dem efter deres oprindelige måletidspunkt.

## Krav

- Home Assistant 2026.12 eller nyere og en installeret, fungerende Omron BLE-integration med handlingen `omron.read_stored_records`.
- En platform hvor `sqlcipher3==0.7.0` kan installeres. Pakken har blandt andet hjul til Linux ARM64 med Python 3.14.
- Administratoradgang til Home Assistant. Arkivets WebSocket-kommandoer er kun tilgængelige for administratorer.
- HTTPS eller en anden sikker lokal forbindelse, når adgangskoden indtastes.

## Installation

1. Tilføj dette GitHub-repository som en brugerdefineret **integration** i HACS/Marketplace, og installér det. Genstart Home Assistant.
2. Tilføj **HA Omron BPM Card Plus** under **Indstillinger → Enheder og tjenester**, og vælg Omron-enheden.
3. Tilføj dashboardressourcen `/omron_bpm_card_plus/omron-bpm-card-plus.js` som **JavaScript-modul** under **Indstillinger → Dashboards → Ressourcer**, og genindlæs browseren.
4. Tilføj kortet i et dashboard:

```yaml
type: custom:omron-bpm-card-plus
```

Hvis flere arkivintegrationer er installeret, skal konfigurationsindgangens ID desuden angives som `entry_id` i kortets konfiguration.

## Opret og brug arkivet

Første gang kortet låses op, opretter koden databasen. Indtast samme kode to gange; der kræves mindst 12 tegn. **Gem koden sikkert:** En glemt kode kan ikke gendannes. Koden gemmes ikke af integrationen, men skal indtastes igen, når Home Assistant genstartes eller arkivet låses.

Vælg **Hent målerens hukommelse** for at importere det aktuelle udtræk. Alternativt kan **Importér JSON** læse et gemt action-svar som JSON eller tekst med Home Assistants `{% set action_response = … %}`-indpakning. En delvist læst målerhistorik afvises i stedet for at blive opfattet som komplet.

For at indsamle nye målinger automatisk skal du i Omron-integrationens indstillinger aktivere **Publish every measurement stored since the last poll**. Arkivet skal være låst op for at modtage events. Målinger, der kommer mens det er låst, kan hentes fra målerens hukommelse efter oplåsning, hvis de ikke er blevet overskrevet. Omron-integrationens dokumentation beskriver [events og begrænsninger](https://github.com/eigger/hass-omron/blob/4.10.6/docs/entities.md#measurements-taken-between-polls).

Import sammenligner bruger, måletid, systolisk/diastolisk værdi og puls. Gentagelser i samme udtræk bevares, og sekvensnumre bruges for fremtidige events. Ved identiske målinger med præcis samme tidspunkt og værdier kan forskellige kilders poster ikke altid entydigt sammenkobles.

Kortets tabel viser 20 målinger pr. side og kan hente ældre sider fra arkivet. Grafen viser højst de seneste 60 indlæste målinger i den valgte periode. Det er en visualisering af arkivet, ikke en import til Home Assistants almindelige historik eller langtidsstatistik. Kortet giver ingen medicinsk vurdering.

## Sikkerhed og backup

Databasen gemmes under Home Assistants `.storage`-mappe, ikke i integrationsmappen eller en offentligt tilgængelig webmappe. Databasen er krypteret med SQLCipher, og koden opbevares i Home Assistant-processens hukommelse, så længe arkivet er låst op. Det beskytter ikke mod en administrator eller et kompromitteret, kørende Home Assistant-system.

Eksisterende Omron-sensorer, Home Assistant Recorder, tidligere udtræk, logs, browseren og backups kan indeholde ukrypterede målinger uafhængigt af dette arkiv. Følsomme WebSocket-beskeder kan desuden blive synlige, hvis der er aktiveret detaljeret debuglogning. Anvend adgangskontrol og en sikker forbindelse, og kontrollér beskyttelsen af alle kopier.

Tag en sikkerhedskopi af den krypterede database, og opbevar koden separat. Databasefilens navn indeholder integrationens konfigurationsindgangs-ID; ved gendannelse til en ny indgang skal filen knyttes til det nye ID. Hvis en eksisterende arkivfil mangler, afviser integrationen at oprette en ny i dens sted. Fjernelse af integrationen sletter ikke arkivet automatisk.

## Udvikling

Arkivtestene bruger fiktive data. Installér `sqlcipher3==0.7.0` og `pytest` i et separat testmiljø, og kør:

```bash
pytest -q tests/test_archive.py
```
