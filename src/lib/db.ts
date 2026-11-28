"use client";

export const DB_NAME = "bookkeeping-helper";
export const DB_VERSION = 3;

export const PENDING_STORE = "pending-transactions";
export const PENDING_OPS_STORE = "pending-ops";
export const MONTH_CACHE_STORE = "monthly-cache";

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = connect().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available in this environment"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(PENDING_STORE)) {
        db.createObjectStore(PENDING_STORE, { keyPath: "localId" });
      }
      if (!db.objectStoreNames.contains(PENDING_OPS_STORE)) {
        db.createObjectStore(PENDING_OPS_STORE, { keyPath: "txId" });
      }
      if (!db.objectStoreNames.contains(MONTH_CACHE_STORE)) {
        db.createObjectStore(MONTH_CACHE_STORE, { keyPath: "month" });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}
