# TruVue GPU engine (temporary Colab runtime)

This is the reconstruction service that the TruVue page uploads photos to. It runs COLMAP sparse reconstruction followed by CUDA PatchMatch stereo and stereo fusion, aligns the fused cloud's up direction from the registered camera poses, then returns a dense PLY to the page. It avoids rebuilding COLMAP from source by using the CUDA 12 PyCOLMAP Linux wheel for Colab.

## Start the engine in Colab

Use a **T4 GPU runtime**. After pushing this repository commit to GitHub, run:

```python
!git clone https://github.com/nihalchengappabs/Truvue.git /content/Truvue
%cd /content/Truvue
!pip -q install -r backend/requirements.txt
!wget -q https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -O /usr/local/bin/cloudflared
!chmod +x /usr/local/bin/cloudflared
```

Then run this cell and keep it running while TruVue processes a scene:

```python
import os, secrets, subprocess, sys, threading, time
from pathlib import Path

os.environ["TRUVUE_API_KEY"] = secrets.token_urlsafe(32)
api = subprocess.Popen(
    [sys.executable, "backend/reconstruction_api.py"],
    cwd="/content/Truvue",
    env=os.environ.copy(),
    stdout=subprocess.DEVNULL,
    stderr=subprocess.STDOUT,
)
tunnel = subprocess.Popen(
    ["cloudflared", "tunnel", "--url", "http://127.0.0.1:8000", "--no-autoupdate"],
    stdout=subprocess.PIPE,
    stderr=subprocess.STDOUT,
    text=True,
)
print("Session key:", os.environ["TRUVUE_API_KEY"])
for line in tunnel.stdout:
    if "trycloudflare.com" in line:
        import re
        url = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", line)
        if url:
            print("Engine URL:", url.group(0))
            break
print("Keep this cell running. Stop it to disconnect the temporary engine.")
tunnel.wait()
api.terminate()
```

Paste the engine URL and session key into TruVue, select at least three overlapping **photos**, and choose **Reconstruct from photos**. The page uploads each photo in 8 MB chunks (so a large scene is not sent as one oversized request), starts the reconstruction, polls progress, and imports the returned PLY into the viewer. The Colab session must remain connected until the result loads.

The generated `confidence` field is a relative local-density support proxy. It helps visualize where the fused cloud has denser neighborhood support; it is not a calibrated probability or a substitute for comparison with ground truth.

## Reconstruction modes

| Mode | Dense image cap | Neighboring source views | Depth maps |
| --- | ---: | ---: | --- |
| Quick preview | 960 px | Up to 5 | Photometric depth maps with filtering |
| Balanced | 1280 px | Up to 7 | Geometric consistency enabled; 3 PatchMatch iterations |
| High detail | 2400 px | Up to 12 | 8 PatchMatch iterations, 7 px window, geometric consistency |

When `TRUVUE_DENSE_IMAGE_SIZE` is set, it overrides the dense image cap for Balanced and High detail. The presentation notebook uses this to let the presenter choose a resolution that fits the active GPU. Quick preview stays at 960 px.

The fusion stage keeps points supported by at least 5 depth-map pixels in Quick preview, 4 in Balanced, and 3 in High detail. Lower support thresholds can retain more surface samples, with a corresponding increase in weakly supported/noisy points. The geometric consistency and PatchMatch filtering remain enabled. The engine permits up to 4 million fused points by default; the browser renders up to 500,000 at once and the saved point-cloud PLY retains the full result.

After the original scored point cloud is written, the engine also tries COLMAP Poisson meshing at depth 9/10/11 for Quick/Balanced/High detail. A successful mesh is returned as a separate PLY. Mesh generation failure does not discard the original point cloud. The mesh is an inferred surface and can bridge unsupported gaps; use the original PLY for coverage and measurements.

The image cap preserves aspect ratio and does not upscale smaller photos. Source views depend on the cameras that register and overlap. High detail needs more GPU memory and time; if the T4 runs out of memory, use Balanced. High detail settings trade speed for denser depth estimates and can still produce gaps where photos lack overlap or texture. Clients that omit the optional `profile` field retain the engine's previous settings.

### Optional AI foreground isolation

Turn on **Review AI background removal** in the site before reconstructing a capture set. The engine uses `rembg` with the U2Net salient-object model to create per-photo masks and pauses for review. Green pixels are kept; red pixels are removed. Use the Keep/Remove brush to correct a mask, Reset this photo to restore its automatic version, and approve the set before COLMAP starts. Original uploads, original automatic masks, and reviewed masks are stored as separate files; edits never overwrite the uploaded photos or an earlier PLY already open in the viewer. COLMAP applies the approved masks during feature extraction and again to aligned undistorted dense views before point fusion. Inspect thin structures, reflective damage, multiple objects, and occlusions: segmentation may remove real parts, and masking cannot recover surfaces absent from the photos. The first engine run downloads model weights and can take longer; `rembg[cpu]` is included in requirements for compatibility with Colab's CUDA PyCOLMAP environment.

### Compare modes on the same photos

Run each mode with the same captures and GPU. Save the PLY and download its report before starting the next run. Compare registered photos, GPU processing time, visible gaps, and background clutter. The report measures engine processing time after upload and queueing. Compare wall-clock time separately when upload speed matters.

For Meadow, follow the reference-scan procedure in `..\TruVue Project Files\Documents\Meadow evaluation\meadow\README.md` and compare distances and coverage after validating each alignment. Point count alone cannot establish geometric accuracy. For the truck and teddy bear, compare the same angles in Photo colors and check whether each important surface is present.
