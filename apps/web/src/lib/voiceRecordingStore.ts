// FILE: voiceRecordingStore.ts
// Purpose: Checkpoints voice recordings locally and reads bounded transcription segments.
// Layer: Browser storage adapter

import { VOICE_RECORDING_SAMPLE_RATE_HZ } from "@synara/contracts";

import { awaitIdbRequest, openIndexedDbDatabase, waitForIdbTransaction } from "./indexedDb";
import { writeWavHeader } from "./voiceRecorderEncoding";
import type { VoiceRecordingPayload } from "./voiceRecorder";

const DATABASE_NAME = "synara-voice-recordings";
const STORE_NAME = "recordings";
export const VOICE_RECORDING_CHECKPOINT_MS = 5_000;
const CHECKPOINTS_PER_SEGMENT = 12;
const WAV_HEADER_BYTES = 44;
const STORAGE_OPERATION_TIMEOUT_MS = 10_000;

export interface VoiceRecordingSession {
  readonly id: string;
  readonly threadId: string;
  readonly createdAt: number;
  readonly durationMs: number;
  readonly chunkCount: number;
  readonly storageError: string | null;
  readonly deliveredAt: number | null;
}

type SessionRecord = VoiceRecordingSession & { key: string; kind: "session" };
type ChunkRecord = { key: string; kind: "chunk"; blob: Blob };
type TranscriptRecord = { key: string; kind: "transcript"; text: string };
type StoredRecord = SessionRecord | ChunkRecord | TranscriptRecord;

// Only failed writes stay in memory. Successful checkpoints release their Blob.
// This fallback lets the user download audio after quota/storage failure without
// claiming that it will survive closing the app.
const unsavedRecords = new Map<string, StoredRecord>();

export function hasUnsavedVoiceRecordingAudio(): boolean {
  return [...unsavedRecords.values()].some((record) => record.kind === "chunk");
}

function sessionKey(id: string): string {
  return `session:${id}`;
}

function chunkKey(id: string, index: number): string {
  return `chunk:${id}:${index.toString().padStart(6, "0")}`;
}

function transcriptKey(id: string, index: number): string {
  return `transcript:${id}:${index.toString().padStart(6, "0")}`;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      reject(new Error("Opening local recording storage timed out."));
    }, STORAGE_OPERATION_TIMEOUT_MS);
    void openIndexedDbDatabase({
      name: DATABASE_NAME,
      version: 1,
      storeName: STORE_NAME,
      keyPath: "key",
      label: "voice recording database",
    }).then(
      (database) => {
        if (settled) {
          database.close();
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(database);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function waitForVoiceTransaction(transaction: IDBTransaction): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      try {
        transaction.abort();
      } catch {
        // Already completed.
      }
      reject(new Error("Local recording storage timed out."));
    }, STORAGE_OPERATION_TIMEOUT_MS);
  });
  return Promise.race([
    waitForIdbTransaction(transaction, "Voice recording storage"),
    deadline,
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

async function writeRecords(
  records: readonly StoredRecord[],
  sessionUpdate?: { id: string; apply: (current: SessionRecord) => SessionRecord },
): Promise<SessionRecord | null> {
  const resources: { database: IDBDatabase | null; transaction: IDBTransaction | null } = {
    database: null,
    transaction: null,
  };
  let updatedSession: SessionRecord | null = null;
  let expired = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutError = new Error(
    "Saving the recording timed out. Download the retained audio before closing this page.",
  );
  const operation = (async () => {
    const opened = await openDatabase();
    // IndexedDB open cannot be cancelled. A late open must never start writes.
    if (expired) {
      opened.close();
      throw timeoutError;
    }
    resources.database = opened;
    const pending = opened.transaction(STORE_NAME, "readwrite");
    resources.transaction = pending;
    const completion = waitForIdbTransaction(pending, "Voice recording storage");
    const store = pending.objectStore(STORE_NAME);
    if (sessionUpdate) {
      const read = store.get(sessionKey(sessionUpdate.id));
      read.addEventListener("success", () => {
        const current = read.result as StoredRecord | undefined;
        // A delayed checkpoint may follow an explicit delete in another view.
        // Make the existence check and every write part of this same transaction.
        if (current?.kind !== "session") return;
        updatedSession = sessionUpdate.apply(current);
        for (const record of records) store.put(record);
        store.put(updatedSession);
      });
    } else {
      for (const record of records) store.put(record);
    }
    await completion;
  })();
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true;
      try {
        resources.transaction?.abort();
      } catch {
        // A completed transaction cannot be aborted.
      }
      reject(timeoutError);
    }, STORAGE_OPERATION_TIMEOUT_MS);
  });
  try {
    await Promise.race([operation, deadline]);
    return updatedSession;
  } finally {
    if (timer !== null) clearTimeout(timer);
    resources.database?.close();
  }
}

