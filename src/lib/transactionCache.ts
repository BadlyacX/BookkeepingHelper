"use client";

import type { Transaction } from "./types";
import { openDb, MONTH_CACHE_STORE } from "./db";

type MonthCacheEntry = {
  month: string;
  transactions: Transaction[];
  syncedAt: string;
};

export async function cacheMonthTransactions(
  month: string,
  transactions: Transaction[]
): Promise<void> {
  const db = await openDb();
  const entry: MonthCacheEntry = { month, transactions, syncedAt: new Date().toISOString() };

  await new Promise<void>((resolve, reject) => {
    const store = db
      .transaction(MONTH_CACHE_STORE, "readwrite")
      .objectStore(MONTH_CACHE_STORE);
    const request = store.put(entry);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

export async function findCachedTransaction(id: string): Promise<Transaction | null> {
  const db = await openDb();
  const entries = await new Promise<MonthCacheEntry[]>((resolve, reject) => {
    const store = db.transaction(MONTH_CACHE_STORE, "readonly").objectStore(MONTH_CACHE_STORE);
    const request = store.getAll();
    request.onsuccess = () => resolve(request.result as MonthCacheEntry[]);
    request.onerror = () => reject(request.error);
  });
  for (const entry of entries) {
    const found = entry.transactions.find((tx) => tx.id === id);
    if (found) return found;
  }
  return null;
}

export async function getCachedMonthTransactions(
  month: string
): Promise<MonthCacheEntry | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const store = db.transaction(MONTH_CACHE_STORE, "readonly").objectStore(MONTH_CACHE_STORE);
    const request = store.get(month);
    request.onsuccess = () => resolve((request.result as MonthCacheEntry) ?? null);
    request.onerror = () => reject(request.error);
  });
}
