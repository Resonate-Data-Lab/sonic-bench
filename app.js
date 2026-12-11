// Sonic Donation: narrated walkthrough of hearing, donating and hearing again.
// Follows "Sonic Booth Narration Rework" (Version 2 of the script), in Narrations2/.

const NARRATION_DIR = 'Narrations2/';
const LIBRARY_DIR = 'SoundLibrary/';
const DONATED_DIR = 'Donations/approved/'; // past visitors' sounds, after the team has reviewed them

const NARRATIONS = {
  arrival: 'Scene 1_ The Arrival.m4a',
  invitation: 'Scene 2_ The Invitation.mp3',
  crossroads: 'Scene 3_ The Crossroads (Decision Point).m4a',
  clarity: 'Scene 4A-I_ ClarityNarrator_.m4a',
  tapestry: 'Scene 4A-II_ The Tapestry Narrator_.m4a',
  fade: 'Scene 4B(1)_ The FadeNarrator_.m4a',
  airClear: 'Scene 4B(2)Narrator_.m4a',
  outro: 'Scene 5_ The Unified Outro.m4a',
};

const CLIP_SECONDS = 10;          // the distorted fragment and the blend use this much of the library sound
const CLEAR_MAX_SECONDS = 20;     // the clear replay plays the full sound, fading out here if longer
const GAP_SECONDS = 0.8;          // pause between steps
const RECORD_SECONDS = 7;         // recording starts after the beeps and stops on its own
const LIGHTS_CUE_SECONDS = 8;     // no Donate/Delete choice by then: pulse the button lights
const CHOICE_TIMEOUT_SECONDS = 60; // no Donate/Delete choice by then counts as Delete
const THANKS_SECONDS = 3;         // how long "Thank you" shows before returning to idle
const BLEND_USER_START = 2.5;     // seconds into the library sound before the user's sound fades in
const BLEND_USER_FADE_IN = 3;     // seconds for the user's sound to fade in
const BLEND_DONATED_COUNT = 2;    // past donations mixed quietly into the blend (fewer if fewer exist)
const BLEND_DONATED_PEAK = 0.25;  // their loudest point, so the visitor's sound (peak ~1) stays on top
// Physical buttons wired to the USB joystick encoder. Each number is the encoder's
// button number; press a button and the bottom of the screen shows its number.
const GAMEPAD_BUTTONS = {
  start: 0,    // start / stop a session (like Space)
  donate: 1,
  delete: 2,
};
const DISSOLVE_CLEAR_SECONDS = 4; // Delete path: the user's sound plays back untouched this long...
const DISSOLVE_SECONDS = 3;       // ...then fades to silence over this long
const DISSOLVE_REVERB = 0.35;     // how much reverb it sinks into while fading (0 = none, 1 = all reverb)

let ctx;
let narrations = {};
let reverbImpulse;

// Session state shared between steps. Reset on every start and stop,
// so an interrupted session never keeps a recording.
let library = null;               // { name, buffer }
let donated = [];                 // past donations for the blend: [{ name, buffer }]
let recording = null;
let distorted = null;             // promise of the pre-rendered distorted fragment
let dissolved = null;             // promise of the pre-rendered "final bow" (made from the recording)
let choice = 'delete';            // used if the choice step is skipped or times out

// Whether a session is running. The Start/Stop button (or Space) toggles it.
let running = false;
let sessionId = 0;                // bumped on every start/stop to cancel stale work
let pendingChoice = null;         // set while waiting for Donate/Delete

// Step runner state. Each step's audio goes through its own output node,
// so skipping can silence it immediately.
let stepIndex = 0;
let stepController = null;
let stepOut = null;

// ---------- UI ----------

const $ = (id) => document.getElementById(id);

function setStatus(text) {
  $('status').textContent = text;
}

function showPanel(id) {
  for (const panel of ['start-panel', 'record-panel', 'choice-panel', 'thanks-panel']) {
    $(panel).hidden = panel !== id;
  }
}

// ---------- Audio helpers ----------

// Resolves after `seconds`, or early if `signal` aborts.
function wait(seconds, signal) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, seconds * 1000);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

