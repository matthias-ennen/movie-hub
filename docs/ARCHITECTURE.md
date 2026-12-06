# Movie Hub – Architektur

Stand: 31. Oktober 2026; verbindlicher Infrastruktur-Nachtrag 06. Dezember 2026.

## Aktuelles Zielbild der Datenpipeline

Siehe [gemeinsame Datenpipeline und Cloud-Zielarchitektur](PIPELINE_ARCHITECTURE.md). Gemeinsamer plattformneutraler Runner, unabhängige Adapter, kanonischer Datenkern, persistenter Wiederanlauf, getrennte Validierung/Publikation und Readback. GitHub CI/CD und Test, Cloud Run Jobs produktiv nach AP 01. Bestehende App, Auth, persönliche Daten und fachliche Datenverträge bleiben. Ältere Angaben zur GitHub-Ausführung beschreiben den bisherigen Betrieb, nicht das Cloud-Zielbild.

## Ziel

Movie Hub ist eine persönliche, TV-optimierte Filmzentrale für mehrere Streaming-Dienste. Die Anwendung soll auf Fire TV laufen, Filme plattformübergreifend darstellen, persönliche Bewertungen und Listen speichern und Filme nach Möglichkeit direkt in der passenden Streaming-App öffnen.

## Systemübersicht

### GitHub
- Quellcode und Versionsverwaltung
- Issues, Roadmap und Projektdokumentation
- CI/CD-Workflows
- keine geheimen Schlüssel im Repository

### Firebase Hosting
- Hosting der zentralen Movie-Hub-Web-App
- dieselbe Web-App wird im Browser und innerhalb der Fire-TV-APK verwendet
- Deployments aus `main` liefern UI- und Katalogänderungen ohne APK-Neuinstallation aus

### Firebase Authentication
- zentrale Benutzeridentität für persönliche Daten
- Start mit E-Mail/Passwort
- später optional komfortablere Geräte-Kopplung für Fire TV

### Cloud Firestore
- persönliche Bewertungen
- gesehen / ungesehen
- Favoriten
- Watchlist / später ansehen
- persönliche Notizen
- persönliche Listen und daraus abgeleitete Empfehlungen
- kontoweit gemeinsame eigene Links und Videos je Titel
- Zugriff ausschließlich über definierte Security Rules

### TMDB
- stabile Filmreferenz über TMDB-ID
- deutsche Titel und Beschreibungen
- Poster und Backdrops
- Laufzeit, Genres, Bewertungen und Besetzung
- Watch-Provider-Daten soweit technisch und lizenzrechtlich geeignet

### Provider-Layer
Unterstützte Zielanbieter umfassen unter anderem:
- Netflix
- Prime Video
- Disney+
- YouTube
- waipu.tv / lineares Fernsehen
- Joyn / lineares Fernsehen

VOD-/Watch-Provider aus TMDB und zeitabhängige Live-TV-Provider sind fachlich getrennt. TMDB bestimmt die öffentliche Titelidentität und die regulären Watch-Provider-Daten. Waipu, Joyn und spätere Quellen ergänzen dagegen Senderereignisse, zeitliche Verfügbarkeit und konkrete Wiedergabewege.

Zusätzlich erscheint **Movie Hub** an erster Stelle der kontoweiten Anbieterauswahl. Dieser interne virtuelle Anbieter wird nicht von TMDB erzeugt: Seine Katalogmitgliedschaft entsteht automatisch aus den kontoweiten eigenen Links und Videos. Das Ausschalten blendet Movie-Hub-Reihen, -Badges und den Wiedergabebutton aus, löscht aber keine eigenen Inhalte.

Die zentrale Darstellungsreihenfolge lautet **Movie Hub → Waipu → Joyn → übrige Provider alphabetisch nach Anzeigename** (`providerOrder.js`). Einstellungen, Katalogreihen und Badges verwenden diese gemeinsame Ordnung. Poster zeigen höchstens drei Anbieter; Detailseiten dürfen mehr zeigen.

#387 gliedert elf direkte Einstellungskacheln auf einer Übersicht unter Profil, Für alle Profile und Dieses Gerät. Das gemeinsame Navigationsmodell enthält keine Zwischenmenüs; `useSettingsNavigation` kapselt Sticky-Abstände, Fokus und Scrollwiederherstellung ohne Zustandsupdates je Scrollbewegung. Nur die aktive Unterseite baut ihre Listen auf; Netzwerk und TMDB sind getrennte Seiten. Bestehende Profil-, Konto- und Gerätegrenzen sowie gespeicherte Auswahlen bleiben erhalten. Das gemeinsame Anbieter-Lesemodell ergänzt vorhandene TMDB-Mitgliedschaften um aktivierte Live-Angebote; Home, Browse und Top 10 nutzen denselben Bestand ohne zusätzliche Anfragen je Reihe. Ein gemeinsamer Anbieter-/Senderfilter gilt für Live-Nachweise, TV-Hero, Tagesprogramm und 14-Tage-Übersicht. Inventar, Navigation, Senderordnung und Prüfstand: [SETTINGS.md](SETTINGS.md).

### Quellenplattform, Senderereignisse und PlaybackRoutes

Die kanonische öffentliche Titelidentität bleibt `Medientyp + TMDB-ID`. Externe Adapter erzeugen deshalb keine eigenen parallelen Titelstämme, sondern liefern zeitabhängige Verfügbarkeiten und Wiedergabewege zu dieser Identität.

Waipu und Joyn bilden den ersten produktiv belegten Mehrquellenpfad. Jeder Adapter normalisiert seine Rohdaten in einen gemeinsamen Vertrag. Wenn beide Quellen dieselbe lineare Ausstrahlung erkennen, entsteht ein gemeinsames neutrales Senderereignis; providerbezogene Informationen bleiben trotzdem getrennt erhalten.

Ein normalisiertes Ereignis kann insbesondere enthalten:
- kanonische TMDB-Identität;
- Sender und Zeitfenster;
- mehrere `providerIds`;
- providerbezogene Sender- und Programm-IDs;
- mehrere `playbackRoutes`;
- providerbezogene Deep Links oder Web-Fallbacks;
- Quellen-/Generations- und Aktualitätsinformationen.

