# 2. How TruVue works and what is complete

## Processing path

1. The browser accepts 3–60 overlapping JPG, PNG, WEBP or TIFF photos. It can also select candidate frames from a short video using sharpness and similarity rules. The user reviews the frames before reconstruction.
2. Optional AI foreground removal proposes masks for a prominent object. The user can correct and approve masks. Original photos and generated masks are kept separately.
3. The GPU service uses COLMAP through PyCOLMAP to match photos and estimate camera poses. It then estimates depth, fuses depth maps and writes a dense PLY point cloud.
4. The service adds a relative local density support score. It may also create a Poisson surface mesh as a separate PLY. The inferred mesh may bridge gaps, so use the original cloud to inspect photo supported coverage.
5. The site displays the result. The browser displays at most 500,000 points for responsiveness. Saving the original generated PLY retains the full result.

## Modes and performance

Quick preview prioritizes speed with a 960 px image cap. Balanced uses a 1280 px cap and is the normal starting point. High detail uses up to 2400 px, more neighbouring views and more stereo iterations. The presentation notebook may override Balanced and High detail image size to fit the active GPU. High detail can take longer or exceed GPU memory. A higher point count can include more stray points. Compare shape, gaps, registered photos and time on the same photo set.

## Review features

The viewer supports point focus, orbit, zoom, fit scene, expanded view, photo colours, neutral colours and relative reliability colours. It can display an optional mesh. Scale calibration requires a known real world length selected between two cloud points. After calibration, two selected points can be measured in the chosen unit. Measurement quality depends on reconstruction quality and the known reference. Users can save screenshots, notes and a printable case report.

## Storage and hosting

The live website is https://truvue.vercel.app. The site interface can load an existing local PLY. Reconstruction requires a running GPU service. A public website address alone does not supply GPU processing. The repository includes a Colab presentation flow with a temporary public link while its runtime stays connected. The team also plans to use a separate NVIDIA computer for an expo quality run.

Browser cases are stored locally in IndexedDB for that browser and site address. Supabase stores optional shared case metadata and case archive files. The current implementation uses one shared workspace key. Cloud saving and reopening should be tested end to end before claiming it in the expo.

## What is planned next

**Login and user accounts** are planned. They are not an existing, verified part of the current project. The desired direction is for people to have their own accounts and controlled access to cases.

**A site guide or tutorial** is planned. It should teach a first time visitor how to capture overlapping views, connect the engine when needed, reconstruct, inspect, calibrate and save a case. It is not yet a demonstrated feature.

## Accurate claims

Say that TruVue produces an inspectable 3D point cloud from sufficiently overlapping views and that output quality depends on capture and compute. Say that the reliability view shows a relative support score based on local density. Say that real world measurement follows calibration with a known length. Do not claim perfect reconstruction, ground truth accuracy, automatic insurance decisions or universal success from any small photo set.
