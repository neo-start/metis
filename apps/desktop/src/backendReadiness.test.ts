// FILE: backendReadiness.test.ts
// Purpose: Covers desktop backend readiness polling and abort behavior.
// Layer: Desktop startup tests
// Depends on: backendReadiness.ts, vitest

import { describe, expect, it, vi } from "vitest";

import {
  BackendReadinessAbortedError,
  isBackendReadinessAborted,
  waitForHttpReady,
  waitForSharedBackend,
  readSharedSession,
} from "./backendReadiness";

describe("waitForHttpReady", () => {
  it("returns once the backend reports a successful readiness response", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    await waitForHttpReady("http://127.0.0.1:3773", {
      fetchImpl,
      timeoutMs: 1_000,
      intervalMs: 0,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("supports custom readiness predicates for routes that are alive before they are ok", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302 }));

    await waitForHttpReady("http://127.0.0.1:3773", {
      fetchImpl,
      timeoutMs: 100,
      intervalMs: 0,
      path: "/",
      isReady: () => true,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "http://127.0.0.1:3773/",
      expect.objectContaining({ redirect: "manual" }),
    );
  });

  it("supports async readiness predicates for semantic health responses", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ startupReady: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ startupReady: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    await waitForHttpReady("http://127.0.0.1:3773", {
      fetchImpl,
      timeoutMs: 100,
      intervalMs: 0,
      path: "/health",
      isReady: async (response) => {
        const payload = (await response.json()) as {
          startupReady?: boolean;
        };
        return payload.startupReady === true;
      },
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("retries after a readiness request stalls past the per-request timeout", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        (_input, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener(
              "abort",
              () => {
                reject(new Error("request timed out"));
              },
              { once: true },
            );
          }) as ReturnType<typeof fetch>,
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    await waitForHttpReady("http://127.0.0.1:3773", {
      fetchImpl,
      timeoutMs: 100,
      intervalMs: 0,
      requestTimeoutMs: 1,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps observing a live backend beyond sixty seconds when no deadline is configured", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockImplementation(async () =>
          Date.now() >= 130_000
            ? new Response(null, { status: 200 })
            : new Response(null, { status: 503 }),
        );

      const readiness = waitForHttpReady("http://127.0.0.1:3773", {
        fetchImpl,
        timeoutMs: null,
        intervalMs: 1_000,
      });

      await vi.advanceTimersByTimeAsync(130_000);

      await expect(readiness).resolves.toBeUndefined();
      expect(fetchImpl).toHaveBeenCalledTimes(131);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts an in-flight readiness wait", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener(
            "abort",
            () => {
              reject(new BackendReadinessAbortedError());
            },
            { once: true },
          );
        }) as ReturnType<typeof fetch>,
    );

    const waitPromise = waitForHttpReady("http://127.0.0.1:3773", {
      fetchImpl,
      timeoutMs: 1_000,
      intervalMs: 0,
      signal: controller.signal,
    });

    controller.abort();

    await expect(waitPromise).rejects.toBeInstanceOf(BackendReadinessAbortedError);
  });

  it("recognizes aborted readiness errors", () => {
    expect(isBackendReadinessAborted(new BackendReadinessAbortedError())).toBe(true);
    expect(isBackendReadinessAborted(new Error("nope"))).toBe(false);
  });
});

describe("shared backend readiness", () => {
  it("retries a busy owned service and still requires semantic readiness", async () => {
    const wait = vi
      .fn<typeof waitForHttpReady>()
      .mockRejectedValueOnce(new Error("busy"))
      .mockResolvedValueOnce(undefined);
    const onRetry = vi.fn();
    await waitForSharedBackend("http://127.0.0.1:4785", { wait, stillOwned: () => true, onRetry });
    expect(onRetry).toHaveBeenCalledOnce();
    expect(wait).toHaveBeenCalledTimes(2);
    const retry = wait.mock.calls[1]![1]!;
    expect(retry.timeoutMs).toBeGreaterThan(15_000);
    expect(await retry.isReady!(Response.json({ startupReady: false }))).toBe(false);
    expect(await retry.isReady!(Response.json({ startupReady: true }))).toBe(true);
  });
  it("does not retry a cancelled startup or attach to a replacement", async () => {
    const wait = vi
      .fn<typeof waitForHttpReady>()
      .mockRejectedValueOnce(new BackendReadinessAbortedError())
      .mockResolvedValueOnce(undefined);
    const onRetry = vi.fn();
    await expect(
      waitForSharedBackend("http://127.0.0.1:4785", { wait, stillOwned: () => true, onRetry }),
    ).rejects.toBeInstanceOf(BackendReadinessAbortedError);
    await expect(
      waitForSharedBackend("http://127.0.0.1:4785", { wait, stillOwned: () => false, onRetry }),
    ).rejects.toThrow(/changed/);
    expect(onRetry).not.toHaveBeenCalled();
  });
});

describe("shared session lookup", () => {
  it("recovers after a busy session lookup, without retrying an expired session", async () => {
    const fetchSession = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ authenticated: true }))
      .mockResolvedValueOnce(Response.json({ authenticated: false }));
    await expect(
      readSharedSession(
        () => fetchSession("/session"),
        () => false,
      ),
    ).resolves.toBe(true);
    await expect(
      readSharedSession(
        () => fetchSession("/session"),
        () => false,
      ),
    ).resolves.toBe(false);
    expect(fetchSession).toHaveBeenCalledTimes(3);
  });
  it("does not retry a denied session", async () => {
    const fetchSession = vi.fn(async () => new Response(null, { status: 403 }));
    await expect(readSharedSession(fetchSession, () => false)).rejects.toThrow(/authentication/);
    expect(fetchSession).toHaveBeenCalledOnce();
  });
});
