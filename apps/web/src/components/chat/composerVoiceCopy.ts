// FILE: composerVoiceCopy.ts
// Purpose: Owns voice recording, recovery, and transcription interface copy.

import { VOICE_RECORDING_MAX_DURATION_MS } from "@synara/contracts";

export const COMPOSER_VOICE_COPY = {
  transcriptionFailedTitle: "Couldn't transcribe voice note",
  fallbackDescription:
    "The recording is still available. Retry transcription or download the audio.",
  authExpiredTitle: "Sign in to ChatGPT again",
  authExpiredDescription:
    "Voice transcription uses your ChatGPT session in Codex. Sign in again there, then retry this recording.",
  refreshActionLabel: "Refresh status",
  signInRequired: "Sign in to ChatGPT in Codex before using voice notes.",
  sessionRequired: "Voice notes require a ChatGPT-authenticated Codex session.",
  answerQuestionsFirst: "Answer plan questions before recording a voice note.",
  startFailed: "Could not start recording",
  unavailable: "Voice transcription is unavailable right now. Your recording has been kept.",
  noAudio: "No audio was captured.",
  noSpeech: "No speech was detected. The recording is still available to download.",
  downloadTranscript: "Download transcript",
  resolveSavedRecording: "Finish or delete the saved recording before starting another.",
  recoveryFailed: "Could not read saved recordings",
  deleteFailed: "Could not delete this recording",
  downloadFailed: "Could not download this recording",
  savedRecording: "Saved recording",
  transcriptReady: "Transcript ready",
  insertTranscript: "Insert transcript",
  savedLocally: "Audio is saved on this device until you delete it.",
  temporaryOnly: "Some audio could not be saved. Download it before closing this page.",
  retry: "Retry transcription",
  download: "Download audio",
  delete: "Delete recording",
  transcribing: "Transcribing recording",
  cancelRecording: "Cancel voice recording",
  stopRecording: "Stop voice recording",
  recordingLimit: `Record up to ${VOICE_RECORDING_MAX_DURATION_MS / 60_000} minutes. Audio is saved as you record.`,
  limitReached: "Recording limit reached. Your audio has been kept.",
  captureStopped: "Recording stopped. Download the audio before closing this page.",
  progress: (completed: number, total: number) => `Transcribing ${completed} of ${total}`,
  savedCount: (count: number) => `${count} recordings on this device`,
} as const;
