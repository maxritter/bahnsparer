"""Lossless metadata-only packing for the website's all-station train index."""

import argparse
import json
from pathlib import Path


def pack_station_index(station_data: dict) -> dict:
    """Share repeated train slugs without removing any station association."""
    if 'trainKeys' in station_data:
        raise ValueError('station index is already packed')
    keys = sorted({slug for station in station_data['stations'] for slug in station['trains']})
    indexes = {slug: index for index, slug in enumerate(keys)}
    return {
        'metadata': station_data['metadata'],
        'trainKeys': keys,
        'stations': [
            {**station, 'trains': [indexes[slug] for slug in station['trains']]}
            for station in station_data['stations']
        ],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('index', type=Path)
    parser.add_argument('--write', action='store_true')
    args = parser.parse_args()
    if args.index.stat().st_size > 4_000_000:
        parser.error('metadata packing refuses an index larger than 4 MB')
    original = json.loads(args.index.read_text())
    packed = pack_station_index(original)
    restored = {
        'metadata': packed['metadata'],
        'stations': [
            {**station, 'trains': [packed['trainKeys'][index] for index in station['trains']]}
            for station in packed['stations']
        ],
    }
    if restored != original:
        raise ValueError('station index did not round-trip without data loss')
    encoded = json.dumps(packed, ensure_ascii=False, separators=(',', ':'))
    print(
        f'{args.index}: {args.index.stat().st_size} -> {len(encoded.encode())} bytes; '
        f"{len(packed['stations'])} stations, all ordered train associations retained"
    )
    if args.write:
        args.index.write_text(encoded)


if __name__ == '__main__':
    main()
