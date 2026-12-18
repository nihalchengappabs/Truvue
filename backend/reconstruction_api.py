"""Temporary GPU reconstruction API for the TruVue browser prototype.

Run this process in Colab with the CUDA-enabled pycolmap-cuda12 wheel. The site
uploads image files to /jobs; COLMAP performs sparse SfM followed by dense MVS.
The returned PLY includes a relative local-density support score. That score is
a visualization aid, not a calibrated estimate of geometric accuracy.
"""

from __future__ import annotations

import os
import hashlib
import shutil
import struct
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Literal
import re

import numpy as np
from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from plyfile import PlyData, PlyElement
from scipy.spatial import cKDTree


WORK_ROOT = Path(os.environ.get("TRUVUE_WORK_ROOT", "/content/truvue-jobs"))
MAX_IMAGES = int(os.environ.get("TRUVUE_MAX_IMAGES", "60"))
MAX_TOTAL_BYTES = int(os.environ.get("TRUVUE_MAX_UPLOAD_BYTES", str(2 * 1024**3)))
MAX_FUSED_POINTS = int(os.environ.get("TRUVUE_MAX_FUSED_POINTS", "4000000"))
MAX_CHUNK_BYTES = 8 * 1024**2
MAX_IMAGE_BYTES = 150 * 1024**2
JOB_TTL_SECONDS = int(os.environ.get("TRUVUE_JOB_TTL_SECONDS", str(6 * 60 * 60)))
API_KEY = os.environ.get("TRUVUE_API_KEY", "")
DENSE_IMAGE_SIZE = int(os.environ.get("TRUVUE_DENSE_IMAGE_SIZE", "0"))
ALLOWED = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"}


def prepare_dense_images(pycolmap, dense, model_dir, images, profile):
    if profile is None and not DENSE_IMAGE_SIZE:
        return pycolmap.undistort_images(dense, model_dir, images)
    size, source_views = {
        None: (DENSE_IMAGE_SIZE, 5),
        "quick": (960, 5),
        "balanced": (1280, 7),
        "detail": (2400, 12),
    }[profile]
    # The presentation notebook can set a device-appropriate cap. Respect it
    # for the quality profiles while keeping Quick preview intentionally small.
    if profile in {"balanced", "detail"} and DENSE_IMAGE_SIZE:
        size = DENSE_IMAGE_SIZE
    options = pycolmap.UndistortCameraOptions()
    options.max_image_size = size
    return pycolmap.undistort_images(
        dense, model_dir, images, undistort_options=options, num_patch_match_src_images=source_views
    )


def build_depth_maps(pycolmap, dense, profile):
    if profile == "quick":
        options = pycolmap.PatchMatchOptions()
        options.geom_consistency = False
        options.filter = True
        pycolmap.patch_match_stereo(dense, options=options)
    elif profile == "balanced":
        options = pycolmap.PatchMatchOptions()
        options.num_iterations = 3
        pycolmap.patch_match_stereo(dense, options=options)
    elif profile == "detail":
        options = pycolmap.PatchMatchOptions()
        options.max_image_size = 2400
        options.num_iterations = 8
        options.window_radius = 7
        options.geom_consistency = True
        pycolmap.patch_match_stereo(dense, options=options)
    else:
        pycolmap.patch_match_stereo(dense)


def camera_up_direction(images_bin: Path) -> np.ndarray | None:
    """Estimate scene up from COLMAP camera orientations stored in images.bin."""
    directions = []
    with images_bin.open("rb") as stream:
        image_count_data = stream.read(8)
        if len(image_count_data) != 8:
            return None
        image_count = struct.unpack("<Q", image_count_data)[0]
        for _ in range(image_count):
            header = stream.read(4 + 8 * 7 + 4)
            if len(header) != 64:
                return None
            values = struct.unpack("<I7dI", header)
            qw, qx, qy, qz = values[1:5]
            name = bytearray()
            while True:
                char = stream.read(1)
                if not char or char == b"\0":
                    break
                name.extend(char)
            if not char:
                return None
            count_data = stream.read(8)
            if len(count_data) != 8:
                return None
            observations = struct.unpack("<Q", count_data)[0]
            stream.seek(observations * 24, os.SEEK_CUR)

            norm = float(np.linalg.norm([qw, qx, qy, qz]))
            if norm <= 1e-12:
                continue
            qw, qx, qy, qz = np.asarray([qw, qx, qy, qz]) / norm
            rotation = np.array([
                [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw)],
                [2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw)],
                [2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy)],
            ])
            # COLMAP camera coordinates point down image rows along +Y.
            up = -rotation[1, :]
            if np.all(np.isfinite(up)):
                directions.append(up)

    if len(directions) < 3:
        return None
    directions = np.asarray(directions)
    agreement = directions @ directions.T
    seed = directions[int(np.argmax(agreement.sum(axis=1)))]
    aligned = directions[(directions @ seed) > 0.5]
    # Prefer the majority orientation; if photos were taken at mixed rolls,
    # the camera-up medoid still gives a stable default instead of skipping alignment.
    mean_up = aligned.mean(axis=0) if len(aligned) >= 3 else seed
    magnitude = float(np.linalg.norm(mean_up))
    return mean_up / magnitude if magnitude > 0.25 else None