async function loadBuffer(dir, name) {
  const res = await fetch(dir + encodeURIComponent(name));
  if (!res.ok) throw new Error(`Could not load ${dir}${name} (${res.status})`);
  return ctx.decodeAudioData(await res.arrayBuffer());
}

async function loadNarrations() {
  const entries = await Promise.all(
    Object.entries(NARRATIONS).map(async ([key, name]) => [key, await loadBuffer(NARRATION_DIR, name)])
  );
  narrations = Object.fromEntries(entries);
}

// Picks a random library sound, trying others if one fails to decode.
async function loadRandomLibrarySound() {
  const pool = [...window.SOUND_LIBRARY];
  while (pool.length) {
    const name = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
    try {
      const buffer = await loadBuffer(LIBRARY_DIR, name);
      console.log('Library sound:', name, `(${buffer.duration.toFixed(1)}s)`);
      return { name, buffer };
    } catch (err) {
      console.warn('Skipping', name, err);
    }
  }
  throw new Error('No playable sounds found in SoundLibrary.');
}

// Picks up to `count` random reviewed donations. The server lists the folder,
// so the team only has to move files into Donations/approved/. Never fails the session:
// with no donations (or a problem loading them) the blend just leaves them out.
async function loadRandomDonatedSounds(count) {
  let names = [];
  try {
    const res = await fetch('/donated-sounds.json');
    if (res.ok) names = await res.json();
  } catch (err) {
    console.warn('Could not list donated sounds', err);
  }
  const picked = [];
  while (names.length && picked.length < count) {
    const name = names.splice(Math.floor(Math.random() * names.length), 1)[0];
    try {
      picked.push({ name, buffer: await loadBuffer(DONATED_DIR, name) });
    } catch (err) {
      console.warn('Skipping donated sound', name, err);
    }
  }
  console.log('Donated sounds for the blend:', picked.map((d) => d.name));
  return picked;
}

// Gain that brings a sound's loudest point to `target`, so quiet and loud
// donations sit at the same level. Boost is capped so near-silence isn't blown up.
function peakGain(buffer, target, maxBoost = 4) {
  let peak = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
  }
  return peak ? Math.min(target / peak, maxBoost) : 0;
}

function clipLength(buffer, max = CLIP_SECONDS) {
  return Math.min(buffer.duration, max);
}

// Plays a buffer from `start` for `duration` seconds into `destination`.
function playSource(buffer, destination, start, duration) {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(destination);
  source.start(start, 0, duration);
  return source;
}

// Gain node that fades in at `start` and out at `end` to avoid clicks.
function envelope(start, end, peak = 1, fade = 0.05, c = ctx) {
  fade = Math.min(fade, (end - start) / 2);
  const gain = c.createGain();
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(peak, start + fade);
  gain.gain.setValueAtTime(peak, end - fade);
  gain.gain.linearRampToValueAtTime(0, end);
  return gain;
}

// Synthetic room reverb: decaying stereo noise.
function makeReverbImpulse(seconds = 3.5, decay = 2.5) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
    }
  }
  return impulse;
}

function makeReverb(c = ctx) {
  const convolver = c.createConvolver();
  convolver.buffer = reverbImpulse;
  return convolver;
}

// Looping vinyl-style crackle: faint hiss plus sparse pops.
function makeCrackleBuffer(seconds = 3) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] += (Math.random() * 2 - 1) * 0.015;
    if (Math.random() < 0.0006) {
      const amp = (Math.random() * 2 - 1) * (0.3 + Math.random() * 0.7);
      for (let j = 0; j < 40 && i + j < length; j++) {
        data[i + j] += amp * Math.exp(-j / 6) * (Math.random() * 2 - 1);
      }
    }
  }
  return buffer;
}

function softClipCurve(amount = 25) {
  const n = 2048;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  return curve;
}

// ---------- Sounds ----------

async function playNarration(key, signal) {
  const buffer = narrations[key];
  const start = ctx.currentTime + 0.05;
  playSource(buffer, stepOut, start, buffer.duration);
  await wait(buffer.duration + 0.05, signal);
}

