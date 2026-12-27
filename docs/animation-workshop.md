# Animation Workshop

Animation Tools always opens on Setup. Enable it and choose Mountain Storytelling, Block Stories, Cartoon Voxel or Workshop. Choose one preset or style. Previewing and downloading do not switch the current selection. Selecting a replacement switches Build to just that style on the next turn; all other downloads stay available. Turning the add-on off disables all animation tools without clearing the choice. Older profiles with multiple selections need one explicit choice.

Workshop combines the built-in styles, the optional local import and approved online styles in one searchable list. The online catalog reads approved styles from `ROXY_CATALOG_BASE` (default `https://roxy.gg`). Search and paging use `/api/animations`; opening a guide or preview requests that asset only. Installation retains the verified guide and thumbnail in local user data. The agent only sees installed guides when enabled. A withdrawn style is no longer served, but offline installations are not recalled. The desktop Workshop does not submit styles.

The server implementation, migration and reviewer setup are in `roxy.gg/docs/animations.md`. Deploy it first. Registration as a wallpaper reviewer also grants animation review access.

## Export defaults

Settings > Animation Tools > Advanced settings > Export defaults saves the frame dimensions and rate for previews and MP4s. The initial format is 1920 x 1080 at 30 fps. Width and height must be even, 64 to 3840 pixels per side, up to 8,294,400 pixels total. Frame rates are 1 to 60 whole fps. Per-render `width`, `height` and `fps` override saved values without changing them. Omit `portrait` to use the supplied orientation. The short edge of the logical layer canvas stays at 720 units, so existing compositions scale with resolution.

## Shorts Studio

