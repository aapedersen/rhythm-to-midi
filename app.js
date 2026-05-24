const recordButton = document.querySelector("#recordButton");
const recordLabel = document.querySelector("#recordLabel");
const playButton = document.querySelector("#playButton");
const playLabel = document.querySelector("#playLabel");
const downloadButton = document.querySelector("#downloadButton");
const clearButton = document.querySelector("#clearButton");
const statusText = document.querySelector("#statusText");
const timerText = document.querySelector("#timerText");
const levelBar = document.querySelector("#levelBar");
const waveCanvas = document.querySelector("#waveCanvas");
const tempoInput = document.querySelector("#tempoInput");
const sensitivityInput = document.querySelector("#sensitivityInput");
const noteLengthInput = document.querySelector("#noteLengthInput");
const volumeInput = document.querySelector("#volumeInput");
const volumeValue = document.querySelector("#volumeValue");
const pitchToggle = document.querySelector("#pitchToggle");
const notesList = document.querySelector("#notesList");
const noteCount = document.querySelector("#noteCount");

const canvasContext = waveCanvas.getContext("2d");
let audioContext;
let stream;
let sourceNode;
let processorNode;
let isRecording = false;
let startedAt = 0;
let timerId = 0;
let sampleRate = 44100;
let recordedSamples = [];
let detectedNotes = [];
let playbackContext;
let playbackStopTimer = 0;
let playbackTimelineTimer = 0;
let playbackTimelineStartedAt = 0;
let scheduledPlaybackVoices = [];
let isPlaying = false;
let playbackRunId = 0;
let playbackMasterGain;
let playbackCompressor;

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

recordButton.addEventListener("click", () => {
  if (isRecording) {
    stopRecording();
    return;
  }

  startRecording().catch((error) => {
    statusText.textContent = "Microphone access failed. Check browser permissions.";
    console.error(error);
  });
});

playButton.addEventListener("click", () => {
  playPianoPreview().catch((error) => {
    statusText.textContent = "Playback failed. Try clicking Play again.";
    console.error(error);
  });
});
downloadButton.addEventListener("click", downloadMidi);
clearButton.addEventListener("click", clearRecording);
notesList.addEventListener("input", handleNoteEdit);
notesList.addEventListener("change", handleNoteEdit);
notesList.addEventListener("click", handleNoteDelete);
volumeInput.addEventListener("input", updateVolumeBoost);

async function startRecording() {
  stopPianoPreview({ closeContext: true });
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    }
  });

  audioContext = new AudioContext();
  sampleRate = audioContext.sampleRate;
  sourceNode = audioContext.createMediaStreamSource(stream);
  processorNode = audioContext.createScriptProcessor(2048, 1, 1);
  recordedSamples = [];
  detectedNotes = [];

  processorNode.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    recordedSamples.push(new Float32Array(input));
    drawLiveWave(input);
    updateLevel(input);
  };

  sourceNode.connect(processorNode);
  processorNode.connect(audioContext.destination);

  isRecording = true;
  startedAt = performance.now();
  recordButton.classList.add("is-recording");
  recordLabel.textContent = "Stop recording";
  playButton.disabled = true;
  downloadButton.disabled = true;
  clearButton.disabled = true;
  statusText.textContent = "Recording...";
  notesList.innerHTML = '<p class="empty-state">Listening for notes...</p>';
  updateTimer();
  timerId = window.setInterval(updateTimer, 100);
}

function stopRecording() {
  isRecording = false;
  window.clearInterval(timerId);

  if (processorNode) {
    processorNode.disconnect();
    processorNode.onaudioprocess = null;
  }
  if (sourceNode) sourceNode.disconnect();
  if (stream) stream.getTracks().forEach((track) => track.stop());
  if (audioContext) audioContext.close();

  recordButton.classList.remove("is-recording");
  recordLabel.textContent = "Start recording";
  levelBar.style.width = "0%";

  const samples = flattenSamples(recordedSamples);
  drawFullWave(samples);
  detectedNotes = analyzeSamples(samples);
  renderNotes();

  downloadButton.disabled = detectedNotes.length === 0;
  playButton.disabled = detectedNotes.length === 0;
  clearButton.disabled = samples.length === 0;
  statusText.textContent = detectedNotes.length
    ? "MIDI notes detected. Play the piano preview or download the file."
    : "No clear notes detected. Try a louder recording or higher sensitivity.";
}

