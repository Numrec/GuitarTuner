'use strict';

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */
const A4 = 440;
const MIN_FREQ = 27;          // just under A0
const MAX_FREQ = 2150;        // just over C7
const GATE_OPEN = 0.006;      // RMS needed to start reading
const GATE_CLOSE = 0.003;     // RMS below which a ringing note is dropped
const YIN_THRESHOLD = 0.12;
const MIN_CLARITY = 0.80;     // reject noisy, unpitched frames
const IN_TUNE_CENTS = 3;
const ANALYSIS_MS = 45;       // about 22 readings per second
const HOLD_MS = 1500;         // keep the last note on screen after it fades
const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

// Strings from lowest to highest, as MIDI numbers (E2 = 40, A4 = 69).
// Add your own line here to create a custom tuning.
const TUNINGS = [
  { id: 'standard', label: 'Standard (E A D G B E)', strings: [40, 45, 50, 55, 59, 64] },
  { id: 'drop-d',   label: 'Drop D (D A D G B E)', strings: [38, 45, 50, 55, 59, 64] },
  { id: 'half',     label: 'Half step down (E♭)', strings: [39, 44, 49, 54, 58, 63], flats: true },
  { id: 'whole',    label: 'Whole step down (D)', strings: [38, 43, 48, 53, 57, 62] },
  { id: 'drop-c',   label: 'Drop C (C G C F A D)', strings: [36, 43, 48, 53, 57, 62] },
  { id: 'dadgad',   label: 'DADGAD', strings: [38, 45, 50, 55, 57, 62] },
  { id: 'open-g',   label: 'Open G (D G D G B D)', strings: [38, 43, 50, 55, 59, 62] },
  { id: 'open-d',   label: 'Open D (D A D F♯ A D)', strings: [38, 45, 50, 54, 57, 62] },
];
const FLAT_NAMES = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];

/* ------------------------------------------------------------------ */
/* Pure functions                                                      */
/* ------------------------------------------------------------------ */
function rmsOf(buffer) {
  let mean = 0;
  for (let i = 0; i < buffer.length; i++) mean += buffer[i];
  mean /= buffer.length;
  let sum = 0;
  for (let i = 0; i < buffer.length; i++) {
    const v = buffer[i] - mean;
    sum += v * v;
  }
  return Math.sqrt(sum / buffer.length);
}

/**
 * YIN pitch detection (de Cheveigné & Kawahara, 2002).
 * Returns { freq, clarity } or null.
 */
function detectPitch(buffer, sampleRate, scratch) {
  const tauMax = Math.min(Math.ceil(sampleRate / MIN_FREQ), buffer.length >> 1);
  const tauMin = Math.max(2, Math.floor(sampleRate / MAX_FREQ));
  const size = Math.min(buffer.length - tauMax, 2048 * Math.max(1, Math.round(sampleRate / 48000)));
  const d = scratch && scratch.length > tauMax ? scratch : new Float32Array(tauMax + 1);

  let runningSum = 0;
  let found = -1;
  let best = -1;
  d[0] = 1;

  // Computed lag by lag so we can stop at the first good dip.
  for (let tau = 1; tau <= tauMax; tau++) {
    let diff = 0;
    for (let i = 0; i < size; i++) {
      const delta = buffer[i] - buffer[i + tau];
      diff += delta * delta;
    }
    runningSum += diff;
    d[tau] = runningSum > 0 ? (diff * tau) / runningSum : 1;

    if (tau <= tauMin) continue;
    if (found === -1) {
      if (d[tau] < YIN_THRESHOLD) found = tau;
      else if (best === -1 || d[tau] < d[best]) best = tau;
    } else if (d[tau] < d[found]) {
      found = tau;              // still walking down into the dip
    } else {
      break;                    // passed the bottom
    }
  }

  const tau = found !== -1 ? found : best;
  if (tau === -1) return null;
  const clarity = 1 - d[tau];
  if (clarity < MIN_CLARITY) return null;

  // Parabolic interpolation for sub-sample accuracy.
  let exact = tau;
  if (tau > 1 && tau < tauMax) {
    const a = d[tau - 1], b = d[tau], c = d[tau + 1];
    const curve = a - 2 * b + c;
    if (c !== undefined && curve > 0) exact = tau + (a - c) / (2 * curve);
  }

  const freq = sampleRate / exact;
  return freq >= MIN_FREQ && freq <= MAX_FREQ ? { freq, clarity } : null;
}

const freqToMidi = (freq) => 69 + 12 * Math.log2(freq / A4);
const midiToFreq = (midi) => A4 * Math.pow(2, (midi - 69) / 12);

