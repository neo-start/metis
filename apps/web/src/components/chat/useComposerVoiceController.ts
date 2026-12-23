// FILE: useComposerVoiceController.ts
// Purpose: Owns recording recovery, bounded transcription, and composer delivery.
// Layer: Chat composer hook

import { type ProviderKind, type ServerProviderStatus, type ThreadId } from "@synara/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { Project } from "../../types";
import {
  formatVoiceRecordingDuration,
  isVoiceRecordingCancelledError,
  useVoiceRecorder,
} from "../../lib/voiceRecorder";
import {
  deleteVoiceRecording,
  exportVoiceRecordingWav,
  getVoiceRecordingSegmentCount,
  listVoiceRecordings,
  markVoiceRecordingDelivered,
  readVoiceRecordingSegment,
  readVoiceRecordingTranscript,
  saveVoiceRecordingTranscript,
  type VoiceRecordingSession,
} from "../../lib/voiceRecordingStore";
import { downloadBlob } from "../../lib/browserDownload";
import { readNativeApi } from "../../nativeApi";
import type { RefreshProviderStatusesNow } from "../../hooks/useProviderStatusRefresh";
import { toastManager } from "../ui/toast";
import {
  deriveComposerVoiceState,
  describeVoiceRecordingStartError,
  isVoiceAuthExpiredMessage,
  sanitizeVoiceErrorMessage,
} from "../ChatView.logic";
import { COMPOSER_VOICE_COPY } from "./composerVoiceCopy";

export interface ComposerVoiceFailureCopy {
  transcriptionFailedTitle: string;
  fallbackDescription: string;
  authExpiredTitle: string;
  authExpiredDescription: string;
  refreshActionLabel: string;
}

interface ComposerVoiceGuardDetails {
  readonly [key: string]: unknown;
}

export interface UseComposerVoiceControllerOptions {
  activeProject: Project | undefined;
  activeThreadId: ThreadId | null;
  threadId: ThreadId;
  selectedProvider: ProviderKind;
  activeProviderStatus: ServerProviderStatus | null;
  pendingUserInputCount: number;
  onTranscriptReady: (transcript: string) => void;
  refreshVoiceStatus: RefreshProviderStatusesNow;
  actionArmDelayMs?: number;
  failureCopy?: Partial<ComposerVoiceFailureCopy>;
  onGuardWarning?: (message: string, details: ComposerVoiceGuardDetails) => void;
}

export interface UseComposerVoiceControllerResult {
  isVoiceRecording: boolean;
  isVoiceTranscribing: boolean;
  voiceWaveformLevels: readonly number[];
  voiceRecordingDurationLabel: string;
  showVoiceNotesControl: boolean;
  voiceRecoveryRecordings: readonly VoiceRecordingSession[];
  voiceRecoveryError: string | null;
  voiceTranscriptionProgressLabel: string | null;
  startComposerVoiceRecording: () => Promise<void>;
  submitComposerVoiceRecording: () => Promise<void>;
  cancelComposerVoiceRecording: () => void;
  retrySavedVoiceRecording: (id: string) => Promise<void>;
  downloadSavedVoiceRecording: (id: string) => Promise<void>;
  downloadSavedVoiceTranscript: (id: string) => Promise<void>;
  insertSavedVoiceTranscript: (id: string) => Promise<void>;
  discardSavedVoiceRecording: (id: string) => Promise<void>;
}

