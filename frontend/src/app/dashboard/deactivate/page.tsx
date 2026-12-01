"use client";

import { useMemo, useState } from "react";
import { fetchWithAuth } from "@/lib/api";
import { useAccount } from "@/lib/useAccount";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  PowerOff,
  Search,
  Trash2,
  XCircle,
} from "lucide-react";

interface PreviewResult {
  account: string;
  total_valid_eans: number;
  invalid_tokens: string[];
  found_in_db: number;
  not_in_db: number;
  statuses: Record<string, number>;
  drip_pending_count: number;
  drip_processing_count: number;
  affected_plan_ids: number[];
}

interface OttoBatchResult {
  batch_index: number;
  sku_count: number;
  status_code: number;
  accepted: boolean;
  task_href: string | null;
  error: string | null;
}

interface ExecuteResult {
  status: string;
  account: string;
  total_valid_eans: number;
  invalid_tokens: string[];
  otto_batches: OttoBatchResult[];
  otto_accepted_count: number;
  otto_failed_count: number;
  mappings_reset_count: number;
  attributes_deleted_count: number;
  drip_removed_count: number;
  affected_plans: Array<{
    plan_id: number;
    factory_id: string;
    remaining_products: number;
    status: string;
  }>;
  processing_warnings: Array<{
    ean: string;
    plan_id: number;
    message: string;
  }>;
}

