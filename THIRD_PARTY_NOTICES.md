# Third-party notices

This repository's own code, documents and examples are MIT (see `LICENSE`).
The notices below cover what the kit uses or is built on. They were checked
against the installed packages and the files in this repository, not copied
from memory. Versions are the ones resolved at the time of writing; check
`package-lock.json` and `kit/audio/sources.json` for the current set.

## Installed JavaScript dependencies

These are installed from npm, not vendored into the repository.

| Package | Version | Licence | Used for |
| --- | --- | --- | --- |
| [three](https://threejs.org) | 0.170.0 | MIT | 3D stage, geometry, materials |
| [gsap](https://gsap.com) | 3.15.1 (range `^3.12.5`) | GSAP Standard "no charge" licence, **not MIT** | the one paused timeline |
| [@gltf-transform/core](https://gltf-transform.dev) | 4.5.1 | MIT | writing the anatomy `.glb` |
| [google-auth-library](https://github.com/googleapis/google-auth-library-nodejs) | 10.9.1 | Apache-2.0 | Vertex AI tokens for the Vertex voice path |
| [@fontsource](https://fontsource.org) packages | 9 packages | SIL Open Font License 1.1 | static faces |
| [@fontsource-variable](https://fontsource.org) packages | 9 packages | SIL Open Font License 1.1 | variable faces |

GSAP's terms are their own: free for the uses their standard licence
describes, with restrictions that MIT would not impose. Read
<https://gsap.com/standard-license/> before redistributing a product that
embeds it. The kit loads GSAP as an npm dependency; it is not relicensed here.

## External programs the pipeline expects

These are not distributed with the repository. The renderer, mixer and checker
call them by name, and `kit/tools/doctor.mjs` reports what is missing.

| Program | Licence | Used for |
| --- | --- | --- |
| FFmpeg | the installed build's own licence (the build here reports GPLv3; other builds are LGPL) | decoding, segment encoding, stills, loudness, contact sheets |
| Playwright + Chromium | Apache-2.0 | seeking the film and capturing frames |
| Python 3 | PSF-2.0 | the registry, the mixer and the tools |
| numpy | BSD-3-Clause | `kit/audio/mix.py` (not installed in every environment) |

## Code and conventions adapted from other projects

| Source | Licence | What is here |
| --- | --- | --- |
| [reanimate](https://github.com/NiazMorshed2007/reanimate) by Niaz Morshed | MIT | `kit/engine/clock.js` and the template reference tools; the notice is `kit/engine/LICENSE-reanimate` |
| [Null Motion](https://github.com/blixvip/NullMotion) HyperFrames | not asserted here | the composition shape (fixed-size root, one paused timeline at `window.__timelines.root`) follows that convention; no code is copied |
| Okabe & Ito (2008), colour-blind-safe palette | a published palette; no code or palette file is bundled | cited as design guidance only; each template carries its own palette |

## Data and media

| Source | Terms | In this repository |
| --- | --- | --- |
| [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/), The Database Center for Life Science | CC BY 4.0; the credit is written beside each `.glb` by `kit/tools/anatomy.mjs` | not bundled; downloaded once to `~/.cache/motion-educator/bodyparts3d` (or `$ANATOMY_CACHE`) |
| [Mixkit](https://mixkit.co) sound effects and music | Mixkit licences: free inside a video, not to be passed on as files | not bundled; `kit/audio/fetch.sh` downloads them, and `sources.json` records each licence |
| NASA Earth imagery in `examples/langit-biru/assets` | NASA imagery is not copyrighted | included; sources and the three-globe provenance are in `examples/langit-biru/assets/SOURCES.md` |
| ElevenLabs narration and composed music in the example films | your rights depend on your own ElevenLabs plan | included so the examples can be re-mixed |
| [three-globe](https://github.com/vasturiano/three-globe) example maps | MIT (the package) | the NASA map copies came from its example images; see the SOURCES file |

## Fonts

The film faces are installed as `@fontsource` and `@fontsource-variable`
packages, all under the SIL Open Font License 1.1. Their licence files are in
each package under `node_modules/@fontsource*/*/LICENSE`. The kit does not
copy font binaries into the repository; `new.mjs` points a workspace at the
installed packages.

## What is not covered

The MIT licence covers this repository's code, documents and examples. Films
you render with it are yours. Third-party assets you add to a film (music,
photographs, anatomy data, a voice performance) keep their own terms; the
fact sheet and the delivery notes are the place to record them.
