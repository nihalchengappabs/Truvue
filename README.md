# TruVue

TruVue is a scene review workspace for 3D reconstructions made from photos and video. This repository currently contains the dashboard, local capture staging, and an interactive viewer for imported point-cloud results.

## Run the dashboard

1. Open the repository root in VS Code.
2. Start **Live Server** from `index.html`.
3. Add a set of JPG, PNG, WEBP, MP4, WEBM, or MOV captures, or import an existing `.json` or `.ply` point cloud.

The viewer loads Three.js and PLYLoader from jsDelivr. An internet connection is needed for the 3D library.

## Current behavior

- Capture files are kept in browser memory for the current session. They are not sent to a server or saved by this page.
- The browser does not reconstruct uploaded photos yet. It stages the capture set and accepts a reconstruction result for visualization.
- JSON results can use flat XYZ coordinates, for example `{ "unit": "cm", "xyz": [x, y, z, ...], "upper": [bound, ...] }`, or a `points` array of `{ "x", "y", "z", "confidence" }` objects.
- PLY point clouds can include a scalar `confidence`, `reliability`, `score`, `error`, `err`, `uncertainty`, or `upper` property. Files without a reliability property are displayed in a neutral color.
- Imported coordinates are centered and uniformly scaled for viewing. The source file is not modified.

Imported results include a summary of displayed points across lower, middle, and higher relative-reliability bands.

A loaded result can be downloaded as a JSON scene report with point count, score type, reliability bands, and limitations.

The color map ranks the supplied confidence scores or error values. Error values are scaled relative to the imported file's 95th percentile. The display is not a calibrated probability or a guarantee of real-world accuracy.

## Next integration

The next major component is a reconstruction engine that takes the staged capture set, estimates camera poses and scene geometry, estimates point-level reliability, and returns a point-cloud result to this viewer. The team’s current laptop restrictions mean the heavy reconstruction work will need to run in Google Colab or another compute environment; it is not performed by this browser page.