function extractClientEans(raw: string): { valid: string[]; invalid: string[] } {
  const tokens = raw
    .split(/[\s,;|\t\r\n]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  const seenValid = new Set<string>();
  const seenInvalid = new Set<string>();
  for (const t of tokens) {
    if (/^\d{8,14}$/.test(t)) {
      if (!seenValid.has(t)) {
        seenValid.add(t);
        valid.push(t);
      }
    } else if (t.toLowerCase() !== "ean") {
      if (!seenInvalid.has(t)) {
        seenInvalid.add(t);
        invalid.push(t);
      }
    }
  }
  return { valid, invalid };
}

export default function DeactivateOttoPage() {
  const { account } = useAccount();
  const [rawInput, setRawInput] = useState("");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [result, setResult] = useState<ExecuteResult | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);

  const parsed = useMemo(() => extractClientEans(rawInput), [rawInput]);

  const handleClear = () => {
    setRawInput("");
    setPreview(null);
    setResult(null);
  };

  const handlePreview = async () => {
    if (parsed.valid.length === 0) {
      toast.error("Вставьте хотя бы один корректный EAN (8–14 цифр)");
      return;
    }
    setIsPreviewing(true);
    setResult(null);
    try {
      const res = await fetchWithAuth("/mapping/otto-deactivate/preview", {
        method: "POST",
        body: JSON.stringify({
          account,
          eans: parsed.valid,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Ошибка ${res.status}`);
      }
      const data: PreviewResult = await res.json();
      setPreview(data);
    } catch (e: any) {
      toast.error(e.message || "Не удалось проверить список EAN");
    } finally {
      setIsPreviewing(false);
    }
  };

  const handleExecute = async () => {
    if (parsed.valid.length === 0) {
      toast.error("Вставьте хотя бы один корректный EAN (8–14 цифр)");
      return;
    }
    const confirmMsg =
      `Деактивировать ${parsed.valid.length} товаров в OTTO (аккаунт ${account})?\n\n` +
      `Будет выполнено:\n` +
      `1. Отправка active: false через POST /v5/products/active-status\n` +
      `2. Вывод из активного расписания Drip Feed (PENDING) без поломки остальных дней\n` +
      `3. Полный сброс маппинга и атрибутов (статус «Без категории»)`;
    if (!confirm(confirmMsg)) return;

    setIsExecuting(true);
    try {
      const res = await fetchWithAuth("/mapping/otto-deactivate/execute", {
        method: "POST",
        body: JSON.stringify({
          account,
          eans: parsed.valid,
        }),
        timeout: 120000,
      } as any);
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Ошибка ${res.status}`);
      }
      const data: ExecuteResult = await res.json();
      setResult(data);
      setPreview(null);
      if (data.otto_failed_count === 0) {
        toast.success(
          `Готово (${account}): в OTTO отправлено ${data.otto_accepted_count}, сброшено маппингов ${data.mappings_reset_count}, убрано из Drip Feed ${data.drip_removed_count}`
        );
      } else {
        toast.warning(
          `Локальный сброс выполнен (${data.mappings_reset_count}), из Drip Feed убрано ${data.drip_removed_count}, но часть батчей OTTO вернула ошибку (${data.otto_failed_count})`
        );
      }
    } catch (e: any) {
      toast.error(e.message || "Ошибка при деактивации товаров");
    } finally {
      setIsExecuting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-500 mb-1">
            OTTO Market · POST /v5/products/active-status
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2.5">
            <PowerOff className="w-6 h-6 text-rose-500" />
            <span>Деактивация OTTO</span>
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Деактивирует товары на маркетплейсе OTTO, выводит их из активной очереди Drip Feed (без поломки расписания) и полностью сбрасывает маппинг в «Без категории».
          </p>
        </div>
        <div className="shrink-0">
          <span className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800/60">
            Аккаунт: <span className="font-mono text-sm">{account}</span>
          </span>
        </div>
      </div>

      {/* Input Card */}
      <div className="bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800/70 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Список EAN для деактивации ({account})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Вставьте EAN по одному в строке (или через запятую / пробел). Дубликаты удалятся автоматически.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-1 rounded-full text-xs font-mono font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
              EAN: {parsed.valid.length}
            </span>
            {rawInput.trim() && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleClear}
                disabled={isPreviewing || isExecuting}
                className="h-7 px-2 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
              >
                <Trash2 className="w-3.5 h-3.5 mr-1" />
                Очистить
              </Button>
            )}
          </div>
        </div>

        <div className="p-6 space-y-4">
          <textarea
            value={rawInput}
            onChange={(e) => {
              setRawInput(e.target.value);
              setPreview(null);
            }}
            rows={9}
            disabled={isExecuting}
            placeholder={"4070863568456\n4070863568463\n4070863568470"}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3.5 py-3 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500 resize-y"
          />

          {parsed.invalid.length > 0 && (
            <div className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-lg px-3 py-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Проигнорировано некорректных строк ({parsed.invalid.length}):{" "}
                <span className="font-mono">{parsed.invalid.slice(0, 8).join(", ")}</span>
                {parsed.invalid.length > 8 ? " …" : ""}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={handlePreview}
              disabled={parsed.valid.length === 0 || isPreviewing || isExecuting}
              className="gap-2"
            >
              {isPreviewing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Search className="w-4 h-4" />
              )}
              <span>Проверить список</span>
            </Button>

            <Button
              type="button"
              onClick={handleExecute}
              disabled={parsed.valid.length === 0 || isExecuting || isPreviewing}
              className="gap-2 bg-rose-600 hover:bg-rose-700 text-white"
            >
              {isExecuting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <PowerOff className="w-4 h-4" />
              )}
              <span>
                {isExecuting
                  ? "Деактивация…"
                  : `Деактивировать в OTTO и сбросить маппинг (${parsed.valid.length})`}
              </span>
            </Button>
          </div>
        </div>
      </div>

      {/* Preview Summary */}
      {preview && (
        <div className="bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm p-6 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Предпросмотр ({preview.account})
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">Валидных EAN</div>
              <div className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                {preview.total_valid_eans}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">Найдено в БД / нет в БД</div>
              <div className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                {preview.found_in_db}{" "}
                <span className="text-xs font-normal text-slate-400">/ {preview.not_in_db}</span>
              </div>
            </div>
            <div className="p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/50">
              <div className="text-[11px] text-amber-700 dark:text-amber-300">В очереди Drip Feed</div>
              <div className="text-lg font-bold text-amber-700 dark:text-amber-300 mt-0.5">
                {preview.drip_pending_count}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-800/50">
              <div className="text-[11px] text-indigo-700 dark:text-indigo-300">Опубликовано (Published)</div>
              <div className="text-lg font-bold text-indigo-700 dark:text-indigo-300 mt-0.5">
                {preview.statuses["Published"] || 0}
              </div>
            </div>
          </div>

          {Object.keys(preview.statuses).length > 0 && (
            <div className="flex flex-wrap gap-2 text-xs">
              {Object.entries(preview.statuses).map(([st, cnt]) => (
                <span
                  key={st}
                  className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300"
                >
                  {st}: <strong>{cnt}</strong>
                </span>
              ))}
            </div>
          )}

          {preview.affected_plan_ids.length > 0 && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Затронутые планы Drip Feed:{" "}
              <span className="font-mono text-slate-700 dark:text-slate-200">
                {preview.affected_plan_ids.map((id) => `#${id}`).join(", ")}
              </span>
            </p>
          )}

          {preview.drip_processing_count > 0 && (
            <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-lg px-3 py-2">
              Внимание: {preview.drip_processing_count} товар(ов) сейчас находятся в статусе PROCESSING (отправляются воркером).
            </div>
          )}
        </div>
      )}

      {/* Execution Result */}
      {result && (
        <div className="bg-white dark:bg-[#0B0F19] border border-slate-200 dark:border-slate-800 rounded-xl shadow-sm p-6 space-y-5">
          <div className="flex items-center gap-2">
            {result.otto_failed_count === 0 ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-500" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-amber-500" />
            )}
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Результат деактивации ({result.account})
            </h3>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/50">
              <div className="text-[11px] text-emerald-700 dark:text-emerald-300">Принято OTTO API</div>
              <div className="text-lg font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                {result.otto_accepted_count} / {result.total_valid_eans}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">Сброшено в «Без категории»</div>
              <div className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                {result.mappings_reset_count}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-900/50 border border-slate-200/70 dark:border-slate-800">
              <div className="text-[11px] text-slate-500">Удалено атрибутов</div>
              <div className="text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                {result.attributes_deleted_count}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-800/50">
              <div className="text-[11px] text-amber-700 dark:text-amber-300">Убрано из Drip Feed</div>
              <div className="text-lg font-bold text-amber-700 dark:text-amber-300 mt-0.5">
                {result.drip_removed_count}
              </div>
            </div>
          </div>

          {/* OTTO API Batches */}
          {result.otto_batches.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Запросы в OTTO API (POST /v5/products/active-status):
              </div>
              <div className="space-y-1.5">
                {result.otto_batches.map((b) => (
                  <div
                    key={b.batch_index}
                    className="flex flex-wrap items-center justify-between gap-2 text-xs px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40"
                  >
                    <div className="flex items-center gap-2">
                      {b.accepted ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                      )}
                      <span>
                        Батч #{b.batch_index}: <strong>{b.sku_count} SKU</strong> · HTTP{" "}
                        <span className="font-mono">{b.status_code}</span>
                      </span>
                    </div>
                    {b.task_href && (
                      <span className="font-mono text-[11px] text-slate-400 truncate max-w-xs">
                        {b.task_href}
                      </span>
                    )}
                    {b.error && (
                      <span className="text-rose-600 dark:text-rose-400 break-all">{b.error}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Affected Drip Feed Plans */}
          {result.affected_plans.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Обновлённые планы Drip Feed:
              </div>
              <div className="flex flex-wrap gap-2">
                {result.affected_plans.map((p) => (
                  <span
                    key={p.plan_id}
                    className="text-xs px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono"
                  >
                    План #{p.plan_id} (фабрика {p.factory_id}): осталось {p.remaining_products}, статус {p.status}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Processing Warnings */}
          {result.processing_warnings.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-xs font-semibold text-amber-700 dark:text-amber-300">
                Предупреждения (PROCESSING):
              </div>
              {result.processing_warnings.map((w) => (
                <div
                  key={`${w.plan_id}-${w.ean}`}
                  className="text-xs px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-amber-800 dark:text-amber-200"
                >
                  <span className="font-mono">{w.ean}</span> (план #{w.plan_id}): {w.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
