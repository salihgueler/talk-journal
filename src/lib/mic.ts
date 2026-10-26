/** Microphone capture: a MediaRecorder for the file and an analyser for the level meter. */

const PREFERRED_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** The container type the server accepts, without codec parameters. */
export type AudioContainer = 'audio/webm' | 'audio/mp4' | 'audio/ogg';

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return PREFERRED_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
}

function containerOf(mime: string): AudioContainer {
  if (mime.startsWith('audio/mp4')) return 'audio/mp4';
  if (mime.startsWith('audio/ogg')) return 'audio/ogg';
  return 'audio/webm';
}

export interface MicSession {
  /** Device label, when the browser shares it. */
  readonly label: string;
  /** Fill `out` with 0..1 levels for the meter. */
  readLevels(out: Float32Array): void;
  /** Stop capture and resolve with the recorded file. */
  stop(): Promise<{ blob: Blob; container: AudioContainer } | null>;
}

export async function startMic(): Promise<MicSession> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true },
  });
  const track = stream.getAudioTracks()[0];
  const mime = pickMimeType();
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };
  // A timeslice keeps memory flat and means a crash mid-talk still has data.
  recorder.start(5000);

  const audio = new AudioContext();
  const source = audio.createMediaStreamSource(stream);
  const analyser = audio.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.75;
  source.connect(analyser);
  const bins = new Uint8Array(analyser.frequencyBinCount);

  return {
    label: track?.label || 'Microphone',
    readLevels(out) {
      analyser.getByteFrequencyData(bins);
      // Speech sits in the low bins; spread the first ~60% across the bars.
      const usable = Math.floor(bins.length * 0.6);
      for (let i = 0; i < out.length; i++) {
        const idx = Math.floor((i / out.length) * usable);
        out[i] = bins[idx] / 255;
      }
    },
    stop() {
      return new Promise((resolve) => {
        const finish = () => {
          stream.getTracks().forEach((t) => t.stop());
          void audio.close();
          const type = recorder.mimeType || mime || 'audio/webm';
          resolve(chunks.length ? { blob: new Blob(chunks, { type }), container: containerOf(type) } : null);
        };
        if (recorder.state === 'inactive') finish();
        else {
          recorder.onstop = finish;
          recorder.stop();
        }
      });
    },
  };
}
