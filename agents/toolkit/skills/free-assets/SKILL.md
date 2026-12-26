---
name: free-assets
description: Use when the look or sound the direction asks for needs more than code can draw (realistic materials, environment lighting, 3D models, sound effects, music, fonts, icons). Finds free assets whose licence allows use, adds them to the project, and records where each came from.
---

# Free assets

Procedural art has a ceiling. When `planning/DIRECTION.md` asks for realism or a specific style that
code alone will not reach, use free assets, legally and traceably.

Good sources (check each asset's own licence, it can differ from the site's):
- **Poly Haven** (polyhaven.com): HDRIs, PBR textures, models. CC0.
- **ambientCG** (ambientcg.com): PBR materials. CC0.
- **Kenney** (kenney.nl): game models, sprites, UI, sounds. CC0.
- **Quaternius** (quaternius.com): low-poly models. CC0.
- **OpenGameArt** (opengameart.org): many licences: prefer CC0 or CC-BY.
- **Freesound** (freesound.org): sounds. Prefer CC0; CC-BY needs credit.
- **Google Fonts / Fontsource**: open fonts (OFL). **Lucide, Phosphor, Heroicons**: icons (MIT/ISC).

How:
1. Search with the web tools for the asset that fits the direction. Prefer small file sizes: a 1k or
   2k texture, a compressed `.glb`, an `.ogg` or short `.mp3`.
2. Download it with `curl -L -o <assets path> <direct file URL>` into the project's assets folder
   (for a Vite project, `public/assets/`).
3. Add a line to `ASSETS.md` at the project root: file, source URL, author, licence. A CC-BY asset
   also needs that credit somewhere a player can see it (a credits screen or the README).
4. Load it the way the project's stack expects, with a fallback so the app still works if it fails.
5. Look at it in the browser: does it fit the direction and run smoothly?

Never use an asset whose licence is unclear, "free for personal use" only, or ripped from a
commercial product.
