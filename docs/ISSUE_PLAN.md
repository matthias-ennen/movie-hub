# Movie Hub – Issue-Plan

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

## Historische Arbeitsliste / Übergabe vom 28.10.2026

**Operativ:** Waipu, Joyn und YouTube sind als technische V1-Adapter umgesetzt. `MovieHub Nightly Pipeline`: **00:10 Europe/Berlin**, gefolgt von einziger ChatGPT-Auswertung um **06:00**. [CI #40775805198](https://github.com/matthias-ennen/movie-hub/actions/runs/40775805198), [Android #40775805275](https://github.com/matthias-ennen/movie-hub/actions/runs/40775805275), [Push-Firebase #40775805203](https://github.com/matthias-ennen/movie-hub/actions/runs/40775805203) **success** – erster echter geplanter Lauf des neuen Gesamtwegs noch nicht belegt.

1. **[#388 YouTube](https://github.com/matthias-ennen/movie-hub/issues/388):** Code fertig; offen nur echte Nightly-Live-Abnahme (2–3 Läufe), daraus abgeleitete Matcher-Verbesserungen und ausdrückliches finales Nutzer-Okay. Automatische eindeutige Best-Effort-Film-ID-Deep-Links am YouTube-Badge seit [PR #693](https://github.com/matthias-ennen/movie-hub/pull/693); keine extra Rent-/Buy-Freigabe. Nicht vorher schließen.
2. **[#271 Quellenplattform](https://github.com/matthias-ennen/movie-hub/issues/271):** Rahmenpaket offen. Die laufende YouTube-Beobachtung **blockiert nicht mehr** die Planung des nächsten isolierten Quellenpiloten.
3. **[#336 DVB-I](https://github.com/matthias-ennen/movie-hub/issues/336):** nächster **parallel startbarer** G0-Pilot – offizieller deutscher Zugriff, Service List, EPG, Playback-Signalisierung und Go/No-Go; kein ungeprüfter Produktionsadapter. Danach [#391 Prime Video](https://github.com/matthias-ennen/movie-hub/issues/391).
4. **Verbesserungs-/Fehlerbacklog:** [#329 Waipu](https://github.com/matthias-ennen/movie-hub/issues/329) und [#481 Joyn](https://github.com/matthias-ennen/movie-hub/issues/481) bleiben bewusst offen, weitere Matcher-Tuningarbeiten nur anhand gemessener Fallgruppen. [#112 Compliance](https://github.com/matthias-ennen/movie-hub/issues/112) unabhängig.
5. **PR-Hygiene:** Alt-PRs [#521](https://github.com/matthias-ennen/movie-hub/pull/521) und [#578](https://github.com/matthias-ennen/movie-hub/pull/578) begründet geschlossen, **nicht gemergt**. Aktuelle YouTube-PRs #690–#693 sind gemergt. Offene Issues haben aktuell **keine zugeordneten GitHub-Milestones**; die vollständige eigenständige Milestone-Liste ist über den verbundenen Zugriff nicht lesbar – keine frei erfundenen Statusänderungen.

**Morgen im neuen Chat als Erstes:** [Aktuelle Adapter- und Nightly-Übergabe](ADAPTER_NIGHTLY_HANDOFF_2026-10-28.md) und echte neueste GitHub-Runs lesen. **Die Priorisierung vom 16.10. weiter unten ist nur historische Einordnung.**

## Arbeitsprinzip

Die aktive Planung enthält nur noch echte Arbeitspakete. Historische Bestandsaufnahmen werden nach Überführung ihrer Restpunkte geschlossen. Große Sammelissues werden vermieden, wenn ein klarer technischer Rest als kleineres Paket separat geführt werden kann.

## Verbindliche Priorisierung ab 16.10.2026

- **Abgeschlossen:** Gesamtpaket Mitteilungen #314 einschließlich Bewertungsissue #385 auf ausdrücklichen Wunsch von Matthias geschlossen. #380–#384 sind zuvor abgenommen und geschlossen. Neue Meldungstypen sind für später vertagt; keine erneute Abnahme der bestehenden Funktion.
- **Separat dokumentierter Fehler, nicht priorisiert:** [#482 – Android App Links für E-Mail-Erinnerungen](https://github.com/matthias-ennen/movie-hub/issues/482). Aktuelle Mail-Hauptlinks öffnen bisher die Web-Startseite statt zuverlässig die installierte MovieHub-App beziehungsweise die passende Film-/Seriendetailseite. Soll: verifizierte App Links mit sicherem Web-Fallback und titelspezifischer Navigation. Nur Analyse/Issue, keine Umsetzung oder Wiedereröffnung von #384/#314.
- **Spätere Personalisierungs-Idee, nicht priorisiert:** [#483 – Ähnliche Filme entdecken](https://github.com/matthias-ennen/movie-hub/issues/483) konkretisiert das weiterhin offene Empfehlungs-Master-Issue [#7](https://github.com/matthias-ennen/movie-hub/issues/7): Absprung aus Film-Detailseiten in eine Suchansicht ähnlicher Titel und täglich wechselnde profilbezogene Posterreihe auf Home/Filme/Serien (Favoriten, Bewertungen, Watchlist, gesehen). Nur Produktwunsch und Analyse-/Abnahmerahmen; kein neuer Code, kein Deploy, keine Verschiebung der YouTube-/Quellenpriorität.
- **Saisonale Designs/Filmwelten, nicht priorisiert:** [#484 – Theme-Audit, saisonale Overlays und kuratierte Posterreihen](https://github.com/matthias-ennen/movie-hub/issues/484). Die fünf bestehenden Presets sollen zuerst auf vollständige Token-/Layout-Abdeckung geprüft werden; später optionaler profilbezogener Saisonmodus für Halloween, Advent/Xmas, Ostern und Pfingsten mit Kalender, grafischen Akzenten und faktenbasierten saisonalen Film-/Serienreihen. Grunddesign-Automatik bleibt erhalten. Nur Konzept und späteres Prüf-/Abnahmepaket, keine Implementierung; aktive Hauptstrecke bleibt #271/#388.
- **Neue Hauptstrecke:** #271 Quellenplattform / [Adapterprogramm](ADAPTER_PROGRAM.md). Zuerst #388 **YouTube**, danach #336 **DVB-I**, danach #391 **Prime Video**. Weitere offizielle Quellen nur nach gesonderter Priorisierung.
- **Aktuelle Phase:** zulässige technische Quellen, API-/Rechtebedingungen, Datenqualität, konservatives TMDB-Matching, gemeinsame SourceEnvelope-/PlaybackRoute-Integration und reale Geräteziele analysieren. Pro Quelle klein begrenzter nichtproduktiver Datenpilot mit Bericht und Go/No-Go.
- **Klare Grenze:** Diese Planungsrunde gibt **keinen** produktiven Adapter, Codeumbau, Live-Import oder neue Secrets frei. G0/G1-Analyse vor Entscheidung; danach getrennte technische Tests, CI/Deploy und manuelle Geräteabnahme.
- **Danach:** Kosten-/Verfügbarkeitsdarstellung, Produktfinish, Compliance #112, Release 1.0. #386 und #458 bleiben eigenständige spätere/parallel planbare Pakete.

## Frühere Priorisierung bis 15.10.2026 (historische Einordnung)

## Bereinigter Status

Am 26.09.2026 wurden folgende Planungsaltlasten bereinigt:

- #225 nach bestätigter Fire-TV-Abnahme geschlossen
- #254 und #255 geschlossen; verbliebene Trailer-/Teaser-Themen nach #328 verschoben
- #260 nach vollständiger Abnahme der produktiven 228-Sender-Stufe geschlossen
- #329 für die verbleibende Waipu-Restklassifizierung angelegt
- Fire-TV-Abnahme für #312/#118 dokumentiert
- Fire-TV-Abnahme der ersten Top-100-Stufe aus #7 dokumentiert

Am 12.10.2026 zusätzlich abgeschlossen:

- #118/#381/#312 – alle vier Restpunkte mit „Ja, das ist alles abgenommen“ bestätigt; keine offene Geräteabnahme der Mitteilungs-Grundstrecke.

- #383 – aktive Beobachtungen unter Einstellungen → Mitteilungen, einschließlich Profilwechsel und geräteübergreifendem Ausschalten.
- `movie-hub-admin#11` – Übersicht mit Status/Gültigkeit, Abbrechen und kontrollierte Rücknahme; ausdrücklich mit „Ja, das nehme ich so ab. Das ist fertig.“ bestätigt.

- #382 – TV-Erinnerungskette für Film und ganze Serie; die fünf offenen Prüfpunkte ausdrücklich mit „1 bis 5 abgenommen“ bestätigt, Zeitverhalten und automatischer Abschluss zuvor bestätigt.
- #413 – persönliche Smart-Reihen aus dem vollständigen zusammengeführten Bestand; PR #414 veröffentlicht, Geräteabnahme bestätigt.
- #415 – Schauspielersuche; PR #416 veröffentlicht, Geräteabnahme bestätigt.

Matthias bestätigte den gemeinsamen Josh-Hartnett-/„30 Days of Night“-Abnahmeschritt auf Smartphone und Fire TV ausdrücklich mit „Abgenommen“. Beide Issues sind geschlossen; die Hauptstrecke #314 bleibt unverändert.

Am 13.10.2026 zusätzlich abgeschlossen:

- #387 – Einstellungen, Navigation und Stilkorrektur über #422/#424/#425;
  Matthias bestätigt den vorgelegten Stand mit „Das ist abgenommen.“.
  Technische Nachweise und Abschluss: [SETTINGS.md](SETTINGS.md).
- #426 – Detailseite einschließlich aller freigegebenen Nachbesserungen;
  Stand `6ef4f83` um 20:46 Uhr (Europe/Berlin) einschließlich Navigationsnachtrag
  ausdrücklich abgenommen und abgeschlossen; Basisabnahme um 19:05 Uhr bleibt im Verlauf.
  Nachweise und Abnahme: [DETAIL_426.md](_work/DETAIL_426.md).

## Historische Priorisierung (durch Beschluss 16.10.2026 ersetzt)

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
Aktuelles Paket ist **#384 – Auch per E-Mail je Profil**; erster echter Mail-Empfang bestätigt.

### 1. #314 – Mitteilungs-Erweiterungen

Das Grundpaket #118/#312/#380/#381/#382/#383 einschließlich
`movie-hub-admin#11` ist vollständig abgenommen und abgeschlossen.

1. **#384:** implementiert und im begrenzten Resend-Test. Erste TV-Mail empfangen,
   Gestaltung positiv bestätigt. Die zweite TV-Mail, Inklusivmail, Abmeldung,
   weitere Profiladressen und Gesamtfreigabe stehen aus. Domain registriert;
   Resend/DNS und dauerhaften Absender als Nächstes einrichten. Kein erneutes
   Infrastruktur-Bootstrap. [Übergabe für den nächsten Chat](_work/EMAIL_384.md).
2. **#385:** weitere Anlässe anschließend einzeln priorisieren.

Abgeschlossenes Grundpaket: [TITLE_NOTIFICATIONS.md](TITLE_NOTIFICATIONS.md#tagesabschluss-12102026).
Aktuelle Mail-Fortsetzung: [EMAIL_384.md](_work/EMAIL_384.md).

### 2. Betriebsnachtrag Waipu/Joyn vom 07.10.2026

Auf ausdrücklichen Auftrag von Matthias vorgezogen; unter #271 als Ergänzung
zu den abgeschlossenen #280/#315 dokumentiert, ohne neues eigenes Issue.

- Joyn-Vollaufbau über 14 Tage und 56 Fenster erfolgreich veröffentlicht;
- dauerhafte Checkpoints und inkrementeller TMDB-Pfad;
- gespeicherter Fehlerschutz, differenzierter Bericht und fünf öffentliche Prüfpunkte;
- Restore des größeren vollständigen Joyn-Titelbestands korrigiert;
- 837 Unit-Tests, 17 Firestore-Regeltests, CI, APK und finaler Code-Deploy erfolgreich.

**Aktualisierung 12.10.2026:** Nach #411/#412 bestätigt der reguläre
[Nachtlauf 38191419867](https://github.com/matthias-ennen/movie-hub/actions/runs/38191419867)
normale Budgets, gesicherte Checkpoints, vollständigen TMDB-Verbraucherabschluss
und frische gemeinsame öffentliche Daten. Start 03:19 statt 00:17 Uhr Europe/Berlin:
182 Minuten Verzögerung, deshalb kein Nachweis pünktlicher Ausführung.
Nachweise: [DATA_WORKFLOW_RELIABILITY.md](DATA_WORKFLOW_RELIABILITY.md).
Dieser Betriebspunkt ersetzt die Produkt-Hauptstrecke #314 nicht.

### 3. #271 – Quellenplattform und weitere Adapter danach

Die erste gemeinsame Waipu-/Joyn-Stufe ist belegt; #280 ist abgeschlossen.
Weitere Quellen bleiben getrennte Recherche-/Pilotpakete, unter anderem:

- #336 – DVB-I-Pilot;
- #388 – YouTube-Playlist-/Publisher-Quellen;
- #391 – Prime-Video-GTI-Links und möglicher Adapter;
- weitere offizielle Free-TV-/FAST-Quellen nach Zugangs- und Datenvertragsprüfung.

Die Anlage eines Quellenissues priorisiert es nicht automatisch vor #314.

### 4. Verfügbarkeitsdarstellung als Produktkern

Nach den ersten zusätzlichen Adaptern ein eigenes Paket bilden für die konsistente Darstellung und Priorisierung von:

- flatrate
- free
- ads
- rent
- buy
- kommende TV-Ausstrahlung
- laufende TV-Ausstrahlung
- eigener Movie-Hub-Inhalt

Ziel: Ein Nutzer erkennt unmittelbar, ob ein Titel ohne Einzelkauf verfügbar ist oder bald kostenlos im TV läuft.

## Parallel / nicht blockierend

- #329 – Waipu-Restklassifizierung
- #386 – verbleibende Fire-TV-Navigations-Freezes; eigenes Folgepaket nach #346
- #7 – Empfehlungen/Automatisierung; Top-100-Stufe bereits abgenommen
- #328 – Trailer/Teaser-Finish
- #327 – TMDB-Kontosynchronisation, später
- #129 – Deutsch/Englisch, später
- #223 – Provisorien/Rückbau
- #8 – Ideensammlung
- #308 – Zukunftsvision

## Release 1.0

Vor öffentlicher Veröffentlichung:

- ausreichend breites und ausfallsicheres Quellenfundament
- klare Verfügbarkeitsdarstellung
- stabile Nachtläufe und Adapterzustände
- Geräteabnahmen auf Smartphone, Tablet und Fire TV
- wesentliche Provisorien bereinigt
- #112 Compliance vollständig bearbeitet bzw. extern freigegeben, wo erforderlich

## Aktuelle Abhängigkeitskette – 16.10.2026

`#314/#385 abgeschlossen → #271/#388 YouTube → #336 DVB-I → #391 Prime Video → weitere Quellen nach Prüfung → Verfügbarkeitsdarstellung/Produkt-Finish → #112 → 1.0`

#280, #315, #346, #118, #312, #380, #381, #382, #383, #387 und `movie-hub-admin#11` sind abgeschlossen. #426 ist einschließlich aller Nachträge abgenommen und abgeschlossen. Die reguläre Datenfortschreibung
ist bestätigt; Startverzögerungen bleiben unter Beobachtung. #329 bleibt Wartung. Movie Hub Admin bleibt ein getrenntes Repository;
die bereits abgenommene Rücknahme wird nicht erneut als zukünftige Arbeit geführt.
