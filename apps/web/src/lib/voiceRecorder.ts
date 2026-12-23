// FILE: voiceRecorder.ts
// Purpose: Captures up to one hour of microphone audio with durable incremental checkpoints.
// Layer: Client utility hook

import { VOICE_RECORDING_MAX_DURATION_MS, VOICE_RECORDING_SAMPLE_RATE_HZ } from "@synara/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { encodeVoiceRecordingWav } from "./voiceRecorderEncoding";
import {
  stageVoiceRecordingChunk,
  persistVoiceRecordingChunk,
  createVoiceRecording,
  deleteVoiceRecording,
  hasUnsavedVoiceRecordingAudio,
  VOICE_RECORDING_CHECKPOINT_MS,
  type VoiceRecordingSession,
} from "./voiceRecordingStore";

const BUFFER_SIZE = 2_048;
const MAX_WAVEFORM_SAMPLES = 160;
const MAX_PENDING_CHECKPOINTS = 6;

export interface VoiceRecordingPayload {
  readonly audioBase64: string;
  readonly mimeType: "audio/wav";
  readonly sampleRateHz: number;
  readonly durationMs: number;
}

interface RecorderRuntime {
  readonly audioContext: AudioContext;
  readonly sourceNode: MediaStreamAudioSourceNode;
  readonly processorNode: ScriptProcessorNode;
  readonly silentGainNode: GainNode;
  readonly stream: MediaStream;
  readonly trackListeners: AbortController;
  readonly chunks: Float32Array[];
  readonly sampleRateHz: number;
  session: VoiceRecordingSession;
  writes: Promise<void>;
  pendingWrites: number;
  bufferedSamples: number;
  totalSamples: number;
  stopped: boolean;
}

class VoiceRecordingCancelledError extends Error {
  override readonly name = "VoiceRecordingCancelledError";
}

export function isVoiceRecordingCancelledError(error: unknown): boolean {
  return error instanceof VoiceRecordingCancelledError;
}

