# 3. Expo preparation and ChatGPT study guide

## What to demonstrate

1. Show the Reconstruct page and explain photo overlap and the GPU service.
2. Show the morning input photos alongside the saved morning PLY, if the run succeeds.
3. Open the saved PLY on the expo laptop using **Open saved 3D model** or **Import 3D result**. Rotate and zoom. Click an ear, paw or another detail and orbit around that focus.
4. Switch between photo colours and relative reliability colours. Explain that sparse regions need closer inspection. The score is not a calibrated accuracy probability.
5. Show a mesh only if the GPU run produces one. Explain that it is an inferred surface.
6. If rehearsed and working, show scale calibration from a known distance, a measurement, an inspection note, a screenshot and a case report.
7. Explain what comes next. Login and a guided tutorial are planned improvements. Avoid presenting them as finished until implemented and tested.

## Likely judge questions

**How do photos become 3D?** COLMAP matches visual features across overlapping views, estimates camera poses, computes depth maps and fuses samples into a coloured point cloud.

**Why do we need many angles?** Each photo sees limited surfaces. Different overlapping views help recover the object's sides and support camera matching.

**Why are there holes?** Some surfaces are unseen or hard to match because of glare, blur, low texture, occlusion or insufficient overlap.

**What does the colour score mean?** It visualizes relative local point density support. It does not certify geometric accuracy.

**Why a mesh?** A mesh makes the shape easier to view. It is inferred from the cloud and can fill gaps that the photographs did not establish.

**Can the system measure real distances?** Yes, after the user calibrates the model using a known real world length. Accuracy depends on the reference and the reconstructed geometry.

**Does the site run reconstruction by itself?** It is the browser interface. The COLMAP pipeline runs on a connected GPU computer or cloud runtime. A saved PLY can be inspected later on the expo laptop.

**What does the database do?** It supports optional shared case metadata and archives. Browser local storage handles cases on one device. Login and per user case access are future work.

**What is AI or ML here?** COLMAP performs photogrammetric matching and reconstruction. Optional AI segmentation proposes foreground masks. Video frame selection uses browser based sharpness and similarity rules rather than a trained selection model.

## Study prompt to paste into ChatGPT

I am the partner presenting TruVue at our student project expo tomorrow. I am a beginner and did not learn the project earlier. Read these three study documents, the repository at https://github.com/nihalchengappabs/Truvue and the live site at https://truvue.vercel.app. First teach me the project in simple words, then quiz me one question at a time. Cover the complete user workflow, COLMAP reconstruction, why overlap matters, point clouds and PLY, relative reliability, meshes, calibration, cases, database, current limitations and the planned login and site tutorial. Correct my answers and repeat weak areas. Help me rehearse a two minute explanation and a live demo. Check the current repository before claiming any feature is complete. Distinguish our planned morning GPU run from results already verified. Do not ask for secret keys.
