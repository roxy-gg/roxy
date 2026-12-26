# AI Video

Settings > AI Video lets build agents make videos from a prompt. It is **off by
default** and has two methods:

|       | Animation (default)                                            | AI footage                              |
| ----- | -------------------------------------------------------------- | --------------------------------------- |
| For   | Text, shapes, charts, logos, product explainers                | Realistic people, places, filmed scenes |
| How   | The agent writes HTML and GSAP; HyperFrames renders it locally | A video model on OpenRouter             |
| Cost  | None per video, beyond the chat model                          | Billed per clip, after approval         |
| Needs | The engine, installed from Settings                            | An OpenRouter account with credit       |

The chosen method is a default. The agent uses the other one when the request clearly
needs it, and paid clips always ask first.

## Animation

**Install** downloads pinned Node.js, HyperFrames, GSAP, four open fonts and, on
Windows, FFmpeg into `userData/video-tools/engine`, plus HyperFrames' own Chrome into
`~/.cache/hyperframes` (about 1 GB in all). Archives are checked against pinned SHA-256
values, npm install scripts are disabled, and the engine is only swapped in after it has
rendered a test video. macOS and Linux use an FFmpeg already on the computer. Windows on
ARM is not supported. HyperFrames telemetry is turned off.

The agent then uses `animation_start` (needs a storyboard naming a concrete picture for
each scene, and creates `videos/<name>/` with an `index.html` and `storyboard.json`),
`animation_sound` (an original synthesized track), `animation_check` (validation plus a
sheet of stills, returned with the storyboard so each picture is judged against its plan)
and `animation_render`. Renders are saved as `videos/<name>.mp4`, then
`<name>-2.mp4`: nothing is replaced. The project folder stays, so later changes start
from it. Stop ends the render and its processes.

`animation_components` searches HyperFrames' catalog of ready-made transitions, titles,
charts, device frames and endings, and `animation_add` downloads one into the project
and reports its settings and theme colors. The catalog is pinned to the commit of the
installed HyperFrames version, because these files contain scripts that run in the render
browser. HyperFrames refuses loose `.js` files from a pinned registry, so the 45 items
that need them (mostly shader backgrounds) are not offered. Some items load fonts or
libraries from a CDN while rendering; the agent is told which. Third-party license files
are kept beside the component.

`animation_art` searches about 20,000 drawn pictures and `animation_art_add` saves the
chosen ones as recolored SVG files in `assets/art`, with `CREDITS.txt`. Models draw poorly
from coordinates alone, so the guidance reserves hand-drawn SVG for geometry, charts,
interface and backgrounds. The sets are Fluent Emoji Flat (MIT), Noto Emoji (Apache 2.0),
Phosphor (MIT) and Tabler (MIT), downloaded on first use (about 6 MB) as pinned npm
archives checked by SHA-256. Pictures load as images, so nothing in them can run.

`animation_render` needs a `review`: one description per storyboard scene of what its
latest still shows. It cannot prove the model looked, but it stops a render that skips the step.

### Sound effects and actions

`animation_sfx` searches about 900 effects and `animation_sound` mixes the chosen ones, with
optional synthesized music, into one `music.wav`. Each effect has an `at`: the second of the
visible contact. FFmpeg decodes the file, Roxy finds its loudest moment and places that moment
at `at`, evens out the levels and lowers the music underneath. The sounds come from six CC0 or
public-domain collections (SFX Kit, Soundkit, plinkfx, jinglescript, Red Eclipse ambience and
sound-cc0) in one pinned commit of `Robj1925/free-sfx-library`. The catalog and every file are
checked by SHA-256 and cached in `engine/sounds`; only chosen files are downloaded.

`animation_music` lists 25 recorded CC0 tracks from the same commit in six styles: calm, warm,
playful, energetic, cinematic and night. It marks those other projects in the workspace use, so
videos do not all sound alike. The collection has no style data: the styles come from the titles
plus measured pace, brightness and level, not from listening. `animation_sound` skips quiet
intros, loops a short track, evens out its level, fades it out and returns its strongest accents
for timing cuts. The synthesized groove stays as a fallback.

Every project gets `assets/act.js`: `fall`, `into`, `react`, `grow`, `shake`, `split`,
`camera` and `count`. They compute positions from the drawing, so the event, its reaction and
its sound share one time. Each storyboard scene must name its `action`.

`animation_check` with `moments: true` captures the frame at each effect (up to nine).
`animation_render` refuses until that has been done since the last sound change. Nobody hears
the mix automatically: the agent is told to say so.

The stills are shown to the chat model only when its catalog entry confirms image input.
Subscription accounts (ChatGPT, Gemini, Claude) do not report it, so it is looked up in
models.dev under the vendor's name.
Otherwise the agent works from the validation report and is told not to claim it looked.

GSAP uses its own "no charge" license rather than an open source one.

## AI footage

### Using it

1. Turn on AI Video, choose AI footage and set defaults: format (horizontal 16:9 or vertical 9:16),
   model, resolution, length and sound.
2. In any session with a project folder, ask for a video. The defaults apply
   without being mentioned. Naming something else in the prompt ("make it vertical")
   overrides them for that request only.
3. Roxy shows the final prompt, settings and estimated cost. Nothing is submitted
   until **Generate** is pressed.
4. The clip is saved as `videos/<name>-<format>.mp4` and opens in the workspace preview.

### Behavior

- One call makes one continuous shot. A clip is composed for its format and is never
  cropped into the other one.
- The approval is enforced in the main process, not by the model's instructions. A
  request is declined by Cancel, Stop, 15 minutes without an answer, turning the
  add-on off, or having no Roxy window. Approval is only offered on the desktop, not
  through Remote Workspace.
- Plan mode, limited-tool agents and subagents do not receive these tools.
- The model list comes from OpenRouter's public catalog and is limited to
  text-to-video models that support both formats.
- Costs are estimates from listed prices; models with an unrecognized pricing shape
  show "Unknown". The actual cost is reported with the saved file when OpenRouter
  returns it. It is **not** included in Roxy's own usage totals.
- A submitted job cannot be cancelled. Stop only stops waiting; `video_download`
  recovers the clip by job id without paying again. Failed jobs are never resubmitted
  automatically.
- An account whose base URL is not OpenRouter's own is ignored, so its key is never
  sent to a different host.

AI footage prompts are sent to OpenRouter and the provider behind the chosen model.

## Code

`src/shared/video.ts` holds preferences, catalog parsing, pricing, tool schemas and
agent guidance. `src/main/services/video.ts` owns the approval gate, jobs and files.
`animation.ts` in the same two folders covers the engine, projects and renders, and
`animation-sound.ts` the soundtrack. `VideoTools.tsx` is the settings page and `VideoConfirm.tsx` the approval dialog.

Run `npm run smoke:video` and `npm run smoke:video-ui`. Neither contacts OpenRouter or installs the engine.
