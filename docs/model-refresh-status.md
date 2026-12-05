# Aktueller Modell- und Datenstand

Diese Datei wird mit `scripts/check-model-refresh.py --write` aus den ausgelieferten Artefakten erzeugt.

Geprüft am 2026-10-19.

- Statistikzeitraum: 2026-01 bis 2026-09.
- Jüngstes Zeitfenster: endet vor 2026-10-01 (exklusive Obergrenze).
- Bahnhöfe im Website-Index: 5359.

- App-Tabelle: 11356 Zug-Bahnhof-Zeilen, 495 Gattung-Bahnhof-Zeilen und 5433 Nahverkehrshalte.

| Modell | Trainingsstand | Unabhängige Auswertung | Artefaktgröße | Entscheidung |
| --- | --- | --- | --- | --- |
| score-model | 2026-05 | 2026-08, 2026-09 | 380037 Byte | Modell beibehalten, neuer Kandidat abgelehnt |
| arrival-window-model | 2026-05 | 2026-08, 2026-09 | 114685 Byte | Modell beibehalten, neuer Kandidat abgelehnt |
| live-arrival-model | 2025-01..05 | 2025-09, 2025-10, 2025-11 | 92975 Byte | Ausgeliefertes Artefakt |

Zuverlässigkeitsmodell: Brier 0.217013, Log Loss 0.622933, ROC AUC 0.714849; 242037 ausgewertete Reiseketten.

Die Herkunft historischer Trainingszeilen ist beim Legacy-Modell nicht rückwirkend byte-verifiziert; es wird keine belegte Trainingszeilenzahl behauptet.

Weitere Kennzahlen und Prüfsummen stehen in [model-facts.json](model-facts.json) und [model-refresh-status.json](model-refresh-status.json).

Die gepflegten App-, Website-, Dokumentations- und Medienflächen sind in [model-refresh-surfaces.json](model-refresh-surfaces.json) verzeichnet.
