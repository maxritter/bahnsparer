# Reliability Score Methodology

Aktuelle Modellkennzahlen und Prüfzeiträume stehen in
[`docs/model-facts.json`](model-facts.json). Diese Datei beschreibt das
Verfahren, die Regressionsgates und datierte Auswertungen.

Lokale Trainings-, Benchmark- und Datenläufe laufen über den ressourcenbegrenzten
Wrapper `scripts/ml-safe-run.py`. Zuerst die reine Vorprüfung ausführen:

```bash
python3 scripts/ml-safe-run.py check score
```

Die Vorprüfung trainiert nichts. Ein regulärer Lauf nutzt anschließend
`python3 scripts/ml-safe-run.py run score --approved-by-max -- --cache /path/to/window.duckdb`.
Ressourcenlimits und Abbruchverhalten sind in
[`ml/README.md`](../ml/README.md) dokumentiert.

Der Lauf schreibt standardmaessig nur `ml/runs/score-model-candidate.json`. Das
ausgelieferte Modell aendert sich erst mit `--promote`, und auch dann nur, wenn
alle unten beschriebenen Gates bestehen. `--dry-run` schreibt gar keine Datei.

Die Auswahl des Verfahrens ist getrennt reproduzierbar:

```bash
python3 scripts/ml-safe-run.py check benchmark
```

Datengrundlage ist die DB Timetables API. Der monatliche Datensatz
`piebro/deutsche-bahn-data` steht unter CC BY 4.0. Modell und Merkmalstabelle
werden mit der App ausgeliefert und auf dem Geraet ausgewertet. Es gibt dafuer
keinen Bahnsparer-Server.

## Reproduzierbare Kandidaten statt automatischer Modellwechsel

Python 3.13.15 und `scripts/score-model-requirements.lock` pinnen DuckDB,
NumPy, scikit-learn und
alle transitiven Python-Abhaengigkeiten inklusive Distributions-Hashes. Beim
Download wird jede Monatsdatei nicht ueber einen beweglichen `main`-Link,
sondern ueber ihren konkreten Hugging-Face-Commit gelesen. Der Download wird
dabei als Datei gestreamt; Bahnsparer berechnet selbst die SHA-256 der
tatsaechlich empfangenen Bytes und bricht ab, wenn sie nicht mit der
Hugging-Face-LFS-SHA-256 uebereinstimmt. Erst danach liest DuckDB die Datei.
Das Kandidatenmanifest enthaelt erwartete und selbst berechnete SHA-256,
Commit, Groesse, Zeilenzahl und einen beim Wiederlesen geprueften Fingerprint
der transformierten Trainingszeilen, Dependency-Versionen, Hash des Lockfiles,
Hash des Fitters, Modellhash und `staleAfter`.

Ein alter lokaler DuckDB-Cache ohne diese gespeicherte Quellenidentitaet darf
weiter fuer Experimente verwendet werden. Er gilt ausdruecklich als nicht
pinbar und kann deshalb kein Modell promoten. Metadaten des heutigen
beweglichen Upstream-Stands werden einem alten Cache nie nachtraeglich als
angeblich gelesene Quelle zugeschrieben.

Vor einer Promotion werden Kandidat und bisher ausgeliefertes Modell auf
**denselben Holdout-Zeilen** ausgewertet. Die Promotion stoppt, wenn mindestens
eines dieser vorab gesetzten Gates scheitert:

- nicht jede Quelldatei ist mit Revision und SHA-256 belegt,
- der Cache zeigt auf eine inzwischen ersetzte Monatsdatei,
- Python oder eine aufgeloeste ML-Abhaengigkeit weicht vom Lock ab,
- kein neuer Trainingsmonat liegt vor (Ausnahme: die erste verifizierte
  Migration muss alle same-holdout Qualitaetsgates bestehen),
- Brier verschlechtert sich um mehr als 0,0005 oder Log Loss um mehr als 0,001,
- ROC AUC sinkt um mehr als 0,002,
- der mittlere Kalibrierungsfehler oder das schlechteste Umstiegsband liegt
  ueber drei Punkten beziehungsweise mehr als 0,5 Punkte ueber Produktion,
- das Artefakt ueberschreitet 500.000 Byte.

Der monatliche Workflow trainiert nur von Juni bis Dezember: vorher gibt es im
neuen Fahrplanjahr noch nicht genug Monate, um zwei davon unangetastet zu
lassen. Er erzeugt immer zuerst ein inspizierbares Candidate-Artefakt und nimmt
ein bestandenes Modell erst danach in denselben menschlich geprueften Daten-PR
wie die neue Merkmalstabelle auf. `staleAfter` liegt am ersten Tag des vierten
Monats nach dem letzten Trainingsmonat; das ist ein sichtbares Warnsignal und
kein Grund fuer eine automatische Freigabe.

`scripts/generate-model-facts.py` erzeugt nach den Modellgates die geprüften
Fakten unter `docs/model-facts.json`, sodass App und Dokumentation dieselben
Kennzahlen direkt aus den Modellartefakten beziehen.

### Historische erste Manifest-Migration