export function useComposerVoiceController(
  options: UseComposerVoiceControllerOptions,
): UseComposerVoiceControllerResult {
  const {
    activeProject,
    activeThreadId,
    threadId,
    selectedProvider,
    activeProviderStatus,
    pendingUserInputCount,
    onTranscriptReady,
    refreshVoiceStatus,
    actionArmDelayMs = 0,
    failureCopy: failureCopyOverrides,
    onGuardWarning,
  } = options;
  const {
    isRecording: isVoiceRecording,
    durationMs: voiceRecordingDurationMs,
    waveformLevels: voiceWaveformLevels,
    startRecording: startVoiceRecording,
    stopRecording: stopVoiceRecording,
    cancelRecording: cancelVoiceRecording,
    pauseRecording: pauseVoiceRecording,
    hasReachedLimit,
    recordingError,
  } = useVoiceRecorder();
  const [isVoiceTranscribing, setIsVoiceTranscribing] = useState(false);
  const [recovery, setRecovery] = useState<{
    threadId: ThreadId;
    recordings: VoiceRecordingSession[];
    error: string | null;
  }>({ threadId, recordings: [], error: null });
  const [progress, setProgress] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const busyRef = useRef(false);
  const startingRef = useRef(false);
  const voiceThreadIdRef = useRef(threadId);
  const voiceProviderRef = useRef<ProviderKind>(selectedProvider);
  const voiceRecordingStartedAtRef = useRef<number | null>(null);
  const autoFinalizedRef = useRef(false);
  const insertedRecordingIdsRef = useRef(new Set<string>());
  const failureCopy = { ...COMPOSER_VOICE_COPY, ...failureCopyOverrides };
  const voiceRecoveryRecordings = recovery.threadId === threadId ? recovery.recordings : [];
  const voiceRecoveryError = recovery.threadId === threadId ? recovery.error : null;
  const { canStartVoiceNotes, showVoiceNotesControl } = deriveComposerVoiceState({
    authStatus: activeProviderStatus?.authStatus,
    voiceTranscriptionAvailable: activeProviderStatus?.voiceTranscriptionAvailable,
    isRecording: isVoiceRecording,
    isTranscribing: isVoiceTranscribing,
  });

  useLayoutEffect(() => {
    voiceThreadIdRef.current = threadId;
    voiceProviderRef.current = selectedProvider;
  }, [threadId, selectedProvider]);

  // Switching conversations preserves the captured audio instead of discarding it.
  // Stale network results can checkpoint their own recording but never enter another draft.
  useEffect(() => {
    const requestId = ++requestIdRef.current;
    busyRef.current = false;
    startingRef.current = false;
    voiceRecordingStartedAtRef.current = null;
    void pauseVoiceRecording()
      .then(() => listVoiceRecordings(threadId))
      .then((recordings) => {
        if (requestIdRef.current !== requestId) return;
        setRecovery({ threadId, recordings, error: null });
        setIsVoiceTranscribing(false);
        setProgress(null);
      })
      .catch((error: unknown) => {
        if (requestIdRef.current !== requestId) return;
        setRecovery({ threadId, recordings: [], error: voiceErrorDescription(error) });
        setIsVoiceTranscribing(false);
        setProgress(null);
      });
    return () => {
      requestIdRef.current += 1;
    };
  }, [pauseVoiceRecording, selectedProvider, threadId]);

  const isVoiceActionArmed = () => {
    if (actionArmDelayMs <= 0 || voiceRecordingStartedAtRef.current === null) return true;
    const elapsed = performance.now() - voiceRecordingStartedAtRef.current;
    if (elapsed < 0 || elapsed >= actionArmDelayMs) return true;
    onGuardWarning?.("ignored recorder action immediately after start", { recordedForMs: elapsed });
    return false;
  };

  const showFailure = (error: unknown) => {
    const description = voiceErrorDescription(error);
    const authExpired = isVoiceAuthExpiredMessage(description);
    if (authExpired) void refreshVoiceStatus();
    const visibleDescription = authExpired ? failureCopy.authExpiredDescription : description;
    setRecovery((current) => ({ ...current, error: visibleDescription }));
    toastManager.add({
      type: "error",
      title: authExpired ? failureCopy.authExpiredTitle : failureCopy.transcriptionFailedTitle,
      description: visibleDescription,
      ...(authExpired
        ? {
            actionProps: {
              children: failureCopy.refreshActionLabel,
              onClick: () => void refreshVoiceStatus(),
            },
          }
        : {}),
    });
  };

  const startComposerVoiceRecording = async () => {
    if (!activeProject || busyRef.current || startingRef.current || isVoiceRecording) return;
    if (!canStartVoiceNotes) {
      toastManager.add({
        type: "error",
        title:
          activeProviderStatus?.authStatus === "unauthenticated"
            ? COMPOSER_VOICE_COPY.signInRequired
            : COMPOSER_VOICE_COPY.sessionRequired,
      });
      return;
    }
    if (pendingUserInputCount > 0) {
      toastManager.add({ type: "error", title: COMPOSER_VOICE_COPY.answerQuestionsFirst });
      return;
    }
    startingRef.current = true;
    const startRequestId = requestIdRef.current;
    try {
      const recordings = await listVoiceRecordings(threadId);
      if (requestIdRef.current !== startRequestId) return;
      setRecovery({ threadId, recordings, error: null });
      if (recordings.some((recording) => !recording.deliveredAt)) {
        toastManager.add({ type: "warning", title: COMPOSER_VOICE_COPY.resolveSavedRecording });
        return;
      }
      await startVoiceRecording(threadId);
      if (requestIdRef.current !== startRequestId) return;
      voiceRecordingStartedAtRef.current = performance.now();
      autoFinalizedRef.current = false;
      void readNativeApi()
        ?.server.prewarmVoice?.({
          provider: "codex",
          cwd: activeProject.cwd,
          ...(activeThreadId ? { threadId: activeThreadId } : {}),
        })
        .catch(() => undefined);
    } catch (error) {
      if (requestIdRef.current !== startRequestId || isVoiceRecordingCancelledError(error)) return;
      toastManager.add({
        type: "error",
        title: COMPOSER_VOICE_COPY.startFailed,
        description: describeVoiceRecordingStartError(error),
      });
    } finally {
      if (requestIdRef.current === startRequestId) startingRef.current = false;
    }
  };

  const transcribeRecording = (saved?: VoiceRecordingSession): Promise<void> => {
    if (!activeProject || busyRef.current) return Promise.resolve();
    busyRef.current = true;
    setIsVoiceTranscribing(true);
    setProgress(null);
    const requestId = ++requestIdRef.current;
    const requestThreadId = threadId;
    const requestProvider = selectedProvider;
    const isCurrent = () =>
      requestIdRef.current === requestId &&
      voiceThreadIdRef.current === requestThreadId &&
      voiceProviderRef.current === requestProvider;

    return (saved ? Promise.resolve(saved) : stopVoiceRecording())
      .then(async (recording) => {
        if (!recording) {
          if (isCurrent())
            toastManager.add({ type: "warning", title: COMPOSER_VOICE_COPY.noAudio });
          return;
        }
        if (!isCurrent()) return;
        setRecovery((current) => ({
          threadId: requestThreadId,
          recordings: [recording, ...current.recordings.filter((item) => item.id !== recording.id)],
          error: recording.storageError,
        }));
        if (recording.deliveredAt || insertedRecordingIdsRef.current.has(recording.id)) return;
        const api = readNativeApi();
        if (!api) throw new Error(COMPOSER_VOICE_COPY.unavailable);
        const count = getVoiceRecordingSegmentCount(recording);
        const transcripts: string[] = [];
        for (let index = 0; index < count; index += 1) {
          if (!isCurrent()) return;
          setProgress(COMPOSER_VOICE_COPY.progress(index, count));
          let transcript = await readVoiceRecordingTranscript(recording.id, index);
          if (transcript === null) {
            const payload = await readVoiceRecordingSegment(recording, index);
            if (!isCurrent()) return;
            const result = await api.server.transcribeVoice({
              provider: "codex",
              cwd: activeProject.cwd,
              ...(activeThreadId ? { threadId: activeThreadId } : {}),
              ...payload,
            });
            transcript = result.text;
            // Persist each completed segment before continuing, including silent segments.
            await saveVoiceRecordingTranscript(recording.id, index, transcript);
          }
          if (transcript.trim()) transcripts.push(transcript.trim());
        }
        if (!isCurrent()) return;
        const text = transcripts.join("\n\n");
        if (!text) throw new Error(COMPOSER_VOICE_COPY.noSpeech);
        // Persist completion first. A navigation or crash after this point leaves
        // explicit Insert/Download actions rather than silently appending twice.
        await markVoiceRecordingDelivered(recording.id);
        if (!isCurrent()) return;
        onTranscriptReady(text);
        insertedRecordingIdsRef.current.add(recording.id);
        const recordings = await listVoiceRecordings(requestThreadId);
        if (isCurrent()) setRecovery({ threadId: requestThreadId, recordings, error: null });
      })
      .catch(async (error: unknown) => {
        if (!isCurrent()) return;
        // Even finalization failures must expose already checkpointed audio.
        const recordings = await listVoiceRecordings(requestThreadId).catch(() => null);
        if (!isCurrent()) return;
        if (recordings) {
          setRecovery({ threadId: requestThreadId, recordings, error: null });
        }
        showFailure(error);
      })
      .finally(() => {
        if (!isCurrent()) return;
        busyRef.current = false;
        voiceRecordingStartedAtRef.current = null;
        setIsVoiceTranscribing(false);
        setProgress(null);
      });
  };

  const submitComposerVoiceRecording = () => {
    if (!isVoiceRecording || !isVoiceActionArmed()) return Promise.resolve();
    return transcribeRecording();
  };

  // A one-hour recording is finalized automatically. A local storage failure
  // instead leaves a recovery card, so the user can download the surviving audio.
  useEffect(() => {
    if ((!hasReachedLimit && !recordingError) || autoFinalizedRef.current) return;
    autoFinalizedRef.current = true;
    if (!recordingError) {
      void transcribeRecording();
      return;
    }
    const requestId = requestIdRef.current;
    void pauseVoiceRecording()
      .then(() => listVoiceRecordings(threadId))
      .then((recordings) => {
        if (requestIdRef.current !== requestId) return;
        setRecovery({ threadId, recordings, error: voiceErrorDescription(recordingError) });
        toastManager.add({ type: "error", title: COMPOSER_VOICE_COPY.captureStopped });
      })
      .catch((error: unknown) => {
        if (requestIdRef.current === requestId) showFailure(error);
      });
  }, [
    hasReachedLimit,
    recordingError,
    pauseVoiceRecording,
    threadId,
    transcribeRecording,
    showFailure,
  ]);

  const cancelComposerVoiceRecording = () => {
    if (!isVoiceActionArmed()) return;
    if (busyRef.current) {
      // Stop further processing without deleting audio or completed checkpoints.
      // The outstanding request may finish and save its segment, but is stale
      // for composer delivery and cannot start the next upload.
      requestIdRef.current += 1;
      busyRef.current = false;
      voiceRecordingStartedAtRef.current = null;
      setIsVoiceTranscribing(false);
      setProgress(null);
      return;
    }
    const requestId = ++requestIdRef.current;
    voiceRecordingStartedAtRef.current = null;
    void cancelVoiceRecording()
      .then(() => listVoiceRecordings(threadId))
      .then((recordings) => {
        if (requestIdRef.current === requestId) setRecovery({ threadId, recordings, error: null });
      })
      .catch((error: unknown) => {
        if (requestIdRef.current === requestId) showFailure(error);
      });
  };

  const retrySavedVoiceRecording = async (id: string) => {
    if (isVoiceRecording || busyRef.current) return;
    const recording = voiceRecoveryRecordings.find((item) => item.id === id);
    if (recording) await transcribeRecording(recording);
  };

  const downloadSavedVoiceRecording = async (id: string) => {
    const recording = voiceRecoveryRecordings.find((item) => item.id === id);
    if (!recording) return;
    try {
      downloadBlob(await exportVoiceRecordingWav(id), recordingFilename(recording, "wav"));
    } catch (error) {
      toastManager.add({
        type: "error",
        title: COMPOSER_VOICE_COPY.downloadFailed,
        description: voiceErrorDescription(error),
      });
    }
  };

  const downloadSavedVoiceTranscript = async (id: string) => {
    const recording = voiceRecoveryRecordings.find((item) => item.id === id);
    if (!recording) return;
    try {
      const transcripts: string[] = [];
      for (let index = 0; index < getVoiceRecordingSegmentCount(recording); index += 1) {
        const text = await readVoiceRecordingTranscript(id, index);
        if (text?.trim()) transcripts.push(text.trim());
      }
      downloadBlob(
        new Blob([transcripts.join("\n\n")], { type: "text/plain;charset=utf-8" }),
        recordingFilename(recording, "txt"),
      );
    } catch (error) {
      toastManager.add({
        type: "error",
        title: COMPOSER_VOICE_COPY.downloadFailed,
        description: voiceErrorDescription(error),
      });
    }
  };

  const insertSavedVoiceTranscript = async (id: string) => {
    if (isVoiceRecording || busyRef.current) return;
    const recording = voiceRecoveryRecordings.find((item) => item.id === id);
    if (!recording?.deliveredAt) return;
    busyRef.current = true;
    const requestId = requestIdRef.current;
    try {
      const transcripts: string[] = [];
      for (let index = 0; index < getVoiceRecordingSegmentCount(recording); index += 1) {
        const text = await readVoiceRecordingTranscript(id, index);
        if (text?.trim()) transcripts.push(text.trim());
      }
      if (requestIdRef.current !== requestId || voiceThreadIdRef.current !== threadId) return;
      const text = transcripts.join("\n\n");
      if (!text) throw new Error(COMPOSER_VOICE_COPY.noSpeech);
      onTranscriptReady(text);
    } catch (error) {
      if (requestIdRef.current === requestId) showFailure(error);
    } finally {
      if (requestIdRef.current === requestId) busyRef.current = false;
    }
  };

  const discardSavedVoiceRecording = async (id: string) => {
    if (
      isVoiceRecording ||
      busyRef.current ||
      !voiceRecoveryRecordings.some((item) => item.id === id)
    )
      return;
    const requestId = requestIdRef.current;
    try {
      await deleteVoiceRecording(id);
      const recordings = await listVoiceRecordings(threadId);
      if (requestIdRef.current === requestId) setRecovery({ threadId, recordings, error: null });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: COMPOSER_VOICE_COPY.deleteFailed,
        description: voiceErrorDescription(error),
      });
    }
  };

  return {
    isVoiceRecording,
    isVoiceTranscribing,
    voiceWaveformLevels,
    voiceRecordingDurationLabel: formatVoiceRecordingDuration(voiceRecordingDurationMs),
    showVoiceNotesControl: showVoiceNotesControl || isVoiceRecording || isVoiceTranscribing,
    voiceRecoveryRecordings,
    voiceRecoveryError,
    voiceTranscriptionProgressLabel: progress,
    startComposerVoiceRecording,
    submitComposerVoiceRecording,
    cancelComposerVoiceRecording,
    retrySavedVoiceRecording,
    downloadSavedVoiceRecording,
    downloadSavedVoiceTranscript,
    insertSavedVoiceTranscript,
    discardSavedVoiceRecording,
  };
}

function voiceErrorDescription(error: unknown): string {
  return error instanceof Error
    ? sanitizeVoiceErrorMessage(error.message)
    : COMPOSER_VOICE_COPY.fallbackDescription;
}

function recordingFilename(recording: VoiceRecordingSession, extension: string): string {
  return `voice-note-${new Date(recording.createdAt).toISOString().replaceAll(":", "-")}.${extension}`;
}