function noteInfo(midiNote, flats) {
  return {
    name: (flats ? FLAT_NAMES : NOTE_NAMES)[((midiNote % 12) + 12) % 12],
    octave: Math.floor(midiNote / 12) - 1,
  };
}

/**
 * Median filter plus adaptive low-pass, working in semitones.
 * A jump to a new pitch must repeat once before it is accepted,
 * which hides one-frame octave errors.
 */
function createSmoother() {
  let history = [];
  let value = null;
  let pending = null;
  let note = null;

  return {
    reset() { history = []; value = pending = note = null; },
    push(midi) {
      if (value !== null && Math.abs(midi - value) > 0.6) {
        if (pending === null || Math.abs(midi - pending) > 0.6) {
          pending = midi;
          return null;
        }
        history = [];
        value = note = null;
      }
      pending = null;
      history.push(midi);
      if (history.length > 5) history.shift();
      const median = [...history].sort((x, y) => x - y)[history.length >> 1];
      if (value === null) value = median;
      else {
        const alpha = Math.abs(median - value) > 0.1 ? 0.55 : 0.25;
        value += alpha * (median - value);
      }
      // A little hysteresis stops the name flickering halfway between notes.
      if (note === null || Math.abs(value - note) > 0.53) note = Math.round(value);
      const cents = Math.max(-50, Math.min(50, (value - note) * 100));
      return { note, cents, freq: midiToFreq(value) };
    },
  };
}

