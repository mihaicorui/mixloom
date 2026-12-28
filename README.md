# Mixloom

A Windows desktop app for building DJ mixes from your own songs on a timeline.

![Four songs arranged on the Mixloom timeline](docs/images/timeline.png)

I have been a DJ and producer since 2002, and I wanted a modern replacement for
MixMeister Fusion, which has been discontinued. Mixloom is a working first
version of that idea.

## What it does

- **Analyses songs** when you add them: tempo, beat positions, musical key and loudness.
- **Keeps songs in time.** The timeline is measured in beats, so aligned songs don't drift apart.
- **Changes tempo without changing pitch**, moving gradually from one song's tempo to the next.
- **Shapes transitions** with curves for volume, bass, mid, treble, filter and echo.
- **Edits inside songs:** cut, copy, paste, loop and split, on the beat or anywhere.
- **Suggests a running order** based on tempo and key.
- **Saves projects** and exports MP3 or WAV with a track list.

| Edit menu | Effects |
|---|---|
| ![Right-click menu for cutting, looping and splitting](docs/images/edit-menu.png) | ![Echo and filter settings](docs/images/effects.png) |

## How it was made

I directed this project and built it with [Claude Code](https://claude.com/claude-code),
an AI coding agent.

- **My part:** the idea, the requirements from my own DJ work, trying each
  version, and deciding what to change. The zoom, the effect settings, the
  right-click editing and the free selection came from that feedback.
- **The AI's part:** writing the code and the automated tests.

The design notes are in [docs/design-and-plan.md](docs/design-and-plan.md).

## Run it

You need Windows and [Node.js](https://nodejs.org) 22.12 or newer.

```
npm install
npm start
```

| Command | What it does |
|---|---|
| `npm test` | Tests the mixing engine |
| `npm run e2e` | Drives the real app from adding songs to exporting. App windows open while it runs |
| `npm run package` | Builds `dist/Mixloom-win32-x64/Mixloom.exe` |

## How it works

| Part | Folder |
|---|---|
| Beat grids, tempo, layout, editing, song order | `src/core` |
| Song analysis, time-stretching, EQ, effects, limiter | `src/dsp` |
| Background process for decoding, playback and export | `src/engine` |
| Windows, dialogs and project files | `src/main.js` |
| Timeline and controls | `src/ui` |

It is written in plain JavaScript on Electron. Playback and export use the same
mixing code, so the exported file matches what you hear.

## Limits

- The automated tests use generated songs, so results with real music may vary.
- It has only been run on Windows.
- Keep the app in a folder with a short path, such as `C:\Apps\Mixloom`. If the
  full path to FFmpeg goes past 260 characters, songs cannot be added.
- There is no stem separation, plug-in support or live DJ mode.

## Licence

The code in this repository is under the [MIT licence](LICENSE).

Mixloom uses FFmpeg, through the `ffmpeg-static` package, to read audio and
write MP3 files. FFmpeg is a separate program under the GPL and is not included
in this repository. A packaged `Mixloom.exe` folder does contain it, so anyone
sharing that folder must also follow the GPL's terms for FFmpeg.
