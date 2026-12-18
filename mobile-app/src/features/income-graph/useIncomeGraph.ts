import { useCallback, useEffect, useState } from "react";
import {
  correctIncomeTransaction,
  fetchIncomeGraph,
  fetchIncomeTransactionDetail,
  syncSimulatorIncome,
} from "./api";
import type {
  CorrectionPayload,
  IncomeGraphResponse,
  IncomeTransactionDetail,
} from "./types";

export function currentIstMonth(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

export function shiftMonth(month: string, delta: number): string {
  const [yStr, mStr] = month.split("-");
  const y = Number.parseInt(yStr, 10);
  const m = Number.parseInt(mStr, 10) - 1 + delta;
  const dt = new Date(Date.UTC(y, m, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function formatMonthLabel(month: string): string {
  const [yStr, mStr] = month.split("-");
  const dt = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, 15));
  return dt.toLocaleDateString("en-IN", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function useIncomeGraph(initialMonth?: string) {
  const [month, setMonth] = useState<string>(initialMonth || currentIstMonth());
  const [graph, setGraph] = useState<IncomeGraphResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<IncomeTransactionDetail | null>(null);
  const [isDetailLoading, setIsDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [isSavingCorrection, setIsSavingCorrection] = useState(false);

  const loadGraph = useCallback(async (targetMonth: string, signal?: AbortSignal) => {
    setIsLoading(true);
    setError(null);
    try {
      await syncSimulatorIncome(signal);
      if (signal?.aborted) return;
      const data = await fetchIncomeGraph(targetMonth);
      if (!signal?.aborted) setGraph(data);
    } catch (err) {
      if (signal?.aborted) return;
      setError(
        err instanceof Error ? err.message : "Failed to load Income Graph."
      );
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadGraph(month, controller.signal);
    return () => controller.abort();
  }, [month, loadGraph]);

  const selectTransaction = useCallback(async (transactionId: number) => {
    setSelectedId(transactionId);
    setDetail(null);
    setDetailError(null);
    setIsDetailLoading(true);
    try {
      const data = await fetchIncomeTransactionDetail(transactionId);
      setDetail(data);
    } catch (err) {
      setDetailError(
        err instanceof Error
          ? err.message
          : "Unable to load transaction details."
      );
    } finally {
      setIsDetailLoading(false);
    }
  }, []);

  const closeDetail = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
    setDetailError(null);
  }, []);

  const submitCorrection = useCallback(
    async (transactionId: number, payload: CorrectionPayload) => {
      setIsSavingCorrection(true);
      setDetailError(null);
      try {
        const updated = await correctIncomeTransaction(transactionId, payload);
        setDetail(updated);
        await loadGraph(month);
        return updated;
      } catch (err) {
        setDetailError(
          err instanceof Error ? err.message : "Could not save correction."
        );
        throw err;
      } finally {
        setIsSavingCorrection(false);
      }
    },
    [month, loadGraph]
  );

  return {
    month,
    setMonth,
    graph,
    isLoading,
    error,
    refresh: () => loadGraph(month),
    selectedId,
    detail,
    isDetailLoading,
    detailError,
    isSavingCorrection,
    selectTransaction,
    closeDetail,
    submitCorrection,
  };
}
