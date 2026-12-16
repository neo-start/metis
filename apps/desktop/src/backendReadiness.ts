// FILE: backendReadiness.ts
// Purpose: Waits for the desktop backend HTTP server to start accepting connections.
// Layer: Desktop startup utility
// Exports: waitForHttpReady, isBackendReadinessAborted, BackendReadinessAbortedError

export interface WaitForHttpReadyOptions {
  readonly timeoutMs?: number | null;
  readonly intervalMs?: number;
  readonly requestTimeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly path?: string;
  readonly isReady?: (response: Response) => boolean | Promise<boolean>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_INTERVAL_MS = 100;
const DEFAULT_REQUEST_TIMEOUT_MS = 1_000;

export class BackendReadinessAbortedError extends Error {
  constructor() {
    super("Backend readiness wait was aborted.");
    this.name = "BackendReadinessAbortedError";
  }
}

function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);

    const onAbort = () => {
      cleanup();
      reject(new BackendReadinessAbortedError());
    };

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };

    if (signal?.aborted) {
      cleanup();
      reject(new BackendReadinessAbortedError());
      return;
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function isBackendReadinessAborted(error: unknown): error is BackendReadinessAbortedError {
  return error instanceof BackendReadinessAbortedError;
}

// Poll the desktop backend until it accepts an HTTP request or the overall deadline expires.
export async function waitForHttpReady(
  baseUrl: string,
  options?: WaitForHttpReadyOptions,
): Promise<void> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const signal = options?.signal;
  const timeoutMs = options?.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs;
  const intervalMs = options?.intervalMs ?? DEFAULT_INTERVAL_MS;
  const requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const readinessPath = options?.path ?? "/";
  const isReady = options?.isReady ?? ((response: Response) => response.ok);
  const deadline = timeoutMs === null ? null : Date.now() + timeoutMs;

  for (;;) {
    if (signal?.aborted) {
      throw new BackendReadinessAbortedError();
    }

    const requestController = new AbortController();
    const requestTimeout = setTimeout(() => {
      requestController.abort();
    }, requestTimeoutMs);
    const abortRequest = () => {
      requestController.abort();
    };
    signal?.addEventListener("abort", abortRequest, { once: true });

    try {
      const response = await fetchImpl(new URL(readinessPath, baseUrl).toString(), {
        redirect: "manual",
        signal: requestController.signal,
      });
      if (await isReady(response)) {
        return;
      }
    } catch (error) {
      if (isBackendReadinessAborted(error)) {
        throw error;
      }
      if (signal?.aborted) {
        throw new BackendReadinessAbortedError();
      }
      // Retry until the backend becomes reachable or the deadline expires.
    } finally {
      clearTimeout(requestTimeout);
      signal?.removeEventListener("abort", abortRequest);
    }

    if (deadline !== null && Date.now() >= deadline) {
      throw new Error(`Timed out waiting for backend readiness at ${baseUrl}.`);
    }

    await delay(intervalMs, signal);
  }
}

// An attached service can still be finishing maintenance. Keep one bounded
// retry window and recheck ownership before waiting on the same port again.
export async function waitForSharedBackend(
  origin: string,
  options: {
    wait: typeof waitForHttpReady;
    stillOwned: () => boolean;
    onRetry: () => void;
  },
): Promise<void> {
  const readiness: WaitForHttpReadyOptions = {
    path: "/health",
    timeoutMs: 15_000,
    isReady: async (response) =>
      response.ok && ((await response.json()) as { startupReady?: boolean }).startupReady === true,
  };
  try {
    await options.wait(origin, readiness);
  } catch (error) {
    if (isBackendReadinessAborted(error) || !options.stillOwned()) throw error;
    options.onRetry();
    await options.wait(origin, {
      ...readiness,
      intervalMs: 1000,
      requestTimeoutMs: 3000,
      timeoutMs: 180_000,
    });
  }
  if (!options.stillOwned()) throw new Error("Metis service changed during startup. Reopen Metis.");
}

// A live HTTP listener can still be waiting for the SQLite connection. Retry
// only the idempotent session lookup, never the single-use pairing exchange.
export async function readSharedSession(
  fetchSession: (signal: AbortSignal) => Promise<Response>,
  stopped: () => boolean,
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    if (stopped()) throw new BackendReadinessAbortedError();
    try {
      const response = await fetchSession(AbortSignal.timeout(10_000));
      if (response.ok) {
        const state = (await response.json()) as { authenticated?: boolean };
        return state.authenticated === true;
      }
      if (response.status < 500) break;
    } catch (error) {
      if (attempt >= 2) throw error;
    }
    if (attempt >= 2) break;
    await delay(500 * (attempt + 1), undefined);
  }
  throw new Error("Shared service authentication is unavailable.");
}
