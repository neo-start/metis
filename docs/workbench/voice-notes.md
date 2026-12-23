# Long voice notes

The composer supports up to 60 minutes of continuous microphone capture. At the
limit it stops the microphone, finishes saving captured audio, and starts
transcription. The duration is based on captured samples, not elapsed wall time.

Audio is checkpointed to this device's IndexedDB every five seconds. Normal stop
and conversation navigation also preserve the remaining samples. Returning to the
same conversation exposes saved recordings even when provider login is unavailable.
Audio remains until the user explicitly deletes it, including after successful
transcription. Download audio exports a single 24 kHz, mono, PCM WAV file.

The upload limit applies to each segment, not the whole recording. Twelve stored
checkpoints form an approximately 60-second request, below the shared 120-second
and 10 MiB upload bounds. A one-hour recording produces 720 checkpoints and 60
requests; it is never encoded as one enormous base64 request. Completed transcript
segments, including empty results for silence, are saved before continuing. Retry
continues from the first unfinished segment. The complete text is assembled in
recording order; it is not summarized. Segment boundaries can affect recognition
of words spoken across a boundary; the original audio remains available.

The recovery controls provide retry, audio download, and explicit deletion. Once
transcription is complete, the transcript can also be downloaded. Navigation must
never insert a late result into a different conversation's draft. Storage failure
stops capture and preserves unsaved audio in memory for download; the UI must not
claim those bytes are saved on disk. The app warns before leaving while capture or
unsaved audio is present.

## Storage and verification limits

IndexedDB belongs to the current browser/app profile. Clearing application data
removes these recordings; they are not synced to other devices. A crash or forced
exit can lose the current uncommitted checkpoint and pending writes. Normal
navigation recovery is not a guarantee of crash-proof recording.

Backend and contract regression checks cover per-segment duration and byte bounds,
invalid duration values, empty speech results, authentication refresh, and provider
transport policy. A real provider smoke check used a short locally synthesized
speech clip, the existing Codex authentication flow, and the actual ChatGPT
transcription endpoint. It returned the complete expected sentence. This does not
constitute a real one-hour microphone or frontend recovery acceptance test.

The focused non-frontend suite has 44 passing cases. The broader contracts and
shared suites passed (277 and 869 cases, respectively). The first parallel desktop
suite encountered timeouts in four unrelated test files; all four passed in a
single-worker rerun (32 cases). That broad run aborted the server suite, so it is
not reported as a clean full-repository test pass. Frontend tests were not run:
the repository requires explicit user permission for that validation. Existing
voice test fixtures were updated for the session-based recorder API.