`PlaybackRoute` trennt den Provider vom eigentlichen Wiedergabeziel. Dadurch darf beispielsweise dieselbe ProSieben-Ausstrahlung gleichzeitig einen Waipu- und einen Joyn-Weg besitzen, ohne dass Movie Hub einen der beiden Anbieter als alleinige Wahrheit behandelt. Badge, Senderereignis und Wiedergabeziel bleiben drei getrennte Ebenen.

Der App-Kern kennt diese normalisierte Struktur und benötigt keine quellenspezifische Sonderlogik für jede Kombination. Ein fehlerhafter Adapter darf weder die anderen Quellen noch den letzten gültigen veröffentlichten Stand beschädigen.

### Eigene Movie-Hub-Inhalte

Der Movie-Hub-Button ist fachlich vom Provider-Layer getrennt. Unter ihm liegen ausschließlich vom Benutzer selbst hinzugefügte Inhalte:

- **Link**: HTTP(S)-Adresse, die in der passenden externen App beziehungsweise im Browser geöffnet wird
- **Video**: HTTP(S)-Video oder SMB-/UNC-Netzwerkvideo; das zugrunde liegende Protokoll wird automatisch aus der Adresse erkannt

SMB ist kein eigener Bedien- oder Medientyp. Zugangsdaten und Netzlaufwerksdefinitionen bleiben ausschließlich gerätelokal unter **Einstellungen → Netzlaufwerke**.

Ein kontoweites Shared-Media-Manifest bildet daraus ohne öffentlichen Nutzerkatalog und ohne Abfrage jeder Posterkarte die Movie-Hub-Katalogsicht. Vor der Manifest-Einführung gespeicherte Einträge werden bei ihrem nächsten kontrollierten Presence-/Detailzugriff automatisch nachgezogen.

Anbieterzugehörigkeit und Titelmetadaten bleiben getrennte Wahrheiten: Mindestens ein gültiger eigener Link oder ein Video erzeugt die Movie-Hub-Mitgliedschaft; das gemeinsame Lesemodell ergänzt daraus die Anbieter-ID `moviehub`. Die kompakte Titelreferenz wird profilgebunden beim Laden des Movie-Hub-Katalogs sowie beim Öffnen eines Titels zunächst aus veröffentlichten Detail-Shards vervollständigt. Ist der veröffentlichte Datensatz selbst noch unvollständig, lädt die Android-/Fire-TV-Shell den einzelnen Titel über den verschlüsselt gerätelokal gespeicherten TMDB-Token und gibt ausschließlich bereinigte Metadaten an die WebView zurück. Ein vertrauenswürdiger Firestore-/TMDB-Backfill bleibt als zusätzliche Schutzschicht vorgesehen, sobald das Deployment-Dienstkonto Firestore-Datenzugriff besitzt. Vollständige Manifestmetadaten haben beim Zusammenführen Vorrang vor schwächeren Browse-Snapshots.

### Profilbezogene Inhaltskuratierung

Watchlist, Favoriten, Bewertungen, Gesehen-Markierungen und Notizen speichern dauerhaft nur den persönlichen Zustand sowie die kanonische Referenz `Medientyp + TMDB-ID`. Wird ein bisher reiner Suchtreffer erstmals persönlich gespeichert, überbrückt ein kompakter öffentlicher `bootstrapSnapshot` die Zeit bis zum nächsten Datenlauf. Der profilbezogene Titel wird dabei zur regulären fünften Quelle des kanonischen Kandidateninventars. Der zentrale Executor verwendet einen vorhandenen aktuellen Search-Detail-Datensatz oder lädt die Identität einmal über TMDB, veröffentlicht Search-Index und Detail-Shard und entfernt anschließend den Bootstrap. Persönliche Reihen und Heroes laden danach dieselben kanonischen Metadaten wie alle anderen Ansichten; ein dauerhafter paralleler Watchlist-Metadatenbestand entsteht nicht.

Lokale Search-Detail-Caches sind an die Generation des veröffentlichten Detail-Manifests gebunden. Nach einem neuen Datenlauf werden ältere oder noch unversionierte Cacheeinträge deshalb nicht mehr als kanonisch verwendet; der passende Detail-Shard wird neu geladen. Beim Übergang führt die Oberfläche einen frischeren persönlichen Snapshot mit einem bereits vorhandenen, schwächeren Katalogeintrag zusammen und berechnet die sichtbare Artwork-Auswahl danach erneut. Damit können Poster und Hero-Backdrop sofort erscheinen, ohne einen titelbezogenen Reparaturpfad oder einen dauerhaften zweiten Metadatenbestand einzuführen.

Flexible Anbieter-, Kategorie-, Entdeckungs- und Smart-Reihen trennen Kandidatenmenge, Sortierung und sichtbares Posterlimit. Das aktive Profil wählt zwischen ausgewogen, beliebt, neu, bestbewertet und stärker entdeckungsorientiert. Ein optionaler täglicher oder wöchentlicher Wechsel bleibt innerhalb der Periode stabil. Gesehene Titel können in öffentlichen Reihen normal erscheinen, nach hinten rücken oder ausgeblendet werden.

Home, Filme und Serien koordinieren ihre Hero-Auswahl gemeinsam. Bei ausreichender Kandidatenmenge verwenden die drei Seiten unterschiedliche erste Heroes; weitere Überschneidungen bleiben zulässig. Semantische Neuheiten-/Trendreihen sowie persönliche Watchlist-, Favoriten-, Bewertungs- und TMDB-Reihen behalten ihre fachliche Ordnung.

### Top-10-Sonderreihen

Home, Filme, Serien und Meine Inhalte setzen nach der dritten tatsächlich sichtbaren normalen Posterreihe eine größere, nummerierte Top-10-Reihe ein. Sie bleibt Teil desselben progressiven Render- und D-Pad-Pfads; die Posterkarte selbst wird wiederverwendet.

Die öffentlichen Listen aggregieren die bereits geordneten Rohlisten aller aktivierten Anbieter mit normalisierten Positionspunkten. Gleiche Titel werden über Medientyp und TMDB-ID zusammengeführt; Home strebt bei ausreichender Auswahl fünf Filme und fünf Serien an. Movie Hub ist als aktivierbare eigene Rangquelle enthalten und ordnet seinen Katalog nach den vorhandenen TMDB-Qualitätssignalen.