// Renders `seconds` of audio ahead of time instead of live. The heavy effects
// (reverb, distortion) are too much for a Raspberry Pi 3 to run in real time,
// which comes out as silence; rendered ahead of time, they never drop out.
async function renderOffline(seconds, build) {
  const began = performance.now();
  const c = new OfflineAudioContext(2, Math.ceil(seconds * ctx.sampleRate), ctx.sampleRate);
  build(c, c.destination);
  const rendered = await c.startRendering();
  console.log(`Rendered ${seconds.toFixed(1)}s of audio in ${((performance.now() - began) / 1000).toFixed(1)}s`);
  return rendered;
}

// Plays a pre-rendered sound in full.
async function playRendered(buffer, signal) {
  playSource(buffer, stepOut, ctx.currentTime + 0.05, buffer.duration);
  await wait(buffer.duration + 0.05, signal);
}

// Library sound made crackly and far away: band-limited, overdriven,
// drowned in reverb, with crackle laid on top.
function renderDistorted(buffer) {
  const duration = clipLength(buffer);
  const tail = 2.5;
  return renderOffline(duration + tail, (c, out) => {
    const start = 0;
    const end = start + duration;

    const master = new GainNode(c, { gain: 0.8 });
    master.connect(out);

    const highpass = new BiquadFilterNode(c, { type: 'highpass', frequency: 350 });
    const lowpass = new BiquadFilterNode(c, { type: 'lowpass', frequency: 1600, Q: 0.7 });
    const drive = new GainNode(c, { gain: 3 });
    const shaper = new WaveShaperNode(c, { curve: softClipCurve(), oversample: '4x' });
    const dry = new GainNode(c, { gain: 0.25 });
    const wet = new GainNode(c, { gain: 0.6 });
    const reverb = makeReverb(c);
    const env = envelope(start, end, 0.6, 0.5, c);

    env.connect(highpass);
    highpass.connect(lowpass);
    lowpass.connect(drive);
    drive.connect(shaper);
    shaper.connect(dry);
    shaper.connect(reverb);
    reverb.connect(wet);
    dry.connect(master);
    wet.connect(master);
    const source = new AudioBufferSourceNode(c, { buffer });
    source.connect(env);
    source.start(start, 0, duration);

    const crackle = new AudioBufferSourceNode(c, { buffer: makeCrackleBuffer(), loop: true });
    const crackleFilter = new BiquadFilterNode(c, { type: 'highpass', frequency: 800 });
    const crackleGain = envelope(start, end + tail, 0.5, 0.5, c);
    crackle.connect(crackleFilter);
    crackleFilter.connect(crackleGain);
    crackleGain.connect(master);
    crackle.start(start);
    crackle.stop(end + tail);
  });
}

// The full, unfiltered library sound. Long ones fade out at CLEAR_MAX_SECONDS.
async function playClear(buffer, signal) {
  const duration = clipLength(buffer, CLEAR_MAX_SECONDS);
  const cut = buffer.duration > CLEAR_MAX_SECONDS;
  const start = ctx.currentTime + 0.05;
  const env = envelope(start, start + duration, 1, cut ? 2 : 0.3);
  env.connect(stepOut);
  playSource(buffer, env, start, duration);
  await wait(duration + 0.1, signal);
}

// Library sound starts with a few past donations quietly underneath; the user's
// sound fades in over them, louder, then everything fades out together.
async function playBlend(library, recording, donated, signal) {
  const libDuration = clipLength(library);
  const userStart = Math.min(BLEND_USER_START, libDuration * 0.3);
  const userDuration = Math.min(recording.duration, CLIP_SECONDS + 5);
  const total = Math.max(libDuration, userStart + userDuration);
  const start = ctx.currentTime + 0.05;
  const end = start + total;

  const master = envelope(start, end, 1, 1.5);
  master.connect(stepOut);

  const libGain = envelope(start, start + libDuration, 0.8, 0.3);
  libGain.connect(master);
  playSource(library, libGain, start, libDuration);

  const userGain = ctx.createGain();
  userGain.gain.setValueAtTime(0, start + userStart);
  userGain.gain.linearRampToValueAtTime(1, start + userStart + BLEND_USER_FADE_IN);
  userGain.connect(master);
  playSource(recording, userGain, start + userStart, userDuration);

  for (const { buffer } of donated) {
    const length = Math.min(buffer.duration, total);
    const gain = envelope(start, start + length, peakGain(buffer, BLEND_DONATED_PEAK), Math.min(1, length / 4));
    gain.connect(master);
    playSource(buffer, gain, start, length);
  }

  await wait(total + 0.1, signal);
}

