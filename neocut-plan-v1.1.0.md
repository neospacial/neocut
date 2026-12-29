# neocut — Implementation Plan v1.1.0

Changes from v1.0.0: in-app AAC-LC encoder as a fallback (§8.7), pitch toggle with in-app time stretch (§10), autosave to IndexedDB (§11.4), new phases (§15). No on-preview handles. No proxies. All open questions are closed.

Amendments during the build (user decisions): minimum panel sizes (§2.2), `Preview` module (§1.1), + button moved to phase v0.2.0 (§15), tracks shrink to fit the timeline (§3.2), memory limits for images, thumbnails and waveforms (§7.1), streamed waveforms for large files in phase v0.9.0 (§15), clip mute field (§1.2), audio tracks only when used and audio import at the playhead (§1.1, §3.2, §3.5), detach audio placement (§4.2), built-in fonts and font files (§6.6), add menu and second + button (§3.5), transition details with audio crossfade and blend modes (§6.5), preview zoom in the transport bar (§2.3, §4.1), export details found in v0.9.0 (§8.1–§8.6), AAC encoder details and native AAC delay measurement (§8.1, §8.7), `index.html` copy (§14.1), reverse and speed details found in v0.11.0 (§9, §10), project file and autosave details found in v0.12.0 (§11).

v1.3.0 (user decisions): generator clips and the Grid generator (§4.2, §6.7).
v1.2.0 (user decisions): App settings (thumbnails, waveforms, haptics, autosave, reduce motion) and the version footer in the App panel; Project, File and App only with nothing selected; panels start closed (§4.1, §4.2).
v1.1.0 (user decisions): one + at the playhead (§3.5), clip menu and no Clip panel, Speed, Effects, Generators and App panels (§4.1, §4.2), themes (§13), short resolution labels (§4.2).

v1.0.0 review notes (not user decisions): measurements and fixes in §15.1; drag threshold and edit limits in §3.7.

Language: ASD-STE100 Simplified Technical English.
Audience: an LLM coding agent (Claude Code) that builds the app phase by phase.

---

## 0. Summary

neocut is a minimal, timeline-based video editor. It is one HTML file. It has no libraries and makes no network calls. It is optimized for touch devices. It has two layouts (horizontal and vertical) and three panels: (1) preview, (2) timeline, (3) app drawer.

### 0.1 Fixed decisions

| Item | Decision |
|---|---|
| Name | `neocut` (all lowercase, always) |
| Delivery | One `.html` file per build, plus one `.min.html` file |
| File names | `neocut-vX.Y.Z.html` and `neocut-vX.Y.Z.min.html` |
| Network | None. No fetch, no CDN, no web fonts, no remote assets |
| Libraries | None in the app. Dev tools (minifier) are permitted in the build script only |
| Browsers | Chromium only: Chrome, Edge, Opera. Show an error screen on other browsers |
| Video tracks | 2 (V1, V2). Use constant `MAX_VIDEO_TRACKS = 2`. Test 3 in phase 12 |
| Audio tracks | Audio-only tracks. They exist only while they hold clips (user decision): a new project has none, a track is made when audio needs one, an empty track is removed. Max 4 (`MAX_AUDIO_TRACKS`) |
| Export | Always MP4, H.264 video, AAC audio |
| Project file | `.neocut`. Embeds all media (and derived media such as reversed copies) |
| Preview box | Always 16:9. Projects of other ratios show bars |
| Playhead | Fixed at the exact center of the timeline panel |
| Keyframes | Times are relative to the clip start. They move with the clip |
| Clip types | Video, image, text. Transitions attach to cuts; they are not clips |
| Speed, reverse | Yes. Reverse uses a pre-encoded reversed copy of the media |
| Pitch at speed ≠ 1 | Per-clip toggle "Keep pitch" (default on). In-app time stretch for export |
| AAC | Use the browser `AudioEncoder` if it supports AAC. Else use the in-app AAC-LC encoder |
| Autosave | Yes. State and media go to IndexedDB |
| Preview handles | No. The preview has no on-canvas clip handles |
| Proxies | No. Preview always uses the original media |
| Snapping, ripple delete | Yes |
| Self-tests | Yes, in the full file only. The `.min.html` file strips them |

---

## 1. Architecture

### 1.1 Modules (sections inside the single file)

Write each module as an object or closure in its own clearly marked section. Use these markers so the build script can find them:

```
/* ===== MODULE: name ===== */
...
/* ===== END MODULE: name ===== */
```

| Module | Responsibility |
|---|---|
| `Env` | Feature checks, error screen, device info, app preferences and the theme (v1.1) |
| `Store` | Project state, undo/redo, change events |
| `Media` | Media registry: Blobs, object URLs, metadata, peaks, derived media |
| `Layout` | Orientation detection, panel geometry, resize handling |
| `Timeline` | Track rendering, scroll, zoom, gestures, clip editing |
| `Drawer` | Collapsible panels, sliders, keyframe buttons |
| `Preview` | Preview panel: 16:9 canvas sizing at device pixel ratio, preview zoom and pan, overlay controls (§2.3) |
| `Engine` | Preview playback: clock, video element pool, audio graph |
| `Gfx` | WebGL2 compositor: layers, transforms, color, blends, transitions, text |
| `Keys` | Keyframe evaluation |
| `Mp4` | MP4/MOV demuxer and MP4 muxer (ISO BMFF) |
| `Aac` | In-app AAC-LC encoder (fallback only) |
| `Stretch` | Pitch-preserving time stretch (phase vocoder) |
| `Autosave` | IndexedDB autosave and restore |
| `Codec` | WebCodecs wrappers: decode, encode, backpressure |
| `Jobs` | Long jobs with progress bar and cancel: reverse, export, save |
| `Export` | Frame-accurate render to MP4 |
| `Reverse` | Reversed copy of a media file (§9), made by a job and kept as derived media (added in v0.11.0) |
| `ProjectIO` | `.neocut` save and load |
| `H264` | The neomosh H.264 codec and WebAssembly kernels, in workers (planned, §17.4) |
| `Mosh` | Mosh proxy, splice, decoder state, checkpoints (planned, §17.4) |
| `Asciify` | The Asciify engine (glyph grid, warp, image, glyph, color and film effects; WebGL painter with a 2D fallback), from the template in `ref/asciify-engine-v1.0.0.html` without its demo (v1.8.0, §17.19) |
| `Fx` | Effect frame source, GPU frame store, Time Map, Slit Scan, maps, effect presets (planned, §17.4) |
| `Tests` | Self-tests (stripped in min build) |

### 1.2 State model

Keep all editable data in one plain JSON object. Keep media bytes out of the state.

```js
project = {
  version: 1,
  settings: { width: 1920, height: 1080, fps: 30, fpsNum: 30, fpsDen: 1,
              sampleRate: 48000, background: '#000000' },
  tracks: [
    { id: 'V1', kind: 'video', magnetic: true,  mute: false, hidden: false },
    { id: 'V2', kind: 'video', magnetic: false, mute: false, hidden: false }
    // audio tracks { id: 'A1'…'A4', kind: 'audio', magnetic: false, mute: false } are added when used
  ],
  clips: [ Clip ],
  transitions: [ Transition ],
  fonts: [ { mediaId, family, label } ],   // fonts loaded from files (§6.6)
  selection: null            // not in undo history: { kind: 'clip' | 'transition', id }
}

Clip = {
  id, trackId, type: 'video' | 'image' | 'text' | 'audio' | 'generator',
  mediaId,                   // null for text and generators
  start,                     // timeline time in seconds (project frames converted)
  inPoint, outPoint,         // source time in seconds
  speed: 1, keepPitch: true, reversed: false, audioDetached: false,
  fit: 'fit' | 'fill' | 'native',
  blend: 'normal',
  flipH: false, flipV: false,
  fadeIn: 0, fadeOut: 0,     // audio fades, seconds (linear gain; fadeIn + fadeOut <= clip length)
  mute: false,               // clip mute (Audio panel)
  params: { x, y, scale, rotation, opacity, cropL, cropR, cropT, cropB,
            exposure, brightness, contrast, saturation, temperature, tint, hue,
            volume, pan },
  keys: { paramName: [ { t, v } ] },   // t is seconds from clip start
  text: { content, font, size, weight, color, align, outline, outlineColor,
          shadow, box, boxColor, boxOpacity },  // text clips only; sizes in project px
  gen: { kind: 'grid', seed, ... }      // generator clips only (§6.7)
}

Transition = { id, trackId: 'V1', leftClipId, rightClipId,
               type: 'crossfade', duration: 0.5 }
```

Rules:
- Store times in seconds as floats. Snap every edit result to the project frame grid: `t = Math.round(t * fps) / fps`.
- Clip duration on the timeline = `(outPoint - inPoint) / speed`.
- Images have no source duration limit. Default duration is 5 s.
- Text clips have no media. Default duration is 5 s.

### 1.3 Undo and redo

- Every user action calls `Store.commit(label)`. Commit pushes a deep copy (`structuredClone`) of `project` minus `selection`.
- Max 100 steps. Drop the oldest step when full.
- A slider drag makes one step (commit on pointerup), not one step per move.
- Undo and redo buttons are in the transport bar.

---

## 2. Layout

### 2.1 Mode selection

- `horizontal` if `innerWidth > innerHeight`. Else `vertical`.
- Update on `resize` and on `screen.orientation` change. Use `ResizeObserver` on the root.
- Use `100dvh`, not `100vh`, so mobile browser bars do not cut the layout.

### 2.2 Geometry (W = viewport width, H = viewport height)

**Horizontal**

| Panel | Left | Top | Width | Height |
|---|---|---|---|---|
| Preview (1) | 0 | 0 | 0.5625·W | 0.5625·W·9/16 |
| Drawer (3) | 0.5625·W | 0 | 0.4375·W | H |
| Timeline (2) | 0 | preview height | 0.5625·W | H − preview height |

**Vertical**

| Panel | Left | Top | Width | Height |
|---|---|---|---|---|
| Preview (1) | 0 | 0 | W | 0.5625·W |
| Drawer (3) | 0 | 0.5625·W | 0.5·W | H − 0.5625·W |
| Timeline (2) | 0.5·W | 0.5625·W | 0.5·W | H − 0.5625·W |

- Apply safe-area insets (`env(safe-area-inset-*)`) as padding inside panels, not as panel offsets.
- Minimum panel sizes (user decision, replaces the v1.1.0 rule "do not change the layout below 96 px"). At common aspect ratios (4:3 to 21:9) no minimum applies and the geometry above is exact. At odd sizes:
  - Horizontal: timeline height ≥ 120 px and drawer width ≥ 260 px (the preview gets smaller, it stays 16:9). Preview width ≥ 160 px.
  - Vertical: drawer and timeline height ≥ 200 px (the preview panel gets shorter; the canvas shows bars). Preview height ≥ 90 px.
  - At very small viewports a minimum gives way so that all three panels still show. Constants: `Layout.MIN`.

### 2.3 Preview panel

- One `<canvas>` (WebGL2) fills the 16:9 box at device pixel ratio.
- The project frame is fit into the box with bars. Bar color is a neutral dark gray, not the project background.
- Zoom controls: Fit button, zoom slider (10–400%), zoom % readout. They are in the drawer transport bar, not over the preview (user decision):
- Full view (user decision, v1.3): a button to the left of Fit makes the preview fill the whole browser tab, hiding the timeline and drawer. It is not the browser or device fullscreen. Esc, or a small 50%-opacity X in the top-left corner, returns to the normal layout. The zoom slider is narrowed to fit the button.
  - Horizontal mode: to the left of the play buttons, in the same row.
  - Vertical mode: in their own row above the play buttons.
- When zoom > fit: two-finger drag pans. Mouse: drag with middle button or Space + drag.

---

## 3. Timeline

### 3.1 Axes

- Time axis: x in horizontal mode, y in vertical mode (top to bottom).
- Track axis: y in horizontal mode, x in vertical mode.
- Write the timeline with one abstract axis model: `main` (time) and `cross` (tracks). Map to x/y in one place only. Do not duplicate gesture code for the two modes.

### 3.2 Track order

Top layer first, horizontal mode (top to bottom):

`V2, V1, A1, A2 …`

Vertical mode (user decision, v1.6.1): the whole track axis is mirrored, the timecode ruler with it: left to right `… A2, A1, V1, V2`, then the ruler on the right edge (the + button above it, the playhead marker on it). One mapping does it for drawing and for touch.

- A narrow track header strip shows track names, mute, and hide toggles.
- Audio tracks exist only while they hold clips. Before each undo step is saved, empty audio tracks are removed and the rest are renumbered (A1, A2 …, in order). There are no add/remove track buttons.
- While an audio clip is moved, an empty lane labelled "New" shows after the last audio track (if there are fewer than 4). A drop there makes a new track.
- The clip size on the cross axis: video tracks 56 px, audio tracks 36 px (horizontal mode). In vertical mode, split the panel width between the tracks. Minimum 40 px for each track.
- If the tracks do not fit on the cross axis (for example a phone in landscape, where the timeline can be 120 px), scale all track sizes down by the same factor so that all tracks fit (user decision). There is no scroll on the cross axis.

