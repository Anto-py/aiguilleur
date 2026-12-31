'use strict';
// Le micro et la transcription, dans un processus à part : s'il plante, l'éditeur continue ; l'arrêter libère le modèle.
// Le son reste en mémoire, jamais sur le disque, et rien ne part sur le réseau.
const path = require('path');

const RATE = 16000; // échantillons par seconde, sur deux octets
const TICK = (RATE * 2) / 100; // octets dans 10 ms, l'unité du détecteur de parole
const [modules, whisper, model, detector, language] = process.argv.slice(2);
const load = (name) => require(path.join(modules, name));
const tell = (m) => { if (process.connected) process.send(m); };

let mic, chunks = [], engine;

// Chargé pendant que l'on parle : l'attente se voit moins.
function prepare() {
  engine = engine || (async () => {
    const { WhisperContext, WhisperVadContext } = load(whisper);
    // Sans cela, certains systèmes signalent un plantage à la fermeture.
    process.once('exit', () => { for (const c of [WhisperContext, WhisperVadContext]) { try { c.releaseAllSync?.(); } catch { /* trop tard */ } } });
    const [voice, vad] = await Promise.all([new WhisperContext({ filePath: model, useGpu: true }), new WhisperVadContext({ filePath: detector })]);
    return { voice, vad };
  })();
  engine.catch(() => {}); // dite au moment de transcrire
  return engine;
}

async function start() {
  const { Microphone } = load('decibri');
  chunks = [];
  mic = await Microphone.open({ sampleRate: RATE, channels: 1, dtype: 'int16' });
  mic.on('data', (b) => chunks.push(Buffer.from(b)));
  mic.on('error', failed);
  tell({ type: 'listening', device: Microphone.devices().find((d) => d.isDefault)?.name });
  prepare();
}

// Rend ce qui a été capté, fin comprise.
async function close() {
  const open = mic;
  mic = undefined;
  if (open) {
    const end = new Promise((resolve) => { open.once('end', resolve); setTimeout(resolve, 300); });
    open.stop();
    await end;
  }
  const pcm = Buffer.concat(chunks);
  chunks = [];
  return pcm;
}

// Sur du silence, Whisper invente des phrases : seuls les passages parlés lui sont donnés.
function spoken(pcm, segments) {
  return Buffer.concat(segments.map((s) => pcm.subarray(Math.max(0, Math.round(s.t0)) * TICK, Math.round(s.t1) * TICK)));
}

async function stop() {
  const pcm = await close();
  if (pcm.every((b) => b === 0)) return tell({ type: 'text', text: '', why: 'mute' });
  const { voice, vad } = await prepare();
  const speech = spoken(pcm, await vad.detectSpeechData(pcm, { minSilenceDurationMs: 1000, speechPadMs: 200 }));
  if (!speech.length) return tell({ type: 'text', text: '', why: 'silent' });
  // Whisper refuse un son trop court : complété jusqu'à une seconde et demie.
  const sound = Buffer.concat([speech, Buffer.alloc(Math.max(0, RATE * 3 - speech.length))]);
  const { result } = await voice.transcribeData(sound, { language }).promise;
  tell({ type: 'text', text: String(result).replace(/\s+/g, ' ').trim(), why: 'silent' });
}

function failed(e) { mic = undefined; chunks = []; tell({ type: 'error', code: e.code, text: e.message }); }

if (require.main === module) {
  const actions = { start, stop, cancel: close };
  process.on('message', (m) => { if (Object.hasOwn(actions, m)) actions[m]().catch(failed); });
  process.on('disconnect', () => process.exit());
}

module.exports = { spoken, TICK };
