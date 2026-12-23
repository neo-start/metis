// FILE: ComposerVoiceRecorderBar.tsx
// Purpose: Renders the expanded WhatsApp-style voice recorder UI inside the chat composer.
// Layer: Chat composer presentation
// Depends on: live waveform samples and caller-owned record/cancel/send actions.

import { useEffect, useRef, useState } from "react";
import { VOICE_RECORDING_MAX_DURATION_MS } from "@synara/contracts";
import type { VoiceRecordingSession } from "../../lib/voiceRecordingStore";
import { formatVoiceRecordingDuration } from "../../lib/voiceRecorder";
import { COMPOSER_VOICE_COPY } from "./composerVoiceCopy";

import { Loader2Icon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

interface ComposerVoiceRecorderBarProps {
  disabled?: boolean;
  durationLabel: string;
  statusLabel?: string | null | undefined;
  isRecording: boolean;
  isTranscribing: boolean;
  waveformLevels: readonly number[];
  onDiscard: () => void;
  onStop: () => void;
}

const BAR_WIDTH_PX = 2;
const BAR_GAP_PX = 2;
const BAR_MIN_HEIGHT_PX = 3;
const BAR_MAX_HEIGHT_PX = 22;

export function ComposerVoiceRecorderBar(props: ComposerVoiceRecorderBarProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [visibleBarCount, setVisibleBarCount] = useState(96);

  useEffect(() => {
    const node = trackRef.current;
    if (!node) {
      return;
    }
    const computeVisibleBars = () => {
      const width = node.clientWidth;
      if (width <= 0) {
        return;
      }
      setVisibleBarCount(Math.max(8, Math.floor(width / (BAR_WIDTH_PX + BAR_GAP_PX))));
    };
    computeVisibleBars();
    const observer = new ResizeObserver(computeVisibleBars);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const visibleLevels = props.waveformLevels.slice(-visibleBarCount);

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <div ref={trackRef} className="relative flex h-7 min-w-0 flex-1 items-center overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 border-t border-dashed border-zinc-300 dark:border-zinc-700"
        />
        <div
          className="relative ml-auto flex h-full items-center"
          style={{ gap: `${BAR_GAP_PX}px` }}
        >
          {visibleLevels.map((level, index) => {
            const clamped = Math.max(0.04, Math.min(1, level));
            const height = Math.round(
              BAR_MIN_HEIGHT_PX + clamped * (BAR_MAX_HEIGHT_PX - BAR_MIN_HEIGHT_PX),
            );
            const positionFromRight = visibleLevels.length - index;
            return (
              <span
                key={positionFromRight}
                aria-hidden="true"
                className={cn(
                  "shrink-0 rounded-[1px] bg-zinc-900 dark:bg-zinc-100",
                  props.isTranscribing && "opacity-55",
                )}
                style={{
                  width: `${BAR_WIDTH_PX}px`,
                  height: `${height}px`,
                }}
              />
            );
          })}
        </div>
      </div>

      <span
        className="shrink-0 text-ui leading-snug font-medium tabular-nums tracking-[0.02em] text-zinc-500 dark:text-zinc-400"
        title={COMPOSER_VOICE_COPY.recordingLimit}
        role={props.isTranscribing ? "status" : undefined}
      >
        {props.statusLabel ??
          (props.isRecording
            ? `${props.durationLabel} / ${formatVoiceRecordingDuration(VOICE_RECORDING_MAX_DURATION_MS)}`
            : COMPOSER_VOICE_COPY.transcribing)}
      </span>

      <button
        type="button"
        className="flex h-[26px] w-[26px] shrink-0 items-center justify-center rounded-full bg-zinc-200/80 text-zinc-700 transition-colors hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/10 dark:text-zinc-100 dark:hover:bg-white/15 sm:h-7 sm:w-7"
        aria-label={
          props.isTranscribing
            ? COMPOSER_VOICE_COPY.transcribing
            : COMPOSER_VOICE_COPY.cancelRecording
        }
        disabled={props.disabled || props.isTranscribing}
        onClick={props.onDiscard}
      >
        {props.isTranscribing ? (
          <Loader2Icon aria-hidden="true" className="size-3 animate-spin" />
        ) : (
          <XIcon aria-hidden="true" className="size-3.5" />
        )}
      </button>

      <Button
        type="button"
        variant="prominent"
        size="icon-xs"
        className="size-7 rounded-full sm:size-7"
        aria-label={
          props.isTranscribing
            ? COMPOSER_VOICE_COPY.transcribing
            : COMPOSER_VOICE_COPY.stopRecording
        }
        disabled={props.disabled || props.isTranscribing}
        onClick={props.onStop}
      >
        {props.isTranscribing ? (
          <Loader2Icon aria-hidden="true" className="size-3 animate-spin" />
        ) : (
          <span aria-hidden="true" className="block size-2 rounded-[1px] bg-current" />
        )}
      </Button>
    </div>
  );
}

interface ComposerVoiceRecoveryPanelProps {
  recordings: readonly VoiceRecordingSession[];
  error: string | null;
  busy: boolean;
  progressLabel: string | null;
  onRetry: (id: string) => Promise<void>;
  onDownload: (id: string) => Promise<void>;
  onDownloadTranscript: (id: string) => Promise<void>;
  onInsertTranscript: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

// Keeps recovery available independently of provider login and transient toast visibility.
export function ComposerVoiceRecoveryPanel(props: ComposerVoiceRecoveryPanelProps) {
  if (props.recordings.length === 0 && !props.error) return null;
  return (
    <details
      className="mx-2 mb-2 rounded-md border border-border/60 p-2 text-ui-sm"
      open={Boolean(props.error) || props.recordings.some((recording) => !recording.deliveredAt)}
    >
      <summary className="cursor-pointer text-ui-sm text-muted-foreground">
        {COMPOSER_VOICE_COPY.savedCount(props.recordings.length)}
      </summary>
      {props.error ? (
        <p role="alert" className="mt-2 break-words text-ui-sm text-destructive">
          {props.error}
        </p>
      ) : null}
      {props.progressLabel ? (
        <p role="status" className="mt-2 text-ui-sm text-muted-foreground">
          {props.progressLabel}
        </p>
      ) : null}
      <div className="max-h-48 overflow-y-auto">
        {props.recordings.map((recording) => (
          <div key={recording.id} className="mt-2 space-y-1.5 border-t border-border/50 pt-2">
            <p className="text-ui-sm">
              {recording.deliveredAt
                ? COMPOSER_VOICE_COPY.transcriptReady
                : COMPOSER_VOICE_COPY.savedRecording}
              {" · "}
              {formatVoiceRecordingDuration(recording.durationMs)}
              {" · "}
              {new Date(recording.createdAt).toLocaleString()}
            </p>
            <p className="text-ui-xs text-muted-foreground">
              {recording.storageError
                ? COMPOSER_VOICE_COPY.temporaryOnly
                : COMPOSER_VOICE_COPY.savedLocally}
            </p>
            <div className="flex flex-wrap items-center gap-1">
              {!recording.deliveredAt ? (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={props.busy}
                  onClick={() => void props.onRetry(recording.id)}
                >
                  {COMPOSER_VOICE_COPY.retry}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={props.busy}
                  onClick={() => void props.onDownloadTranscript(recording.id)}
                >
                  {COMPOSER_VOICE_COPY.downloadTranscript}
                </Button>
              )}
              {recording.deliveredAt ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={props.busy}
                  onClick={() => void props.onInsertTranscript(recording.id)}
                >
                  {COMPOSER_VOICE_COPY.insertTranscript}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={props.busy}
                onClick={() => void props.onDownload(recording.id)}
              >
                {COMPOSER_VOICE_COPY.download}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={props.busy}
                onClick={() => void props.onDelete(recording.id)}
              >
                {COMPOSER_VOICE_COPY.delete}
              </Button>
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}
