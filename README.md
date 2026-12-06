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

Donated recordings are saved as WAV files in `Donations/to-review/`, each with a `.json` file noting when it was donated and which library sound it was paired with. They stay there until the team vets them. To approve one, move its `.wav` (and `.json`, if you like) into `Donations/approved/`: from then on, each visitor who donates hears up to 2 random approved donations quietly mixed into their blend. No script needs to be run. Nothing in `Donations/` is committed to git, and the server never serves anything from `to-review/`.
