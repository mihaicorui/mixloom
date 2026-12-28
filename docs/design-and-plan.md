# Mixloom: design and build plan

Written 2026-12-23, before the first version was built, and updated as features were added.

## What it is for

A personal Windows program for building DJ mixes from your own songs on a
timeline, replacing the discontinued MixMeister Fusion.

## First version

1. Add songs (MP3, WAV, FLAC and similar). Tempo, key and beats are found automatically.
2. Fix the beat grid by hand, including songs whose tempo changes.
3. Arrange on a timeline with two alternating tracks; songs snap to the beat. Mouse wheel zooms, Shift+wheel scrolls, Alt moves freely.
4. Shape transitions with volume, bass, mid and treble curves.
5. Move gradually from one song's tempo to the next without changing pitch.
6. Play from any point.
7. Save the project; export WAV or MP3 plus a track list.

Not in this version: stem separation, plug-ins, video, streaming, live DJing,
importing MixMeister files. Added later on request: automatic song ordering, echo and filter with settings for each song, cutting, copying, pasting, looping and splitting at any spot (src/core/segments.js).

## Approaches considered

- **Desktop app, own mixing engine (chosen).** What you hear and what you
  export come from the same code. Reads your files directly.
- **Web page.** Nothing to install, but awkward with large music folders and
  long exports.
- **Extending Mixxx.** Strong live DJ program, but has no timeline, which is
  the whole point here.

## How it is built

- Electron, plain JavaScript modules, canvas timeline, bundled FFmpeg for
  decoding and MP3 encoding.
- The mix timeline is measured in **beats**. Every song's beats sit on mix
  beats, so aligned songs cannot drift apart.
- Song grid = `{ bpm, anchors: [{ beat, time }] }`. One anchor is a steady
  tempo; more anchors follow a changing tempo.
- Clip = song + `rel` (beats after the previous clip's beat 0) + `in`/`out`
  (song beats) + curves. Moving one song moves all later ones with it.
- Tempo runs linearly from one song's tempo to the next across their overlap.
- Time-stretch: WSOLA driven by an absolute position map.
- EQ: 3-band Linkwitz-Riley split (250 Hz, 2.5 kHz). Limiter on the output.

## Files

| File | Responsibility |
|---|---|
| `src/core/grid.js` | song beats <-> song time |
| `src/core/tempo.js` | mix beats <-> mix time |
| `src/core/mix.js` | clips, layout, transitions, edits, track list |
| `src/dsp/analyze.js`, `fft.js` | tempo, beats, key, loudness, waveform |
| `src/dsp/render.js` | stretch, EQ, sum, limiter |
| `src/engine/engine.js`, `media.js` | background process: decode, play, export |
| `src/main.js`, `preload.cjs` | windows, dialogs, files |
| `src/ui/*` | screens |

## Tasks, each with its own check

- [x] Core: grid, tempo, mix layout. Check: `node --test test/core.test.js`
- [x] Analysis. Check: synthetic songs of known tempo, beat position and key
- [x] Rendering. Check: beats of two songs at different tempos coincide; pitch
      is unchanged; neutral EQ is flat; output never clips
- [x] App shell, playback, export, project files
- [x] Timeline, curves, beat grid editor
- [x] Drive the real app end to end with generated songs, then package

## Review focus

- A song file moved or deleted since the project was saved: keep the project, offer to locate it.
- A corrupt or non-audio file among those added: report it, add the rest.
- A silent, very short or beatless file: usable, no crash.
- Editing while playing: no jump or gap.
- Closing with unsaved changes: ask first.
