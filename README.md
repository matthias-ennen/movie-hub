# Movie Hub

Movie Hub ist eine persönliche, TV-optimierte Filmzentrale für Fire TV, Android-Smartphones und Tablets. Die Anwendung bündelt Filme und Serien aus Streaming-Diensten sowie linearem Fernsehen über Waipu und Joyn in einer gemeinsamen Oberfläche und verbindet Streaming-Verfügbarkeit mit persönlichen Bewertungen, Listen, eigenen Medien und TMDB-Daten.

**Aktueller Betrieb (30.11.2026):** `MovieHub Test Data Pipeline` in GitHub Actions, manuell; automatischer Datenzeittrigger und dessen täglicher GitHub-Zeitplan-Watchdog pausiert. Während AP 00 ist der Full-Modus weiterhin ein ausdrücklich ausgelöster produktiver Referenzlauf mit bestehendem Firebase-Publish-Gate, noch keine isolierte Testumgebung. Die künftige Trennung von Test- und Produktivdaten ist Teil der Google-Cloud-Migration. Aktueller Arbeitsstand: [#922](https://github.com/matthias-ennen/movie-hub/issues/922).

## Verbindlicher aktueller Fahrplan – 30.11.2026

1. **Aktiv: [#922 – AP 00 Ist-Zustand stabilisieren](https://github.com/matthias-ennen/movie-hub/issues/922).** Wiederanlauf nach längeren Pausen, kontrollierter Neuaufbau, vollständiger GitHub-Referenzlauf, dokumentierte Nutzer-Zwischenabnahme.
2. **Danach: [#923 – AP 01 Google Cloud Production Pipeline](https://github.com/matthias-ennen/movie-hub/issues/923).** Gemeinsame versionierte Logik, isolierte manuelle GitHub-Testpipeline, eigenständige Cloud-Produktion und abgesicherte GitHub-Steuerung, Cloud-Referenzlauf und Nutzerabnahme.
3. **Danach erst [#885](https://github.com/matthias-ennen/movie-hub/issues/885)** am dokumentierten fachlichen Wiedereinstieg fortsetzen, dann #889, restliche #838 Phase A, #858 Phase B, #838 Phase C, #391. Alle bleiben offen; keine fachliche Abnahme durch Infrastrukturarbeit.

Rahmenissues #271 und #838 sind aktualisiert. GitHub-Datenzeittrigger und Zeitplan-Watchdog bleiben pausiert. Full-Modus bis Migration weiterhin ausdrücklich ausgelöster produktiver Referenzlauf, noch keine isolierte Testumgebung. Keine Änderung der App-Zugänge oder Repository-Sichtbarkeit. Historische Abschnitte und Prioritäten unten sind nicht aktuell; führende operative Dokumentation jeweils im aktiven Issue #922 bzw. später #923.

---

## Historischer Arbeitsstand – 16. November 2026


**Neuer Chat / verbindlicher Wiedereinstieg:** [#838 – Curated/Custom Adapter, aktueller Issue-Kopf](https://github.com/matthias-ennen/movie-hub/issues/838). Dieser ist die führende laufende Übergabe; ältere Übergabedokumente sind historische Referenzen.

- [#336 XMLTV-Pilot](https://github.com/matthias-ennen/movie-hub/issues/336) abgeschlossen; produktive Sechs-Sender-Referenz im [Nightly #38](https://github.com/matthias-ennen/movie-hub/actions/runs/43793611859) grün. Am 16.11. technisch auf 18 Sender und gleichberechtigteren gemeinsamen TMDB-Responsecache erweitert; echte Produktionszahlen nach Ausbau stehen noch aus.
- Player-Zwischenpakete [#877](https://github.com/matthias-ennen/movie-hub/issues/877), [#879](https://github.com/matthias-ennen/movie-hub/issues/879), [#881](https://github.com/matthias-ennen/movie-hub/issues/881) vollständig vom Nutzer abgenommen und geschlossen. Main CI #2472, Android APK #2396 und Firebase #1430 erfolgreich.
- **Nächster Schritt:** regulären Full-Nightly am 17.11. (00:10 Europe/Berlin geplant; Actions-Verzögerungen möglich) abschließen lassen und den echten Bericht/Hosting-Readback einschließlich 18-Sender-Ausbau, Match-/Cache-/API-Daten, Laufzeit und Quellenausfällen analysieren. Kein zusätzlicher manueller Full-Run ohne Anlass.
- **Reihenfolge danach:** #838 Phase A (Quellenunabhängigkeit, Resilienz, XMLTV-Ausbau, produktive Abnahme) → [#858](https://github.com/matthias-ennen/movie-hub/issues/858) Phase B (YouTube-Effizienz) → #838 Phase C (Curated/Custom: Genre/Discover/JSON-Listen) → [#391 Prime Video](https://github.com/matthias-ennen/movie-hub/issues/391).

> Die Abschnitte ab „## Status“ und die ältere [Adapter-/Nachtlauf-Übergabe vom 28.10.2026](docs/ADAPTER_NIGHTLY_HANDOFF_2026-10-28.md) dokumentieren historische Entwicklungsstände. Der aktuelle Issue-Kopf #838 hat für die Fortsetzung Vorrang.

## Zielbild

- Streaming-artige Oberfläche mit großen Postern und Backdrops
- Persönliche Listen und ein eigenes Filmgedächtnis
- Kompakte Provider-Symbole direkt auf den Filmkarten
- Automatische Anbieterbuttons mit bestmöglichem App-/Suchstart
- Deutsche Filmdaten, Poster, Bewertungen, Genres und Besetzung über TMDB
- Persönlicher TMDB-Katalog aus Favoriten und Watchlist
- Eigene Links sowie HTTP(S)- und SMB-/FRITZ!NAS-Videos
- Fire-TV-Fernbedienungsnavigation mit Fokussteuerung
- Web-App als zentrale Oberfläche; Android-/Fire-TV-APK als nativer Wrapper und Gerätebrücke

## Zielarchitektur

1. **Web-App:** React + Vite, TV-first und fernbedienbar
2. **Hosting:** Firebase Hosting
3. **Backend:** Cloud Firestore + Firebase Authentication
4. **Filmdaten:** TMDB
5. **Automatisierung:** CI/CD und regelmäßige Datenjobs
6. **Android / Fire TV:** schlanke native App mit WebView, sicherer Geräteablage, Player und Intent-/Deep-Link-Layer
7. **Provider:** automatische Drittanbieter sowie Movie Hub als virtueller Anbieter für persönliche Links und Videos

Details:
- [Architektur](docs/ARCHITECTURE.md)
- [Datenmodell](docs/DATA_MODEL.md)
- [Roadmap](docs/ROADMAP.md)
- [Abnahme 09.09.2026](docs/ACCEPTANCE_2026-09-09.md)

## Entwicklungsphasen

- **Phase 0:** Firebase-, Security-, Hosting- und Projektfundament
- **Phase 1:** TV-optimierte Streaming-Oberfläche
- **Phase 2:** TMDB-Filmdaten und persönliches Filmgedächtnis
- **Phase 3:** Android-/Fire-TV-APK
- **Phase 4:** Deep Links und Provider-Auswahl
- **Phase 5:** Dynamische Verfügbarkeit, persönliche Kataloge und eigene Medien
- **Phase 6:** Personalisierung, Toplisten und Automatisierung/KI

## Infrastrukturstand

- GitHub: `matthias-ennen/movie-hub`
- Firebase-Projekt: `movie-hub`
- Firebase Project ID: `movie-hub-62459`
- Firebase Web-App: `movie-hub-web`
- Firestore: Standard Edition, `europe-west3` (Frankfurt)
- Firebase Authentication: E-Mail/Passwort
- Firebase Hosting: `https://movie-hub-62459.web.app`
- Android-/Fire-TV-App: signierte, R8-minifizierte GitHub-Actions-APK mit fortlaufendem `versionCode`
- aktueller Release-Build: rund **2,51 MiB**
- Web-Bundle: stabile Vendor-Chunks für React, Firebase und TanStack; TV und sekundäre Ansichten werden bedarfsgerecht lazy geladen

## Status

Projektstart: 31. August 2026

Stand: **16. Oktober 2026**

**Aktuelles Arbeitspaket: [#271 – Quellenplattform](https://github.com/matthias-ennen/movie-hub/issues/271), zunächst [#388 – YouTube-Adapter](https://github.com/matthias-ennen/movie-hub/issues/388).** Das Gesamtpaket Mitteilungen (#314 und #385) wurde auf ausdrücklichen Wunsch als abgeschlossen dokumentiert; Erweiterungen folgen erst später auf neue Freigabe. #380–#384 sind abgeschlossen und abgenommen.

**Verbindlicher Plan und erste Analyse:** [Adapterprogramm](docs/ADAPTER_PROGRAM.md) · [Roadmap](docs/ROADMAP.md) · [Issue-Plan](docs/ISSUE_PLAN.md).

**Reihenfolge:** YouTube-Analyse und nichtproduktiver Pilot → DVB-I-Zugang/EPG → Prime-Video-GTI-/ID-Analyse → gegebenenfalls weitere Quellen → Verfügbarkeitsdarstellung und Release-Gates. Noch **kein** Produktivadapter freigegeben.

Die kanonische Titelbasis aus #256 sowie die Waipu-Pakete #4, #259 und #260 sind technisch umgesetzt und auf den vorgesehenen Geräten abgenommen. TMDB bleibt die kanonische Quelle für öffentliche Film- und Serienmetadaten; externe Quellen ergänzen Verfügbarkeiten, Senderereignisse und Wiedergabeziele.

[#280 – Joyn-Adapter](https://github.com/matthias-ennen/movie-hub/issues/280) ist abgeschlossen. Joyn und Waipu liefern ihre Ausstrahlungen in denselben neutralen Quellen-/TV-Vertrag. Derselbe kanonische Titel kann dadurch mehrere getrennte Providerwege tragen, ohne als doppelter Movie-Hub-Titel zu erscheinen. Wiedergabeziele bleiben providerbezogen als PlaybackRoutes erhalten.

Der gezielt vorgezogene Betriebsnachtrag vom 07.10.2026 unter #271 erweitert
Joyn auf den geprüften 14-Tage-Import, dauerhafte Checkpoints, Quellenfehlerschutz
und den gemeinsamen Nachtlaufbericht. Er wurde ohne neues eigenes Issue als
Ergänzung zu #280/#315 bearbeitet. Der reguläre [Nachtlauf vom 12.10.2026](https://github.com/matthias-ennen/movie-hub/actions/runs/38191419867)
bestätigt die tägliche Fortschreibung mit normalen Budgets, privaten Checkpoints,
vollständigem TMDB-Verbraucherabschluss und geprüfter Veröffentlichung.
Der Start war 182 Minuten verspätet; die Pünktlichkeit ist damit nicht bestätigt.
Nachweise und verbleibende Betriebshinweise: [Nachtlauf-Dokumentation](docs/DATA_WORKFLOW_RELIABILITY.md).
Die Produkt-Hauptstrecke ist seit 16.10.2026 #271, zuerst YouTube #388; Movie Hub Admin wird separat behandelt.

Der interaktive TV-Pfad liest vorbereitete Runtime-Artefakte statt vollständige Providerkataloge in die Oberfläche zu ziehen. Der TV-Hero kommt aus einem kleinen 14-Tage-Snapshot; Tagesdaten werden erst nach Hero-Bereitschaft geladen. Veraltete Tagesrequests werden abgebrochen und der Tagescache ist begrenzt. Seit #346 liegt die komplette TV-Runtime zusätzlich in einem lazy geladenen Feature und wird beim TV-Intent nur vorgewärmt.

[#346 – Fundamenthärtung und Performance](https://github.com/matthias-ennen/movie-hub/issues/346) ist abgeschlossen und von Matthias auf Smartphone und Fire TV abgenommen. Umgesetzt sind zentrale Produktverträge, Page-/Row-Logik, atomare Detailbeladung, TV Hero-first, progressive Poster-/Bildlogik, React-/State-Härtung, native Android-/Fire-TV-Härtung, Dependency-/CI-Bereinigung sowie Hosting-/Cache-/Bundle-Optimierung.

Der Vite-Hauptchunk wurde im Verlauf von #346 auf **210,46 kB minifiziert / 63,72 kB gzip** reduziert. Der signierte R8-Release liegt bei rund **2,51 MiB**. Das verbleibende leichte Fire-TV-Ruckeln ist kein Blocker des abgeschlossenen Pakets und kann später als eigenes Performance-Folgepaket untersucht werden. [#315 – Nachtlauf/Betriebszuverlässigkeit](https://github.com/matthias-ennen/movie-hub/issues/315) ist ebenfalls abgeschlossen; der reguläre Datenlauf nutzt geprüfte private Cloud-Checkpoints und ein unabhängiger Meldeweg überwacht Datenfrische und ausgebliebene Zeittrigger.

Für Home, Filme, Serien, TV und Meine Inhalte gelten gemeinsame Seiten-, Hero-, Fokus-, Row- und Ladeverträge. Top 10 wird relativ zu den tatsächlich sichtbaren Reihen eingesetzt, „Als gesehen markiert“ behält sein Fachlimit von bis zu 100 Titeln, Prime Time ist zentral auf 20:15 Uhr Europe/Berlin festgelegt und Anbieter werden zentral in der Reihenfolge Movie Hub → Waipu → Joyn → übrige Provider alphabetisch präsentiert.

Die aktuelle Hauptreihenfolge lautet:

`#314/#385 abgeschlossen → #271/#388 YouTube → #336 DVB-I → #391 Prime Video → weitere Quellen nach Freigabe → Verfügbarkeitsdarstellung/Produkt-Finish → #112 Release-Gate → 1.0`

**Mitteilungen: abgeschlossen seit 16.10.2026.** Das Grundpaket #118/#312/#380–#383 und der E-Mail-Kanal #384 sind nach Geräte-/Funktionsabnahmen geschlossen. Das übergeordnete #314 und die konzeptionelle Bewertung #385 wurden mit Nutzerentscheidung am 16.10. geschlossen; nicht umgesetzte neue Meldungsanlässe bleiben für ein späteres separates Paket vorgemerkt. Technische TV-/Anbieter-Fixes in #385 wurden veröffentlicht; daraus wird keine neue, unbestätigte visuelle Geräteabnahme abgeleitet. [Dokumentation](docs/TITLE_NOTIFICATIONS.md) · [Mail-Abschluss](docs/_work/EMAIL_384.md) · [Adapterprogramm](docs/ADAPTER_PROGRAM.md).

**Abgenommen und abgeschlossen: #387.** Matthias hat den über #422/#424/#425 veröffentlichten Einstellungen-Stand am 13.10.2026 mit „Das ist abgenommen.“ bestätigt. Elf Direktwege in drei Gruppenkacheln, kompakte Überschriften/Breadcrumbs sowie gemeinsame Anbieter-/Senderregeln sind geliefert. Umsetzung, technische Nachweise und Abschluss: [Einstellungen](docs/SETTINGS.md).

**Abgenommen und abgeschlossen: [#426 – Detailseite aufräumen und verbessern](https://github.com/matthias-ennen/movie-hub/issues/426).** Matthias hat den veröffentlichten Stand `6ef4f83` einschließlich aller Navigations- und Darstellungskorrekturen am 13.10.2026 um 20:46 Uhr (Europe/Berlin) ausdrücklich abgenommen und abgeschlossen. Geliefert sind Stift/Glocke/Schließen, Notiz und Gesehen-Datum im Bearbeitungsmenü, gemeinsame Kacheln und Dialog-/Fokusregeln, transparent mitscrollende Aktionen sowie die einheitliche Staffel-/Folgenauswahl mit bebilderter Übersicht. Umfang, Prüfungen und Abnahme: [Detailpaket](docs/_work/DETAIL_426.md).

Die Staffel-/Folgenkachel erscheint bei nutzbarem Episodenbestand. Unklare Folgen
bleiben ohne Vorauswahl und ohne erklärende Hinweise; die manuelle Navigation
bleibt erhalten. Unter „Wo anschauen?“ stehen nur Datum, Uhrzeit und Sender.
Staffel, Folge und Folgentitel werden ausschließlich in der Auswahlkachel geführt.
Joyn-/Waipu-Daten werden im gemeinsamen Import-/Nachtlauf abgeglichen, einschließlich
verifizierter TMDB-Sprachaliase und erhaltener Nummernkonflikte. Der Client lädt
die kompakte Staffelverfügbarkeit einmal je Sitzung und Episodenlisten bei Bedarf;
zusätzliche Anbieter-/TMDB-Abfragen in der App entfallen.

Am 13.10.2026 um 19:36 Uhr hat Matthias einen begrenzten Navigationsnachtrag
freigegeben: Kopfaktionen scrollen mit der Überschrift, D-Pad hoch/runter folgt
jeder Bedienzeile, die letzte Bewertung zeigt den vollständigen unteren Abstand.
Die um 20:21 Uhr freigegebene Ergänzung korrigiert die Buttonposition beim Laden,
die vollständigen Scrollgrenzen im Bearbeitungsmenü und das neutrale weiße/aktive
rote Favoritenherz. Gemeinsame Komponenten in sechs Browserformaten geprüft.
Mit der ausdrücklichen Abnahme um 20:46 Uhr ist auch dieser Nachtrag abgeschlossen.
Für #426 bleibt keine Abnahme offen. #384 ist seit dem 15.10.2026 vollständig abgenommen und geschlossen; die verlinkte Übergabe enthält den historischen Verlauf.

Die vorgezogenen Korrekturen [#413 – persönliche Smart-Reihen](https://github.com/matthias-ennen/movie-hub/issues/413) und [#415 – Schauspielersuche](https://github.com/matthias-ennen/movie-hub/issues/415) sind über PR #414/#416 veröffentlicht. Beide nutzen vorhandene gemeinsame Titelmetadaten; es gibt keine zusätzlichen Abfragen beim Tippen oder je Posterreihe. Technische Prüfungen sind erfolgreich; Matthias hat beide Pakete am 12.10.2026 auf Smartphone und Fire TV ausdrücklich abgenommen. #413 und #415 sind geschlossen. Web-Suche und Reihen werden nach vollständigem App-Neustart geladen; neue native Importe mit vollständigen Besetzungsfacetten benötigen die neue APK. #329 bleibt Wartung; für öffentliche Verteilung gilt weiterhin #112.

Vor jedem Umsetzungspaket werden offene Produktfragen mit Matthias einzeln geklärt und anschließend im betreffenden Issue verbindlich dokumentiert.
