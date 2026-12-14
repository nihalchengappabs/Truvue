"""Triangulate the 60 Truck views locally using the benchmark's archived tracks."""
import argparse
import math
import struct
import tarfile
from pathlib import Path


def unpack(fmt, buf, offset):
    return struct.unpack_from("<" + fmt, buf, offset)


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def rotation(w, x, y, z):
    return ((1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)),
            (2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x)),
            (2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)))


def solve(rows):
    for i in range(3):
        k = max(range(i, 3), key=lambda k: abs(rows[k][i]))
        rows[i], rows[k] = rows[k], rows[i]
        pivot = rows[i][i]
        if abs(pivot) < 1e-10:
            return None
        rows[i] = [v / pivot for v in rows[i]]
        for k in range(3):
            if k != i:
                factor = rows[k][i]
                rows[k] = [u - factor*v for u, v in zip(rows[k], rows[i])]
    return tuple(row[3] for row in rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path, help="Truck dataset folder")
    parser.add_argument("--output", type=Path, default=Path("truck-local.ply"))
    args = parser.parse_args()
    selected = {p.name for p in (args.dataset / "TruVue input").glob("*.jpg")}
    if len(selected) != 60:
        parser.error(f"Expected 60 JPEGs in TruVue input, found {len(selected)}.")
    print("[1/3] Reading the archived camera model and feature tracks.", flush=True)
    data = {}
    with tarfile.open(args.dataset / "Truck-captures.tar.gz", "r|gz") as archive:
        for entry in archive:
            name = Path(entry.name).name
            if entry.isfile() and name in {"cameras.bin", "images.bin", "points3D.bin"}:
                data[name] = archive.extractfile(entry).read()
            if len(data) == 3:
                break
    count, cam, model, _, _, fx, fy, cx, cy = unpack("QiiQQdddd", data["cameras.bin"], 0)
    if (count, model) != (1, 1):
        raise ValueError("This script expects the Truck archive's single pinhole camera.")
    buf = data["images.bin"]
    cameras = {}
    offset = 8
    for _ in range(unpack("Q", buf, 0)[0]):
        image_id, *pose, camera_id = unpack("i7di", buf, offset)
        start = offset + 64
        stop = buf.index(b"\0", start)
        name = buf[start:stop].decode()
        count = unpack("Q", buf, stop+1)[0]
        offset = stop+9
        if name in selected:
            if camera_id != cam:
                raise ValueError(f"Unexpected camera model for {name}.")
            r, t = rotation(*pose[:4]), pose[4:]
            rt = tuple(zip(*r))
            cameras[image_id] = (r, t, rt, tuple(-dot(row, t) for row in rt), offset, count)
        offset += 24*count
    if len(cameras) != 60:
        raise ValueError(f"Matched only {len(cameras)} of the 60 photos to the archive.")

    print("[2/3] Triangulating points from the 60 selected views.", flush=True)
    cloud, contributing = [], set()
    error_sum = observations = 0
    model_data = data["points3D.bin"]
    total = unpack("Q", model_data, 0)[0]
    offset = 8
    min_angle_cos = math.cos(math.radians(1))
    for i in range(total):
        if i and i % 20000 == 0:
            print(f"  Checked {i:,}/{total:,} tracks, kept {len(cloud):,} points.", flush=True)
        point_id, _, _, _, red, green, blue, _, count = unpack("QdddBBBdQ", model_data, offset)
        offset += 51
        track = []
        for k in range(count):
            image_id, j = unpack("ii", model_data, offset+8*k)
            if image_id not in cameras:
                continue
            r, t, rt, center, start, n = cameras[image_id]
            if not 0 <= j < n:
                continue
            u, v, match = unpack("ddq", buf, start+24*j)
            if match != point_id:
                continue
            ray = tuple(dot(row, ((u-cx)/fx, (v-cy)/fy, 1)) for row in rt)
            norm = math.sqrt(dot(ray, ray))
            track.append((image_id, r, t, center, tuple(d/norm for d in ray), u, v))
        offset += 8*count
        if len(track) < 2 or all(dot(a[4], b[4]) > min_angle_cos
                                for k, a in enumerate(track) for b in track[:k]):
            continue
        rows = [[0.0]*4 for _ in range(3)]
        for _, _, _, center, ray, _, _ in track:
            for axis in range(3):
                row = [float(axis == j)-ray[axis]*ray[j] for j in range(3)]
                for j in range(3):
                    rows[axis][j] += row[j]
                rows[axis][3] += dot(row, center)
        xyz = solve(rows)
        if xyz is None:
            continue
        errors = []
        for _, r, t, _, _, u, v in track:
            x, y, z = (dot(row, xyz)+shift for row, shift in zip(r, t))
            if z <= 0:
                break
            errors.append(math.hypot(fx*x/z+cx-u, fy*y/z+cy-v))
        if len(errors) == len(track) and max(errors) <= 4:
            cloud.append((*xyz, red, green, blue))
            contributing.update(o[0] for o in track)
            observations += len(errors)
            error_sum += sum(errors)

    if not cloud:
        raise ValueError("No points passed the triangulation filters.")
    print("[3/3] Writing the sparse PLY.", flush=True)
    header = (f"ply\nformat binary_little_endian 1.0\nelement vertex {len(cloud)}\n"
              "property float x\nproperty float y\nproperty float z\n"
              "property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n")
    with args.output.open("xb") as out:
        out.write(header.encode("ascii"))
        for point in cloud:
            out.write(struct.pack("<fffBBB", *point))
    print(f"{len(cloud):,} points | {len(contributing)}/60 contributing views | "
          f"mean reprojection error {error_sum/observations:.2f} px")
    print(args.output.resolve())


if __name__ == "__main__":
    main()
