# 1. TruVue from the beginning

## The idea

TruVue is a prototype for reconstructing and reviewing objects, vehicles and incident scenes from overlapping photos. The goal is to help an inspector see a scene from more angles, inspect visible details, and keep a record for incident documentation and possible insurance review. It is a student project, not a certified measurement or claim decision system.

A single photo shows one viewpoint. A set of photos taken around a stationary subject gives the reconstruction engine overlapping evidence for where visual features lie in 3D. The output is mainly a point cloud. Each point has a 3D position, and many points carry photo colour. A separate surface mesh may be inferred from those points.

## Five ideas to learn first

1. **Overlap** means the same part appears in multiple photos. Without overlap, the engine may fail to link camera views.
2. **Camera pose** is the estimated position and direction of each camera when it took a photo.
3. **Point cloud** is a collection of 3D samples. Empty spaces in the cloud can mean that the surface was not recovered.
4. **PLY** is the file format TruVue uses to save and reload a reconstructed point cloud or mesh.
5. **Reliability view** colours points according to a relative local density support score. It helps find sparse regions. It is not a measured probability that geometry is correct.

## What a user does

Open the TruVue site, select several sharp, overlapping photos or extract and review frames from a video, choose a mode, connect an available reconstruction engine, and start the job. After processing, inspect the point cloud in 3D review. The user can rotate, zoom, focus on a point, switch colour views, save the PLY, and write an inspection report. An existing PLY can be opened directly for review without rerunning reconstruction.

The current pages are Reconstruct, 3D review, and Cases. Cases can hold captures and result versions in that browser. A case can be exported as a `.truvuecase` archive and imported elsewhere. The project also has an optional Supabase backed case copy feature.

## Why we built it

The aim is to make a 3D review workflow accessible through a browser. A user can document an incident with familiar photo capture, inspect the resulting geometry, and save the result with notes. Potential uses include vehicle inspection and incident documentation. The student prototype does not determine liability or automatically assess damage.

## The expo story

The team plans to use a stronger NVIDIA GPU computer in the morning to produce and save a detailed PLY. At the expo, they plan to use their own laptop to show the site and open that saved PLY. The morning output is still a planned test until the new run completes and the saved file is checked on the expo laptop.