def orient_cloud_y_up(ply_path: Path, images_bin: Path) -> bool:
    """Rotate a fused COLMAP cloud so the majority camera-up direction is +Y."""
    up = camera_up_direction(images_bin)
    if up is None:
        return False
    target = np.array([0.0, 1.0, 0.0])
    axis = np.cross(up, target)
    sine = float(np.linalg.norm(axis))
    cosine = float(np.clip(np.dot(up, target), -1.0, 1.0))
    if sine < 1e-8:
        rotation = np.eye(3) if cosine > 0 else np.diag([1.0, -1.0, -1.0])
    else:
        cross = np.array([
            [0.0, -axis[2], axis[1]],
            [axis[2], 0.0, -axis[0]],
            [-axis[1], axis[0], 0.0],
        ])
        rotation = np.eye(3) + cross + cross @ cross * ((1.0 - cosine) / (sine * sine))

    ply = PlyData.read(str(ply_path))
    vertices = ply["vertex"].data.copy()
    names = vertices.dtype.names or ()
    if not all(axis_name in names for axis_name in ("x", "y", "z")):
        raise RuntimeError("The fused PLY does not contain XYZ coordinates.")
    if any(vertices.dtype.fields[axis_name][0].kind != "f" for axis_name in ("x", "y", "z")):
        raise RuntimeError("The fused PLY coordinates must use floating-point values for upright alignment.")
    xyz = np.column_stack([vertices[axis_name] for axis_name in ("x", "y", "z")]).astype(np.float64)
    aligned_xyz = xyz @ rotation.T
    for index, axis_name in enumerate(("x", "y", "z")):
        vertices[axis_name] = aligned_xyz[:, index]
    normal_names = ("nx", "ny", "nz")
    if all(name in names and vertices.dtype.fields[name][0].kind == "f" for name in normal_names):
        normals = np.column_stack([vertices[name] for name in normal_names]).astype(np.float64)
        aligned_normals = normals @ rotation.T
        for index, name in enumerate(normal_names):
            vertices[name] = aligned_normals[:, index]
    elements = [PlyElement.describe(vertices, "vertex")]
    for element in ply.elements:
        if element.name != "vertex":
            elements.append(element)
    temporary = ply_path.with_suffix(".upright.tmp.ply")
    comments = list(ply.comments) + ["TruVue oriented upright from registered camera poses; Y is up"]
    PlyData(elements, text=ply.text, byte_order=ply.byte_order, comments=comments, obj_info=ply.obj_info).write(str(temporary))
    temporary.replace(ply_path)
    return True


app = FastAPI(title="TruVue Reconstruction Engine", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)

JOBS: dict[str, dict[str, Any]] = {}
MASK_SESSIONS: dict[str, Any] = {}
LOCK = threading.Lock()
PROCESS_LOCK = threading.Lock()


def require_api_key(authorization: str | None = Header(default=None)) -> None:
    if not API_KEY:
        raise HTTPException(503, "The reconstruction engine has no session key configured.")
    if authorization != "Bearer " + API_KEY:
        raise HTTPException(401, "Invalid reconstruction engine session key.")


class ImageSpec(BaseModel):
    name: str
    size: int


class JobSpec(BaseModel):
    images: list[ImageSpec]
    profile: Literal["quick", "balanced", "detail"] | None = None
    isolateForeground: bool = False


def update(job_id: str, **changes: Any) -> None:
    with LOCK:
        if job_id in JOBS:
            JOBS[job_id].update(changes, updatedAt=time.time())


def cleanup_expired_jobs(now: float | None = None) -> int:
    """Remove completed/failed jobs and abandoned uploads after the retention window."""
    cutoff = (time.time() if now is None else now) - JOB_TTL_SECONDS
    expired: list[dict[str, Any]] = []
    with LOCK:
        for job_id, job in list(JOBS.items()):
            if job.get("state") in {"uploading", "masking", "queued", "running"}:
                continue
            if job.get("updatedAt", job.get("createdAt", 0)) < cutoff:
                expired.append(JOBS.pop(job_id))
    for job in expired:
        MASK_SESSIONS.pop(job.get("id", ""), None)
        work_dir = job.get("workDir")
        if work_dir:
            shutil.rmtree(work_dir, ignore_errors=True)
    return len(expired)