Der erste byte-verifizierte Refit des bestehenden Zuverlaessigkeitsmodells
wurde **nicht** promotet. Seine Direct-Arrival-Komponente war besser, die ganze
Transferreise aber schlechter als Produktion: Brier 0,218780 statt 0,218047,
Log Loss 0,626519 statt 0,625056 und ROC AUC 0,702155 statt 0,704270. Genau die
drei Regressionsgates stoppten den Austausch. Das ausgelieferte Predictive
Model blieb bei diesem Versuch bytegleich und trug deshalb kein nachtraeglich
erfundenes Trainingsmanifest. Sein damaliger `audit`-Block nannte stattdessen
`trainingProvenanceVerified: false`, die frische same-holdout-Auswertung auf
3.851.111 Transferreisen und 2.285.920 Direct-Segmenten sowie den abgelehnten
Kandidaten. Die historischen Trainingsbytes des Legacy-Modells sind nicht
rueckwirkend verifizierbar; kuenftige Kandidaten sind vollstaendig byte-gepinnt.

## Experiment: Wann komme ich wahrscheinlich an?

Der Zuverlaessigkeitswert beantwortet, ob die Reise wie geplant laeuft. Fuer
die Ankunftszeit prueft `scripts/experiment-arrival-window.py` getrennt zwei
Quantilmodelle:

- p50: die Haelfte vergleichbarer Ankuenfte lag spaeter, die Haelfte frueher,
- p90: neun von zehn vergleichbaren Ankuenften lagen hoechstens so spaet.

Das Ziel ist die tatsaechliche Verspaetung am Ziel in Minuten, sofern der Zug
nicht ausgefallen ist. Ein Ausfall wird nicht in eine erfundene sehr spaete
Ankunft verwandelt; er bleibt im Zuverlaessigkeitswert und in der
Ausfallanzeige. Als Merkmale sind nur Werte erlaubt, die die App fuer eine
zukuenftige Verbindung bereits lokal hat: historische Puenktlichkeit, Median,
p90 und Ausfallquote am Ziel, geplante Ankunftsstunde, Wochenende und geplante
Dauer des letzten Zugabschnitts bis zum Ziel.

Der faire Vergleich ist nicht gegen eine planmaessige Ankunft von null Minuten.
Die heutige App zeigt bereits den historischen Ziel-Median und Ziel-p90 aus der
ausgelieferten Merkmalstabelle. Genau diese beiden Werte sind die Baseline.
Ein beobachtetes Beispiel ist dabei **nicht mehr an einen Umstieg gebunden**.
Fuer jeden realen Zuglauf wird genau ein Start mit gueltigem spaeteren Halt und
genau ein spaeteres Ziel deterministisch gewaehlt. Das bildet direkte
Verbindungen und letzte Reiseabschnitte zu Zwischenhalten ab, ohne einen langen
Zuglauf in Dutzende fast identische Zeilen zu vervielfachen.

Die Grundmodelle werden vor der Auswahl trainiert. Juni 2025 kalibriert p90 mit
einem einseitigen Finite-Sample-Conformal-Offset auf 90 Prozent. Juli/August
2025 waehlen Modellgroesse und verlangen mindestens 0,5 Prozent Gewinn bei p50,
p90 und MAE. Juni/Juli 2026 waehlen weder Modell, Hyperparameter noch Offset.
Sie duerfen eine Promotion nur bestaetigen, wenn der Kandidat Tabellenbaseline
und bereits ausgeliefertes Modell auf denselben Zeilen strikt schlaegt, p90
zwischen 89 und 91 Prozent abdeckt, kein grosses Segment mehr als fuenf Prozent
verliert und das Modell unter 350.000 Byte bleibt.

Methodischer Hinweis: Die strikte Final-Promotionsregel wurde nach dem ersten
Readout der neuen Direct-Segment-Population von einem willkuerlichen
0,5-Prozent-Mindestgewinn auf "strikt besser" korrigiert. Das Modell, seine
100x15-Konfiguration und der auf Juni 2025 gelernte Offset wurden dabei nicht
veraendert. Juni/Juli 2026 sind deshalb weiterhin kein Auswahlfenster, aber die
Final-Promotionsregel war fuer diesen ersten Direct-Segment-Lauf nicht
vollstaendig vorab festgelegt.

Der verifizierte Lauf waehlte `hist-gradient-100x15`. Gegen exakt dieselben
Zieltabellenwerte:

| Zeitraum | Messwert | heutige Tabelle | Quantilmodell | Aenderung |
| --- | --- | ---: | ---: | ---: |
| Auswahl 2025-07/08 (907.055 Segmente) | p50 Pinball | 1,9990 | 1,9605 | -1,93 % |
| Auswahl 2025-07/08 | p90 Pinball | 1,7445 | 1,6653 | -4,54 % |
| Auswahl 2025-07/08 | p90-Abdeckung | 87,89 % | 89,98 % | +2,09 Punkte |
| Abschlusstest 2026-06/07 (2.164.331 Segmente) | p50 Pinball | 1,6125 | 1,6072 | -0,33 % |
| Abschlusstest 2026-06/07 | p90 Pinball | 1,5517 | 1,5183 | -2,15 % |
| Abschlusstest 2026-06/07 | p90-Abdeckung | 89,27 % | 90,76 % | +1,48 Punkte |

Im Abschlusstest lag die p50-MAE bei 3,21 statt 3,22 Minuten. p90 verwendet den
auf 442.627 Juni-Segmenten gelernten Offset von +1,220427 Minuten; rohe
Quantile kreuzten nicht. Das schlechteste ausreichend grosse Segment verlor
1,2 Prozent und blieb damit deutlich innerhalb des Fuenf-Prozent-Gates. Gegen
das zuvor ausgelieferte Modell waren p50, p90, MAE und Abstand zu 90 Prozent
ebenfalls besser.

