"use client";

import { Suspense, useEffect, useReducer, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  calculatorReducer,
  calculatorValue,
  initialCalculatorState,
  type Operator,
} from "@/lib/calculator";
import { categoriesForType } from "@/lib/categories";
import { formatDateWithWeekday, isToday, shiftDate, todayIsoDate } from "@/lib/date";
import {
  deleteQueuedTransaction,
  getPendingOp,
  getQueuedTransaction,
  queueDelete,
  queueTransaction,
  queueUpdate,
  updateQueuedTransaction,
} from "@/lib/offlineQueue";
import { findCachedTransaction } from "@/lib/transactionCache";
import { useLandscapeSide } from "@/lib/useLandscapeSide";
import type { TransactionType } from "@/lib/categories";
import type { Transaction } from "@/lib/types";

const PENDING_PREFIX = "pending-";

type EditTarget =
  | { kind: "queued"; localId: string }
  | { kind: "synced"; base: Transaction };

async function loadEditTarget(
  editId: string
): Promise<{ target: EditTarget; tx: Transaction }> {
  if (editId.startsWith(PENDING_PREFIX)) {
    const localId = editId.slice(PENDING_PREFIX.length);
    const queued = await getQueuedTransaction(localId);
    if (!queued) throw new Error("找不到這筆紀錄(可能已經同步,請回到首頁再點一次)");
    return {
      target: { kind: "queued", localId },
      tx: {
        id: editId,
        user_id: "",
        type: queued.type,
        occurred_on: queued.occurred_on,
        amount: queued.amount,
        category: queued.category,
        note: queued.note ?? null,
        created_at: queued.queuedAt,
      },
    };
  }

  const op = await getPendingOp(editId).catch(() => null);
  if (op?.kind === "delete") throw new Error("這筆紀錄已被刪除");
  if (op?.kind === "update") return { target: { kind: "synced", base: op.tx }, tx: op.tx };

  let tx: Transaction | null = null;
  try {
    const res = await fetch(`/api/transactions/${editId}`);
    if (!res.ok) throw new Error("找不到這筆紀錄");
    tx = ((await res.json()) as { data: Transaction }).data;
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    tx = await findCachedTransaction(editId).catch(() => null);
    if (!tx) throw new Error("離線中,而且這筆紀錄還沒有存在這台裝置上");
  }
  return { target: { kind: "synced", base: tx }, tx };
}

const KEYPAD_ROWS: Array<Array<{ label: string; kind: "digit" | "op" | "decimal" | "clear" | "backspace" }>> = [
  [
    { label: "7", kind: "digit" },
    { label: "8", kind: "digit" },
    { label: "9", kind: "digit" },
    { label: "÷", kind: "op" },
    { label: "AC", kind: "clear" },
  ],
  [
    { label: "4", kind: "digit" },
    { label: "5", kind: "digit" },
    { label: "6", kind: "digit" },
    { label: "×", kind: "op" },
    { label: "⌫", kind: "backspace" },
  ],
  [
    { label: "1", kind: "digit" },
    { label: "2", kind: "digit" },
    { label: "3", kind: "digit" },
    { label: "-", kind: "op" },
  ],
  [
    { label: "00", kind: "digit" },
    { label: "0", kind: "digit" },
    { label: ".", kind: "decimal" },
    { label: "+", kind: "op" },
  ],
];

export default function NewTransactionPage() {
  return (
    <Suspense
      fallback={
        <main className="flex-1 flex items-center justify-center p-8">
          <p className="text-sm text-gray-500 dark:text-slate-400">載入中…</p>
        </main>
      }
    >
      <NewTransactionForm />
    </Suspense>
  );
}

function NewTransactionForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editId = searchParams.get("id");

  const [type, setType] = useState<TransactionType>("expense");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [occurredOn, setOccurredOn] = useState(todayIsoDate());
  const [calc, dispatch] = useReducer(calculatorReducer, initialCalculatorState);
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [loading, setLoading] = useState(!!editId);
  const [error, setError] = useState<string | null>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);
  const deletingRef = useRef(false);
  const targetRef = useRef<EditTarget | null>(null);
  // Same split as the home page: the portrait layout's lower half (keypad)
  // sits at the phone's top edge and its upper half (categories) at the
  // bottom edge, so the two swap sides with the way the phone was turned.
  const landscapeSide = useLandscapeSide();
  const landscape = landscapeSide !== null;

  const categories = categoriesForType(type);
  const amount = calculatorValue(calc);

  useEffect(() => {
    if (!editId) return;
    let cancelled = false;
    loadEditTarget(editId)
      .then(({ target, tx: data }) => {
        if (cancelled) return;
        targetRef.current = target;
        setType(data.type);
        setCategoryId(data.category);
        setNote(data.note ?? "");
        setOccurredOn(data.occurred_on);
        dispatch({ type: "set", value: data.amount });
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "載入失敗");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editId]);

  function switchType(nextType: TransactionType) {
    setType(nextType);
    setCategoryId(null);
  }

  async function handleSubmit() {
    if (submittingRef.current) return;
    if (!categoryId) {
      setError("請選擇類別");
      return;
    }
    if (!(amount > 0)) {
      setError("金額要大於 0");
      return;
    }
    submittingRef.current = true;
    setError(null);
    setSubmitting(true);

    const tx = {
      type,
      occurred_on: occurredOn,
      amount,
      category: categoryId,
      note: note || undefined,
    };

    try {
      if (!editId) {
        await queueTransaction(tx);
        router.push("/");
        router.refresh();
        return;
      }

      const target = targetRef.current;
      if (!target) {
        setError("紀錄還沒載入完成,請稍後再試一次");
        return;
      }
      if (target.kind === "queued") {
        const updated = await updateQueuedTransaction(target.localId, tx);
        if (!updated) {
          setError("這筆紀錄剛剛已經同步了,請回到首頁再點進來編輯");
          return;
        }
      } else {
        await queueUpdate(target.base, tx);
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("儲存到這台裝置失敗,請稍後再試一次");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function handleDelete() {
    if (!editId || deletingRef.current) return;
    if (!window.confirm("確定要刪除這筆紀錄嗎?")) return;

    deletingRef.current = true;
    setDeleting(true);
    setError(null);
    try {
      const target = targetRef.current;
      if (!target) {
        setError("紀錄還沒載入完成,請稍後再試一次");
        return;
      }
      if (target.kind === "queued") await deleteQueuedTransaction(target.localId);
      else await queueDelete(target.base.id);
      router.push("/");
      router.refresh();
    } catch {
      setError("刪除失敗,請稍後再試一次");
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  }

  if (loading) {
    return (
      <main className="flex-1 flex items-center justify-center p-8">
        <p className="text-sm text-gray-500 dark:text-slate-400">載入中…</p>
      </main>
    );
  }

  return (
    <main
      className={`flex flex-col w-full mx-auto bg-white dark:bg-slate-900 ${
        landscape ? "h-dvh overflow-hidden" : "flex-1 max-w-md min-h-dvh"
      }`}
    >
      <header className="shrink-0 flex items-center gap-3 px-4 py-3 border-b border-gray-100 dark:border-slate-700">
        <button
          type="button"
          onClick={() => router.back()}
          aria-label="返回"
          className="text-xl text-gray-500 dark:text-slate-400"
        >
          ←
        </button>
        <div className="flex-1 flex bg-gray-100 dark:bg-slate-800 rounded-full p-1">
          <button
            type="button"
            onClick={() => switchType("expense")}
            className={`flex-1 rounded-full py-1.5 text-sm font-medium transition ${
              type === "expense" ? "bg-indigo-600 text-white" : "text-gray-500 dark:text-slate-400"
            }`}
          >
            支出
          </button>
          <button
            type="button"
            onClick={() => switchType("income")}
            className={`flex-1 rounded-full py-1.5 text-sm font-medium transition ${
              type === "income" ? "bg-indigo-600 text-white" : "text-gray-500 dark:text-slate-400"
            }`}
          >
            收入
          </button>
        </div>
        {editId && (
          <button
            type="button"
            onClick={handleDelete}
            disabled={deleting}
            aria-label="刪除"
            className="text-xl text-rose-500 disabled:opacity-60"
          >
            🗑️
          </button>
        )}
      </header>

      <div
        className={`flex-1 min-h-0 flex ${
          // Categories come first in the DOM: reverse the row to put the keypad
          // on the left when the phone's top edge points left.
          landscapeSide === "left" ? "flex-row-reverse" : landscapeSide === "right" ? "flex-row" : "flex-col"
        }`}
      >
      <section className={landscape ? "flex-1 min-w-0 overflow-y-auto overscroll-contain" : ""}>
      <div
        className={`grid gap-y-4 px-4 py-4 ${
          landscape ? "grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))]" : "grid-cols-4"
        }`}
      >
        {categories.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setCategoryId(cat.id)}
            className="flex flex-col items-center gap-1"
          >
            <span
              className={`w-14 h-14 rounded-full flex items-center justify-center text-2xl ${cat.chipClassName} ${
                categoryId === cat.id ? "ring-2 ring-indigo-500 ring-offset-2" : ""
              }`}
            >
              {cat.emoji}
            </span>
            <span className="text-xs text-gray-600 dark:text-slate-400">{cat.label}</span>
          </button>
        ))}
      </div>
      </section>

      <section
        className={
          landscape
            ? `w-1/2 max-w-md shrink-0 flex flex-col overflow-y-auto border-gray-100 dark:border-slate-700 ${
                landscapeSide === "left" ? "border-r" : "border-l"
              }`
            : "mt-auto"
        }
      >
        <div
          className={`shrink-0 flex items-center gap-3 px-4 border-gray-100 dark:border-slate-700 ${
            landscape ? "py-2" : "py-3 border-t"
          }`}
        >
          <span className="text-2xl">
            {categoryId ? categories.find((c) => c.id === categoryId)?.emoji : "🙂"}
          </span>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="備註"
            className="flex-1 min-w-0 text-sm outline-none bg-transparent dark:text-slate-100 placeholder:dark:text-slate-500"
          />
          <span className="text-lg font-semibold tabular-nums dark:text-slate-100">
            $ {calc.display}
          </span>
        </div>

        {error && (
          <p className="shrink-0 px-4 pb-2 text-sm text-red-600 dark:text-red-400">{error}</p>
        )}

        <div className="shrink-0 flex items-center justify-between px-4 py-2 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-200">
          <button
            type="button"
            onClick={() => setOccurredOn((d) => shiftDate(d, -1))}
            aria-label="前一天"
          >
            ◀
          </button>
          <button
            type="button"
            onClick={() => dateInputRef.current?.showPicker?.()}
            className="flex items-center gap-2 text-sm font-medium"
          >
            📅 {isToday(occurredOn) ? "今日 " : ""}
            {formatDateWithWeekday(occurredOn)}
          </button>
          <input
            ref={dateInputRef}
            type="date"
            value={occurredOn}
            onChange={(e) => e.target.value && setOccurredOn(e.target.value)}
            className="sr-only"
          />
          <button
            type="button"
            onClick={() => setOccurredOn((d) => shiftDate(d, 1))}
            aria-label="後一天"
          >
            ▶
          </button>
        </div>

        <div
          className={`grid grid-cols-5 gap-px bg-indigo-100 dark:bg-slate-700 p-px ${
            // Landscape is short: let the rows share whatever height is left.
            landscape ? "flex-1 grid-rows-[repeat(4,minmax(2.5rem,1fr))]" : ""
          }`}
        >
          {KEYPAD_ROWS.map((row, rowIndex) =>
            row.map((key) => (
              <button
                key={`${rowIndex}-${key.label}`}
                type="button"
                disabled={submitting}
                onClick={() => {
                  if (key.kind === "digit") dispatch({ type: "digit", digit: key.label });
                  else if (key.kind === "decimal") dispatch({ type: "decimal" });
                  else if (key.kind === "clear") dispatch({ type: "clear" });
                  else if (key.kind === "backspace") dispatch({ type: "backspace" });
                  else dispatch({ type: "operator", operator: key.label as Operator });
                }}
                className={`${landscape ? "h-full" : "h-14"} flex items-center justify-center text-lg font-medium ${
                  key.kind === "op" || key.kind === "clear" || key.kind === "backspace"
                    ? "bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300"
                    : "bg-white dark:bg-slate-800 text-gray-800 dark:text-slate-100"
                }`}
              >
                {key.label}
              </button>
            ))
          )}
          <button
            type="button"
            disabled={submitting}
            onClick={handleSubmit}
            style={{ gridColumn: "5", gridRow: "3 / span 2" }}
            className="h-full flex items-center justify-center text-lg font-semibold bg-indigo-600 text-white disabled:opacity-60"
          >
            {submitting ? "…" : editId ? "更新" : "OK"}
          </button>
        </div>
      </section>
      </div>
    </main>
  );
}