// The visitor hears their own recording back, clear, then it loses its detail,
// takes on some reverb and fades to silence. The volume fade is exponential
// (steady in decibels).
function renderDissolve(recording) {
  const total = DISSOLVE_CLEAR_SECONDS + DISSOLVE_SECONDS;
  const duration = Math.min(recording.duration, total);
  return renderOffline(total + 0.2, (c, out) => {
    const start = 0;
    const fadeStart = start + DISSOLVE_CLEAR_SECONDS;
    const end = fadeStart + DISSOLVE_SECONDS;
    const blur = fadeStart + DISSOLVE_SECONDS * 0.6; // by here the reverb is at its fullest

    const master = c.createGain();
    master.gain.setValueAtTime(0, start);
    master.gain.linearRampToValueAtTime(1, start + 0.05);
    master.gain.setValueAtTime(1, fadeStart);
    master.gain.exponentialRampToValueAtTime(0.001, end);
    master.gain.linearRampToValueAtTime(0, end + 0.1);
    master.connect(out);

    const lowpass = new BiquadFilterNode(c, { type: 'lowpass', frequency: 20000 });
    lowpass.frequency.setValueAtTime(20000, fadeStart);
    lowpass.frequency.exponentialRampToValueAtTime(200, end);

    const dry = c.createGain();
    dry.gain.setValueAtTime(1, fadeStart);
    dry.gain.linearRampToValueAtTime(1 - DISSOLVE_REVERB, blur);

    const wet = c.createGain();
    wet.gain.setValueAtTime(0, fadeStart);
    wet.gain.linearRampToValueAtTime(DISSOLVE_REVERB, blur);

    const reverb = makeReverb(c);
    lowpass.connect(dry);
    lowpass.connect(reverb);
    reverb.connect(wet);
    dry.connect(master);
    wet.connect(master);
    const source = new AudioBufferSourceNode(c, { buffer: recording });
    source.connect(lowpass);
    source.start(start, 0, duration);
  });
}

// Short sine beep, like a voicemail tone.
async function playTone(signal, frequency = 1000, seconds = 0.5) {
  const start = ctx.currentTime + 0.05;
  const env = envelope(start, start + seconds, 0.3, 0.02);
  env.connect(stepOut);
  const osc = new OscillatorNode(ctx, { frequency });
  osc.connect(env);
  osc.start(start);
  osc.stop(start + seconds);
  await wait(seconds + 0.05, signal);
}

// [BEEP 1] ... [BEEP 2], as the script cues before the fragment and before recording.
async function playTwoBeeps(signal) {
  await playTone(signal);
  await wait(0.4, signal);
  await playTone(signal);
  await wait(0.3, signal);
}

// ---------- Lights ----------
// Stand-ins for the booth's lights, shown on screen for now.
// On the Pi these become GPIO calls.

function setButtonLights(mode) {          // 'off' | 'pulse'
  document.body.classList.toggle('buttons-pulse', mode === 'pulse');
}

function setBoothLights(mode) {           // 'on' | 'dim'
  document.body.classList.toggle('booth-dim', mode === 'dim');
}

// ---------- Interactions ----------

function openMicrophone() {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
}