### 3.3 Playhead and scroll

- The playhead is a fixed line at the center of the timeline panel on the time axis.
- Add padding of half the panel length before time 0 and after the project end. Time 0 and the end can then both align with the playhead.
- Scroll position defines the current time: `time = scrollMain / pxPerSec`.
- Use a custom scroll model (pointer events + inertia), not native overflow scroll. Reason: it gives precise control of scrub, snapping and gesture conflicts.
- While paused, scroll scrubs the preview. While playing, the timeline scrolls to follow the playhead. A user scroll during play pauses playback.

### 3.4 Zoom

- Pinch on the timeline changes `pxPerSec`. Anchor the zoom at the playhead.
- Range: from "whole project fits in the panel" to 8 frames per 100 px.
- Mouse: Ctrl + wheel zooms. Wheel scrolls time.
- Show a time ruler with labels that adapt to zoom (frames, seconds, minutes).

### 3.5 The + button

- One + button, in the corner above the track headers (user decision, v1.1: the + at the end of V1 is removed).
- Tap on the + opens an add menu (user decision): **Media**, **Files** and **Text**. More items can be added later. Tap outside or Escape closes it. Media asks for `video/*,image/*` only, so Android opens its photo picker (camera roll) (v1.8.4). Files asks for `video/*,image/*,audio/*`: Android then offers Camera and Files, where videos, photos and audio can all be picked (user decision, v1.8.5).
  - Media opens a file picker: `accept="video/*,image/*,audio/*"`, `multiple`.
  - Text adds a 5 s text clip. It is selected and the Text panel opens.
- The + adds at the playhead:
  - Video and image files: when the playhead is at or after the end of V1, at the end of V1 (V1 has no gaps), in selection order. Else on V2 at the playhead, at the nearest free place, one after the other. The choice is made once for all the selected files.
  - Text: on V2 at the playhead, at the nearest free place.
- Audio-only files go to the playhead, on the first audio track that is free for the whole clip, or on a new audio track if none is (user decision). If all 4 are busy there, show a notice and skip the file.
- After import, scroll so the new clip start is at the playhead.

### 3.6 Track rules

- **V1 is magnetic.** It has no gaps. Clips sit one after the other. Insert, delete, trim and move all ripple the clips that follow.
- **V2 and audio tracks are free.** Clips can have gaps. Clips on the same track must not overlap.
- When a drop on a free track overlaps a clip, move the drop to the nearest free position that fits. If none is within 1 s, show a red indicator and cancel the drop on release.

### 3.7 Gestures (Pointer Events, `touch-action: none` on the timeline)

| Input | Result |
|---|---|
| Tap on clip | Select clip. Show a 2 px accent outline and trim handles |
| Tap on empty area | Clear selection |
| Drag on empty area or on an unselected clip | Scroll (scrub) |
| Long press (400 ms) on any clip, then drag | Lift and move the clip. Haptic pulse if `navigator.vibrate` exists and Haptics is on (§4.2) |
| Drag a trim handle of the selected clip | Trim that edge |
| Two-finger pinch | Zoom |
| Mouse drag on a clip | Move the clip immediately (no long press on mouse) |

- Trim handle: visible width 10 px, hit area 44 px. Hit area extends outward from the clip edge.
- During a move or trim, auto-scroll when the pointer is within 48 px of a panel edge on the time axis.
- During a move, a ghost clip follows the pointer. On V1 an insert marker shows where the clip will go.
- Moving across the track axis changes the track. Video, image and text clips go to V1 or V2 only. Audio clips go to audio tracks only.
- Trim limits: a video clip cannot trim past its source media. Images and text have no limit. Minimum clip length: 1 frame.
- Drag threshold (v1.0): a pointer must move 10 px (touch, pen) or 4 px (mouse) before a press becomes a scroll, move or trim. A finger drifts more than a mouse; with less, taps and long presses turn into scrolls.
- Before each undo step is saved (with the audio track and transition rules), fade in + fade out are limited to the clip length: the fade out gives way first, then the fade in, as in the Audio panel (v1.0: a trim or split could leave them longer than the clip). A trim with no room (the clip already at its source limit) changes nothing. A speed change is limited so that the clip stays at least 1 frame long.

### 3.8 Snapping

- Snap targets: playhead, clip edges on all tracks, time 0, keyframes of the selected clip.
- Snap distance: 12 px on screen.
- The Snapping setting in the App panel turns snapping on and off (user decision, v1.8.8; it was a transport button before). It is kept between visits.
- Show a thin vertical/horizontal line at the snap target while snapped.

### 3.9 Clip visuals

- Video clips: filmstrip thumbnails. Generate them lazily for visible areas and the current zoom. Cache them as `ImageBitmap` at 3 zoom buckets.
- Clips with audio: waveform strip at the bottom of the clip (min/max peaks). The waveform is greyscale (user decision, v1.6.1): light grey lines; on a video clip, on a dark grey strip.
- Clip colours by type (video, image, audio, text, generator) are part of each theme (user decision, v1.6.1): Default as before; OS dimmed iOS system colours; Contrast deep saturated colours far apart in hue; Night warm muted colours.
- Image clips: one repeated thumbnail. Text clips: a colored bar with the first words of the text.
- Selected clip: keyframe dots at keyframe times (for all parameters, merged).
- Transitions: a small bow-tie icon over the cut on V1. Tap selects the transition.
- Speed ≠ 1 or reversed: a small badge on the clip ("2×", "◀").

---

## 4. App drawer

### 4.1 Structure

1. **Transport bar** (sticky at the top of the drawer, always visible):
   preview zoom (§2.3), go to first frame, step back 1 frame, play/pause, step forward 1 frame, go to last frame, undo, redo.
   No timecode readout: the timeline's ruler shows the time (user decision, v1.8.8). On a narrow drawer (≤ 440 px, or ≤ 520 px in horizontal mode) the step buttons are hidden, so first, play, last, undo and redo fit in one row (in vertical mode under the zoom row). Arrow keys still step one frame.
2. **Scrolling area** with collapsible panels. Each panel has a header row. Tap the header to open or close it. Keep the open/closed state per panel while the selection stays the same.
   - Every panel starts closed (user decision, v1.2): when a different clip or transition is selected (also a newly added one, such as a text clip or a transition), and on a new or opened project. Nothing opens a panel by itself.
3. With nothing selected, only Generators, Project, File and App are visible. Project, File and App show only when nothing is selected (user decision, v1.2); Generators always shows.
4. Show only the panels that apply to the selection type (for example, no Color panel for an audio clip).
5. **Clip menu** (user decision, v1.1; order changed in v1.5.0): Split, Duplicate, Detach audio, Delete. It opens with a right click on a clip (mouse; the clip is selected), or a tap on the clip that is already selected (touch). Tap outside, Escape, or a change of selection closes it. An item that does not apply is disabled with a reason: Split when the playhead is not inside the clip; Detach audio for a clip that is not a video, has no audio, or is already detached.
   - Delete: on V1 the later clips move left (V1 has no gaps); on other tracks the gap stays. There is no separate ripple delete. The Delete and Backspace keys do the same.

### 4.2 Panels

| Panel | Controls | Applies to |
|---|---|---|
| Text | Text field, font (built-in, loaded, device), Load font…, size, weight, color, alignment, outline + color, shadow, background box + color + opacity | text |
| Transform | Fit / Fill / 100% buttons, scale, position X, position Y, rotation, flip H, flip V, crop L/R/T/B, reset | video, image, text |
| Compositing | Opacity, blend mode | video, image, text |
| Color | Exposure, brightness, contrast, saturation, temperature, tint, hue, reset | video, image |
| Audio | Volume, pan, fade in, fade out, mute | video (unless detached), audio |
| Speed | Speed (0.25×–4×), Keep pitch (when speed ≠ 1), Reverse | video, audio |
| Effects | Empty for now ("No effects yet."). Time Map, Slit Scan and Datamosh are planned (§17) | all clips |

Detach audio: a new audio clip (same media, times, speed, volume/pan keys) goes on the first audio track that is free for the whole clip range, or on a new audio track if none is free (the same rule as audio import). The video clip stays and is silent. If 4 audio tracks are full, show a notice.
| Transition | Type, duration, delete. For a selected V1 clip: Add at start, Add at end (or select the transition that is there) | selected transition, V1 clips |
| Grid | Settings of a selected Grid generator clip (§6.7): Characters (Fixed dots, Numeric, Alphanumeric, ASCII, Symbols), Change every and Font with Load font… (only for the changing sets), character color, size, spacing, background color, background opacity. Each generator kind has its own panel, first in the list like Text | Grid generator clips |
| Generators | A tile per generator (v1.3: Grid). Generators make video and are added to the timeline as clips that can be any length. Drag a tile onto V1 (inserted between clips) or V2 (at the drop point, the nearest free place); a tap adds it at the playhead on V2. The panel stays visible while a clip is selected (user decision, v1.2) | always |
| Project | Resolution, frame rate, background color, project name | nothing selected |
| File | Save project, open project, export, new project (one button per row, text on one line) | nothing selected |
| App | Theme; Thumbnails (default on), Waveforms (default on), Haptics (default on), Autosave (default on), Reduce motion (default off); the version footer `neocut vX.Y.Z` at the end. Settings for the app on this device, not the project (kept in `localStorage`, key `neocut.prefs`) | nothing selected |

App settings (user decision, v1.2):
- Thumbnails: off draws no filmstrip or image thumbnail on clips and frees the thumbnail cache and its decoders.
- Waveforms: off draws no waveform on clips (video clips use the full height for thumbnails). The sound analysis at import still runs, because it tells whether a video has sound (Detach audio, mixing).
- Haptics: the long-press pulse (§3.7) only when on.
- Autosave: off stops writing and removes the saved session, so an out-of-date session is never offered; a reload with it off asks nothing. On again saves the current project at once (§11.4).
- Reduce motion: no timeline inertia and no panel animation, as when the device asks for reduced motion (`<html data-reduce-motion>`).

Order (user decision, v1.1; Grid v1.3): Text, Grid, Transform, Compositing, Color, Audio, Speed, Effects, Transition, Generators, Project, File, App. There is no Clip panel: its actions are in the clip menu (§4.1), speed and reverse in the Speed panel.

Project and File panels (v0.9.0): resolution presets, shown as width×height only (user decision, v1.1): 3840×2160, 2560×1440, 1920×1080, 1280×720, 1080×1920, 720×1280, 1080×1080, 1080×1350; frame rates 24, 25, 30, 50, 60, 23.976, 29.97, 59.94. A frame rate change moves clip starts onto the new frame grid. New project asks first when the project has clips. Save project and Open project arrive with `ProjectIO` (§15).

### 4.3 Slider row

Layout for each keyframeable slider (both modes):

```
Label                         value   [◀][◆/+][▶]
[=========full-width slider==========]
```

- Label and value are above the slider. The slider uses the full panel width.
- Tap the value to type an exact number.
- Double-tap the label to reset that parameter to its default.
- Double-tap the slider itself also resets it to its default (user decision, v1.3). The reset is one undo step; any value the first tap set is undone with it.
- In the vertical layout, slider rows are spaced tighter (label sits 2 px above a 30 px slider) (user decision, v1.3).
- Keyframe buttons: ◀ goes to the previous keyframe, ▶ goes to the next keyframe. These two show only if the parameter has keyframes.
- The center button shows `+` when the playhead is not on a keyframe of this parameter. It shows `◆` (filled, accent color) when it is.
  - Tap `+`: add a keyframe at the playhead with the current value.
  - Tap `◆`: remove that keyframe.
- If a parameter has keyframes and the user moves the slider while the playhead is not on a keyframe, add a keyframe at the playhead automatically. (This is standard editor behavior. It prevents confusing jumps.)
- Slider thumb hit area: 44 px minimum.

### 4.4 Keyframeable parameters

| Parameter | Range | Default |
|---|---|---|
| x, y | −2·project size … +2·project size (px) | 0 |
| scale | 1–1000 % | 100 |
| rotation | −360…360° | 0 |
| opacity | 0–100 % | 100 |
| cropL/R/T/B | 0–100 % | 0 |
| exposure | −4…+4 EV | 0 |
| brightness | −100…100 | 0 |
| contrast | −100…100 | 0 |
| saturation | 0–200 % | 100 |
| temperature | −100…100 | 0 |
| tint | −100…100 | 0 |
| hue | −180…180° | 0 |
| volume | 0–200 % | 100 |
| pan | −100…100 | 0 |

Not keyframeable: fit mode, blend mode, flip, speed, reverse, fades, text content and style.

### 4.5 Keyframe evaluation (`Keys.value(clip, param, timelineTime)`)