def expire_abandoned_uploads(now: float | None = None) -> int:
    """Expire uploads that were started but never completed after the retention window."""
    cutoff = (time.time() if now is None else now) - JOB_TTL_SECONDS
    expired: list[dict[str, Any]] = []
    with LOCK:
        for job_id, job in list(JOBS.items()):
            if job.get("state") == "uploading" and job.get("updatedAt", job.get("createdAt", 0)) < cutoff:
                expired.append(JOBS.pop(job_id))
    for job in expired:
        work_dir = job.get("workDir")
        if work_dir:
            shutil.rmtree(work_dir, ignore_errors=True)
    return len(expired)


def validate_uploaded_images(job: dict[str, Any]) -> None:
    """Reject obviously invalid file types and byte-identical captures before COLMAP."""
    fingerprints: dict[str, str] = {}
    invalid: list[str] = []
    for record in job["files"]:
        path = Path(record["path"])
        try:
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            with path.open("rb") as stream:
                signature = stream.read(16)
            valid_signature = (
                signature.startswith(b"\xff\xd8\xff")
                or signature.startswith(b"\x89PNG\r\n\x1a\n")
                or (signature.startswith(b"RIFF") and signature[8:12] == b"WEBP")
                or signature.startswith((b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+"))
            )
            if not valid_signature:
                invalid.append(f"{record['name']} (not a readable image)")
                continue
            if digest in fingerprints:
                invalid.append(f"{record['name']} (duplicate of {fingerprints[digest]})")
            else:
                fingerprints[digest] = record["name"]
        except (OSError, ValueError):
            invalid.append(f"{record['name']} (not a readable image)")
    if invalid:
        examples = "; ".join(invalid[:4])
        more = f" and {len(invalid) - 4} more" if len(invalid) > 4 else ""
        raise RuntimeError(f"Some selected files are invalid or duplicated: {examples}{more}. Remove them and retry.")


def create_foreground_masks(image_paths: list[Path], masks_dir: Path, session: Any, *, background_key: tuple[int, int, int] | None = None) -> None:
    """Mask background in coordinates of the images COLMAP will actually process."""
    from PIL import Image, ImageFilter
    from rembg import remove

    masks_dir.mkdir(parents=True, exist_ok=True)
    for index, source in enumerate(image_paths, start=1):
        with Image.open(source) as opened:
            rgb = opened.convert("RGB")
            raw_mask = remove(rgb, session=session, only_mask=True, post_process_mask=True)
            mask = raw_mask.convert("L") if isinstance(raw_mask, Image.Image) else Image.fromarray(np.asarray(raw_mask)).convert("L")
            if mask.size != rgb.size:
                mask = mask.resize(rgb.size, Image.Resampling.BILINEAR)
            mask = mask.filter(ImageFilter.MinFilter(3)).point(lambda value: 255 if value >= 128 else 0)
            mask.save(masks_dir / f"{source.name}.png", format="PNG", optimize=True)
            if background_key is not None:
                isolated = Image.composite(rgb, Image.new("RGB", rgb.size, background_key), mask)
                image_format = Image.registered_extensions().get(source.suffix.lower())
                if not image_format:
                    raise RuntimeError(f"AI isolation does not support {source.suffix or 'this image format'}.")
                save_options: dict[str, Any] = {}
                if image_format == "JPEG":
                    save_options.update(quality=95, subsampling=0)
                elif image_format == "WEBP":
                    save_options.update(quality=95)
                isolated.save(source, format=image_format, **save_options)
                isolated.close()
            rgb.close()
            mask.close()


def isolate_foreground_images(job: dict[str, Any]) -> tuple[Path, Any]:
    """Create sparse-feature masks; original uploaded images remain unchanged."""
    try:
        from rembg import new_session
    except ImportError as error:
        raise RuntimeError("AI object isolation is not installed in this engine. Restart it with backend requirements installed.") from error
    session = new_session("u2net")
    masks_dir = Path(job["workDir"]) / "masks"
    automatic_masks_dir = Path(job["workDir"]) / "automatic_masks"
    image_paths = [Path(record["path"]) for record in job["files"]]
    create_foreground_masks(image_paths, automatic_masks_dir, session)
    shutil.copytree(automatic_masks_dir, masks_dir, dirs_exist_ok=True)
    return masks_dir, session


def isolate_dense_images(dense: Path, session: Any) -> Path:
    """Recompute aligned masks after undistortion, then apply them before MVS."""
    images_dir = dense / "images"
    image_paths = sorted(path for path in images_dir.iterdir() if path.is_file())
    if not image_paths:
        raise RuntimeError("COLMAP did not create undistorted images for foreground masking.")
    masks_dir = dense / "masks"
    create_foreground_masks(image_paths, masks_dir, session, background_key=(255, 0, 255))
    return masks_dir


def run_stage(job_id: str, stage: str, detail: str, progress: float, operation: Any) -> Any:
    update(job_id, state="running", stage=stage, detail=detail, progress=progress)
    return operation()


def add_relative_support(input_ply: Path, output_ply: Path, job_id: str) -> tuple[int, int]:
    update(job_id, stage="scoring", detail="Adding a relative local-support score to the dense cloud…", progress=0.9)
    ply = PlyData.read(str(input_ply))
    vertices = ply["vertex"].data
    names = vertices.dtype.names or ()
    if not all(axis in names for axis in ("x", "y", "z")):
        raise RuntimeError("The fused PLY does not contain XYZ coordinates.")
    count = len(vertices)
    if count < 1000:
        raise RuntimeError(f"Dense reconstruction produced only {count} points; refusing to call this a dense result.")
    if count > MAX_FUSED_POINTS:
        raise RuntimeError(f"Dense reconstruction produced {count:,} points, above the configured limit of {MAX_FUSED_POINTS:,}.")

    xyz = np.column_stack([vertices[axis] for axis in ("x", "y", "z")]).astype(np.float32)
    tree = cKDTree(xyz)
    distances, _ = tree.query(xyz, k=min(9, count), workers=-1)
    mean_spacing = np.mean(distances[:, 1:], axis=1)
    finite = np.isfinite(mean_spacing) & (mean_spacing > 0)
    if not np.any(finite):
        raise RuntimeError("Could not estimate local point support for the dense cloud.")
    # Dense neighborhoods receive a higher relative support score. Rank mapping
    # limits the effect of outliers and is deliberately labeled non-calibrated.
    spacing = np.log(np.maximum(mean_spacing, np.finfo(np.float32).tiny))
    low, high = np.percentile(spacing[finite], [2, 98])
    confidence = np.zeros(count, dtype=np.float32)
    confidence[finite] = 1.0 - np.clip((spacing[finite] - low) / max(high - low, 1e-8), 0, 1)

    if "confidence" in names:
        vertices = vertices.copy()
        vertices["confidence"] = confidence
    else:
        vertices = np.empty(count, dtype=np.dtype(list(vertices.dtype.descr) + [("confidence", "<f4")]))
        for field in names:
            vertices[field] = ply["vertex"].data[field]
        vertices["confidence"] = confidence
    elements = [PlyElement.describe(vertices, "vertex")]
    for element in ply.elements:
        if element.name != "vertex":
            elements.append(element)
    PlyData(elements, text=ply.text, byte_order=ply.byte_order, comments=ply.comments, obj_info=ply.obj_info).write(str(output_ply))
    return count, int(np.count_nonzero(finite))


def fuse_dense_maps(pycolmap, fused: Path, dense: Path, profile: str | None, masks_dir: Path | None = None) -> None:
    """Keep more useful depth samples in quality modes without disabling filtering."""
    options = pycolmap.StereoFusionOptions()
    options.min_num_pixels = {"quick": 5, "balanced": 4, "detail": 3}.get(profile, 4)
    if masks_dir is not None:
        options.mask_path = str(masks_dir)
    input_type = "photometric" if profile == "quick" else "geometric"
    pycolmap.stereo_fusion(
        fused, dense, input_type=input_type, output_type="ply", options=options
    )


def add_mesh_support(mesh_path: Path, points_path: Path) -> int:
    """Copy nearest point support scores onto Poisson mesh vertices for display."""
    points = PlyData.read(str(points_path))["vertex"].data
    mesh = PlyData.read(str(mesh_path))
    vertices = mesh["vertex"].data
    names = vertices.dtype.names or ()
    if not all(axis in names for axis in ("x", "y", "z")):
        raise RuntimeError("The generated surface mesh does not contain XYZ vertices.")
    if "confidence" not in (points.dtype.names or ()):
        return len(vertices)
    source_xyz = np.column_stack([points[axis] for axis in ("x", "y", "z")]).astype(np.float32)
    mesh_xyz = np.column_stack([vertices[axis] for axis in ("x", "y", "z")]).astype(np.float32)
    _, nearest = cKDTree(source_xyz).query(mesh_xyz, k=1, workers=-1)
    confidence = points["confidence"][nearest]
    if "confidence" in names:
        vertices = vertices.copy()
    else:
        vertices = np.empty(len(vertices), dtype=np.dtype(list(vertices.dtype.descr) + [("confidence", "<f4")]))
        for field in names:
            vertices[field] = mesh["vertex"].data[field]
    vertices["confidence"] = confidence
    elements = [PlyElement.describe(vertices, "vertex")]
    for element in mesh.elements:
        if element.name != "vertex":
            elements.append(element)
    PlyData(elements, text=mesh.text, byte_order=mesh.byte_order, comments=mesh.comments, obj_info=mesh.obj_info).write(str(mesh_path))
    return len(vertices)


def build_surface_mesh(pycolmap, points_path: Path, mesh_path: Path, profile: str | None) -> int:
    """Generate a separate, explicitly inferred Poisson surface mesh."""
    options = pycolmap.PoissonMeshingOptions()
    options.depth = {"quick": 9, "balanced": 10, "detail": 11}.get(profile, 10)
    options.color = True
    pycolmap.poisson_meshing(points_path, mesh_path, options=options)
    if not mesh_path.is_file() or mesh_path.stat().st_size == 0:
        raise RuntimeError("COLMAP did not produce a surface mesh file.")
    return add_mesh_support(mesh_path, points_path)


def process_job(job_id: str) -> None:
    with PROCESS_LOCK:
        _process_job(job_id)


def _process_job(job_id: str) -> None:
    job = JOBS[job_id]
    profile = job["profile"]
    started = time.monotonic()
    root = Path(job["workDir"])
    images = root / "images"
    database = root / "database.db"
    sparse = root / "sparse"
    dense = root / "dense"
    try:
        import pycolmap

        if not any(images.iterdir()):
            raise RuntimeError("No image files were received.")
        validate_uploaded_images(job)

        masks_dir = None
        segmentation_session = MASK_SESSIONS.pop(job_id, None)
        if job.get("isolateForeground"):
            masks_dir = root / "masks"
            if not masks_dir.is_dir() or not any(masks_dir.iterdir()):
                raise RuntimeError("Approved foreground masks are missing. Retry the photo upload and AI review.")
        reader_options = pycolmap.ImageReaderOptions()
        if masks_dir is not None:
            reader_options.mask_path = str(masks_dir)
        run_stage(job_id, "sparse", "Detecting image features and estimating camera calibration…", 0.14, lambda: pycolmap.extract_features(database, images, reader_options=reader_options))
        run_stage(job_id, "sparse", "Matching overlapping photo views…", 0.22, lambda: pycolmap.match_exhaustive(database))
        sparse.mkdir(parents=True, exist_ok=True)
        models = run_stage(job_id, "sparse", "Estimating camera poses and sparse geometry…", 0.30, lambda: pycolmap.incremental_mapping(database, images, sparse))
        if not models:
            raise RuntimeError("COLMAP could not register enough images to create a scene. Try sharper photos with more overlap.")
        model = max(models.values(), key=lambda reconstruction: (
            reconstruction.num_reg_images(), reconstruction.num_points3D()
        ))
        registered = model.num_reg_images()
        if registered < 3:
            raise RuntimeError(f"Only {registered} images registered. Add more overlapping views with visible texture.")
        model_dir = sparse / "best"
        model_dir.mkdir(parents=True, exist_ok=True)
        model.write(str(model_dir))
        update(job_id, registeredImages=registered, totalImages=len(job["files"]), registrationRatio=round(registered / len(job["files"]), 4), sparsePointCount=model.num_points3D())

        dense.mkdir(parents=True, exist_ok=True)
        run_stage(job_id, "dense", "Preparing undistorted images and camera models…", 0.42, lambda: prepare_dense_images(pycolmap, dense, model_dir, images, profile))
        fusion_masks = None
        if segmentation_session is not None:
            update(job_id, detail="Aligning AI masks to the undistorted photos…", progress=0.45)
            fusion_masks = isolate_dense_images(dense, segmentation_session)
        run_stage(job_id, "dense", "Building per-view depth maps with CUDA PatchMatch stereo…", 0.48, lambda: build_depth_maps(pycolmap, dense, profile))
        fused = dense / "fused.ply"
        run_stage(job_id, "dense", "Fusing multi-view depth maps into a dense point cloud…", 0.78, lambda: fuse_dense_maps(pycolmap, fused, dense, profile, fusion_masks))
        upright = orient_cloud_y_up(fused, model_dir / "images.bin")
        update(
            job_id,
            stage="dense",
            detail="Aligning the scene upright from camera direction…" if upright else "Using COLMAP scene orientation…",
            progress=0.86,
            uprightAligned=upright,
        )
        output = root / "truvue_dense_confidence.ply"
        count, _ = add_relative_support(fused, output, job_id)
        mesh_path = root / "truvue_surface_mesh.ply"
        mesh_count = 0
        mesh_error = ""
        try:
            run_stage(job_id, "mesh", "Building an optional surface from the dense points…", 0.92, lambda: build_surface_mesh(pycolmap, output, mesh_path, profile))
            mesh_count = len(PlyData.read(str(mesh_path))["vertex"].data)
        except Exception as error:
            mesh_error = str(error)
            mesh_path = None
        detail = "Dense points and inferred surface mesh are ready." if mesh_path else "Dense point cloud is ready; surface mesh could not be generated."
        update(job_id, state="completed", stage="completed", detail=detail, progress=1.0, pointCount=count, resultPath=str(output), meshAvailable=bool(mesh_path), meshPath=str(mesh_path) if mesh_path else None, meshPointCount=mesh_count, meshError=mesh_error, scoreType="relative local support", isolateForeground=bool(job.get("isolateForeground")), processingSeconds=round(time.monotonic() - started, 1))
    except Exception as error:
        update(job_id, state="failed", stage="failed", detail=str(error), progress=1.0)


@app.get("/health")
def health() -> dict[str, Any]:
    try:
        import pycolmap
        version = getattr(pycolmap, "__version__", "installed")
    except Exception:
        return {"ok": False, "cudaAvailable": False, "detail": "Install the CUDA-enabled pycolmap-cuda12 wheel in Colab."}
    try:
        cuda = Path("/dev/nvidia0").exists() or subprocess.run(["nvidia-smi"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    except OSError:
        cuda = False
    return {"ok": True, "cudaAvailable": bool(cuda), "engine": "COLMAP dense MVS", "pycolmap": version, "cudaRequired": True}


@app.post("/jobs", status_code=201)
def create_job(spec: JobSpec, _: None = Depends(require_api_key)) -> dict[str, Any]:
    cleanup_expired_jobs()
    expire_abandoned_uploads()
    if len(spec.images) < 3:
        raise HTTPException(400, "Select at least three overlapping photos.")
    if len(spec.images) > MAX_IMAGES:
        raise HTTPException(413, f"Select no more than {MAX_IMAGES} images per scene.")
    if any(job.get("state") in {"uploading", "masking", "awaiting_mask_review", "queued", "running"} for job in JOBS.values()):
        raise HTTPException(409, "The GPU is already processing another scene. Wait for it to finish, then retry.")
    try:
        import pycolmap  # noqa: F401
    except Exception as error:
        raise HTTPException(503, "The reconstruction engine is not ready: install pycolmap-cuda12.") from error
    job_id = uuid.uuid4().hex
    root = WORK_ROOT / job_id
    image_dir = root / "images"
    image_dir.mkdir(parents=True, exist_ok=False)
    total = 0
    records = []
    for index, image in enumerate(spec.images):
        suffix = Path(image.name).suffix.lower()
        if suffix not in ALLOWED:
            shutil.rmtree(root, ignore_errors=True)
            raise HTTPException(415, f"Unsupported image type: {suffix or 'unknown'}.")
        if image.size <= 0:
            shutil.rmtree(root, ignore_errors=True)
            raise HTTPException(400, f"{image.name} is empty.")
        if image.size > MAX_IMAGE_BYTES:
            shutil.rmtree(root, ignore_errors=True)
            raise HTTPException(413, f"{image.name} exceeds the 150 MB per-photo limit.")
        if not re.fullmatch(r"[^/\\\x00-\x1f]{1,255}", image.name) or image.name in {".", ".."}:
            shutil.rmtree(root, ignore_errors=True)
            raise HTTPException(400, "A photo has an invalid filename.")
        total += image.size
        if total > MAX_TOTAL_BYTES:
            shutil.rmtree(root, ignore_errors=True)
            raise HTTPException(413, "This image set exceeds the 2 GB upload limit.")
        records.append({"name": image.name, "size": image.size, "uploaded": 0, "path": str(image_dir / f"capture_{index:04d}{suffix}")})
    job = {"id": job_id, "state": "uploading", "stage": "uploading", "detail": f"Preparing to receive {len(records)} photos…", "progress": 0.01, "createdAt": time.time(), "updatedAt": time.time(), "workDir": str(root), "files": records, "totalImages": len(records), "registeredImages": 0, "uploadedImages": 0, "totalUploadBytes": total, "uploadedBytes": 0}
    with LOCK:
        job["profile"] = spec.profile
        job["isolateForeground"] = spec.isolateForeground
        JOBS[job_id] = job
    return {key: value for key, value in job.items() if key not in {"workDir", "files"}}


@app.put("/jobs/{job_id}/images/{index}")
async def upload_image(job_id: str, index: int, request: Request, offset: int = 0, upload_offset: int | None = Header(default=None, alias="Upload-Offset"), _: None = Depends(require_api_key)) -> dict[str, Any]:
    job = JOBS.get(job_id)
    if not job or job.get("state") != "uploading":
        raise HTTPException(404, "Image upload session not found or no longer open.")
    if index < 0 or index >= len(job["files"]):
        raise HTTPException(404, "Photo index not found.")
    record = job["files"][index]
    expected_offset = record["uploaded"]
    if upload_offset is not None:
        offset = upload_offset
    if offset != expected_offset:
        raise HTTPException(409, f"Upload offset mismatch; resume this photo at byte {expected_offset}.")
    body = await request.body()
    if not body or len(body) > MAX_CHUNK_BYTES:
        raise HTTPException(413, "Each upload chunk must be between 1 byte and 8 MB.")
    if expected_offset + len(body) > record["size"]:
        raise HTTPException(413, "This chunk exceeds the declared photo size.")
    mode = "ab" if expected_offset else "wb"
    with open(record["path"], mode) as destination:
        destination.write(body)
    record["uploaded"] += len(body)
    with LOCK:
        job["uploadedBytes"] += len(body)
        job["uploadedImages"] = sum(item["uploaded"] == item["size"] for item in job["files"])
        job["updatedAt"] = time.time()
        job["detail"] = f"Receiving photos: {job['uploadedImages']} of {job['totalImages']} complete."
        job["progress"] = 0.01 + 0.09 * job["uploadedBytes"] / max(job["totalUploadBytes"], 1)
    return {"uploadedBytes": record["uploaded"], "expectedBytes": record["size"], "uploadedImages": job["uploadedImages"], "totalImages": job["totalImages"]}


@app.post("/jobs/{job_id}/start", status_code=202)
def start_job(job_id: str, background: BackgroundTasks, _: None = Depends(require_api_key)) -> dict[str, Any]:
    job = JOBS.get(job_id)
    if not job or job.get("state") not in {"uploading", "awaiting_mask_review"}:
        raise HTTPException(404, "Image upload session not found or already started.")
    incomplete = [record["name"] for record in job["files"] if record["uploaded"] != record["size"]]
    if incomplete:
        raise HTTPException(409, f"Finish uploading all photos first ({len(incomplete)} remaining).")
    if job.get("isolateForeground") and (job.get("state") != "awaiting_mask_review" or not job.get("masksApproved")):
        raise HTTPException(409, "Review and approve the AI masks before reconstruction.")
    update(job_id, state="queued", stage="queued", detail="All photos received; waiting for the GPU…", progress=0.1)
    background.add_task(process_job, job_id)
    return {key: value for key, value in job.items() if key not in {"workDir", "files"}}


@app.post("/jobs/{job_id}/prepare-masks", status_code=202)
def prepare_job_masks(job_id: str, background: BackgroundTasks, _: None = Depends(require_api_key)) -> dict[str, Any]:
    job = JOBS.get(job_id)
    if not job or job.get("state") != "uploading" or not job.get("isolateForeground"):
        raise HTTPException(404, "AI mask review is unavailable for this upload.")
    incomplete = [record["name"] for record in job["files"] if record["uploaded"] != record["size"]]
    if incomplete:
        raise HTTPException(409, f"Finish uploading all photos first ({len(incomplete)} remaining).")
    update(job_id, state="masking", stage="focus", detail="Generating AI foreground masks for review…", progress=0.12)

    def prepare() -> None:
        try:
            validate_uploaded_images(job)
            masks_dir, session = isolate_foreground_images(job)
            MASK_SESSIONS[job_id] = session
            update(job_id, state="awaiting_mask_review", stage="focus", detail="AI masks are ready. Review each photo and correct any missed areas.", progress=0.18, masksApproved=False, maskCount=len(list(masks_dir.glob("*.png"))))
        except Exception as error:
            update(job_id, state="failed", stage="failed", detail=str(error), progress=1.0)

    background.add_task(prepare)
    return {"id": job_id, "state": "masking", "stage": "focus"}


def _review_job(job_id: str) -> dict[str, Any]:
    job = JOBS.get(job_id)
    if not job or job.get("state") != "awaiting_mask_review":
        raise HTTPException(409, "AI masks are not ready for review.")
    return job


@app.get("/jobs/{job_id}/photos/{index}")
def get_review_photo(job_id: str, index: int, _: None = Depends(require_api_key)) -> FileResponse:
    job = _review_job(job_id)
    if index < 0 or index >= len(job["files"]):
        raise HTTPException(404, "Photo index not found.")
    return FileResponse(job["files"][index]["path"])


@app.get("/jobs/{job_id}/masks/{index}")
def get_review_mask(job_id: str, index: int, automatic: bool = False, _: None = Depends(require_api_key)) -> FileResponse:
    job = _review_job(job_id)
    if index < 0 or index >= len(job["files"]):
        raise HTTPException(404, "Photo index not found.")
    root = Path(job["workDir"])
    directory = root / ("automatic_masks" if automatic else "masks")
    path = directory / f"{Path(job['files'][index]['path']).name}.png"
    if not path.is_file():
        raise HTTPException(404, "AI mask not found.")
    return FileResponse(path, media_type="image/png")


@app.put("/jobs/{job_id}/masks/{index}")
async def save_review_mask(job_id: str, index: int, request: Request, _: None = Depends(require_api_key)) -> dict[str, bool]:
    from PIL import Image
    import io

    job = _review_job(job_id)
    if index < 0 or index >= len(job["files"]):
        raise HTTPException(404, "Photo index not found.")
    body = await request.body()
    if not body or len(body) > MAX_IMAGE_BYTES:
        raise HTTPException(413, "Edited mask is empty or too large.")
    try:
        with Image.open(io.BytesIO(body)) as uploaded:
            if uploaded.format != "PNG":
                raise ValueError("Mask must be a PNG image.")
            mask = uploaded.convert("L").point(lambda value: 255 if value >= 128 else 0)
        with Image.open(job["files"][index]["path"]) as photo:
            source_ratio = photo.width / photo.height
            mask_ratio = mask.width / mask.height
            if abs(source_ratio - mask_ratio) > 0.002:
                raise ValueError("Edited mask must have the same aspect ratio as the original photo.")
            if mask.size != photo.size:
                mask = mask.resize(photo.size, Image.Resampling.NEAREST)
        destination = Path(job["workDir"]) / "masks" / f"{Path(job['files'][index]['path']).name}.png"
        mask.save(destination, format="PNG", optimize=True)
        mask.close()
    except Exception as error:
        raise HTTPException(400, f"Could not save this mask: {error}") from error
    update(job_id, masksApproved=False)
    return {"saved": True}


@app.post("/jobs/{job_id}/approve-masks")
def approve_review_masks(job_id: str, _: None = Depends(require_api_key)) -> dict[str, bool]:
    job = _review_job(job_id)
    masks = list((Path(job["workDir"]) / "masks").glob("*.png"))
    if len(masks) != len(job["files"]):
        raise HTTPException(409, "Some AI masks are missing. Reopen the review and try again.")
    update(job_id, masksApproved=True, detail="AI masks reviewed and approved.")
    return {"approved": True}


@app.delete("/jobs/{job_id}")
def cancel_upload(job_id: str, _: None = Depends(require_api_key)) -> dict[str, bool]:
    job = JOBS.get(job_id)
    if not job:
        return {"canceled": True}
    if job.get("state") not in {"uploading", "masking", "awaiting_mask_review", "failed"}:
        raise HTTPException(409, "This reconstruction has already started and cannot be canceled here.")
    update(job_id, state="canceled", stage="canceled", detail="Photo upload canceled.", progress=1.0)
    MASK_SESSIONS.pop(job_id, None)
    shutil.rmtree(job["workDir"], ignore_errors=True)
    return {"canceled": True}


@app.get("/jobs/{job_id}")
def get_job(job_id: str, _: None = Depends(require_api_key)) -> dict[str, Any]:
    cleanup_expired_jobs()
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Reconstruction job not found.")
    return {key: value for key, value in job.items() if key not in {"workDir", "files", "resultPath", "meshPath", "totalUploadBytes", "uploadedBytes"}}


@app.get("/jobs/{job_id}/result")
def get_result(job_id: str, _: None = Depends(require_api_key)) -> FileResponse:
    cleanup_expired_jobs()
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Reconstruction job not found.")
    if job.get("state") != "completed":
        raise HTTPException(409, "The dense reconstruction is not ready yet.")
    return FileResponse(job["resultPath"], media_type="application/octet-stream", filename="truvue_dense_confidence.ply")


@app.get("/jobs/{job_id}/mesh")
def get_surface_mesh(job_id: str, _: None = Depends(require_api_key)) -> FileResponse:
    cleanup_expired_jobs()
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Reconstruction job not found.")
    if job.get("state") != "completed":
        raise HTTPException(409, "The surface mesh is not ready yet.")
    if not job.get("meshAvailable") or not job.get("meshPath"):
        raise HTTPException(404, job.get("meshError") or "A surface mesh was not generated for this result.")
    return FileResponse(job["meshPath"], media_type="application/octet-stream", filename="truvue_surface_mesh.ply")


@app.get("/jobs/{job_id}/preview")
def preview_job(job_id: str, _: None = Depends(require_api_key)) -> dict[str, Any]:
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Reconstruction job not found.")
    return {"registeredImages": job.get("registeredImages", 0), "totalImages": job.get("totalImages", len(job.get("files", []))), "pointCount": job.get("pointCount", 0), "meshAvailable": job.get("meshAvailable", False), "meshPointCount": job.get("meshPointCount", 0), "scoreType": "relative local support", "disclaimer": "Local density is a relative support proxy, not calibrated geometric accuracy."}


if __name__ == "__main__":
    import uvicorn

    WORK_ROOT.mkdir(parents=True, exist_ok=True)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))
