# Local model data

This directory is the gitignored workspace for large historical datasets and DuckDB caches used to train Bahnsparer's local reliability and arrival models. Only this README is tracked; the app ships compact model weights and does not need the raw training data at runtime.

## Directory layout

- `data/huggingface/monthly_processed_data/`: processed monthly `piebro/deutsche-bahn-data` Parquet files (CC BY 4.0) used by the booking-time reliability and arrival-window models.
- `data/bahn-vorhersage/<year>/`: daily parsed-delay Parquets from the Bahn-Vorhersage/Mobilithek archives used by the live-arrival model.
- `cache/`: rebuildable DuckDB caches derived from those Parquets.
- `runs/`: candidate models, provenance manifests and benchmark reports.

The 55.8 GB Hugging Face `raw_data/` archive is not required; the processed monthly Parquets already contain all fields needed for booking-time models.

Final model artifacts live in `app/src/data/` and summary metrics in [`docs/model-facts.json`](../docs/model-facts.json).

## Guarded local execution

Run model commands from the repository root. Heavy local stages run through `scripts/ml-safe-run.py`, which enforces conservative CPU, RAM and disk-headroom budgets so training does not starve a workstation.

1. Run the read-only preflight first (loads no ML libraries and starts no training):
    ```bash
    python3 scripts/ml-safe-run.py check score
    ```
2. Launch an approved stage (supported stages: `score`, `arrival`, `live`, `benchmark`, `import`, `table`, `table-check`):
    ```bash
    python3 scripts/ml-safe-run.py run score --approved-by-max -- --cache ml/cache/window.duckdb
    ```

Conservative defaults cap execution at 2 compute threads, an 8 GB DuckDB working set, 12 GiB process-group RSS, 8 GiB system memory headroom (12 GiB required before start), 20 GiB free disk before start (8 GiB floor), and 32 GB DuckDB spill. Max raised the working set, RSS and spill limits on 2026-12-05 after the 11-month refit overran the former 1 GB DuckDB limit. A machine-wide lock permits one supervised stage at a time, and any candidate output stays separate from shipped weights until all quality gates pass.

## Testing and cleanup

Test the resource supervisor without loading any datasets:

```bash
python3 -m unittest scripts/test-ml-safe-run.py
```

Rebuild the combined Bahn-Vorhersage cache from downloaded Parquets with `scripts/import-bahnvorhersage.py`. Inspect disk usage with:

```bash
du -sh ml/data ml/cache ml/runs
```

Clean rebuildable artifacts using the allowlisted cleanup script (dry run by default; pass `--apply` to delete):

```bash
python3 scripts/clean-ml-data.py all
python3 scripts/clean-ml-data.py all --apply
```