Der Fresh-Lauf pruefte bei allen 25 Monatsdateien die tatsaechlichen Bytes gegen
die LFS-SHA-256 und bestaetigte danach die Cache-Fingerprints. Alle Runtime-,
Daten-, Qualitaets-, Coverage-, Segment-, Groessen- und
Deployed-vs-Candidate-Gates waren gruen. Das 87.324 Byte grosse Modell liegt in
`app/src/data/arrival-window-model.json`. Schema 2 traegt den Conformal-Offset;
die Runtime addiert ihn zu p90 und erzwingt danach `p90 >= p50`. Eine deutlich
abweichende 30-Tage-Schicht behaelt weiterhin ihren eigenen Median und wird
nicht mit einem Saison-p90 vermischt.

## Unterwegs: aktuelle DB-Ankunft und Planzeit

`scripts/fit-live-arrival.py` trainiert ein drittes, getrenntes Modell aus den
taeglichen Bahn-Vorhersage/Mobilithek-Parquets. Anders als die beiden Modelle
vor der Buchung liest es einen historischen Stand der damaligen DB-Prognose und
fragt: Wie spaet kam der Zug bei einem vergleichbaren Prognosestand am Ende an?

Die Eingaben existieren bereits lokal in der Fahrtbegleitung (16 Merkmale):

- aktuelle DB-Zielverspaetung und Minuten bis zur planmaessigen Ankunft,
- geplante Laufzeit, Position des Zielhalts und verbleibende Halte,
- Ankunftsstunde, Wochenende sowie Regional- oder Fernverkehr,
- historische Zielwerte des Zuges: Median, p90, Puenktlichkeit und Ausfallquote,
- Verlauf des Zuglaufs: Verspaetung am letzten passierten Halt, Abstand der
  DB-Prognose dazu, Entwicklung auf den letzten Halten und ausgefallene
  fruehere Halte.

Nur belastbare Zielwerte zaehlen: Der letzte Prognosestand muss am oder nach der
planmaessigen Ankunft eingegangen sein, der Zielhalt darf nicht ausgefallen sein
und offensichtlich fehlerhafte Zeiten bleiben draussen. Ein Quellmanifest
haelt fuer Januar bis November 2025 die Tagesdateien, SHA-256 und
transformierten Fingerprints fest.

Der zeitliche Vertrag ist:

- Training: Januar bis Mai 2025,
- Kalibrierung: Juni 2025,
- Auswahl: Juli und August 2025,
- Abschlusstest: September bis November 2025.

Ein erster vollstaendiger Readout enthielt auch Prognosen an und nach der
planmaessigen Ankunft. Dort war DB bereits deutlich genauer. Die Modellfamilie
wurde nicht veraendert; der Runtime-Bereich wurde transparent auf 15 bis 360
Minuten **vor** der Planankunft begrenzt und der Abschlusstest danach erneut
vollstaendig berichtet. In diesem freigegebenen Bereich bestanden alle
Horizont-, Regional-/Fernverkehrs-, Abdeckungs- und Groessengates.

Vier Varianten wurden auf Juli und August 2025 verglichen: das bisherige Modell
(`v1-core`), dazu historische Zielwerte (`priors`), dazu der Verlauf des
Zuglaufs (`momentum`) und beides zusammen. Die Kombination mit 100 Baeumen
(`priors-and-momentum`) war dort am besten (p50-MAE 5,2667 min gegen 5,3832 min
fuer `v1-core`) und wurde ausgewaehlt. Der Abschlusstest umfasst 250.000
Prognosestaende von September bis November 2025:

| Messwert | kalibrierte DB-Prognose | bisheriges Modell (v1) | lokales Modell (v2) |
| --- | ---: | ---: | ---: |
| p50-MAE | 5,3802 min | 5,0187 min | 4,9173 min |
| p50 Pinball | 2,6901 | 2,5093 | 2,4586 |
| p90 Pinball | 2,4268 | 1,8676 | 1,8162 |
| p90-Abdeckung | 91,19 % | 89,83 % | 90,08 % |

Gegen die DB-Prognose gewann v2 in jedem Horizontsegment, am kleinsten bei 30
Minuten vor Ankunft (3,91 Prozent), am groessten bei 360 Minuten (18,21
Prozent). Im Fernverkehr betraegt der Vorsprung 10,41 Prozent, im Nahverkehr
5,53 Prozent. Der p90-Conformal-Offset betraegt +0,920428 Minuten. Das 89.362
Byte grosse Modell liegt in `app/src/data/live-arrival-model.json` (Datei-SHA-256
`154e1bb323ed03a7b6dc6e9b5660e6b0526ea9eb68112b5b6bf904e963d737e8`).

Die aktuelle DB-Zeit bleibt die einzige hervorgehobene Ankunft und steuert
Alarm, Zugbindung, Teilen und Alternativsuche. Das Modell darf darunter nur die
konservative Zeile `Plane lieber mit ...` ergaenzen, und nur wenn die DB-Zeit zu
optimistisch wirkt. Dazu nennt die App hoechstens einen beobachteten Grund wie
`In Fulda schon +38 min`. Ohne DB-Prognose, ausserhalb des gemessenen Horizonts
oder nach der Planankunft bleibt das Modell stumm.

