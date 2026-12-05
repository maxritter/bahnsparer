"""Audit shipped model/data copies and generate the monthly status from artifacts."""

import argparse
from datetime import date, timedelta
import hashlib
import importlib.util
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent.parent


def read_json(root, relative):
    path = root / relative
    if path.stat().st_size > 4_000_000:
        raise ValueError(f'metadata inspection refuses oversized artifact: {relative}')
    return json.loads(path.read_text())


def inspect(root, through=None):
    registry = read_json(root, 'docs/model-refresh-surfaces.json')
    errors, hashes, periods = [], {}, {}
    artifacts = {}
    for entry in registry['statistics']:
        path = entry['path']
        artifact = read_json(root, path)
        artifacts[path] = artifact
        metadata = artifact if entry['kind'] == 'app' else artifact['metadata']
        periods[path] = (metadata['von'], metadata['bis'], metadata['sourceRevision'], metadata['sourceSchemaVersion'])
        hashes[path] = hashlib.sha256((root / path).read_bytes()).hexdigest()
    app = artifacts['app/src/data/delays.json']
    expected_period = periods['app/src/data/delays.json']
    for path, period in periods.items():
        if period != expected_period:
            errors.append(f'{path}: period/source revision differs from app table')
    if through is not None and app['bis'] != through:
        errors.append(f"statistics end at {app['bis']}, expected {through}")
    recent_before = app.get('aktuell', {}).get('bis')
    if recent_before:
        recent_last = str(date.fromisoformat(recent_before) - timedelta(days=1))
        for entry in registry['statistics']:
            if entry['kind'] == 'site':
                if artifacts[entry['path']]['metadata'].get('recentTo') != recent_last:
                    errors.append(f"{entry['path']}: recent inclusive end disagrees with app exclusive end")
                if artifacts[entry['path']]['metadata'].get('recentDays') != app['aktuell']['tage']:
                    errors.append(f"{entry['path']}: recent-window length differs from app")
    station_index = artifacts['site/src/data/rail-stations.json']
    if 'trainKeys' in station_index:
        keys = station_index['trainKeys']
        if len(keys) != len(set(keys)):
            errors.append('rail-stations.json: duplicate shared train key')
        for station in station_index['stations']:
            if any(type(index) is not int or not 0 <= index < len(keys) for index in station['trains']):
                errors.append(f"rail-stations.json: invalid train reference at {station['slug']}")
                break
    indexed = {station['slug'] for station in station_index['stations']}
    detailed = set()
    for path in sorted(root.glob(registry['stationDetails'])):
        rows = read_json(root, str(path.relative_to(root)))
        hashes[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
        if detailed.intersection(rows):
            errors.append(f'{path.name}: duplicate station detail')
        detailed.update(rows)
    if detailed != indexed:
        errors.append(f'station detail/index mismatch: {len(indexed - detailed)} missing, {len(detailed - indexed)} extra')
    model_payloads, models = [], {}
    for path in registry['models']:
        model = read_json(root, path)
        model_payloads.append(model)
        hashes[path] = hashlib.sha256((root / path).read_bytes()).hexdigest()
        manifest, audit = model.get('manifest', {}), model.get('audit', {})
        models[Path(path).stem] = {
            'trainingFrom': model.get('von'),
            'trainingThrough': manifest.get('trainingThrough', model.get('bis')),
            'evaluationHoldout': audit.get('evaluationHoldout', manifest.get('finalHoldout', model.get('zurueckgehalten'))),
            'sourceYears': manifest.get('sourceYears'),
            'artifactBytes': (root / path).stat().st_size,
            'artifactSha256': hashes[path],
            'replacementStatus': audit.get('replacementStatus', 'shipped-artifact'),
        }
    spec = importlib.util.spec_from_file_location('refresh_model_facts', root / 'scripts/generate-model-facts.py')
    generator = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(generator)
    expected_facts = generator.build_facts(*model_payloads)
    for path in registry['facts']:
        if read_json(root, path) != expected_facts:
            errors.append(f'{path}: model facts differ from shipped artifacts; regenerate')
    return registry, {
        'statistics': {'from': app['von'], 'through': app['bis'], 'recentBefore': recent_before,
                       'sourceRevision': app['sourceRevision'], 'stations': len(indexed),
                       'trainStationRows': sum(len(rows) for rows in app['zuege'].values()),
                       'baseStationRows': sum(len(rows) for rows in app['basis'].values()),
                       'regionalStations': len(app['nahverkehr'])},
        'models': models, 'modelFacts': expected_facts, 'artifactSha256': hashes,
    }, errors


def report_text(status):
    statistics, facts = status['statistics'], status['modelFacts']
    lines = ['# Aktueller Modell- und Datenstand', '',
             'Diese Datei wird mit `scripts/check-model-refresh.py --write` aus den ausgelieferten Artefakten erzeugt.', '',
             f"Geprüft am {status['reviewedOn']}.", '',
             f"- Statistikzeitraum: {statistics['from']} bis {statistics['through']}.",
             f"- Jüngstes Zeitfenster: endet vor {statistics['recentBefore']} (exklusive Obergrenze).",
             f"- Bahnhöfe im Website-Index: {statistics['stations']}.", '',
             f"- App-Tabelle: {statistics['trainStationRows']} Zug-Bahnhof-Zeilen, "
             f"{statistics['baseStationRows']} Gattung-Bahnhof-Zeilen und "
             f"{statistics['regionalStations']} Nahverkehrshalte.", '',
             '| Modell | Trainingsstand | Unabhängige Auswertung | Artefaktgröße | Entscheidung |',
             '| --- | --- | --- | --- | --- |']
    for name, model in status['models'].items():
        training = model['trainingThrough'] or facts.get('liveArrival', {}).get('training') or (
            'Quellenjahr ' + ', '.join(map(str, model['sourceYears'] or [])))
        holdout = ', '.join(model['evaluationHoldout'] or facts.get('liveArrival', {}).get('finalHoldout', []))
        decision = ('Modell beibehalten, neuer Kandidat abgelehnt'
                    if model['replacementStatus'] == 'rejected' else 'Ausgeliefertes Artefakt')
        lines.append(f"| {name} | {training} | {holdout} | {model['artifactBytes']} Byte | {decision} |")
    reliability = facts['reliability']
    lines.extend(['', f"Zuverlässigkeitsmodell: Brier {reliability['brier']:.6f}, Log Loss {reliability['logLoss']:.6f}, "
                  f"ROC AUC {reliability['rocAuc']:.6f}; {reliability['holdoutRows']} ausgewertete Reiseketten.", '',
                  'Die Herkunft historischer Trainingszeilen ist ' + ('byte-verifiziert.' if reliability['trainingProvenanceVerified']
                                                                  else 'beim Legacy-Modell nicht rückwirkend byte-verifiziert; es wird keine belegte Trainingszeilenzahl behauptet.'), '',
                  'Weitere Kennzahlen und Prüfsummen stehen in [model-facts.json](model-facts.json) und '
                  '[model-refresh-status.json](model-refresh-status.json).', '',
                  'Die gepflegten App-, Website-, Dokumentations- und Medienflächen sind in '
                  '[model-refresh-surfaces.json](model-refresh-surfaces.json) verzeichnet.', ''])
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=ROOT)
    parser.add_argument('--through', help='expected latest complete statistics month')
    parser.add_argument('--write', action='store_true')
    parser.add_argument('--reviewed-on', type=date.fromisoformat)
    args = parser.parse_args()
    registry, status, errors = inspect(args.root, args.through)
    previous_path = args.root / registry['generatedStatus']
    previous = json.loads(previous_path.read_text()) if previous_path.exists() else {}
    reviewed_on = args.reviewed_on or (date.today() if args.write else previous.get('reviewedOn'))
    if reviewed_on is None:
        errors.append('monthly status has not been generated')
    status['reviewedOn'] = str(reviewed_on)
    changes = {}
    for relative in registry['currentPageDates']:
        text = (args.root / relative).read_text()
        matches = re.findall(r'dateModified: "(\d{4}-\d{2}-\d{2})"', text)
        if len(matches) != 1:
            errors.append(f'{relative}: expected exactly one current-page modification date')
        elif matches[0] != status['reviewedOn']:
            if args.write:
                changes[relative] = text.replace(f'dateModified: "{matches[0]}"', f'dateModified: "{status["reviewedOn"]}"')
            else:
                errors.append(f'{relative}: page date differs from verified monthly status')
    encoded = json.dumps(status, ensure_ascii=False, indent=2, sort_keys=True) + '\n'
    markdown = report_text(status)
    if not args.write:
        if previous != status:
            errors.append('generated monthly status is stale')
        report = args.root / registry['generatedReport']
        if not report.exists() or report.read_text() != markdown:
            errors.append('generated monthly documentation is stale')
    if errors:
        print(json.dumps({'status': 'failed', 'errors': errors}, ensure_ascii=False, indent=2))
        raise SystemExit(1)
    if args.write:
        previous_path.write_text(encoded)
        (args.root / registry['generatedReport']).write_text(markdown)
        for relative, text in changes.items():
            (args.root / relative).write_text(text)
    print(json.dumps({'status': 'verified', 'through': status['statistics']['through'],
                      'reviewedOn': status['reviewedOn'], 'pageDatesUpdated': list(changes)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
