# TruVue handoff for the NVIDIA computer

## Project and links

TruVue reconstructs a 3D point cloud from overlapping photos and lets users inspect, measure and save incident cases. It also supports optional inferred meshes, foreground mask review and video frame selection.

- Repository: https://github.com/nihalchengappabs/Truvue
- Website: https://truvue.vercel.app
- Target computer: Windows with NVIDIA GeForce GTX 1660 Ti. Confirm actual VRAM, driver, OS and available disk space on that computer.

The website is the interface. Reconstruction needs a separate GPU engine running on a compatible computer or cloud runtime. Vercel does not provide the CUDA GPU for this engine. A local address such as 127.0.0.1 only refers to the device opening it.

## Current state and limits

- The user reported the site working and a successful cloud case read. A complete fresh GPU run and cloud upload/download on the GTX machine remain to be verified.
- `backend/reconstruction_api.py` runs COLMAP through PyCOLMAP, creates a dense PLY and tries to produce a separate inferred mesh. `backend/README.md` describes modes and optional masks.
- `backend/cloud_app.py` combines the engine with Supabase case endpoints. Case metadata uses `truvue.cases`, archives use the private `truvue-cases` bucket. The Data API must expose `truvue` and the backend key must have the required permissions.
- The existing `scripts/start-cloud.ps1` starts the cloud service on Windows with a private local configuration. It does not install a CUDA-enabled COLMAP engine. The documented `pycolmap-cuda12` setup targets Linux/Colab. Do not assume the same wheel works on native Windows or that the GTX is compatible with every CUDA build.
- Point count does not prove accuracy. Missing views, reflective surfaces and poor texture can leave gaps. Meshes may bridge gaps. Real-world scale needs a known measurement.
- A previously exposed Supabase secret needs rotation if it has not already been rotated. Never put server secrets in GitHub, browser code, screenshots or chat. Use a new server-side credential after rotation.

## First session on the GPU computer

1. Open this repository in VS Code. If it is not on the computer, clone it from the repository link. Open the repository folder and its terminal.
2. Run `git status` and `git pull --ff-only` if the checkout is clean. If there are local changes, preserve them and ask the next assistant to inspect before pulling.
3. Run `nvidia-smi` in PowerShell. Record the GPU name, driver and memory. If it fails, check Device Manager and install a supported NVIDIA driver from NVIDIA. Reboot if required.
4. Ask the next assistant to inspect `backend/README.md`, `backend/reconstruction_api.py`, `backend/requirements.txt`, `backend/requirements-cloud.txt` and `scripts/start-cloud.ps1`. Verify current official COLMAP/PyCOLMAP installation instructions for this GPU and Windows before installing. Consider WSL2 with NVIDIA GPU support if the native Windows build lacks CUDA dense stereo. Check GPU visibility inside the chosen environment too.
5. Establish a compatible engine first. Install its dependencies in an isolated environment using the verified platform instructions. The default engine work directory is `/content/truvue-jobs`; set `TRUVUE_WORK_ROOT` to a writable local directory for the chosen OS. Set a private random `TRUVUE_API_KEY` in the server environment. Start `backend.reconstruction_api:app` with Uvicorn, or `backend.cloud_app:app` if cloud cases are configured. Keep the terminal running. Consult the code for the health endpoint and authentication requirements.
6. For cloud cases, configure `TRUVUE_SUPABASE_URL`, `TRUVUE_SUPABASE_STORAGE_KEY`, `TRUVUE_SUPABASE_BUCKET=truvue-cases` and the workspace key only on the backend. Do not paste credentials into chat. The Windows helper can prompt for keys and store them encrypted for the current Windows user. See `backend/CLOUD_CASES.md`. Test both upload and download with a small non-sensitive case. The code limits case archives to 50 MB.
7. Open the website. In a local checkout, use Live Server for `index.html` if needed. Enter the reachable engine URL and matching session key where the site asks. HTTPS sites may block HTTP local connections depending on browser policy. For remote access, use an authorized HTTPS endpoint with authentication and appropriate CORS; avoid exposing an unauthenticated GPU service. Network issues can be isolated by checking local health first, then the external URL.
8. Test with 3–60 overlapping, sharp photos of a stationary object, including front, sides, rear and top. Start with Balanced, then compare High detail on the same set if memory permits. Inspect the original points, orientation, missing surfaces, and optional mesh. Save the PLY and report. Record total elapsed time, registered photos, point count and any errors.

## Troubleshooting

- `Invalid schema: truvue` / `PGRST106` means the schema is not exposed in the Supabase Data API settings. Check the correct project and grants. Keep row-level security enabled and grant only necessary access.
- `Failed to fetch` can mean the engine is stopped, URL unreachable, browser blocked mixed content/CORS, or a tunnel changed. Check browser Network and server logs without sharing keys.
- CUDA out of memory can require a lower dense image size or Balanced mode. Confirm the actual build supports the GPU before changing settings.
- Never publish a Supabase server secret or workspace key. Rotate compromised credentials. A shared workspace key is a prototype access control, and needs stronger user authorization for production.

## What to report back

Share the OS, GPU/VRAM and driver version, chosen engine environment, sanitized health output, whether cloud read/write worked, reconstruction mode, registered image count, time, point count and remaining errors. Redact secrets and sensitive case data.