/* ------------------------------------------------------------------ */
/* App                                                                 */
/* ------------------------------------------------------------------ */
function initApp() {
  const $ = (id) => document.getElementById(id);
  const app = $('app');
  const ui = {
    status: $('status'), name: $('noteName'), octave: $('noteOctave'),
    cents: $('cents'), freq: $('freq'), needle: $('needle'),
    start: $('startButton'), error: $('error'), errorText: $('errorText'),
  };
  const stringButtons = [...document.querySelectorAll('.string')];
  const smoother = createSmoother();

  let audioCtx = null;
  let stream = null;
  let source = null;
  let highpass = null;
  let analyser = null;
  let samples = null;
  let scratch = null;
  let running = false;
  let starting = false;
  let frameId = 0;
  let lastAnalysis = 0;
  let lastHeard = 0;
  let gateOpen = false;
  let wakeLock = null;
  let wakeLockPending = false;
  let tone = null;
  let muteUntil = 0;           // ignore the mic while our own tone is audible

  let tuning = TUNINGS[0];
  const tuningSelect = $('tuning');
  TUNINGS.forEach((t) => tuningSelect.add(new Option(t.label, t.id)));

  function applyTuning(id) {
    stopTone();
    tuning = TUNINGS.find((t) => t.id === id) || TUNINGS[0];
    tuningSelect.value = tuning.id;
    stringButtons.forEach((button, i) => {
      const midi = tuning.strings[i];
      const { name, octave } = noteInfo(midi, tuning.flats);
      const small = document.createElement('small');
      small.textContent = octave;
      button.replaceChildren(name, small);
      button.dataset.midi = midi;
      button.dataset.note = name + octave;
      button.classList.remove('match');
    });
    try { localStorage.setItem('tuning', tuning.id); } catch (_) { /* private mode */ }
  }

  let savedTuning = null;
  try { savedTuning = localStorage.getItem('tuning'); } catch (_) { /* private mode */ }
  applyTuning(savedTuning);
  tuningSelect.addEventListener('change', () => applyTuning(tuningSelect.value));

  drawGauge();

  /* ---------- Audio context (iOS rules) ---------- */

  // Must be called synchronously from a tap handler.
  function unlockAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx || audioCtx.state === 'closed') audioCtx = new Ctx({ latencyHint: 'interactive' });
    // iOS reports "suspended" or "interrupted"
    if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  // Safari 16.4+: "playback" lets reference tones sound with the mute switch on.
  function setAudioSession(type) {
    try { if (navigator.audioSession) navigator.audioSession.type = type; } catch (_) { /* ignore */ }
  }

  /* ---------- Microphone ---------- */

  async function start() {
    if (running || starting) return;
    hideError();

    if (!window.isSecureContext) {
      return showError('The microphone only works over HTTPS. Open the GitHub Pages address that starts with https://.');
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return showError('This browser can’t access the microphone. Open the page directly in Safari (iPhone) or Chrome (Android), not inside another app.');
    }

    stopTone();
    setAudioSession('play-and-record');
    const ctx = unlockAudio();
    if (!ctx) return showError('This browser does not support Web Audio.');

    starting = true;
    ui.start.disabled = true;
    ui.status.textContent = 'Waiting for microphone permission…';

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          autoGainControl: false,
          noiseSuppression: false,
          channelCount: 1,
        },
        video: false,
      });
      if (ctx.state !== 'running') await Promise.race([ctx.resume(), delay(500)]);

      source = ctx.createMediaStreamSource(stream);
      highpass = ctx.createBiquadFilter();   // removes handling rumble and DC
      highpass.type = 'highpass';
      highpass.frequency.value = 22;
      analyser = ctx.createAnalyser();
      // Same time window (about 85 ms or more) at any sample rate.
      analyser.fftSize = ctx.sampleRate > 50000 ? 8192 : 4096;
      source.connect(highpass).connect(analyser);  // never routed to the speaker
      samples = new Float32Array(analyser.fftSize);
      scratch = new Float32Array((analyser.fftSize >> 1) + 1);

      stream.getAudioTracks()[0].addEventListener('ended', () => {
        stop();
        showError('The microphone was disconnected. Tap Start Tuner to try again.');
      });

      running = true;
      gateOpen = false;
      smoother.reset();
      ui.start.textContent = 'Stop Tuner';
      ui.start.classList.add('running');
      ui.status.textContent = 'Listening… pluck a string';
      requestWakeLock();
      frameId = requestAnimationFrame(tick);
    } catch (err) {
      stop();
      showError(describeMicError(err));
    } finally {
      starting = false;
      ui.start.disabled = false;
    }
  }

  function stop() {
    running = false;
    cancelAnimationFrame(frameId);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (source) source.disconnect();
    if (highpass) highpass.disconnect();
    stream = source = highpass = analyser = null;
    releaseWakeLock();
    setAudioSession('playback');
    ui.start.textContent = 'Start Tuner';
    ui.start.classList.remove('running');
    clearReadout();
    ui.status.textContent = 'Tap Start Tuner, then pluck a string';
  }

  function describeMicError(err) {
    switch (err && err.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Microphone access was denied. On iPhone: Settings → Apps → Safari → Microphone (or the “aA” / page menu → Website Settings). On Android: tap the icon beside the address → Permissions → Microphone. Then reload.';
      case 'NotFoundError':
        return 'No microphone was found on this device.';
      case 'NotReadableError':
      case 'AbortError':
        return 'The microphone is busy or unavailable. Close other apps using it (calls, recorders) and try again.';
      default:
        return 'Could not start the microphone' + (err && err.message ? ': ' + err.message : '.');
    }
  }

  /* ---------- Analysis loop ---------- */

  function tick(now) {
    if (!running) return;
    frameId = requestAnimationFrame(tick);
    if (now - lastAnalysis < ANALYSIS_MS || now < muteUntil) return;
    lastAnalysis = now;

    analyser.getFloatTimeDomainData(samples);
    const level = rmsOf(samples);
    gateOpen = level > (gateOpen ? GATE_CLOSE : GATE_OPEN);

    const pitch = gateOpen ? detectPitch(samples, audioCtx.sampleRate, scratch) : null;
    if (pitch) {
      const reading = smoother.push(freqToMidi(pitch.freq));
      if (reading) {
        lastHeard = now;
        render(reading);
      }
    } else if (app.dataset.state !== 'idle') {
      if (now - lastHeard > HOLD_MS) {
        smoother.reset();
        clearReadout();
        ui.status.textContent = 'Listening… pluck a string';
      } else if (now - lastHeard > 250) {
        app.dataset.state = 'held';
      }
    }
  }

  /* ---------- Display ---------- */

  function render({ note, cents, freq }) {
    const { name, octave } = noteInfo(note, tuning.flats);
    const rounded = Math.round(cents) || 0;     // turns -0 into 0
    const inTune = Math.abs(rounded) <= IN_TUNE_CENTS;
    const word = inTune ? 'In Tune' : rounded < 0 ? 'Flat' : 'Sharp';

    app.dataset.state = 'live';
    app.classList.toggle('in-tune', inTune);
    setText(ui.name, name);
    setText(ui.octave, String(octave));
    setText(ui.cents, `${rounded > 0 ? '+' : ''}${rounded}¢ ${word}`);
    setText(ui.freq, freq.toFixed(1));
    setText(ui.status, inTune ? '✓ In tune' : rounded < 0 ? 'Tune up ↑' : 'Tune down ↓');
    ui.needle.style.transform = `rotate(${(cents * 0.9).toFixed(2)}deg)`;   // ±50¢ = ±45°
    stringButtons.forEach((b) => b.classList.toggle('match', Number(b.dataset.midi) === note));
  }

  function clearReadout() {
    app.dataset.state = 'idle';
    app.classList.remove('in-tune');
    ui.name.textContent = '–';
    ui.octave.textContent = '';
    ui.cents.textContent = '--¢';
    ui.freq.textContent = '---.-';
    ui.needle.style.transform = 'rotate(0deg)';
    stringButtons.forEach((b) => b.classList.remove('match'));
  }

  function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
  }

  function drawGauge() {
    const NS = 'http://www.w3.org/2000/svg';
    const point = (cents, r) => {
      const a = (cents * 0.9 * Math.PI) / 180;
      return [160 + r * Math.sin(a), 160 - r * Math.cos(a)];
    };
    for (let c = -50; c <= 50; c += 5) {
      const major = c % 25 === 0;
      const [x1, y1] = point(c, major ? 122 : 132);
      const [x2, y2] = point(c, 144);
      const line = document.createElementNS(NS, 'line');
      Object.entries({ x1, y1, x2, y2 }).forEach(([k, v]) => line.setAttribute(k, v.toFixed(2)));
      line.setAttribute('class', major ? 'tick major' : 'tick');
      $('ticks').appendChild(line);
    }
    const [ax, ay] = point(-IN_TUNE_CENTS, 152);
    const [bx, by] = point(IN_TUNE_CENTS, 152);
    $('zone').setAttribute('d', `M${ax} ${ay} A152 152 0 0 1 ${bx} ${by}`);
  }

  /* ---------- Reference tones ---------- */

  function playTone(button) {
    const wasPlaying = tone && tone.button === button;
    stopTone();
    if (wasPlaying) return;

    if (!running) setAudioSession('playback');
    const ctx = unlockAudio();
    if (!ctx) return showError('This browser does not support Web Audio.');

    // Phone speakers barely reproduce 82 Hz, so add harmonics the ear can
    // use to hear the correct pitch.
    const harmonics = [0, 1, 0.8, 0.6, 0.4, 0.25, 0.15, 0.1];
    const wave = ctx.createPeriodicWave(new Float32Array(harmonics.length), new Float32Array(harmonics));
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const t = ctx.currentTime;
    const length = 4;

    osc.setPeriodicWave(wave);
    osc.frequency.value = midiToFreq(Number(button.dataset.midi));
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.6, t + 0.03);
    gain.gain.setValueAtTime(0.6, t + length - 1);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + length);

    const current = { osc, gain, button };
    tone = current;
    button.setAttribute('aria-pressed', 'true');
    muteUntil = Infinity;
    smoother.reset();
    clearReadout();
    ui.status.textContent = `Playing ${button.dataset.note} · tap again to stop`;
    osc.onended = () => { if (tone === current) finishTone(); };
  }

  function stopTone() {
    if (!tone) return;
    const { osc, gain } = tone;
    const t = audioCtx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setTargetAtTime(0.0001, t, 0.015);
    osc.stop(t + 0.08);
    finishTone();
  }

  function finishTone() {
    tone.button.setAttribute('aria-pressed', 'false');
    tone = null;
    muteUntil = performance.now() + 250;   // let the speaker and buffer drain
    ui.status.textContent = running ? 'Listening… pluck a string' : 'Tap Start Tuner, then pluck a string';
  }

  /* ---------- Screen Wake Lock ---------- */

  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || wakeLock || wakeLockPending) return;
    wakeLockPending = true;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (!running) {
        await lock.release();
      } else {
        wakeLock = lock;
        lock.addEventListener('release', () => { if (wakeLock === lock) wakeLock = null; });
      }
    } catch (_) {
      // Low battery mode or unsupported: tuning still works.
    } finally {
      wakeLockPending = false;
    }
  }

  function releaseWakeLock() {
    if (wakeLock) wakeLock.release().catch(() => {});
    wakeLock = null;
  }

  /* ---------- Errors and events ---------- */

  function showError(message) {
    ui.errorText.textContent = message;
    ui.error.hidden = false;
  }
  function hideError() { ui.error.hidden = true; }

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  ui.start.addEventListener('click', () => (running ? stop() : start()));
  stringButtons.forEach((b) => b.addEventListener('click', () => playTone(b)));
  $('errorClose').addEventListener('click', hideError);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopTone();
    } else if (running) {
      if (audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
      requestWakeLock();               // the browser drops it in the background
    }
  });

  // If iOS interrupted audio (call, Siri), any tap brings it back.
  document.addEventListener('pointerup', () => {
    if (running && audioCtx.state !== 'running') audioCtx.resume().catch(() => {});
    if (running) requestWakeLock();
  });
}

if (typeof document !== 'undefined') {
  initApp();
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch((err) => console.warn('Offline mode unavailable:', err));
    });
  }
}

// Lets the math be tested with Node; ignored by browsers.
if (typeof module !== 'undefined') {
  module.exports = { detectPitch, rmsOf, freqToMidi, midiToFreq, noteInfo, createSmoother };
}
