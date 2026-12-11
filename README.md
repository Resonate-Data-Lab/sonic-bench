# sonic-bench
Prototype of the Sonic Bench installation

## Running it

```
python3 server.py
```

Then open http://localhost:8000 in Chrome. Opening `index.html` directly from the file doesn't work: the browser blocks the microphone and audio loading.

## Testing without the hardware

| Key | Stands in for |
| --- | --- |
| Space | Picking up / hanging up the handset |
| D | Donate button |
| X | Delete button |
| ← → | Skip between steps (testing only) |

The flow follows `Narrations2/Sonic Booth Narration Rework - Google Docs.pdf`. The booth lights are simulated on screen: the Donate/Delete buttons pulse after 8 seconds without a choice, and the page dims during the outro.

Hanging up at any point ends the session and deletes the recording. If nobody picks Donate or Delete within `CHOICE_TIMEOUT_SECONDS` (in `app.js`), the recording is deleted.

## Donations

Donated recordings live in a `Donations/` folder next to `server.py`:

```
Donations/
  to-review/   new donations land here, named by date and time (e.g. 2026-12-06_09-22-43.wav)
  approved/    donations the team has vetted; these get mixed into future blends
```

`server.py` creates both folders when it starts, so a fresh copy of the repo (such as a new Raspberry Pi) needs no setup.

**Reviewing donations:** listen to the files in `to-review/`. To approve one, move it into `approved/`; to reject one, delete it. For example, on the Pi:

```
cd ~/sonic-bench/Donations
mv to-review/2026-12-06_09-22-43.wav approved/
```

Files must go *inside* `approved/`; anything placed directly in `Donations/` is ignored. No restart or script is needed: each session checks `approved/` when it starts. To see what the bench will use, open http://localhost:8000/donated-sounds.json.

**In the blend:** each visitor who donates hears their own recording, the original library sound, and up to 2 random approved donations mixed in quietly underneath (fewer if fewer are approved). Two settings near the top of `app.js` control this: `BLEND_DONATED_COUNT` (how many) and `BLEND_DONATED_PEAK` (how loud, relative to the visitor's recording at 1).

**Privacy:** nothing in `Donations/` is committed to git (it's in `.gitignore`), and the server never serves anything from `to-review/`. Donations made on the Pi exist only on its SD card, so copy them off regularly if you want a backup.