async function readRecord(key: string): Promise<StoredRecord | undefined> {
  const unsaved = unsavedRecords.get(key);
  if (unsaved) return unsaved;
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const completion = waitForVoiceTransaction(transaction);
    const [record] = await Promise.all([
      awaitIdbRequest(
        transaction.objectStore(STORE_NAME).get(key),
        "Could not read the recording.",
      ),
      completion,
    ]);
    return record as StoredRecord | undefined;
  } finally {
    database.close();
  }
}

function sessionRecord(session: VoiceRecordingSession): SessionRecord {
  return { ...session, key: sessionKey(session.id), kind: "session" };
}

export async function createVoiceRecording(threadId: string): Promise<VoiceRecordingSession> {
  const session: VoiceRecordingSession = {
    id: crypto.randomUUID(),
    threadId,
    createdAt: Date.now(),
    durationMs: 0,
    chunkCount: 0,
    storageError: null,
    deliveredAt: null,
  };
  // Fail before opening the microphone if durable storage is unavailable.
  await writeRecords([sessionRecord(session)]);
  return session;
}

// Stage before queuing a write, so every captured chunk is immediately
// discoverable for recovery even if an earlier IndexedDB operation stalls.
export function stageVoiceRecordingChunk(
  previous: VoiceRecordingSession,
  blob: Blob,
): VoiceRecordingSession {
  const chunk: ChunkRecord = {
    key: chunkKey(previous.id, previous.chunkCount),
    kind: "chunk",
    blob,
  };
  const session: VoiceRecordingSession = {
    ...previous,
    durationMs:
      previous.durationMs +
      ((blob.size - WAV_HEADER_BYTES) / (VOICE_RECORDING_SAMPLE_RATE_HZ * 2)) * 1_000,
    chunkCount: previous.chunkCount + 1,
  };
  unsavedRecords.set(chunk.key, chunk);
  unsavedRecords.set(sessionKey(session.id), sessionRecord(session));
  return session;
}

export async function persistVoiceRecordingChunk(
  staged: VoiceRecordingSession,
): Promise<VoiceRecordingSession> {
  const key = sessionKey(staged.id);
  const current = unsavedRecords.get(key);
  const latest = current?.kind === "session" ? current : staged;
  if (latest.storageError) return latest;
  const chunk = unsavedRecords.get(chunkKey(staged.id, staged.chunkCount - 1));
  if (chunk?.kind !== "chunk") return latest;
  try {
    await writeRecords([chunk], {
      id: staged.id,
      apply: (current) => ({
        ...(current.chunkCount > staged.chunkCount ? current : sessionRecord(staged)),
        deliveredAt: current.deliveredAt ?? staged.deliveredAt,
      }),
    });
    unsavedRecords.delete(chunk.key);
    const pending = unsavedRecords.get(key);
    // Never discard newer metadata staged while this write was in flight.
    if (pending?.kind === "session") {
      if (
        pending.chunkCount === staged.chunkCount &&
        !pending.storageError &&
        pending.deliveredAt === staged.deliveredAt
      ) {
        unsavedRecords.delete(key);
      }
      return pending;
    }
    return staged;
  } catch (error) {
    // Explicit deletion removes the staged chunk as well. A late failed write
    // must not recreate its recovery metadata after that deletion committed.
    if (!unsavedRecords.has(chunk.key)) return latest;
    const pending = unsavedRecords.get(key);
    const failed = {
      ...(pending?.kind === "session" ? pending : latest),
      storageError: error instanceof Error ? error.message : "Could not save the recording.",
    };
    unsavedRecords.set(key, sessionRecord(failed));
    return failed;
  }
}

export async function listVoiceRecordings(threadId: string): Promise<VoiceRecordingSession[]> {
  const records = new Map<string, VoiceRecordingSession>();
  let database: IDBDatabase | null = null;
  try {
    database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, "readonly");
    const completion = waitForVoiceTransaction(transaction);
    const [sessions] = await Promise.all([
      awaitIdbRequest(
        transaction.objectStore(STORE_NAME).getAll(IDBKeyRange.bound("session:", "session:\uffff")),
        "Could not list the recordings.",
      ),
      completion,
    ]);
    for (const record of sessions as SessionRecord[]) records.set(record.id, record);
  } catch (error) {
    if (
      ![...unsavedRecords.values()].some(
        (record) => record.kind === "session" && record.threadId === threadId,
      )
    ) {
      throw error;
    }
  } finally {
    database?.close();
  }
  for (const record of unsavedRecords.values()) {
    if (record.kind === "session") records.set(record.id, record);
  }
  return [...records.values()]
    .filter((session) => session.threadId === threadId && session.chunkCount > 0)
    .toSorted((left, right) => right.createdAt - left.createdAt);
}

