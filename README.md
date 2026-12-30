# Caption Stage

Live captions for the screen behind you. The newest line appears bold at the bottom, then older lines drift up, thin out and fade. Names from your own lexicon are spelled right, highlighted, and remembered for a future mind-map screen.

## Quick start

```powershell
npm install
copy .env.example .env      # then paste your Soniox key into .env
npm start                   # real mic + cloud engine
npm run mock                # scripted demo: no key, no mic needed
```

`npm test` runs the matching and Whisper-chunking tests and `npm run check` syntax-checks everything. Neither needs Electron.
`npm run selftest` runs the mock demo for about 25 s. It saves screenshots of both windows and a transcript summary to `selftest-output/`, then quits.

## Using it

| Action | How |
|---|---|
| Push to talk | Hold **Space** in the operator window, or hold the big button |
| Lock open (continuous) | **L**, the *Lock open* button, or **Ctrl+Shift+L** from any app |
| Fix a caption | Click its text, edit, then **Enter** to save or **Esc** to cancel. **E** edits the latest one |
| Accept or ignore a name suggestion | **Fix** / **Ignore** chips under the caption |
| Force the speaker | **1** to **4** pick a speaker, **0** goes back to Auto. You can also change any caption's speaker from its dropdown |
| Clear the stage | **C** |
| Blackout | **B** or **Ctrl+Shift+B** |
| Hide one caption from the stage | *Hide* on the row (it stays in the log) |

The stage window opens on your second monitor if one is connected (fullscreen). Otherwise it opens as a window. You can move it with *Stage display → Screen*.

## How audio reaches the cloud (and what it costs)

- Audio is only sent while push-to-talk is held or recording is locked open. About 0.4 s of pre-roll is kept, so a word you start just before pressing isn't clipped. There's a short hangover after release so the last word isn't cut off either.
- While the gate is closed, the stream is kept warm with keepalives. It closes completely after 90 s idle (`idleDisconnectSec` in `data/settings.json`), and reconnects on the next press. Audio captured while it reconnects is buffered, not lost.

### Slow connections

Audio goes to Soniox as Opus at about 24 kbps, instead of 256 kbps for raw audio. Set `"compressAudio": false` in `data/settings.json` to go back to raw.

The light in the top bar shows how far behind the connection is: **green** under 1 s, **yellow** 1-3 s, **red** over 3 s or disconnected, **grey** when nothing is connected (before you talk, or on Local Whisper). At `stallSeconds` (8 s) behind, the app switches to Local Whisper. Changes are saved in the session log as `engine.health`, along with `engine.open`, `engine.closed`, `engine.switch` and `engine.failover`.

## Lexicon: your reference bank

Edit `data/lexicon.yaml` (created from `lexicon.example.yaml` on first run). Changes are picked up when you save. A CSV sheet also works: point `lexiconFile` in `data/settings.json` at it, using the columns shown in `data/lexicon.example.csv`.

Each name helps in four ways:

1. **Engine vocabulary.** All names and aliases, plus the `context` text, are sent to the speech engine at stream start. This is what gets most fictional names spelled right in the first place.
2. **`sounds_like`.** Mishearings you've seen get replaced automatically, for example `kale varn` → `Kael Varn`.
3. **Fuzzy suggestions.** Near-misses are scored on spelling plus sound-alike similarity. You get a one-click *Fix* chip, for example `"Marz" → Mars`. Very close matches (score ≥ `autoCorrectThreshold`, default 0.92) are fixed silently. Set it to `1` to always ask.
4. **Mentions.** Recognised names are coloured by type on screen and recorded in `data/world.json`.

Relations for the map: `location:` (character → place), `parent:` (place → bigger place), and `links: [{to, label}]` for anything else.

## Data on disk (`data/`)

| File | What |
|---|---|
| `sessions/<date_time>.jsonl` | Every session: finals, edits, deletes, gate changes. Append-only, so it survives a crash |
| `sessions/<id>.txt` | Created by *Export transcript* |
| `world.json` | What has been discussed, across all sessions (the mind-map memory) |
| `settings.json` | Speakers, display options, thresholds |
| `lexicon.yaml` | Your reference bank |

## Architecture

```
operator window (mic → AudioWorklet → 16 kHz PCM) ──IPC──▶ main process
                                                           ├─ RecorderGate   (PTT / lock, pre-roll, idle close)
                                                           ├─ Engine         (soniox | deepgram | mock) → UtteranceAssembler
                                                           ├─ Lexicon        (sounds_like, fuzzy, mentions)
                                                           ├─ TranscriptStore ──▶ broadcast to all windows
                                                           ├─ WorldState     (data/world.json, graph())
                                                           └─ SessionLog     (data/sessions/*.jsonl)
stage display ◀── segments + display settings (renders only)
```

To add a speech provider, subclass `BaseEngine` in `src/main/engines/` and register it in `engines/index.js`.

## Mind map screen

The map shows only what has been discussed. Each lexicon name becomes a node the first time it's mentioned, sized by how often it comes up and coloured by type. Lexicon relations (`location`, `parent`, `links`) become labelled lines once both ends have been mentioned. Names said in the same breath get a faint dotted link. Anything just mentioned pulses and glows for about 45 s.

- **Layout** (operator → *Mind map*):
  - *Side by side*: captions and map share the stage screen (good for one wide screen). *Captions width* sets the split.
  - *Its own screen*: the map goes fullscreen on another monitor.
