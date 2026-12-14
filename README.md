# TruVue

TruVue is a workspace for reviewing 3D reconstructions of vehicle damage and incident scenes. The browser dashboard uploads a selected capture set directly to a connected GPU reconstruction engine and loads its returned dense point cloud.

## Run the dashboard

1. Open the repository root in VS Code.
2. Start **Live Server** from `index.html`.
3. Start the temporary GPU engine using [backend/README.md](backend/README.md).
4. Add at least three overlapping JPG, PNG, WEBP, or TIFF photos, enter the engine URL and session key, then choose **Reconstruct from photos**. Or import an existing `.json` or `.ply` point cloud.

The viewer loads Three.js and PLYLoader from jsDelivr. An internet connection is needed for the 3D library.

### Present from a guest link

Open [TruVue-Presentation.ipynb](TruVue-Presentation.ipynb) in Colab on an eligible T4 runtime. Run the setup and presentation cells, then share the full **Open TruVue** link with your testers. Keep the runtime and presentation cell running while they use it. The presentation link opens the viewer with its GPU engine already connected.

Select **Quick preview**, **Balanced**, or **High detail** before reconstructing. Balanced is the default. The [engine guide](backend/README.md#reconstruction-modes) describes the settings and how to compare runs.

## Current behavior

- Selected captures stay in browser memory until **Reconstruct from photos** is clicked. The browser sends the photos to the connected GPU engine in 8 MB chunks. The engine stores the working files for the session.
- The connected engine performs camera pose estimation and dense multi-view stereo, then returns the generated PLY to the viewer. The Colab runtime must stay connected while the job runs.
- JSON results can use flat XYZ coordinates, for example `{ "unit": "cm", "xyz": [x, y, z, ...], "upper": [bound, ...] }`, or a `points` array of `{ "x", "y", "z", "confidence" }` objects.
- PLY point clouds can include a scalar `confidence`, `reliability`, `score`, `error`, `err`, `uncertainty`, or `upper` property. The engine-generated `confidence` field is a relative local-density support proxy, not calibrated accuracy. Files without a reliability property are displayed in a neutral color.
- Imported coordinates are centered and uniformly scaled for viewing. The source file is not modified.

Imported results include a summary of displayed points across lower, middle, and higher relative-reliability bands.

## Review and save a scene

- Switch between **Photo colors**, **Reliability**, and **Neutral** while keeping the current angle and zoom. Photo colors are available for PLY files with RGB values.
- Drag to rotate and scroll to zoom. With the viewport focused, use the arrow keys to rotate and plus or minus to zoom. **Expand viewer** gives the reconstruction the full window. **Fit scene** frames the displayed cloud at your current angle. **Flip upright** rotates the view 180°.
- **Save 3D result** downloads the original loaded PLY or JSON, including any RGB and reliability data in that file. Import it later to review the scene without a GPU session.
- Open **Reliability breakdown** to isolate the lower, middle, or higher band while keeping your camera angle. The filter changes the view only.
- **Download report** saves a JSON summary with full cloud band totals and records which band is visible.

The color map ranks the supplied confidence scores or error values. Error values are scaled relative to the imported file's 95th percentile. The display is not a calibrated probability or a guarantee of real-world accuracy.

## Next integration

The current engine is a temporary Colab service. Its endpoint is session-specific and the Colab runtime must remain connected during reconstruction. A later deployment can replace this temporary endpoint with a persistent GPU service.

## Meadow evaluation

See the [Meadow comparison](docs/meadow/README.md) for results, alignment limits, and repeat instructions.
