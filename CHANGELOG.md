# Änderungsprotokoll

## 1.1.0 – 18. August 2026

### Reisen importieren und optional synchronisieren

- Importiere aktuelle und vergangene Reisen aus deinem DB-Konto direkt in `Fahrten`. Die App
  übernimmt Buchungsangaben wie Klasse, Tarif, Reisende und Reservierung, ohne dein DB-Passwort zu
  speichern.
- Gleiche Preisalarme, Fahrten, gespeicherte Strecken und Sucheinstellungen auf iPhone und iPad
  optional über die private iCloud-Datenbank deines Apple-Kontos ab. Bahnsparer bleibt ohne Konto
  und ohne Synchronisierung vollständig nutzbar.
- Unbekannte Fahrpreise und nicht erfasste Ankünfte bleiben als solche gekennzeichnet, statt die
  Fahrtbilanz zu verfälschen.

### Preise besser vergleichen

- Vergleiche bei einer Suche in der 2. Klasse direkt die günstigste vollständige Verbindung in der
  1. Klasse.
- Beziehe Deutschlandticket, passende Split-Tickets und andere Anbieter in die Fahrtbilanz ein.
  Fehlt ein Teilpreis, bleibt der Gesamtpreis unbekannt.
- Speichere Klasse, Reisende, Fahrrad, Vergleichszeitraum und Ergebnisfilter als Vorgaben für die
  nächste Suche.

### Preisalarme und Fahrten schneller erfassen

- Preisalarme zeigen aktuelle Preise, Preislimits und pausierte Beobachtungen in einer klareren
  Reihenfolge.
- Das Fahrtenarchiv hält Fahrpreis, Pünktlichkeit und mögliche Entschädigung zusammen. Abgeschlossene
  Fahrten wechseln nach 30 Tagen automatisch ins Archiv.
- Die Einrichtung von Mitteilungen und Hintergrundprüfungen erklärt nur die nötigen Einstellungen
  für Android oder iOS. Überspringen, Zurückgehen, eine abgelehnte Freigabe oder ein Systemfehler
  blockieren die App nicht.

### Stabilität und Barrierefreiheit

- Ein Android-Startabsturz durch eine beim Release entfernte native Klasse ist behoben. Neue Builds
  prüfen APK und AAB statisch und starten sie wiederholt auf mehreren Android-Konfigurationen.
- Schmale Bildschirme, Split View und große Schrift bleiben lesbar. Automatische Layout-Prüfungen
  erkennen abgeschnittene Texte, überstehende Inhalte und Textkollisionen vor dem Release.

## 1.0.0

- Erste öffentliche Ausgabe für Android, iPhone, iPad, macOS, Windows und Linux.
- Preiskalender, Preisalarme, geteilte Fahrten, Wagenreihung, Anschlusschancen, Fahrtbilanz und das
  Teilen von Verbindungen.
