# TruVue GPU engine (temporary Colab runtime)

This is the reconstruction service that the TruVue page uploads photos to. It runs COLMAP sparse reconstruction followed by CUDA PatchMatch stereo and stereo fusion, then returns a dense PLY to the page. It avoids rebuilding COLMAP from source by using the CUDA 12 PyCOLMAP Linux wheel for Colab.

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