// Tone, then records for RECORD_SECONDS. Resolves with the decoded recording
// (never played back here), or null if the step is aborted.
async function recordUser(signal) {
  // Open the mic before the tone, so recording begins the moment the tone ends.
  const stream = await openMicrophone().catch(() => {
    throw new Error('Microphone is not available.');
  });
  const stopMic = () => stream.getTracks().forEach((t) => t.stop());
  if (signal.aborted) return stopMic(), null;

  await playTwoBeeps(signal);
  if (signal.aborted) return stopMic(), null;

  const chunks = [];
  const recorder = new MediaRecorder(stream);
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  recorder.start();

  showPanel('record-panel');
  setStatus('');
  const timer = $('record-timer');
  const began = Date.now();
  const tick = setInterval(() => {
    timer.textContent = Math.max(0, Math.ceil(RECORD_SECONDS - (Date.now() - began) / 1000));
  }, 100);
  timer.textContent = RECORD_SECONDS;

  await wait(RECORD_SECONDS, signal);
  clearInterval(tick);
  recorder.stop();
  await stopped;
  stopMic();
  showPanel(null);
  if (signal.aborted) return null;

  await playTone(signal, 600, 0.25);
  try {
    const blob = new Blob(chunks, { type: recorder.mimeType });
    return await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch (err) {
    throw new Error('Could not read the recording.');
  }
}

// Resolves 'donate' or 'delete', or null if aborted or nobody chooses in time.
function askChoice(signal) {
  return new Promise((resolve) => {
    const finish = (value) => {
      clearTimeout(timeout);
      clearTimeout(lightsCue);
      setButtonLights('off');
      pendingChoice = null;
      showPanel(null);
      resolve(value);
    };
    const timeout = setTimeout(() => {
      console.log(`No choice after ${CHOICE_TIMEOUT_SECONDS}s: deleting.`);
      finish(null);
    }, CHOICE_TIMEOUT_SECONDS * 1000);
    const lightsCue = setTimeout(() => setButtonLights('pulse'), LIGHTS_CUE_SECONDS * 1000);
    pendingChoice = finish;
    showPanel('choice-panel');
    setStatus('');
    signal.addEventListener('abort', () => finish(null), { once: true });
  });
}

// ---------- Saving donations ----------

// 16-bit mono WAV, which every audio tool can open.
function encodeWav(buffer) {
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) mono[i] += data[i] / buffer.numberOfChannels;
  }
  const view = new DataView(new ArrayBuffer(44 + length * 2));
  const text = (offset, str) => [...str].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);                       // PCM
  view.setUint16(22, 1, true);                       // mono
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * 2, true);   // byte rate
  view.setUint16(32, 2, true);                       // block align
  view.setUint16(34, 16, true);                      // bits per sample
  text(36, 'data');
  view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    const x = Math.max(-1, Math.min(1, mono[i]));
    view.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([view], { type: 'audio/wav' });
}

// Sends the recording to server.py, which files it in Donations/to-review/.
async function saveDonation() {
  const res = await fetch('/donate', {
    method: 'POST',
    headers: { 'Content-Type': 'audio/wav' },
    body: encodeWav(recording),
  });
  if (!res.ok) throw new Error(`server answered ${res.status}`);
  console.log('Donation saved:', (await res.json()).saved);
}

// ---------- Flow ----------

// Each step plays one thing (plus the pause after it). The arrows jump between these.
// Steps 7-10 depend on the choice: Path A (Donate) or Path B (Delete).
const narrate = (key) => async (s) => { await playNarration(key, s); await wait(GAP_SECONDS, s); };
const byChoice = (donate, del) => (choice === 'donate' ? donate : del);

