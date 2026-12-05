# Local model data

This directory is the temporary workspace for large inputs and caches used to
train Bahnsparer's reliability and arrival models. Only this README is tracked;
the app does not need the training data at runtime.

## Layout

- `data/huggingface/monthly_processed_data/`: the complete processed monthly
  `piebro/deutsche-bahn-data` files used by the existing historical pipeline.
- `data/bahn-vorhersage/<year>/`: daily parsed-delay Parquets from the
  Bahn-Vorhersage/Mobilithek annual archives.
- `cache/`: rebuildable DuckDB caches derived from those Parquets.
- `runs/`: candidate models, manifests and benchmark reports.

The 55.8 GB Hugging Face `raw_data/` tree is deliberately not downloaded. It
contains hourly API response payloads; the processed monthly files already
carry the historical fields used by the booking-time models, while the
Bahn-Vorhersage files provide the forecast history needed by the live model.

## Local runs and source state

The original 2026-10-19 local refit was interrupted after the computer crashed.
That attempt promoted no model. Its incomplete caches and logs remain under
`cache/` and `runs/2026-10-19/`; the generated-data patch is quarantined under
`runs/2026-10-19/interrupted/`. Product data was restored before the separately
approved supervised runs.
Treat every interrupted cache as unverified until a later approved run checks
its source identities and completeness. Do not resume it automatically.

The earlier completed run, cleaned on 2026-08-24, used these temporary sources:

- Hugging Face processed months from 2024-07 through 2026-07;
- 334 Bahn-Vorhersage daily files from January through November 2025;
- Bahn-Vorhersage 2024 for an ablation that did not improve the live model.

The shipped periods, model results and hashes are generated in
[`docs/model-refresh-status.md`](../docs/model-refresh-status.md) and its JSON
companion. [`docs/model-refresh-surfaces.json`](../docs/model-refresh-surfaces.json)
lists the current app, website and documentation consumers checked by the monthly
skill. Final model artifacts and source/code hashes live in the tracked app and
documentation files. The raw Parquets and DuckDB caches do
not.

Run model commands from the repository root. They accept explicit source and
cache paths, but default to this layout. Source manifests record SHA-256,
sizes, row counts and transformed fingerprints so a later refit can prove
which bytes it used.

## Local execution and approval

Finish unrelated requested work before proposing training, model benchmarks,
bulk imports, or rail-data rebuilds. Warn Max about the load, report the
read-only preflight and the exact proposed stage, then obtain fresh approval.
An earlier request to retrain does not authorize an immediate launch or a retry.

The preflight starts no training and loads no ML libraries:

```bash
python3 scripts/ml-safe-run.py check score
```

After Max approves that specific run, the launcher accepts the stage's usual
arguments after `--`. For example, an approved score fit uses
`python3 scripts/ml-safe-run.py run score --approved-by-max -- --cache <cache>`.
The same launcher offers `arrival`, `live`, `benchmark`, `import`, `table` and
`table-check`. Direct local entry points refuse execution outside its live
supervision. `--dry-run` still trains and therefore has the same approval gate.

Conservative defaults are two compute threads, a 1 GB DuckDB working set,
250,000 sampled rows per assembled source window and 20,000 transfer feeder
rows per stratum. Reliability combines several windows; its actual fit row
count is therefore reported separately. The supervisor
watches the whole process group's RSS against 4 GiB, preserves at least 8 GiB
of conservative system memory headroom, requires 12 GiB before starting and
20 GiB of free disk, stops below an 8 GiB disk reserve, and caps DuckDB spill at
8 GB. Smaller sample caps are
recorded in candidate provenance; all existing model-quality gates still apply.

One machine-wide lock permits one supervised ML/data stage. Other local
typechecks, builds and render jobs are informational and do not stop a healthy
stage. Actual process RSS, system memory and free disk determine resource
stops. Schedule this task's own builds and suites after training. Loss of
resource monitoring also terminates the process group. A stopped stage is not
retried or restarted with larger limits. Its resource report and any partial
outputs remain separate from production for inspection.

Test the guard with `python3 -m unittest scripts/test-ml-safe-run.py`. These
tests use mocked resource readings and one tiny sleeping process; they do not
load datasets, fit models or benchmark the computer.

`scripts/import-bahnvorhersage.py` rebuilds its combined cache directly from
the Parquets once they have been downloaded into the layout above.

To inspect disk usage without changing anything:

```bash
du -sh ml/data ml/cache ml/runs
```

Use the repository cleanup command rather than deleting a broad path by hand.
It is a dry run unless `--apply` is present and accepts only allowlisted paths:

```bash
uv run python scripts/clean-ml-data.py all
uv run python scripts/clean-ml-data.py all --apply
```

`sources` removes every retained Parquet and therefore requires a later
download before retraining. `all` expands to `cache`, `runs` and `sources`.
The narrower `bahn-vorhersage-2024` and `bahn-vorhersage-2025-december`
scopes remove only source periods that the promoted live model does not use.