function clearRecording() {
  stopPianoPreview({ closeContext: true });
  recordedSamples = [];
  detectedNotes = [];
  timerText.textContent = "00:00.0";
  statusText.textContent = "Ready for microphone access.";
  playButton.disabled = true;
  downloadButton.disabled = true;
  clearButton.disabled = true;
  renderNotes();
  drawEmptyWave();
}

function updateTimer() {
  const elapsed = Math.max(0, performance.now() - startedAt) / 1000;
  const minutes = Math.floor(elapsed / 60).toString().padStart(2, "0");
  const seconds = Math.floor(elapsed % 60).toString().padStart(2, "0");
  const tenths = Math.floor((elapsed % 1) * 10);
  timerText.textContent = `${minutes}:${seconds}.${tenths}`;
}

function flattenSamples(chunks) {
  const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const samples = new Float32Array(length);
  let offset = 0;
  chunks.forEach((chunk) => {
    samples.set(chunk, offset);
    offset += chunk.length;
  });
  return samples;
}

function analyzeSamples(samples) {
  const windowSize = 2048;
  const hopSize = 512;
  const threshold = 0.012 + (101 - Number(sensitivityInput.value)) * 0.00065;
  const minGapSeconds = Number(noteLengthInput.value);
  const usePitch = pitchToggle.checked;
  const notes = [];
  let lastOnset = -Infinity;
  let previousEnergy = 0;

  for (let start = 0; start + windowSize < samples.length; start += hopSize) {
    const frame = samples.subarray(start, start + windowSize);
    const energy = rms(frame);
    const flux = Math.max(0, energy - previousEnergy);
    const time = start / sampleRate;

    if (energy > threshold && flux > threshold * 0.24 && time - lastOnset >= minGapSeconds) {
      const pitch = usePitch ? detectPitch(samples, start) : 0;
      const midi = pitch ? frequencyToMidi(pitch) : 60;
      const velocity = Math.max(38, Math.min(127, Math.round(energy * 520)));
      const duration = estimateDuration(samples, start, threshold * 0.55, minGapSeconds);
      notes.push({
        start: time,
        duration,
        midi,
        velocity
      });
      lastOnset = time;
    }

    previousEnergy = energy * 0.82 + previousEnergy * 0.18;
  }

  return notes;
}

function rms(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i += 1) {
    sum += frame[i] * frame[i];
  }
  return Math.sqrt(sum / frame.length);
}

function estimateDuration(samples, start, threshold, minDuration) {
  const step = 512;
  let end = start + Math.round(minDuration * sampleRate);
  for (let cursor = end; cursor + step < samples.length; cursor += step) {
    const energy = rms(samples.subarray(cursor, cursor + step));
    if (energy < threshold) {
      end = cursor;
      break;
    }
    end = cursor;
  }
  return Math.max(minDuration, Math.min(2.5, (end - start) / sampleRate));
}

function detectPitch(samples, start) {
  const size = 4096;
  const frame = samples.subarray(start, Math.min(samples.length, start + size));
  if (frame.length < 1024 || rms(frame) < 0.01) return 0;

  const minLag = Math.floor(sampleRate / 1000);
  const maxLag = Math.floor(sampleRate / 65);
  let bestLag = 0;
  let bestCorrelation = 0;

  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let correlation = 0;
    for (let i = 0; i < frame.length - lag; i += 1) {
      correlation += frame[i] * frame[i + lag];
    }
    correlation /= frame.length - lag;
    if (correlation > bestCorrelation) {
      bestCorrelation = correlation;
      bestLag = lag;
    }
  }

  if (!bestLag || bestCorrelation < 0.002) return 0;
  return sampleRate / bestLag;
}

function frequencyToMidi(frequency) {
  return Math.max(21, Math.min(108, Math.round(69 + 12 * Math.log2(frequency / 440))));
}

function midiName(number) {
  const name = NOTE_NAMES[number % 12];
  const octave = Math.floor(number / 12) - 1;
  return `${name}${octave}`;
}

function midiOptions(selectedMidi) {
  const options = [];
  for (let midi = 21; midi <= 108; midi += 1) {
    const selected = midi === selectedMidi ? " selected" : "";
    options.push(`<option value="${midi}"${selected}>${midiName(midi)}</option>`);
  }
  return options.join("");
}