- On your main screen the windows open as normal framed windows for testing. On an external screen they fill it edge to edge. **F11** toggles fullscreen on either one.
- Memory lasts across sessions (`data/world.json`), and node positions are saved in `data/map-layout.json`, so the map keeps its shape. *Re-arrange map* starts the layout fresh. *Reset map memory…* (under *Discussed so far*) forgets everything.
- *Show undiscovered links as "?"* teases connected-but-unmentioned things as faint unnamed nodes.

## Setting up Soniox (the cloud engine)

1. Go to **https://console.soniox.com** and sign up.
2. Under **Billing**, add a payment method or credit. Real-time transcription is about $0.12 per hour of audio.
3. Open **API Keys**, then **Create API key**. Copy it (it's shown once).
4. In the `caption-stage` folder, copy `.env.example` to `.env` and paste the key after `SONIOX_API_KEY=`. Keep `ENGINE=soniox`.
5. Run `npm start`. The engine pill reads *open: stt-rt-v6* once you start talking.

There's no separate "enable the API" step: a key from the console works with the real-time API straight away. Keep `.env` private, since anyone with the key can bill your account. If it leaks, delete it in the console and create a new one.

## Local Whisper (offline fallback)

If the cloud engine errors, can't connect, or stops replying for 8 s while you're talking (`stallSeconds`), the app switches to **Local Whisper**. It re-sends the audio that hadn't been captioned yet and shows an amber banner with a *Retry* button. You can also pick *Local Whisper (offline)* in the Engine menu at any time.

Local Whisper runs [whisper.cpp](https://github.com/ggml-org/whisper.cpp)'s `whisper-server` on this PC. Its files are large, so they are **not** in git or in the installer. Get them one of two ways:

- **From source:** `npm run setup-whisper`. It downloads the server (CUDA build if an NVIDIA GPU is found, about 770 MB; otherwise the CPU build, about 9 MB) and the `small.en` model (488 MB) into `whisper/`. The model's checksum is verified. Options: `-- --cpu`, `-- --model=base.en` (smaller, faster), `-- --force`.
- **Installed app:** open the operator panel and click **Download offline engine**. Files go into the app's data folder.

The app finds the files automatically and starts the server on port 8178 when it's needed. The first start takes a few seconds while the model loads. Paths and threads can be overridden under `whisper` in `data/settings.json`. On Linux the prebuilt server is CPU-only. For GPU speed, build whisper.cpp yourself and put `whisper-server` in `whisper/`.

Compared with the cloud engine, Whisper has no speaker labels, roughly 1 s more delay, and is weaker on names. Your lexicon is still sent as a spelling hint, and the lexicon fixes and suggestions still apply.

## Running from a USB drive (guest machines)

The whole app can run from a USB drive, with nothing installed on the game host's computer. Your key, the story file, logs and map memory all stay on the drive.

```
npm run dist:win                                   # builds the portable .exe (and the installer)
npm run usb -- --out=E:\CaptionStage               # lays out the drive
npm run usb -- --out=E:\CaptionStage --lexicon=tonight.yaml   # later: swap in the story of the day
```

The drive ends up like this (about 300 MB with the offline engine for both Windows and Linux):

```
CaptionStage\
  Caption Stage.exe        Windows: double-click (first start takes a few seconds)
  Caption-Stage.AppImage   Linux (copy the AppImage from a Linux/GitHub Actions build into dist/ first)
  .env                     your Soniox key - plain text, use a separate key you can revoke
  README.txt               instructions for the night
  data\lexicon.yaml        story of the day
  data\sessions\          transcripts
  whisper\                offline engine (CPU build + base.en model, works on any PC)
```

- **How it knows it's on a drive:** a packaged app that finds a `data` folder beside itself runs in portable mode. It reads `.env` from the drive, keeps Electron's cache in `data\.app-cache`, and the *Cloud API keys* panel saves to the drive's `.env` (OS encryption would lock the key to one computer).
- Re-running `npm run usb` updates the program and Whisper but never overwrites the drive's key, logs or map memory, or its lexicon unless you pass `--lexicon`.
- Options: `--model=small.en` (more accurate, slower on CPU), `--cuda` (NVIDIA build of Whisper, about 770 MB), `--no-whisper`.
- Windows SmartScreen will warn about the unsigned program: *More info → Run anyway*.

## Building installers

```
npm run dist:win      # Windows: dist/Caption-Stage-Setup-<version>.exe + Caption-Stage-Portable-<version>.exe
npm run dist:linux    # Linux: .deb + .AppImage (run on Linux)
```

- The installers contain the app only. API keys are entered in the app's **Cloud API keys** panel, encrypted with your OS login. The offline engine is downloaded on first use (see above).
- Installed copies keep their data (lexicon, sessions, map) in the user data folder, not next to the program.
- **Release process (nothing goes public by itself):** GitHub Actions builds both installers. Run *Actions → Build installers → Run workflow* to get them as downloadable artifacts. Pushing a tag like `v0.1.0` attaches them to a **draft** release that stays private until you press *Publish*.
- Before a public release: set a real contact `author.email` in `package.json` (Debian packages require one), and consider a code-signing certificate so Windows SmartScreen doesn't warn.
- Windows builds fail if the project folder path is very long (NSIS hits the 260-character limit). Keep the project in a short path like `Documentscaption-stage`.
