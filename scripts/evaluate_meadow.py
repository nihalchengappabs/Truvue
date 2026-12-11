"""Compare a TruVue PLY against the aligned ETH3D Meadow laser scans."""
import argparse
import itertools
import json
from pathlib import Path
from xml.etree import ElementTree

import numpy as np
from plyfile import PlyData
from scipy.spatial import cKDTree


def vertices(path):
    data = PlyData.read(str(path))["vertex"].data
    return np.column_stack([data[axis] for axis in "xyz"]), data


def voxel_centers(points, size):
    cells = np.floor(points / size).astype(np.int32)
    _, index = np.unique(cells, axis=0, return_index=True)
    return points[np.sort(index)]


def reference_cloud(project):
    clouds = []
    for scan in ElementTree.parse(project).iter("MLMesh"):
        points, _ = vertices(project.parent / scan.attrib["filename"])
        matrix = np.fromstring(scan.findtext("MLMatrix44"), sep=" ").reshape(4, 4)
        points = points[np.isfinite(points).all(axis=1)]
        clouds.append(points @ matrix[:3, :3].T + matrix[:3, 3])
    return np.concatenate(clouds)


def refine(points, tree, rotation, scale, offset, steps):
    # Trim the worst 20% of matches during fitting to tolerate partial overlap.
    keep = int(len(points) * 0.8)
    for _ in range(steps):
        distance, index = tree.query(scale * points @ rotation.T + offset)
        selected = np.argpartition(distance, keep)[:keep]
        source = points[selected]
        target = tree.data[index[selected]]
        source_center = source.mean(axis=0)
        target_center = target.mean(axis=0)
        a, b = source - source_center, target - target_center
        u, singular, vt = np.linalg.svd(b.T @ a)
        sign = np.sign(np.linalg.det(u @ vt))
        u[:, -1] *= sign
        rotation = u @ vt
        scale = np.clip(
            singular @ [1, 1, sign] / np.sum(a * a), scale * 0.95, scale * 1.05
        )
        offset = target_center - scale * source_center @ rotation.T
    return rotation, float(scale), offset


def align(source, reference):
    rng = np.random.default_rng(7)
    order = rng.permutation(len(source))
    fit = source[order[:800]]
    selection = source[order[800:1600]]
    fine_fit = source[order[:8000]]
    # Keep the candidate-selection points out of the final refinement too.
    fine_fit = np.concatenate([fine_fit[:800], fine_fit[1600:]])
    coarse = voxel_centers(reference, 0.18)
    tree = cKDTree(coarse)
    source_axes = np.linalg.eigh(np.cov(fit.T))[1]
    target_axes = np.linalg.eigh(np.cov(coarse.T))[1]
    scale_seed = np.sqrt(coarse.var(axis=0).sum() / fit.var(axis=0).sum())

    def score(params):
        r, s, t = params
        distances = tree.query(s * selection @ r.T + t)[0]
        return np.quantile(distances, 0.65)

    candidates = []
    for axes in itertools.permutations(range(3)):
        for signs in itertools.product((-1, 1), repeat=3):
            rotation = (target_axes[:, axes] * signs) @ source_axes.T
            if np.linalg.det(rotation) <= 0:
                continue
            for factor in (0.65, 1, 1.45):
                scale = scale_seed * factor
                offset = coarse.mean(axis=0) - scale * fit.mean(axis=0) @ rotation.T
                candidates.append(refine(fit, tree, rotation, scale, offset, 32))
    candidates.sort(key=score)
    fine_tree = cKDTree(voxel_centers(reference, 0.06))
    refined = [refine(fine_fit, fine_tree, *candidate, 30) for candidate in candidates[:4]]

    def fine_score(params):
        r, s, t = params
        return float(np.quantile(fine_tree.query(s * selection @ r.T + t)[0], 0.65))

    refined.sort(key=fine_score)
    return refined[0], [fine_score(params) for params in refined]


