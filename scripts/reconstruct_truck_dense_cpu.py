"""CPU stereo experiment on the calibrated Tanks and Temples Truck photos."""
import argparse
import math
import tarfile
from pathlib import Path

import cv2
import numpy as np

from reconstruct_truck_local import rotation, unpack


def load_calibration(dataset, image_names):
    records = {}
    with tarfile.open(dataset / "Truck-captures.tar.gz", "r|gz") as archive:
        for member in archive:
            name = Path(member.name).name
            if member.isfile() and name in {"cameras.bin", "images.bin"}:
                records[name] = archive.extractfile(member).read()
            if len(records) == 2:
                break
    count, camera, model, width, height, fx, fy, cx, cy = unpack(
        "QiiQQdddd", records["cameras.bin"], 0)
    if (count, model) != (1, 1):
        raise ValueError("Expected the Truck archive's single pinhole camera.")
    poses, tracks = {}, {}
    buf = records["images.bin"]
    offset = 8
    for _ in range(unpack("Q", buf, 0)[0]):
        _, *pose, camera_id = unpack("i7di", buf, offset)
        start = offset + 64
        stop = buf.index(b"\0", start)
        name = buf[start:stop].decode()
        count = unpack("Q", buf, stop+1)[0]
        if name in image_names:
            if camera_id != camera:
                raise ValueError(f"Unexpected camera for {name}.")
            poses[name] = np.array(rotation(*pose[:4])), np.array(pose[4:])
            features = np.frombuffer(buf, dtype=[("xy", "<f8", 2), ("id", "<i8")],
                                     count=count, offset=stop+9)
            tracks[name] = set(features["id"][features["id"] >= 0].tolist())
        offset = stop+9+24*count
    if set(poses) != image_names:
        raise ValueError("Some input photos are missing from the camera archive.")
    return poses, tracks, np.array([[fx, 0, cx], [0, fy, cy], [0, 0, 1.]]), (width, height)



def rank_pairs(files, poses, tracks, seeds):
    centers = {name: -r.T @ t for name, (r, t) in poses.items()}
    distance_scale = np.median(np.linalg.norm(seeds - np.median(seeds, axis=0), axis=1))
    candidates = {path: [] for path in files}
    for i, left in enumerate(files):
        for right in files[i+1:]:
            baseline = np.linalg.norm(centers[left.name] - centers[right.name]) / distance_scale
            if not 0.015 <= baseline <= 0.4:
                continue
            view_dot = float(poses[left.name][0][2] @ poses[right.name][0][2])
            if view_dot < 0.80:
                continue
            shared = len(tracks[left.name] & tracks[right.name])
            if shared < 60:
                continue
            overlap = shared / min(len(tracks[left.name]), len(tracks[right.name]))
            score = shared * math.sqrt(overlap) * min(baseline / 0.065, 1) * view_dot
            candidates[left].append((score, right, shared))
            candidates[right].append((score, left, shared))
    for entries in candidates.values():
        entries.sort(reverse=True)
    return candidates


def read_photo(path, original_size, size):
    image = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
    if image is None or image.shape[:2][::-1] != original_size:
        raise ValueError(f"Photo dimensions do not match the camera calibration: {path.name}")
    return cv2.resize(image, size, interpolation=cv2.INTER_AREA)


def disparity(left, right, minimum, count):
    matcher = cv2.StereoSGBM_create(
        minDisparity=minimum, numDisparities=count, blockSize=5,
        P1=200, P2=800, uniquenessRatio=12, speckleWindowSize=80,
        speckleRange=2, disp12MaxDiff=1)
    return matcher.compute(left, right).astype(np.float32) / 16


