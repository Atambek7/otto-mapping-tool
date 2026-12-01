"use client";

import { useEffect, useState } from "react";
import {
  X,
  Loader2,
  Euro,
  Send,
  CheckCircle2,
  AlertCircle,
  Clock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { fetchWithAuth } from "@/lib/api";
import { toast } from "sonner";

interface PricePreviewItem {
  ean: string;
  sku: string;
  product_name: string;
  status: string;
  price: string;
  amount: number | null;
  previous_synced_price: string | null;
  otto_price_synced_at: string | null;
}

interface PricePreviewResponse {
  account: string;
  factory_id: string;
  count: number;
  items: PricePreviewItem[];
}

interface PricePushResponse {
  status: "success" | "partial" | "error";
  account: string;
  factory_id: string;
  total_sent: number;
  succeeded_count: number;
  failed_count: number;
  pending_count: number;
  succeeded: Array<{ ean: string; sku: string; price: string }>;
  failed: Array<{ ean: string; sku: string; price: string; error: string }>;
  pending_tasks: Array<{ task_href: string; count: number; eans: string[] }>;
}

interface Props {
  isOpen: boolean;
  factoryId: string;
  factoryName?: string;
  account: string;
  onClose: () => void;
  onUpdated: () => void;
}

export function UpdateOttoPricesModal({
  isOpen,
  factoryId,
  factoryName,
  account,
  onClose,
  onUpdated,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [preview, setPreview] = useState<PricePreviewResponse | null>(null);
  const [result, setResult] = useState<PricePushResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setResult(null);

    fetchWithAuth("/mapping/otto-prices/preview", {
      method: "POST",
      body: JSON.stringify({ factory_id: factoryId, account }),
    })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || "Не удалось загрузить список цен");
        return data as PricePreviewResponse;
      })
      .then((data) => {
        if (!cancelled) setPreview(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Ошибка загрузки");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, factoryId, account]);

  if (!isOpen) return null;

  const handlePush = async () => {
    if (!preview || preview.count === 0 || pushing) return;
    setPushing(true);
    setError(null);
    try {
      const res = await fetchWithAuth("/mapping/otto-prices/push", {
        method: "POST",
        body: JSON.stringify({
          factory_id: factoryId,
          account,
          product_eans: preview.items.map((item) => item.ean),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Ошибка при отправке цен в OTTO");
      }
      const pushRes = data as PricePushResponse;
      setResult(pushRes);
      if (pushRes.succeeded_count > 0) {
        toast.success(`Цены обновлены в OTTO: ${pushRes.succeeded_count} из ${pushRes.total_sent}`);
        onUpdated();
      } else if (pushRes.pending_count > 0) {
        toast.info(`Отправлено в OTTO (в обработке): ${pushRes.pending_count}`);
      } else if (pushRes.failed_count > 0) {
        toast.error(`Не удалось обновить цены (${pushRes.failed_count} ошибок)`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Сетевая ошибка";
      setError(msg);
      toast.error(msg);
    } finally {
      setPushing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4 animate-in fade-in duration-150"
      onClick={() => {
        if (!pushing) onClose();
      }}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-white dark:bg-[#0E131F] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/80 dark:border-emerald-800/60 flex items-center justify-center shrink-0">
              <Euro className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white leading-tight">
                Обновить цены в OTTO
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {factoryName || factoryId} · Аккаунт {account} · POST /v5/products/prices
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={pushing}
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 gap-3">
              <Loader2 className="w-7 h-7 animate-spin text-emerald-500" />
              <p className="text-xs text-slate-400">Ищем товары с ручным изменением цены…</p>
            </div>
          ) : error ? (
            <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/80 dark:border-rose-800/60">
              <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
              <p className="text-xs text-rose-700 dark:text-rose-300">{error}</p>
            </div>
          ) : result ? (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-3 text-center">
                  <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                    {result.succeeded_count}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Обновлено</div>
                </div>
                <div className="rounded-xl border border-amber-200/80 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-3 text-center">
                  <div className="text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                    {result.pending_count}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">В обработке</div>
                </div>
                <div className="rounded-xl border border-rose-200/80 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/20 p-3 text-center">
                  <div className="text-lg font-bold text-rose-600 dark:text-rose-400 tabular-nums">
                    {result.failed_count}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Ошибок</div>
                </div>
              </div>

              {result.pending_tasks.length > 0 && (
                <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 text-xs text-amber-700 dark:text-amber-300">
                  <Clock className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    OTTO ещё обрабатывает {result.pending_count} поз. в фоне (задачи приняты с кодом 202).
                  </span>
                </div>
              )}

              {result.failed.length > 0 && (
                <div className="rounded-xl border border-rose-200/80 dark:border-rose-900/60 divide-y divide-rose-100 dark:divide-rose-900/40 max-h-56 overflow-y-auto">
                  {result.failed.map((f) => (
                    <div key={f.ean} className="px-3 py-2 text-xs flex flex-col gap-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">{f.ean}</span>
                        <span className="font-semibold text-slate-500">{f.price} €</span>
                      </div>
                      <span className="text-[11px] text-rose-600 dark:text-rose-400">{f.error}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : !preview || preview.count === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 gap-3 text-center">
              <CheckCircle2 className="w-8 h-8 text-emerald-500" />
              <div>
                <p className="text-sm font-semibold text-slate-800 dark:text-white">
                  Нет новых ручных изменений цен
                </p>
                <p className="text-xs text-slate-400 mt-1">
                  Все вручную изменённые цены в этой фабрике уже отправлены в OTTO.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Найдено <span className="font-semibold text-slate-900 dark:text-white">{preview.count}</span>{" "}
                товар(ов) с ручным изменением цены. В OTTO будет отправлен только{" "}
                <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px]">standardPrice</code>{" "}
                (без UVP и без повторной отправки атрибутов).
              </p>

              <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800/80 max-h-72 overflow-y-auto">
                {preview.items.map((item) => (
                  <div key={item.ean} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-slate-800 dark:text-slate-100 truncate" title={item.product_name}>
                        {item.product_name}
                      </p>
                      <div className="flex items-center gap-2 mt-0.5 text-[11px] text-slate-400">
                        <span className="font-mono">{item.ean}</span>
                        <span>·</span>
                        <span>{item.status}</span>
                        {item.previous_synced_price && (
                          <>
                            <span>·</span>
                            <span>было: {item.previous_synced_price} €</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="shrink-0 font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {item.price} €
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 bg-slate-50/50 dark:bg-slate-900/30">
          {!result && preview && preview.count > 0 && (
            <Button
              type="button"
              onClick={handlePush}
              disabled={pushing}
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold h-9 px-4 gap-1.5"
            >
              {pushing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>{pushing ? "Отправка в OTTO…" : `Отправить цены в OTTO (${preview.count})`}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={pushing}
            onClick={onClose}
            className="h-9 px-4 text-xs border-slate-200 dark:border-slate-800"
          >
            {result ? "Закрыть" : "Отмена"}
          </Button>
        </div>
      </div>
    </div>
  );
}
