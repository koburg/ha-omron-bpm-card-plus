## HA Omron BPM Card Plus

Et lokalt arkiv og dashboardkort til målinger fra [Omron BLE-integrationen](https://github.com/eigger/hass-omron). Integrationen gemmer individuelle målinger i en separat SQLCipher-krypteret SQLite-fil og viser dem efter deres oprindelige måletidspunkt.

Integrationsikon og -logo kommer fra Omron BLE-integrationen; kilde og licens findes i [brand/NOTICE.txt](custom_components/omron_bpm_card_plus/brand/NOTICE.txt). OMRON er et varemærke tilhørende dets ejer; brugen betyder ikke, at dette projekt er tilknyttet eller godkendt af OMRON.

## Krav

- Home Assistant 2026.12 eller nyere og en installeret, fungerende Omron BLE-integration med handlingen `omron.read_stored_records`.
- En platform hvor `sqlcipher3==0.7.0` kan installeres. Pakken har blandt andet hjul til Linux ARM64 med Python 3.14.
- Administratoradgang til Home Assistant. Arkivets WebSocket-kommandoer er kun tilgængelige for administratorer.
- HTTPS eller en anden sikker lokal forbindelse, når adgangskoden indtastes.

## Installation

1. Tilføj dette GitHub-repository som en brugerdefineret **integration** i HACS/Marketplace, og installér det. Genstart Home Assistant.
2. Tilføj **HA Omron BPM Card Plus** under **Indstillinger → Enheder og tjenester**, og vælg Omron-enheden.
3. Tilføj dashboardressourcen `/omron_bpm_card_plus/omron-bpm-card-plus.js?v=0.7.1` som **JavaScript-modul** under **Indstillinger → Dashboards → Ressourcer**, og genindlæs browseren. Ved opgradering skal den eksisterende ressources URL opdateres i stedet for at oprette en dublet.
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

På selve kortet kan du vælge alle eller de seneste 5, 10, 15 eller 20 målinger og et valgfrit antal pr. side; 0 viser alle valgte målinger på én side. Disse hurtigvalg gælder, indtil kortet genindlæses. Listen viser de seneste målinger uanset grafens periodevalg, og kortet henter automatisk flere poster fra arkivet efter behov.

Vælg **PDF · denne side** for den viste side eller **PDF · alle valgte** for hele den valgte liste, også når den fylder flere sider. Eksporten gælder den valgte bruger og påvirkes ikke af grafens periodevalg. I det nye vindue vælges **Udskriv / Gem som PDF**, hvorefter du vælger PDF i browserens udskriftsdialog. Tillad om nødvendigt pop op-vinduer. Udskriftsvisningen indeholder måletid, SYS, DIA, puls og målerens statusflag; tiderne vises både lokalt og i arkivets oprindelige format. Hvis arkivet ændres under hentningen, afbrydes eksporten, og du kan prøve igen.

Udskriftsvisningen oprettes lokalt uden en ekstern PDF-tjeneste. **En gemt PDF er ikke beskyttet af arkivets kryptering** og indeholder følsomme helbredsoplysninger; beskyt filen, og vær opmærksom på eventuelle printer- eller cloudtjenester, du selv vælger.

I dashboardets visuelle korteditor kan du gemme standardvalg for listen, indtaste visningsnavne for bruger 1 og 2 og vælge, om blodtryksniveauet skal vises. Navnene ændrer kun kortets etiketter, ikke brugerne eller målingerne i arkivet. Indstillingerne gemmes i dashboardets konfiguration, ikke i den krypterede database.

Ved den seneste måling kan kortet vise en vejledende sammenligning med hjemmeblodtryksniveauerne i [Lægehåndbogen](https://www.sundhed.dk/sundhedsfaglig/laegehaandbogen/hjerte-kar/tilstande-og-sygdomme/oevrige-sygdomme/hypertension/): højt normalt interval fra 125/80, grad 1 fra 135/85, grad 2 fra 155/95 og grad 3 fra 175/105 mmHg. For hvert niveau er det nok, at ét af tallene når grænsen; det højeste relevante niveau vises. Lægehåndbogens højt normale systoliske interval begynder ved 125, ikke 130.

Et systolisk tal på højst 90 eller et diastolisk tal på højst 60 markeres særskilt som et lavt tal; hvis et højt og et lavt tal optræder samtidig, vises begge forhold. Målerens statusflag vises også, og en markeret måling under forhøjet-grænsen får ikke en grøn indikator.

Indikatoren er ikke en diagnose, en alarm eller en personlig behandlingsgrænse. En enkelt måling er ikke nok til at fastslå forhøjet blodtryk, og lave værdier skal ses sammen med symptomer og personlige forhold. [Patienthåndbogen](https://www.sundhed.dk/borger/patienthaandbogen/hjerte-og-blodkar/sygdomme/hoejt-blodtryk-hypertension/hoejt-blodtryk/) beskriver hjemmegrænsen og betydningen af gentagne målinger; [Hjerteforeningen](https://hjerteforeningen.dk/sygdomme/alle-sygdomme/forhojet-blodtryk/) beskriver desuden lave værdier og individuelle mål.

Grafen viser højst de seneste 60 indlæste målinger i den valgte periode. Det er en visualisering af arkivet, ikke en import til Home Assistants almindelige historik eller langtidsstatistik, og det erstatter ikke en sundhedsfaglig vurdering.

## Sikkerhed og backup

Databasen gemmes under Home Assistants `.storage`-mappe, ikke i integrationsmappen eller en offentligt tilgængelig webmappe. Databasen er krypteret med SQLCipher, og koden opbevares i Home Assistant-processens hukommelse, så længe arkivet er låst op. Det beskytter ikke mod en administrator eller et kompromitteret, kørende Home Assistant-system.

Eksisterende Omron-sensorer, Home Assistant Recorder, tidligere udtræk, logs, browseren og backups kan indeholde ukrypterede målinger uafhængigt af dette arkiv. Følsomme WebSocket-beskeder kan desuden blive synlige, hvis der er aktiveret detaljeret debuglogning. Anvend adgangskontrol og en sikker forbindelse, og kontrollér beskyttelsen af alle kopier.

Tag en sikkerhedskopi af den krypterede database, og opbevar koden separat. Databasefilens navn indeholder integrationens konfigurationsindgangs-ID; ved gendannelse til en ny indgang skal filen knyttes til det nye ID. Hvis en eksisterende arkivfil mangler, afviser integrationen at oprette en ny i dens sted. Fjernelse af integrationen sletter ikke arkivet automatisk.

## Udvikling

Arkivtestene bruger fiktive data. Installér `sqlcipher3==0.7.0` og `pytest` i et separat testmiljø, og kør:

```bash
pytest -q tests/test_archive.py
```