Die persönliche Liste wird ausschließlich aus tatsächlich vorhandenen persönlichen Reihen gebildet. Profilbezogene Movie-Hub-Bewertungen haben Vorrang, danach folgen die kontoweiten persönlichen TMDB-Bewertungen und schließlich TMDB-Beliebtheit sowie belastbare Tie-Breaker. Die allgemeinen profilbezogenen Sortier- und Gesehen-Einstellungen verändern die nummerierte Rangfolge bewusst nicht. Es entstehen weder zusätzliche Laufzeit-API-Aufrufe noch Firestore-Lesevorgänge je Poster.

Direkt hinter der persönlichen Top 10 folgt **Als gesehen markiert** als profilbezogener Verlauf mit höchstens 100 Titeln. Neue Markierungen speichern zusätzlich zum editierbaren Gesehen-Datum einen exakten Markierungszeitpunkt; die jüngste steht vorn. Bestehende Datensätze ohne diesen Zeitpunkt bleiben über ihr Gesehen-Datum stabil einsortiert.

### Persönliche Smart-Reihen

Unter **Meine Inhalte** können interne Movie-Hub-Profile bis zu zehn eigene dynamische Posterreihen verwalten. Gespeichert wird jeweils eine profilbezogene Filterregel, keine feste Kopie von Titel-IDs. Seit #413 verwenden Reihen, Trefferzahlen und Auswahlvorschläge denselben zusammengeführten Bestand aus öffentlichem Browse-Katalog, persönlichen TMDB-Listen, kontoweiten Movie-Hub-Inhalten und den kanonisch geladenen Titelzuständen des aktiven Profils. Die Identität bleibt Medientyp + TMDB-ID; ein Titel zählt unabhängig von der Anzahl seiner Quellen nur einmal.

Unterstützte Facetten sind Besetzung, Regie/Serienschöpfer, TMDB-Keyword, Film-Collection und Jahrzehnt. Der vertrauenswürdige Katalogjob verdichtet die dafür benötigten TMDB-Daten zu numerischen Facetten pro Titel sowie deduplizierten Auswahlverzeichnissen. Die Web-App erhält weder den serverseitigen noch einen persönlichen TMDB-Schlüssel.

Der gemeinsame Vertrag in `titleFacets.js` normalisiert numerische IDs aus veröffentlichten `facets` und vollständigen `smartFacets`; bekannte kompakte Besetzungsdaten älterer Einträge bleiben als unvollständiger Rückfall nutzbar. Persönliche Snapshots, Shared-Media-Referenzen, Search-Details und der TMDB-Serializer erhalten diese Daten. Vollständige Rohfacetten tragen `smartFacets.version = 1`; ein kurzer Anzeige-Cast gilt nicht als Vollständigkeitsnachweis. Der native Import erhält den bisherigen Anzeige-Cast von 20 Personen, liefert daneben die gesamte Filterbesetzung kompakt als ID und Name.

Die bestehende kanonische Warteschlange erkennt Facettenlücken persönlicher TMDB-/Movie-Hub-Referenzen. Sie verwendet geeignete veröffentlichte Metadaten erneut und lädt nur bei Bedarf innerhalb ihrer bestehenden Budgets TMDB nach. Nach erfolgreicher Verteilung verschwindet die Lücke. Es entstehen keine titelbezogenen Sonderfälle, kein zweiter Titelstamm und keine Abfragen je Reihe/Poster.

Die Facettenaufbereitung ist an Metadatenänderungen gebunden und wird memoisiert; Live-Zeitübergänge und Artwork-Wechsel normalisieren die Facetten nicht erneut. Das Auswahlverzeichnis wird erst beim Öffnen der Profilseite aus derselben Basis aufgebaut. Das öffentliche Verzeichnis liefert Namen und die geprüfte Grundzählung; nur Änderungen gegenüber seiner Titelbasis werden addiert oder abgezogen. Das Ergebnis wird bis zur nächsten relevanten Metadatenänderung auch über Seitenwechsel hinweg wiederverwendet. Sortierung und das eingestellte Posterlimit greifen nach dem vollständigen Abgleich. Unbekannte Metadaten erzeugen keine erfundenen Treffer. Suchindex-only-Entdeckungstitel werden erst durch ihre Aufnahme in eine bestehende Katalog-/persönliche Quelle zu Kandidaten; die gesamte TMDB-Suchmenge wird nicht in den Startpfad geladen.

Diese Smart-Reihen sind fachlich und technisch von den festen Film-/Serienkategorien sowie von Watchlist, Favoriten, Bewertungen und synchronisierten TMDB-Listen getrennt.

### Titel- und Schauspielersuche

Seit #415 sucht das vorhandene Suchfeld nach Titeln und Schauspielern. Der getrennte, erst beim Öffnen der Suche geladene Suchindex enthält pro Titel nur `castPersonIds` sowie einmalig ein Verzeichnis `actors` mit ID und Name. Die IDs stammen aus demselben `titleFacets.js`-Vertrag wie persönliche Smart-Reihen; der Anzeige-Cast begrenzt die Suche nicht.

Der Kataloggenerator und `npm run search:actors` projizieren vorhandene Katalog-/Search-Detail-Metadaten in diesen Index. Der Deploy führt die Projektion nach Restore und kanonischer Pflege auch bei reinen Code-Veröffentlichungen aus. Sie verändert weder Titelmitgliedschaft noch Verfügbarkeiten oder das ursprüngliche Generationsdatum und führt keine TMDB-Anfragen aus. Fehlende Besetzungsdaten werden weiterhin über die vorhandene Metadatenpflege ergänzt; `actorCoverage` dokumentiert Titel mit mindestens einer benannten Besetzung, keinen Vollständigkeitsnachweis der gesamten Besetzung.

Die Suchansicht ergänzt den Index aus derselben Metadatenbasis wie persönliche Reihen, einschließlich aktiver Profil-Snapshots. Zusammenführung und Detailauflösung verwenden Medientyp + TMDB-ID. Persönliche TMDB-/Profil-Titel bleiben unabhängig von Anbieterfiltern auffindbar; öffentliche und ausschließlich eigene Movie-Hub-Angebote folgen der Anbieterauswahl. Ein Profilwechsel ersetzt die zugehörigen persönlichen Mitgliedschaften.