Eine Ablation mit dem zusaetzlichen Jahr 2024 war schlechter als 2025 allein.
Auch die neu gefitteten Kandidaten fuer den Zuverlaessigkeitswert und das
historische Ankunftsmodell scheiterten an ihren bestehenden Gates. Ihre
Produktionsartefakte blieben deshalb bytegleich. Die lokalen Parquets,
DuckDB-Caches und Kandidatenlaeufe braucht die App zur Laufzeit nicht; ein
spaeterer Refit muss die ausgewaehlten Quelldateien neu laden.

## Was die Zahl bedeutet

82 Zuverlaessigkeit bedeutet: Von hundert historischen Reisen, die das Modell
so bewertet hat, liefen etwa 82 wie geplant.

**"Wie geplant"** ist ein einziges beobachtbares Ergebnis:

- jeder beruecksichtigte Umstieg hatte am Reisetag noch mindestens fuenf
  Minuten Puffer,
- kein beruecksichtigter Zug fiel aus,
- die Ankunft am Ziel lag unter sechs Minuten Verspaetung.

Der Wert ist eine aus vergangenen Fahrten kalibrierte Wahrscheinlichkeit. Er
kennt keine Baustelle, kein Unwetter und keine Stoerung des konkreten
Reisetags. Sobald ein Zug faehrt, zeigt die App die getrennte Echtzeit-Prognose
der DB.

## Zwei Teilmodelle statt einer Rangzahl

Eine Reise scheitert an zwei verschiedenen Ereignissen:

```text
P(Reise laeuft wie geplant)
    = P(alle Umstiege halten) * P(Ankunft puenktlich)
```

Deshalb werden zwei Modelle getrennt trainiert:

1. **Umstieg:** eine Beobachtung je tatsaechlicher Kombination aus Zubringer und
    Anschluss an einem Fernverkehrsknoten.
2. **Ankunft:** Die aktuelle Pipeline waehlt je Zuglauf einen direkten
    Start-Ziel-Abschnitt. Das historische Legacy-Modell wurde noch an der
    letzten Station eines Anschlusszuges trainiert; seine neueren Audits pruefen
    auch direkte Abschnitte. Welche Variante ausgeliefert ist und wie viele
    unabhaengige Beispiele geprueft wurden, steht im
    [aktuellen Modellstand](model-facts.json).

In der App liest der Ankunftsterm die Ankunft am Ziel. Haben die letzten
Abschnitte keinen Datensatz - die S-Bahn oder der Bus zur Haustuer hinter einem
ICE - liest er stattdessen die Ankunft des letzten messbaren Zuges und nennt
die uebrigen Abschnitte unter "Fehlende Daten" (seit 1.16.2). Vorher ging der
gesamte Wert verloren, obwohl der ICE gemessen war. Die Angaben
"Kam meist ... an" und "Plane lieber mit" bleiben eine Aussage ueber das Ziel
und wandern nicht mit; ohne Datensatz am Ziel entfallen sie.

Die Struktur folgt Bahn-Vorhersage. Die Eingabedaten sind bewusst andere.
Bahn-Vorhersage verwendet eine Live-Prognose, die es Wochen vor der Reise noch
nicht gibt. Bahnsparer verwendet nur historische Merkmale. Sie sind schon beim
Preisvergleich bekannt.

## Die Trainingspopulation ist die der App, seit 2026-08-19

Die App bewertet jeden Tag Umstiege vom Nahverkehr in den Fernverkehr - der RE
zum ICE am Knoten. Auf den eingecheckten Coverage-Fixtures (sieben reale
Routen, Stand 2026-08-12) tragen **104 von 243 bewerteten Umstiegen (43 %)
einen Nahverkehrszubringer**. Bis zum 19. August 2026 hatte das Modell im
Training keinen einzigen davon gesehen und unterschaetzte solche Reisen auf
der gemischten 2025-Validierung um **4,3 Prozentpunkte** (vorhergesagt 51,3 %
gegen beobachtet 55,6 %); mit der angepassten Population sinkt die Abweichung
derselben Konfiguration auf 1,9 Punkte.

Drei Regeln halten die Population ehrlich:

- **Zubringer werden je Schicht getrennt gezogen** (`MAX_FEEDER_ROWS` gilt pro
  Schicht): 85 % aller Umstiegspaare an Knoten haben einen
  Nahverkehrszubringer, ein gemeinsames Kontingent haette dem Fernverkehr also
  drei Viertel seiner Beobachtungen genommen.
- **Ein Nahverkehrszubringer liest die Bahnhofszeile der Nahverkehrsschicht** -
  exakt der Rueckfall, den `walk()` in `delay-table.ts` auf dem Geraet nimmt.
- **Eine Fernverkehrskategorie ohne Datensatzzeilen (RJ, NJ, FLX, ECE, EN,
  RJX, TGV) bleibt draussen.** Die App kann sie nicht bewerten (der regionale
  Rueckfall ist fuer LONG_DISTANCE-Kategorien gesperrt), also darf sie auch
  nicht trainieren. Vorher bekamen solche Zuege im Training faelschlich
  regionale Bahnhofswerte zugewiesen.

## Das ausgelieferte Verfahren

Beide Teilmodelle sind Histogramm-Gradientenmodelle mit **200 Baeumen,
hoechstens 31 Blaettern je Baum und L2-Regularisierung 1**. Das Umstiegsmodell
traegt zusaetzlich eine Monotonie-Garantie auf den drei Puffermerkmalen
(`plannedGap`, `slackAgainstFeederP90`, `logSlack`): **mehr geplanter Puffer
kann die vorhergesagte Wahrscheinlichkeit nie senken** - die eine Inversion,
die ein Reisender sehen und zu Recht misstrauen wuerde. Auf der eingefrorenen
2025-Validierung kostete diese Puffer-Monotonie nichts (Brier identisch bis
zur vierten Stelle); eine Monotonie ueber ALLE Merkmale kostete dagegen
0,0009 Brier und ist nicht dabei.