Use **Download tools + Remotion** to install the pinned [Shorts Studio Skills](https://github.com/fahniazz/shorts-studio-skills/tree/63b9d9f9f1d3b43b1cd6a882bb12efff76cc15ee) archive, private Node 24, the engine's locked npm tree with scripts disabled, and Remotion's Chrome Headless Shell. The staged install must produce a test MP4 before activation. No global skill or project dependency changes. Requires system tar, internet for setup, and a supported Chrome environment (Windows x64, macOS or Linux x64/arm64). Windows x64 is tested. See [Remotion licensing](https://www.remotion.dev/license), especially before commercial use. The upstream MIT licenses remain in `studio/LICENSE` (Fahni) and `studio/skills/cartoon-3d-short/LICENSE` (Mr omi).

Select one of the eight example cards. Roxy exposes `shorts_guide`, `shorts_preview` and `shorts_render` in writable Build sessions. The upstream GIFs are reference clips, not editable projects. The renderer uses the upstream cartoon cast, original procedural Three.js scenes and voxel props, not game assets or in-game recording. Only the selected preset can render. Guides are paginated and optional; commands in them are not run. No Python, game installation, automatic transcription or TTS service is required. Supply narration and word timings explicitly. A green caption pass is available with `green: true`.

Shorts use the saved dimensions oriented vertically by default. Up to 48 scenes, 180 seconds total. `short.json` can be passed back as tool input from the same workspace. For example:

```json
{
  "scenes": [{ "preset": "invented-lighthouse", "seconds": 4, "camera": "push" }],
  "words": [{ "text": "At midnight", "start": 0.2, "end": 1.6 }]
}
```

`npm run smoke:shorts` tests selection and schemas offline. Run `node test/.out/shorts.cjs --live` afterwards for a clean download and an eight-scene render with a generated test tone (requires FFmpeg and FFprobe on PATH). Set `ROXY_SHORTS_TEST_ROOT` to an existing animation-tools directory to reuse its runtime instead.

## NoCodeHack Animation Engine

On Windows x64, choose **Download full setup** on the NoCodeHack Animation Engine card. This installs the [pinned source](https://github.com/nocodehack/animation-engine/tree/6f317821e63c1afcaac873d3973aebe5cab3b87d) with its Apache 2.0 license, NOTICE and OFL caption font, a private Python 3.12, ModernGL, glcontext, NumPy, SciPy, headless OpenCV, Pillow, python-dotenv and imageio-ffmpeg. No Blender or Remotion install is required. Setup checks OpenGL 3.3, renders the upstream six-second quick test, and evaluates the output before activation. Allow about 1 GB for setup plus space for exports.

Enable Animation Tools and select **Every Sunrise** (tower) or **One Perfect Turn** (flight). In Build, ask for an original short. `alpine_guide` provides the production references when guidance is enabled. `alpine_preview` draws selected frames, `alpine_render` writes a fresh `alpine-*` folder containing the MP4, editable scene JSON, word timing JSON, contact sheet, and checks for head proportions, rim light, camera and feet. Check warnings in the tool result before delivery. These are procedural scenes with configurable cast, acting beats, props and camera keys; the upstream GIFs are references. The tool never executes a submitted scene script. ModernGL uses fixed portrait 30 fps output (draft 540x960, preview 1080x1920, final 2160x3840), independent of other renderer defaults.

`narration` uses Windows local speech and word progress events. Alternatively supply a workspace-relative WAV, MP3 or M4A up to 20 MiB with optional `words` entries (`w`, `s`, `e` in seconds). Local rendering never calls ElevenLabs or uploads recordings. The upstream network voice and transcription commands are not exposed. Example tool input:

```json
{
  "preset": "tower",
  "seconds": 5,
  "narration": "A silver bell wakes the valley.",
  "beats": [{ "at": 1.6, "gesture": "point", "expression": "surprised", "effect": "chime" }]
}
```

`npm run smoke:alpine` runs offline validation. `node test/.out/alpine.cjs --live` then runs setup and both GPU renders; optionally set `ROXY_ALPINE_TEST_ROOT` to reuse a configured animation-tools directory.

## NoCodeHack Roblox Engine

On Windows x64, **Download full setup** in Animation Tools installs a separate private Blender 5.2.6, embedded Python 3.12 with NumPy and Pillow, FFmpeg/FFprobe 9.1 and [NoCodeHack Roblox Engine 1.16.0](https://github.com/nocodehack/nocodehack-roblox-engine/tree/eb053344781fdfb97284d41c5232dba9d19a8a85). Archives are pinned by SHA-256. The engine retains its Apache 2.0 LICENSE and NOTICE, samples and bundled asset licenses. Setup requires Windows tar, internet, about 4 GB of free space and working Blender graphics drivers. A real Blender frame test runs before activation. Use **Run checks** to repeat it. The Studio detection check is informational: no account, catalog import, Claude plugin, paid service or posting integration is required or configured. Local speech uses the Windows system voice; use blips for dialogue or off for captions only.

Select the skit or the narrator format. The example GIFs are references. Build calls `block_story_preview` for the opening frames and `block_story_render` for the local story, with original procedural actors. Roxy validates the story, runs Blender scene checks, renders, mixes sound and captions, and verifies the MP4 streams and frame count. Each successful render creates a new workspace folder with `short.mp4`, `story.json` (reusable tool input), and `report.txt`. The engine also keeps diagnostic traces in its private `engine/trace` directory. Up to 18 scenes and 180 seconds per story. Saved dimensions are oriented vertically and rounded down to multiples of eight (minimum 256 per side). Draft uses quarter-size frames. Preview and mid use Blender Cycles and upscale half-resolution frames to the target size.

`npm run smoke:blocks` validates the tool contract offline. On Windows, `node test/.out/blocks.cjs --live` then installs in a temporary directory and renders both stories. Set `ROXY_BLOCK_TEST_ROOT` to an existing animation-tools folder to reuse it. `ROXY_BLOCK_EXAMPLES` optionally specifies an existing directory for the two sample exports.

## Prepare a licensed collection

From the Roxy repo with dependencies installed and FFmpeg on PATH, run in PowerShell:

```powershell
node script/animation-uploads.mjs "$env:APPDATA\roxy\animation-tools\library-v1.json" "$env:USERPROFILE\Desktop\Roxy Animation Uploads"
```

This reads the licensed local catalog, downloads the selected sample sources, and prepares a directory outside the repository. The three excluded Community entries and seven retired Nilo estilos entries are omitted. On retry it skips existing files, including edited titles. Use a fresh directory to rebuild everything. No upload occurs. Inspect rights and credit for each item, including previews and guides, before using the review page. Do not commit the generated directory.