def stereo_pair(left, right, lp, rp, k, size, seeds):
    r, t = lp
    r2, t2 = rp
    relative_r = r2 @ r.T
    relative_t = t2 - relative_r @ t
    a, b, p1, p2, q, roi1, roi2 = cv2.stereoRectify(
        k, None, k, None, size, relative_r, relative_t.reshape(3, 1), flags=cv2.CALIB_ZERO_DISPARITY, alpha=0)
    axis = int(abs(p2[1, 3]) > abs(p2[0, 3]))
    if abs(p2[axis, 3]) < 1e-8:
        return None
    # Use sparse points visible in both views to choose a sensible disparity range.
    reference = seeds @ r.T + t
    target = seeds @ r2.T + t2
    visible = (reference[:, 2] > 0) & (target[:, 2] > 0)
    for coords in (reference, target):
        projected = coords @ k.T
        with np.errstate(divide="ignore", invalid="ignore"):
            uv = projected[:, :2] / projected[:, 2, None]
        visible &= np.all((uv >= 0) & (uv < size), axis=1)
    depths = (reference[visible] @ a.T)[:, 2]
    depths = depths[depths > 0]
    if len(depths) < 30:
        return None
    low, high = np.percentile(depths, [2, 98])
    disparities = -p2[axis, 3] / np.array([low, high])
    minimum = math.floor(min(disparities)) - 12
    maximum = math.ceil(max(disparities)) + 12
    count = math.ceil((maximum - minimum + 1) / 16) * 16
    reverse_minimum = -(minimum + count - 1)
    if max(0, minimum + count) - min(0, minimum) >= size[axis] - 16:
        return None
    if max(0, reverse_minimum + count) - min(0, reverse_minimum) >= size[axis] - 16:
        return None

    def rectify(image, transform, projection):
        maps = cv2.initUndistortRectifyMap(k, None, transform, projection[:, :3], size, cv2.CV_16SC2)
        return cv2.remap(image, *maps, interpolation=cv2.INTER_LINEAR)

    color = rectify(left, a, p1)
    left_gray = cv2.cvtColor(color, cv2.COLOR_BGR2GRAY)
    right_gray = cv2.cvtColor(rectify(right, b, p2), cv2.COLOR_BGR2GRAY)
    if axis == 1:
        left_gray, right_gray = left_gray.T.copy(), right_gray.T.copy()
        roi1 = roi1[1], roi1[0], roi1[3], roi1[2]
        roi2 = roi2[1], roi2[0], roi2[3], roi2[2]
    d = disparity(left_gray, right_gray, minimum, count)
    reverse = disparity(right_gray, left_gray, reverse_minimum, count)
    yy, xx = np.indices(d.shape)
    match_x = np.rint(xx - d).astype(np.int32)
    reverse_d = reverse[yy, np.clip(match_x, 0, d.shape[1]-1)]
    valid = ((d >= minimum) & (reverse_d >= reverse_minimum)
             & (np.abs(d + reverse_d) <= 1.5))
    for x, y, width, height, cols in ((*roi1, xx), (*roi2, match_x)):
        valid &= (cols >= x) & (cols < x+width) & (yy >= y) & (yy < y+height)
    if axis == 1:
        d, valid = d.T.copy(), valid.T.copy()

    xyz = cv2.reprojectImageTo3D(d, q)
    valid &= np.isfinite(xyz).all(axis=2) & (xyz[:, :, 2] >= low * .85) & (xyz[:, :, 2] <= high * 1.15)
    world = (xyz[valid] @ a - t) @ r
    return world, color[valid][:, ::-1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--width", type=int, choices=[640, 960, 1280], default=960)
    parser.add_argument('--pairing', choices=['adjacent', 'overlap'], default='adjacent')
    parser.add_argument("--pairs", type=int, choices=range(1, 60), default=24, metavar="1-59")
    args = parser.parse_args()
    if args.output.exists():
        parser.error(f"{args.output} already exists. Choose a new filename.")
    files = sorted((args.dataset / "TruVue input").glob("*.jpg"))
    if len(files) != 60:
        parser.error(f"Expected 60 input photos, found {len(files)}.")
    print("[1/3] Loading camera calibration and sparse depth estimates.", flush=True)
    poses, tracks, k, original_size = load_calibration(args.dataset, {p.name for p in files})
    seed_file = args.dataset / "CPU triangulation" / "truck-60-triangulated.ply"
    _, marker, vertices = seed_file.read_bytes().partition(b"end_header\n")
    if not marker or len(vertices) % 15:
        raise ValueError("Expected the original packed Truck baseline PLY.")
    dtype = np.dtype([("xyz", "<f4", 3), ("rgb", "u1", 3)])
    seeds = np.frombuffer(vertices, dtype=dtype)["xyz"]
    scale = args.width / original_size[0]
    size = (args.width, round(original_size[1] * scale))
    k[0] *= size[0] / original_size[0]
    k[1] *= size[1] / original_size[1]
    cv2.setNumThreads(4)
    span = np.percentile(seeds, 95, axis=0) - np.percentile(seeds, 5, axis=0)
    voxel = float(max(span) / 6000)
    if voxel <= 0:
        raise ValueError("Sparse cloud has no usable extent.")

    points, colors = [], []
    attempted = {}
    covered = set()
    if args.pairing == 'overlap':
        ranked = rank_pairs(files, poses, tracks, seeds)
        references = np.linspace(0, len(files)-1, args.pairs).round().astype(int)
        choices = [(files[index], ranked[files[index]][:4]) for index in references]
        print('[2/3] Trying the best overlapping photo pairs across the sequence.', flush=True)
    else:
        references = np.linspace(0, len(files)-2, args.pairs).round().astype(int)
        choices = [(files[index], [(0, files[index+1], None)]) for index in references]
        print('[2/3] Estimating CPU stereo depth from adjacent views.', flush=True)

    for step, (left, candidates) in enumerate(choices, 1):
        if not candidates:
            print(f'  View {step}/{len(choices)}: no suitable match for {left.name}', flush=True)
        for _, right, shared in candidates:
            pair = frozenset((left, right))
            if pair in attempted:
                if attempted[pair]:
                    break
                continue
            label = f'  View {step}/{len(choices)}: {left.name} + {right.name}'
            if shared is not None:
                label += f' ({shared:,} shared tracks)'
            print(label, flush=True)
            result = stereo_pair(read_photo(left, original_size, size), read_photo(right, original_size, size),
                                 poses[left.name], poses[right.name], k, size, seeds)
            usable = result is not None and len(result[0]) >= 100
            attempted[pair] = usable
            if not usable:
                print('    Skipped: insufficient consistent depth.', flush=True)
                continue
            xyz, rgb = result
            points.append(xyz)
            colors.append(rgb)
            covered.update(pair)
            print(f'    Kept {len(xyz):,} depth samples.', flush=True)
            break

    if not points:
        raise RuntimeError("No stereo depths passed the consistency checks.")
    print("[3/3] Combining nearby points and exporting the PLY.", flush=True)
    xyz = np.concatenate(points)
    rgb = np.concatenate(colors)
    _, keep = np.unique(np.floor(xyz / voxel).astype(np.int64), axis=0, return_index=True)
    result = np.empty(len(keep), dtype=dtype)
    result["xyz"], result["rgb"] = xyz[keep], rgb[keep]
    header = (f"ply\nformat binary_little_endian 1.0\nelement vertex {len(result)}\n"
              "property float x\nproperty float y\nproperty float z\n"
              "property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n")
    with args.output.open("xb") as output:
        output.write(header.encode("ascii"))
        output.write(result.tobytes())
    print(f"{len(result):,} points | {len(points)}/{len(attempted)} pairs contributed | {len(covered)}/60 photos contributed")
    print(args.output.resolve())


if __name__ == "__main__":
    main()