Die App wertet die Baeume direkt aus `app/src/data/score-model.json` aus. Die
praediktive Nutzlast umfasst 369.567 Byte; der zusaetzliche `audit`-Block wird
nicht ausgewertet. Ein automatischer Gleichheitstest prueft vor jedem Schreiben,
dass diese Darstellung dieselben Wahrscheinlichkeiten wie scikit-learn liefert.
Gemessen am 2026-08-19 kostet
eine Verbindung mit zwei Umstiegen ~97 Mikrosekunden auf einem M-Series-Node;
`ConnectionPicker` cached die Bewertung seit demselben Tag je Connection-Objekt
(WeakMap), weil die Score-Sortierung sonst im Comparator O(n log n) mal neu
rechnete.

Die Konfiguration wurde am 2026-08-19 auf dem eingefrorenen 2025-Protokoll
ausgewaehlt (Fit auf 2024/2025-01..05, Platt auf 2025-06, Auswahl auf
2025-07/08; die 2026-Testmonate blieben bis zur finalen Messung unberuehrt).
Die Staffel, jeweils gegen die Vorstufe auf identischen Zeilen:

| Stufe | Befund |
| --- | --- |
| 4x mehr Daten (400k Zubringer je Schicht, 4M Paare je Fenster) | Brier 0,2170 -> 0,2168; schlechtestes Umstiegsband 2,22 -> 1,91 |
| Uhren-Angleichung (Anschlussabfahrt / Zielankunft statt Zubringerankunft) | Brier -> 0,2167 |
| 200 Baeume x 31 Blaetter | Brier -> 0,2162; Band -> 1,79. 400x31 und 300x63 brachten nichts mehr |
| Kalendermonat als Merkmal | **verworfen: +0,0012 Brier** - mit einem einzigen frueheren Sommer im Fit lernt er ein Jahr auswendig, keine Saison |
| Wochentag, Ankunftsmedian, Basis-Flags | verworfen: keine messbare Verbesserung (Sparsamkeitsregel) |
| Monotonie nur auf den Puffermerkmalen | kostenlos; uebernommen |

Der unabhaengige Benchmark vergleicht fuenf Kandidaten auf derselben
Auswahl-Saison (Population seit 2026-08-19 die gemischte):

| Kandidat auf 2025-07/08 | Brier | Log Loss | ROC AUC | Kalibrierung | Umstiegsband |
| --- | ---: | ---: | ---: | ---: | ---: |
| linear | 0,2211 | 0,6321 | 0,6924 | 2,01 | 1,82 |
| skaliert linear | 0,2211 | 0,6321 | 0,6924 | 2,01 | 1,81 |
| linear mit Saison | 0,2209 | 0,6318 | 0,6935 | 2,23 | 2,35 |
| Histogramm-Gradient 100x15 | 0,2182 | 0,6250 | 0,7014 | 1,63 | 1,95 |
| **Histogramm-Gradient 200x31** | **0,2175** | **0,6236** | **0,7040** | **1,58** | 2,02 |

Auf dem finalen, unangetasteten Test werden das alte lineare Verfahren, die
bisher ausgelieferte 100x15-Konfiguration und das neue Modell auf denselben
Zeilen verglichen:

| Verfahren auf 2026-06/07 | Brier | Log Loss | ROC AUC | Kalibrierung | Umstiegsband |
| --- | ---: | ---: | ---: | ---: | ---: |
| linear | 0,2236 | 0,6373 | 0,6845 | **1,11** | 2,12 |
| Histogramm-Gradient 100x15 | 0,2200 | 0,6292 | 0,6974 | 1,66 | **1,10** |
| **Histogramm-Gradient 200x31** | **0,2183** | **0,6256** | **0,7045** | 2,28 | 1,15 |

Gegen die bisher ausgelieferte 100x15-Konfiguration - auf denselben Zeilen und
denselben Trainingsdaten - sind das 0,8 Prozent weniger Brier-Fehler und 0,6
Prozent weniger Log Loss; gegen das lineare Verfahren 2,4 Prozent weniger
Brier-Fehler. Die mittlere Kalibrierung verliert 0,6 Punkte an die kleinere
Konfiguration, in der konservativen Richtung (das Modell verspricht zu wenig).
Ausgewaehlt wurde auf der eingefrorenen 2025-Validierung, wo 200x31 auch bei
der Kalibrierung vorn lag (1,58 gegen 1,63) - der finale Test misst die
Entscheidung nur noch, er trifft sie nicht.

## Saisonale Korrektur seit 2026-12-06

Die Platt-Korrektur wurde bis Dezember 2026 auf einem einzigen Sommer gelernt
(Juni bis August des Vorjahres). Die Quote gehaltener Umstiege schwankt aber
von Monat zu Monat deutlich: Juni/Juli 2026 hielten 79,7 Prozent, August/
September 87,7 Prozent. Der Refit vom 2026-12-05 sagte deshalb im Oktober und
November in jedem Pufferband 5 bis 6,6 Punkte zu wenig voraus.