function renderNotes() {
  noteCount.textContent = `${detectedNotes.length} ${detectedNotes.length === 1 ? "note" : "notes"}`;

  if (!detectedNotes.length) {
    notesList.innerHTML = '<p class="empty-state">Recorded notes will appear here after you stop.</p>';
    return;
  }

  notesList.innerHTML = detectedNotes.map((note, index) => `
    <div class="note-row" data-index="${index}">
      <label class="note-control">
        Pitch
        <select data-field="midi">
          ${midiOptions(note.midi)}
        </select>
      </label>
      <label class="note-control">
        Start
        <input data-field="start" type="number" min="0" step="0.01" value="${note.start.toFixed(2)}">
      </label>
      <label class="note-control">
        Length
        <input data-field="duration" type="number" min="0.03" step="0.01" value="${note.duration.toFixed(2)}">
      </label>
      <label class="note-control">
        Velocity
        <input data-field="velocity" type="number" min="1" max="127" step="1" value="${note.velocity}">
      </label>
      <button class="note-delete" type="button" data-delete-index="${index}" aria-label="Delete ${midiName(note.midi)} note">Delete</button>
    </div>
  `).join("");
}

function handleNoteEdit(event) {
  if (event.type === "input" && event.target.tagName === "SELECT") return;
  const field = event.target.dataset.field;
  if (!field) return;

  const row = event.target.closest(".note-row");
  const index = Number(row?.dataset.index);
  const note = detectedNotes[index];
  if (!note) return;

  stopPianoPreview({ closeContext: true });

  if (field === "midi") {
    note.midi = clamp(Math.round(Number(event.target.value)), 21, 108);
  } else if (field === "start") {
    note.start = Math.max(0, Number(event.target.value) || 0);
  } else if (field === "duration") {
    note.duration = Math.max(0.03, Number(event.target.value) || 0.03);
  } else if (field === "velocity") {
    note.velocity = clamp(Math.round(Number(event.target.value) || 1), 1, 127);
  }

  statusText.textContent = "Note edited. Play the piano preview or download the updated MIDI.";
}

function handleNoteDelete(event) {
  const index = Number(event.target.dataset.deleteIndex);
  if (!Number.isInteger(index)) return;

  stopPianoPreview({ closeContext: true });
  detectedNotes.splice(index, 1);
  renderNotes();
  updateNoteActionButtons();
  statusText.textContent = detectedNotes.length
    ? "Note deleted. Play the piano preview or download the updated MIDI."
    : "All notes deleted.";
}

