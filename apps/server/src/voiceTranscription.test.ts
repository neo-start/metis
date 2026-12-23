// FILE: voiceTranscription.test.ts
// Purpose: Verifies ChatGPT-session voice transcription behavior without contacting OpenAI.
// Layer: Server test
// Exports: Vitest cases
// Depends on: voiceTranscription utility and mocked fetch responses.

import {
  SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES,
  SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS,
  VOICE_RECORDING_SAMPLE_RATE_HZ,
  type ServerVoiceTranscriptionInput,
} from "@synara/contracts";
import { outboundHttp, type OutboundHttpResponse } from "@synara/shared/outboundHttp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { transcribeVoiceWithChatGptSession } from "./voiceTranscription";

const WAV_BASE64 = Buffer.from("RIFF0000WAVE", "ascii").toString("base64");

const baseRequest: ServerVoiceTranscriptionInput = {
  provider: "codex",
  cwd: "/tmp/project",
  mimeType: "audio/wav",
  sampleRateHz: 24_000,
  durationMs: 1_000,
  audioBase64: WAV_BASE64,
};

function outboundJson(body: unknown, status = 200): OutboundHttpResponse {
  return {
    status,
    headers: new Headers({ "content-type": "application/json" }),
    body: new TextEncoder().encode(JSON.stringify(body)),
    url: "https://chatgpt.com/backend-api/transcribe",
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("transcribeVoiceWithChatGptSession", () => {
  it("accepts explicitly empty text for a silent segment", async () => {
    vi.spyOn(outboundHttp, "request").mockResolvedValue(outboundJson({ text: "" }));
    await expect(
      transcribeVoiceWithChatGptSession({
        request: baseRequest,
        resolveAuth: async () => ({ token: "test-token" }),
      }),
    ).resolves.toEqual({ text: "" });
  });
  it("accepts a full 120-second PCM segment within the bounded upload budget", async () => {
    const audio = Buffer.alloc(
      44 +
        (SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS / 1_000) * VOICE_RECORDING_SAMPLE_RATE_HZ * 2,
    );
    audio.write("RIFF", 0);
    audio.write("WAVE", 8);
    const request = vi
      .spyOn(outboundHttp, "request")
      .mockResolvedValue(outboundJson({ text: "complete segment" }));
    await expect(
      transcribeVoiceWithChatGptSession({
        request: {
          ...baseRequest,
          durationMs: SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS,
          audioBase64: audio.toString("base64"),
        },
        resolveAuth: async () => ({ token: "test-token" }),
      }),
    ).resolves.toEqual({ text: "complete segment" });
    expect(request).toHaveBeenCalledOnce();
    expect(audio.byteLength).toBeLessThan(SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES);
  });

  it.each([
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    SERVER_VOICE_TRANSCRIPTION_MAX_DURATION_MS + 1,
  ])("rejects invalid segment duration %s before authentication or upload", async (durationMs) => {
    const resolveAuth = vi.fn(async () => ({ token: "test-token" }));
    const request = vi.spyOn(outboundHttp, "request");
    await expect(
      transcribeVoiceWithChatGptSession({ request: { ...baseRequest, durationMs }, resolveAuth }),
    ).rejects.toThrow(/segments/u);
    expect(resolveAuth).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects an oversized segment without requesting credentials", async () => {
    const audio = Buffer.alloc(SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES + 1);
    audio.write("RIFF", 0);
    audio.write("WAVE", 8);
    const resolveAuth = vi.fn(async () => ({ token: "test-token" }));
    await expect(
      transcribeVoiceWithChatGptSession({
        request: { ...baseRequest, audioBase64: audio.toString("base64") },
        resolveAuth,
      }),
    ).rejects.toThrow("Voice transcription segments are limited to 10 MB.");
    expect(resolveAuth).not.toHaveBeenCalled();
  });
  it("uses the ChatGPT transcription backend", async () => {
    const request = vi
      .spyOn(outboundHttp, "request")
      .mockResolvedValue(outboundJson({ text: "hello" }));

    await transcribeVoiceWithChatGptSession({
      request: baseRequest,
      resolveAuth: async () => ({ token: "chatgpt-token" }),
    });

    const outbound = request.mock.calls[0]?.[0];
    expect(outbound?.url).toBe("https://chatgpt.com/backend-api/transcribe");
    expect(new TextDecoder().decode(outbound?.body as Uint8Array)).not.toContain('name="model"');
  });

  it("refreshes the ChatGPT session once when the upload is unauthorized", async () => {
    const request = vi
      .spyOn(outboundHttp, "request")
      .mockResolvedValueOnce(outboundJson({}, 401))
      .mockResolvedValueOnce(outboundJson({ text: "hello" }));
    const resolveAuth = vi.fn(async (refreshToken: boolean) => ({
      token: refreshToken ? "fresh-chatgpt-token" : "stale-chatgpt-token",
    }));

    await transcribeVoiceWithChatGptSession({
      request: baseRequest,
      resolveAuth,
    });

    expect(resolveAuth).toHaveBeenNthCalledWith(1, false);
    expect(resolveAuth).toHaveBeenNthCalledWith(2, true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects a provider-returned transcription origin before forwarding the token", async () => {
    await expect(
      transcribeVoiceWithChatGptSession({
        request: baseRequest,
        resolveAuth: async () => ({
          token: "chatgpt-token",
          transcriptionUrl: "https://attacker.example/transcribe",
        }),
      }),
    ).rejects.toThrow(/not allowed/u);
  });
});