Normalisierte Schauspielernamen und die Zuordnung zu Titeln werden einmal pro Metadatenänderung aufgebaut, unabhängig vom Live-Zeitgeber. Beim Tippen erfolgen ausschließlich lokale Abgleiche; Schreibweise und Akzente werden ignoriert, Teilnamen sind möglich. Titeltreffer rangieren vor reinen Schauspielertreffern. Gesamtzählung, maximal 60 gerenderte Treffer, Live-Status und der vorhandene Detailpfad bleiben erhalten.

### Filmreihen-Navigation

Der vertrauenswürdige Katalogjob löst die bei Filmen vorhandene TMDB-Collection-ID einmal je Sammlung über den offiziellen Collection-Endpunkt auf. `catalog.json` enthält daraus einen kompakten `collections`-Index mit Sammlungsmetadaten und sämtlichen von TMDB gelieferten Teilen. Vorhandene vollständige Katalogtitel reichern diese Einträge um die aktuelle Anbieterinformation an; Teile außerhalb des Browse-Katalogs bleiben als reduzierte öffentliche Detailobjekte navigierbar. Zusätzlich können persönliche Movie-Hub-Manifeste ihre eigene kompakte Collection-Teileliste tragen, wenn ihr Titel außerhalb des Browse-Katalogs liegt. Der Browser benötigt dafür keinen TMDB-Schlüssel und führt keine direkten TMDB-Laufzeitabfragen aus.

Auf der Film-Detailseite erscheint vor den Videos ein eigener Abschnitt **Filmreihe**. Das darüber geöffnete Auswahlfenster zeigt alle Teile nach Veröffentlichungsdatum, markiert den aktuellen und den profilbezogenen Gesehen-Status und weist Verfügbarkeit immer je Einzeltitel aus. Die Auswahl ersetzt den aktuellen Film innerhalb derselben Detailansicht. Serien, eigene Sammlungen, Sammlungskacheln und eine eigenständige Sammlungsseite gehören nicht zu dieser ersten Stufe.

### Serien-, Staffel- und Folgen-Navigation

Serien tragen nur kompakte, sortierte Staffelzusammenfassungen. Die einheitliche
Kachel **Staffeln und Folgen** enthält zwei vollbreite Felder: Staffelwahl und
Folgenübersicht. Die wesentlich größeren Episodenlisten liegen im öffentlichen,
nach Serien-ID aufgeteilten Shard-Katalog. Erst das Folgenfeld lädt sie über den
bestehenden Cache. Die bebilderte Übersicht markiert und fokussiert die konkrete
Folge; Bestätigen öffnet ihre Details ohne zweite Navigationskachel.

`prepareDetailRequestItem` bereitet die Vorauswahl vor und übergibt ausschließlich
den aktuellen Klick als `detailAiring`; Metadaten-Caches bestimmen keinen Einstieg.
`resolveDetailTvAiring` verwendet diesen noch gültigen Termin vorrangig, sonst die
laufende/nächste Ausstrahlung. Vorauswahl, TV-Zeile und Anbieterwege beziehen sich
auf diesen einen Termin. Automatische Zeitwechsel führen die Vorauswahl mit.
Ab Beginn einer manuellen Navigation bleibt die Auswahl erhalten; die TV-Zeile
zeigt nur passende bekannte Termine und verschwindet ohne passenden Termin.
Andere Sender oder spätere Episoden werden nicht als fehlende Angaben ergänzt.

Der Veröffentlichungsjob ordnet mit `episodeResolution.js` Episoden innerhalb
derselben TMDB-Serie zu: passende Nummern und Titel, alternativ eindeutiger Titel
bei vollständigem Staffelbestand. Verifizierte englische Titel werden nur bei
identischer TMDB-Episoden-ID und Nummerierung als Aliase verwendet. Formale
Teilbezeichnungen werden vereinheitlicht, verschiedene Teile bleiben getrennt;
kein unscharfer Titelabgleich. Mehrdeutige, widersprüchliche oder unvollständige
Zuordnungen bleiben offen. `episode.catalog` trägt die geprüfte kompakte TMDB-ID,
Staffel, Folge und Titel; originale EPG-Angaben bleiben daneben unverändert.
Poster, TV-Zeile und Folgenübersicht verwenden dieselbe kanonische Zuordnung.
Konflikte zwischen kanonischen IDs bleiben auch über weitere Merges erhalten.
Die Vorbereitung erfolgt für Live-Index und TV-Runtime identisch aus vorhandenen
Staffel-Shards; keine zusätzlichen Anbieter-/TMDB-Abfragen in der App.

Der Staffelgenerator läuft einmal nach dem Quellenimport und der kanonischen
Metadatenpflege. Er berücksichtigt Browse-, Such- und TV-Serien. Fehlende Staffeln
von TV-Serien werden innerhalb des bisherigen Budgets vor normaler Auffrischung
ergänzt. Code-Deploys verwenden weiterhin vorhandene Daten; `[episode-refresh]`
aktiviert gezielt diesen Datenaufbau. Der Nachtlaufbericht nennt offene TV-Staffeln
und je Anbieter Zuordnungen, Kataloglücken, fehlende Angaben und Konflikte.
Bis zu 100 bedarfsbezogene englische Staffelabrufe liegen innerhalb des bestehenden
600er-Budgets; geprüfte Sprachaliase werden 30 Tage gecacht.

Das vorhandene Manifest enthält die tatsächlich veröffentlichten nichtleeren
Staffeln. Der Client teilt einen Abruf pro Sitzung, parallel zu den Titeldetails;
bei Fehlern oder nach drei Sekunden fällt er auf vorhandene Metadaten zurück.
Ohne nutzbaren Episodenbestand entfällt die gesamte Staffel-/Folgenkachel.
Unbekannte Folgen bleiben ungewählt; verfügbare Staffeln und Folgen sind manuell
erreichbar. Erklärende Zuordnungs-, Leer- oder Ersatzbeschreibungshinweise entfallen.
Die TV-Zeile unter „Wo anschauen?“ enthält nur Datum, Uhrzeit und Sender.
Staffel, Folge und Folgentitel stehen in der Auswahlkachel; die zusätzliche
Episodenzeile unter dem Serientitel entfällt ebenfalls.
Staffelwahl aktualisiert das Poster mit Rückfall auf das Serienposter. Eine Episode
ersetzt weder Route noch Serien-Titelobjekt und erhält keine eigenen Profilwerte
oder Erinnerungsarten. Der tägliche TMDB-Job und die Daten-Caches bleiben erhalten;
der Browser fragt TMDB nicht direkt ab.