const STEPS = [
  { label: 'Scene 1: The Arrival', run: narrate('arrival') },
  { label: 'Beeps + distorted fragment', run: async (s) => {
    const fragment = await distorted; // rendered during Scene 1; usually ready by now
    if (s.aborted) return;
    await playTwoBeeps(s);
    await playRendered(fragment, s);
    await wait(GAP_SECONDS, s);
  } },
  { label: 'Scene 2: The Invitation', run: narrate('invitation') },
  { label: 'Beeps + record', run: async (s) => {
    const fresh = await recordUser(s);
    if (fresh) {
      recording = fresh;
      dissolved = renderDissolve(fresh); // ready in case they choose Delete
      dissolved.catch(() => {});         // a failure surfaces when the step awaits it
    }
    setStatus('Listen.');
    await wait(GAP_SECONDS, s);
  } },
  { label: 'Scene 3: The Crossroads', run: (s) => playNarration('crossroads', s) },
  { label: 'Donate / Delete', run: async (s) => {
    choice = (await askChoice(s)) ?? 'delete';
    if (s.aborted) return;
    setStatus('Listen.');
    if (choice === 'donate') dissolved = null; // not needed
    if (choice === 'donate' && recording) {
      await saveDonation().catch((err) => {
        console.error(err);
        setStatus(`Could not save the donation (${err.message}). Is server.py running?`);
      });
    }
  } },
  { label: () => byChoice('Scene 4A-I: Clarity', 'Scene 4B(1): The Fade'),
    run: (s) => narrate(byChoice('clarity', 'fade'))(s) },
  { label: () => byChoice('Clear sound', 'Dissolving sound'), run: async (s) => {
    if (choice === 'donate') {
      await playClear(library.buffer, s);
    } else if (recording) {
      const bow = await (dissolved ?? renderDissolve(recording));
      if (s.aborted) return;
      await playRendered(bow, s);
      recording = null; // purge: the recording is gone for good
      dissolved = null;
    }
    await wait(GAP_SECONDS, s);
  } },
  { label: () => byChoice('Scene 4A-II: The Tapestry', 'Scene 4B(2)'),
    run: (s) => narrate(byChoice('tapestry', 'airClear'))(s) },
  { label: () => byChoice('Blended sound', 'Clear sound'), run: async (s) => {
    if (choice === 'delete') {
      await playClear(library.buffer, s);
    } else if (recording) {
      await playBlend(library.buffer, recording, donated, s);
    } else {
      setStatus('No recording yet. Go back to the record step.');
    }
    await wait(GAP_SECONDS, s);
  } },
  { label: 'Scene 5: The Unified Outro', dim: true, run: (s) => playNarration('outro', s) },
  { label: 'Thank you', dim: true, run: async (s) => {
    setStatus('');
    showPanel('thanks-panel');
    await wait(THANKS_SECONDS, s);
  } },
];

function updateStepNav() {
  const step = STEPS[stepIndex];
  const label = typeof step.label === 'function' ? step.label() : step.label;
  $('step-label').textContent = `${stepIndex + 1}/${STEPS.length} · ${label}`;
  $('prev-btn').disabled = stepIndex === 0;
  $('next-btn').disabled = stepIndex === STEPS.length - 1;
}

// Stops whatever the current step is doing and silences its audio.
function abortCurrentStep() {
  if (!stepController) return;
  stepController.abort();
  stepController = null;
  const out = stepOut;
  out.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
  setTimeout(() => out.disconnect(), 200);
}

async function runFrom(index) {
  abortCurrentStep();
  stepIndex = index;
  while (stepIndex < STEPS.length) {
    const controller = new AbortController();
    stepController = controller;
    stepOut = new GainNode(ctx);
    stepOut.connect(ctx.destination);
    showPanel(null);
    setStatus('Listen.');
    setBoothLights(STEPS[stepIndex].dim ? 'dim' : 'on');
    updateStepNav();

    await STEPS[stepIndex].run(controller.signal);
    if (controller.signal.aborted) return; // a newer runFrom or a stop took over
    stepIndex++;
  }
  stepController = null;
  // Session over: forget everything and wait for the next visitor's Start.
  running = false;
  resetSession();
  updateSessionState();
  showIdle('Press Start to begin.');
}

// Throws away the recording and choice.
function resetSession() {
  recording = null;
  distorted = null;
  dissolved = null;
  choice = 'delete';
  library = null;
  donated = [];
}

function showIdle(message) {
  setBoothLights('on');
  setButtonLights('off');
  $('step-nav').hidden = true;
  showPanel('start-panel');
  setStatus(message);
}

function updateSessionState() {
  $('session-state').textContent = `Session: ${running ? 'running' : 'idle'}`;
  $('start-btn').textContent = running ? 'Stop' : 'Start';
}

let audioReady = null;
function prepareAudio() {
  // The first Start is a key press or click, which lets the browser start audio.
  audioReady ??= (async () => {
    ctx = new AudioContext();
    reverbImpulse = makeReverbImpulse();
    await loadNarrations();
  })();
  audioReady.catch(() => { audioReady = null; }); // let the next Start retry
  return audioReady.then(async () => {
    // Browsers only start audio after a click or key press, and a game-controller
    // button doesn't count. Chromium started with --autoplay-policy=no-user-gesture-required
    // skips that rule (see README). Don't wait forever if audio is blocked.
    await Promise.race([ctx.resume(), wait(1)]);
    if (ctx.state !== 'running') {
      throw new Error('Audio is blocked by the browser. Click the page once, or start Chromium with --autoplay-policy=no-user-gesture-required.');
    }
  });
}