export function formatVoiceRecordingDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes >= 60) {
    return `${Math.floor(minutes / 60)}:${(minutes % 60).toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

function disconnectRuntime(runtime: RecorderRuntime): void {
  if (runtime.stopped) return;
  runtime.stopped = true;
  runtime.processorNode.onaudioprocess = null;
  runtime.sourceNode.disconnect();
  runtime.processorNode.disconnect();
  runtime.silentGainNode.disconnect();
  runtime.trackListeners.abort();
  runtime.stream.getTracks().forEach((track) => track.stop());
  void runtime.audioContext.close().catch(() => undefined);
}

export function useVoiceRecorder() {
  const runtimeRef = useRef<RecorderRuntime | null>(null);
  const startGenerationRef = useRef(0);
  const isStartingRef = useRef(false);
  const mountedRef = useRef(true);
  const stoppingRef = useRef<Promise<VoiceRecordingSession | null> | null>(null);
  const waveformLevelsRef = useRef<number[]>([]);
  const waveformLastEmitAtRef = useRef(0);
  const [isRecording, setIsRecording] = useState(false);
  const [durationMs, setDurationMs] = useState(0);
  const [waveformLevels, setWaveformLevels] = useState<number[]>([]);
  const [hasReachedLimit, setHasReachedLimit] = useState(false);
  const [recordingError, setRecordingError] = useState<Error | null>(null);

  const failRuntime = useCallback((runtime: RecorderRuntime, error: Error) => {
    disconnectRuntime(runtime);
    if (mountedRef.current && runtimeRef.current === runtime) setRecordingError(error);
  }, []);

  const checkpoint = useCallback(
    (runtime: RecorderRuntime) => {
      if (runtime.bufferedSamples === 0) return;
      const encoded = encodeVoiceRecordingWav(
        runtime.chunks,
        runtime.sampleRateHz,
        VOICE_RECORDING_SAMPLE_RATE_HZ,
      );
      if (!encoded) return;
      const blob = new Blob([encoded.bytes], { type: "audio/wav" });
      runtime.chunks.length = 0;
      runtime.bufferedSamples = 0;
      const staged = stageVoiceRecordingChunk(runtime.session, blob);
      runtime.session = staged;
      runtime.pendingWrites += 1;
      runtime.writes = runtime.writes.then(async () => {
        runtime.session = await persistVoiceRecordingChunk(staged);
        runtime.pendingWrites -= 1;
        if (runtime.session.storageError) {
          failRuntime(runtime, new Error(runtime.session.storageError));
        }
      });
      if (runtime.pendingWrites >= MAX_PENDING_CHECKPOINTS) {
        failRuntime(
          runtime,
          new Error(
            "Recording stopped because local storage could not keep up. Saved audio is available for recovery.",
          ),
        );
      }
    },
    [failRuntime],
  );

  const pauseRecording = useCallback((): Promise<VoiceRecordingSession | null> => {
    startGenerationRef.current += 1;
    isStartingRef.current = false;
    const runtime = runtimeRef.current;
    if (!runtime) return stoppingRef.current ?? Promise.resolve(null);
    runtimeRef.current = null;
    disconnectRuntime(runtime);
    checkpoint(runtime);
    if (mountedRef.current) {
      setIsRecording(false);
      setDurationMs((runtime.totalSamples / runtime.sampleRateHz) * 1_000);
      setHasReachedLimit(false);
    }
    const pending = runtime.writes.then(async () => {
      if (runtime.session.chunkCount === 0) {
        await deleteVoiceRecording(runtime.session.id);
        return null;
      }
      return runtime.session;
    });
    stoppingRef.current = pending;
    void pending
      .finally(() => {
        if (stoppingRef.current === pending) stoppingRef.current = null;
      })
      .catch(() => undefined);
    return pending;
  }, [checkpoint]);

  const startRecording = useCallback(
    async (threadId = "") => {
      if (runtimeRef.current || isStartingRef.current || stoppingRef.current) {
        throw new Error("Voice recording is already running.");
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Microphone recording is unavailable in this browser.");
      }
      const startGeneration = startGenerationRef.current + 1;
      startGenerationRef.current = startGeneration;
      isStartingRef.current = true;
      const assertStartIsCurrent = () => {
        if (startGenerationRef.current !== startGeneration) {
          throw new VoiceRecordingCancelledError("Voice recording was cancelled.");
        }
      };
      let session: VoiceRecordingSession | null = null;
      let stream: MediaStream | null = null;
      let audioContext: AudioContext | null = null;
      let sourceNode: MediaStreamAudioSourceNode | null = null;
      let processorNode: ScriptProcessorNode | null = null;
      let silentGainNode: GainNode | null = null;
      try {
        session = await createVoiceRecording(threadId);
        assertStartIsCurrent();
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            sampleRate: { ideal: VOICE_RECORDING_SAMPLE_RATE_HZ },
          },
        });
        assertStartIsCurrent();
        audioContext = createVoiceAudioContext();
        await audioContext.resume();
        assertStartIsCurrent();
        sourceNode = audioContext.createMediaStreamSource(stream);
        processorNode = audioContext.createScriptProcessor(
          resolveVoiceProcessorBufferSize(audioContext.sampleRate),
          1,
          1,
        );
        silentGainNode = audioContext.createGain();
        silentGainNode.gain.value = 0;
        const runtime: RecorderRuntime = {
          audioContext,
          sourceNode,
          processorNode,
          silentGainNode,
          stream,
          trackListeners: new AbortController(),
          sampleRateHz: audioContext.sampleRate,
          session,
          chunks: [],
          writes: Promise.resolve(),
          pendingWrites: 0,
          bufferedSamples: 0,
          totalSamples: 0,
          stopped: false,
        };
        const checkpointSamples = Math.round(
          (runtime.sampleRateHz * VOICE_RECORDING_CHECKPOINT_MS) / 1_000,
        );
        const maximumSamples = Math.round(
          (runtime.sampleRateHz * VOICE_RECORDING_MAX_DURATION_MS) / 1_000,
        );
        processorNode.onaudioprocess = (event) => {
          if (runtime.stopped) return;
          const inputBuffer = event.inputBuffer;
          const channelCount = inputBuffer.numberOfChannels;
          const frameCount = Math.min(inputBuffer.length, maximumSamples - runtime.totalSamples);
          const monoSamples = new Float32Array(frameCount);
          let sumOfSquares = 0;
          for (let channel = 0; channel < channelCount; channel += 1) {
            const channelData = inputBuffer.getChannelData(channel);
            for (let index = 0; index < frameCount; index += 1) {
              monoSamples[index] =
                (monoSamples[index] ?? 0) + (channelData[index] ?? 0) / Math.max(1, channelCount);
            }
          }
          for (const sample of monoSamples) sumOfSquares += sample * sample;
          let offset = 0;
          while (offset < frameCount) {
            const length = Math.min(
              frameCount - offset,
              checkpointSamples - runtime.bufferedSamples,
            );
            runtime.chunks.push(monoSamples.slice(offset, offset + length));
            runtime.bufferedSamples += length;
            runtime.totalSamples += length;
            offset += length;
            if (runtime.bufferedSamples >= checkpointSamples) checkpoint(runtime);
          }
          const now = performance.now();
          if (now - waveformLastEmitAtRef.current >= 45) {
            waveformLastEmitAtRef.current = now;
            const rms = Math.min(1, Math.sqrt(sumOfSquares / Math.max(1, frameCount)) * 3.2);
            const levels = [...waveformLevelsRef.current, rms].slice(-MAX_WAVEFORM_SAMPLES);
            waveformLevelsRef.current = levels;
            setWaveformLevels(levels);
            setDurationMs((runtime.totalSamples / runtime.sampleRateHz) * 1_000);
          }
          if (runtime.totalSamples >= maximumSamples) {
            disconnectRuntime(runtime);
            setDurationMs(VOICE_RECORDING_MAX_DURATION_MS);
            setHasReachedLimit(true);
          }
        };
        for (const track of stream.getAudioTracks()) {
          track.addEventListener(
            "ended",
            () =>
              failRuntime(
                runtime,
                new Error("The microphone disconnected. Captured audio has been retained."),
              ),
            { signal: runtime.trackListeners.signal },
          );
        }

        sourceNode.connect(processorNode);
        processorNode.connect(silentGainNode);
        silentGainNode.connect(audioContext.destination);
        assertStartIsCurrent();
        runtimeRef.current = runtime;
        isStartingRef.current = false;
        waveformLevelsRef.current = [];
        waveformLastEmitAtRef.current = 0;
        setWaveformLevels([]);
        setDurationMs(0);
        setHasReachedLimit(false);
        setRecordingError(null);
        setIsRecording(true);
      } catch (error) {
        processorNode?.disconnect();
        sourceNode?.disconnect();
        silentGainNode?.disconnect();
        stream?.getTracks().forEach((track) => track.stop());
        await audioContext?.close().catch(() => undefined);
        if (session) await deleteVoiceRecording(session.id).catch(() => undefined);
        if (startGenerationRef.current === startGeneration) isStartingRef.current = false;
        throw error;
      }
    },
    [checkpoint, failRuntime],
  );

  const cancelRecording = useCallback(async () => {
    const session = await pauseRecording();
    if (session) await deleteVoiceRecording(session.id);
    waveformLevelsRef.current = [];
    waveformLastEmitAtRef.current = 0;
    if (mountedRef.current) {
      setWaveformLevels([]);
      setDurationMs(0);
      setRecordingError(null);
    }
  }, [pauseRecording]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void pauseRecording().catch(() => undefined);
    };
  }, [pauseRecording]);

  useEffect(() => {
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!runtimeRef.current && !stoppingRef.current && !hasUnsavedVoiceRecordingAudio()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, []);

  return {
    isRecording,
    durationMs,
    waveformLevels,
    hasReachedLimit,
    recordingError,
    startRecording,
    stopRecording: pauseRecording,
    pauseRecording,
    cancelRecording,
  };
}

function createVoiceAudioContext(): AudioContext {
  try {
    return new AudioContext({
      latencyHint: "interactive",
      sampleRate: VOICE_RECORDING_SAMPLE_RATE_HZ,
    });
  } catch {
    return new AudioContext({ latencyHint: "interactive" });
  }
}

function resolveVoiceProcessorBufferSize(sampleRateHz: number): number {
  return sampleRateHz > VOICE_RECORDING_SAMPLE_RATE_HZ * 1.5 ? BUFFER_SIZE * 2 : BUFFER_SIZE;
}
