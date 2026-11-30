"use client";

import type { NewTransaction, Transaction } from "./types";
import { openDb, PENDING_OPS_STORE, PENDING_STORE } from "./db";

export type QueuedTransaction = NewTransaction & {
  localId: string;
  queuedAt: string;
};

export type PendingOp =
  | { txId: string; kind: "update"; queuedAt: string; tx: Transaction }
  | { txId: string; kind: "delete"; queuedAt: string };

function run<T>(
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const request = action(db.transaction(storeName, mode).objectStore(storeName));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      })
  );
}

export async function queueTransaction(
  tx: NewTransaction
): Promise<QueuedTransaction> {
  const queued: QueuedTransaction = {
    ...tx,
    localId: crypto.randomUUID(),
    queuedAt: new Date().toISOString(),
  };
  await run(PENDING_STORE, "readwrite", (store) => store.add(queued));
  return queued;
}

export function getQueuedTransactions(): Promise<QueuedTransaction[]> {
  return run(PENDING_STORE, "readonly", (store) => store.getAll()) as Promise<
    QueuedTransaction[]
  >;
}

export async function getQueuedTransaction(
  localId: string
): Promise<QueuedTransaction | null> {
  const found = await run(PENDING_STORE, "readonly", (store) => store.get(localId));
  return (found as QueuedTransaction | undefined) ?? null;
}

export async function updateQueuedTransaction(
  localId: string,
  tx: NewTransaction
): Promise<boolean> {
  const existing = await getQueuedTransaction(localId);
  if (!existing) return false;
  await run(PENDING_STORE, "readwrite", (store) =>
    store.put({ ...existing, ...tx, note: tx.note })
  );
  return true;
}

export async function deleteQueuedTransaction(localId: string): Promise<void> {
  await run(PENDING_STORE, "readwrite", (store) => store.delete(localId));
}

export function getPendingOps(): Promise<PendingOp[]> {
  return run(PENDING_OPS_STORE, "readonly", (store) => store.getAll()) as Promise<
    PendingOp[]
  >;
}

export async function getPendingOp(txId: string): Promise<PendingOp | null> {
  const found = await run(PENDING_OPS_STORE, "readonly", (store) => store.get(txId));
  return (found as PendingOp | undefined) ?? null;
}

export async function queueUpdate(
  base: Transaction,
  changes: NewTransaction
): Promise<void> {
  const op: PendingOp = {
    txId: base.id,
    kind: "update",
    queuedAt: new Date().toISOString(),
    tx: { ...base, ...changes, note: changes.note ?? null },
  };
  await run(PENDING_OPS_STORE, "readwrite", (store) => store.put(op));
}

export async function queueDelete(txId: string): Promise<void> {
  const op: PendingOp = { txId, kind: "delete", queuedAt: new Date().toISOString() };
  await run(PENDING_OPS_STORE, "readwrite", (store) => store.put(op));
}

async function removePendingOp(txId: string): Promise<void> {
  await run(PENDING_OPS_STORE, "readwrite", (store) => store.delete(txId));
}

export type FlushResult = {
  synced: number;
  remaining: number;
  dropped: number;
  /** Entries the server answered with an error (not network failures —
   * those are just "still offline"). They stay queued for retry. */
  failed: number;
  /** Distinct server error messages behind `failed`, for display. */
  errors: string[];
};

/** The API's `{ error }` message, or the HTTP status if there isn't one. */
async function serverError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : `HTTP ${res.status}`;
}

let inFlight: Promise<FlushResult> | null = null;

export function flushQueuedTransactions(): Promise<FlushResult> {
  if (!inFlight) {
    inFlight = doFlush().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function doFlush(): Promise<FlushResult> {
  const pending = await getQueuedTransactions();
  const ops = await getPendingOps();
  let synced = 0;
  let dropped = 0;
  let failed = 0;
  const errors = new Set<string>();

  for (const tx of pending) {
    try {
      const res = await fetch(
        "/api/transactions",
        jsonInit("POST", {
          client_id: tx.localId,
          type: tx.type,
          occurred_on: tx.occurred_on,
          amount: tx.amount,
          category: tx.category,
          note: tx.note,
        })
      );
      if (!res.ok) {
        failed += 1;
        errors.add(await serverError(res));
        continue;
      }
      await deleteQueuedTransaction(tx.localId);
      synced += 1;
    } catch {
    }
  }

  for (const op of ops) {
    try {
      const res =
        op.kind === "delete"
          ? await fetch(`/api/transactions/${op.txId}`, { method: "DELETE" })
          : await fetch(
              `/api/transactions/${op.txId}`,
              jsonInit("PATCH", {
                type: op.tx.type,
                occurred_on: op.tx.occurred_on,
                amount: op.tx.amount,
                category: op.tx.category,
                note: op.tx.note,
              })
            );

      if (res.status === 404) {
        await removePendingOp(op.txId);
        if (op.kind === "delete") synced += 1;
        else dropped += 1;
        continue;
      }
      if (!res.ok) {
        failed += 1;
        errors.add(await serverError(res));
        continue;
      }
      await removePendingOp(op.txId);
      synced += 1;
    } catch {
    }
  }

  return {
    synced,
    dropped,
    failed,
    errors: [...errors],
    remaining: pending.length + ops.length - synced - dropped,
  };
}