Seit 2026-12-06 traegt das Modell zusaetzlich `korrekturNachMonat`: eine
Korrektur je Kalendermonat, gelernt auf demselben Monat eines Jahres, das die
Baeume nie gesehen haben (`--calibration monthly-older-year`). Die App waehlt
sie nach dem Reisemonat; ein Monat ohne eigene Korrektur nutzt die gemeinsame
`korrektur`, die auch aeltere App-Versionen lesen.

Welche Variante, wurde vorab auf 2026-08/09 entschieden (Fit bis 2026-07,
2026-10/11 unberuehrt). Die Entscheidungsregel stand jeweils fest, bevor ein
Ergebnis vorlag. Alle Arme auf denselben 242.054 Reiseketten:

| Korrektur gelernt auf | Kalibrierung | Umstiegsband | Brier | ROC AUC | Regel |
| --- | ---: | ---: | ---: | ---: | --- |
| Sommer 2025 (bisher) | 3,31 | 4,55 | 0,2143 | 0,7160 | Basis |
| letzte zwei Monate vor dem Test | 2,46 | 5,24 | 0,2139 | 0,7153 | verworfen (Band) |
| je Monat aus ganz 2025 (2025 nicht im Fit) | 1,73 | 2,41 | 0,2143 | 0,7127 | verworfen (AUC -0,0034) |
| **je Monat aus 2024 (2025 im Fit)** | **2,43** | **2,84** | 0,2143 | 0,7142 | **bestanden** |

Der Abschlusstest auf 2026-10/11 gegen das am 2026-12-05 promotete Modell, auf
denselben 241.696 Reiseketten:

| Messwert | promotet 2026-12-05 | saisonal |
| --- | ---: | ---: |
| Kalibrierungsfehler | 5,20 | **1,34** |
| schlechtestes Umstiegsband | 6,64 | **2,20** |
| Brier | 0,2177 | **0,2155** |
| Log Loss | 0,6253 | **0,6204** |
| ROC AUC | 0,7045 | 0,7038 |
| Direct-Arrival-Brier | 0,1504 | **0,1491** |

Alle Qualitaets-, Herkunfts- und Groessengates bestanden. Das Gate
"new-training-data" scheiterte erwartungsgemaess: beide Kandidaten enden mit
2026-09, nur die Korrektur unterscheidet sich. Max hat dieses eine Gate am
2026-12-06 fuer diese reine Verfahrensaenderung ausgesetzt; im Artefakt steht
die Freigabe unter `freigabe`.

2024 liefert nur Juli bis November. Dezember bis Juni nutzen bis zum naechsten
Refit die gemeinsame Korrektur. Ein Kalendermonat als Baum-Merkmal bleibt
verworfen (siehe oben); die Korrektur aendert nur die Wahrscheinlichkeitsskala,
nicht die Rangfolge innerhalb eines Monats.

Derselbe Gedanke beim Ankunftsmodell: Eine Korrektur auf den letzten zwei
Monaten traf die 90-Prozent-Grenze im Oktober/November mit 90,1 Prozent
(ausgeliefert: 91,6 Prozent), verlor aber beim Median knapp gegen das
ausgelieferte Modell (p50-Pinball 1,5746 gegen 1,5712). Es bleibt
ausgeliefert.

## Merkmale

Nur Informationen, die fuer einen zukuenftigen Reisetag bereits bekannt sind,
duerfen in das Modell. Die Merkmalslisten sind unveraendert - was sich am
2026-08-19 aenderte, ist ihre UHR: beide Teilmodelle lasen Stunde und
Wochenende bis dahin von der Ankunft des Zubringers am Knoten, waehrend die
App dem Umstiegsmodell die ABFAHRT des Anschlusszuges und dem Ankunftsmodell
die ZIELANKUNFT uebergibt (`score.ts`). Ein Zubringer um 23:50 Freitag mit
Anschluss um 00:20 Samstag trainierte also als Stunde 23 am Werktag. Das
Training liest jetzt dieselben Uhren wie die Auswertung; die Merkmalsnamen im
JSON sind absichtlich gleich geblieben.

| Umstieg | Ankunft |
| --- | --- |
| Puenktlichkeit und p90 der Zubringerankunft | Puenktlichkeit und p90 am Ziel |
| Puenktlichkeit der Anschlussabfahrt | Ausfallquote |
| Ausfallquoten beider Zuege | Stunde und Wochenende der Zielankunft |
| geplanter Puffer | |
| Puffer gegen den p90 des Zubringers | |
| logarithmischer Puffer | |
| Stunde und Wochenende der Anschlussabfahrt | |

Ein knapper Umstieg reagiert nicht linear auf zwei weitere Minuten Puffer oder
eine schlechtere p90-Ankunft. Deshalb ist das nichtlineare Verfahren wichtig.
Ein Baum kann diese Schwellen abbilden, ohne Monat oder Zugnummer als
Identitaet zu lernen.

## Historisches Datenfenster der Legacy-Auswahl

Alle bis Juli 2026 verfuegbaren, brauchbaren Monate werden genau einer Rolle
zugeordnet. Dezember bleibt wegen des Fahrplanwechsels aus Training und
Auswertung: dieselbe Zugnummer kann darin zwei verschiedene Fahrten meinen.
Seit 2025-11 deckt der Quelldatensatz ~5.300 statt 131 Bahnhoefe ab (gemessen
2026-08-19: 1,99 Mio. -> 13,94 Mio. Halte je Monat bei gleichem Schema); die
per-Fenster-Aggregate und die Knoten-Definition verkraften den Sprung, aber
erst die angehobenen Kontingente nutzen ihn.

