#!/usr/bin/env python3
"""Aggregate JSON samples from scripts/performance.sh by compositor scenario."""
import json
import math
import sys
from collections import defaultdict
from pathlib import Path


def percentile(values, fraction):
    if not values:
        return "—"
    ordered = sorted(values)
    return f"{ordered[math.ceil(fraction * len(ordered)) - 1]:.2f}"


samples = defaultdict(list)
for filename in sys.argv[1:]:
    for line in Path(filename).read_text(errors="replace").splitlines():
        if line.startswith("KARA_PERF "):
            data = json.loads(line.removeprefix("KARA_PERF "))
            samples[data["name"]].append(data)

print("scenario          n ingest-paint p50/p95  response p50  paint p95  gap p95  long gap  loop p95/max   CPU/main %     RSS/PSS MiB        gfx %")
for name, series in samples.items():
    rows = [row for sample in series for row in sample["rows"]]

    def values(key):
        return [v for row in rows for v in row.get(key, [])]

    def metric(key):
        return [row[key] for row in rows if isinstance(row.get(key), (int, float))]

    gaps = values("gaps")
    duration = sum(s["wallMs"] for s in series)
    cpu = sum(s["cpuMs"] for s in series) * 100 / duration
    main = sum(s["mainMs"] for s in series) * 100 / duration
    memory = [f"{min(s['memory'][key][1] for s in series) / 1024:.1f}–"
              f"{max(s['memory'][key][1] for s in series) / 1024:.1f}" for key in ("rss", "pss")]
    gfx = [v for sample in series for k, v in sample["gpu"].items() if k.endswith("/gfx")]
    gpu = f"{sum(gfx) * 100 / duration:.2f}" if gfx else "—"
    over = sum(row["late"] for row in rows)
    print(f"{name:18} {len(rows):2} {percentile(metric('inputPaint'), .5):>5}/{percentile(metric('inputPaint'), .95):<5}"
          f" {percentile(metric('response'), .5):>13} {percentile(values('paintMs'), .95):>10}"
          f" {percentile(gaps, .95):>8} {over:>4}/{len(gaps):<4}"
          f" {percentile(values('loop'), .95):>6}/{percentile(values('loop'), 1):<6}"
          f" {cpu:>6.2f}/{main:<6.2f} {memory[0]:>11}/{memory[1]:<11} {gpu:>6}")
