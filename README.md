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
| Space | Start / Stop button |
| D | Donate button |
| X | Delete button |
| ← → | Skip between steps (testing only) |

The flow follows `Narrations2/Sonic Booth Narration Rework - Google Docs.pdf`. The booth lights are simulated on screen: the Donate/Delete buttons pulse after 8 seconds without a choice, and the page dims during the outro.

Visitors listen on headphones, so their hands are free for the buttons. Pressing Stop at any point ends the session and deletes the recording; when a session finishes on its own, the next Start begins a new one. If nobody picks Donate or Delete within `CHOICE_TIMEOUT_SECONDS` (in `app.js`), the recording is deleted.

## Physical buttons (USB joystick encoder)

Arcade/jukebox buttons wired to a USB joystick encoder (such as the EG Starts "zero delay" encoder) work alongside the keyboard. The encoder appears as a game controller, which the bench reads directly; nothing extra needs installing.

1. **Wire each button** to one of the encoder's numbered button ports: the port's two wires go to the button's switch terminals, usually marked **COM** and **NO** ("normally open").
2. **Plug the encoder into the Pi** by USB. `lsusb` should list it (often as "DragonRise Inc. Generic USB Joystick").
3. **Find each button's number.** Open the bench and press a button; the bottom of the screen shows `last button pressed: N`. These numbers start at 0 and may not match the labels printed on the encoder.
4. **Set the numbers** in `GAMEPAD_BUTTONS` near the top of `app.js`:
   ```js
   const GAMEPAD_BUTTONS = {
     start: 0,    // start / stop a session (like Space)
     donate: 1,
     delete: 2,
   };
   ```
   Reload the page after changing them.

**Start Chromium so the buttons can start audio.** Browsers only allow sound after a click or key press, and a game-controller button doesn't count. Start Chromium like this, so the first button press can start a session:

```
chromium --autoplay-policy=no-user-gesture-required http://localhost:8000
```

(On older Raspberry Pi OS, the command is `chromium-browser`.) Without this, the bench shows "Audio is blocked by the browser" until the page has been clicked once.

The LEDs in light-up buttons are powered by the encoder kit but can't be switched by it, so the "pulse the buttons" and "dim the lights" cues stay on screen for now.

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
