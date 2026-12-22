# TruVue

[Open the live TruVue website](https://truvue.vercel.app)

TruVue is a prototype for reconstructing and reviewing vehicles and incident scenes in 3D. Upload overlapping photos, run reconstruction, inspect the resulting point cloud in photo colors or by relative reliability, and save it as a PLY.

## Run the presentation

**Presenter:** Open `..\TruVue Project Files\Notebooks\TruVue-Presentation.ipynb` in Colab, select a GPU runtime, and run the setup and presentation cells. Use the 1600 px cap for the expo; choose 2000 px only if you have time to wait and the GPU has enough memory. Once the notebook prints **Open TruVue**, share the full link with your testers and leave the presentation cell running.

**Guest:** Open the link, add overlapping photos, select a reconstruction mode, and click **Reconstruct from photos**. The result opens in the viewer when processing finishes. Guests use the link directly, without a Colab login, engine URL, or session key. The link works while the presenter’s GPU runtime and tunnel are active. Anyone with the full link can submit a demo job, so use non-sensitive test captures.

If the notebook fails to print a link, check its GPU and tunnel output. If the runtime was reset, rerun setup and launch so the notebook can issue a fresh link.

## Run the dashboard in VS Code

1. Open the repository root in VS Code.
2. Start **Live Server** from `index.html`.
3. Start the temporary GPU engine using [backend/README.md](backend/README.md).
4. Add at least three overlapping JPG, PNG, WEBP, or TIFF photos, enter the engine URL and session key, then choose **Reconstruct from photos**. Or import an existing `.json` or `.ply` point cloud.

The repository includes the Three.js viewer and PLY loader. With Live Server running on the expo laptop, choose **Open saved 3D model** and select a local PLY. The viewer can load it without an internet connection or GPU engine.

## Navigate the workspace

Use the top navigation to switch between three pages. **Reconstruct** contains photo and video selection, reconstruction settings, and the GPU connection when running locally. A completed reconstruction opens **3D review** automatically. That page contains the viewer, point details, scale calibration, and exports. You can also import a saved PLY or JSON there. **Cases** contains the case list, search, saved versions, and backup tools.

The pages have linkable routes ending in `#/capture`, `#/review`, and `#/cases`. Browser Back and Forward work between them. The routes use the same site address, including the presentation link when running in Colab. Saved cases remain in the browser storage for that address. Use **Export case** before changing presentation links if you need to move a case.

To start a case workflow, open **Cases**, create or select a case, and choose **Reconstruct in case**. Completed results are saved to that case while it is open.

For shared cloud copies, see [Cloud cases](backend/CLOUD_CASES.md) for the Supabase database and storage setup and the case transfer workflow.

## Measure and report an inspection

Open a result in **3D review**. Choose **Calibrate scale**, select two points on a known length, and enter the measured length and unit. Then choose **Measure distance**, click two points on the original cloud, and enter a label and optional note. The displayed distance is the straight line between the selected 3D points. It depends on the quality of the reconstruction and reference measurement.

Add inspection notes and use **Capture view** to save the current viewer angle. Select a case in **Cases**, then use **Save inspection to case** in 3D review. Measurements, scale, notes, and captured views are stored with that result version in the browser database and included in case backups.

**Download case report** saves a printable HTML report with case details, measurements, notes, and captured views. If no views were captured, the current view is captured for the report. Open the file in a browser and use Print to save it as PDF. Reports require an open case and are saved with the current inspection first.

## Case workspace

Choose **New case**, enter a name, optional reference, and date, then select the case. Add captures and reconstruct as usual. Completed results are saved as versions in the open case. Use **Save current captures and result** to save staged captures or an imported result. Search by name or reference and select a case to reopen its captures and latest result. Select a saved result button to open an earlier version.

Cases, original photos and videos, and result files are stored in the current browser's IndexedDB for this site address. They do not sync between devices or addresses. Browser storage can be cleared or evicted, and a new Colab tunnel address has a separate store. Use **Export case** to download a `.truvuecase` backup, then **Import case** at another address or device to restore a copy. Export includes the last saved state, so save changes first. **Delete case** removes the local saved copy after confirmation.

## Choose a reconstruction mode

| Mode | Use it for | Dense settings |
| --- | --- | --- |
| **Quick preview** | Checking framing and camera coverage quickly | 960 px cap, up to five neighboring views, photometric depth estimation |
| **Balanced** (default) | General reconstruction | 1280 px cap, up to seven neighboring views, three PatchMatch iterations |
| **High detail** | Recovering more fine surface detail from sharp, overlapping photos | 2400 px cap, up to twelve neighboring views, eight PatchMatch iterations, larger matching window |

The current engine accepts 3–60 JPG, PNG, WEBP, or TIFF images, with a maximum of 150 MB per photo and 2 GB per set under the default limits. For an object, keep it still and move around it in small steps with the same camera. Cover the front, sides, rear, and upper surfaces with overlap. See the [engine guide](backend/README.md#reconstruction-modes) for the comparison procedure.

## Start from a video

Choose **Select a video** to extract candidate JPEG frames in the browser (MP4, MOV, or WEBM; up to two minutes and 500 MB). TruVue samples frames, ranks them using a simple sharpness estimate, and removes very similar adjacent frames. It then shows a review grid where you can deselect poor or redundant views before adding the chosen frames to the usual photo list. Keep frames with different angles and overlapping views; reconstruction starts only after you click **Reconstruct from photos**. This is browser-based frame selection, not a trained ML model. It needs a modern browser that can decode the video; exact format support varies by device. Review the candidates because automatic sharpness and image-change checks can miss useful views or keep a blurry one.

### Compare video frames with still photos

Use the same object, lighting, background, GPU session, reconstruction mode, and foreground-isolation setting for both runs. Capture a slow video orbit and a separate still-photo orbit that cover the same angles. Keep the object and camera distance steady, and make sure both sets include overlapping front, side, rear, and upper views. Run one reconstruction from the reviewed video frames and another from the still photos. Save each PLY and its **Download report** JSON with clear names such as `object-video.ply` / `object-video-report.json` and `object-photos.ply` / `object-photos-report.json`.

Compare the report fields `processingSeconds`, `registeredImages`, `totalImages`, and `enginePointCount`. Then inspect both PLYs in the viewer from matching angles: note missing surfaces, holes, stray background points, and whether small edges remain recognizable. Video frames can be redundant or blurred, while still photos can cover angles more deliberately; the reports describe the capture set and timing, but do not claim geometric accuracy. Because the video and stills are separate captures, treat this as a practical workflow comparison rather than a controlled comparison of the frame selector alone.

The report for a reconstruction includes a `captureManifest`. For video frames it records the source video name, timestamp, sharpness estimate, and that browser selection/review was used; for still photos it records the selected filenames. Keep the original video/photos alongside the reports if you need to reproduce the comparison later.

## Current behavior

- Selected captures stay in browser memory until **Reconstruct from photos** is clicked. The browser sends the photos to the connected GPU engine in 8 MB chunks. The engine stores the working files for the session.
- The connected engine performs camera pose estimation and dense multi-view stereo, then returns the generated PLY to the viewer. The Colab runtime must stay connected while the job runs.
- Optional **Review AI background removal** generates a foreground mask for each uploaded photo, then pauses before camera matching so you can inspect the red/green preview and brush areas to keep or remove. Original uploads and automatic masks are kept separately from your corrections. The resulting reconstruction is a new output; an earlier model already open in the viewer remains available through the result-version selector. This is most useful when one main object is prominent in each photo; inspect masks carefully around thin structures, damage, multiple objects, and occlusions.
- JSON results can use flat XYZ coordinates, for example `{ "unit": "cm", "xyz": [x, y, z, ...], "upper": [bound, ...] }`, or a `points` array of `{ "x", "y", "z", "confidence" }` objects.
- PLY point clouds can include a scalar `confidence`, `reliability`, `score`, `error`, `err`, `uncertainty`, or `upper` property. The engine-generated `confidence` field is a relative local-density support proxy, not calibrated accuracy. Files without a reliability property are displayed in a neutral color.
- Imported coordinates are centered and uniformly scaled for viewing. The source file is not modified.

Imported results include a summary of displayed points across lower, middle, and higher relative-reliability bands.

## Review and save a scene

- Switch between **Photo colors**, **Reliability**, and **Neutral** while keeping the current angle and zoom. Photo colors are available for PLY files with RGB values.
- Left-click a point to move the orbit focus there. Hold the right mouse button and drag to rotate around that focus. Left-drag also rotates for touch and mouse users. Scroll over a point to focus and zoom toward it. The arrow keys rotate and plus or minus zoom when the viewport is focused. **Expand viewer** gives the reconstruction the full window. **Fit scene** frames the displayed cloud at your current angle. New engine results are automatically oriented upright from registered camera poses when possible.
- **Calibrate scale** lets you click the endpoints of a known length in the cloud and enter its measured real-world distance. The zoom-responsive scale bar then displays mm, cm, m, inches, or feet. Without a known reference measurement, a photo reconstruction has no reliable real-world size; calibration quality also depends on the reconstructed shape and your endpoint selection. Calibration is saved in this browser for the same result file.
- Use **Display** to switch between the original reconstructed points and an optional inferred surface mesh. The mesh can make shape easier to read and can bridge unsupported gaps, so the original points remain the geometry to inspect for photo-supported coverage. Save the two files separately.
- **Save 3D result** downloads the original loaded PLY or JSON, including any RGB and reliability data in that file. Import it later to review the scene without a GPU session.
- Open **Reliability breakdown** to isolate the lower, middle, or higher band while keeping your camera angle. The filter changes the view only.
- **Download report** saves a JSON summary of the points loaded in the viewer, records which band and representation are visible, and includes a warning when the inferred surface view is active. Results generated in the current session also include the mode, engine processing time, registered photo count, dense point count, and selected capture manifest when supplied by the engine or browser.

The viewer renders up to 500,000 points for responsiveness. When an engine result is larger, it keeps a sample for display; **Save 3D result** still downloads the full point-cloud file.

The color map ranks the supplied confidence scores or error values. Error values are scaled relative to the imported file's 95th percentile. The display is not a calibrated probability or a guarantee of real-world accuracy.

## Validation and limits

- Earlier tests reconstructed a teddy bear from 25 photos and returned dense PLY results. The presentation link is confirmed working by the user; the latest higher-density fusion and surface-mesh changes still need a new GPU run.
- These runs preceded the three selectable modes. Compare them on the same photos and GPU before drawing conclusions about speed, coverage, or accuracy.
- Meadow reference-scan evaluation files and repeat instructions are stored in `..\TruVue Project Files\Documents\Meadow evaluation\meadow`. Missing views can leave holes, and the point cloud can include surrounding objects and surfaces.
- The current guest link uses a temporary GPU runtime and tunnel. It works from another device without a Colab login or API key while the presenter keeps the runtime online. A permanent GitHub link that reconstructs without a presenter session requires a separately hosted GPU service; GitHub Pages alone cannot run COLMAP.
- Dense image resolution is capped by the Colab notebook setting for Balanced and High detail. Quick preview remains capped at 960 px. Higher resolution can preserve more detail but increases processing time and GPU memory use; unseen surfaces and missing photo overlap still produce gaps.
- High detail accepts depth samples supported by three fused pixels instead of the default five; Balanced requires four and Quick preview keeps five. This can increase the point count while also admitting less-supported points. The viewer's relative support colors help locate them but are not calibrated accuracy values.
- The separate Poisson surface mesh is a visual estimate from the point cloud, not additional observed measurements. It may close holes or extend across weakly supported areas; keep the original PLY for measurement and comparison.
