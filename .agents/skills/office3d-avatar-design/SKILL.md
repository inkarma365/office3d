---
name: office3d-avatar-design
description: Design, model, animate and profile 3D robot avatars for Office3D using the existing Three.js rig, expressive screen faces and WebGL performance probes.
---

# Office3D avatar design

Read the current project instructions and check the installed Three.js version. Use the existing avatar rig, material conventions and motion loop when the design fits them.

## Design and review

- Define the avatar's office role, the impression it should give a visitor and one gesture that communicates that role.
- Compare silhouettes in black at the actual camera distance and at three quarters. Resolve body proportions and the strongest identifying shape before adding color or detail. Use shape associations as design hypotheses and check what people actually perceive.
- Present a neutral pose, the signature motion and a sheet of screen expressions. Check that the neutral and active states are readable under office lighting and that the avatar still looks approachable in motion.
- If an impression is unclear, compare two versions with the same lighting and camera. Ask which looks more welcoming, capable or easy to approach. Use [Pixar in a Box](https://www.khanacademy.org/computing/pixar/storytelling/visual-language/v/video2) for shape exercises and [RoSAS](https://ieeexplore.ieee.org/abstract/document/8534914) for perception dimensions.

## Build and measure

- Start with procedural hard-surface geometry for robots like Rocca. Reuse the Canvas face, joint ownership and geometry cache. Put static pieces in compatible material batches. Keep independently animated objects live and dispose of per-instance buffers when rebuilding the rig.
- Drive locomotion from the same translation and yaw as the avatar. Keep internal motion stopped at rest and skip visual updates on hidden floors. Test at least straight travel, turning, stopping and replacing the avatar.
- Compare the original and new avatar with the same camera, avatar count, viewport and DPR. Use `scripts/perf-probe.mjs`, `docs/perf-baseline.json` and `tests/perf.spec.mjs`. Inspect main and shadow passes separately. Record draw calls, triangles, geometry and texture counts, and frame-time p95 on representative hardware. Use count guards in CI and treat software-renderer timings as diagnostic.
- Consult [CloudAI-X](https://github.com/CloudAI-X/threejs-skills/tree/5e7d4c81) for Three.js techniques and [cesartevisual's profiling worksheet](https://github.com/cesartevisual/threejs-skills/blob/84f9bcb4/skills/threejs-performance/references/profile.md) for before-and-after measurement. Check examples against the project's Three.js revision.
- Use Blender and [GLB Web Export](https://github.com/pascalorg/skills/tree/main/glb-web-export) when an avatar needs authored geometry or deformation. Confirm loader and decoder compatibility and compare the result in the actual office before adopting an asset pipeline.
