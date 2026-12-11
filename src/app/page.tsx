"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import {
  deleteQueuedTransaction,
  flushQueuedTransactions,
  getPendingOps,
  getQueuedTransactions,
  queueDelete,
  type FlushResult,
} from "@/lib/offlineQueue";
import { cacheMonthTransactions, getCachedMonthTransactions } from "@/lib/transactionCache";
import { findCategory, type TransactionType } from "@/lib/categories";
import {
  currentMonth,
  formatMonthLabel,
  isoDateToMonth,
  remainingDaysInMonth,
  shiftMonth,
} from "@/lib/date";
import type { Transaction } from "@/lib/types";
import { signOut } from "@/app/login/actions";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SwipeToDelete } from "@/components/SwipeToDelete";
import { useLandscapeSide } from "@/lib/useLandscapeSide";

function groupByDate<T extends { occurred_on: string }>(transactions: T[]): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const tx of transactions) {
    const list = groups.get(tx.occurred_on) ?? [];
    list.push(tx);
    groups.set(tx.occurred_on, list);
  }
  return Array.from(groups.entries());
}

function formatAmount(n: number): string {
  return n.toLocaleString("zh-Hant");
}

const EXPENSE_COLOR = "#008ae0";
const INCOME_COLOR = "#ca8a04";
const NEGATIVE_COLOR = "#dc2626";
const INCLUDE_WEEKENDS_KEY = "dailyBudgetIncludeWeekends";

function donutBackground(totalExpense: number, totalIncome: number): string {
  if (totalIncome <= 0) return totalExpense > 0 ? EXPENSE_COLOR : "#e5e7eb";
  const ratio = Math.min(totalExpense / totalIncome, 1);
  const angle = ratio * 360;
  return `conic-gradient(${EXPENSE_COLOR} 0deg ${angle}deg, ${INCOME_COLOR} ${angle}deg 360deg)`;
}

type DisplayTransaction = Transaction & { pending?: boolean; localId?: string };
type SyncMessage = { text: string; error: boolean };

/** What went wrong in a sync, for the status line — server errors are
 * shown verbatim so a broken deploy / missing migration / expired
 * session is visible on the phone instead of rows just sitting at
 * 待同步. Null when there's nothing to report. */
function flushProblems(r: FlushResult): string | null {
  const parts: string[] = [];
  if (r.failed > 0) parts.push(`${r.failed} 筆同步失敗:${r.errors.join("、")}`);
  if (r.dropped > 0) parts.push(`${r.dropped} 筆修改因紀錄已在其他裝置刪除而略過`);
  return parts.length > 0 ? parts.join(";") : null;
}
type LoadResult = { data: DisplayTransaction[]; offline: boolean; syncedAt: string | null };

async function mergePending(
  month: string,
  serverData: DisplayTransaction[]
): Promise<DisplayTransaction[]> {
  const [queued, ops] = await Promise.all([
    getQueuedTransactions().catch(() => []),
    getPendingOps().catch(() => []),
  ]);

  const opIds = new Set(ops.map((op) => op.txId));
  const data: DisplayTransaction[] = serverData.filter((tx) => !opIds.has(tx.id));
  for (const op of ops) {
    if (op.kind === "update" && isoDateToMonth(op.tx.occurred_on) === month) {
      data.push({ ...op.tx, pending: true });
    }
  }

  const stored = new Set(serverData.map((tx) => tx.client_id).filter(Boolean));
  const pending: DisplayTransaction[] = queued
    .filter((q) => isoDateToMonth(q.occurred_on) === month && !stored.has(q.localId))
    .map((q) => ({
      id: `pending-${q.localId}`,
      user_id: "",
      type: q.type,
      occurred_on: q.occurred_on,
      amount: q.amount,
      category: q.category,
      note: q.note ?? null,
      created_at: q.queuedAt,
      pending: true,
      localId: q.localId,
    }));

  return [...pending, ...data].sort(
    (a, b) => b.occurred_on.localeCompare(a.occurred_on) || b.created_at.localeCompare(a.created_at)
  );
}