async function startSession() {
  running = true;
  const id = ++sessionId;
  updateSessionState();
  showPanel(null);
  setStatus('Loading…');
  await prepareAudio();
  resetSession();
  const [lib, past] = await Promise.all([
    loadRandomLibrarySound(),
    loadRandomDonatedSounds(BLEND_DONATED_COUNT),
  ]);
  if (id !== sessionId) return; // stopped while loading
  library = lib;
  donated = past;
  distorted = renderDistorted(lib.buffer);
  distorted.catch(() => {}); // a failure surfaces when the step awaits it
  $('step-nav').hidden = false;
  await runFrom(0);
}

// Stopping at any point ends the session and deletes any recording.
function stopSession() {
  running = false;
  sessionId++;
  pendingChoice = null;
  if (ctx) abortCurrentStep();
  resetSession();
  updateSessionState();
  showIdle('Press Start to begin.');
}

function toggleSession() {
  if (running) stopSession();
  else startSession().catch(handleError);
}

function choose(value) {
  pendingChoice?.(value);
}

function skip(delta) {
  if (!library || !running) return;
  const next = stepIndex + delta;
  if (next < 0 || next >= STEPS.length) return;
  pendingChoice = null;
  runFrom(next).catch(handleError);
}

function handleError(err) {
  console.error(err);
  showPanel(null);
  stopSession(); // throw away anything half-done, so the next Start begins fresh
  setStatus(`Something went wrong: ${err.message} Press Start to try again.`);
}

// ---------- Controls ----------
// Keyboard keys stand in for the physical buttons while testing.

document.addEventListener('keydown', (e) => {
  if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  switch (e.key) {
    case ' ': toggleSession(); break;
    case 'd': case 'D': choose('donate'); break;
    case 'x': case 'X': choose('delete'); break;
    case 'ArrowLeft': skip(-1); break;
    case 'ArrowRight': skip(1); break;
    default: return;
  }
  e.preventDefault();
});

// USB joystick encoder (e.g. EG Starts): read as a game controller. Chromium only
// reports buttons by polling, so check every 20 ms and act when one goes down.
const padPressed = {};
let padSeen = false;

function onPadButton(index) {
  $('pad-state').textContent = `Controller: ${padName()} · last button pressed: ${index}`;
  if (index === GAMEPAD_BUTTONS.start) toggleSession();
  else if (index === GAMEPAD_BUTTONS.donate) choose('donate');
  else if (index === GAMEPAD_BUTTONS.delete) choose('delete');
}

function padName() {
  const pad = [...navigator.getGamepads()].find(Boolean);
  return pad ? pad.id.replace(/\s*\(.*\)\s*$/, '') : 'none';
}

function pollGamepads() {
  for (const pad of navigator.getGamepads()) {
    if (!pad) continue;
    if (!padSeen) {
      padSeen = true;
      $('pad-state').textContent = `Controller: ${padName()} · press a button to see its number`;
    }
    const before = padPressed[pad.index] ?? [];
    const now = pad.buttons.map((b) => b.pressed);
    now.forEach((down, i) => { if (down && !before[i]) onPadButton(i); });
    padPressed[pad.index] = now;
  }
}

if (navigator.getGamepads) setInterval(pollGamepads, 20);
window.addEventListener('gamepaddisconnected', () => {
  padSeen = false;
  $('pad-state').textContent = 'Controller: none (press a button after plugging it in)';
});

$('start-btn').onclick = (e) => { e.currentTarget.blur(); toggleSession(); };
$('donate-btn').onclick = () => choose('donate');
$('delete-btn').onclick = () => choose('delete');
$('prev-btn').onclick = () => skip(-1);
$('next-btn').onclick = () => skip(1);

if (location.protocol === 'file:') {
  setStatus('Open this through server.py: run "python3 server.py", then go to http://localhost:8000');
} else {
  showIdle('Press Start to begin.');
}
