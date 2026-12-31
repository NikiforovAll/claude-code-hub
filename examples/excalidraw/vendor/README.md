# Libraries

Built by `tools/build-vendor.mjs`. Do not edit these files. To update, change the versions in `tools/package.json`, run `npm install --package-lock-only` there, then `node tools/build-vendor.mjs`.

| Package | Version | License |
|---|---|---|
| @excalidraw/excalidraw | 0.18.1 | MIT |
| @excalidraw/mermaid-to-excalidraw, with Mermaid | 2.2.2 | MIT |
| react, react-dom | 19.3.1 | MIT |

The bundle has 153 packages. Their licenses are in `licenses/THIRD-PARTY.txt`. The build tool is esbuild 0.28.2 (MIT).

The build differs from the packages in three ways:

- The font address on esm.sh is replaced with `/vendor/` of the page, so the page makes no remote request.
- Only the English texts are included.
- The Chinese hand font Xiaolai (12.6 MB) is not included. Chinese text shows in a font of the system.

| Part | Files | Size |
|---|---|---|
| Script at the start | 7 | 1.38 MB, 0.45 MB with gzip |
| Script loaded later, mostly Mermaid | 120 | 5.42 MB |
| Styles | 1 | 0.14 MB |
| Fonts | 25 | 0.44 MB |