async function quickLoadMonth(month: string): Promise<DisplayTransaction[]> {
  const cached = await getCachedMonthTransactions(month).catch(() => null);
  return mergePending(month, cached?.transactions ?? []);
}

async function loadMonth(month: string): Promise<LoadResult> {
  let base: { data: DisplayTransaction[]; offline: boolean; syncedAt: string | null };
  try {
    const res = await fetch(`/api/transactions?month=${month}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const data: Transaction[] = body.data ?? [];
    cacheMonthTransactions(month, data).catch(() => {});
    base = { data, offline: false, syncedAt: null };
  } catch {
    const cached = await getCachedMonthTransactions(month).catch(() => null);
    base = { data: cached?.transactions ?? [], offline: true, syncedAt: cached?.syncedAt ?? null };
  }

  const data = await mergePending(month, base.data);
  return { ...base, data };
}

export default function Home() {
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [authFailed, setAuthFailed] = useState(false);
  const deletingIdsRef = useRef<Set<string>>(new Set());
  const [transactions, setTransactions] = useState<DisplayTransaction[]>([]);
  const [month, setMonth] = useState(currentMonth());
  const [menuOpen, setMenuOpen] = useState(false);
  const [syncMessage, setSyncMessage] = useState<SyncMessage | null>(null);
  const [showDailyBudget, setShowDailyBudget] = useState(false);
  const [includeWeekends, setIncludeWeekends] = useState(() => {
    try {
      return localStorage.getItem(INCLUDE_WEEKENDS_KEY) !== "false";
    } catch {
      return true;
    }
  });
  const [breakdownType, setBreakdownType] = useState<TransactionType | null>(null);
  const [offline, setOffline] = useState(false);
  const [cacheSyncedAt, setCacheSyncedAt] = useState<string | null>(null);
  // Landscape splits the page in two: the transaction list sits at the
  // phone's top edge and the donut summary at its bottom edge, so which
  // side each lands on follows the way the phone was turned.
  const landscapeSide = useLandscapeSide();
  const landscape = landscapeSide !== null;

  useEffect(() => {
    const supabase = createClient();
    let settled = false;

    function fail() {
      if (settled) return;
      settled = true;
      let alreadyRedirected = false;
      try {
        alreadyRedirected = sessionStorage.getItem("auth-redirected") === "1";
      } catch {}
      if (navigator.onLine && !alreadyRedirected) {
        try {
          sessionStorage.setItem("auth-redirected", "1");
        } catch {}
        window.location.replace("/login");
        return;
      }
      setAuthFailed(true);
    }

    const timer = setTimeout(fail, 8000);

    supabase.auth
      .getSession()
      .then(({ data }) => {
        const email = data.session?.user.email;
        if (!email) return fail();
        settled = true;
        try {
          sessionStorage.removeItem("auth-redirected");
        } catch {}
        setAuthFailed(false);
        setUserEmail(email);
      })
      .catch(fail);

    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") window.location.replace("/login");
    });

    return () => {
      clearTimeout(timer);
      sub.subscription.unsubscribe();
    };
  }, []);

  function handleToggleWeekends(value: boolean) {
    setIncludeWeekends(value);
    try {
      localStorage.setItem(INCLUDE_WEEKENDS_KEY, String(value));
    } catch {
    }
  }

  useEffect(() => {
    if (!userEmail) return;
    let cancelled = false;
    let running = false;
    let rerun = false;
    let lastRun = 0;

    async function run() {
      if (running) {
        rerun = true;
        return;
      }
      running = true;
      try {
        const quick = await quickLoadMonth(month);
        if (cancelled) return;
        setTransactions(quick);

        const result = await loadMonth(month);
        if (cancelled) return;
        setTransactions(result.data);
        setOffline(result.offline);
        if (result.offline) setCacheSyncedAt(result.syncedAt);

        if (!result.offline) {
          const flush = await flushQueuedTransactions();
          if (cancelled) return;
          // Also clears an earlier error once a later sync goes through.
          const problems = flushProblems(flush);
          setSyncMessage(problems ? { text: problems, error: flush.failed > 0 } : null);
          if (flush.synced === 0 && flush.dropped === 0) return;
          const after = await loadMonth(month);
          if (!cancelled) setTransactions(after.data);
        }
      } finally {
        running = false;
        lastRun = Date.now();
        if (rerun && !cancelled) {
          rerun = false;
          void run();
        }
      }
    }

    void run();

    function handleVisible() {
      if (document.visibilityState === "visible" && Date.now() - lastRun > 5000) void run();
    }
    function handleOnline() {
      void run();
    }
    document.addEventListener("visibilitychange", handleVisible);
    window.addEventListener("online", handleOnline);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisible);
      window.removeEventListener("online", handleOnline);
    };
  }, [userEmail, month]);

  const { totalExpense, totalIncome } = useMemo(() => {
    let totalExpense = 0;
    let totalIncome = 0;
    for (const tx of transactions) {
      if (tx.type === "expense") totalExpense += tx.amount;
      else totalIncome += tx.amount;
    }
    return { totalExpense, totalIncome };
  }, [transactions]);

  const breakdown = useMemo(() => {
    if (!breakdownType) return [];
    const total = breakdownType === "expense" ? totalExpense : totalIncome;
    if (total <= 0) return [];
    const sums = new Map<string, number>();
    for (const tx of transactions) {
      if (tx.type !== breakdownType) continue;
      sums.set(tx.category, (sums.get(tx.category) ?? 0) + tx.amount);
    }
    return Array.from(sums.entries())
      .map(([id, amount]) => ({
        id,
        amount,
        percent: Math.round((amount / total) * 1000) / 10,
        category: findCategory(breakdownType, id),
      }))
      .filter((row) => row.percent > 0)
      .sort((a, b) => b.amount - a.amount);
  }, [breakdownType, transactions, totalExpense, totalIncome]);

  const balance = totalIncome - totalExpense;
  const dayGroups = useMemo(() => groupByDate(transactions), [transactions]);
  const remainingDays = remainingDaysInMonth(month, includeWeekends);
  const dailyBudget = remainingDays > 0 ? balance / remainingDays : 0;

  async function refresh() {
    const result = await loadMonth(month);
    setTransactions(result.data);
    setOffline(result.offline);
    if (result.offline) setCacheSyncedAt(result.syncedAt);
  }

  async function handleSync() {
    const flush = await flushQueuedTransactions();
    const { synced, remaining, dropped } = flush;
    const problems = flushProblems(flush);
    setSyncMessage({
      text:
        synced === 0 && remaining === 0 && dropped === 0
          ? "沒有待同步的離線紀錄"
          : `已同步 ${synced} 筆` +
            (remaining > 0 ? `,還有 ${remaining} 筆待同步` : "") +
            (problems ? `;${problems}` : ""),
      error: flush.failed > 0,
    });
    await refresh();
  }

  async function handleDeleteTransaction(tx: DisplayTransaction) {
    if (deletingIdsRef.current.has(tx.id)) return;
    if (!window.confirm("確定要刪除這筆紀錄嗎?")) return;
    if (deletingIdsRef.current.has(tx.id)) return;
    deletingIdsRef.current.add(tx.id);

    try {
      if (tx.pending && tx.localId) {
        await deleteQueuedTransaction(tx.localId);
        await refresh();
        return;
      }

      try {
        await queueDelete(tx.id);
      } catch {
        setSyncMessage({ text: "刪除失敗,無法寫入這台裝置的儲存空間", error: true });
        return;
      }
      await refresh();
      if (navigator.onLine) {
        const flush = await flushQueuedTransactions();
        const problems = flushProblems(flush);
        if (problems) setSyncMessage({ text: problems, error: flush.failed > 0 });
        if (flush.synced > 0) await refresh();
      }
    } finally {
      deletingIdsRef.current.delete(tx.id);
    }
  }

  if (!userEmail) {
    return (
      <main className="flex-1 flex flex-col items-center justify-center gap-3 p-8">
        <p className="text-sm text-gray-500 dark:text-slate-400">
          {authFailed ? "無法確認登入狀態" : "載入中…"}
        </p>
        {authFailed && (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-lg bg-gray-100 dark:bg-slate-700 dark:text-slate-100 px-4 py-2 text-sm font-medium"
            >
              重試
            </button>
            <a
              href="/login"
              className="rounded-lg bg-indigo-600 text-white px-4 py-2 text-sm font-medium"
            >
              重新登入
            </a>
          </div>
        )}
      </main>
    );
  }

  return (
    <main
      className={`flex flex-col w-full mx-auto bg-white dark:bg-slate-900 h-dvh overflow-hidden relative ${
        landscape ? "" : "max-w-md"
      }`}
    >
      <header className="shrink-0 flex items-center gap-3 px-4 py-3 border-b border-gray-100 dark:border-slate-700 relative">
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-label="選單"
          className="text-xl text-gray-500 dark:text-slate-400"
        >
          ☰
        </button>
        <div className="flex-1 flex items-center justify-center gap-3">
          <button type="button" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
            ◀
          </button>
          <span className="font-medium dark:text-slate-100">{formatMonthLabel(month)}</span>
          <button type="button" onClick={() => setMonth((m) => shiftMonth(m, 1))}>
            ▶
          </button>
        </div>
        <ThemeToggle />

        {menuOpen && (
          <div className="absolute top-full left-4 mt-1 w-56 bg-white dark:bg-slate-800 border border-gray-100 dark:border-slate-700 rounded-lg shadow-lg z-20 py-2 text-sm">
            <p className="px-3 py-1.5 text-gray-500 dark:text-slate-400 truncate">{userEmail}</p>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                handleSync();
              }}
              className="w-full text-left px-3 py-1.5 hover:bg-gray-50 dark:hover:bg-slate-700 dark:text-slate-200"
            >
              手動同步離線紀錄
            </button>
            <form action={signOut}>
              <button
                type="submit"
                className="w-full text-left px-3 py-1.5 hover:bg-gray-50 dark:hover:bg-slate-700 text-red-600 dark:text-red-400"
              >
                登出
              </button>
            </form>
          </div>
        )}
      </header>

      <div
        className={`flex-1 min-h-0 flex ${
          // Summary comes first in the DOM: reverse the row to put the list
          // on the left when the phone's top edge points left.
          landscapeSide === "left" ? "flex-row-reverse" : landscapeSide === "right" ? "flex-row" : "flex-col"
        }`}
      >
      <section
        className={
          landscape
            ? `w-80 shrink-0 flex flex-col overflow-y-auto border-gray-100 dark:border-slate-700 ${
                landscapeSide === "left" ? "border-l" : "border-r"
              }`
            : "shrink-0"
        }
      >
       <div className={landscape ? "my-auto" : ""}>
        {offline && (
          <p className="px-4 pt-2 text-xs text-amber-600 dark:text-amber-400">
            📡 目前離線,顯示
            {cacheSyncedAt
              ? `上次同步(${new Date(cacheSyncedAt).toLocaleString("zh-Hant", {
                  month: "numeric",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })})`
              : "尚未同步過"}
            的資料
          </p>
        )}
        {syncMessage && (
          <p
            className={`px-4 pt-2 text-xs break-words ${
              syncMessage.error
                ? "text-rose-600 dark:text-rose-400"
                : "text-gray-500 dark:text-slate-400"
            }`}
          >
            {syncMessage.error ? "⚠️ " : ""}
            {syncMessage.text}
          </p>
        )}

        <div className="flex justify-around px-4 py-4">
          <button
            type="button"
            onClick={() => setBreakdownType("expense")}
            className="text-center rounded-lg px-4 py-1 active:bg-gray-100 dark:active:bg-slate-800"
          >
            <p className="text-xs text-gray-500 dark:text-slate-400">支出</p>
            <p className="text-lg font-semibold" style={{ color: EXPENSE_COLOR }}>
              ${formatAmount(totalExpense)}
            </p>
          </button>
          <button
            type="button"
            onClick={() => setBreakdownType("income")}
            className="text-center rounded-lg px-4 py-1 active:bg-gray-100 dark:active:bg-slate-800"
          >
            <p className="text-xs text-gray-500 dark:text-slate-400">收入</p>
            <p className="text-lg font-semibold" style={{ color: INCOME_COLOR }}>
              ${formatAmount(totalIncome)}
            </p>
          </button>
        </div>

        <div className="flex justify-center pb-6">
          <div
            className="w-44 h-44 rounded-full flex items-center justify-center"
            style={{ background: donutBackground(totalExpense, totalIncome) }}
          >
            <button
              type="button"
              onClick={() => setShowDailyBudget(true)}
              className="w-28 h-28 rounded-full bg-white dark:bg-slate-900 flex flex-col items-center justify-center"
            >
              <p className="text-xs text-gray-500 dark:text-slate-400">結餘</p>
              <p
                className="text-lg font-semibold"
                style={{ color: balance < 0 ? NEGATIVE_COLOR : INCOME_COLOR }}
              >
                ${formatAmount(balance)}
              </p>
            </button>
          </div>
        </div>
       </div>
      </section>

      <section className="flex-1 min-h-0 relative">
      <div className="h-full overflow-y-auto overscroll-contain pb-24">
        {dayGroups.length === 0 && (
          <p className="text-center text-sm text-gray-400 dark:text-slate-500 py-8">
            這個月還沒有紀錄,點右下角「+」開始記帳。
          </p>
        )}
        {dayGroups.map(([date, txs]) => {
          const dayNet = txs.reduce(
            (sum, tx) => sum + (tx.type === "income" ? tx.amount : -tx.amount),
            0
          );
          return (
            <div key={date}>
              <div className="flex justify-between px-4 py-2 bg-gray-50 dark:bg-slate-800 text-xs text-gray-500 dark:text-slate-400">
                <span>{date}</span>
                <span className={dayNet < 0 ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}>
                  {dayNet > 0 ? "+" : ""}
                  {formatAmount(dayNet)}
                </span>
              </div>
              {txs.map((tx) => {
                const category = findCategory(tx.type, tx.category);
                return (
                  <SwipeToDelete
                    key={tx.id}
                    href={`/new?id=${tx.id}`}
                    onDelete={() => handleDeleteTransaction(tx)}
                  >
                    <span
                      className={`w-9 h-9 rounded-full flex items-center justify-center text-lg shrink-0 ${category?.chipClassName ?? "bg-gray-100 dark:bg-slate-700"}`}
                    >
                      {category?.emoji ?? "🔖"}
                    </span>
                    <span className="flex-1 text-sm truncate dark:text-slate-100">
                      {category?.label ?? tx.category}
                      {tx.note ? `‧${tx.note}` : ""}
                      {tx.pending && (
                        <span className="ml-1.5 text-xs text-amber-600 dark:text-amber-400">
                          ⏳ 待同步
                        </span>
                      )}
                    </span>
                    <span
                      className={`text-sm font-medium tabular-nums ${tx.type === "income" ? "text-emerald-600 dark:text-emerald-400" : "text-gray-900 dark:text-slate-100"}`}
                    >
                      {tx.type === "income" ? "+" : "-"}
                      {formatAmount(tx.amount)}
                    </span>
                  </SwipeToDelete>
                );
              })}
            </div>
          );
        })}
      </div>

      {/* Pinned to the list's corner, so in landscape it never covers the donut. */}
      <Link
        href="/new"
        aria-label="新增紀錄"
        className="absolute bottom-6 right-6 w-14 h-14 rounded-full bg-indigo-600 text-white text-2xl flex items-center justify-center shadow-lg"
      >
        +
      </Link>
      </section>
      </div>

      {breakdownType &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
            onClick={() => setBreakdownType(null)}
          >
            <div
              className="w-full max-w-xs max-h-[80dvh] flex flex-col bg-white dark:bg-slate-800 rounded-2xl shadow-xl p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="text-sm text-gray-500 dark:text-slate-400 mb-3 text-center">
                {formatMonthLabel(month)}
                {breakdownType === "expense" ? "支出" : "收入"}分類佔比
              </p>
              {breakdown.length === 0 ? (
                <p className="text-center text-sm text-gray-400 dark:text-slate-500 py-6">
                  這個月還沒有{breakdownType === "expense" ? "支出" : "收入"}紀錄
                </p>
              ) : (
                <ul className="flex-1 min-h-0 overflow-y-auto space-y-3">
                  {breakdown.map((row) => (
                    <li key={row.id}>
                      <div className="flex items-center gap-2 text-sm dark:text-slate-100">
                        <span
                          className={`w-7 h-7 rounded-full flex items-center justify-center text-base shrink-0 ${row.category?.chipClassName ?? "bg-gray-100 dark:bg-slate-700"}`}
                        >
                          {row.category?.emoji ?? "🔖"}
                        </span>
                        <span className="flex-1 truncate">{row.category?.label ?? row.id}</span>
                        <span className="tabular-nums text-gray-500 dark:text-slate-400">
                          ${formatAmount(row.amount)}
                        </span>
                        <span className="w-14 text-right font-medium tabular-nums">
                          {row.percent}%
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${row.percent}%`,
                            backgroundColor: row.category?.chartColor ?? "#9ca3af",
                          }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                onClick={() => setBreakdownType(null)}
                className="mt-4 w-full rounded-lg bg-gray-100 dark:bg-slate-700 dark:text-slate-100 py-2 text-sm font-medium"
              >
                關閉
              </button>
            </div>
          </div>,
          document.body
        )}

      {showDailyBudget &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6"
            onClick={() => setShowDailyBudget(false)}
          >
            <div
              className="w-full max-w-xs bg-white dark:bg-slate-800 rounded-2xl shadow-xl p-6 text-center"
              onClick={(e) => e.stopPropagation()}
            >
              <p className="text-sm text-gray-500 dark:text-slate-400 mb-2">
                每日可用預算(結餘 ÷ 本月剩餘 {remainingDays} 天
                {includeWeekends ? "" : ",不含週末"})
              </p>
              {balance < 0 ? (
                <p className="text-2xl font-semibold text-rose-600 dark:text-rose-400">
                  沒有餘額
                </p>
              ) : remainingDays === 0 ? (
                <p className="text-base font-medium text-gray-500 dark:text-slate-400">
                  本月剩下的日子都是週末
                </p>
              ) : (
                <p className="text-2xl font-semibold" style={{ color: INCOME_COLOR }}>
                  ${formatAmount(Math.floor(dailyBudget))} / 天
                </p>
              )}
              <label className="mt-4 flex items-center justify-between gap-3 text-sm text-gray-700 dark:text-slate-200 cursor-pointer">
                <span>週末也算</span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={includeWeekends}
                  onChange={(e) => handleToggleWeekends(e.target.checked)}
                  className="h-5 w-5 accent-indigo-600"
                />
              </label>
              <button
                type="button"
                onClick={() => setShowDailyBudget(false)}
                className="mt-4 w-full rounded-lg bg-gray-100 dark:bg-slate-700 dark:text-slate-100 py-2 text-sm font-medium"
              >
                關閉
              </button>
            </div>
          </div>,
          document.body
        )}
    </main>
  );
}