function updateNoteActionButtons() {
  const hasNotes = detectedNotes.length > 0;
  playButton.disabled = !hasNotes;
  downloadButton.disabled = !hasNotes;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function orderedNotes() {
  return [...detectedNotes].sort((a, b) => a.start - b.start);
}

function volumeMultiplier() {
  return Number(volumeInput.value) / 100;
}

function updateVolumeBoost() {
  volumeValue.textContent = `${volumeInput.value}%`;
  if (playbackMasterGain) {
    playbackMasterGain.gain.setTargetAtTime(0.72 * volumeMultiplier(), playbackContext.currentTime, 0.015);
  }
  if (detectedNotes.length) {
    statusText.textContent = "Volume boost updated. Play the preview or download the amplified MIDI.";
  }
}

function amplifiedNotes() {
  const multiplier = volumeMultiplier();
  return orderedNotes().map((note) => ({
    ...note,
    velocity: clamp(Math.round(note.velocity * multiplier), 1, 127)
  }));
}

async function playPianoPreview() {
  if (!detectedNotes.length) return;

  stopPianoPreview();
  playbackRunId += 1;
  const runId = playbackRunId;
  ensurePlaybackEngine();
  if (playbackContext.state === "suspended") {
    await playbackContext.resume();
  }
  if (runId !== playbackRunId) return;

  const startAt = playbackContext.currentTime + 0.08;

  const notesToPlay = orderedNotes();
  playbackTimelineStartedAt = startAt;
  notesToPlay.forEach((note) => {
    schedulePianoNote(playbackContext, playbackMasterGain, note, startAt + note.start);
  });

  const lastNoteEnd = Math.max(...notesToPlay.map((note) => note.start + note.duration));
  isPlaying = true;
  playButton.classList.add("is-playing");
  playLabel.textContent = "Restart preview";
  statusText.textContent = "Playing piano preview...";
  timerText.textContent = "00:00.0";
  playbackTimelineTimer = window.setInterval(updatePlaybackTimeline, 50);
  playbackStopTimer = window.setTimeout(() => {
    if (runId !== playbackRunId) return;
    stopPianoPreview({ closeContext: true });
    statusText.textContent = "Piano preview finished.";
  }, (lastNoteEnd + 1.4) * 1000);
}

function ensurePlaybackEngine() {
  if (!playbackContext || playbackContext.state === "closed") {
    playbackContext = new AudioContext({ latencyHint: "interactive" });
    playbackMasterGain = playbackContext.createGain();
    playbackCompressor = playbackContext.createDynamicsCompressor();
    playbackMasterGain.gain.value = 0.72 * volumeMultiplier();
    playbackMasterGain.connect(playbackCompressor);
    playbackCompressor.connect(playbackContext.destination);
  }
}

function schedulePianoNote(context, destination, note, startsAt) {
  const frequency = 440 * 2 ** ((note.midi - 69) / 12);
  const velocity = Math.max(0.22, note.velocity / 127);
  const gain = context.createGain();
  const filter = context.createBiquadFilter();
  const partials = [
    { ratio: 1, type: "triangle", level: 0.82 },
    { ratio: 2.01, type: "sine", level: 0.28 },
    { ratio: 3.01, type: "sine", level: 0.12 }
  ];
  const releaseAt = startsAt + Math.max(0.2, note.duration);
  const stopAt = releaseAt + 1.1;

  filter.type = "lowpass";
  filter.frequency.setValueAtTime(4200, startsAt);
  filter.frequency.exponentialRampToValueAtTime(1200, stopAt);
  gain.gain.setValueAtTime(0.0001, startsAt);
  gain.gain.exponentialRampToValueAtTime(0.42 * velocity, startsAt + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.18 * velocity, startsAt + 0.12);
  gain.gain.exponentialRampToValueAtTime(0.0001, stopAt);
  gain.connect(filter);
  filter.connect(destination);
  const voiceNodes = [gain, filter];

  partials.forEach((partial) => {
    const oscillator = context.createOscillator();
    const partialGain = context.createGain();
    oscillator.type = partial.type;
    oscillator.frequency.setValueAtTime(frequency * partial.ratio, startsAt);
    partialGain.gain.value = partial.level;
    oscillator.connect(partialGain);
    partialGain.connect(gain);
    oscillator.start(startsAt);
    oscillator.stop(stopAt);
    voiceNodes.push(oscillator, partialGain);
  });
  scheduledPlaybackVoices.push(voiceNodes);
}

function stopPianoPreview(options = {}) {
  const { closeContext = false } = options;
  window.clearTimeout(playbackStopTimer);
  window.clearInterval(playbackTimelineTimer);
  scheduledPlaybackVoices.flat().forEach((node) => {
    stopAndDisconnectNode(node);
  });
  scheduledPlaybackVoices = [];

  let closePromise = Promise.resolve();
  if (closeContext && playbackContext) {
    const contextToClose = playbackContext;
    playbackContext = null;
    playbackMasterGain = null;
    playbackCompressor = null;
    if (contextToClose.state !== "closed") {
      closePromise = contextToClose.close().catch(() => {});
    }
  }

  isPlaying = false;
  playButton.classList.remove("is-playing");
  playLabel.textContent = "Play piano preview";
  timerText.textContent = "00:00.0";
  return closePromise;
}

function stopAndDisconnectNode(node) {
  if (typeof node.stop === "function") {
    try {
      node.stop();
    } catch (error) {
      // Already stopped nodes can throw; playback cleanup can continue.
    }
  }
  if (typeof node.disconnect === "function") {
    try {
      node.disconnect();
    } catch (error) {
      // Disconnected nodes can throw in some browsers.
    }
  }
}

function updatePlaybackTimeline() {
  if (!playbackContext || !isPlaying) return;

  const elapsed = Math.max(0, playbackContext.currentTime - playbackTimelineStartedAt);
  const minutes = Math.floor(elapsed / 60).toString().padStart(2, "0");
  const seconds = Math.floor(elapsed % 60).toString().padStart(2, "0");
  const tenths = Math.floor((elapsed % 1) * 10);
  timerText.textContent = `${minutes}:${seconds}.${tenths}`;
}

function downloadMidi() {
  if (!detectedNotes.length) return;
  const bytes = createMidiFile(amplifiedNotes(), Number(tempoInput.value) || 120);
  const blob = new Blob([bytes], { type: "audio/midi" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "rhythm-to-midi.mid";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function createMidiFile(notes, tempo) {
  const ticksPerBeat = 480;
  const microsPerBeat = Math.round(60000000 / tempo);
  const events = [
    { tick: 0, data: [0xff, 0x51, 0x03, (microsPerBeat >> 16) & 255, (microsPerBeat >> 8) & 255, microsPerBeat & 255] },
    { tick: 0, data: [0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08] }
  ];

  notes.forEach((note) => {
    const startTick = Math.round(secondsToTicks(note.start, tempo, ticksPerBeat));
    const endTick = Math.max(startTick + 30, Math.round(secondsToTicks(note.start + note.duration, tempo, ticksPerBeat)));
    events.push({ tick: startTick, data: [0x90, note.midi, note.velocity] });
    events.push({ tick: endTick, data: [0x80, note.midi, 0] });
  });

  events.sort((a, b) => a.tick - b.tick || a.data[0] - b.data[0]);
  const track = [];
  let previousTick = 0;
  events.forEach((event) => {
    track.push(...variableLengthQuantity(event.tick - previousTick), ...event.data);
    previousTick = event.tick;
  });
  track.push(0x00, 0xff, 0x2f, 0x00);

  return new Uint8Array([
    ...ascii("MThd"),
    0x00, 0x00, 0x00, 0x06,
    0x00, 0x00,
    0x00, 0x01,
    (ticksPerBeat >> 8) & 255, ticksPerBeat & 255,
    ...ascii("MTrk"),
    ...uint32(track.length),
    ...track
  ]);
}

function secondsToTicks(seconds, tempo, ticksPerBeat) {
  return seconds * (tempo / 60) * ticksPerBeat;
}

function variableLengthQuantity(value) {
  let buffer = value & 0x7f;
  const bytes = [];
  while ((value >>= 7)) {
    buffer <<= 8;
    buffer |= ((value & 0x7f) | 0x80);
  }
  while (true) {
    bytes.push(buffer & 0xff);
    if (buffer & 0x80) buffer >>= 8;
    else break;
  }
  return bytes;
}

function ascii(text) {
  return Array.from(text).map((character) => character.charCodeAt(0));
}

function uint32(value) {
  return [(value >> 24) & 255, (value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function updateLevel(samples) {
  const value = Math.min(100, Math.round(rms(samples) * 420));
  levelBar.style.width = `${value}%`;
}

function drawLiveWave(samples) {
  canvasContext.fillStyle = "#161b20";
  canvasContext.fillRect(0, 0, waveCanvas.width, waveCanvas.height);
  canvasContext.strokeStyle = "#55d6be";
  canvasContext.lineWidth = 3;
  drawWaveLine(samples);
}

function drawFullWave(samples) {
  canvasContext.fillStyle = "#161b20";
  canvasContext.fillRect(0, 0, waveCanvas.width, waveCanvas.height);
  canvasContext.strokeStyle = "#f2b84b";
  canvasContext.lineWidth = 2;
  drawWaveLine(samples);
}

function drawEmptyWave() {
  canvasContext.fillStyle = "#161b20";
  canvasContext.fillRect(0, 0, waveCanvas.width, waveCanvas.height);
  canvasContext.strokeStyle = "#38424a";
  canvasContext.lineWidth = 1;
  canvasContext.beginPath();
  canvasContext.moveTo(0, waveCanvas.height / 2);
  canvasContext.lineTo(waveCanvas.width, waveCanvas.height / 2);
  canvasContext.stroke();
}

function drawWaveLine(samples) {
  const middle = waveCanvas.height / 2;
  const step = Math.max(1, Math.floor(samples.length / waveCanvas.width));
  canvasContext.beginPath();
  for (let x = 0; x < waveCanvas.width; x += 1) {
    const sample = samples[x * step] || 0;
    const y = middle + sample * middle * 0.9;
    if (x === 0) canvasContext.moveTo(x, y);
    else canvasContext.lineTo(x, y);
  }
  canvasContext.stroke();
}

updateVolumeBoost();
drawEmptyWave();
