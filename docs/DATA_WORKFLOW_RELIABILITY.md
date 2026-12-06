# Nachtlauf: Alarm und dauerhaftes Import-Checkpoint

Stand: 13.10.2026. Historisches Betriebspaket: [#315](https://github.com/matthias-ennen/movie-hub/issues/315), abgeschlossen am 03.10.2026.

## Verbindlicher Betriebsnachtrag 06.12.2026

[Gemeinsame Pipeline und Cloud-Zielarchitektur](PIPELINE_ARCHITECTURE.md) gilt für neue Implementierungen. AP 00 bleibt aktiv: portable Wiederanlaufbasis statt separater Spezial-Orchestratoren, validierte persistente Tasks, Quellengates, echte TTL und rollierende Horizonte. Bestehende GCS-Checkpoint-Infrastruktur wiederverwenden. Vor Cloud-Migration vollständigen integrierten manuellen Referenzlauf inkl. Readback und Zwischenabnahme nachweisen. Keine Wiederaktivierung des GitHub-Zeittriggers, keine Änderung der produktiven Limits oder Berechtigungen. Die folgenden älteren Betriebsnachweise bleiben historische Evidenz.

## Waipu-Archivsicherung: Ausgabepufferüberlauf (13.10.2026)

Die Läufe [38339776377](https://github.com/matthias-ennen/movie-hub/actions/runs/38339776377)
und [38342424561](https://github.com/matthias-ennen/movie-hub/actions/runs/38342424561)
haben Waipu und Joyn erfolgreich aufbereitet, scheiterten anschließend aber beim
Prüfen des privaten Waipu-Archivs: `tar -tvzf` überschritt mit seiner Dateiliste
den 30-MiB-Ausgabepuffer (`ERR_CHILD_PROCESS_STDIO_MAXBUFFER`). Hosting wurde
nicht veröffentlicht; der TMDB-Checkpointabschluss scheiterte als Folge davon.

Die beiden Archivlisten werden nun zeilenweise aus einem laufenden Prozess
geprüft. Pfadfreigabe, Ablehnung von Links/Spezialdateien, Prüfsumme und Prüfung
des entpackten Checkpoints bleiben verbindlich. Prozessfehler werden weiterhin
abgelehnt; Diagnoseausgaben sind auf 4 KiB begrenzt.

Validierung: alle elf Checkpointtests bestehen, einschließlich einer echten
Prozessausgabe mit 350.000 Zeilen (über 30 MiB), fehlerhaftem Prozessabschluss
und den bisherigen Sicherheits-/Wiederherstellungsprüfungen. Die produktive
Bestätigung durch einen vollständigen Datenlauf steht noch aus.

## Bestätigte reguläre Fortschreibung (12.10.2026)

Der [Nachtlauf 38191419867](https://github.com/matthias-ennen/movie-hub/actions/runs/38191419867)
ist vollständig erfolgreich. Die am 12.10.2026 ausgelesenen Deploy-Joblogs
(`114624830964`) belegen den Standardmodus, Restore/Sicherung der privaten
Waipu-/Joyn-/TMDB-Checkpoints, Quellenimporte, Verbraucherabschluss,
Hosting-/Regel-Veröffentlichung und Rückprüfung der öffentlichen App-Daten.

- Waipu: 228 Sender, 3.525 Titel, 46.473 Ausstrahlungen; Titelmetadaten vollständig.
- Joyn: 127 Sender, 2.155 Titel, 24.733 Ausstrahlungen; 56/56 Fenster,
  67 tatsächliche EPG-Abrufe, 43 aus Cache; keine technischen Quellenfehler.
  28 Sender haben einen kürzeren tatsächlich verfügbaren Quellenhorizont.
- Kanonischer Executor: 337/337 Identitäten, 19 geladen, 318 wiederverwendet,
  30 Requests, 104 persönliche Verteilungen; Checkpoint 12.10.2026 bestätigt.
- Persönliche Mitteilungsprüfung: `observed=6`, `includedCreated=1`,
  `tvCreated=0`, `failed=0`. Dies bestätigt den Nachtlauf-Prüfer, nicht die
  davon unabhängige Fünf-Minuten-Cloud-Function oder eine Geräteabnahme.

**Verbleibende Beobachtung:** geplanter Start 00:17 Uhr, tatsächlicher
Arbeitsbeginn 03:19:31 Uhr Europe/Berlin (182 Minuten verspätet). Die erfolgreiche
Datenfortschreibung ist damit nachgewiesen, pünktlicher Start nicht.
Der Bericht nennt außerdem drei Quellen-Schema-Reviewpunkte und null Breaking-
Befunde; ein grüner Lauf schließt diese fachlichen Reviews nicht automatisch.
Die bestehende Überwachung bleibt zuständig. Die historischen Abschnitte unten
erklären die früheren Fehler; sie sind keine aktuellen Release-Blocker.

## Compilation-Suchtreffer und kanonische Wiederverwendung (11.10.2026)

Der [Wiederanlauf 38130361238](https://github.com/matthias-ennen/movie-hub/actions/runs/38130361238)
belegt einen reproduzierbaren Joyn-Resolverfehler für die Suchanfrage
„Schottland“: HTTP 200, `INTERNAL_SERVER_ERROR`, Fehlerpfad
`search.results[7]`. Eine direkte Quellenprobe bestätigt die Nachricht
`Type 'COMPILATION_ITEM' not supported`. Zwei Vergleichstitel funktionieren.
Auch eine auf Movie/Series-Identitätsfelder reduzierte Anfrage trifft diesen
Resolverfehler; der vorhandene Algolia-Weg findet keinen validierten Ersatz.

Die Korrektur schließt ausschließlich den nachgewiesenen nicht katalogfähigen
Compilation-Treffer aus: Der Code verlangt die exakte Nachricht, den
`INTERNAL_SERVER_ERROR`-Code, einen gültigen einzelnen Suchtrefferpfad und
einen tatsächlich null gesetzten Treffer. Alle Fehler der Antwort müssen diese
Bedingungen erfüllen. Andere Typen, Fehlerpfade oder gemischte Fehler bleiben
blockierend; EPG-, Auth-, Budget- und Metadatenprüfungen bleiben verbindlich.
Der Bericht zählt die ausgeschlossenen Compilation-Suchtreffer separat.

Der unabhängige Executor-Abbruch lautete
`Reusable canonical metadata is unavailable for movie:4513`. Planung und
Ausführung verwenden jetzt dieselbe standardmäßige Sieben-Tage-Frische.
Ein `canonicalReady`-Profilmarker ersetzt keinen tatsächlich verfügbaren
vollständigen Metadatensatz. Fehlt eine eingeplante Wiederverwendung bei der
Ausführung, lädt der vorhandene TMDB-Client die Identität innerhalb seines
normalen Requestbudgets nach. Fallbacks werden gezählt. Fehler, unvollständige
Metadaten und Budgetüberschreitungen bleiben vor dem Fan-out blockierend.

Lokale Prüfung: 935 Unit-Tests und Produktions-Build erfolgreich.
Produktiv bestätigt durch den [Wiederanlauf 38132987072](https://github.com/matthias-ennen/movie-hub/actions/runs/38132987072)
und die reguläre Fortschreibung vom 12.10.2026 einschließlich öffentlicher Rückprüfung.

## Joyn-Suchantwort und Wiederaufnahme (11.10.2026)

Der [Nachtlauf 38100293585](https://github.com/matthias-ennen/movie-hub/actions/runs/38100293585)
verarbeitete alle 56 EPG-Fenster, stoppte aber bei 55.033/56.544
Titelzuordnungen mit `JOYN_SOURCE_SCHEMA` in `titleSearch`. Die bisherige
Diagnose unterschied GraphQL-Fehler, ungültiges JSON und fehlende Pflichtfelder
nicht. Eine tatsächliche Schemaänderung ist deshalb noch nicht belegt.
Der [Folgelauf 38103517625](https://github.com/matthias-ennen/movie-hub/actions/runs/38103517625)
traf auf die noch aktive 15-Minuten-Pause. Der vollständige Live-Stand blieb erhalten.

Korrektur unter dem bestehenden Betriebsnachtrag #271/#315:

- Antwortdiagnosen unterscheiden JSON-, GraphQL- und Pflichtfeldfehler;
  bekannte GraphQL-Codes, Operation, Versuch und der begrenzte öffentliche
  EPG-Suchtitel werden im privaten Checkpoint gespeichert. Keine Rohantworten,
  Fehlermeldungen des Servers, URLs, Header, Tokens oder API-Schlüssel.
- Ungültiges JSON und ausschließlich bekannte temporäre GraphQL-Codes
  erhalten höchstens drei Versuche. Unbekannte/mischte GraphQL-Fehler und
  fehlende Pflichtfelder stoppen weiter sofort. Jeder Versuch zählt zum Budget;
  echte leere Trefferlisten bleiben erfolgreiche Suchantworten.
- Eine gespeicherte Schutzpause von höchstens 15 Minuten wird vor dem ersten
  Quellenabruf abgewartet. Längere Retry-After-Pausen und manuelle 403-Sperren
  werden nicht zurückgesetzt oder umgangen.
- Firebase-Erfolg richtet sich nach dem tatsächlichen Deploy, nicht nach
  erfolgreicher Authentifizierung. Antwortdiagnose und abgewartete Pause
  erscheinen im Bericht.

Die Wiederaufnahme und konsistente Veröffentlichung sind durch die oben
verlinkten vollständigen Datenläufe vom 11./12.10.2026 bestätigt.
Ein Code-Deploy allein bestätigt weiterhin keine neuen Quellenmengen.

## Einordnung und Abschlussstand 07.10.2026

Die heutigen Arbeiten sind ein von Matthias priorisierter Betriebsnachtrag
unter [#271 Quellenplattform](https://github.com/matthias-ennen/movie-hub/issues/271),
der den abgeschlossenen Joyn-Adapter #280 und den Betrieb aus #315 erweitert.
Dafür wurde kein neues eigenes Arbeitspaket-Issue angelegt. #280 und #315 werden
durch diesen Nachtrag nicht wieder geöffnet. Das aktuelle große Produktpaket
bleibt [#314 Mitteilungen](https://github.com/matthias-ennen/movie-hub/issues/314);
Der damals erste Umsetzungsschritt #380 ist inzwischen abgeschlossen;
aktuell stehen die Restabnahmen #381/#382 und anschließend #383 an.
Movie Hub Admin und seine spätere Logansicht bleiben getrennte Vorhaben.

Technisch umgesetzt und geprüft:

- [x] Joyn-Vollaufbau über 56 Fenster und 14 Tage erfolgreich veröffentlicht;
  127 Sender, 2.308 Titel und 28.419 Ausstrahlungen. Sieben Sender liefern im
  verwendeten Quellenstand weniger angefragte Kalendertage.
- [x] Waipu bleibt bei 228 Sendern, 3.446 Titeln und 46.698 Ausstrahlungen.
- [x] Dauerhafte Joyn-Checkpoints, gemeinsame TMDB-Verarbeitung, gespeicherter
  Quellenfehlerschutz und differenzierter Bericht umgesetzt.
- [x] Restore der rund 73,5 MB großen Joyn-Titeldatei mit eigener begrenzter
  Größenreserve geprüft; ein vorheriger Code-Deploy stoppte an der alten 64-MiB-Grenze.
- [x] Finaler [Code-Deploy 37603310094](https://github.com/matthias-ennen/movie-hub/actions/runs/37603310094)
  am 07.10.2026 um 11:52 Uhr Europe/Berlin erfolgreich. Alle fünf öffentlichen
  Endpunkte wurden nach Veröffentlichung rückgelesen und waren konsistent;
  Waipu- und Joyn-Quellengenerationen blieben identisch zum vorherigen gültigen Stand.
- [x] [CI 37603310141](https://github.com/matthias-ennen/movie-hub/actions/runs/37603310141):
  Web-Build, 837 Unit-Tests, 17 Firestore-Regeltests und Produktions-Audit erfolgreich.
  [Android-APK 37603310199](https://github.com/matthias-ennen/movie-hub/actions/runs/37603310199)
  ebenfalls erfolgreich. Reale lesende Joyn-Schnittstellenprobe erfolgreich.

Damals offener Betriebspunkt, aktualisiert am 12.10.2026:

- [x] Tägliche Fortschreibung beider Quellen mit normalen Budgets,
  Wiederherstellung/Sicherung der Checkpoints, zentraler TMDB-Verbraucherabschluss
  und konsistente öffentliche Rückprüfung durch den regulären Lauf vom 12.10.2026 belegt.
- [ ] Pünktlicher planmäßiger Start um 00:17 Uhr Europe/Berlin;
  am 12.10.2026 wurde eine Verzögerung von 182 Minuten gemessen.

Die Bestätigung stammt aus dem vollständigen regulären Datenlauf, nicht allein
aus einem Code-Deploy. Die vorhandene Überwachung prüft weiterhin Start und
Datenfrische; eine neue Überwachung wird dafür nicht angelegt. Diese technischen
Nachweise ersetzen keine manuelle Geräteabnahme eines Produktpakets.

## TMDB-Suchbudget 07.10.2026

Der erste Nachtlauf [37557495450](https://github.com/matthias-ennen/movie-hub/actions/runs/37557495450)
erreichte bei der Waipu-Titelzuordnung die interne Grenze von 4.000
TMDB-Suchrequests. Das war keine gemeldete TMDB-Quota oder HTTP-429-Sperre.
Die fehlende Waipu-Verbraucherbestätigung blockierte die Veröffentlichung.
Der Ersatzlauf [37561909988](https://github.com/matthias-ennen/movie-hub/actions/runs/37561909988)
nutzte den gesicherten Zwischenstand und veröffentlichte um 06:30 Uhr
Europe/Berlin erfolgreich 228 Sender, 3.446 Titel und 46.698 Ausstrahlungen.

Der Suchclient verwendet nun identische TMDB-Suchantworten innerhalb eines
Laufs wieder, ohne die programmspezifische Zuordnungsprüfung zu überspringen.
Die begrenzte Suchreserve steigt auf 6.000 Requests; Taktung, Backoff,
Detailbudget und Veröffentlichungssperren bleiben bestehen. Ein leerer oder
mehrdeutiger Suchtreffer wird wiederverwendet, ein fehlgeschlagener Abruf nicht.
Der nächste reguläre Nachtlauf muss die Wirkung unter realer Last bestätigen.

## Joyn auf 14 Tage erweitern (07.10.2026)

Matthias hat den gezielten Ausbau von Joyn auf die Waipu-Betriebsstufe beauftragt.
Die Quellenprüfung vom 07.10.2026 unterscheidet den realen 14-Tage-Abruf von
bereits veröffentlichten kanonischen Titeln. Der vorherige produktive Joyn-Stand
enthält 127 Sender, 399 Titel und 1.265 Ausstrahlungen mit etwa 31 Stunden
Vorschau. Die Erweiterung gilt erst nach erfolgreicher Datenaufbereitung und
öffentlichem Rücklesen als produktiv abgenommen.

Der neue Abruf verwendet `epgEventsV2(from, to)` mit Unix-Sekunden sowie
`start`/`end` und stabilen Programm-IDs. 56 Zeitfenster von je sechs Stunden
werden bei der beobachteten 1.000-Einträge-Grenze rekursiv geteilt. Ein voller
Antwortblock wird niemals als vollständig akzeptiert. Doppelte Grenzereignisse
werden anhand Sender, Programm-ID und Zeit entfernt. Die 127 LINEAR-Sender
bleiben die maßgebliche Liste; zusätzlich gelieferte Event-/On-Demand-Sender
werden ausdrücklich ausgeschlossen und gezählt.

Der Quellenbeleg für 07.–20.10.2026: 216 Anfragen, 80 Teilungen, 64.634
lineare Programme. 121 Sender liefern Daten bis zum letzten Tag. Sechs
Quellen haben kürzere Vorschauen: `spiegel-tv-action-crime-hd` und
`spiegel-tv-hd` je acht angefragte UTC-Kalendertage (bis 14.10.), `defa-hd` und
`himmlisches-kino-hd` je fünf (bis 11.10.),
`talk-now-hd` 13 (bis 19.10.) sowie `moviedome-family-hd` acht (bis 14.10.).
Über Mitternacht laufende Vortagsprogramme zählen dabei nicht als zusätzlicher
Tag des angefragten 14-Tage-Zeitraums. Diese Quellenlücken
werden im Bericht ausgewiesen; sie sind kein Beleg für Verlust durch Movie Hub.
Die Rohprogramme sind kein Bestand TMDB-zugeordneter Filme/Serien.

Joyn erhält einen separaten privaten Checkpoint mit allen Rohfenstern sowie
Zuordnungs-, Suchantwort- und Metadaten-Cache. Nahe Fenster werden nach sechs
Stunden, entfernte nach drei Tagen aktualisiert. Geänderte Senderlisten
invalidieren die Fenster. Ein beschädigtes Cache-/Checkpoint-Paar wird nicht
übernommen. Fortschritt wird auch bei ausgeschöpften Budgets gespeichert;
ein unvollständiger erster Aufbau kann mehrere Läufe brauchen. Er ersetzt
niemals den letzten vollständigen veröffentlichten Katalog. Matching-Antworten
werden sieben Tage, bestätigte Zuordnungen maximal 30 Tage wiederverwendet;
Titel, Untertitel, Beschreibung, Dauer und Matcher-Version bleiben Teil der
Zuordnungsevidenz. Mehrdeutige Entscheidungen und Fehler werden nicht als
bestätigte Zuordnung gespeichert.

Die bereits vollständigen kanonischen TMDB-Metadaten beider Live-Kataloge
werden gemeinsam genutzt. Ein öffentlicher Metadaten-Filter entfernt dabei
Ausstrahlungen, Senderdaten, Live-Providerkennungen und privaten Zustand; Joyns
EPG stammt unverändert nur aus Joyn. Neue kanonische Kandidaten invalidieren
negative Zuordnungen. Der Zuordnungslauf protokolliert jeweils nach 100
Programmen seinen Fortschritt und die tatsächliche Budgetnutzung.

Die begrenzten Reserven betragen 500 EPG-Anfragen, 6.000 TMDB-Suchanfragen,
3.600 Algolia-Anfragen, 100 Joyn-Seriendetails und 4.000 TMDB-Metadatenanfragen.
Das sind lokale Arbeitsgrenzen, keine behaupteten Anbieterquoten. Quellenabruf
und Suchanfragen bleiben getaktet. Im ersten Vollaufbau zeigt der Bericht
gegebenenfalls die gespeicherte Zwischenarbeit statt eines vorgetäuschten
vollständigen Ergebnisses.

Der [erste produktive Vollaufbau](https://github.com/matthias-ennen/movie-hub/actions/runs/37585989300)
hat alle 56 Fenster mit 216 Abrufen eingelesen, die Zuordnung aber nach
12.341 von 64.094 Programmen wegen der lokalen Klassifizierungsgrenze angehalten.
Der 25.212.457-Byte-Checkpoint wurde privat hochgeladen und per Prüfdownload
validiert. Der [Folgelauf](https://github.com/matthias-ennen/movie-hub/actions/runs/37589373824)
hat ihn erfolgreich wiederhergestellt. Die bisher veröffentlichten 399 Titel
und 1.265 Ausstrahlungen blieben erhalten; der 14-Tage-Aufbau war damit noch
nicht veröffentlicht. Fehlerberichte zeigen aktuelle Abrufzähler getrennt vom
letzten gültigen veröffentlichten Bestand.

Für den einmaligen Erstaufbau darf ein gezielter Push mit `[joyn-refresh]`
und `[joyn-bootstrap]` die Joyn-Klassifizierung auf maximal 18.000
Algolia-Abrufe und 500 Seriendetail-Abrufe begrenzen. Taktung, TMDB-Budgets,
Checkpoint und Veröffentlichungssperren ändern sich dabei nicht. Diese
Reserve gilt ausschließlich für diesen ausdrücklich markierten Push;
Zeitplanläufe verwenden auch bei unverändertem Commit wieder 3.600/100.

Joyn ist nun eigener Verbraucher des zentralen TMDB-Änderungslaufs und Teil
der deduplizierten kanonischen Titelqueue. Der Fan-out erhält Joyn-Sender,
Programm-ID, Ausstrahlungen und Wiedergaberouten. Vorhandene Folgentitel sowie
belegte Staffel-/Folgennummern werden im gemeinsamen Ereignis und den
Joyn-Ausstrahlungen erhalten; fehlende Nummern werden nicht erfunden. Die
Quelldaten-Vollständigkeit und Episodenabdeckung stehen für beide Anbieter im Bericht. Die echten gemeinsamen
App-Daten zeigen Quellenzeitstempel und Generationen; der Fixture-Merge-Test
wird separat gekennzeichnet. Vor dem Hosting-Deploy werden beide Quellen und
App-Indizes geprüft, anschließend wird die tatsächlich veröffentlichte
Generation aus allen fünf Endpunkten rückgelesen. Erst dann darf der zentrale
TMDB-Veröffentlichungsverbraucher bestätigen. Code-Deploys dürfen den vorherigen
vollständigen Quellenstand behalten; Datenläufe müssen den geprüften
14-Tage-Horizont nachweisen. Rollierende Bestandsrückgänge sind allein kein Alarm.

## Joyn-Veröffentlichung und Fehlerschutz (07.10.2026)

Der [abgeschlossene Aufbau](https://github.com/matthias-ennen/movie-hub/actions/runs/37593055944)
hat um 11:13 Uhr Europe/Berlin 127 Joyn-Sender, 2.308 Titel und 28.419
Ausstrahlungen veröffentlicht. Alle 2.308 Titel hatten vollständige
TMDB-Metadaten. Beide Quellen und die gemeinsamen App-Indizes wurden vor
und nach dem Hosting-Deploy geprüft. Der gemeinsame aktive Bestand betrug
4.365 Titel, davon 1.369 mit Waipu und Joyn. Sieben Sender hatten im
verwendeten Quellenstand weniger als 14 angefragte Kalendertage.

Der letzte Aufbau benötigte 2.982 Algolia-Abrufe und zwölf Seriendetailabrufe;
damit lag er bereits unter den normalen Reserven von 3.600/100. Die normale
nächtliche Aktualisierung bleibt begrenzt und muss mit dem jetzt gefüllten
Cache unter realer Last bestätigt werden. Die einmalige größere Reserve
wird nicht zum täglichen Standard.

Der produktive Joyn-Adapter schützt jetzt Authentifizierung, GraphQL-EPG,
Titel- und Episodensuche sowie Seriendetails gemeinsam. HTTP 403 sperrt
weitere automatische Abrufe bis zur manuellen Ursachenprüfung und einem
bewussten `npm run joyn:catalog -- --reset-circuit`. HTTP 429 speichert
`Retry-After` (Sekunden oder HTTP-Datum) als Pause; 401 und Schemafehler
pausieren mindestens 15 Minuten. Netzwerkfehler und HTTP 5xx werden maximal
dreimal versucht; danach wird ebenfalls eine Pause gespeichert. Jeder
Versuch zählt gegen das jeweilige HTTP-Budget. Quellenanfragen haben einen
30-Sekunden-Timeout. Eine Pause wird beim nächsten Lauf vor dem ersten
Quellenabruf geprüft und nach Ablauf automatisch aufgehoben.

`artifacts/joyn-sync/source-health.json` enthält Zähler, Fehlercodes,
Schutzstatus und seit 11.10.2026 begrenzte Antwortdiagnosen einschließlich
öffentlichem EPG-Suchtitel, keine Tokens, Schlüssel oder Rohantworten.
Es wird mit dem bestehenden privaten Joyn-Checkpoint
gesichert; auch ein Fehler vor dem ersten EPG-Fenster hat dafür einen
leeren, gültigen Fenster-Checkpoint. Alte und neue HTTP-/GraphQL-Fehler
werden weder als Suchantwort noch als negative Zuordnung wiederverwendet.
Gültige leere Suchergebnisse bleiben von technischen Fehlern getrennt.

Der Bericht nennt erfolgreiche wie fehlgeschlagene Budgets, technische
Fehler und Wiederholungen sowie Kandidatenmangel, Mehrdeutigkeit und
Vertrauensschwelle getrennt. Kürzere Vorschauen werden je Sender mit
Anzahl und letztem angefragtem UTC-Kalendertag aufgelistet. Alte Importwerte
bei einem Fehler vor dem neuen EPG-Abruf sind als letzter Import gekennzeichnet.
Ein verworfenes Programm wird weiterhin nicht pauschal als verlorener Film
oder verlorene Serie bezeichnet. Die Matching-Schwellen bleiben unverändert.

Beim ersten folgenden Code-Deploy wurde eine bisherige Restore-Grenze sichtbar:
Joyns vollständiger 14-Tage-Titelbestand überschritt die für einzelne
Tagesdateien vorgesehenen 64 MiB. Die Titeldatei hat jetzt wie bei Waipu eine
eigene Grenze von 256 MiB; einzelne Tage behalten 64 MiB und Manifeste 8 MiB.
Die tatsächliche entpackte Größe wird beim Einlesen des Streams begrenzt.
Der abgebrochene Restore hatte keine neuen Daten veröffentlicht.

## Aktueller Betrieb – Übergangsphase 30.11.2026

Die zentrale GitHub-Pipeline heißt `MovieHub Test Data Pipeline`. Workflow-Dateipfad, Run-Historie, Concurrency-Gruppe, Checkpoint- und Artefaktverträge bleiben absichtlich erhalten. Automatischer Datenzeittrigger und täglicher GitHub-Zeitplan-Watchdog sind pausiert. Der Watchdog bleibt manuell als historische Zeitplan-Diagnose aufrufbar. Die neue Bezeichnung allein stellt keine Testisolierung her: Der manuelle Full-Modus kann bis zur Cloud-Migration weiterhin Firebase produktiv aktualisieren, unter unveränderten Freigabe- und Readback-Gates. Künftige isolierte Testdaten und Cloud-Produktionsbetrieb sind noch umzusetzen. AP 00 prüft insbesondere Wiederanlauf nach längeren Pausen; kein stilles Aufweichen der Frische- und Budgetgrenzen.

### Historischer Betrieb vor der Pause

Der geplante `Deploy Firebase`-Datenlauf beginnt nominal um 00:17 Uhr
`Europe/Berlin`. Der GitHub-Watchdog prüft einmal täglich um 05:00 Uhr
`Europe/Berlin` einen echten Deploy und fünf veröffentlichte JSON-Endpunkte (Datenstatus, Waipu, Joyn, gemeinsamer Verfügbarkeitsindex und TV-Runtime).
Der einzelne Zeittrigger berücksichtigt Sommer- und Winterzeit direkt über
`timezone: Europe/Berlin`. Zusätzliche Prüfungen bei Deploy-Abschluss entfallen;
der Watchdog kann weiterhin bei Bedarf manuell gestartet werden.
Zusätzlich prüft eine tägliche, nur lesende
Chat-Überwachung um 06:00 Uhr unabhängig vom GitHub-Zeittrigger auf
Auffälligkeiten und meldet sie Matthias hier im Chat. Diese Prüfung läuft
außerhalb des GitHub-`schedule`-Triggers und kann deshalb auch einen vollständig
ausgebliebenen GitHub-Cron-Lauf erkennen. Sie ist bewusst ein zusätzlicher
Meldeweg und kein garantierter 24/7-Rufbereitschaftskanal.

Am 06.10.2026 wurde der Sollstart auf Wunsch von Matthias um drei Stunden
vorgezogen, um die tatsächliche GitHub-Startzeit zu vergleichen. Die UTC-Trigger
liegen nun bei 22:17 und 23:17 Uhr des UTC-Vortags; Gate, Zeitmessung und
Überwachung verwenden 00:17 Uhr Europe/Berlin. Anschließend wurde der
GitHub-Watchdog auf eine tägliche Prüfung um 05:00 Uhr vereinfacht. Die
Chat-Kontrolle um 06:00 Uhr und die übrige Datenaufbereitung bleiben unverändert.

## Privater Checkpoint

Der Code für einen separaten Cloud-Storage-Checkpoint wird nur aktiv, wenn die
GitHub-Repository-Variablen `MOVIE_HUB_CHECKPOINT_BUCKET` und
`MOVIE_HUB_DURABLE_CHECKPOINT_ENABLED=true` gesetzt sind. Matthias hat am
25.09. bestätigt, beide Variablen angelegt zu haben; die GitHub-Anbindung
kann ihre Werte nicht selbst lesen. Die Werte wurden im [echten Cache-Backfill vom 25.09.](https://github.com/matthias-ennen/movie-hub/actions/runs/36107543301)
als gesetzte Runner-Umgebung bestätigt. Beide echten Snapshots wurden
hochgeladen, geprüft und in einem geleerten Runner bitgenau wiederhergestellt.
Der reguläre Datenlauf #936 vom 03.10.2026 hat den produktiven Einsatz
inzwischen bestätigt: TMDB- und Waipu-Cloud-Checkpoint wurden vor dem Import
wiederhergestellt, der neue Waipu-Stand hochgeladen und geprüft, anschließend
auch der neue TMDB-Stand gespeichert und per `probe` validiert. Der
GitHub-Cache bleibt zusätzlich als Beschleuniger erhalten.

Der Waipu-Snapshot enthält das ganze `artifacts/waipu-sync/` einschließlich
`checkpoint.json` und Grid-/Programmdetailcache sowie die drei kuratierten
Dateien `match-decisions.json`, `detail-status.json` und `unresolved.json`.
Ein bloßer Slot-Checkpoint ohne Cache darf nicht übernommen werden. Der
TMDB-Snapshot enthält nur `state.json` und optional `last-run.json` nach dem
Commit; nicht bestätigte `state.next.json` und `run.json` werden bei der
Wiederherstellung verworfen.

Vor dem Hochladen werden Pfade, Dateitypen und Checkpoint-Schemata geprüft.
Jeder Snapshot liegt unter einem neuen unveränderlichen Objektnamen; erst
danach wird `latest.json` mit Größe und SHA-256-Prüfsumme umgestellt. Vor dem
Import wird ein vorhandener Snapshot in einen temporären Ordner geladen,
geprüft und dann in den GitHub-Runner übernommen. Fehlt der erste
Cloud-Snapshot, bleibt der wiederhergestellte GitHub-Cache als Bootstrap.
Ein vorhandener, aber beschädigter Snapshot bricht den Import ab. Der zuletzt
gültig veröffentlichte Katalog bleibt in Firebase Hosting erhalten.

Der [vollständige Lauf vom 24.09.](https://github.com/matthias-ennen/movie-hub/actions/runs/35963254188)
speicherte 28.221.837 Byte komprimierte Waipu-Daten und 370.098 Byte
TMDB-Daten. Diese Größen sind ein Messwert, keine zugesicherte Obergrenze.

## Bucket, Rechte und Aufbewahrung (25.09.2026)

Der eigene Bucket `movie-hub-62459-nightly-checkpoints` liegt in
`europe-west1`, verwendet `STANDARD`, einheitlichen Bucket-Zugriff und
`public_access_prevention: enforced`. Das GitHub-WIF-Dienstkonto
`github-movie-hub-deploy@movie-hub-62459.iam.gserviceaccount.com`
hat `roles/storage.objectUser` direkt auf diesem Bucket. Die bei Erstellung
vorhandenen Standardbindungen für Projekt-Viewer, -Editoren und -Owner
bestehen ebenfalls; sie sind keine öffentliche Freigabe.

Soft Delete schützt gelöschte Objekte sieben Tage (`604800` Sekunden).
Eine Lifecycle-Löschregel ist bewusst noch nicht gesetzt: Eine pauschale
Altersregel würde auch den aktuellen `latest.json`-Zeiger löschen, wenn
der Datenlauf längere Zeit pausiert. Solange alte unveränderliche Archive
nicht gezielt bereinigt werden, wächst die Speicherung täglich. Nach den
Messwerten vom 24.09. wären 30 tägliche Snapshots ungefähr 0,86 GB
komprimierte Nutzdaten; dieser Wert kann steigen. Reiner Standardspeicher
liegt in dieser Größenordnung voraussichtlich im Centbereich pro Monat,
zuzüglich Operationen, Downloads und Soft-Delete-Daten (siehe
[Google Cloud Storage Pricing](https://cloud.google.com/storage/pricing)).
Die Objektanzahl und Kosten nach dem ersten Monat prüfen. Eine spätere
Bereinigung muss den aktuellen Zeiger **und das von ihm referenzierte Archiv**
sicher erhalten.

Der isolierte [GitHub-Test vom 25.09.](https://github.com/matthias-ennen/movie-hub/actions/runs/36105491904)
hat mit genau diesem WIF-Dienstkonto zwei kleine Objekte unter
`checkpoint-probe/` geschrieben, gelesen, in eine neue lokale Datei
wiederhergestellt, bytegleich verglichen und gelöscht. Der WIF-Provider
lehnte den früheren Pull-Request-Test wegen seiner Attribute-Bedingung ab;
diese Schutzregel wurde nicht gelockert. Der begleitende
[Code-Deploy](https://github.com/matthias-ennen/movie-hub/actions/runs/36105491862)
übersprang TMDB- und Waipu-Import sowie alle produktiven Cloud-Checkpoint-
Schritte. Der Test beweist noch keinen echten Waipu-/TMDB-Restore.

## Erster echter Cloud-Snapshot und Restore (25.09.2026)

[PR #322](https://github.com/matthias-ennen/movie-hub/pull/322) ergänzt einen
separaten, auf `main` ausgeführten [Backfill-Lauf](https://github.com/matthias-ennen/movie-hub/actions/runs/36107543301).
Er stellte exakt die GitHub-Caches des erfolgreichen
[Nachtlaufs #402](https://github.com/matthias-ennen/movie-hub/actions/runs/36101645871)
wieder her (`waipu-curated-228-v1-36101645871-1` und
`tmdb-changes-v1-36101645871-1`). Der Lauf prüfte beide Repository-Variablen,
die Cache-Treffer und erforderlichen JSON-Zustände, authentifizierte sich mit
dem bestehenden WIF-Dienstkonto und lud beide vollständigen Gruppen hoch.
Die Archive hatten 32.802.779 Byte (Waipu) und 193.226 Byte (TMDB). `probe`
lud beide realen Cloud-Objekte zurück und prüfte Prüfsumme und Schema.
Anschließend löschte der Lauf ausschließlich seine lokalen Runner-Kopien,
lud beide Cloud-Snapshots erneut per `restore` und prüfte die SHA-256-Werte
der erforderlichen und vorhandenen optionalen Quelldateien: bytegleich.

Der isolierte Lauf hat keinen Waipu-/TMDB-Import und keine Firebase-Publikation
ausgelöst. Der zugehörige
[Code-Deploy #405](https://github.com/matthias-ennen/movie-hub/actions/runs/36107543258)
war erfolgreich und übersprang wie vorgesehen den Datenimport. Die Proben
belegen echte, private Cloud-Archive und technischen Restore.

Der reguläre [Nachtlauf #936 vom 03.10.2026](https://github.com/matthias-ennen/movie-hub/actions/runs/37103439823)
hat diesen Pfad inzwischen auch produktiv bestätigt: Restore, neue
Waipu-/TMDB-Snapshots und die anschließenden Prüfdownloads liefen erfolgreich.

## Freigabe zur Aktivierung

1. **Erledigt:** eigenen privaten Bucket mit Schutz, Standort,
   Aufbewahrungs- und Kostenentscheidung bereitstellen.
2. **Erledigt:** dem bestehenden GitHub-WIF-Dienstkonto Objekt-Lese- und
   Schreibrechte nur auf diesem Bucket geben; keine Schlüsseldatei ablegen.
3. **Erledigt:** Konfiguration und IAM lesen sowie isolierten Upload,
   Download und Wiederherstellungstest ohne Datenimport bestehen.
4. **Erledigt:** Repository-Variablen im echten Runner nachweisen;
   beide gespeicherten Caches aus dem Nachtlauf exakt laden, echte
   Cloud-Snapshots hochladen und per `probe` herunterladen und prüfen.
5. **Erledigt:** beide Archive nach Löschung des lokalen Runner-Caches
   wiederherstellen und Ausgangsdateien bytegleich vergleichen.
6. **Erledigt:** regulärer Lauf #936 hat automatischen Cloud-Restore,
   frische Waipu-/TMDB-Uploads und beide anschließenden `probe`-Schritte
   erfolgreich ausgeführt; veröffentlichte Datenfrische wird weiterhin
   getrennt vom Workflowstatus kontrolliert.

Ein Wechsel des eigentlichen Imports auf Cloud Run Jobs/Cloud Scheduler ist
erst nach Messung von GitHub-Verzögerungen, Laufzeiten, IAM-Aufwand und
laufenden Kosten zu entscheiden. Der Datenaufbereitungscode bleibt im
Repository; GitHub übernimmt weiter Versionsverwaltung und CI/CD.

## Watchdog-Korrektur 03.10.2026

Der reguläre Lauf #936 veröffentlichte einen intern vollständig validierten
Waipu-Bestand mit 228 Sendern, 3.441 Titeln und 45.790 Ausstrahlungen. Die
14 veröffentlichten Tagesdeskriptoren summierten sich exakt auf 45.790.
Der Watchdog meldete trotzdem fälschlich
`Waipu-Tagesbestand inkonsistent`, weil seine externe Prüfung starr einen
zusätzlichen leeren Vortags-Descriptor erwartete.

Die 06:00-TV-Tageslogik erzeugt einen Vortags-Descriptor aber nur dann, wenn
im veröffentlichten Horizont tatsächlich eine passende Ausstrahlung diesem
TV-Tag zugeordnet wird. Die externe Gesundheitsprüfung akzeptiert deshalb
jetzt die tatsächlich veröffentlichten, sortierten und eindeutigen
Tagesdeskriptoren innerhalb des zulässigen Horizonts und verlangt weiterhin,
dass deren Summe exakt dem veröffentlichten Broadcast-Zähler entspricht.
Dubletten, unsortierte Schlüssel, ungültige Zähler oder eine abweichende Summe
bleiben Fehler.

Die starke GitHub-Schedule-Verzögerung wird weiterhin separat als
`delayed` ausgewiesen. Ein verspäteter, aber vollständig veröffentlichter
Datenstand ist damit Warnung statt fälschlicher Datenintegritätsfehler.
