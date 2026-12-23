import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  ServerVoiceTranscriptionInput,
  ServerVoiceTranscriptionResult,
  SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS,
  VOICE_RECORDING_MAX_DURATION_MS,
  VOICE_RECORDING_SAMPLE_RATE_HZ,
} from "./server";

const decode = Schema.decodeUnknownSync(ServerVoiceTranscriptionInput);
const request = {
  provider: "codex",
  cwd: "/tmp/project",
  mimeType: "audio/wav",
  sampleRateHz: VOICE_RECORDING_SAMPLE_RATE_HZ,
  audioBase64: "UklGRjAwMDBXQVZF",
};

describe("voice recording and upload duration contracts", () => {
  it("supports at least one hour of capture while uploads remain bounded", () => {
    expect(VOICE_RECORDING_MAX_DURATION_MS).toBeGreaterThanOrEqual(3_600_000);
    expect(VOICE_RECORDING_MAX_DURATION_MS).toBeGreaterThan(
      SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS,
    );
    expect(
      decode({ ...request, durationMs: SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS }).durationMs,
    ).toBe(SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS);
  });

  it.each([
    0,
    -1,
    0.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS + 1,
    VOICE_RECORDING_MAX_DURATION_MS,
  ])("rejects invalid upload duration %s", (durationMs) => {
    expect(() => decode({ ...request, durationMs })).toThrow();
  });
});

it("encodes an empty successful transcription result", () => {
  expect(Schema.decodeUnknownSync(ServerVoiceTranscriptionResult)({ text: "" })).toEqual({
    text: "",
  });
});