```
local = timelineTime - clip.start          // seconds from clip start
list  = clip.keys[param]
if no list or empty: return clip.params[param]
if local <= list[0].t: return list[0].v
if local >= last.t:   return last.v
find i where list[i].t <= local < list[i+1].t
return lerp(list[i].v, list[i+1].v, (local - list[i].t) / (list[i+1].t - list[i].t))
```

- Keep each list sorted by `t`.
- Trim at the start of a clip shifts `clip.start` and `inPoint`. To keep keyframes on the same source frames, also shift all key times by the same delta. Keys outside the new clip range stay in the list (they still affect interpolation).

---

## 5. Preview engine

### 5.1 Clock

- Master clock: `AudioContext.currentTime` while playing. Store `playStartCtxTime` and `playStartTimelineTime`.
- `now = playStartTimelineTime + (ctx.currentTime - playStartCtxTime)`.
- Render with `requestAnimationFrame`.

### 5.2 Video element pool

- One `<video>` element per active clip, from a pool. Set `muted = false`, `playsInline = true`, `preload = 'auto'`.
- Route each element's audio through `MediaElementAudioSourceNode → GainNode → StereoPannerNode → master GainNode → destination`. Volume, pan and fades come from keyframes and fade settings each frame.
- Pre-roll: 1.5 s before a clip starts, take an element from the pool, set `src`, seek to the in-point, and wait for `seeked`.
- Source time for a clip at timeline time t: `src = inPoint + (t - start) * speed`. For a reversed clip, use the reversed media and `src = (mediaDur - outPoint) + (t - start) * speed`.
- Drift control while playing: if `|video.currentTime - src| > 0.08 s`, seek. Set `video.playbackRate = speed`. Set `video.preservesPitch = clip.keepPitch`. (The browser stretch in the preview and the in-app stretch in export can sound a little different. This is accepted.)
- Audio-only clips use `<audio>` elements from a second pool, with the same rules.
- Image clips use one decoded `ImageBitmap`. Text clips use a cached texture.

### 5.3 Scrub (paused)

- On time change: for each active clip, request a seek to the new source time.
- Latest-wins: if a seek is in progress, store only the newest target. Issue it on `seeked`.
- Draw the frame when `requestVideoFrameCallback` fires or on `seeked`.

### 5.4 Render resolution

- Preview renders at canvas pixel size, not project size. This keeps mobile performance high.
- Export renders at project size (§8).

---

## 6. Compositor (`Gfx`, WebGL2)

### 6.1 Frame steps

1. Clear the framebuffer to the project background color.
2. For each video track from bottom (V1) to top (V2):
   - Find the active clip. If a transition is active on V1, draw both clips with the transition shader instead.
   - Upload the source to a texture: `texImage2D` from the `<video>` element, `ImageBitmap`, `VideoFrame` (export), or text canvas.
   - Draw a quad with the clip transform and color shader into a temp framebuffer.
   - Blend the temp result over the accumulated result with the blend-mode shader. Use two framebuffers (ping-pong).
3. Draw the final framebuffer to the canvas (preview) or to the export canvas.

### 6.2 Transform

- Base size from fit mode:
  - `fit`: scale so the whole source is inside the project frame.
  - `fill`: scale so the source covers the project frame.
  - `native`: 1 source pixel = 1 project pixel.
- Then apply crop (in source UV), scale %, flip, rotation around the center, position offset in project pixels.
- Build one 3×3 matrix on the CPU per clip per frame.

### 6.3 Color shader (one pass, order fixed)

1. sRGB to linear. Exposure: `rgb *= 2^ev`. Linear to sRGB.
2. Temperature and tint: small gain on R/B and G channels.
3. Brightness: add. Contrast: scale around 0.5.
4. Saturation: mix with luma (Rec. 709 weights).
5. Hue: rotate in YIQ space.
6. Multiply alpha by opacity.

### 6.4 Blend modes

Normal, multiply, screen, overlay, soft light, add, darken, lighten, difference. Implement each in the blend shader with a `uniform int mode`. Use premultiplied alpha.

### 6.5 Transitions (V1 only)

- Types: crossfade, dip to black, dip to white, wipe (left, right, up, down), slide/push (left, right).
- A transition is centered on the cut. It uses media beyond the trim points ("handles") of both clips.
- If a clip does not have enough handle media, limit the transition duration to the available handle. Show a short notice.
- Images and text clips have unlimited handles.
- Default duration: 0.5 s. Range: 2 frames to 3 s.
- Add from the drawer: select a clip, open the Transition panel, choose "Add at start" or "Add at end".
- Duration is on a 2-frame grid (half of it is whole frames). It is also at most the length of each of the two clips.
- In the transition, the outgoing clip continues past its out-point and the incoming clip starts before its in-point.
- Audio (user decision): for every transition type, the audio of the two clips crossfades over the whole transition with equal-power curves (outgoing `cos`, incoming `sin` of `p·π/2`). Clip fades and volume keys hold their value past the cut.
- Blend modes (user decision): each clip is composited with its own blend mode over the layers below, then the transition mixes the two results.
- Before each undo step is saved: remove transitions whose two clips no longer meet at a cut on V1, and limit each duration to the handles again (a trim can shorten it).
- A split moves the end transition to the right part. A duplicate on V1 moves it to the copy.
- Delete with a transition selected removes the transition.

### 6.6 Text

- Draw text to an offscreen 2D canvas at project resolution scale, then upload it as a texture.
- Re-render the text canvas only when text properties change.
- The text canvas is sized to the text block (plus box, outline and shadow), not the whole frame. A new text clip uses fit mode `native` and sits at the frame center.
- Fonts (user decision), in three groups:
  - Built-in: Montserrat, Playfair Display, Oswald, Nunito, Roboto Mono. All SIL OFL 1.1, from the Fontsource packages, Latin subset only (user decision, v1.3: no Latin Extended, no Dancing Script or Caveat Brush, to keep the file small; letters outside the Latin subset use a device font), upright only, variable weight. They are in `src/fonts/` and the build script embeds them as base64 WOFF2 `@font-face` rules. The HTML keeps, in a comment, each font's copyright line and a reference to the OFL with its URL (user decision); the full text is in `src/fonts/LICENSE-OFL-1.1.txt`. A font under another licence makes the build fail until its full text is added. No network.
  - Loaded: "Load font…" picks a .ttf, .otf, .woff or .woff2 file. It is registered with `FontFace` under a unique family name and kept as media (kind `font`), so it is saved with the project (`.neocut` and autosave) and listed in `project.fonts`.
  - Device: `system-ui`, `sans-serif`, `serif`, `monospace`.
- If a font is not loaded yet, draw with the fallback, then again when it is ready.

### 6.7 Generators (user decision, v1.3)

- A generator clip (`type: 'generator'`) makes its picture in the app. It has no media and no source length: it can be trimmed to any length (like images). New: 5 s, selected. Panels: its own settings panel, Transform, Compositing, Color, Effects, and Transition on V1. No Audio or Speed.
- Each clip draws into one canvas at project size, fit mode `fit`. The canvas is redrawn only when what it shows changes (settings, project size or time step), and the layer carries a version so the texture is uploaded again only then.
- The picture depends only on the settings, a per-clip seed and the clip time `(t - start) + inPoint`, so preview and export match, and a split clip continues without a jump.
- **Grid**: a grid of characters, counted from the frame center (a cell keeps its character when the spacing changes).
  - Defaults: Fixed dots, black (`#000000`), spacing 40 project px (8–400), background `#000000` at 0 % opacity (fully see-through).
  - Size (10–400 %, default 100 %) scales the dots and the characters.
  - Fixed dots: a filled circle per cell (radius 8 % of the spacing × size). Never changes.
  - Numeric (0–9), Alphanumeric (A–Z, a–z, 0–9), ASCII (printable, `!` to `~`), Symbols (ASCII punctuation): each cell shows a random character of the set, changed every `interval` ms (default 100, 16–2000; "Change every"). Character size 80 % of the spacing × size. Font: any font of the Text panel's list (built-in, loaded, device), default Roboto Mono; a font that is still loading is drawn with the fallback, then again when it is ready. Drawn from a glyph atlas (each character once, then copied).
  - The character in a cell is a hash of (cell, time step, seed): deterministic.

---

## 7. Media handling

### 7.1 Import

- For each file: create an entry `{ id, name, type, size, blob, url, duration, width, height, hasAudio, fps, codec, peaks, derived: {} }`.
- Read metadata with a hidden `<video>` (duration, size).
- For MP4/MOV files, also parse with `Mp4.demux` (codec, keyframe index, timescale). Check `VideoDecoder.isConfigSupported`. Mark media that export cannot decode (see §8.4 slow path).
- Audio peaks: `decodeAudioData` on the file, compute min/max per 256 samples, then build 2 coarser levels. Keep the peaks. Release the `AudioBuffer`.
  - Decode at 12 kHz and scale the block size (64 samples = 256 at 48 kHz), so the time resolution is the same and the decoded buffer is 4x smaller.
  - Files over 512 MB: no `decodeAudioData` (the whole file and its decoded audio would have to be in memory). Until v0.9.0 they have no waveform. From v0.9.0, their peaks are computed in pieces: demux the audio track with `Mp4.demux`, decode a few seconds at a time with `AudioDecoder`, add to the peaks and release each piece. Peak memory stays small whatever the file size. This path is used for every MP4/MOV file whose audio codec `AudioDecoder` supports (v0.9.0); other files use `decodeAudioData` up to 512 MB.
- Images: `createImageBitmap`. Store the original Blob.
  - The decoded bitmap is at most 4096 px on the long side (RAM, and the GPU texture limit of most phones). `width`/`height` keep the original size.
  - A bitmap that no clip uses is released and decoded again from the Blob when needed (for example after undo).
- Thumbnails: at most 600 cached bitmaps in all (least recently used out, never one on screen). Hidden decoder elements are freed after 4 s idle.

### 7.2 Derived media

- Reversed copies are stored as derived media: `media.derived.reversed = mediaId`.
- Derived media is saved in the `.neocut` file. It loads with the project.

---

## 8. Export (`Export`, `Codec`, `Mp4`)

### 8.1 Feature check

At startup and before export, check:
- `VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width, height, framerate, bitrate })`. Try High, then Main, then Baseline profile strings.
- `AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 })`.
- If the AAC check passes, use `AudioEncoder`. If it fails, use the in-app encoder (§8.7). Show a small notice in the export dialog: "Using built-in AAC encoder".
- Run this check once at startup. Store the result in `Env.aacPath = 'native' | 'builtin'`.
- Level (v0.9.0): the H.264 level comes from the project size, frame rate and bitrate (Table A-1 limits), for example `avc1.640028` at 1080p30 and `avc1.640033` at 4K30.
- v0.9.0 only: until the in-app AAC encoder existed (v0.10.0), the `builtin` path encoded Opus in MP4 (`Opus`/`dOps`). From v0.10.0, export audio is always AAC.
- Native AAC delay (v0.10.0): encoders add a platform-specific delay (priming). Before the first export, `Codec.aacDelay` encodes an impulse with `AudioEncoder`, decodes it with `AudioDecoder` and measures the shift; that is the `elst` media time. If it cannot be measured (no AAC decoder, odd result), the in-app encoder is used, whose delay is known (1024).

### 8.2 Export dialog

- Settings: quality preset (Low / Medium / High / Custom bitrate), range (whole project). Resolution and frame rate come from Project settings.
- Show a progress bar, elapsed time, estimated time left, and a Cancel button.
- Quality presets (v0.9.0): Low 4, Medium 8, High 16 Mbps at 1080p30, scaled by pixel count and by (fps / 30)^0.75; Custom 0.5–100 Mbps.
- Where `showSaveFilePicker` exists on a desktop, the file is chosen when Export is pressed (the picker needs the tap) and opened for writing at once; the finished file is written to it. If it cannot be opened, the empty file is removed and the export downloads instead. Else the file downloads. "Download again" stays available until the dialog closes.
- **Phones and tablets (v1.6.1):** no picker (on Android it made an empty file in the gallery, then refused the write after the export). When the export is done the dialog has **Download** and, where the browser can share files, **Share…** (the system share sheet: save to the gallery, or send to an app). A download link stays valid for 10 minutes (Android can read it only after its own confirm).
- The `.neocut` Save follows the same rules.
- While the dialog is open, editing shortcuts are off.

### 8.3 Video path (frame accurate)

1. For each clip in the project, open a decoder stream: demux the media with `Mp4.demux`, start at the keyframe before the needed source time, decode forward. Drop frames before the needed time.
2. For each output frame `n` (`t = n / fps`):
   - For each active layer, get the source frame with the largest timestamp ≤ the needed source time. Hold that frame until a newer frame is needed. Close old frames (`frame.close()`).
   - Render with `Gfx` into an `OffscreenCanvas` at project size.
   - `new VideoFrame(canvas, { timestamp: n * 1e6 / fps, duration: 1e6 / fps })`.
   - `encoder.encode(frame, { keyFrame: n % (fps * 2) === 0 })`. Close the frame.
   - Backpressure: if `encoder.encodeQueueSize > 8`, wait for the `dequeue` event.
