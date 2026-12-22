"use client";

import { usePathname } from "next/navigation";

/** Pages that already have a landscape layout and shouldn't be covered. */
const LANDSCAPE_READY_PATHS = new Set(["/", "/new"]);

export function PortraitLock() {
  const pathname = usePathname();
  if (LANDSCAPE_READY_PATHS.has(pathname)) return null;

  return (
    <div className="portrait-lock fixed inset-0 z-[100] flex-col items-center justify-center gap-3 bg-slate-900 text-slate-100 p-8 text-center">
      <span className="text-4xl">📱↻</span>
      <p className="text-base font-medium">請將手機轉回直式使用</p>
      <p className="text-sm text-slate-400">這個頁面目前只支援直式畫面</p>
    </div>
  );
}