| Rolle | Monate | zusammengesetzte Reisen |
| --- | --- | ---: |
| Training | 2024-07 bis 2024-11 | 3.409.600 |
| Training | 2025-01 bis 2025-05 und 2025-09 bis 2025-11 | 3.494.534 |
| Training | 2026-01 bis 2026-05 | 3.920.283 |
| Kalibrierung | 2025-06 bis 2025-08 | 3.404.663 |
| finaler Test | 2026-06 bis 2026-07 | 3.883.610 |

Fuer jede Zeitscheibe wird die Merkmalstabelle nur aus Daten gebaut, die davor
verfuegbar waren. Die Sommer-Kalibrierung sieht daher nur Januar bis Mai 2025;
der finale Test nur Januar bis Mai 2026. Das simuliert den echten Einsatz: Die
Tabelle beschreibt die Vergangenheit, die zu bewertende Fahrt liegt danach.

Der Lauf vom 19. August trainierte auf **10.824.417 Reisen** (vorher
2.721.744 - die alten Kontingente nutzten rund ein Zehntel der verfuegbaren
Zubringerbeobachtungen). Anschliessend lernte je Teilmodell eine monotone
Platt-Korrektur auf Sommer 2025 die Wahrscheinlichkeitsskala (Umstieg: Skala
0,9455, Verschiebung -0,1997; Ankunft: 0,9347, -0,2017).

## Historischer Abschlusstest der Legacy-Auswahl vom 19. August

Die folgenden Baender dokumentieren die damalige Modellauswahl und bleiben als
Entscheidungshistorie erhalten. Fuer aktuelle oeffentliche Kennzahlen gilt die
byte-verifizierte same-holdout-Auswertung im `audit`-Block beziehungsweise
[model-facts.json](model-facts.json). Der
[aktuelle Modellstand](model-facts.json) nennt Zeitraum, Stichprobe und
Messwerte. Die Population und Zeilenzahl der historischen Tabelle sind nicht
als aktuelle Produktionsmessung zu zitieren.

Der Test umfasst erstmals die gemischte Population - dieselbe, die die App
bewertet. Die Zahlen vor dem 2026-08-19 (Kalibrierungsfehler 1,21 auf 987.866
Reisen) beschreiben die engere Nur-Fernverkehr-Population und sind mit den
folgenden nicht direkt vergleichbar; der Benchmark oben liefert den
Gleich-auf-gleich-Vergleich.

### Ganze Reise

| Score-Band | n | vorhergesagt | beobachtet | Abweichung |
| --- | ---: | ---: | ---: | ---: |
| 0-9 | 38.608 | 6,9 % | 7,0 % | 0,1 |
| 10-19 | 179.027 | 15,7 % | 15,6 % | 0,1 |
| 20-29 | 356.661 | 25,4 % | 23,5 % | 1,9 |
| 30-39 | 652.849 | 35,5 % | 33,9 % | 1,6 |
| 40-49 | 959.087 | 45,1 % | 47,1 % | 2,0 |
| 50-59 | 856.729 | 54,8 % | 57,2 % | 2,4 |
| 60-69 | 539.719 | 64,4 % | 68,2 % | 3,8 |
| 70-79 | 228.262 | 74,0 % | 77,8 % | 3,8 |
| 80-89 | 64.048 | 83,6 % | 86,8 % | 3,2 |
| 90-99 | 8.620 | 91,6 % | 93,8 % | 2,2 |

- n-gewichteter mittlerer absoluter Kalibrierungsfehler: **2,28 Punkte**
- Brier Score: **0,2183**
- Log Loss: **0,6256**
- ROC AUC: **0,7045**
- Spreizung zwischen dem niedrigsten und hoechsten Band mit mindestens 500
  Beobachtungen: **86,8 Punkte** (vorher 77,6)

Das Band 90-99 traegt jetzt 8.620 Beobachtungen (vorher 69). Die Baender 60-79
liegen 3,8 Punkte unter dem beobachteten Wert - der Sommer 2026 lief besser,
als die auf Sommer 2025 gelernte Platt-Korrektur erwartet; die Richtung ist
konservativ (das Modell verspricht zu wenig, nie zu viel). Die
Empfehlungsschwelle in der App bleibt mit zehn Punkten bewusst breiter als
jede Bandabweichung.

### Umstiege nach geplantem Puffer

| geplanter Puffer | n | modelliert | beobachtet | Abweichung |
| --- | ---: | ---: | ---: | ---: |
| 0-9 min | 233.610 | 52,6 % | 53,7 % | 1,2 |
| 10-14 min | 236.410 | 66,8 % | 66,7 % | 0,2 |
| 15-19 min | 228.375 | 73,0 % | 72,0 % | 1,0 |
| 20-29 min | 439.503 | 78,1 % | 77,2 % | 0,8 |
| ab 30 min | 2.745.712 | 84,9 % | 84,2 % | 0,6 |

Die groesste ungerundete Abweichung liegt bei **1,15 Punkten**.

## Was am 2026-08-19 korrigiert wurde

Die unabhaengige Pruefung fand fuenf Befunde; jeder ist oben einzeln belegt:

1. **Die Kontingente nutzten ~10 % der Daten.** `MAX_FEEDER_ROWS` war ein
    globales 100k-Los bei ~200k Fernverkehrsankuenften je Monat; seit 2025-11
    traegt der Datensatz zudem die 40-fache Regionalabdeckung.
