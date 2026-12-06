# Movie Hub – Roadmap

## Verbindlicher aktueller Fahrplan – 06.12.2026 (Nutzerfreigabe)

Führende Entscheidung: [Gemeinsame Datenpipeline und Cloud-Zielarchitektur](PIPELINE_ARCHITECTURE.md).

1. **AP 00 / #922 aktiv:** Stabilisierung technisch abschließen; gemeinsamer portabler Wiederanlauf, reale EPG-/Adapter-Nachweise und integrierter manueller Referenzlauf mit Publikation/Readback, Restgrenzen und ausdrücklicher Zwischenabnahme.
2. **AP 01 / #923:** Cloud-Migration und Pipeline-Vereinfachung, gemeinsamer Runner, isolierte manuelle GitHub-Tests, eigenständige Cloud-Produktion, Parität/Kosten/Betriebsabnahme.
3. **AP 02:** Effizienz und unabhängige Quellen (offene Infrastrukturanteile #838 Phase A, unter #271).
4. **AP 03:** #885 fachlichen Wiedereinstieg fortsetzen, #889 gemeinsamen Matcher-Kern entwickeln; verbleibende fachliche Phase A.
5. **AP 04:** #858 YouTube; **AP 05:** #838 Phase C Curated Adapter; **AP 06:** #391 Prime Video und später weitere Quellen.

Keine neuen parallelen Issues oder fachliche Abnahmen. AP 02–06 sind Planungsblöcke, bestehende Issues bleiben offen. Ältere Reihenfolge ist historisch; die fachlichen Anforderungen bleiben. GitHub-Datenzeittrigger pausiert, Full bis Migration ausschließlich expliziter produktiver Referenzlauf; keine Änderung von Auth, Datenrechten oder Sichtbarkeit.

---

## Historischer Fahrplan – 30.11.2026 (ersetzt am 06.12.2026)

1. **Aktiv: [#922 – AP 00 Ist-Zustand stabilisieren](https://github.com/matthias-ennen/movie-hub/issues/922).** Wiederanlauf nach längeren Pausen, kontrollierter Neuaufbau, vollständiger GitHub-Referenzlauf, dokumentierte Nutzer-Zwischenabnahme.
2. **Danach: [#923 – AP 01 Google Cloud Production Pipeline](https://github.com/matthias-ennen/movie-hub/issues/923).** Gemeinsame versionierte Logik, isolierte manuelle GitHub-Testpipeline, eigenständige Cloud-Produktion und abgesicherte GitHub-Steuerung, Cloud-Referenzlauf und Nutzerabnahme.
3. **Danach erst [#885](https://github.com/matthias-ennen/movie-hub/issues/885)** am dokumentierten fachlichen Wiedereinstieg fortsetzen, dann #889, restliche #838 Phase A, #858 Phase B, #838 Phase C, #391. Alle bleiben offen; keine fachliche Abnahme durch Infrastrukturarbeit.

Rahmenissues #271 und #838 sind aktualisiert. GitHub-Datenzeittrigger und Zeitplan-Watchdog bleiben pausiert. Full-Modus bis Migration weiterhin ausdrücklich ausgelöster produktiver Referenzlauf, noch keine isolierte Testumgebung. Keine Änderung der App-Zugänge oder Repository-Sichtbarkeit. Historische Abschnitte und Prioritäten unten sind nicht aktuell; führende operative Dokumentation jeweils im aktiven Issue #922 bzw. später #923.

---

## Historischer Stand – 16.11.2026 abends

**Aktueller Wiedereinstieg:** [#838 (Issue-Kopf)](https://github.com/matthias-ennen/movie-hub/issues/838), unter Rahmenissue [#271](https://github.com/matthias-ennen/movie-hub/issues/271). #336 XMLTV-Pilot sowie die Player-Zwischenpakete #877/#879/#881 abgeschlossen und geschlossen.

**Nächster konkreter Schritt:** Regulären Full-Nightly am 17.11. (00:10 Europe/Berlin geplant) analysieren, danach Phase A weiterführen: 18 XMLTV-Sender, gemeinsame Cache- und Ausfallarchitektur produktiv verifizieren, Matchqualität und Sendertranchen/Absprungziele verbessern. [Nightly #38](https://github.com/matthias-ennen/movie-hub/actions/runs/43793611859) ist die grüne Sechs-Sender-Baseline. Die spätere 18-Sender-Produktion ist noch nicht nachgewiesen.

**Verbindliche Reihenfolge:** #838 Phase A (Adapter-/Cache-/Ausfallsicherheit und XMLTV) → [#858](https://github.com/matthias-ennen/movie-hub/issues/858) Phase B (YouTube-Effizienz) → #838 Phase C (Curated/Custom, Genre-/Discover-Qualität und JSON-Listen) → [#391](https://github.com/matthias-ennen/movie-hub/issues/391) Prime Video. Der detaillierte Checkpoint und die QA-/Abnahmekriterien stehen im Issue-Kopf #838. Ältere Planungs- und Statusabschnitte unten sind historisch; **ihre einstige Priorisierung ist überschrieben**.

---


## Verbindlicher Planungsnachtrag – 14.11.2026: Curated Adapter vor Prime Video

**Neue, ausdrücklich festgelegte Adapterreihenfolge unter [#271](https://github.com/matthias-ennen/movie-hub/issues/271):**

1. **[#336 XMLTV-Multi-Source-EPG](https://github.com/matthias-ennen/movie-hub/issues/336):** laufende Hauptstrecke zu Ende bearbeiten, alle bisherigen Qualitäts- und Produktionsgates beibehalten.
2. **[#838 MovieHub Curated Adapter](https://github.com/matthias-ennen/movie-hub/issues/838):** **nächstes Arbeitspaket vor Prime Video**. Erst produktiven Film-/Serienbestand, Genres, Poster-/Metadatenqualität und reale Reihenfilter inventarisieren (Hollywood als konkreter Regressionsfall); danach bestehende Such-/Filterlogik und begrenzte, cache-/budgetbewusste TMDB-Discovery für schwach besetzte Genres verbessern; zusätzlich versionierte JSON-Listen als redaktionelle Katalogmitgliedschaften über den normalen Nightly/TMDB-/Search-/Row-Pfad einlesen.
3. **[#391 Prime Video](https://github.com/matthias-ennen/movie-hub/issues/391):** erst nach #838 als gesonderten GTI-/Quellenpilot behandeln.

**Architektur- und Sichtbarkeitsentscheidung:** TMDB bleibt kanonische Metadaten-/Genre- und Identitätsquelle; redaktionelle Kategorien/Empfehlungen werden getrennt geführt. Neue JSON-Einträge werden über Medientyp + TMDB-ID dedupliziert, mit validiertem Titel-/Jahr-Match als Fallback. Kuratierte MovieHub-Reihen dürfen Werke **ohne** belegten Anbieter anzeigen; reine Provider-Reihen nicht. Keine fiktiven Provider-/PlaybackRoutes, keine erzwungene Genre-Umetikettierung und kein zweiter Titelspeicher. Korrekturen erfolgen an den Ursachen; API-Budgets, Caches, Fehlerisolation und Last-known-good-Publikation bleiben erhalten. Vor einem produktiven Umbau ist ein Baseline-/Qualitätsbericht erforderlich.

**Status dieses Nachtrags:** Nur Priorisierung und verbindliche Planung. Es wurden hierdurch **keine** Adapter-, UI-, Nightly- oder Firebase-Implementierungen freigegeben. Die älteren Status-/Priorisierungsabschnitte weiter unten bleiben als Historie erhalten und sind hinsichtlich der **Reihenfolge** überholt.

---

## Aktueller operativer Stand 11.11.2026 – XMLTV #336 nach G1b

**Verbindlich und neuer als alle folgenden historischen Abschnitte:** Die XMLTV-Quellenprobe [G0 #758](https://github.com/matthias-ennen/movie-hub/pull/758), der sichere Rohparser [G1a #759](https://github.com/matthias-ennen/movie-hub/pull/759) und die quellgebundene Sender-/TMDB-/Merge-Vorschau [G1b #760](https://github.com/matthias-ennen/movie-hub/pull/760) sind **nach vollständiger grüner CI und Android-Build in `main` übernommen**. Letzter G1b-Merge: `990140dcf303a0e1bdc6b7bc9c5a129cf7f0716a`.

**Technischer Nachweis:** In echter G0-Quelle war das rollierende 120-Stunden-Programmfenster für Das Erste, ZDF, RTL, ProSieben, SAT.1 und VOX lückenlos. IPTV-EPG.org/FreeEPG liefern für diese sechs den **gleichen Datenblock** (keine zwei unabhängigen Inhaltsquellen). EPGSHARE01 liefert abweichende, aber derzeit nur rund 3,2 Tage umfassende EPG-Daten. G1b übernimmt **nur die sechs nach Originalfeed verifizierten Sender-IDs** in den existierenden Waipu-/Joyn-Stationskatalog, normalisiert sichere Kandidaten über den bestehenden Joyn/TMDB-Matcher und erhält beim neutralen Merge alle echten `sourceRefs` und Anbieter-PlaybackRoutes.

**Nächste freigegebene technische Etappe: G1c Originaltitel-/Matcher-Qualitätsprobe**, erst danach eventuelle G2-Produktionsintegration. EPG-Quelle, einzelner Sender und Wiedergabeangebot bleiben unabhängig; die **senderbezogenen AIR-Badges und festen Live-Links** werden später gemeinsam und gerätegetestet festgelegt. **Kein** XMLTV-Produktivimport, kein Nightly-/Firebase-/App-Umbau, kein neuer Streaminglink durch G0–G1b. [Detailliertes Arbeitspaket #336](https://github.com/matthias-ennen/movie-hub/issues/336), [G1b-Übergabe](_work/XMLTV_336_G1b.md). Frühere Plantexte unten zur Historie behalten, aber **nicht als aktuelle To-dos interpretieren**.

---


## Verbindliche Präzisierung vom 11.11.2026 – XMLTV-Multi-Source-EPG #336

**Diese Entscheidung ersetzt für #336 die bislang als nächster Schritt geplante exklusive DVB-I-Zugangsprüfung vom 08.11.2026.** Der Nutzer hat die technische Ausrichtung als **quellunabhängigen Multi-Source-XMLTV-Adapter** vollständig freigegeben. **5 Tage** Vorschau je relevantem Sender reichen, **7 Tage** sind bevorzugt, **14 Tage** ein Bonus. Zunächst 3 freie deutsche XMLTV-Feeds **nur lesen und messen**; mehrere unabhängige Quellen mit fehlertoleranter Aggregation/Cache vorsehen. KodiNerds-/Grabber-Ansätze sind mögliche Ergänzungen, keine ungeprüfte Produktionsabhängigkeit.

**Fachliches Ziel:** XMLTV ist nur Lieferant von EPG-Ereignissen. Jede kanonische TV-Station kann für ihre konkrete Ausstrahlung **einen senderbezogenen AIR-Badge** mit **gemeinsam manuell gepflegter und gerätegeprüfter** fester `WEB_LINK + channel`- bzw. `APP_DEEP_LINK + channel`-Route erhalten. Ein Sender ohne bestätigte Route liefert EPG, aber keinen inaktiven Pseudo-Button. Der Sender-Livestream öffnet immer den **aktuellen Sender**, nicht automatisch den im EPG gewählten späteren Film. Keine Vermischung mit TMDB-Streamingangeboten oder fiktiven Programm-Deep-Links.

**Operativ:** [#336](https://github.com/matthias-ennen/movie-hub/issues/336) bleibt der einzige aktive Pilot; technischer G0-Baustein in [PR #758](https://github.com/matthias-ennen/movie-hub/pull/758) ist **isoliert/read-only**, nicht in Nightly/Firebase/TV-UI integriert. Die erste Voraussetzung für Weiterentwicklung ist der wirkliche Datentest und Bericht, nicht ein angenommener 5-/7-/14-Tage-Erfolg. [Technisches G0-Handbuch](_work/XMLTV_336_G0.md) (liegt derzeit auf dem PR-Zweig). Offizielle DVB-I-Datenzugänge bleiben ein optionaler späterer Eingangsweg, kein Blocker; nach Abschluss des EPG-Pakets folgt weiter [#391 Prime Video](https://github.com/matthias-ennen/movie-hub/issues/391). Frühere Übergabeabschnitte bleiben aus historischen Gründen stehen, sind hinsichtlich #336 aber nicht mehr vorrangig.

---


Stand: 8. November 2026

## Verbindliche Projektübergabe – 08.11.2026 (ersetzt überholte Status-/Prioritätstexte darunter)

**Aktueller freigegebener MovieHub-Stand:** `main`-Commit `002a142ff1c6599c22d36fff324b8b46d0679b77`, CI/APK/Firebase Hosting jeweils erfolgreich. Der Nutzer hat diese App-Version als aktuellen Stand abgenommen. Die abgeschlossenen Korrektur-/Design-Issues **#723, #724, #740, #747 und #484** sind `closed/completed`; #708 und YouTube-V1 #388 waren bereits erledigt.

**YouTube-Episodenadapter #717:** Am 08.11.2026 ausdrücklich **vollständig und ohne Vorbehalte abgenommen** und `closed/completed`. Keine Restprüfungen oder nachträglichen Abnahmevorbehalte aus historisch älteren Issue-Checklisten übernehmen. Später neu beobachtete konkrete Fehler werden als neue Bugs erfasst, nicht pauschal als Wiedereröffnung von #717.

**Nächste verbindliche Entwicklungsreihenfolge unter dem Quellen-Rahmenissue #271:**

1. **[#336 DVB-I – G0-Zugangspilot](https://github.com/matthias-ennen/movie-hub/issues/336)**: deutsche offizielle Service-Listen-/Registry-, Content-Guide-/EPG-, Region-, Rechte- und Playback-Signalisierung prüfen, begrenzte Parser-/SourceEnvelope-Fixtures und Go-/No-Go-Bericht. Kein ungeprüfter Produktionseinsatz.
2. **DVB-I – G1/Daten- und Integrationsprobe nur bei G0-Go:** konforme Normalisierung, TMDB-Medientyp/-ID, Senderereignisse und PlaybackRoutes, belastbare Provider-/Fehlerisolierung; Produktionsintegration ausschließlich nach zusätzlicher begründeter Freigabe. Falls produktiver Zugang nicht verfügbar: Pilot mit Referenz-/No-Go-Ergebnis abschließen und nicht blockiert auf einen imaginären Feed warten.
3. **[#391 Prime Video – nächster eigenständiger Quellenpilot](https://github.com/matthias-ennen/movie-hub/issues/391)**: bestehendes titelgenaues Fire-TV-GTI-Absprungmuster anhand einer belastbaren offiziellen ID-/Verfügbarkeitsquelle prüfen; zunächst Recherche und Go/No-Go, kein frei erfundener Datenadapter.

**Nur Wartung oder später:** #720 (kompakte zusätzliche TV-Ausstrahlungstermine) auf ausdrücklichen Wunsch zurückgestellt; #751 nur reguläre Nightly-Folgeverifikation im bereits existierenden 06:00-Bericht, **kein** neues aktives Reparaturprojekt; #743 Stabilitätsreserve nur bei neuem Gerätedefekt; #481 Joyn-Falschidentität und #329 Waipu-Nacharbeit eigenständige Datenqualitätspunkte. Keine neue App-Änderung und kein zusätzlicher Nightly-Run durch diesen Dokumentationsabschluss.

**Hinweis zur Historie:** Die ursprünglichen Abschnitte vom 16.–28.10. und 06.–07.11. bleiben darunter zur Nachvollziehbarkeit, sind aber hinsichtlich damaliger offener YouTube-Gates/Grafikproduktion oder der Reihenfolge nicht mehr der gültige Auftragsstand.

---

## Historischer verbindlicher Stand – 28.10.2026 (ersetzt ältere Priorisierungsabschnitte)

- **Abgeschlossen als technische Grundimplementierung:** Waipu-/Joyn-Quellen, TV-/EPG-/TMDB-Abgleich, Provider-Absprung und YouTube-Playlist- plus TMDB-first-Discovery mit automatischen Best-Effort-Watch-Links auf vorhandenen Anbieterbadges. YouTube-Implementierung in PRs [#692](https://github.com/matthias-ennen/movie-hub/pull/692) und [#693](https://github.com/matthias-ennen/movie-hub/pull/693).
- **In Live-Abnahme:** [#388 YouTube](https://github.com/matthias-ennen/movie-hub/issues/388) nach dem ersten neuen zentralen **00:10 Europe/Berlin** Schedule-Lauf (ab 29.10.2026), 2–3 Beobachtungstage, echter Quoten-/Fehler-/Link-/Deploy-Bericht und erst danach datengetriebene Matcher-Verbesserung. Ohne echte Läufe oder persönliche Abnahme **nicht schließen**. Die aktuelle CI/APK/Push-Firebase-Basis ist grün, aber keine Schedule-Abnahme.
- **Parallel nächster Entwicklungsstrang:** [#336 DVB-I](https://github.com/matthias-ennen/movie-hub/issues/336) als **G0-Zugangs-, Service-List- und EPG-Pilot** vorbereiten; danach [#391 Prime Video](https://github.com/matthias-ennen/movie-hub/issues/391). Produktive neue Quelle erst nach dokumentiertem Go/No-Go. [#271](https://github.com/matthias-ennen/movie-hub/issues/271) bleibt als Rahmenpaket offen.
- **Qualitätsbacklog separieren:** Waipu [#329](https://github.com/matthias-ennen/movie-hub/issues/329), Joyn [#481](https://github.com/matthias-ennen/movie-hub/issues/481), YouTube echte Matcher-/Link-Abdeckungsfälle aus Nachtbericht. Keine willkürliche generelle Matcher-Lockerung; [#112](https://github.com/matthias-ennen/movie-hub/issues/112) bleibt unabhängiges öffentliches Release-/Compliance-Thema.
- **Verbindlicher neuer Chat-Einstieg:** [Adapter-Live-Übergabe](ADAPTER_NIGHTLY_HANDOFF_2026-10-28.md). Frühere „nur Pilot, keine produktive Arbeit“-Texte unten sind historisch.

## Leitprinzip

Movie Hub wird in klar abgegrenzeten Arbeitspaketen weiterentwickelt. TMDB bleibt die kanonische Quelle für öffentliche Film- und Serienmetadaten. Zusätzliche Quellen liefern Verfügbarkeiten, Senderereignisse und Wiedergabeziele. Ein Adapterfehler darf weder andere Quellen noch den letzten gültigen veröffentlichten Datenstand beschädigen.

**Projektentscheidung 16.10.2026:** Das gesamte Mitteilungspaket einschließlich #314 und #385 ist auf ausdrücklichen Wunsch abgeschlossen; #380–#384 waren zuvor abgenommen. Spätere neue Meldungstypen sind nicht Teil der aktiven Entwicklung. **Neue Hauptstrecke ist #271 (Quellenplattform), erster Adapter #388 (YouTube), danach #336 (DVB-I) und #391 (Prime Video).** Die Adapter werden zunächst analysiert und über getrennte Pilot-/Freigabegates vorbereitet; es besteht noch keine Produktivfreigabe. [Verbindlicher Adapterplan](ADAPTER_PROGRAM.md).

## Aktive Hauptstrecke ab 16.10.2026 – Adapter-Fundament

1. **#388 YouTube – Priorität 1:** Zulässige Quellen/API, echte kostenlose vollständige Filme in Deutschland, konservatives TMDB-Matching, exakte YouTube-Video-Routen und Fire-TV-Absprung untersuchen. Zuerst begrenzter nichtproduktiver Datenpilot, anschließend Go/No-Go. Keine Scraping- oder Direktstream-Lösung.
2. **#336 DVB-I – Priorität 2:** Offiziellen deutschen Service-List-/Content-Guide-Zugang, EPG, Region, Rechte und Wiedergabeziele als isolierten Pilot prüfen. Produktionszugang nicht voraussetzen.
3. **#391 Prime Video – Priorität 3:** Vorliegende Fire-TV-GTI-Erfahrungen und mögliche belastbare Quelle für titelgenaue IDs prüfen. Kein universeller Deep-Link und kein Adapter ohne geprüften Datenzugang.
4. **Weitere offizielle Quellen** nach Entscheidung einzeln priorisieren, ohne #271 zur Sammelimplementierung aufzublähen.
5. **Danach:** Verfügbarkeits- und Kostenpriorität (FLAT/FREE/ADS/RENT/BUY/TV), Gerätefinish, #112-Release-Gate.

**Architektur:** TMDB ist die kanonische Titelbasis; Adapter ergänzen Provenienz, Verfügbarkeit und PlaybackRoute im bestehenden gemeinsamen Vertrag. Quellenfehler dürfen andere Quellen und den letzten gültigen Stand nicht beschädigen. Technische und manuelle Abnahmen bleiben getrennt.

## Bereinigter abgeschlossener Stand

Zu den zuletzt abgeschlossenen beziehungsweise abgenommenen Paketen gehören insbesondere:

- #4 – öffentlicher Waipu-Live-Katalog
- #114 – großer Suchindex
- #117 – Dependency-Audit und Security-Hygiene
- #178 – Staffeln und Folgen
- #190 – automatische Hero-Trailer und nativer Trailer-/Teaser-Player
- #191 – Fire-TV-Navigation, Posterlast und WebView-Stabilität
- #195 – Posterreihen-/D-Pad-Paket
- #205 – Verschlüsselung persönlicher Daten und SMB-Konsolidierung
- #207 – robuste persönliche TMDB-Synchronisierung
- #218 – Layout/UI-Konsistenz
- #222 – Einstellungen, Profilsteuerung und Sichtbarkeit
- #225 – verlustfreie Metadaten-Anreicherung; Fire-TV-Abnahme am 26.09.2026 bestätigt
- #228 – robuster nativer Kaltstart
- #254/#255 – historische Bestandsaufnahme und Triage; Restthemen in eigene Issues überführt
- #256 – vollständige kanonische Titelmetadaten und gemeinsamer Nachtlauf
- #259 – exakter Waipu-Programmlink mit sicherer Fallbackkette
- #260 – produktiver Ausbau auf 228 Waipu-Sender; auf Smartphone, Tablet und Fire TV abgenommen
- #280 – Joyn-Adapter; zweiter unabhängiger Live-TV-/EPG-Adapter mit gemeinsamem Waipu/Joyn-Vertrag abgeschlossen
- #281/#283/#285/#289 – gemeinsame TV-/Hero-/Inhaltsseiten-Grundlage
- #315 – Nachtlauf-Überwachung, Datenfrische, unabhängiger Alarm und dauerhafte Cloud-Checkpoints; am 03.10.2026 abgeschlossen
- #346 – Fundamenthärtung und Performance; technische Phasen, Dokumentation und reale Smartphone-/Fire-TV-Abnahme am 03.10.2026 abgeschlossen
- #118/#381/#312 – vollständige Mitteilungs-Grundstrecke einschließlich aller vier Restabnahmen; am 12.10.2026 durch Matthias ausdrücklich bestätigt und geschlossen
- #380 – Server-Prüflauf/IAM und produktiver Beobachtungsnachweis; am 08.10.2026 abgeschlossen
- #383 – aktive Beobachtungen unter Einstellungen → Mitteilungen; am 12.10.2026 durch Matthias abgenommen und geschlossen
- `movie-hub-admin#11` – Übersicht, Gültigkeits-/Statusanzeige und kontrollierte Rücknahme; am 12.10.2026 ausdrücklich abgenommen und geschlossen
- #382 – vollständige TV-Erinnerungskette für Film und ganze Serie; am 12.10.2026 durch Matthias abgenommen und geschlossen
- #413 – persönliche Smart-Reihen aus dem zusammengeführten Bestand; am 12.10.2026 auf Smartphone/Fire TV abgenommen und geschlossen
- #415 – Schauspielersuche im öffentlichen und persönlichen Bestand; am 12.10.2026 auf Smartphone/Fire TV abgenommen und geschlossen
- #387 – Einstellungen, flache Navigation und Stilkorrektur über #422/#424/#425; am 13.10.2026 mit „Das ist abgenommen.“ bestätigt und abgeschlossen
- #426 – Detailseiten, Episodennavigation, gemeinsamer Datenabgleich und Navigationsnachträge; Stand `6ef4f83` am 13.10.2026 um 20:46 Uhr (Europe/Berlin) ausdrücklich abgenommen und abgeschlossen

## Gezielter aktueller Betriebsauftrag (07.10.2026)

Matthias hat nach der Nachtlauf-Prüfung ausdrücklich Joyn auf 14 Tage EPG und
auf die Waipu-Betriebsstufe priorisiert: dauerhafte Cache-/Checkpoint-Nutzung,
inkrementelle TMDB-Verarbeitung, gleichwertiger Bericht und Überwachung der
tatsächlich veröffentlichten gemeinsamen App-Daten. Dies erweitert den
abgeschlossenen Adapter #280; der vorherige Stand hatte nur rund 31 Stunden
Joyn-Vorschau. Quellenprüfung, Umsetzung und produktive Datenabnahme sind
getrennte Nachweise; Details stehen in [DATA_WORKFLOW_RELIABILITY.md](DATA_WORKFLOW_RELIABILITY.md).
Movie Hub Admin bleibt ein separates Repository; Übersicht und Rücknahme aus #11 sind inzwischen am 12.10.2026 abgenommen.

Dieser Betriebsnachtrag wird unter #271 dokumentiert und ergänzt #280/#315;
es wurde kein neues eigenes Issue dafür angelegt. Technisch sind der
14-Tage-Vollaufbau, Fehlerschutz, differenzierte Berichte und der Restore der
größeren Titeldatei umgesetzt und veröffentlicht. Der finale Code-Deploy
[37603310094](https://github.com/matthias-ennen/movie-hub/actions/runs/37603310094)
und die Rückprüfung aller fünf öffentlichen Endpunkte sind erfolgreich.
Die nachfolgenden Fehlerkorrekturen #411/#412 sind übernommen. Der reguläre
[Nachtlauf vom 12.10.2026](https://github.com/matthias-ennen/movie-hub/actions/runs/38191419867)
bestätigt Fortschreibung, normale Budgets, Checkpoints, vollständigen
TMDB-Verbraucherabschluss und öffentliche Rückprüfung. Er startete allerdings
erst um 03:19 Uhr statt 00:17 Uhr Europe/Berlin (182 Minuten Verzögerung).
Die Datenstrecke ist nachgewiesen; pünktlicher Start bleibt ein Überwachungspunkt.

## Gezielte Korrektur persönlicher Reihen (12.10.2026)

#413 ist über PR #414 technisch geprüft und veröffentlicht: gemeinsame Titelbasis und einheitliche Filtermetadaten für alle fünf persönlichen Smart-Reihentypen, einschließlich Erhalt der Metadaten und Nachpflege älterer Referenzen im bestehenden kanonischen Datenlauf. Keine Änderung der Hauptreihenfolge. Matthias hat am 12.10.2026 den gemeinsamen Abnahmeschritt #413/#415 auf Smartphone/Fire TV ausdrücklich mit „Abgenommen“ bestätigt: Josh Hartnett suchen, „30 Days of Night“ öffnen, persönliche Reihe kontrollieren und flüssige Fire-TV-Bedienung prüfen. #413 ist geschlossen; die technischen Prüfungen aller fünf Filtertypen bleiben im Issue nachgewiesen. Web-Korrektur nach App-Neustart; neue vollständige native Importe benötigen die neue APK.

## Ergänzung Schauspielersuche (12.10.2026)

#415 ergänzt über den übernommenen PR #416 das bestehende Suchfeld um Schauspielernamen. Gemeinsame Besetzungs-IDs mit #413, öffentlicher Suchindex aus vorhandenen Metadaten und lokale Ergänzung persönlicher Titel; keine zusätzlichen Netzwerkabfragen beim Tippen. Technische Tests und Veröffentlichung sind erfolgreich. Die manuelle Smartphone-/Fire-TV-Abnahme wurde am 12.10.2026 im gemeinsamen Schritt mit #413 bestätigt; #415 ist geschlossen. Die Reihenfolge der Hauptstrecke ändert sich nicht. Für die Sucherweiterung reicht ein vollständiger App-Neustart.

## Historischer Umsetzungsverlauf bis 15.10.2026 (nicht mehr aktive Priorisierung)

### Abgeschlossen: #426 einschließlich Navigationsnachtrag

Matthias hat Build `6ef4f83` am 13.10.2026 um 20:46 Uhr (Europe/Berlin)
mit „Ja, ist abgenommen und damit abgeschlossen“ ausdrücklich bestätigt.
Damit sind auch mitscrollende Kopfaktionen, zeilenweise D-Pad-Navigation,
vollständige Scrollgrenzen, stabile Ladepositionen und Favoritenfarben abgenommen.
Für dieses Arbeitspaket bleibt keine Abnahme offen. Basisabnahme und Verlauf
bleiben erhalten; #328/#391 gehören nicht zu diesem Umfang.

1.054 Anwendungstests, Browser-Komponentenprüfung in sechs Bildschirmformaten,
CI, Android-Build und Veröffentlichung sind nachgewiesen.
Abnahme und Nachweise: [Detailpaket](_work/DETAIL_426.md).
**#384 – Auch per E-Mail je Profil** ist produktiv und am 15.10.2026 vollständig abgenommen. Als Nächstes wird **#385** priorisiert.

### 1. #314 – Mitteilungs-Grundpaket und #384 abgeschlossen; #385 folgt

Matthias hat am 12.10.2026 sämtliche vier zuletzt vorgelegten Restpunkte
mit „Ja, das ist alles abgenommen“ bestätigt. #118/#381/#312 sind geschlossen;
#380/#382/#383 und `movie-hub-admin#11` waren bereits abgeschlossen.
Keine offene Geräteabnahme der gelieferten Basis.

**#384 ist abgeschlossen.** Unter **Profile & Konto** stehen Empfängeradresse,
„E-Mail speichern“ und der direkt speichernde optionale Mail-Schalter je Profil.
E-Mails aus persönlichen Inklusiv-, TV-Fund- und TV-Enderinnerungsereignissen
werden über den eigenen, verifizierten Resend-Absender versandt. Vier bestehende
Mailfunktionen, Secrets, Index und privater Minutenjob sind produktiv eingerichtet.
Der Nutzer bestätigte echte Live-Empfänge im Haupt- und Unterprofil,
Bestätigungs- und Abmeldelinks und schließlich am 15.10.2026 die Gesamtabnahme.
Keine alten Testsender-/DNS-/Secret-Einrichtungsanweisungen erneut ausführen.
[Abschluss und Nachweisgrenzen](_work/EMAIL_384.md).

**Nächster Schritt:** #385 als eigenständiges Paket zur Bewertung zusätzlicher
sinnvoller Anlässe priorisieren. #314 bleibt als Erweiterungs-Master offen.
Details: [Tagesabschluss und Analyse](TITLE_NOTIFICATIONS.md#tagesabschluss-12102026).

### 2. #271 – Modulare Quellenplattform danach fortführen

#271 bleibt das übergeordnete Quellenpaket. Die erste praktische Mehrquellenstufe ist belegt: #280 hat Joyn als zweiten unabhängigen Adapter abgeschlossen. Waipu und Joyn können denselben kanonischen Titel beziehungsweise dasselbe lineare Ereignis bedienen, während Providerkennungen, Programm-IDs und PlaybackRoutes getrennt erhalten bleiben.

Nach dem Mitteilungspaket wird der kontrollierte Ausbau um weitere belastbare Quellen wieder aufgenommen. Verbindlich bleiben:
- kanonische Titelidentität `Medientyp + TMDB-ID`;
- neutrales Sender-/Verfügbarkeitsereignis;
- getrennte Quellen- und Provideridentität;
- mehrere getrennte Wiedergabeziele;
- Zeitfenster, Datenalter und Quellenzustand;
- Match-Sicherheit;
- Qualitäts-, Last- und Fehlergates;
- letzter gültiger veröffentlichter Stand bei Adapterfehlern.

### 3. Weitere Adapter

Weitere Quellen werden jeweils als getrennte, kleine Adapterpakete unter #271 bewertet. #336 bleibt als isolierter DVB-I-Diagnosepilot offen; ein Produktivadapter entsteht daraus nur bei belastbarem Zugang und sauberem Datenvertrag. Weitere offizielle Free-TV-/FAST-Quellen werden ebenfalls nur nach technischer und rechtlicher Prüfung eingebunden.

Keine Quelle wird allein wegen technischer Erreichbarkeit produktiv eingebunden.

## Produktziel nach dem Adapterausbau

Die vorhandene Architektur soll nicht grundsätzlich umgebaut werden. Der Schwerpunkt wird stärker auf die verständliche Verfügbarkeit eines Titels gelegt.

Movie Hub soll konsistent sichtbar machen:

- **Im Abo enthalten**
- **Kostenlos**
- **Kostenlos mit Werbung**
- **Rent**
- **Buy**
- **Bald kostenlos im TV**
- **Jetzt live**
- **Eigener Movie-Hub-Link / eigenes Video**

Mehrere Quellen dürfen dieselbe Information bestätigen oder verschiedene Wiedergabewege liefern. Der Nutzer soll schnell erkennen können, ob er einen Titel jetzt kaufen/leihen müsste oder in absehbarer Zeit ohne Einzelkauf sehen kann.

Diese Darstellungs-/Priorisierungsarbeit folgt nach den ersten zusätzlichen Adaptern, damit sie auf einem breiteren realen Datenfundament statt auf Einzelfällen optimiert wird.

## Gesondert offene Betriebs- und Restpakete

- #329 – Waipu-Restklassifizierung der technischen-only Einträge; Wartung, blockiert die aktuelle Hauptstrecke nicht
- #388 – YouTube-Erstanalyse als nächstes Adapterpaket unter #271; #314/#385 sind abgeschlossen
- #386 – eng begrenzte Fire-TV-Nacharbeit zu verbliebenen Navigations-Freezes; eigenes offenes Folgeissue
- #7 – erste Top-100-Stufe veröffentlicht und am 26.09.2026 auf Fire TV abgenommen; Empfehlungen und Automatisierung später
- #328 – Trailer/Teaser-Finish: Sprachwahl und Wiedergabestabilität; späteres UI-/Player-Finish
- #327 – TMDB-Kontosynchronisation; bewusst für später zurückgestellt
- #129 – Deutsch/Englisch-Umschaltung; spätere Release-Konsolidierung

## Release 1.0 – Zielblöcke

Vor einer öffentlichen Version 1.0 sollen mindestens folgende Blöcke abgeschlossen oder ausdrücklich freigegeben sein:

1. **Quellenfundament**
   - #271 erste Plattformstufe
   - #280 Joyn-Pilot – abgeschlossen; dient als Beleg für den zweiten unabhängigen Adapter
   - mindestens weitere belastbare Quellenadapter, sodass Movie Hub nicht funktional von einem einzelnen EPG-/Verfügbarkeitsweg abhängt

2. **Verfügbarkeitsdarstellung**
   - klare Trennung von flatrate/free/ads/rent/buy/TV/live
   - konsistente Darstellung in Poster, Detailseite, TV und Benachrichtigungen
   - keine irreführende Gleichsetzung von Sender, Provider und Wiedergabeweg

3. **Betrieb**
   - #315 – Datenfrische, Wiederanlauf, unabhängige Alarmierung und Cloud-Checkpoints – abgeschlossen
   - Adapterzustand, Datenalter und letzter gültiger Stand nachvollziehbar
   - partielle Datenläufe veröffentlichen keinen schlechteren Stand

4. **Produkt-Finish**
   - offene Geräteabnahmen und Randfälle
   - #328 Trailer-/Teaser-Finish
   - #129 soweit für den öffentlichen Zielmarkt erforderlich
   - Provisorien aus #223 soweit entfernbar zurückbauen

5. **Release-Gate**
   - #112 – Recht, Datenschutz, Attribution, Marken/Logos, Lizenzen, Nutzungsbedingungen und öffentliche Verteilung

## Dauerhaft offen / Wartung

- #8 – Ideen-Sammelstelle
- #223 – temporäre Übergangslösungen und späterer Rückbau
- #308 – langfristige Produktvision; kein aktueller Programmierauftrag

## Aktuelle Reihenfolge

`#271 / abgeschlossener YouTube-V1-Ausbau → #336 XMLTV-Multi-Source-EPG → #838 Curated Adapter + Katalog-/Genrequalität → #391 Prime-Video-Analyse → weitere Quellen nach Go/No-Go → Verfügbarkeitsdarstellung und Produkt-Finish → #112 Release-Gate → 1.0`

#346, #315, #118, #312, #380, #381, #382, #383, #387 und `movie-hub-admin#11` sind abgeschlossen. #426 ist einschließlich aller Nachträge abgenommen und abgeschlossen. #329 bleibt Wartung. Die verbleibende Fire-TV-Nacharbeit ist in #386 separat erfasst; sie öffnet #346 nicht wieder. Die reguläre Datenfortschreibung ist am 12.10.2026 bestätigt; Startverzögerungen bleiben unter Beobachtung. #413/#415 sind durch Matthias abgenommen und geschlossen. Die aktuelle geplante Hauptstrecke unter #271 verläuft nach dem YouTube-V1-Ausbau über #336 (XMLTV), **#838 (Curated Adapter/Katalogqualität)** und erst danach #391 (Prime Video); #314/#385 sind abgeschlossen.