Die Datenkorrektur erfolgt im Import/Nachtlauf: `mergeTvAirings` ergänzt
Episodenangaben derselben Ausstrahlung unabhängig von der Anbieterreihenfolge.
Bei widersprüchlichen Nummern bleiben beide Nummern unbekannt; `episode.conflict`
erhält diesen Zustand auch bei weiterer Zusammenführung/Kompaktierung und beim
Übergang vom Joyn-Abgleich in den neutralen Broadcastvertrag.
Der TV-Runtime-Snapshot verwendet dieselbe Normalisierung.
Joyn ergänzt nach der Titelzuordnung auch bereits lokal oder aus dem Match-Cache
erkannte Serien (`joyn-episode-enrichment.mjs`). Der vorhandene siebentägige
Antwortcache speichert Treffer und echte Leerergebnisse, keine technischen Fehler.
Standardmäßig höchstens 300 ergänzende Suchabfragen pro Lauf, zusätzlich begrenzt
durch das verbleibende gemeinsame Algolia-Budget. Nur eindeutige Serien-/Folgentitel
liefern Nummern; offene Fälle bleiben ohne Schätzung. Kennzahlen stehen im
Joyn-Laufbericht und `joyn-live/index.json` unter `runtime.episodeEnrichment`.

### Gemeinsame Detaildialoge (#426)

Titel, Lade-/Fehleransicht, Episoden und Nebenmenüs verwenden `DetailDialog` für
Fokus, Dialogstapel und Rückkehr zum Auslöser. Neue Details fokussieren Schließen;
nachgeladene Daten ändern einen bereits vom Nutzer bewegten Fokus nicht. Nur die
oberste Ebene ist bedienbar; Zurück schließt genau diese Ebene. Die Folgenübersicht
fokussiert die aktuelle Auswahl. `DetailLayout` verankert die transparenten Kopfaktionen
im scrollenden Inhaltsbereich an der Überschrift. Lade-/Fehler- und Titelansicht verwenden
dieselbe Geometrie und dieselben festen Buttonplätze; vor der Bereitschaft sind
Stift und Glocke sichtbar, aber deaktiviert. Schließen bleibt aktiv. `DetailActions`,
Bearbeitung, Erinnerungen und Seriennavigation sind eigene Bausteine; das
eigentliche Detailfeature bleibt verzögert geladen.
Der Positionierungsrahmen bleibt auch beim Laden vollbreit; die Lademeldung wird
nur innerhalb dieses Rahmens zentriert. Eine stets reservierte Scrollbarbreite
verhindert Verschiebungen auch ohne Unterstützung für `scrollbar-gutter`.
Folgen- und Filmreihenübersicht nutzen ebenfalls `DetailActions` für den runden
Schließen-Button mit denselben Randabständen außerhalb des Listen-Scrollbereichs;
die aktuelle Folge bzw. der aktuelle Film behält den Anfangsfokus.

`detailDpadNavigation` führt innerhalb der gemeinsamen Dialoge zeilenweise:
DOM-Reihenfolge für hoch/runter, geometrische Zeilenumbrüche und horizontale Nähe
nur innerhalb der direkt benachbarten Zeile. Links/rechts verlässt die aktuelle
Zeile nicht. Explizite Kopfgruppen trennen feste Nebenmenüköpfe von gescrollten
Listen. Der bestehende Dispatcher filtert deaktivierte/unsichtbare Elemente und
begrenzt Tastaturwiederholungen. Layoutmessungen erfolgen je Tastendruck, ohne
Observer oder zusätzliche React-Zustände. Der zuständige Scrollcontainer zeigt
Zwischenziele mit Randabstand, den Kopf vollständig und die letzte Bewertungszeile
bis zum Inhaltsende. In Nebenansichten mit getrenntem Kopf und Scrollinhalt gelten
die Randzeilen je Scrollbereich; die Rückkehr zum festen Schließen setzt auch den
Inhalt an den Anfang. Der bestehende reine Textscrollpfad für Episoden bleibt erhalten.

Die Inhaltsreihenfolge entspricht Matthias' Nachbesserung vom 13.10.2026:
Titel/Kerndaten, Beschreibung, Besetzung, Staffeln/Folgen beziehungsweise Filmreihe,
Videos, Wo anschauen, Datenquelle, Meine Einstellungen. `DetailCard` vereinheitlicht
die Kacheln für Seriennavigation, Filmreihe, persönliche Aktionen und Bearbeitung.
Im Stiftmenü stehen eigene Links/Videos über der persönlichen Notiz und dem
Gesehen-Datum. Im Hochformat scrollen kompaktes Bild und Inhalt gemeinsam;
Querformat/TV zeigen Bild links und den Text rechts. Die Episodenbedienung wählt
den tatsächlich scrollbaren Bereich für D-Pad-Auf/Ab, ohne zusätzliche Timer.

Das Favoritenherz ist ein SVG mit `currentColor`, neutral textweiß und aktiv rot;
die Darstellung hängt nicht von der Emoji-Schrift des Geräts ab.
Favorit, Watchlist, Gesehen und Bewertung bleiben direkt sichtbar. Notiz und
Gesehen-Datum verwenden im Stiftmenü unverändert den profilbezogenen Library-Pfad;
eigene Links/Videos bleiben kontoweit mit dem vorhandenen verschlüsselten
Speicherpfad. Die Glocke öffnet die vorhandenen Titelüberwachungen und zeigt eine
aktive Erinnerung blau mit Häkchen. Keine zusätzlichen Dienste, Timer oder
Abfragen pro Poster; kein E-Mail-Versand.

### Fire-TV-App
- schlanke Android-/Fire-OS-APK
- lädt die zentrale Web-App
- D-Pad-/Fernbedienungsnavigation
- versionierte native Bridge für Android Intents, App-Starts, Web-/YouTube-Links und SMB-Wiedergabe
- automatische Provider-Fallback-Kette: exakte PlaybackRoute beziehungsweise bestmöglicher Titelsprung -> anbietereigene Such-/Startadresse -> App öffnen -> Web-Fallback
- YouTube behält seine auf Fire TV funktionierende HTTPS-Titelsuche als bevorzugten ersten Versuch
- R8/Minify ist für Release aktiv; Bridge-Klassen besitzen explizite Keep-Regeln
- Renderer-Gone-, Lifecycle-/Resume- und Back-Verhalten sind abgesichert
- HTTPS ist Standard für Top-Level-Navigation; notwendige lokale HTTP-Medien bleiben gezielt kompatibel

