# Meadow reconstruction comparison

Both runs used the same 15 ETH3D Meadow photos and up to five neighboring views. The dense image limits were 1280 and 1600 pixels. The runs produced 58,280 and 76,686 points respectively.

Values below are 1280 → 1600. Distances are in centimeters. Coverage is a percentage.

| Relative support | Median distance | 90th-percentile distance | Coverage within 10 cm | Coverage within 20 cm |
|---|---:|---:|---:|---:|
| Lower | 36.5 → 38.8 | 177.0 → 82.7 | 1.70 → 2.02 | 8.05 → 8.69 |
| Middle | 18.3 → 17.9 | 125.3 → 107.9 | 3.35 → 4.08 | 11.17 → 10.75 |
| Higher | 6.1 → 5.7 | 14.4 → 14.0 | 3.07 → 3.34 | 7.04 → 7.42 |
| All points | 9.9 → 9.2 | 59.6 → 50.9 | 6.12 → 6.66 | 14.83 → 14.10 |

Both runs placed higher-support points closer to the reference at the median. The 1600 run reduced the overall 90th-percentile distance and increased 10 cm coverage. Its 20 cm coverage decreased. The small median difference is inconclusive given alignment uncertainty. Run times were not compared.

Accuracy measures reconstructed points against the nearest laser points. Coverage measures the reverse, using one reference point per occupied 10 cm voxel across both scans. The 96,129 reference samples include areas outside the reconstructed building. Bands can cover the same area. Confidence cutoffs are 1/3 and 2/3.

## Alignment

The 1600 camera model matched 14 source photos by hash to ETH3D calibration. Eleven camera centers fitted rotation, translation, and scale. Three held-out camera centers missed by 4.6, 12.0, and 8.4 cm. The largest miss exceeded the original 10 cm threshold. Both reports are provisional and use a 15 cm threshold. Building corner pairs were not independently verified.

The 1280 camera model was unavailable. The 1280 cloud was fitted to the 1600 cloud using trimmed nearest-neighbor registration with alternating spatial regions along the principal axis. The four withheld regions had median separations of 1.3–5.2 cm. The 1280 correspondence file contains the 1600 camera centers transformed into the baseline frame. It applies only to this saved baseline.

## Repeat the evaluation

Run from the TruVue repo root in PowerShell. Keep scan1.ply and scan2.ply next to scan_alignment.mlp.

```powershell
python -m pip install numpy scipy plyfile
$project = '..\TruVue Project Files'
$results = Join-Path $project 'Results\Meadow baseline'
$scan = Join-Path $project 'Datasets\meadow_dslr_scan_eval\meadow\dslr_scan_eval\scan_alignment.mlp'
python scripts/evaluate_meadow.py (Join-Path $results 'truvue_dense_confidence.ply') $scan --landmarks docs/meadow/meadow-1280-transferred-camera-correspondences.json --max-anchor-error 0.15
python scripts/evaluate_meadow.py (Join-Path $results 'meadow-1600.ply') $scan --landmarks docs/meadow/meadow-1600-camera-correspondences.json --max-anchor-error 0.15
```

The evaluator prints JSON. Use the --output flag to save a copy. A fresh reconstruction can use a different coordinate frame and needs a new alignment.