3. Collect `EncodedVideoChunk` data and timestamps for the muxer. Encoded data is copied into 4 MB Blob blocks as it arrives, so the encoded file is not kept in JS memory.
4. Rotation (v0.9.0): phone video stores a rotation in the `tkhd` matrix. Decoded frames are not rotated, so the compositor turns them in the layer shader (`u_rot`, quarter turns). Clip geometry uses the rotated (display) size, as the preview does.
5. Decoder streams read sample data in windows of up to 2 MB, only over runs of samples that are next to each other in the file. A stream is closed when its clip is no longer visible. If a decoder fails, that clip switches to the slow path.

### 8.4 Slow path (media without a demuxer, for example WebM)

- Seek a hidden `<video>` to each needed time, wait for `seeked` + `requestVideoFrameCallback`, then use `new VideoFrame(video)`.
- This path is slow. Show a notice that names the clip.
- A WebM demuxer is out of scope for v1.0.0.
- The slow path also covers MP4/MOV with a codec the browser cannot decode with `VideoDecoder`, and fragmented MP4.

### 8.5 Audio path

1. Create `OfflineAudioContext(2, duration * 48000, 48000)`.
2. For each audio source (video clip audio, audio clips): decode with `decodeAudioData`. Cut the used range `[inPoint, outPoint]` (plus fade/transition handles).
   - If `speed = 1`: use the range as is.
   - If `speed ≠ 1` and `keepPitch = false`: set `playbackRate = speed` on the source node (pitch changes).
   - If `speed ≠ 1` and `keepPitch = true`: run `Stretch.process(buffer, speed)` (§10.2). Use the result with `playbackRate = 1`.
   - If the clip is reversed: use the audio of the reversed media.
   Create `AudioBufferSourceNode` and start it at `clip.start`.
3. Volume and pan: build automation from keyframes with `linearRampToValueAtTime`. Apply fades the same way. Apply the transition audio crossfade (§6.5): the clip ranges include the transition handles.
4. Render. Cut the result into 1024-frame blocks. Encode with `AudioEncoder` (`native` path) or `Aac.encode` (`builtin` path). Both paths give raw AAC frames and one AudioSpecificConfig for the `esds` box.
5. Long projects: if the project is longer than 10 minutes, render audio in 60 s segments to limit memory.

### 8.6 Muxer (`Mp4.mux`)

- Write `ftyp`, `moov`, `mdat` in that order (fast start). Calculate `moov` size first, then chunk offsets.
- Boxes: `ftyp, moov(mvhd, trak×2(tkhd, mdia(mdhd, hdlr, minf(vmhd|smhd, dinf, stbl(stsd(avc1(avcC)|mp4a(esds)), stts, stss, ctts if needed, stsc, stsz, stco or co64))))), mdat`.
- Use `co64` if the file is larger than 4 GB.
- Output:
  - If `showSaveFilePicker` exists (desktop Chrome), stream the file to disk.
  - Else build a `Blob` from the parts and download with an `<a download>` link.
- File name: `<project name>.mp4`.

### 8.7 In-app AAC-LC encoder (`Aac`, fallback only)

Use this encoder only when `Env.aacPath = 'builtin'`. Also use it for reversed-media audio (§9) on the same condition.

Scope (quality "within reason", not a reference encoder):
- Profile: AAC-LC (object type 2). Sample rate 48000 Hz (also 44100 Hz for reversed media from 44.1 kHz sources). 1 or 2 channels.
- Target bitrate: 192 kb/s stereo, 96 kb/s mono. Constant bitrate with a bit reservoir.
- Frame: 1024 samples. MDCT with 2048-sample sine window, long blocks only (`ONLY_LONG_SEQUENCE`).
  - Short blocks (`EIGHT_SHORT_SEQUENCE`) and transient switching are a later improvement. Mark the switch point in the code.
- Psychoacoustic model: simple model. Per scalefactor band, calculate energy, apply a spreading function, apply the absolute threshold of hearing, set the allowed noise per band.
- Stereo: M/S stereo per band when L and R correlate (`ms_mask_present = 1`). No intensity stereo. No TNS. No PNS.
- Quantization: `q = sign(x) · floor(|x / 2^(sf/4)|^0.75 + 0.4054)`. Two loops: inner loop sets the global gain to meet the bit budget; outer loop adjusts band scalefactors to meet the noise thresholds. Limit the loops to a fixed number of passes per frame.
- Noiseless coding: section data, scalefactors (delta coding with the scalefactor Huffman table), spectral data with the 11 spectral Huffman codebooks. Choose the codebook per section with the fewest bits.
- Tables: embed the scalefactor band tables (48 kHz and 44.1 kHz, long window) and all Huffman codebooks from ISO/IEC 14496-3 as compact typed arrays.
- Output: raw `raw_data_block` frames (no ADTS header) and a 2-byte AudioSpecificConfig.
- Encoder delay: 1024 samples of priming. Write an `edts/elst` box so players skip the priming.
- Speed: run in a `Worker` built from a Blob URL (no external file). Process in blocks so the UI stays responsive.

Implementation notes (v0.10.0):
- MDCT through a 512-point complex FFT (DCT-IV with pre- and post-twiddles), checked against the direct formula. Spectral values are in 16-bit PCM units with the standard's forward factor 2, so a float decoder returns the input level.
- Psychoacoustics: band energy, a small spreading term (5% from the band below, 2% from the band above), allowed noise 17 dB under that, never below the ATH (Terhardt formula, 96 dB SPL = full scale).
- Scalefactor per band: the coarsest value whose measured quantization noise (quantize, dequantize, compare) stays under the allowed noise. Rate loop: one offset for all bands, 1.5 dB per step, moved until the frame fits its budget (mean bits + half the reservoir) or uses it fully; bands under the moved threshold are not coded. Scalefactor differences are clamped to ±60.
- Codebook per band: the one with the fewest bits among those whose largest value fits; sections are runs of equal codebooks.
- M/S per band when the smaller of mid and side has less than 15% of the smaller of left and right; both then get half the lower threshold.
- The Worker is made from the module's own source (`aacCore.toString()`), so it also works in the minified build. The Worker keeps the last 1024 samples between calls; output frames do not depend on how the audio is split into pieces.
- Measured in Chromium: 1 kHz sine 40 dB SNR, mixed tones 34 dB, at about 192 kb/s; about 35 ms of CPU per second of stereo audio.

Self-test: encode a 1 s 1 kHz sine and a 2 s noise burst. Decode the result with `AudioDecoder` (if it supports AAC) or `decodeAudioData` on a muxed MP4. Check length and SNR > 20 dB on the sine.

---

## 9. Reverse

User decision: create a reversed copy of the media once, store it with the project, and decode from it.

### 9.1 Steps

1. User taps Reverse. If `media.derived.reversed` exists, set `clip.reversed = true` and stop.
2. Else start a job. Show a progress bar labelled "reversing" with Cancel.
3. Demux the source. Build a GOP list from the keyframe index.
4. For each GOP from last to first:
   - Decode the GOP forward. Hold the decoded frames.
   - Encode the frames in reverse order. New timestamps run forward from 0.
   - Close each frame after encode.
5. Memory cap: if one GOP needs more than 256 MB of frames, split it into windows. Decode from the keyframe each time and keep only the frames in the current window. This costs more decode time but limits memory.
6. Encode the reversed file with a short GOP (keyframe every 15 frames). This makes scrub and seek on the reversed media fast.
7. Audio: decode the full audio, reverse the samples in each channel, encode with AAC.
8. Mux to MP4. Add as derived media. Set `clip.reversed = true`.

### 9.2 Rules

- Reverse the whole media file, not only the trimmed range. Trims can then change freely.
- In/out mapping for a reversed clip: a reversed clip shows source range `[inPoint, outPoint]` backwards. Use `revIn = mediaDur - outPoint` in the reversed media.
- Reverse again sets `clip.reversed = false`. Keep the derived media.
- When no clip uses a derived media file, the save step can drop it (ask the user in the save dialog).

### 9.3 Implementation notes (v0.11.0)

- One time map for video and audio: source time `t` is time `D - t` in the copy, where `D` is the source media duration. A source frame shown over `[p, p_next)` is shown over `[D - p_next, D - p)` in the copy (variable frame rate is kept). The derived media keeps the source's `duration`, so `revIn = D - outPoint` holds exactly.
- Audio is decoded 20 s at a time from the end (not the full audio at once), each piece reversed and encoded. 44.1/48 kHz MP4 audio keeps its rate; other files go through `decodeAudioData` at 48 kHz. AAC: the browser's encoder or the in-app one, as for export (§8.7).
- Video bitrate of the copy: 1.5 × the source's, 2–80 Mbps (short GOPs cost bits). Files without a fast reader (WebM, §8.4) are reversed through a hidden `<video>`, one seek per frame (slow).
- Audio-only media can be reversed (the copy has only an audio track).
- Thumbnails and waveforms of a reversed clip are drawn from the source, mirrored; only playback and export use the copy.
- Trim and split of a reversed clip: the timeline start edge moves the out-point, the end edge moves the in-point; split gives the left part the end of the source range.
- The Reverse button is a toggle in the Clip panel. Reverse and un-reverse are undo steps; the copy is made once per media.

---

## 10. Speed

### 10.1 Rules

- Constant speed per clip: 0.25× to 4×.
- Change of speed keeps the in-point. The clip length on the timeline changes. On V1 this ripples later clips.
- Toggle "Keep pitch" in the Clip panel, under the speed slider. Default: on. It shows only when speed ≠ 1.
  - On: the audio keeps its pitch (time stretch).
  - Off: the audio is resampled (pitch goes up when faster, down when slower).
- Speed applies to video and audio clips (not images or text). The slider is logarithmic (1× in the middle); tap the value to type one.
- Keyframes stay on their source frames (their times scale with the speed). Fades are limited to the new clip length.
- Free tracks: when the clip gets longer and would overlap the next clip, the later clips on that track move right by the overlap. A shorter clip moves nothing.

### 10.2 Time stretch (`Stretch`)

Algorithm: phase vocoder with identity phase locking and transient phase reset. This gives good quality on music and speech at a reasonable cost.

- FFT: in-app radix-2 real FFT. Size 2048 at 48 kHz (scale to the nearest power of two for other rates). Hann window.
- Synthesis hop `Hs = 512` (75% overlap). Analysis hop `Ha = Hs · speed`.
- Per frame:
  1. FFT of the windowed input frame.
  2. Find spectral peaks (bins larger than their 2 neighbors on each side).
  3. For each peak, calculate the true frequency from the phase difference to the previous frame. Advance the output phase by `Hs` at that frequency.
  4. Identity phase locking: each bin in the region of a peak takes the peak's phase rotation, plus its own phase offset from the peak in the input frame.
  5. Transient detection: calculate positive spectral flux. If the flux is above `mean + k · stddev` of the last 20 frames, reset the output phases to the input phases for that frame. This keeps drum hits sharp.
  6. IFFT, window, overlap-add. Normalize by the sum of squared windows.
- Process each channel with the same peak map (from the mid signal) to keep the stereo image stable.
- Process in blocks in a `Worker`. Report progress for long clips.
- Cache the stretched result per clip key `(mediaId, inPoint, outPoint, speed, reversed)` during one export.

Self-test: stretch a 440 Hz sine by 0.5× and 2×. Check the output length (±1 hop) and that the strongest FFT bin stays at 440 Hz (±1 bin).

Implementation notes (v0.11.0):
- The real FFT of size N runs as a complex FFT of size N/2. The Worker is built from the module's own source.
- Transient test: flux above mean + 2·stddev of the last 20 frames, above 1.5 × the mean, and above 20 % of the frame's total magnitude (a steady tone never resets its phases).
- In export, a clip's whole play range is decoded and stretched once, then each 60 s segment takes its piece; the result is freed after the clip's last segment.
- Measured: 440 Hz stays at 440 Hz from 0.25× to 4× (sine SNR > 90 dB), drum-like onsets stay within 5 ms; about 30 ms of CPU per second of stereo audio.

---

## 11. Project file (`.neocut`)

### 11.1 Format (little-endian)

```
offset  size  field
0       8     magic "NEOCUT\0\0"
8       4     format version (u32) = 1
12      4     manifest length in bytes (u32)
16      N     manifest (UTF-8 JSON)
16+N    ...   data section: media blobs, one after the other
```

Manifest:

```json
{
  "app": "neocut", "appVersion": "1.0.0",
  "project": { ... state from §1.2 ... },
  "media": [
    { "id": "m1", "name": "clip.mov", "type": "video/quicktime",
      "offset": 0, "size": 123456789, "duration": 12.5,
      "width": 1920, "height": 1080, "peaks": "<base64>",
      "derived": { "reversed": "m7" } }
  ]
}
```

- `offset` is relative to the start of the data section. This removes the circular dependency between manifest size and offsets.
- Store offsets and sizes as JSON numbers (safe up to 2^53).

### 11.2 Save