Die Titelsuche ist Best Effort. Ob eine fremde Anbieter-App externe Suchparameter verarbeitet, entscheidet die jeweilige App; Movie Hub garantiert deshalb nur den bestmöglichen Start, nicht die titelgenaue Zielseite.

### Hero-first-Renderpfad

Home, Filme, Serien und Meine Inhalte verwenden denselben gestuften Seitenaufbau:

1. Die endgültige Hero-Fläche und der Hero-Inhalt werden zuerst gemountet.
2. Das aktive Backdrop-Bild wird eager und mit hoher Priorität geladen.
3. Nach Bild-Load, Bildfehler, fehlendem Bild oder einem begrenzten Timeout wird zunächst genau eine Posterreihe freigegeben.
4. Weitere Reihen werden in Viewportnähe oder auf eine D-Pad-Anforderung einzeln ergänzt.
5. Posterbilder bleiben lazy und nachrangig; Movie-Hub-Verfügbarkeit kommt primär aus dem einmal kontoweit geladenen Manifest. Nur die einmalige Nachmigration älterer Einträge verwendet weiterhin die in Viewportnähe verzögerte Presence-Prüfung.

Beim nativen Kaltstart gilt zusätzlich ein expliziter Handshake: Der anfänglich leere Katalog darf keine Hero-Bereitschaft melden. Erst wenn der echte Katalog verarbeitet, das Hero-Bild geladen beziehungsweise kontrolliert fehlgeschlagen und die erste Reihe über zwei Renderframes stabil gemountet ist, meldet die Web-App die Home-Oberfläche an Android. Die native Startfläche bleibt mindestens fünf Sekunden sichtbar und beendet die CRT-Sequenz nach spätestens zwölf Sekunden, ohne diesen visuellen Grenzwert mit einem Ladefehler gleichzusetzen. Ist Home dann noch nicht bereit, bleibt die WebView unter einer neutralen Ladefläche aktiv. Der Katalogabruf und echte Hauptseitenfehler werden automatisch wiederholt; nach 30 Sekunden ohne Bereitschaft erfolgt einmalig ein vollständiger Neuaufruf. Erst wenn auch dieser Versuch scheitert, erscheint die Wiederholen-Aktion. Ein späteres gültiges Bereitschaftssignal wird auch dann noch angenommen, blendet die Fehlerfläche selbstständig aus und gibt anschließend den Startfokus frei.

### TV-Runtime und Lazy-Ladepfad

#703 lädt den öffentlichen Hauptkatalog bereits parallel zur Anmeldung und Profilauswahl; ein geteilter Request verhindert doppelte Abrufe. Die Home-Bereitschaft berücksichtigt den aufbereiteten Katalog, das aktive Profil und die Anbietereinstellungen. Erst danach folgen Live-Verfügbarkeit, optionale YouTube-Laufzeitdaten und Metadatenreparaturen mit begrenzter Parallelität. Hauptkatalog-Wiederholungen haben zusammen 22,5 Sekunden Netzwerkbudget; Fehler führen zu einem sichtbaren Hinweis und bedienbarem Ersatzbestand. Anmeldung, Profil-Lesezugriffe und Anbieterinitialisierung besitzen begrenzte Fehlerpfade. Die native Intro-Dauer bleibt bestehen. Prüfstand, Grenzen und Geräteabnahme: [FOUNDATION_RUNTIME_703.md](FOUNDATION_RUNTIME_703.md).

Der interaktive TV-Reiter liest nicht mehr vollständige Waipu-/Joyn-Titelkataloge in den Client. Der Datenworkflow verdichtet die benötigten Informationen in kleine veröffentlichte Runtime-Artefakte:

- `/tv-runtime/hero.json` für den TV-Hero aus dem vollständigen 14-Tage-Bestand;
- `/tv-runtime/index.json` als kompakter Tag-/Generationsindex;
- `/tv-runtime/days/<YYYY-MM-DD>.json` für genau den gewählten TV-Tag;
- `/tv-14-days-summary.json` ausschließlich für die ausdrücklich gewählte 14-Tage-Ansicht;
- `/live-availability-index.json` als kleiner globaler Verfügbarkeitsindex für On-Air/Bald-Badges auch außerhalb des TV-Reiters.

Der TV-Ablauf bleibt strikt Hero-first:
1. Fokus auf den TV-Navigationspunkt darf das lazy TV-Modul vorladen, startet aber keinen schweren Tagesdownload.
2. Beim tatsächlichen TV-Aufruf lädt der kleine Runtime-Hero.
3. Erst nach `heroReady` werden Senderkataloge, Runtime-Index und der aktuell benötigte Poster-/Tagespfad freigegeben.
4. Ein Datumswechsel lässt den Hero stehen und ersetzt nur den Posterbereich.
5. Überholte Tagesrequests werden per `AbortController` beendet.
6. Der Tagescache ist auf drei zuletzt verwendete Shards begrenzt.
7. Beim Verlassen des TV-Reiters werden laufende Feature-Effekte und Timer beendet.

Seit #346 liegt die TV-spezifische Runtime in einem eigenen lazy geladenen `TvFeature`. `App.jsx` behält nur globale, seitenübergreifend notwendige Live-Verfügbarkeit und die Station-Selection-Hooks. Dadurch bleiben Home/Filme/Serien/Meine Inhalte unabhängig von der großen TV-Runtime.

Die zentrale Prime-Time-Grenze ist **20:15 Uhr Europe/Berlin**. TV Top 10 verwendet dieselbe Popularitätslogik für Tages- und 14-Tage-Ansicht.

