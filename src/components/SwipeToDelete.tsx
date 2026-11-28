"use client";

import { useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";

const DELETE_WIDTH = 76;
const DRAG_THRESHOLD = 6;

export function SwipeToDelete({
  href,
  onDelete,
  children,
}: {
  href?: string;
  onDelete: () => void;
  children: ReactNode;
}) {
  const router = useRouter();
  const [dragX, setDragX] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const openRef = useRef(false);
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const startXRef = useRef(0);
  const startOffsetRef = useRef(0);

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    draggingRef.current = true;
    movedRef.current = false;
    startXRef.current = e.clientX;
    startOffsetRef.current = openRef.current ? -DELETE_WIDTH : 0;
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
    }
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!draggingRef.current) return;
    const delta = e.clientX - startXRef.current;
    if (Math.abs(delta) > DRAG_THRESHOLD) movedRef.current = true;
    setDragX(Math.min(0, Math.max(-DELETE_WIDTH, startOffsetRef.current + delta)));
  }

  function endDrag() {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setIsDragging(false);
    setDragX((current) => {
      const shouldOpen = current < -DELETE_WIDTH / 2;
      openRef.current = shouldOpen;
      return shouldOpen ? -DELETE_WIDTH : 0;
    });
  }

  function handleClick(e: React.MouseEvent) {
    if (movedRef.current) {
      e.preventDefault();
      return;
    }
    if (openRef.current) {
      e.preventDefault();
      openRef.current = false;
      setDragX(0);
      return;
    }
    if (href) {
      e.preventDefault();
      router.push(href);
    }
  }

  return (
    <div className="relative overflow-hidden border-b border-gray-100 dark:border-slate-800">
      <button
        type="button"
        onClick={onDelete}
        aria-label="刪除"
        style={{ width: DELETE_WIDTH }}
        className="absolute inset-y-0 right-0 flex items-center justify-center bg-rose-600 text-white text-sm font-medium"
      >
        刪除
      </button>
      <div
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onClick={handleClick}
        style={{ transform: `translateX(${dragX}px)`, touchAction: "pan-y" }}
        className={`relative select-none cursor-pointer px-4 py-2.5 bg-white dark:bg-slate-900 ${
          isDragging ? "" : "transition-transform duration-200"
        }`}
      >
        <div className="flex items-center gap-3">{children}</div>
      </div>
    </div>
  );
}