export function getVoiceRecordingSegmentCount(session: VoiceRecordingSession): number {
  return Math.ceil(session.chunkCount / CHECKPOINTS_PER_SEGMENT);
}

async function readVoiceRecordingChunks(
  session: VoiceRecordingSession,
  first: number,
  end: number,
): Promise<Blob[]> {
  const blobs: Blob[] = [];
  for (let index = first; index < end; index += 1) {
    const record = await readRecord(chunkKey(session.id, index));
    if (record?.kind !== "chunk") {
      throw new Error("A saved audio segment is missing. The recording has not been deleted.");
    }
    blobs.push(record.blob);
  }
  return blobs;
}

function combineWavChunks(chunks: readonly Blob[]): Blob {
  const dataBytes = chunks.reduce((total, chunk) => total + chunk.size - WAV_HEADER_BYTES, 0);
  const header = new ArrayBuffer(WAV_HEADER_BYTES);
  writeWavHeader(new DataView(header), dataBytes / 2, VOICE_RECORDING_SAMPLE_RATE_HZ);
  return new Blob([header, ...chunks.map((chunk) => chunk.slice(WAV_HEADER_BYTES))], {
    type: "audio/wav",
  });
}

export async function readVoiceRecordingSegment(
  session: VoiceRecordingSession,
  index: number,
): Promise<VoiceRecordingPayload> {
  if (!Number.isInteger(index) || index < 0 || index >= getVoiceRecordingSegmentCount(session)) {
    throw new Error("The requested recording segment does not exist.");
  }
  const first = index * CHECKPOINTS_PER_SEGMENT;
  const chunks = await readVoiceRecordingChunks(
    session,
    first,
    Math.min(session.chunkCount, first + CHECKPOINTS_PER_SEGMENT),
  );
  const blob = combineWavChunks(chunks);
  const audioBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      if (typeof reader.result !== "string") {
        reject(new Error("Failed to read recorded audio."));
        return;
      }
      resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    });
    reader.addEventListener("error", () =>
      reject(reader.error ?? new Error("Failed to read recorded audio.")),
    );
    reader.readAsDataURL(blob);
  });
  return {
    audioBase64,
    mimeType: "audio/wav",
    sampleRateHz: VOICE_RECORDING_SAMPLE_RATE_HZ,
    durationMs: Math.round(
      ((blob.size - WAV_HEADER_BYTES) / (VOICE_RECORDING_SAMPLE_RATE_HZ * 2)) * 1_000,
    ),
  };
}

export async function readVoiceRecordingTranscript(
  id: string,
  index: number,
): Promise<string | null> {
  const record = await readRecord(transcriptKey(id, index));
  return record?.kind === "transcript" ? record.text : null;
}

export async function saveVoiceRecordingTranscript(
  id: string,
  index: number,
  text: string,
): Promise<void> {
  const record: TranscriptRecord = { key: transcriptKey(id, index), kind: "transcript", text };
  unsavedRecords.set(record.key, record);
  const durable = await writeRecords([record], { id, apply: (current) => current });
  unsavedRecords.delete(record.key);
  if (!durable) throw new Error("The saved recording no longer exists.");
}

export async function markVoiceRecordingDelivered(id: string): Promise<void> {
  const record = await readRecord(sessionKey(id));
  if (record?.kind !== "session") throw new Error("The saved recording does not exist.");
  const updated = { ...record, deliveredAt: Date.now() };
  unsavedRecords.set(updated.key, updated);
  const durable = await writeRecords([], {
    id,
    apply: (current) => ({ ...current, deliveredAt: updated.deliveredAt }),
  });
  if (!durable) {
    unsavedRecords.delete(updated.key);
    throw new Error("The saved recording no longer exists.");
  }
  // Marking a transcript delivered must not claim uncommitted audio exists on
  // disk or remove the metadata needed to download its in-memory tail.
  if (!updated.storageError && durable.chunkCount >= updated.chunkCount) {
    unsavedRecords.delete(updated.key);
  }
}

export async function exportVoiceRecordingWav(id: string): Promise<Blob> {
  const record = await readRecord(sessionKey(id));
  if (record?.kind !== "session") throw new Error("The saved recording does not exist.");
  return combineWavChunks(await readVoiceRecordingChunks(record, 0, record.chunkCount));
}

export async function deleteVoiceRecording(id: string): Promise<void> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const completion = waitForVoiceTransaction(transaction);
    const store = transaction.objectStore(STORE_NAME);
    store.delete(sessionKey(id));
    for (const prefix of [`chunk:${id}:`, `transcript:${id}:`]) {
      store.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
    }
    await completion;
    for (const key of unsavedRecords.keys()) {
      if (
        key === sessionKey(id) ||
        key.startsWith(`chunk:${id}:`) ||
        key.startsWith(`transcript:${id}:`)
      ) {
        unsavedRecords.delete(key);
      }
    }
  } finally {
    database.close();
  }
}