Eine gemeinsame Deadline-Uhr steuert globale Live- und TV-Übergänge einschließlich der eigenen 14-Tage-Optionen, 06:00-Tagesgrenze und Foreground-Nachholung. Unveränderte Einträge, Karten und Reihen behalten ihre Referenzen; große Aufbereitungsschritte geben den Hauptthread kooperativ frei und verwerfen überholte Ergebnisse. Runtime-JSON-Requests sind zeitlich begrenzt, Fehler erzeugen keine statusgetriebene Request-Schleife. Index-/Hero-/Summary-Caches werden nach fünf Minuten erneuert; Tages-Shards werden gegen die Indexgeneration geprüft, mit genau einem Nachholversuch bei Publikationswechsel. Die Summary bleibt wegen ihres separaten Publishers davon unabhängig.

Fokusanker verwenden stabile Titel-/Reihen-IDs und einen Nachbarindex, auch für Detailrückkehr und Virtualisierung. Poster-Nachladen wird pro Frame zusammengefasst; Bildvorladen ist auf zwei aktive Requests und begrenzte Warteschlangen/Caches beschränkt. Konten-/Profilwechsel geben keine Bibliotheksdaten des vorherigen Scopes frei. Datumsformatierer bleiben begrenzt gecacht; der Tagesreihenpfad berechnet keinen ungenutzten Hero. Die Diagnose unterscheidet aktive Teilabschnitte, vollständige asynchrone Modelldauer, Commit/Frame, D-Pad und Bildqueue. Long-Task-Daten ergänzen dies, soweit die WebView sie unterstützt.

### Automatische Hero-Trailer-Sequenz

Bei aktivierter profilbezogener Trailer-Automatik durchlaufen Home, Filme, Serien und Meine Inhalte ihre sichtbaren Heroes einmalig von vorn nach hinten. Jeder Hero beginnt mit der eingestellten Wartezeit. Besitzt er keinen gültigen YouTube-Trailer, wechselt die Web-App danach direkt zum nächsten Hero. Teaser bleiben für die manuelle Wiedergabe zulässig, gelten in der automatischen Sequenz jedoch nicht als Trailer.

Beim nativen Kaltstart wird der erste Home-Hero erst nach dem vollständigen Entfernen der Startfläche fokussiert; dadurch beginnt sein Profiltimer weder zu früh noch verdeckt hinter dem Intro. Ist kein Hero vorhanden, bleibt der Navigationspunkt **Home** der kontrollierte Fokus-Rückfall.

Der native Trailerplayer unterscheidet `completed`, `dismissed` und `error`. Erst nach einem natürlichen Videoende führt er den vollständigen CRT-Switch-Off aus, schließt die Activity und meldet anschließend `completed` zusammen mit einer eindeutigen Anforderungskennung an die Web-App zurück. Der technisch unvermeidliche vorübergehende Fokuswechsel zur Player-Activity lässt diese laufende Anforderung bestehen. Android hält die Rückmeldung über den `onResume`-Übergang hinweg vor, stellt sie wiederholt zu und verwirft sie erst nach einer Bestätigung der Web-App oder einem begrenzten Sicherheits-Timeout. Die Web-App wartet nach der bestätigten Rückmeldung weitere drei Sekunden und aktiviert dann den nächsten Hero, dessen eigener Profiltimer neu beginnt. Manuelles Schließen, Wiedergabefehler, echter Fokusverlust ohne laufenden Player, Seitenwechsel und veraltete Rückmeldungen lösen keinen automatischen Wechsel aus. Beim letzten Hero endet die Sequenz ohne Rücksprung zum ersten Hero.

Der nicht fokussierbare Lade-Sentinel kann keine D-Pad-Sackgasse erzeugen. Fordert die Fernbedienung unterhalb der letzten bereits sichtbaren Reihe den nächsten Inhalt an, wird die nächste Reihe synchron zur Navigation freigegeben und ihr räumlich passendes Poster fokussiert.

### Automatisierung / KI
Objektive Fakten werden programmatisch ermittelt; KI erzeugt Empfehlungen, keine Verfügbarkeitsfakten.

Mögliche regelmäßige Jobs:
- Provider-Verfügbarkeit aktualisieren
- TV-/waipu-Daten aktualisieren
- neue Filme einordnen
- aus persönlichen Bewertungen neue Empfehlungen und Toplisten erzeugen

### Öffentlicher Waipu-Live-Katalog – validierter Datenweg

Der FreeEPG-Ansatz bleibt wegen veralteter Programmdaten ausgeschlossen. Die
öffentlichen Waipu-Endpunkte für Senderkonfiguration, Vier-Stunden-EPG und
Programmdetails sind dagegen ohne Anmeldung erreichbar. #4B hat den
Datenvertrag mit sieben Hauptsendern über 14 vollständige Kalendertage
bestätigt: 588/588 Grid-Slots, 2.774 eindeutige Programme, 83 Film- und 1.217
Serienkandidaten sowie 13 reale Film-/Seriendetails.

Die kanonische Titelidentität bleibt `Medientyp + TMDB-ID`. Waipu liefert
Sender und konkrete Ausstrahlungszeit. Der reale Stichprobenabgleich fand zehn
von 13 Detailbeispielen bereits eindeutig im vorhandenen Movie-Hub-Suchindex.
Offene Kandidaten werden erst nach der lokalen Suche gedrosselt über TMDB
aufgelöst. Mindestscore, Abstand zum zweitbesten Treffer und ein
Unsicherheits-Gate verhindern falsche Posterzuordnungen. Waipus Hauptgenre
`Serien` allein reicht nicht aus, weil es auch Gerichtsshows, Doku-Soaps und
Dokutainment umfasst.

Der Abruf gehört ausschließlich in einen zentralen Single-Flight-Importjob.
#4C hat dafür den öffentlichen Read-only-Client und einen persistenten
Sender-, Slot-, ETag- und Detailcache umgesetzt. #4D ergänzt Checkpoints,
Requestbudgets, adaptive Taktung, Backoff und Circuit Breaker. Abgeschlossene Slots werden eingefroren; täglich wird nur der neue
äußere Tag ergänzt. Ein verpasster Lauf holt nur die fehlenden ein oder zwei
Tage nach.

Der belegte Produktionsstartwert ist eine aktive Anfrage mit global 500 bis
650 ms Abstand inklusive Jitter. Erst nach sieben stabilen geplanten Läufen
einer Ausbaustufe darf auf höchstens zwei aktive Anfragen und mindestens 350
bis 500 ms globalen Startabstand hochgestuft werden. Es entstehen keine
unabhängigen Worker-Bursts. 403 oder 429 stoppen und sperren die automatische
Fortsetzung bis zur Prüfung.