def landmark_alignment(path, max_error):
    """Fit a similarity from matched landmarks and check unused landmarks."""
    data = json.loads(path.read_text(encoding="utf-8"))

    def pairs(key, minimum):
        values = np.asarray(data[key], dtype=np.float64)
        if values.ndim != 3 or values.shape[1:] != (2, 3) or len(values) < minimum:
            raise ValueError(f"{key} needs at least {minimum} [PLY XYZ, scan XYZ] pairs.")
        if not np.isfinite(values).all():
            raise ValueError(f"{key} contains non-finite coordinates.")
        return values

    fit = pairs("fit", 4)
    check = pairs("check", 3)
    for pair in check:
        if np.any(np.linalg.norm(fit - pair, axis=2) < 1e-8):
            raise ValueError("Check landmarks must be different from fitting landmarks.")
    source, target = fit[:, 0], fit[:, 1]
    center_source, center_target = source.mean(0), target.mean(0)
    a, b = source - center_source, target - center_target
    if min(np.linalg.matrix_rank(a), np.linalg.matrix_rank(b)) < 3:
        raise ValueError("Use fitting landmarks spread across different surfaces and heights.")
    u, singular, vt = np.linalg.svd(b.T @ a)
    sign = np.sign(np.linalg.det(u @ vt))
    u[:, -1] *= sign
    rotation = u @ vt
    scale = float(singular @ [1, 1, sign] / np.sum(a * a))
    offset = center_target - scale * center_source @ rotation.T
    errors = np.linalg.norm(scale * check[:, 0] @ rotation.T + offset - check[:, 1], axis=1)
    if errors.max() > max_error:
        raise ValueError(
            f"Independent landmark error reached {errors.max():.3f} m "
            f"(limit {max_error:.3f} m). Check the correspondences before scoring."
        )
    return (rotation, scale, offset), errors.tolist()


def evaluate(cloud_path, scan_project, landmarks=None, max_anchor_error=0.10):
    points, data = vertices(cloud_path)
    if "confidence" not in data.dtype.names:
        raise ValueError("The reconstruction needs a per-vertex confidence property.")
    confidence = data["confidence"]
    if len(points) < 2000 or not np.isfinite(points).all():
        raise ValueError("Expected at least 2,000 finite reconstruction points.")
    if not np.isfinite(confidence).all() or np.any((confidence < 0) | (confidence > 1)):
        raise ValueError("Confidence must contain finite values between zero and one.")

    candidate_errors = None
    check_errors = None
    if landmarks:
        (rotation, scale, offset), check_errors = landmark_alignment(landmarks, max_anchor_error)
    reference = reference_cloud(scan_project)
    if not landmarks:
        (rotation, scale, offset), candidate_errors = align(points, reference)
    aligned = scale * points @ rotation.T + offset
    # Use the full laser data for accuracy and one occupied voxel sample for coverage.
    distance = cKDTree(reference).query(aligned, workers=4, eps=0.01)[0]
    coverage_reference = voxel_centers(reference, 0.10)

    def summarize(mask):
        if not mask.any():
            return {"points": 0, "median_m": None, "p90_m": None,
                    "coverage_10cm_pct": 0.0, "coverage_20cm_pct": 0.0}
        coverage_dist = cKDTree(aligned[mask]).query(
            coverage_reference, workers=4, distance_upper_bound=0.200001
        )[0]
        median, p90 = np.quantile(distance[mask], [0.5, 0.9])
        return {"points": int(mask.sum()), "median_m": float(median), "p90_m": float(p90),
                "coverage_10cm_pct": float(100 * np.mean(coverage_dist <= 0.10)),
                "coverage_20cm_pct": float(100 * np.mean(coverage_dist <= 0.20))}

    return {
        "cloud": cloud_path.name,
        "reference_points": len(reference),
        "coverage_reference_samples": len(coverage_reference),
        "coverage_reference_voxel_m": 0.10,
        "scale": scale,
        "rotation": rotation.tolist(),
        "translation": offset.tolist(),
        "alignment_method": "landmarks_with_independent_check" if landmarks else "provisional_automatic",
        "independent_landmark_errors_m": check_errors,
        "candidate_alignment_p65_m": candidate_errors,
        "all": summarize(np.ones(len(points), dtype=bool)),
        "lower": summarize(confidence < 1/3),
        "middle": summarize((confidence >= 1/3) & (confidence < 2/3)),
        "higher": summarize(confidence >= 2/3),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cloud", type=Path)
    parser.add_argument("scan_alignment", type=Path)
    parser.add_argument("--output", type=Path, help="Also write the evaluation as JSON.")
    parser.add_argument('--landmarks', type=Path, help='JSON with fit and check arrays of [PLY XYZ, aligned scan XYZ] pairs.')
    parser.add_argument('--max-anchor-error', type=float, default=0.10, help='Maximum independent landmark error in metres.')
    args = parser.parse_args()
    if not np.isfinite(args.max_anchor_error) or args.max_anchor_error <= 0:
        parser.error('--max-anchor-error must be finite and positive.')
    report = json.dumps(evaluate(args.cloud, args.scan_alignment, args.landmarks, args.max_anchor_error), indent=2)
    if args.output:
        args.output.write_text(report + "\n", encoding="utf-8")
    print(report)


if __name__ == "__main__":
    main()
