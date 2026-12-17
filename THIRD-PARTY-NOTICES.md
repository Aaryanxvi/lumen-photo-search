# Third-party notices

Lumen is © 2026 Aaryanxvi and licensed under the Apache License 2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). It includes or uses the work below, each under its own licence.

## Code bundled with the app

| Package | Used for | Licence |
|---|---|---|
| [@huggingface/transformers](https://github.com/huggingface/transformers.js) | Running the models in the browser | Apache-2.0 |
| [onnxruntime-web](https://github.com/microsoft/onnxruntime) | The model runtime (WebAssembly and WebGPU) | MIT |
| [tesseract.js](https://github.com/naptha/tesseract.js) and tesseract.js-core | Reading text in photos | Apache-2.0 |
| [three](https://github.com/mrdoob/three.js) | The globe of places | MIT |
| [exifr](https://github.com/MikeKovarik/exifr) | Dates, places and cameras from photo metadata | MIT |
| [fflate](https://github.com/101arrowz/fflate) | Zip export | MIT |
| [mediabunny](https://github.com/Vanilagy/mediabunny) | Writing the year recap's video file (used as published, unmodified) | MPL-2.0 |
| [Archivo](https://github.com/Omnibus-Type/Archivo) (through @fontsource-variable/archivo) | The wide typeface of the year recap's cards | OFL-1.1 |
| [piexifjs](https://github.com/hMatoba/piexifjs) | Removing location before sharing | MIT |
| [utif](https://github.com/photopea/UTIF.js) | TIFF photos | MIT |
| [topojson-client](https://github.com/topojson/topojson-client) | The flat map | ISC |
| [heic-to](https://github.com/hoppergee/heic-to), with libheif and libde265 | iPhone HEIC photos | LGPL-3.0 |

**About the LGPL part.** heic-to is used unchanged and is built into a file of its own (`assets/heic-to-*.js`), loaded only when a HEIC photo is opened. Its source is at the link above. To use a different version, change it in `package.json` and run `npm run build`.

## Models, downloaded by the browser on first use (not part of this repository)

| Model | Used for | Licence, as stated by its publisher |
|---|---|---|
| [Xenova/siglip-base-patch16-256](https://huggingface.co/Xenova/siglip-base-patch16-256) (Google SigLIP) | Search | Apache-2.0 |
| [onnx-community/siglip2-large-patch16-256-ONNX](https://huggingface.co/onnx-community/siglip2-large-patch16-256-ONNX) (Google SigLIP 2) | Sharper search (optional) | Apache-2.0 |
| [sentence-transformers/clip-ViT-B-32-multilingual-v1](https://huggingface.co/sentence-transformers/clip-ViT-B-32-multilingual-v1) | Search in other languages (optional) | Apache-2.0 |
| [Xenova/clip-vit-base-patch32](https://huggingface.co/Xenova/clip-vit-base-patch32) (OpenAI CLIP) | Search in other languages (optional) | MIT |
| Tesseract English language data | Reading text in photos | Apache-2.0 |
| [opencv/face_detection_yunet](https://huggingface.co/opencv/face_detection_yunet) (YuNet, by Shiqi Yu and others) | Finding faces (optional: People) | MIT |
| [opencv/face_recognition_sface](https://huggingface.co/opencv/face_recognition_sface) (SFace, by Yaoyao Zhong and others) | Telling faces apart (optional: People) | Apache-2.0 |

## Data and imagery bundled with the app

| What | Source | Terms |
|---|---|---|
| Place names (`src/data/cities.json`) | [GeoNames](https://www.geonames.org/), through the all-the-cities package | CC BY 4.0 |
| Land outlines for the flat map | [Natural Earth](https://www.naturalearthdata.com/), through [world-atlas](https://github.com/topojson/world-atlas) (ISC) | Public domain |
| Earth by day (`src/assets/earth.webp`) | Blue Marble Next Generation, NASA Earth Observatory | Not copyrighted; credit NASA Earth Observatory |
| Earth at night (`src/assets/earth-night.webp`) | Black Marble 2016, NASA Earth Observatory | Not copyrighted; credit NASA Earth Observatory |
| Geist typeface | [The Geist Project Authors](https://github.com/vercel/geist-font) | SIL Open Font License 1.1 |
| Paper crumple sound (`src/assets/crumple.mp3`) | “crumple-05.ogg” by drooler, [Freesound 508598](https://freesound.org/people/drooler/sounds/508598/) (its MP3 preview) | CC0 1.0: public domain, no credit required |

## Used only to build and test

TypeScript (Apache-2.0), Vite (MIT), Vitest (MIT), playwright-core (Apache-2.0), all-the-cities (MIT). The sample photos made by `scripts/sample-photos.mjs` come from Unsplash and are not part of this repository.