Der vollständige 398-Sender-Erstbestand umfasst für 14 Tage 33.432
Grid-Requests und wird checkpoint-basiert über mehrere Wartungsfenster
aufgebaut. Im laufenden Betrieb kommen täglich nur 2.388 neue Grid-Requests
hinzu; ein Zwei-Tage-Nachlauf umfasst 4.776 Requests und kann gleichmäßig über
bis zu zwei Stunden verteilt werden.

Die Android-/Fire-TV-App ruft Waipu nie direkt auf. Der Import veröffentlicht
nur vollständig validierte `waipu-live`-Artefakte: einen Statusindex, einen
Senderindex, einen TMDB-vollständigen Titelindex für Badges und Details sowie senderweise
14-Tage-Dateien für den TV-Reiter. Der letzte gültige Stand bleibt bei
jedem Fehler online.

Nach der eindeutigen Zuordnung lädt der zentrale Lauf für jeden neuen
Waipu-Titel die kanonischen TMDB-Anzeigedaten einschließlich deutscher
Altersfreigabe, Beschreibung, Genres, Besetzung, Bilder, Staffeln,
Providerinformationen und gegebenenfalls Filmreihe. Bereits vollständige
Titel werden zuerst aus dem frisch erzeugten Hauptkatalog und danach bis zu
30 Tage aus dem letzten validierten Waipu-Katalog wiederverwendet. Erst wenn
alle veröffentlichten Titel `metadataComplete` erfüllen, wird die neue
Generation atomar freigegeben.

Die erste UI-Stufe verbindet veröffentlichte Live-TV-Verfügbarkeit über
`Medientyp + TMDB-ID` mit vorhandenen Movie-Hub-Titeln. Poster zeigen
maximal drei Anbieter-Badges nach der zentralen Reihenfolge `Movie Hub →
Waipu → Joyn → übrige Provider`. Auf der Detailseite wird die konkrete
TV-Ausstrahlung fachlich getrennt von **Streaming / Mediathek** dargestellt;
eine zweite redundante „Im TV“-Zeile unter den Anbieterbuttons gibt es nicht.
Abgelaufene Termine werden im Client ausgeblendet. Providerbezogene
Wiedergabeziele stammen aus den normalisierten PlaybackRoutes; ein geratenes
oder ungeprüftes titel- oder senderspezifisches Ziel wird nicht erzeugt.
Persönliche Movie-Hub-Links sowie interne HTTP- und native SMB-Videos
durchlaufen denselben profilbezogenen „Gesehen“-Schritt wie externe
Anbieterbuttons.

Falls ein älterer Rückfallbestand dennoch erst beim Öffnen eines Titels
vervollständigt wird, übernimmt die Web-App das geladene TMDB-Ergebnis zusätzlich
in ihren gemeinsamen Waipu-Titelspeicher. Dadurch aktualisiert sich auch die
Posterkarte in derselben Sitzung. Dieser Laufzeitpfad ist nur eine
Ausfallsicherung; der Normalfall bleibt die serverseitig vollständige Anzeige.

Die veröffentlichten Waipu-Artefakte speisen heute zusammen mit Joyn die gemeinsame Quellen- und TV-Runtime-Strecke. Der interaktive TV-Reiter arbeitet primär mit den kompakten `tv-runtime`-Artefakten; die separaten Senderkataloge dienen vor allem der kontoweiten Senderauswahl und der providerbezogenen Filterung. Die Seite enthält weiterhin keine eigene Senderauswahl. TV-Karten verwenden dieselbe Posterstruktur wie die übrigen Reihen und zeigen Zeit, Sender sowie On-Air/Bald-Zustände aus dem normalisierten Ereignis.

Der vollständige Vertrag, die Messwerte, Requestmatrix, TMDB-Regeln und
Abbruchlogik stehen in [WAIPU_PUBLIC_CONTRACT.md](WAIPU_PUBLIC_CONTRACT.md).
Öffentliche Auslieferung bleibt bis zur API-/Rechte-/Attributionsprüfung und
zum Compliance-Gate #112 gesperrt.

## Architekturprinzipien

1. Externe Filmdaten und persönliche Nutzerdaten strikt trennen.
2. Automatische Provider und benutzereigene Links/Videos strikt trennen.
3. Keine geheimen Zugangsdaten im Client oder öffentlichen Repository.
4. TV-first: Bedienbarkeit mit Fernbedienung ist Kernanforderung.
5. Web-App und APK klar trennen: Inhalte/Web-UI zentral, native Gerätefunktionen in der APK.
6. Provider-Verfügbarkeit und Deep-Link-/Suchfähigkeit sind zwei getrennte Probleme.
7. Firestore wird von Anfang an mit Authentication und restriktiven Regeln betrieben.
8. Erst belastbare Basis, danach Automatisierung und KI.

## Aktueller Infrastrukturstand

- GitHub-Repository: `matthias-ennen/movie-hub`
- Firebase-Projekt: `movie-hub`
- Firebase Project ID: `movie-hub-62459`
- Web-App: `movie-hub-web`
- Firestore: Standard Edition, Region `europe-west3` (Frankfurt), Produktionsmodus
- Firebase Authentication: E-Mail/Passwort aktiviert
- TMDB: täglicher Katalog und deutsche Watch-Provider-Daten integriert
- Live-TV: Waipu und Joyn über gemeinsamen Quellen-/PlaybackRoute-Vertrag integriert
- TV-Runtime: Hero-/Index-/Tag-/14-Tage-Artefakte werden serverseitig vorbereitet
- Web-Bundle: Hauptchunk 210,46 kB minifiziert / 63,72 kB gzip; TV und sekundäre Ansichten lazy
- Android-/Fire-TV-Release: R8-minifiziert, rund 2,51 MiB

## Noch bewusst offen

- weitere belastbare App-spezifische Such-/Deep-Link-Verbesserungen je Anbieter
- technischer, vertraglicher und rechtlicher Nachweis für die öffentliche
  Waipu-EPG-Nutzung und abgeleitete Katalogverteilung
- endgültige Darstellung und Branding der Provider-Symbole
- genaue Form der täglichen Empfehlungsautomation
- Geräte-Kopplung ohne Texteingabe auf Fire TV