- `new Blob([header, manifestBytes, ...mediaBlobs])`. This does not copy media into JS memory.
- Use `showSaveFilePicker` if it exists. Else use an `<a download>` link.
- Default file name: `<project name>.neocut`.

### 11.3 Load

- Read the header and manifest with `file.slice(...).arrayBuffer()`.
- For each media entry, create `file.slice(16 + N + offset, ... + size, type)`. Make an object URL. Do not read media into memory.
- Regenerate thumbnails. Use the saved peaks.
- Check the format version. Show an error for unknown versions.

### 11.4 Autosave (`Autosave`, IndexedDB)

- Database `neocut`, stores: `state` (one record), `media` (one record per media ID, value is the Blob).
- On startup, call `navigator.storage.persist()`. Read `navigator.storage.estimate()`.
- Media: write each Blob to `media` once, at import or when a derived media file (reversed copy) is made. Chrome stores Blobs on disk, so this does not hold them in memory.
- State: write the project state 2 s after the last change (debounce). Also write on `visibilitychange` to hidden and on `pagehide`.
- Remove media records that no clip and no derived link uses, when the state is written.
- On startup, if a saved state exists, show a prompt: "Restore last session?" with Restore and Discard.
- New project and Discard clear both stores.
- Quota: if a write fails with a quota error, stop media autosave and show a notice: "Autosave is off for media. Save the project to a file." Continue to save the state.
- If IndexedDB is not available (for example some `file://` setups), disable autosave and show a one-time notice.
- The App panel's Autosave setting turns it off and on (§4.2).

### 11.5 Implementation notes (v0.12.0)

- Manifest media entries also carry `kind`, `hasAudio`, `fps`, `codec`; fonts carry `family` and `label` (a text clip refers to the family, so a font keeps its media id); reversed copies carry `derivedFrom`. Peaks are base64 of the Int8 levels.
- The file holds the media that clips and loaded fonts use, plus their reversed copies. The Save dialog has a checkbox (on by default) "Keep reversed copies that no clip uses"; off drops them and their links. Media that nothing uses is not saved.
- Open: the media entries are restored with their ids and saved metadata (nothing is read from the Blobs except font data). Missing fields of older files get their defaults. The undo history starts at the opened project. A newer format version, a file that is not a project, or a damaged (short) file shows a notice and changes nothing.
- File panel: Save project…, Open project…, Export…, New project. Open asks first if the current project has clips.
- Autosave starts only after the restore question is answered (or when there is nothing to restore), so the saved session is never overwritten before the user decides. The prompt shows the project name, clip count and last change time. A state with no clips does not prompt.
- The autosave state record holds the project and the media entries (without offsets); the `media` store holds only the Blobs. Media missing from the store at restore (quota) is reported in a notice; its clips stay.
- One tab owns the autosave record: the tab that last started autosave (after its restore question) writes an owner id into it. Each state write checks the owner in the same transaction; a tab that no longer owns it stops autosaving and shows "Autosave continues in another tab." This also stops a tab that is closing from overwriting a new tab's Discard or restore.

---

## 12. Error screen and environment

- Required features: WebGL2, `VideoEncoder`, `VideoDecoder`, `AudioContext`, `Worker`, `OffscreenCanvas`, `createImageBitmap`, Pointer Events.
- Also require a Chromium user agent (`navigator.userAgentData?.brands` contains "Chromium").
- If a check fails, show a full-screen message. It names the missing feature and says: "Use Chrome, Edge or Opera."

---

## 13. Visual style

- Minimal and sleek. Dark UI. One accent color for selection, keyframes and playhead.
- Themes (user decision, v1.1, the themes of neomosh): colours only, set on `<html data-theme>` from the App panel.
  - **Default**: accent chartreuse `#ccff00` (black text on it), `#ff0080` for delete and danger.
  - **OS**: the iOS look: accent `#ffd60a`, `#ff3b30` for delete, iOS greys.
  - **Contrast**: white accent, white text, black panels, outlines on panels and controls, delete underlined.
  - **Night**: soft, warm accent `#e8b27d`, `#d9785a` for delete, warm text and panels.
- Font: `system-ui`. Tabular numbers for timecode (`font-variant-numeric: tabular-nums`).
- No shadows except to separate floating overlays. Radius 8 px on panels, 6 px on clips.
- Store all colors and sizes as CSS custom properties in `:root`.
- Respect `prefers-reduced-motion` for timeline inertia and panel animation.

---

## 14. Build and test

### 14.1 Build script (dev only)

- `build.mjs` (Node). Inputs: `src/neocut.html`, `src/fonts/` (built-in fonts, §6.6). Outputs:
  - `dist/neocut-vX.Y.Z.html`: full file, with self-tests.
  - `dist/neocut-vX.Y.Z.min.html`: remove the `Tests` module (between its markers), then minify JS, CSS and HTML.
  - `index.html` in the repository root: an exact copy of the latest `.min.html` (user decision).
- Read the version from one constant `APP_VERSION` in the source.

### 14.2 Self-tests

- Run with the URL hash `#test`. Show results in an overlay.
- Cover: keyframe evaluation, frame snapping, V1 ripple logic, overlap resolution on free tracks, undo/redo, MP4 mux round trip (mux, then demux, compare sample tables), `.neocut` round trip with a small generated media Blob, AAC encoder (§8.7), time stretch (§10.2), autosave write and restore.

### 14.3 Test tools (dev only, `tools/`)

- `check.mjs`: self-tests plus the browser checks of every phase (must pass at each phase).
- `fuzz.mjs`: random edits with effects, generators and Mosh; project invariants after each step, undo/redo and project-file round trips.
- `edge.mjs`: effect edge cases, each in a fresh page (tiny clips, reverse/speed with Mosh, changes while a proxy encodes, export after reopening).
- `emulate-android.mjs`: an Android phone running Opera (Galaxy A54 size, Opera UA and client hints, touch only, 4x CPU throttle, deviceMemory 4, no save-as picker, `navigator.share`). Runs the main flow with touch and prints CPU, heap and layouts per state; `--dark` adds forced dark mode. User decision: keep it for future testing.
- `ref/asciify-engine-v1.0.0.html`: the reference template for the Asciify effect (user supplied).

---

## 15. Phases

Each phase delivers `neocut-vX.Y.Z.html` and `neocut-vX.Y.Z.min.html`. Each phase must run without errors before the next phase starts.