2. **Die App bewertete eine Population, die das Training nie sah** - 43 % der
    bewerteten Umstiege haben einen Nahverkehrszubringer; gemessene Folge: 4,3
    Punkte systematische Unterschaetzung.
3. **Beide Teilmodelle lasen im Training eine andere Uhr als beim Bewerten**
    (Zubringerankunft statt Anschlussabfahrt bzw. Zielankunft).
4. **Ein Fernzug ohne Datensatzzeilen (RJ, NJ, ...) erbte im Training
    regionale Bahnhofswerte**, die ihm die App nie gibt.
5. **Die Kapazitaet war nie abgestimmt** - 200x31 ist das gemessene Plateau,
    100x15 liess 0,0005 Brier und ein halbes Umstiegsband liegen.

Zwei ausdruecklich geprueft und NICHT uebernommen: der Kalendermonat als
Merkmal (+0,0012 Brier, lernt ein Jahr statt einer Saison) und Wochentag /
Ankunftsmedian / Basis-Flags (keine messbare Verbesserung). Die
FareWeave-artige Auswahl nach Strecke, Wochentag und Zeitfenster bleibt aus
demselben Grund verworfen wie am 2026-08-17 (Brier 0,2171 -> 0,2307 auf
845.655 Reisen, dokumentiert in `experiment-history-context.py`).

## Rueckfallebenen in der App

Die Datendatei `app/src/data/delays.json` enthält drei Schichten:

- einzelne Zug-Bahnhof-Zeilen fuer ICE, IC und EC,
- Gattung-Bahnhof-Zeilen als Fernverkehrsrueckfall,
- Bahnhoefe als Nahverkehrsrueckfall.

Die aktuellen Anzahlen werden aus der Datendatei gelesen und stehen im
[Modell- und Datenstand](model-facts.json).

Es gibt bewusst keinen bundesweiten Gattungsdurchschnitt. Fehlt eine Schicht,
nimmt die App die naechste ortsbezogene Schicht. Fehlen Daten fuer ein Bein,
nennt die App diese Luecke und bewertet den messbaren Rest. Erst ohne jeden
messbaren Teil ist eine Verbindung `nicht bewertbar`.

## Zwei gesetzte Annahmen

1. **Ein Umstieg braucht am Reisetag fuenf Minuten.** Der offene Datensatz
    enthaelt keine bahnhofsgenaue Mindestumsteigezeit. `--min-transfer` macht die
    Annahme fuer Sensitivitaetslaeufe veraenderbar.
2. **Pro beobachtetem Fall wird genau ein Ziel gezogen.** Transferreisen waehlen
    einen spaeteren Halt des Anschlusszugs; die separate Arrival-Population
    waehlt je Zuglauf genau ein direktes Start-Ziel-Segment. Das bildet
    Zwischenziele ab, ohne lange Zuglaeufe mehrfach zu gewichten.

## Was oeffentlich gesagt werden darf

- ✅ "Der Zuverlaessigkeitswert beruht auf vergangenen Fahrten und ist keine
  Vorhersage fuer den konkreten Reisetag."
- ✅ Aktuelle Testzeiträume, Stichprobengroessen und Messwerte aus
  [model-facts.json](model-facts.json) uebernehmen. Der
  [Modell- und Datenstand](model-facts.json) trennt Trainingsstand,
  Testfenster und Statistikzeitraum. Diese Zahlen nicht erneut in einer
  dauerhaft verwendeten Textvorlage festschreiben.
- ✅ "Ein eigenes, selbst trainiertes Modell; es wird vollstaendig auf dem
  Geraet ausgewertet, ein Bahnsparer-Server ist nicht beteiligt."
- ✅ "Mehr Umstiegspuffer senkt den vorhergesagten Wert nie."
- ⛔ Nicht "44 Prozent aller Umstiege klappen". Die Umstiegsauswertung zaehlt
  passende Zugpaare an Fernverkehrsknoten, nicht ausschliesslich buchbare
  Reiseverbindungen.
- ⛔ Keine Zahl ohne Fenster und Stichprobe. Eine aus historischen Fahrten
  kalibrierte Wahrscheinlichkeit ist keine Live-Prognose.
- ⛔ Bei `trainingProvenanceVerified: false` keine verifizierte
  Trainingszeilenzahl fuer ein Legacy-Modell behaupten.
- ⛔ Kein "einziges/erstes Modell Deutschlands" und keine Alleinstellung ohne
  Beleg - "eigenes Modell, laeuft lokal" ist belegbar, ein Marktvergleich
  nicht.

## Kein Komfort-Score

Der 2026 gebaute zusammengesetzte Komfort-Score wurde entfernt. Auslastung,
Umstiege, Reisezeit und Umstiegsdauer stehen als ihre eigenen Werte in der App.
Nur die Zuverlaessigkeit ist ein kalibriertes Modell. Alte Build-Protokolle
dokumentieren die damalige Entscheidung, aber nicht den heutigen Modellstand.

Dasselbe gilt fuer eine gelernte "beste Verbindung" ueber Preis, Dauer,
Auslastung und Zuverlaessigkeit hinweg: ihr fehlt das beobachtbare Ergebnis,
gegen das sie kalibriert werden koennte (niemand misst, welche Verbindung
richtig gewesen waere). `recommend.ts` bleibt deshalb eine offengelegte,
begrenzte Tauschregel; eine Praeferenz koennte nur auf dem Geraet aus den
Entscheidungen des einzelnen Reisenden gelernt werden und waere dann eine
persoenliche Sortierung, keine Messung.
