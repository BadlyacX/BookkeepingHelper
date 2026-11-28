"use client";

import { useEffect } from "react";
import { flushQueuedTransactions } from "@/lib/offlineQueue";

export function ServiceWorkerRegistration() {
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        .then(() => navigator.serviceWorker.ready)
        .then(() => {
          if (navigator.onLine) fetch("/new").catch(() => {});
        })
        .catch((err) => {
          console.error("Service worker registration failed:", err);
        });
    }

    const handleOnline = () => {
      flushQueuedTransactions().catch((err) => {
        console.error("Failed to flush offline queue:", err);
      });
    };

    window.addEventListener("online", handleOnline);
    if (navigator.onLine) handleOnline();

    return () => window.removeEventListener("online", handleOnline);
  }, []);

  return null;
}
