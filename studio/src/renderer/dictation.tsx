import { useEffect, useRef, useState } from 'react';
import type { Command, Result } from '../shared/domain.js';
import { Icon } from './icons.js';
import { t } from './i18n.js';

const sampleRate = 16000;
const maximumDuration = 60;

async function toWav(recording: Blob) {
  const context = new AudioContext();
  try {
    const original = await context.decodeAudioData(await recording.arrayBuffer());
    const frames = Math.min(maximumDuration * sampleRate, Math.floor(original.duration * sampleRate));
    if (!frames) throw new Error('The recording could not be read.');
    const offline = new OfflineAudioContext(1, frames, sampleRate);
    const source = offline.createBufferSource();
    source.buffer = original;
    source.connect(offline.destination);
    source.start();
    const samples = (await offline.startRendering()).getChannelData(0);
    const bytes = new Uint8Array(44 + samples.length * 2);
    const view = new DataView(bytes.buffer);
    const label = (offset: number, text: string) => bytes.set(new TextEncoder().encode(text), offset);
    label(0, 'RIFF');
    view.setUint32(4, bytes.length - 8, true);
    label(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    label(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    samples.forEach((value, index) => {
      const sample = Math.max(-1, Math.min(1, value));
      view.setInt16(44 + index * 2, sample * (sample < 0 ? 32768 : 32767), true);
    });
    return bytes;
  } finally { await context.close(); }
}

type Run = (command: Command) => Promise<Result | undefined>;
type Recording = { recorder: MediaRecorder; stream: MediaStream; timeout: ReturnType<typeof setTimeout> };

export function Dictation({ run, insert }: { run: Run; insert: (text: string) => void }) {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'transcribing'>('idle');
  const [error, setError] = useState(false);
  const active = useRef<Recording | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const session = active.current;
      active.current = null;
      if (!session) return;
      clearTimeout(session.timeout);
      if (session.recorder.state !== 'inactive') session.recorder.stop();
      session.stream.getTracks().forEach(track => track.stop());
    };
  }, []);

  async function start() {
    setError(false);
    setPhase('starting');
    let stream: MediaStream | undefined;
    try {
      if (await run({ op: 'transcription-ready' }) !== null || !mounted.current) {
        if (mounted.current) setPhase('idle');
        return;
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { stream.getTracks().forEach(track => track.stop()); return; }
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
      recorder.addEventListener('error', () => {
        if (mounted.current) setError(true);
      });
      recorder.addEventListener('stop', async () => {
        const session = active.current;
        if (session?.recorder !== recorder) return;
        active.current = null;
        clearTimeout(session.timeout);
        session.stream.getTracks().forEach(track => track.stop());
        if (!mounted.current) return;
        setPhase('transcribing');
        try {
          const wav = await toWav(new Blob(chunks, { type: recorder.mimeType }));
          if (!mounted.current) return;
          const result = await run({ op: 'transcribe', wav });
          if (mounted.current && result && 'transcript' in result) insert(result.transcript);
        } catch {
          if (mounted.current) setError(true);
        } finally {
          if (mounted.current) setPhase('idle');
        }
      }, { once: true });
      recorder.start();
      active.current = { recorder, stream, timeout: setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, maximumDuration * 1_000) };
      setPhase('recording');
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      if (mounted.current) { setError(true); setPhase('idle'); }
    }
  }

  const recording = phase === 'recording';
  const label = t(recording ? 'Stop recording and transcribe' : 'Record audio to text');
  return <>
    <button type="button" className={`icon-button ${recording ? 'selected' : ''}`} aria-label={label} title={label}
      disabled={phase === 'starting' || phase === 'transcribing'} onClick={() => {
        if (recording) active.current?.recorder.stop();
        else void start();
      }}><Icon name={recording ? 'stop' : 'mic'}/></button>
    {phase !== 'idle' && <small role="status">{t(recording ? 'Recording…' :
      phase === 'starting' ? 'Opening microphone…' : 'Transcribing locally…')}</small>}
    {error && <small role="alert">{t('Could not record or process audio. Check microphone access and try again.')}</small>}
  </>;
}