| Version | Phase | Contents | Done when |
|---|---|---|---|
| v0.1.0 | Shell | Env check, error screen, both layouts, panel geometry, drawer with collapsible panels (empty), transport bar (inert), CSS tokens | Rotate a device or resize a window: the layout switches and the sizes are correct |
| v0.2.0 | Media + preview | + button and import (§3.5), media registry, one clip preview, play/pause, preview zoom/Fit | One imported video plays in the preview |
| v0.3.0 | Timeline core | Axis model, tracks, ruler, center playhead, custom scroll + inertia, pinch zoom, thumbnails, waveforms, scrub | Scroll scrubs the preview in both modes |
| v0.4.0 | Editing | Select, trim, long-press move, cross-track move, V1 ripple, free-track overlap rules, snapping, split, duplicate, delete, ripple delete, undo/redo | All edits work with touch and mouse |
| v0.5.0 | Compositor | WebGL2 pipeline, 2 video layers, transform, fit/fill/100%, crop, opacity, blend modes, color, image clips, Transform/Compositing/Color panels | Two stacked clips composite correctly in real time |
| v0.6.0 | Keyframes | Keyframe model, slider rows with ◀ ◆/+ ▶, auto-key rule, keyframe dots on clips, trim shift rule | Animated parameters interpolate and hold correctly |
| v0.7.0 | Audio | Web Audio graph, volume/pan/fades with keyframes, audio tracks, detach audio, mute | Mixed audio plays in sync with video |
| v0.8.0 | Text + transitions | Text clips and panel, all transition types, handle rules | Text and transitions show in the preview |
| v0.9.0 | Codec core + export | MP4 demuxer, decoder streams, MP4 muxer, encoders, export dialog, slow path, waveforms for large files read in pieces (§7.1) | Exported MP4 plays in Chrome and in a desktop player, frame accurate |
| v0.10.0 | Built-in AAC | `Aac` module in a Worker, AAC path selection, `edts/elst` priming | Forced builtin path gives a playable MP4 with correct audio sync |
| v0.11.0 | Speed + reverse | Speed control, Keep pitch toggle, `Stretch` module, reverse job with progress bar, derived media | Stretched audio keeps pitch; reversed clips scrub fast and export correctly |
| v0.12.0 | Project files + autosave | `.neocut` save/load, derived media, version check, IndexedDB autosave and restore | Save, reload, open: identical project. Close the tab, reopen: restore works |
| v1.0.0 | Polish + performance | Test 3 video layers, memory checks on phones, gesture tuning, empty states, notices | Smooth on a mid-range Android phone at 1080p |
| v1.1.0 | UI clean-up (user decisions) | One + at the playhead, clip menu, Speed / Effects / Generators / App panels, themes, phone drawer clean-up | The drawer fits a phone; every theme is readable |
| v1.2.0 | App settings (user decisions) | Thumbnails, waveforms, haptics, autosave and reduce motion settings; version in the App panel; Project / File / App only with nothing selected; panels start closed | Settings are kept on the device and take effect at once |
| v1.3.0 | Generators (user decision) | Generator clips; Grid generator and its panel; drag from the Generators panel onto V1 / V2 | Drop, preview and export match; a changing grid plays in real time |
| v1.4.0 | Effects core + Time Map (§17, built: §17.15) | `Fx`: effect frame source (decode path), GPU frame store, Effects panel, Time Map with all maps, map adjust and animation, Fill from previous clip, composite, Time Map presets | A Time Map plays in real time at preview quality; preview and export frames match |
| v1.5.0 | Slit Scan (§17, built: §17.16) | Analysis pass, Slit Scan with rate types and trail shape, Fill from previous clip, line controls, Slit Scan presets | The trail plays in real time after the pass; preview and export match |
| v1.6.0 | Codec + Datamosh (built, §17.17) | `H264` (encoder, decoder, WebAssembly kernels), `Mosh` proxy job and cache, standalone Datamosh, chains, checkpoints | Two Datamosh clips in a row mosh across both cuts; a seek gives the same picture as playback; export matches |
| v1.6.5 | Mosh checkpoints compressed (built, §17.17) | The decoder checkpoints kept compressed without loss, as neomosh pause points; also (v1.6.1) export saving on phones, the mirrored vertical timeline, greyscale waveforms, a clip palette per theme | Seeks give the same pixels as decoding in order; checkpoints smaller than raw |
| v1.7.0 | Mosh in Time Map and Slit Scan (built, §17.18) | Splice, Moshed Time Map, Mosh trail, Refresh, Mosh presets | Both moshes play and export; they share the proxy with Datamosh |
| v1.8.0 | Asciify (built, §17.19) | `Asciify` engine, a fourth effect kind, panel from the engine's parameter list, 12 looks, Reset, Surprise me | Preview = export frame for frame; Clear shows the track below |
| v1.8.1 | Effects stack into Datamosh (built, §17.20) | A Datamosh clip starts from the effect picture of the clip before (Time Map, Slit Scan, Asciify); references kept for the page | Preview = export; scrubbing keeps the reference; a change to the clip before remakes it |
| v1.8.2 | Effects stack through Fill and transitions (built, §17.21) | Fill from previous clip reads the clip before's effect picture; effects play through transition handles; a Datamosh proxy covers its frames after its end in a transition | Codes read back exactly; no held frames in a transition; playback into a transition does not hold the page |
| v1.8.3 | Detach audio fix (built) | Detach audio no longer copies the video clip's effect onto the new audio clip; opening a project clears an effect on an audio clip. The fuzz waits for the self-tests before editing (both edited the same project, which caused its random V2 overlap failures) | Self-test: the effect stays on the video; fuzz clean on 3 seeds |
| v1.8.4 | Android photo picker (built) | + menu: Media (video and images: Android's photo picker), Audio (files), Text; the Time Map map file asks for MIME types only | Check: each item's file chooser asks for the right types; an audio file imports from Audio |
| v1.8.5 | + menu Files (built) | Audio becomes Files: videos, photos and audio from the file picker; Media stays the photo picker | Check: Files asks for all three kinds; a video and an audio file import from Files |
| v1.8.6 | Startup and labels (built) | On startup only the Project panel is open (a new project or a selection still closes every panel); the Snap button shows S N / A P, one letter per quadrant; frame rates listed in order (23.976 … 60) | Check: open panels at startup, frame rate order, Snap letters, both layouts |
| v1.8.7 | Export on phones (built) | The preview is suspended during an export: its video and audio elements and effect decoders are freed (phones allow only a few hardware decoders), and it draws again after. A failed frame reader is retried (a fresh fast reader, then the slow path twice, the last after a pause). The error says whether the file can no longer be read (moved, deleted, access lost) or could not be decoded | Check: no preview element has a source during export and the preview draws after; an unreadable file gives the read message |
| v1.8.8 | Transport (built) | Snapping moves to the App panel (a setting kept between visits); the timecode readout is removed; on a narrow drawer the step buttons are hidden so undo and redo share the play row | Check: transport buttons in one row with undo beside play, step buttons hidden only when narrow, Snapping in App |
| v1.8.9 | Touch sliders (built) | A touch on a drawer slider changes nothing until the finger moves sideways; then the thumb follows the finger from where it was (no jump). A swipe up or down scrolls the drawer. A mouse or pen clicks and drags as before; double-tap still resets | Check (touch): a tap and a vertical swipe keep the value and the swipe scrolls; a sideways drag moves it from where it was; one undo step |
| v1.8.10 | Export dialog colors (built) | On a phone the finished export's Download and Share buttons are the accent buttons and Close is plain | Screenshot check |

---

### 15.1 v1.0.0 review notes

Measured in headless Chromium with a software GPU (SwiftShader); a check on a mid-range Android phone is still needed.

- Memory: 6 cycles of import, play, select, speed, reverse, export, save/reopen and reset. JS heap levels off at about 3.2 MB, DOM nodes and event listeners stay flat, no decoder, encoder, worker or extra WebGL context stays open, and media elements release their source. Cancelled exports and reverse jobs, and an export from a damaged file, also leave nothing open.
- CPU: 0 % when idle (empty or paused project). During playback, no style recalc or layout per frame from the transport (the timecode readout was removed in v1.8.8). App script is under 2 % of the frame time; the rest is the GPU (software here) and the video upload.
- Three video layers (V1 transition + V2 overlay): every frame drawn, 3 video decoders, clock in real time. Export time is mostly `new VideoFrame(canvas)`, which is a pixel read-back on a software GPU and a GPU copy on real hardware.
- Edit fuzz: about 14,000 random edits (move, trim, split, duplicate, delete, speed, reverse, detach, transitions, fades, keys, text, undo, redo) with invariants after each step (V1 packed, no overlaps, frame grid, source ranges, fades, transitions at cuts, audio tracks A1..An with clips) and a project file round trip. Found and fixed: fades longer than the clip, a speed change to less than a frame, a trim past the source of such a clip.
- Empty states: the timeline hint shows in both layouts (it was under the lanes in the vertical layout); with no clips the Clip panel says how to add one.

## 16. Open questions

Asciify (v1.8.0, §17.19). Each has a placeholder answer that the app uses until the user decides:

| Question | Placeholder (what is built) |
|---|---|
| Default font | Roboto Mono (built in) instead of the device's monospace, so a project looks the same on every device. The engine's device fonts stay in the list. Loaded project fonts are not in the list. |
| Background "Clear" | Transparent: the glyphs sit over the tracks below (the engine app drew black). |
| Beat pulse | Hidden (neocut has no beat source). Could follow the clip's audio level later. |
| Surprise me | A button next to Reset that rolls a random look (the engine's own randomiser), one undo step. Keep it? |
| Mosh | No Mosh switch for Asciify (only Time Map and Slit Scan have one). |
| Emoji | Drawn with the device's emoji font, so they differ between devices and may differ from the export on another device. |
| Labels and groups | The engine's labels in sentence case, "colour" as "color"; groups Source, Warp, Image, Glyph, Color, Film effects. |
| Keyframes | Every number can have keyframes (columns and other whole numbers stay whole). |
| Preview size | The preview runs the effect at its own size (up to 540 on the short side); glyphs scale with the picture, so it matches the export exactly only at the same size. |

The effects questions of v1.3 (§17) are closed:

| Question | Answer |
|---|---|
| Where does an effect work? | On the clip's own picture, before Transform (§17.3) |
| Mosh size | Keep a Mosh size setting, default 480 (§17.5) |
| Effects per clip | One effect module of any kind, also for effects added later (§17.1) |
| Slit Scan line | Sliders; a Show line overlay switch, off by default (§17.7) |
| Datamosh and transitions | Datamosh removes the transition at the clip's start; a transition at its end is allowed unless the next clip has Datamosh (§17.3) |

All questions from v1.0.0 are closed:

| Question | Answer |
|---|---|
| AAC encoder missing | Built-in AAC-LC encoder, used only when needed |
| Pitch at speed ≠ 1 | Per-clip toggle; high-quality time stretch |
| Autosave | Yes, state and media in IndexedDB |
| On-preview handles | No |
| Proxies | No |
| Max 4 audio tracks | Yes, for now |
| Transition list | Yes, as listed in §6.5 |

---

## 17. Effects: Time Map, Slit Scan, Datamosh, Asciify (v1.4.0 – v1.8.0)

Planned with the user (v1.3). Not built yet. Ported from neofx (Time Map, Slit Scan, their Mosh) and neomosh (the H.264 datamosh codec). The questions of §16 are answered (user decisions).

### 17.1 The three effects (user decisions)

| Effect | What it does | Mosh |
|---|---|---|
| **Time Map** | A greyscale map gives each pixel a delay in frames (black = now, white = Max delay). As neofx Mode 1 | A sub-effect (a Mosh switch inside Time Map): the neofx **Moshed Time Map** |
| **Slit Scan** | A 1 px source line repeats in one direction; pixels get older with their distance from the line. As neofx Mode 2 | A sub-effect (a Mosh switch inside Slit Scan): the neofx **Mosh trail** |
| **Datamosh** | Standalone. Works like neomosh across a cut: the clip's P-frames are applied to the last frame of the clip before it, with no I-frame | It is the mosh |

- Each is an effect module in the Effects panel (§4.2), applied to the selected clip.
- In neofx, Mosh is only a part of Time Map and Slit Scan. neocut keeps that, and adds Datamosh as a third, standalone effect with the neomosh behaviour.
- The full scope of neofx is the target: every built-in map, image and video maps, map adjust and animation, the Slit Scan rate types, trail shape, composite, age decay and tint, and the presets.
- **One effect per clip (user decision):** a clip has at most one effect module, of any kind, also when more effects are added later. Adding a different effect replaces the current one (one undo step).

### 17.2 Data model

```js
Clip.effect = null | Effect   // at most one effect module per clip (§17.1)

Effect = { id, kind: 'timemap' | 'slitscan' | 'datamosh', on: true,
           params: { ... },            // the effect's settings (§17.6–§17.8); numbers can have keys
           mosh: { on: false, ... } }  // Time Map and Slit Scan only: the Mosh sub-effect (§17.9)
```

- Effect settings are plain JSON in the project, like every other setting. Nothing is rendered when a setting changes: the preview computes the effect live and the export renders it (the user's goal). The only stored data that is made by a job is the mosh proxy (§17.4) and the Slit Scan history (§17.7), and both are caches that can be made again from the JSON.
- Keyframes (proposed): the numbers that the shaders or the mosh decoder use each frame can have keys (for example Max delay, map phase, Slit rate, Twist, Refresh, Opacity). The settings that define the mosh proxy (§17.4) and the map or line source cannot: a change to them needs a new proxy or a new history.
- Old projects load with `effect: null`.

### 17.3 Where an effect runs in the pipeline

- **Effect input: the clip's own picture, before Transform** (user decision). That is the frame of the clip as its speed and reverse settings give it (the reversed copy for a reversed clip), or the image, text or generator picture. The effect works in the clip's source shape, at the effect size (§17.5).
- After the effect: Transform, crop, Color and Compositing apply as for any clip (§6). So a transform change never needs a new proxy or history, and an effected clip moves, scales and fades like any other.
- **The clip before** (Fill from previous clip §17.6, the Datamosh reference §17.8): the clip on the same track that ends exactly where this clip starts (within one frame). On V1 this is the clip to the left unless this is the first clip; on V2 a gap means there is no clip before. Its picture is mapped into this clip's source shape through both clips' transforms at the cut, so what lines up on the screen lines up in the effect. Parts of this clip that the clip before does not cover are black.
- Time is in project frames of the clip as it plays (after speed). Frame k of the effect = the clip's frame at `start + k / fps`.
- Effects apply to video, image, text and generator clips. Audio is not changed.
- **Datamosh and transitions (user decision):** Datamosh is an effect on the whole clip, not a transition; it can change every frame of the clip. Turning it on removes the V1 transition at the clip's start (in the same undo step), and no transition can be added there while it is on, because the mosh replaces that cut. A transition at the clip's end is allowed, unless the next clip has Datamosh (then that clip's rule removes it). The Transition panel hides **Add at start** for such a clip, and **Add at end** when the next clip has Datamosh.

### 17.4 Shared modules (one engine, three effects)

| Module (new) | Used by | Contents |
|---|---|---|
| `H264` | Datamosh, Mosh in Time Map and Slit Scan | The neomosh codec: encoder, decoder, tables, CAVLC, transform, motion vector prediction, intra, headers, colour; the WebAssembly kernels with the JavaScript fallback. Runs only in workers |
| `Mosh` | Datamosh, Mosh in Time Map and Slit Scan | The **mosh proxy** (the encode job, the packet store, the parsed block records), the splice (`compose`, from neofx), the decoder state, checkpoints (§17.10) |
| `Fx` | Time Map, Slit Scan, and the input of every effect | The effect frame source (decode in order, §17.5), the GPU frame store, the map generator, the Time Map and Slit Scan shaders, the composite, the Slit Scan analysis pass, the effect presets |

- **The mosh proxy is shared.** It is the clip's frames encoded with the neomosh encoder at the mosh size (I-frame first, then P-frames), made by a job with a progress bar (like Reverse). Time Map Mosh, Slit Scan Mosh and Datamosh read the same proxy. Its key is: media (or reversed copy), speed, project fps, mosh size, and the encoder look (QP, search range, motion, skip bias, heal, denoise). Two effects with the same key use one proxy.
- The proxy covers the clip's source range plus 5 s on each side. A trim inside that range needs no new encode, because a datamosh applies P-frames to any reference. A trim past it, a new speed, size or encoder look, makes a new proxy. The last proxies stay in a cache, so a return to a look needs no encode (as neofx).
- Proxies are kept in autosave (IndexedDB) and in the `.neocut` file, like reversed copies (§7.2, §11.2). The encoder is deterministic, so a missing proxy can be made again with the same result.
- Generator, text and image clips get a proxy too (their pictures are encoded): a still picture gives empty P-frames, so the mosh holds the reference.
- Workers, as `Aac` and `Stretch`: built from the module source as Blob URLs. The WebAssembly kernels are stored gzip-compressed in the file and unpacked with the browser's `DecompressionStream` the first time an effect needs them (125 KB → 50 KB in the file).

### 17.5 Preview and export

- Clips with no effect keep the current `<video>` path (§5.2). Nothing changes for them.
- A clip with an effect uses the decode path of the export (`Codec.DecoderStream`): frames in order, exact frame numbers. The frames go to the GPU frame store at the effect size.
- **Effect size.** Preview: the short side is the smallest of the preview canvas, the project, and 540 px. Export: the project size. So the preview is real time at a lower quality, as the rest of the preview (§5.4).
- **Mosh size** (user decision: keep the setting): the mosh picture has its own size, as in neofx and neomosh (360, 480, 720, 1080 on the short side; never above the project; default 480). The look of the mosh (the 16 px blocks) depends on it, so preview and export use the same mosh size, and the export scales the mosh picture up. The frame rate and the shape come from the project (user decision).
- Time Map: GPU, real time once the store holds the frames of the delay (after a seek, the store is filled from up to Max delay frames back).
- Slit Scan: real time once the analysis pass (§17.7) has run; before that, the trail uses the rows that are ready.
- Mosh: about 4 ms a frame at 480p on the CPU (neofx, desktop), in a worker. The mosh shows the plain effect until the proxy frames it needs are encoded.
- Export renders every effect at full quality with the same code, so the preview and the export show the same effect (the mosh exactly the same, §17.10).

### 17.6 Time Map (from neofx §7)

- Settings as neofx: Max delay, Delay steps, Frame blend; Map source (Built-in, Image, Video); the 20 built-in maps with their parameters; map adjust (offset and tile, blur, levels, gamma and contrast, curve, posterize, invert); map animation (phase, rotation, pulse, new seed every k frames); spatial offset.
- Image and video maps are imported files in the media registry (§7), stored with the project.
- **Fill from previous clip** (neofx Loop pixels, changed, user decision): **on by default**. A pixel that needs a frame from before the clip's start takes it from the clip before (§17.3), the same number of frames before its end. The clip before's own picture is used (its transform, not its effects). With no clip before, the clip's first frame is used (proposed, the same rule as Datamosh). Off: such pixels are transparent ("not online").
- The frame store also holds the frames of the clip before that the fill needs (up to Max delay).

### 17.7 Slit Scan (from neofx §8)

- Settings as neofx: line x, y, angle, flip; slit width; Time on/off; rate type (Constant, Accelerate, Decelerate, Exponential, Curve), rate, rate at Max age, Max age; sampling; trail shape (twist, drift, spread, wave).
- **The line** (user decision): sliders for x, y and angle in the Slit Scan panel, in the clip's picture (0–1). No on-preview handle (§16).
- **Show line** (user decision): a switch in the Slit Scan panel, **off by default**. On: the preview draws the line (and an arrow for the scan direction) over the clip, through the clip's transform, so it shows where the split is. Preview only: it is never exported. It is a view setting of the effect, not an undo step.
- The **analysis pass** makes the history (one row for each frame, up to 4096) from the clip's frames, plus the frames of the clip before for Fill from previous clip. It runs as a job in the background; the history is a cache (made again when the project is opened).
- Fill from previous clip: as Time Map (§17.6), for the old part of the trail.

### 17.8 Datamosh (standalone, neomosh behaviour, user decisions)

- **The reference (the hidden I-frame):** the last frame of the clip before (§17.3), as it shows: with all its own effects. With no clip before (the first clip on the track, or a gap to its left), the clip's own first frame. The reference follows the edit: a move, trim or new clip before changes it.
- **Frames:** frame 0 of the clip shows the reference (the I-frame of the proxy is not used); frames 1, 2, … apply the clip's P-frames 1, 2, … in order. So the clip's length does not change (neomosh drops that frame instead) (proposed).
- With the clip's own first frame as the reference, the result is the clean clip at the mosh quality: the mosh shows only when the reference differs from the clip.
- **Chains:** when the clip before also has Datamosh (or a Time Map or Slit Scan with Mosh), its last frame is itself a moshed picture, and the mosh flows on into this clip, as across several clips in neomosh. The state of a chain is made in order from the first clip of the chain (§17.10).
- **Settings:** the neomosh settings that are not given by the project: Quality (QP 16–44, default 30), Search range (±8 … ±64, ±32), Motion (Full, Half, Quarter; Quarter), Skip bias (0–100, 50), Heal (Off, Low, High; Low), Denoise (Off, Low, High; Low), Mosh size (§17.5), and **Default look**. Size, frame rate and shape come from the project; Mosh preview, Mirror and Theme do not apply.
- The output picture is at the mosh size and is scaled up to the effect size (blocky, as neomosh).

### 17.9 Mosh in Time Map and Slit Scan (from neofx)

- **Moshed Time Map:** each 16 × 16 block takes the P-frame of its own delayed time and applies it to the picture of the frame before (the neofx splice). Blocks whose time is before the clip's start use the plain Time Map with Fill from previous clip.
- **Mosh trail:** each frame, the clip's P-frame is applied to the slit scan of the frame before, then the trail moves on and the new line goes in.
- Settings: Mosh on/off, Refresh (0–0.5, 0.03), and the encoder look of §17.8 (it shares the proxy).
- With Mosh on, Max delay can go up to the clip's length (the proxy has every frame), as in neofx.
- Turning Mosh on starts the proxy job if the proxy is not there yet (user decision).

### 17.10 Order, seek and checkpoints (mosh)

- A moshed picture depends on every frame before it, so it is made in order: in playback and in export one frame after the other.
- **Exact after a seek.** The state of a mosh (one picture at the mosh size: the single reference of the neomosh decoder) is kept as a checkpoint every 30 frames, up to a memory budget (64 MB on desktop, 32 MB on a phone: about 100 or 50 pictures at 480p 16:9). Past the budget, checkpoints are spread out evenly. A seek makes the picture from the nearest checkpoint before it (at 4 ms a frame, 300 frames ≈ 1.2 s on desktop). So the preview and the export give the same mosh (neofx used an approximate 30-frame preroll instead).
- A chain (§17.8) checkpoints across its clips. A change to a clip invalidates the checkpoints of that clip and of the clips after it in the chain, not before.
- The parsed block records of the splice are kept up to 128 MB on desktop and 48 MB on a phone (neofx: 128 MB).

### 17.11 Panel and presets

- **Effects panel:** **Add effect** (Time Map, Slit Scan, Datamosh; with an effect on the clip, the menu replaces it, §17.1); the effect's settings in groups that open and close (as neofx: Map, Time, Mix, Look, Mosh); a switch to turn it off without losing the settings; Remove. Settings that do not apply are hidden (as neofx).
- Proxy and analysis jobs show their progress in the panel, with Cancel.
- **Presets:** the 50 neofx presets (28 Time Map, 14 Slit Scan, 8 Mosh) as JSON. Datamosh has no presets (user decision): its look is set by hand, with Default look. A preset never changes the encoder look (it never starts a new encode), as neofx.
- **Preset dropdown and Reset to defaults (user decision):** the Time Map and Slit Scan panels each have a **Preset** dropdown with all of that effect's presets (choosing one applies it to the settings, one undo step) and a **Reset to defaults** button. A preset keeps the clip's Fill setting and its map file.
- **Curve editor (user decision):** every curve setting is drawn by hand, as neofx: drag a point, tap the line to add one, double-tap or long-press a point to remove it (the two ends stay at x 0 and 1), or pick a preset (Linear, Ease in, Ease out, S-curve, Step). A drag is one undo step. Used for the Map adjust curve and the Decay curve (v1.4.0) and the Slit Scan rate curve (v1.5.0). A curve is stored as a preset name or as its points.
- Composite (Replace or Blend over the clip's own picture, the 19 neofx blend modes, opacity, age decay, linear blend, age tint and brightness) is inside the effect. The clip's Compositing panel (§4.2) is still the layer blend.

### 17.12 Memory and performance budgets

| Item | Desktop | Phone |
|---|---|---|
| GPU frame store (all effect clips together; YUV 4:2:0) | 1 GB, halved when the GPU refuses | 384 MB |
| Mosh checkpoints | 64 MB | 32 MB |
| Parsed P-frame records | 128 MB | 48 MB |
| Proxy packets in memory (the rest stays in IndexedDB) | 96 MB | 48 MB |

- Only the clips around the playhead hold store frames. A clip's store is freed when it is more than 2 s away from the playhead.
- No effect code runs, and no worker or WebAssembly is loaded, until a clip has an effect.

### 17.13 Size estimate (minified file)

| Part | Added |
|---|---|
| `H264` codec (JavaScript, minified) | ≈ 50 KB |
| WebAssembly kernels (gzip, base64) | ≈ 50 KB |
| `Mosh` (splice, decoder state, proxy, checkpoints) | ≈ 15 KB |
| `Fx` (frame store, maps, Time Map, Slit Scan, composite; GLSL ≈ 20 KB) | ≈ 55 KB |
| Effects panel and presets | ≈ 25 KB |
| **Total** | **≈ 195 KB** (440 KB → about 635 KB; about 110 KB more when a web host compresses it) |

### 17.14 What must not break

- Clips without effects: the same path, the same speed, the same memory as now. The self-tests and `tools/check.mjs` run unchanged and must pass at each phase.
- Projects without effects save and load as before; the `.neocut` version goes up only if the file layout changes (proxies are a new kind of derived media).
- Undo: adding, removing and changing an effect are normal undo steps. Proxy jobs and checkpoints are not undo steps.
- Each phase adds pixel tests (self-tests) and a browser check: preview frame = export frame for the effect, and for the mosh, a seek gives the same picture as playback from the start.

### 17.15 v1.4.0 implementation notes (Effects core + Time Map, built)

- **Model as built:** `Clip.effect = null | { id, kind: 'timemap', on, params }` (the `mosh` field comes with v1.7.0). Keyframable effect numbers are stored as clip keys named `fx.<path>`: Max delay, Mix opacity, Age tint amount, Age brightness, Spatial offset, Offset angle. The other settings (map choice and its numbers, map adjust, map animation) are plain values: map animation already changes them over time.
- **Effect size:** preview short side at most 540 px, export at most the project's short side, never above the source. Map numbers in px (blocks, rows, blur) are in source px, so the preview and the export show the same map.
- **Frame store:** one ring per effect clip of Max delay + 3 + 6 frames (Y at full size, colour at half size, alpha for text, image and generator clips). The 6 extra frames let playback load ahead of the clock. A store is freed as soon as its clip loses its effect, and 2 s after its clip leaves the playhead.
- **Preview playback:** loads one frame at a time, up to 6 frames ahead of the clock. When loading falls behind (a slow device), it jumps ahead by a lead that doubles each time it is still behind, and the preview shows the newest complete frame meanwhile, so the picture keeps moving instead of freezing. Measured here: no lag at 1× pixels; at 2× this test browser's software GPU (not the effect) is the limit.
- **Map curves:** the curve editor (§17.11) for the Map adjust curve and the Decay curve, with the five presets.
- **Small fixes from a review against neofx:** Delay steps runs 1–64 as one continuous range (user decision; 1 = smooth, no steps; a 0 in older settings means the same); Map adjust Offset x/y run from −1 to 1; Offset angle shows only when there is a Spatial offset (a value or keys); the Video luminance map has its note (bright = old).
- **Presets:** the 28 neofx Time Map presets. A preset keeps the clip's Fill setting and its image or video map file.
- **Checked:** preview frame = export frame (frame-numbered test video, uniform 10-frame delay), Fill from previous clip exact in export, an image map chosen in the panel, a video map, both layouts, and a leak run (no decoders or stores left after removing effects).
- **Size:** the minified file went from 453 KB to 507 KB (+54 KB; 274 KB when a web host compresses it).

### 17.16 v1.5.0 implementation notes (Slit Scan, built)

- **Model as built:** `Clip.effect.kind = 'slitscan'`, params as neofx Mode 2: line x, y, angle, flip; slit width; Time; rate type, rate, rate at Max age, rate curve; Max age; sampling; trail shape (twist, drift, spread, wave, wave length, wave speed); Fill from previous clip; the Mix and Look of Time Map (no spatial offset). Keyframable: rate, rate at Max age, twist, drift, spread, wave, opacity, tint amount, age brightness. The line and Max age are not keyed (they set the history).
- **Pixel numbers** (rate, slit width, wave, wave length, wave speed) are in source px, so the trail is the same in the preview and the export.
- **History:** one row of line pixels for each frame (row = frame mod rows), in one texture per effect clip: the clip's frames plus Max age frames before it when there is a clip before (Fill), at most 4096 rows and a quarter of the memory budget (Max age is limited to the rows, with a note in the panel). Frames that only add a row go through a staging layer, so they do not push the current frame out of the store.
- **The analysis pass** is the preview's fill when playback stops: the frame at the playhead first, then the rows of its trail, oldest first (the decoder goes forward). Rows that are not there yet show the clip, so the trail fills in. During playback each new frame adds its row. Once the clip's rows are in the history, seeks need no new pass. A change of the line (x, y, angle, flip, slit width) empties the history; the rows of the frames still in the store are written again at once.
- **Export** loads the rows of the trail of the first frame, then one frame (and its row) per frame.
- **Show line** (user decision): a button in the Line group; the preview draws the line and an arrow for the scan direction in the theme's accent colour. It is kept per clip for the session: not in the project, not an undo step, never exported.
- **Before the start:** Fill from previous clip (its rows, through both transforms at the cut, as Time Map), the clip's first frame when there is no clip before, transparent when Fill is off.
- **Panel:** groups Line, Time, Trail shape, Mix, Look; the Preset dropdown with the 14 neofx Slit Scan presets; Reset to defaults; the rate curve editor (Rate type Curve). The effect's kind buttons have a row of their own (they did not fit a narrow drawer next to On and Remove).
- **Checked:** a horizontal line scanning down at 10 px a frame puts the frame of 10 frames before on the code row: preview = export frame for frame, no playback lag, Fill from previous clip exact, presets, Reset, the rate curve, Show line (drawn in the preview, the project unchanged), both layouts; pixel self-tests (age by distance, blend sampling, keyed rate, time off, Fill off, missing rows, a new line); a leak run.
- **Size:** the minified file went from 500 KB to 515 KB (+16 KB; 275 KB when a web host compresses it).

### 17.17 v1.6.0 implementation notes (Codec + Datamosh, built)

- **Codec:** the neomosh H.264 codec (as neofx carries it) is in `src/h264/`, with `mosh-worker.js`. The build bundles them into one worker script (minified in the min build) in place of the `"@MOSH_WORKER@"` marker, and puts the WebAssembly kernels in gzip-compressed (base64) in place of `"@KERNELS_GZ@"`. `Mosh.kernels()` unpacks them with `DecompressionStream` and compiles them the first time an effect needs them; without them the codec runs in JavaScript (the same results, slower). Nothing is loaded until a clip has Datamosh.
- **Model as built:** `Clip.effect.kind = 'datamosh'`, params `{ size: 480, qp: 30, searchRange: 32, precision: 'quarter', skipBias: 50, heal: 'low', denoise: 'low' }`. No setting is keyframable (they all define the proxy, §17.2).
- **The proxy** (`Mosh` module): the clip's own frames, encoded in a background worker at the Mosh size (short side 360–1080, never above the picture's own), frame 0 an IDR, then P-frames. Its key: the clip's source (media, in-point, speed, direction; text and generator settings), its length, the frame rate, the Mosh size and the look. Proxies stay in memory, least recently used first out past 96 MB (the proxies of the project's Datamosh clips stay). The encode starts when a Datamosh clip is near the playhead (or at export, which waits for it). The panel shows its progress, with Cancel. Until the proxy is ready the clip shows as it is.
- **The reference:** the last frame of the clip before on the track (always, not the Fill setting), drawn through both transforms at the cut (as Fill in Time Map) at the Mosh size; with no clip before, the clip's own frame 0. Frame 0 of the clip shows the reference, frames 1, 2, … apply P-frames 1, 2, … (the clip keeps its length). A chain: when the clip before is a Datamosh clip, the reference is its moshed last frame, so the mosh flows on (up to 8 clips deep).
- **Decode:** one decoder worker per renderer (the preview's and each export's). It keeps a checkpoint of the decoder picture every 30 frames, at most 48 MB per clip (past it, every other checkpoint goes; frame 0 stays). **v1.6.5:** checkpoints are kept compressed without loss (deflate-raw with the browser's `CompressionStream`, as the neomosh pause points, D36), and the 48 MB counts their compressed size: about three times as many fit with camera pictures (neomosh measured about 35 %). Unpacked when a seek needs one (a few ms at 480p). A seek decodes from the nearest checkpoint before it, so a seek gives exactly the picture of playback from the start. The picture goes to the effect's output texture; Transform, Color and Compositing follow as for any effect.
- **Transitions (user decision):** turning Datamosh on removes the transition at the clip's start (in the same undo step); no transition can be added there. The Transition panel hides Add at start for a Datamosh clip and Add at end when the next clip is one, with a note.
- **Panel** (no presets, user decision): On, Remove, the kind buttons (they wrap in a narrow drawer), Reset to defaults, the proxy status and Cancel, and the Mosh group: Mosh size, Quantizer, Search range, Motion precision, Skip bias, Heal, Denoise, Default look.
- **Not yet as planned (review notes):** (1) the proxy covers the clip's frames only, not its source range ±5 s (§17.4): a trim or a new in-point makes a new encode (fast: 45 frames at 640×360 in 0.3 s in the test browser). (2) Proxies are not kept in autosave or the `.neocut` file; they are made again on open (the encoder is deterministic). (3) The reference of a clip after a Time Map or Slit Scan clip is that clip's plain last frame, without its effect. (4) The clip's own transparency (a PNG's transparent areas, the outside of a text clip) is lost: the mosh is opaque. The clip's opacity, blend mode, transform, crop and colour do apply on top of the mosh (checked: a moshed clip on V2 at 50 % opacity is a translucent mosh over V1). (5) The checkpoint budget is the same on phones.
- **Checked:** preview = export frame for frame at 1280×800 and 390×844 (frame 0 = the clip before's last frame), seeks back and forth give the same pixels as decoding in order, no playback lag, a chain of two Datamosh clips (the second starts on the first one's moshed last frame), the transition rules, a leak run (one decoder worker while Datamosh is on and none after; encode and export workers closed; memory back to the start once the effect is removed).
- **Size:** the minified file went from 515 KB to 635 KB (+120 KB: the codec about 70 KB, the kernels about 50 KB; 341 KB when a web host compresses it).

### 17.18 v1.7.0 implementation notes (Mosh in Time Map and Slit Scan, built)

- **Where it runs.** The neofx splice (`src/h264/splice.js`, copied unchanged) runs in the mosh worker, next to the Datamosh decoder: a WebAssembly module over 4 KB cannot be started synchronously on the main thread. The main thread makes what needs the GPU and sends it as RGBA; the worker keeps the mosh state (one decoder picture at the Mosh size) and sends the moshed picture back.
- **Moshed Time Map, step j:** the delay of each 16 × 16 block is read from the map at the block centre (neofx's step rounding: delay = round(map × Max delay), Max delay at most the clip's frame count − 1). The worker composes the P-frames of each block's own time on the picture of step j − 1. Blocks whose time is before the clip's start take the plain Time Map (with Fill from previous clip). Then Refresh mixes the state towards the plain Time Map (k = Refresh × 256). A map that does not change between frames is read back once.
- **Mosh trail, step j:** the worker applies the clip's P-frame j to the whole state, the GPU moves the trail on and puts in the new line (with Refresh), and the result is the new state. Mosh trail needs Time on (it has no trail without it).
- **Shared proxy.** Time Map and Slit Scan use the Datamosh proxy (§17.8): a clip with the same encoder look shares one encode, whichever effect it has.
- **Exact after a seek.** The state is checkpointed every 30 frames, compressed (as Datamosh, v1.6.5), up to 48 MB a clip on desktop and phone (not yet the 64 MB / 32 MB of §17.12). A seek decodes on from the nearest checkpoint, so it gives the picture of playback from the start. The browser check confirms this.
- **Preview = export.** They are identical when the preview frame store has the export size (the check uses a 640 × 360 project). With a smaller preview store, the plain picture that early blocks and Refresh use is made from smaller frames, so the two can differ a little.
- **Presets:** the 8 neofx Mosh presets: 6 for Time Map (Mosh rings, Mosh melt, Mosh smear, Mosh blocks, Mosh crunch, Mosh tape) and 2 for Slit Scan (Mosh trail, Mosh melt trail). A Mosh preset turns Mosh on and sets Refresh. Other presets turn it off. No preset changes the encoder look. Reset to defaults turns Mosh off and keeps the encoder look.
- **Parsed records at large Mosh sizes (bug fix, also in neofx).** A Time Map step reads the P-frame records of every delay. Dropping the least recently used record first drops the one that the next frame reads first, so once the delays need more than the 128 MB budget, every record is parsed again each frame (measured at 1080 with a small budget: 973 ms a frame, against 208 ms with the fix). Now records of other proxies go first, then this proxy's records that the step does not use, the oldest frame first. A step may hold its own records past the budget, up to 384 MB; past that, least recently used again (slow, but within memory). A 1080 record is about 4 times a 480 record: about 90–250 KB on camera-like footage, and up to several MB on busy pictures.
- **One copy of each proxy (user decision).** One decode worker serves every renderer (preview, export, tests); a decoder's sessions are named by decoder and clip. When a proxy is made, its packets are moved to that worker (not copied) and the page keeps none, so a proxy is held once instead of up to three times (page, preview worker, export worker). Measured at 1080: the page heap went from 77 MB to 29 MB with a 45 MB proxy. A proxy that leaves the cache leaves the worker; with no proxy left, the worker closes. Preview and export decodes now take turns in that worker.
- **Max delay** goes up to the clip's length with Mosh on (the slider ends at 300 frames or the clip's frame count, whichever is more).
- **Panel:** a **Mosh** group after Look: the Mosh switch (turning it on starts the proxy job), Refresh, the proxy status with Cancel, and the encoder look (shared with Datamosh's controls).
- **Speed (measured, software GL in headless Chromium):** about 25 ms a step at 640 × 360 (GPU readbacks are most of it: the plain picture and the block map). Time Map steps are pipelined (the GPU makes step j + 1 while the worker composes step j). Playback in the check runs at 58–89 % of real time, so the moshed picture falls behind the clock. On a real GPU the readbacks take about a millisecond, so it should keep up. This is not tested on a device yet. The check requires keeping up when a step takes at most 25 ms, and otherwise at least half of real time.
- **Not done (as §17.8 for Datamosh):** a chain across clips (each clip moshes on its own), the separate phone budgets, and keeping the mosh state in autosave (it is remade on open).

### 17.19 v1.8.0 Asciify (built)

A fourth effect kind, **Asciify**: the clip's picture as a grid of characters (or Braille dots, shade blocks, halftone dots, squares, edge lines, pixels, emoji). Built from the user's template `ref/asciify-engine-v1.0.0.html` (the engine, without the demo).

- **Model:** `clip.effect = { kind: 'asciify', on, params }`; `params` is the engine's flat settings object (`Asciify.DEFAULTS`, every key of `Asciify.PARAMS` but the beat pulse). One effect per clip, before Transform, like the others (§17.1, §17.3). It is saved in the project file and autosave as JSON; nothing is rendered ahead.
- **Engine:** the `Asciify` module (about +64 KB minified). One engine per renderer (one for the preview, one for the export), on its own canvas, shared by every Asciify clip. Its painter is WebGL with a 2D fallback; in neocut its canvas is transparent (premultiplied) so **Clear** shows the track below. Built-in fonts (Roboto Mono, Montserrat, Oswald, Nunito, Playfair Display) come first in its font list; a font is loaded before the first frame that uses it.
- **Frames:** frame k of the clip (its own picture, upright, at the effect size) is drawn into a 2D canvas, the engine turns it into glyphs, and the result is copied into the clip's output texture. It runs again only when the frame or a setting changes. Its time (for Scramble) is the clip's own time, k / fps, so the preview and the export give the same frames.
- **Size:** the preview uses the effect size of §17.5 (up to 540 on the short side); the export uses the project size. Columns are a count, so a look keeps its grid at any size.
- **Panel** (Effects, after the kind buttons): Preset (the engine's 12 looks: Terminal, Matrix rain, Newsprint, Game Boy, Braille fine, Amber CRT, Edge sketch, Frutiger glass, Sunset spread, Neon split, Deep spread, Parent look), **Reset to defaults**, **Surprise me**, a line with the grid size (columns × rows), then the groups Source, Warp, Image, Glyph, Color and Film effects. Each control comes from `Asciify.PARAMS`: ranges are sliders with keyframes, choices are selects, on/off settings are toggles, colors are color fields, and the custom character and emoji fields select their custom set when typed in. A control whose setting has no effect (its `show` test) is hidden. A preset, Reset and Surprise me are one undo step each and remove the effect's keyframes.
- **Tests:** a self-test (model, presets, keys, pixels, Clear transparent, keyed columns); a browser check in both layouts (the panel, hidden controls, a preset, Reset, Surprise me and its undo; preview = export frame for frame; playback keeps up; Clear over V1 in the export); the fuzz tester and two edge cases (reversed 2× clip, text with emoji, generator with Clear and kaleidoscope; a one-frame clip with keyed columns); the Android emulator plays it at 4× CPU slowdown in real time.
- **Open questions:** see §16.

### 17.20 v1.8.1 Effects stack into Datamosh (built)

- **Reference from the effect (user request):** the reference of a Datamosh clip (its frame 0, §17.10) is the last frame of the clip before *as it shows*: its Time Map, Slit Scan (with or without Mosh) or Asciify picture, as already for a Datamosh clip before. `Fx.effectPicture(clip, t, maxShort)` makes it with a hidden renderer of its own (one for the page, short side the Mosh size), one request at a time; it frees the clip's frames right after and closes when idle for 5 s.
- **Kept like the proxies (user request):** references live in the `Mosh` module, shared by the preview and the export decoders, so scrubbing away and back does not make one again. A reference's key is the cut, the clip before (its source, transform, end) and its effect (kind, settings, keyframes, Mosh, and the clips before it that it reads); when any of them changes, a new one is made. Least recently used first out past 64 MB; all go with a new or opened project. A reference starts while the proxy encodes.
- **Not stacked yet (found in the v1.8.1 review):** 1 and 2 are fixed in v1.8.2 (§17.21).
  1. *Fill from previous clip* (Time Map, Slit Scan) read the plain frames of the clip before, not its effect picture.
  2. *Transition into an effect clip:* in the first half of the transition, the effect showed the clip's first frame, held. A Datamosh clip's last frame was held in the second half of a transition after it.
  3. *Mosh in Time Map and Slit Scan* starts fresh in each clip; it does not carry on from a Datamosh or moshed clip before (§17.18). Not changed.
  4. Timeline thumbnails show the clips without their effects. Not changed.

### 17.21 v1.8.2 Effects stack through Fill and transitions (built, user request)

- **Fill from previous clip reads the effect picture:** when the clip before has an effect (Time Map, Slit Scan, Datamosh, Asciify), the frames before the cut are its effect picture at that time, made by a hidden renderer (`Fx.effectPicture`). The hidden renderer keeps that clip's frames between requests, so the frames come one after another; it closes when idle for 5 s. A hidden renderer whose own effect reads the clip before it uses one of the next depth (at most 3; deeper, the plain frames). The store key of the clip includes the effect of the clip before, so a change there loads the frames again.
- **Transition handles:** `Fx.handles(clip)` gives the frames of the clip itself before its start (lead: the first half of a transition into it) and after its end (tail: the second half of a transition after it). The effect plays through them, as a plain clip plays its picture: frame numbers go below 0 down to −lead, the shaders and the frame store take the lead into account (`u_lead`), the frames before −lead are the clip before's (Fill), and the clip's own frames reach into its tail. Time Map and Slit Scan with Mosh start at frame 0 as before.
- **Datamosh:** its proxy also encodes the tail frames, so the mosh plays on through a transition after it (a transition into a Datamosh clip stays removed, §17.3). The reference of a Datamosh clip after it uses the clip's own last frame.
- **Bug fixed (since v1.4):** playback that ran past the last frame a Time Map or Slit Scan clip could load (as from a Time Map clip into the transition after it) looped without a wait and held the page. The preview loaders now wait for the clock.

