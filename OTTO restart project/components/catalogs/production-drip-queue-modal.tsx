"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronLeft, ChevronRight, CirclePause, CirclePlay, Layers, Loader2, RefreshCw, RotateCw, Search, SlidersHorizontal, X } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { ProductDrawer } from "@/components/catalogs/product-drawer";
import { RestartApiClient, RestartApiError } from "@/features/api/client";
import type { RestartAccount, RestartDripBatch, RestartDripBatchItem, RestartDripPlanningManifestItem, RestartDripPlanningRequestDetails, RestartDripPlanningRequestSummary, RestartSettings } from "@/features/api/types";
import { isBatchPublishedComplete, resolveDripApiFactoryId } from "@/features/catalogs/drip-banner-utils";
import type { CatalogProductItem } from "@/features/catalogs/types";
import { toCatalogProductItem } from "@/features/catalogs/use-catalog-products";
import { useLocaleText } from "@/features/i18n";
import { useRestartAccount } from "@/features/state/restart-account";
import "./production-drip-queue-modal.css";

const api = new RestartApiClient();
const PAGE_SIZE = 50;

type Props = {
  isOpen: boolean;
  onClose: () => void;
  factoryId?: string;
  factoryName?: string;
  sourceType?: "AFTERBUY" | "OTTO_DIRECT";
  initialRequestId?: string;
  initialRequestAccount?: RestartAccount;
  initialBatchId?: string;
  initialBatchAccount?: RestartAccount;
  onPlanUpdated?: () => void;
};

function errorText(error: unknown, isEn = false): string {
  if (error instanceof RestartApiError) return `${error.message} (${error.code})`;
  return error instanceof Error ? error.message : (isEn ? "Failed to load OttoRestart queue." : "Не удалось загрузить очередь OttoRestart.");
}

function key(action: string, isEn = false): string {
  if (!globalThis.crypto?.randomUUID) throw new Error(isEn ? "Browser does not support secure idempotency keys." : "Браузер не поддерживает безопасные ключи повторного запроса.");
  return `drip-queue-${action}-${globalThis.crypto.randomUUID()}`;
}

function dateText(value: string | null | undefined, timezone?: string | null, locale = "ru-RU"): string {
  if (!value) return "—";
  try { return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", ...(timezone ? { timeZone: timezone } : {}) }).format(new Date(value)); }
  catch { return value; }
}

function getRequestLabels(isEn: boolean): Record<string, string> {
  return isEn
    ? { PENDING: "Plan pending", BUILDING: "Building plans", COMPLETED: "Plans ready", FAILED: "Plan failed" }
    : { PENDING: "Создание плана", BUILDING: "Формирование планов", COMPLETED: "Планы сформированы", FAILED: "Ошибка создания" };
}

function getBatchLabels(isEn: boolean): Record<string, string> {
  return isEn
    ? { DRAFT: "Draft", SCHEDULED: "Scheduled", ACTIVE: "Active", PAUSED: "Paused", COMPLETED: "Completed", CANCELLED: "Cancelled" }
    : { DRAFT: "Черновик", SCHEDULED: "Запланирована", ACTIVE: "Активна", PAUSED: "Приостановлена", COMPLETED: "Завершена", CANCELLED: "Отменена" };
}

function getItemLabels(isEn: boolean): Record<string, string> {
  return isEn
    ? {
        PENDING: "Awaiting worker", BUILDING: "Scheduling",
        PREPARING: "Preparing", NEEDS_REVIEW: "Needs review", FAILED: "Failed", SCHEDULED: "Scheduled",
        READY_TO_SUBMIT: "Ready to submit", SUBMITTING: "Submitting", OTTO_PROCESSING: "OTTO processing",
        AWAITING_ONLINE: "Submitted · OTTO review", PUBLISHED: "Published · ONLINE", CANCELLED: "Cancelled",
        DRAFT: "Draft", QC_PENDING: "Awaiting QC", READY: "Ready", QUEUED: "Queued",
        RECONCILIATION_REQUIRED: "Needs reconciliation",
      }
    : {
        PENDING: "Ожидает обработчика", BUILDING: "Создание расписания",
        PREPARING: "Подготовка", NEEDS_REVIEW: "Нужна проверка", FAILED: "Ошибка", SCHEDULED: "Ожидает времени",
        READY_TO_SUBMIT: "Ожидает отправки", SUBMITTING: "Отправляется", OTTO_PROCESSING: "Обработка OTTO",
        AWAITING_ONLINE: "Опубликован · Модерация OTTO", PUBLISHED: "Опубликован · ONLINE", CANCELLED: "Отменено",
        DRAFT: "Черновик", QC_PENDING: "Ожидает QC", READY: "Готово", QUEUED: "В очереди",
        RECONCILIATION_REQUIRED: "Требует сверки",
      };
}

function getStageFilterOptions(isEn: boolean) {
  return (isEn
    ? [
        ["PREPARING", "Preparing"], ["SCHEDULED", "Scheduled"], ["READY_TO_SUBMIT", "Ready to submit"],
        ["NEEDS_REVIEW", "Needs review"], ["SUBMITTING", "Submitting"], ["OTTO_PROCESSING", "OTTO processing"],
        ["AWAITING_ONLINE", "Submitted · OTTO review"], ["PUBLISHED", "Published · ONLINE"], ["FAILED", "Failed"], ["CANCELLED", "Cancelled"],
      ]
    : [
        ["PREPARING", "Подготовка"], ["SCHEDULED", "Ожидает расписания"], ["READY_TO_SUBMIT", "Ожидает отправки"],
        ["NEEDS_REVIEW", "Нужна проверка"], ["SUBMITTING", "Отправляется"], ["OTTO_PROCESSING", "Обработка OTTO"],
        ["AWAITING_ONLINE", "Опубликован · Модерация OTTO"], ["PUBLISHED", "Опубликован · ONLINE"], ["FAILED", "Ошибка"], ["CANCELLED", "Отменено"],
      ]) as ReadonlyArray<readonly [string, string]>;
}

type DripQueueDisplayRequest = Omit<RestartDripPlanningRequestDetails, "status"> & {
  status: RestartDripPlanningRequestSummary["status"] | RestartDripBatch["status"];
  standaloneBatch?: boolean;
};

function statusClass(value: string): string {
  if (value === "errors") return "is-error";
  if (value === "published") return "is-success";
  if (["queue", "processing"].includes(value)) return "is-running";
  if (["FAILED", "NEEDS_REVIEW", "DEAD"].includes(value)) return "is-error";
  if (["COMPLETED", "PUBLISHED", "AWAITING_ONLINE", "ONLINE"].includes(value)) return "is-success";
  if (["ACTIVE", "BUILDING", "PENDING", "PREPARING", "SUBMITTING", "OTTO_PROCESSING", "READY_TO_SUBMIT"].includes(value)) return "is-running";
  return "is-muted";
}

function readableQueueError(value?: string | null, isEn = false): string {
  if (!value) return "";
  const labels: Record<string, string> = isEn
    ? {
        REQUIRED_ATTRIBUTE_MISSING: "Required field is missing",
        REQUIRED_LEGAL_ATTRIBUTE_MISSING: "Legally required field is missing",
        ATTRIBUTE_ENUM_INVALID: "Value is not allowed for this category",
        PREPARATION_GAP_REQUIRED_ATTRIBUTES_MISSING: "Required attributes are missing",
        SCHEDULE_START_NOT_FUTURE: "Start time has already passed. Create a schedule with a future start time.",
        CURRENT_QC_NOT_PASSED: "Listing needs re-verification.",
        STALE_QC_OR_REVISION: "Listing changed after verification; re-run preparation and QC.",
        PLAN_SCHEDULE_SNAPSHOT_INCOMPLETE: "Could not restore saved schedule distribution.",
        PLAN_CREATION_TEMPORARY: "Temporary creation error; the job can be retried.",
        PLAN_START_EXPIRED: "Start time has expired. Create a new schedule with a future date.",
      }
    : {
        REQUIRED_ATTRIBUTE_MISSING: "Не заполнено обязательное поле",
        REQUIRED_LEGAL_ATTRIBUTE_MISSING: "Не заполнено юридически обязательное поле",
        ATTRIBUTE_ENUM_INVALID: "Значение не соответствует списку категории",
        PREPARATION_GAP_REQUIRED_ATTRIBUTES_MISSING: "Не заполнены обязательные характеристики",
        SCHEDULE_START_NOT_FUTURE: "Время начала прошло. Создайте расписание с новым временем.",
        CURRENT_QC_NOT_PASSED: "Нужна повторная проверка карточки.",
        STALE_QC_OR_REVISION: "Карточка изменилась после проверки; повторите подготовку и QC.",
        PLAN_SCHEDULE_SNAPSHOT_INCOMPLETE: "Не удалось восстановить сохранённое распределение.",
        PLAN_CREATION_TEMPORARY: "Временная ошибка создания; задание можно повторить.",
        PLAN_START_EXPIRED: "Время запуска прошло. Создайте новое расписание с будущей датой.",
      };
  return labels[value] ?? value.toLowerCase().replaceAll("_", " ");
}

function availabilityLabel(value?: string, isEn = false): string {
  const labels: Record<string, string> = isEn
    ? {
        NOT_STARTED: "Not started", PREPARED: "Prepared", DISPATCHING: "Dispatching",
        ACCEPTED: "Accepted · awaiting confirmation", REJECTED: "Rejected", UNKNOWN: "Result unknown",
      }
    : {
        NOT_STARTED: "Не начато", PREPARED: "Подготовлено", DISPATCHING: "Отправляется",
        ACCEPTED: "Принято · ждёт подтверждения", REJECTED: "Отклонено", UNKNOWN: "Результат неизвестен",
      };
  return value ? labels[value] ?? value : (isEn ? "Not started" : "Не начато");
}

function safeImage(value?: string | null): string | null {
  if (!value) return null;
  try { const url = new URL(value); return url.protocol === "https:" ? url.toString() : null; }
  catch { return null; }
}

export function ProductionDripQueueModal({ isOpen, onClose, factoryId, factoryName, sourceType, initialRequestId, initialRequestAccount, initialBatchId, initialBatchAccount, onPlanUpdated }: Props) {
  const { tr, locale, isEn } = useLocaleText();
  const requestLabels = useMemo(() => getRequestLabels(isEn), [isEn]);
  const batchLabels = useMemo(() => getBatchLabels(isEn), [isEn]);
  const itemLabels = useMemo(() => getItemLabels(isEn), [isEn]);
  const stageFilterOptions = useMemo(() => getStageFilterOptions(isEn), [isEn]);
  const { account, ready: accountReady } = useRestartAccount();
  const scopedFactoryId = (sourceType ? resolveDripApiFactoryId(sourceType, factoryId) : factoryId?.trim() || undefined) ?? "";
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [requestPage, setRequestPage] = useState(1);
  const [unlinkedBatchPage, setUnlinkedBatchPage] = useState(1);
  const [itemPage, setItemPage] = useState(1);
  const [itemStatusFilter, setItemStatusFilter] = useState("all");
  const [itemStageFilter, setItemStageFilter] = useState("");
  const [itemDayFilter, setItemDayFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"" | "AFTERBUY" | "OTTO_DIRECT">(sourceType ?? "");
  const [factoryFilter, setFactoryFilter] = useState(scopedFactoryId);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [createdFrom, setCreatedFrom] = useState("");
  const [createdTo, setCreatedTo] = useState("");
  const [requests, setRequests] = useState<RestartDripPlanningRequestSummary[]>([]);
  const [unlinkedBatches, setUnlinkedBatches] = useState<RestartDripBatch[]>([]);
  const [unlinkedBatchesPage, setUnlinkedBatchesPage] = useState<{ page: number; pageSize: number; totalItems: number; totalPages: number } | null>(null);
  const [selectedRequestId, setSelectedRequestId] = useState(initialRequestId ?? "");
  const [selectedUnlinkedBatchId, setSelectedUnlinkedBatchId] = useState("");
  const [request, setRequest] = useState<RestartDripPlanningRequestDetails | null>(null);
  const [unlinkedBatch, setUnlinkedBatch] = useState<RestartDripBatch | null>(null);
  const [unlinkedManifestItems, setUnlinkedManifestItems] = useState<RestartDripPlanningManifestItem[]>([]);
  const [unlinkedManifestPage, setUnlinkedManifestPage] = useState<{ page: number; pageSize: number; totalItems: number; totalPages: number } | null>(null);
  const [selectedBatchId, setSelectedBatchId] = useState("");
  const [batchItems, setBatchItems] = useState<RestartDripBatchItem[]>([]);
  const [batchItemsPage, setBatchItemsPage] = useState<{ page: number; pageSize: number; totalItems: number; totalPages: number } | null>(null);
  const [requestsPage, setRequestsPage] = useState<{ page: number; pageSize: number; totalItems: number; totalPages: number } | null>(null);
  const [settings, setSettings] = useState<RestartSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [drawerProduct, setDrawerProduct] = useState<CatalogProductItem | null>(null);
  const [openingProductId, setOpeningProductId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const forceSettingsRefresh = useRef(false);
  const hasLoadedOnce = useRef(false);
  const handleRefresh = () => {
    if (refreshing || busy) return;
    forceSettingsRefresh.current = true;
    setRefreshing(true); setNotice(""); setError(""); setActionError("");
    setRefreshVersion((value) => value + 1);
  };
  const currentAccount = useRef(account);
  currentAccount.current = account;
  const focusedRequestId = initialRequestAccount === account ? initialRequestId : undefined;
  const focusedBatchId = initialBatchAccount === account ? initialBatchId : undefined;

  useEffect(() => {
    const timer = setTimeout(() => { setDebouncedQuery(query.trim()); setRequestPage(1); setUnlinkedBatchPage(1); setItemPage(1); }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setRequests([]); setUnlinkedBatches([]); setUnlinkedBatchesPage(null); setRequest(null); setUnlinkedBatch(null); setUnlinkedManifestItems([]); setUnlinkedManifestPage(null);
    setBatchItems([]); setSelectedBatchId(""); setSelectedUnlinkedBatchId(""); setRequestPage(1); setUnlinkedBatchPage(1); setItemPage(1);
    setItemStatusFilter("all"); setItemStageFilter(""); setItemDayFilter("");
    setQuery(""); setDebouncedQuery(""); setStatusFilter(""); setCreatedFrom(""); setCreatedTo("");
    setSourceFilter(sourceType ?? ""); setFactoryFilter(scopedFactoryId); hasLoadedOnce.current = false; setLoading(true);
    setSelectedRequestId(focusedRequestId ?? ""); setSettings(null); setError(""); setActionError(""); setNotice("");
    setSelectedUnlinkedBatchId(focusedBatchId ?? ""); setSelectedBatchId(focusedBatchId ?? "");
    setRefreshing(false); setRefreshedAt(null); forceSettingsRefresh.current = false;
  }, [account, focusedRequestId, focusedBatchId, scopedFactoryId, sourceType]);

  const refresh = useCallback(async (signal: AbortSignal) => {
    if (!accountReady || signal.aborted) return;
    setError("");
    if (!hasLoadedOnce.current) setLoading(true);
    try {
      const prefetchRequestId = !selectedUnlinkedBatchId && selectedRequestId ? selectedRequestId : "";
      const prefetchBatchId = selectedBatchId || "";
      const [list, currentSettings, directBatches, prefetchedDetail, prefetchedBatch, prefetchedItems] = await Promise.all([
        api.listDripPlanningRequests(account, {
          page: requestPage, pageSize: PAGE_SIZE, factoryId: factoryFilter || undefined,
          sourceType: sourceFilter || undefined, status: statusFilter ? statusFilter as "PENDING" | "BUILDING" | "COMPLETED" | "FAILED" : undefined,
          query: debouncedQuery || undefined, createdFrom: createdFrom || undefined, createdTo: createdTo || undefined, signal,
        }),
        settings?.account === account && !forceSettingsRefresh.current ? Promise.resolve(settings) : api.getSettings(account, signal),
        api.listDripBatches(account, { page: unlinkedBatchPage, pageSize: PAGE_SIZE, factoryId: factoryFilter || undefined,
          sourceType: sourceFilter || undefined, query: debouncedQuery || undefined, unlinkedOnly: true, signal }),
        prefetchRequestId
          ? api.getDripPlanning(account, prefetchRequestId, signal, itemPage, PAGE_SIZE, {
              query: debouncedQuery || undefined, status: itemStatusFilter,
              stage: itemStageFilter || undefined, batchId: prefetchBatchId || undefined,
            }).catch(() => null)
          : Promise.resolve(null),
        prefetchBatchId
          ? api.getDripBatch(prefetchBatchId, account, signal).catch(() => null)
          : Promise.resolve(null),
        prefetchBatchId
          ? api.listDripBatchItems(prefetchBatchId, account, {
              page: itemPage, pageSize: PAGE_SIZE, query: debouncedQuery || undefined,
              status: itemStatusFilter === "all" ? undefined : itemStatusFilter,
              stage: itemStageFilter || undefined, day: itemDayFilter ? Number(itemDayFilter) : undefined, signal,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (signal.aborted || currentAccount.current !== account) return;
      forceSettingsRefresh.current = false;
      setRequests(list.items); setRequestsPage(list.page); setSettings(currentSettings);
      setUnlinkedBatches(directBatches.items); setUnlinkedBatchesPage(directBatches.page);

      if (selectedUnlinkedBatchId && directBatches.items.some((batch) => batch.id === selectedUnlinkedBatchId)) {
        const [batch, items] = (prefetchedBatch && prefetchedBatch.id === selectedUnlinkedBatchId && prefetchedItems)
          ? [prefetchedBatch, prefetchedItems]
          : await Promise.all([
              api.getDripBatch(selectedUnlinkedBatchId, account, signal),
              api.listDripBatchItems(selectedUnlinkedBatchId, account, {
                page: itemPage, pageSize: PAGE_SIZE, query: debouncedQuery || undefined,
                status: itemStatusFilter === "all" ? undefined : itemStatusFilter,
                stage: itemStageFilter || undefined, day: itemDayFilter ? Number(itemDayFilter) : undefined, signal,
              }),
            ]);
        if (signal.aborted || currentAccount.current !== account || batch.account !== account) return;
        setUnlinkedBatch(batch); setBatchItems(items.items); setBatchItemsPage(items.page); setRequest(null);
        if (items.page.totalItems === 0 && batch.status === "DRAFT") {
          const manifest = await api.listDripBatchManifest(batch.id, account, {
            page: itemPage, pageSize: PAGE_SIZE, query: debouncedQuery || undefined,
            stage: itemStageFilter || undefined, signal,
          });
          if (signal.aborted || currentAccount.current !== account) return;
          setUnlinkedManifestItems(manifest.items); setUnlinkedManifestPage(manifest.page);
        } else {
          setUnlinkedManifestItems([]); setUnlinkedManifestPage(null);
        }
        setRefreshedAt(new Date());
        return;
      }
      if (selectedUnlinkedBatchId) {
        setSelectedUnlinkedBatchId(""); setUnlinkedBatch(null); setUnlinkedManifestItems([]); setUnlinkedManifestPage(null);
      }
      setUnlinkedBatch(null); setUnlinkedManifestItems([]); setUnlinkedManifestPage(null);

      let requestId = selectedRequestId;
      if (!requestId || (!list.items.some((entry) => entry.id === requestId) && !focusedRequestId)) {
        requestId = list.items[0]?.id ?? "";
        setSelectedRequestId(requestId);
      }
      if (!requestId) {
        setRequest(null); setBatchItems([]); setBatchItemsPage(null); setSelectedBatchId("");
        const firstUnlinked = directBatches.items[0];
        if (firstUnlinked) {
          setSelectedUnlinkedBatchId(firstUnlinked.id); setSelectedBatchId(firstUnlinked.id); setUnlinkedBatch(firstUnlinked); setLoading(true);
        }
        setRefreshedAt(new Date());
        return;
      }
      setSelectedUnlinkedBatchId("");
      if (requestId !== selectedRequestId) {
        setRequest(null); setBatchItems([]); setBatchItemsPage(null); setSelectedBatchId("");
        setLoading(true);
      }
      const detail = (prefetchedDetail && prefetchedDetail.id === requestId)
        ? prefetchedDetail
        : await api.getDripPlanning(account, requestId, signal, itemPage, PAGE_SIZE, {
            query: debouncedQuery || undefined, status: itemStatusFilter,
            stage: itemStageFilter || undefined, batchId: selectedBatchId || undefined,
          });
      if (signal.aborted || currentAccount.current !== account) return;
      setRequest(detail);
      let batchId = selectedBatchId;
      if (!batchId || !detail.batches.some((batch) => batch.id === batchId)) {
        batchId = (focusedBatchId && detail.batches.some((batch) => batch.id === focusedBatchId) ? focusedBatchId : undefined)
          ?? detail.batches[0]?.id ?? "";
        setSelectedBatchId(batchId);
      }
      if (batchId) {
        const [batch, items] = (prefetchedBatch && prefetchedBatch.id === batchId && prefetchedItems)
          ? [prefetchedBatch, prefetchedItems]
          : await Promise.all([
              api.getDripBatch(batchId, account, signal),
              api.listDripBatchItems(batchId, account, { page: itemPage, pageSize: PAGE_SIZE,
                query: debouncedQuery || undefined, status: itemStatusFilter === "all" ? undefined : itemStatusFilter,
                stage: itemStageFilter || undefined,
                day: itemDayFilter ? Number(itemDayFilter) : undefined, signal }),
            ]);
        if (signal.aborted || currentAccount.current !== account || batch.account !== account) return;
        setRequest((current) => current ? { ...current, batches: current.batches.map((entry) => entry.id === batch.id ? batch : entry) } : current);
        setBatchItems(items.items); setBatchItemsPage(items.page);
      } else {
        setBatchItems([]); setBatchItemsPage(null);
      }
      setRefreshedAt(new Date());
    } catch (cause) {
      if (!signal.aborted && currentAccount.current === account) setError(errorText(cause, isEn));
    } finally {
      if (!signal.aborted && currentAccount.current === account) {
        hasLoadedOnce.current = true;
        setLoading(false); setRefreshing(false);
      }
    }
  }, [account, accountReady, requestPage, factoryFilter, sourceFilter, statusFilter, debouncedQuery,
    createdFrom, createdTo, settings, selectedRequestId, focusedRequestId, focusedBatchId, itemPage, selectedBatchId, unlinkedBatchPage,
    itemStatusFilter, itemStageFilter, itemDayFilter, selectedUnlinkedBatchId, isEn]);

  useEffect(() => {
    if (!isOpen || !accountReady) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const poll = async () => {
      if (document.visibilityState === "visible") await refresh(controller.signal);
      if (active && !controller.signal.aborted) timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => { active = false; controller.abort(); clearTimeout(timer); };
  }, [isOpen, accountReady, refreshVersion, refresh]);

  const selectedBatch = useMemo(() => unlinkedBatch?.id === selectedBatchId ? unlinkedBatch
    : request?.batches.find((entry) => entry.id === selectedBatchId) ?? null, [request, selectedBatchId, unlinkedBatch]);
  const selectedBatchCompleted = selectedBatch ? isBatchPublishedComplete(selectedBatch) : false;
  const selectedBatchStatusKey = selectedBatchCompleted ? "COMPLETED" : (selectedBatch?.status ?? "");
  const visibleRequests = requests.filter((entry) => entry.account === account);
  const visibleRequest: DripQueueDisplayRequest | null = request?.account === account ? request
    : unlinkedBatch?.account === account ? {
      id: unlinkedBatch.id, account: unlinkedBatch.account, name: unlinkedBatch.name, status: unlinkedBatch.status,
      itemCount: unlinkedBatch.itemCount, preparedCount: unlinkedBatch.itemCount, errorCode: null, jobId: null,
      jobState: null, jobAttempts: 0, jobMaxAttempts: 0, batchCount: 1,
      factoryIds: unlinkedBatch.factoryId ? [unlinkedBatch.factoryId] : [],
      startDate: unlinkedBatch.localStartDate ?? unlinkedBatch.createdAt.slice(0, 10),
      dailyTime: unlinkedBatch.dailyTime ?? "—", timezone: unlinkedBatch.timezone ?? "Europe/Berlin",
      totalDays: unlinkedBatch.totalDays ?? 1, createdAt: unlinkedBatch.createdAt, processingStartedAt: null, batches: [unlinkedBatch],
      items: unlinkedManifestItems, page: unlinkedManifestPage ?? { page: itemPage, pageSize: PAGE_SIZE, totalItems: unlinkedBatch.itemCount,
        totalPages: unlinkedBatch.itemCount ? Math.ceil(unlinkedBatch.itemCount / PAGE_SIZE) : 0 }, standaloneBatch: true,
    } : null;
  const showFallbackRequest = Boolean(
    visibleRequest && !visibleRequest.standaloneBatch && !visibleRequests.some((entry) => entry.id === visibleRequest.id)
  );
  const visibleRequestStatusLabel = visibleRequest
    ? (visibleRequest.standaloneBatch ? batchLabels[visibleRequest.status] : requestLabels[visibleRequest.status]) ?? visibleRequest.status
    : "";
  const selectedBatchItemCount = Object.values(selectedBatch?.itemCounts ?? {}).reduce((total, count) => total + count, 0);
  const showingManifest = !selectedBatch || (visibleRequest?.standaloneBatch && batchItems.length === 0)
    || selectedBatch.status === "DRAFT" || selectedBatchItemCount === 0;
  const manifestRows = showingManifest
    ? (visibleRequest?.items ?? []).filter((item) => visibleRequest?.standaloneBatch || !selectedBatch || (item.factoryId === selectedBatch.factoryId && item.period === selectedBatch.period))
    : batchItems;
  const itemPageInfo = showingManifest ? visibleRequest?.page ?? null : batchItemsPage;
  const planCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const batch of unlinkedBatch ? [unlinkedBatch] : request?.batches ?? []) {
      for (const [status, count] of Object.entries(batch.itemCounts ?? {})) counts[status] = (counts[status] ?? 0) + count;
    }
    return counts;
  }, [request, unlinkedBatch]);
  const queueGroupCounts = selectedBatch?.itemGroupCounts ?? visibleRequest?.itemGroupCounts ?? {};

  async function controlBatch(batch: RestartDripBatch, action: "start" | "pause" | "resume" | "cancel" | "retry" | "retry-errors") {
    if (busy || batch.account !== account) return;
    if (["start", "resume", "retry", "retry-errors"].includes(action) && settings?.account !== account) {
      setActionError(tr("Не удалось подтвердить настройки сервера. Обновите очередь перед запуском или повтором.", "Failed to confirm server settings. Refresh queue before starting or retrying.")); return;
    }
    if (["start", "resume", "retry", "retry-errors"].includes(action)) {
      const writesEnabled = Boolean(settings?.mode === "PRODUCTION" && settings.otto.readEnabled && settings.publication.productWriteEnabled);
      const label = action === "start" ? tr("запустить", "start")
        : action === "resume" ? tr("продолжить", "resume")
          : action === "retry-errors" ? tr("повторно подготовить ошибочные товары", "re-prepare failed items") : tr("повторить", "retry");
      if (!window.confirm(
        tr(
          `Подтвердить действие: ${label} расписание «${batch.name}» (${account})? Worker повторно проверит поколение, QC и серверные флаги.${writesEnabled ? " По текущим флагам отправка товара в OTTO может быть разрешена после этих проверок." : " Отправка в OTTO сейчас заблокирована серверными флагами."}`,
          `Confirm action: ${label} schedule "${batch.name}" (${account})? The worker will re-check generation, QC, and server flags.${writesEnabled ? " Current flags may allow OTTO submission after checks pass." : " OTTO submission is currently disabled by server flags."}`,
        ),
      )) return;
    }
    if (action === "cancel" && !window.confirm(tr(`Отменить будущие задания расписания «${batch.name}»? Уже начатые внешние операции не затрагиваются.`, `Cancel upcoming tasks in schedule "${batch.name}"? External operations already in progress will not be affected.`))) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      await api.controlDripBatch(batch.id, account, action, batch.version, key(action, isEn));
      setNotice(action === "start"
        ? tr("Запуск плана принят; подготовка и QC выполняются worker-ом.", "Plan start accepted; preparation and QC are running in worker.")
        : tr(`Состояние плана обновлено: ${batchLabels[batch.status] ?? batch.status}.`, `Plan status updated: ${batchLabels[batch.status] ?? batch.status}.`));
      setRefreshVersion((value) => value + 1);
      onPlanUpdated?.();
    } catch (cause) { setActionError(errorText(cause, isEn)); }
    finally { setBusy(false); }
  }

  async function triggerNow(batch: RestartDripBatch) {
    if (busy || batch.account !== account) return;
    if (!window.confirm(tr(`Запустить текущую дневную порцию расписания «${batch.name}» (${account})? До старта расписания будет выбрана первая порция. Остальные дни сохранятся. Worker повторно проверит QC и серверные флаги.`, `Run the current daily slice of schedule "${batch.name}" (${account})? Before start, the first slice will be selected. Remaining days stay scheduled. Worker will re-check QC and server flags.`))) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      const result = await api.triggerDripBatchNow(batch.id, account, batch.version, key("trigger-now", isEn));
      setNotice(["REQUESTED", "ALREADY_REQUESTED"].includes(result.status)
        ? tr(`Дневная порция запрошена: ${result.selectedCount ?? 0}; ожидают подготовки: ${result.preparingCount ?? 0}; готовы: ${result.readyCount ?? 0}.`, `Daily slice requested: ${result.selectedCount ?? 0}; preparing: ${result.preparingCount ?? 0}; ready: ${result.readyCount ?? 0}.`)
        : result.status === "NO_ELIGIBLE_ITEMS" ? tr("Нет подходящих товаров: проверьте ошибки и уже выполняющиеся отправки.", "No eligible items: check errors and active submissions.")
        : result.status === "QUEUED" ? tr(`Передано worker-у ${result.dueItemCount} наступивших заданий. Это не подтверждает отправку или публикацию.`, `Dispatched ${result.dueItemCount} due jobs to worker. This does not confirm submission or publishing.`)
        : tr("Наступивших заданий нет; расписание не изменено.", "No due items yet; schedule unchanged."));
      setRefreshVersion((value) => value + 1);
      onPlanUpdated?.();
    } catch (cause) { setActionError(errorText(cause, isEn)); }
    finally { setBusy(false); }
  }

  async function recheckOnline(operationId: string) {
    if (busy || !operationId) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      await api.recheckOnlineStatus(account, operationId, key("online-recheck", isEn));
      setNotice(tr("Проверка ONLINE в OTTO поставлена в очередь (автоопрос до 6 часов).", "OTTO ONLINE recheck queued (auto-polling up to 6 hours)."));
      setRefreshVersion((value) => value + 1);
      onPlanUpdated?.();
    } catch (cause) { setActionError(errorText(cause, isEn)); }
    finally { setBusy(false); }
  }

  async function retryPlanning() {
    if (!request || request.status !== "FAILED" || busy) return;
    setBusy(true); setActionError(""); setNotice("");
    try {
      await api.retryDripPlanning(account, request.id, key("plan-retry", isEn));
      setNotice(tr("Запрос на продолжение создания плана принят.", "Plan build resume requested.")); setRefreshVersion((value) => value + 1);
    } catch (cause) { setActionError(errorText(cause, isEn)); }
    finally { setBusy(false); }
  }

  async function openProductDrawer(candidateEpisodeId?: string | null) {
    if (!candidateEpisodeId || openingProductId) return;
    setOpeningProductId(candidateEpisodeId);
    setActionError("");
    try {
      const product = await api.getProduct(candidateEpisodeId, account);
      if (currentAccount.current !== account) return;
      setDrawerProduct(toCatalogProductItem(product));
    } catch (cause) {
      if (currentAccount.current === account) setActionError(errorText(cause, isEn));
    } finally {
      setOpeningProductId(null);
    }
  }

  if (!isOpen) return null;
  return <><div className="production-drip-queue-overlay" role="dialog" aria-modal="true" aria-labelledby="production-drip-queue-title" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="production-drip-queue-window">
      <header className="production-drip-queue-header">
        <div className="production-drip-queue-heading"><span className="production-drip-queue-icon"><Layers size={19} /></span><div>
          <h2 id="production-drip-queue-title">{tr("Очередь выгрузки Drip Feed", "Drip Feed publishing queue")} <span className="production-drip-account-badge">{account} Möbel</span></h2>
          <p>{tr("Фабрика:", "Factory:")} {factoryName || factoryId || tr("Все фабрики", "All factories")}{refreshing ? tr(" · Обновляем…", " · Refreshing…") : refreshedAt ? ` · ${tr("Обновлено", "Updated")} ${refreshedAt.toLocaleTimeString(locale)}` : ""}</p>
        </div></div>
        <div className="production-drip-queue-header-actions"><button type="button" className="production-drip-icon-button" disabled={loading || refreshing || busy} onClick={handleRefresh} aria-label={tr("Обновить очередь", "Refresh queue")} title={tr("Обновить данные очереди", "Refresh queue data")} aria-busy={refreshing}><RefreshCw className={refreshing ? "production-drip-spin" : undefined} size={16} /></button><button type="button" className="production-drip-icon-button" onClick={onClose} aria-label={tr("Закрыть очередь", "Close queue")}><X size={18} /></button></div>
      </header>

      {actionError ? <div className="production-drip-queue-alert" role="alert"><AlertTriangle size={16} /><span>{actionError}</span><button type="button" onClick={() => setActionError("")}>{tr("Скрыть", "Dismiss")}</button></div> : null}
      {error ? <div className="production-drip-queue-alert" role="alert"><AlertTriangle size={16} /><span>{error}</span><button type="button" onClick={() => setRefreshVersion((value) => value + 1)}>{tr("Повторить", "Retry")}</button></div> : null}
      {notice ? ((planCounts.FAILED ?? 0) + (planCounts.NEEDS_REVIEW ?? 0) > 0
        ? <div className="production-drip-queue-alert" role="status"><AlertTriangle size={16} /><span>{tr("Подготовка обнаружила ошибки. Проверьте поля в подробностях товара.", "Preparation found errors. Check fields in the product details.")}</span></div>
        : <div className="production-drip-queue-notice" role="status"><CheckCircle2 size={16} /><span>{notice}</span></div>) : null}

      <div className="production-drip-queue-content">
        <div className="production-drip-plan-selector">
          <label htmlFor="drip-plan-select">{tr("План выгрузки:", "Publishing plan:")}</label>
          <select id="drip-plan-select" value={selectedUnlinkedBatchId ? `batch:${selectedUnlinkedBatchId}` : selectedRequestId ? `request:${selectedRequestId}` : ""} onChange={(event) => {
            const [kind, id] = event.target.value.split(":");
            setRequest(null); setBatchItems([]); setBatchItemsPage(null); setUnlinkedManifestItems([]); setUnlinkedManifestPage(null);
            setSelectedBatchId(""); setItemPage(1); setItemStageFilter(""); setItemDayFilter(""); setLoading(true);
            if (kind === "batch") {
              setSelectedRequestId(""); setSelectedUnlinkedBatchId(id); setSelectedBatchId(id);
              setUnlinkedBatch(unlinkedBatches.find((entry) => entry.id === id) ?? null);
            } else {
              setSelectedUnlinkedBatchId(""); setUnlinkedBatch(null); setSelectedRequestId(id);
            }
          }}>
            {!visibleRequests.length && !unlinkedBatches.length && !showFallbackRequest ? <option value="">{loading ? tr("Загрузка планов…", "Loading plans…") : tr("Нет созданных планов", "No plans created yet")}</option> : null}
            {showFallbackRequest && visibleRequest ? <option value={`request:${visibleRequest.id}`}>{visibleRequest.name} · {requestLabels[visibleRequest.status] ?? visibleRequest.status}</option> : null}
            {visibleRequests.map((entry) => <option key={entry.id} value={`request:${entry.id}`}>{entry.name} · {requestLabels[entry.status] ?? entry.status}</option>)}
            {unlinkedBatches.map((entry) => <option key={entry.id} value={`batch:${entry.id}`}>{entry.name} · {batchLabels[entry.status] ?? entry.status}</option>)}
          </select>
          {visibleRequest ? <div className="production-drip-inline-stats"><span><b>{visibleRequest.itemCount}</b> {tr("всего", "total")}</span><span className="is-success-text"><b>{(planCounts.PUBLISHED ?? 0) + (planCounts.AWAITING_ONLINE ?? 0)}</b> {tr("опубл.", "pub.")}</span><span className="is-error-text"><b>{(planCounts.FAILED ?? 0) + (planCounts.NEEDS_REVIEW ?? 0)}</b> {tr("ошибок", "errors")}</span><span>{visibleRequest.totalDays} {tr("дн.", "d")} · {visibleRequest.dailyTime.slice(0, 5)}</span></div> : null}
            {visibleRequest && visibleRequest.batches.length ? <div className="production-drip-batch-toolbar"><label hidden={visibleRequest.batches.length === 1}>{tr("Группа товаров", "Product group")}<select value={selectedBatchId} disabled={visibleRequest.standaloneBatch} onChange={(event) => { setBatchItems([]); setBatchItemsPage(null); setLoading(true); setSelectedBatchId(event.target.value); setItemPage(1); setItemStageFilter(""); setItemDayFilter(""); }}>
              {visibleRequest.batches.map((batch) => <option key={batch.id} value={batch.id}>{batch.name} · {batch.factoryId || tr("Фабрика не указана", "Factory unspecified")} · {batch.period} · {batchLabels[isBatchPublishedComplete(batch) ? "COMPLETED" : batch.status] ?? batch.status}</option>)}
            </select></label><span className={`production-drip-status ${statusClass(selectedBatchStatusKey)}`}>{batchLabels[selectedBatchStatusKey] ?? (selectedBatchStatusKey || "—")}</span>
              {selectedBatch ? <div className="production-drip-batch-actions">
                {!selectedBatchCompleted && selectedBatch.status === "DRAFT" ? <button type="button" className="production-drip-primary" disabled={busy} onClick={() => void controlBatch(selectedBatch, "start")}><CirclePlay size={16} /> {tr("Запустить план", "Start plan")}</button> : null}
                {!selectedBatchCompleted && (selectedBatch.status === "ACTIVE" || selectedBatch.status === "SCHEDULED") ? <button type="button" disabled={busy} onClick={() => void controlBatch(selectedBatch, "pause")}><CirclePause size={14} /> {tr("Пауза", "Pause")}</button> : null}
                {!selectedBatchCompleted && selectedBatch.status === "PAUSED" ? <button type="button" disabled={busy} onClick={() => void controlBatch(selectedBatch, "resume")}><CirclePlay size={14} /> {tr("Продолжить", "Resume")}</button> : null}
                {!selectedBatchCompleted && ["ACTIVE", "SCHEDULED"].includes(selectedBatch.status) ? <button type="button" className="production-drip-primary" disabled={busy} onClick={() => void triggerNow(selectedBatch)}><CirclePlay size={14} /> {tr("Выгрузить сейчас", "Run now")}</button> : null}
                {selectedBatch.itemCounts && (selectedBatch.itemCounts.FAILED || selectedBatch.itemCounts.NEEDS_REVIEW) ? <button type="button" disabled={busy} onClick={() => void controlBatch(selectedBatch, "retry-errors")}><RotateCw size={14} /> {tr("Повторить ошибки", "Retry errors")}</button> : null}
                {!selectedBatchCompleted && ["DRAFT", "SCHEDULED", "ACTIVE", "PAUSED"].includes(selectedBatch.status) ? <button type="button" disabled={busy} onClick={() => void controlBatch(selectedBatch, "cancel")}>{tr("Отменить план", "Cancel plan")}</button> : null}
              </div> : null}
            </div> : null}
          {requestsPage && requestsPage.totalPages > 1 ? <div className="production-drip-pagination"><button type="button" aria-label={tr("Предыдущие планы", "Previous plans")} disabled={requestPage <= 1 || loading} onClick={() => setRequestPage((value) => value - 1)}><ChevronLeft size={14} /></button><span>{requestPage}/{requestsPage.totalPages}</span><button type="button" aria-label={tr("Следующие планы", "Next plans")} disabled={requestPage >= requestsPage.totalPages || loading} onClick={() => setRequestPage((value) => value + 1)}><ChevronRight size={14} /></button></div> : null}
          {unlinkedBatchesPage && unlinkedBatchesPage.totalPages > 1 ? <div className="production-drip-pagination"><button type="button" aria-label={tr("Предыдущие расписания", "Previous schedules")} disabled={unlinkedBatchPage <= 1 || loading} onClick={() => { setSelectedUnlinkedBatchId(""); setUnlinkedBatch(null); setUnlinkedBatchPage((value) => value - 1); }}><ChevronLeft size={14} /></button><span>{unlinkedBatchesPage.page}/{unlinkedBatchesPage.totalPages}</span><button type="button" aria-label={tr("Следующие расписания", "Next schedules")} disabled={unlinkedBatchPage >= unlinkedBatchesPage.totalPages || loading} onClick={() => { setSelectedUnlinkedBatchId(""); setUnlinkedBatch(null); setUnlinkedBatchPage((value) => value + 1); }}><ChevronRight size={14} /></button></div> : null}
        </div>
        <main className="production-drip-request-detail">
            <div className="production-drip-flow-toolbar">
            <div className="production-drip-status-tabs" aria-label={tr("Состояние товаров", "Item status")}>
              {([["all", tr("Все", "All")], ["queue", tr("В очереди", "Queued")], ["processing", tr("Обработка OTTO", "OTTO processing")], ["published", tr("Опубликованы", "Published")], ["errors", tr("Ошибки", "Errors")]]).map(([value, label]) => <button type="button" key={value} aria-pressed={itemStatusFilter === value} className={`production-drip-status-tab ${statusClass(value)}`} onClick={() => { setItemStatusFilter(value); setItemStageFilter(""); setItemPage(1); }}>{label}<span>{queueGroupCounts[value] ?? 0}</span></button>)}
            </div>
            <div className="production-drip-flow-search">
              <label>{tr("День", "Day")}<select value={itemDayFilter} disabled={showingManifest} onChange={(event) => { setItemDayFilter(event.target.value); setItemPage(1); }}>
                <option value="">{tr("Все дни", "All days")}</option>{Array.from({ length: Math.min(120, Math.max(1, (selectedBatch?.totalDays ?? visibleRequest?.totalDays ?? 1) + 2)) }, (_, index) => index + 1).map((day) => <option key={day} value={day}>{tr(`День ${day}`, `Day ${day}`)}</option>)}
              </select></label>
        <label className="production-drip-queue-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tr("План, EAN, SKU, товар…", "Plan, EAN, SKU, product…")} aria-label={tr("Поиск планов и товаров", "Search plans and products")} /></label>
        <button type="button" className="production-drip-filter-toggle" aria-expanded={filtersOpen} aria-controls="drip-queue-extra-filters" onClick={() => setFiltersOpen((value) => !value)}><SlidersHorizontal size={15} /> {tr("Фильтры", "Filters")}{(createdFrom || createdTo || sourceFilter !== (sourceType ?? "") || factoryFilter !== (factoryId ?? "")) ? <span className="production-drip-filter-dot" /> : null}</button>
            </div>
            </div>
      <div id="drip-queue-extra-filters" className="production-drip-extra-filters" hidden={!filtersOpen}>
        <label className="production-drip-exact-stage">{tr("Точный этап", "Exact stage")}<select aria-label={tr("Точный этап товара", "Exact item stage")} value={itemStageFilter} onChange={(event) => { setItemStageFilter(event.target.value); setItemStatusFilter("all"); setItemPage(1); }}><option value="">{tr("Все этапы", "All stages")}</option>{stageFilterOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <select aria-label={tr("Фильтр по статусу", "Status filter")} value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setRequestPage(1); }}><option value="">{tr("Все статусы", "All statuses")}</option><option value="PENDING">{tr("Создание плана", "Plan pending")}</option><option value="BUILDING">{tr("Формирование", "Building")}</option><option value="COMPLETED">{tr("Сформированы", "Ready")}</option><option value="FAILED">{tr("Ошибки", "Errors")}</option></select>
        <select aria-label={tr("Фильтр по источнику", "Source filter")} value={sourceFilter} onChange={(event) => { setSourceFilter(event.target.value as typeof sourceFilter); setRequestPage(1); setUnlinkedBatchPage(1); }}><option value="">{tr("Все источники", "All sources")}</option><option value="AFTERBUY">Afterbuy</option><option value="OTTO_DIRECT">OTTO Direct</option></select>
        <input aria-label={tr("Фильтр по фабрике", "Factory filter")} value={factoryFilter} onChange={(event) => { setFactoryFilter(event.target.value); setRequestPage(1); setUnlinkedBatchPage(1); }} placeholder={tr("Фабрика ID", "Factory ID")} />
        <label className="production-drip-date-filter"><CalendarClock size={14} /><input aria-label={tr("Создано с даты", "Created from date")} type="date" value={createdFrom} onChange={(event) => { setCreatedFrom(event.target.value); setRequestPage(1); }} /></label>
        <label className="production-drip-date-filter"><CalendarClock size={14} /><input aria-label={tr("Создано по дату", "Created to date")} type="date" value={createdTo} onChange={(event) => { setCreatedTo(event.target.value); setRequestPage(1); }} /></label>
      </div>

          {!visibleRequest && loading ? <ApiState kind="loading" label={tr("Загружаем состояние запроса…", "Loading request state…")} /> : null}
          {!visibleRequest && !loading ? <ApiState kind="empty" title={tr("Выберите расписание", "Select a schedule")} description={tr("Выберите план в списке сверху, чтобы увидеть товары и ход публикации.", "Select a plan from the list above to see items and publishing progress.")} /> : null}
          {visibleRequest && visibleRequest.account === account ? <>
            {!visibleRequest.standaloneBatch && visibleRequest.status === "FAILED" && visibleRequest.errorCode !== "SCHEDULE_START_NOT_FUTURE" && visibleRequest.errorCode !== "PLAN_START_EXPIRED" ? <button type="button" className="production-drip-action-button" disabled={busy} onClick={() => void retryPlanning()}><RotateCw size={14} /> {tr("Продолжить создание", "Continue plan build")}</button> : null}
            {selectedBatch?.status === "DRAFT" ? <div className="production-drip-draft-hint"><CirclePlay size={20} /><div><strong>{tr("Расписание сохранено. Товары ещё не отправлялись.", "Schedule saved. Products have not been submitted yet.")}</strong><p>{tr("Нажмите «Запустить план», чтобы начать подготовку и проверку товаров перед публикацией.", "Click \"Start plan\" to begin product preparation and QC checks before publishing.")}</p></div></div> : null}
            {visibleRequest.errorCode ? <p className="production-drip-queue-alert"><AlertTriangle size={15} /> {tr("Ошибка планирования:", "Planning error:")} {readableQueueError(visibleRequest.errorCode, isEn)}</p> : null}
            {visibleRequest.batches.length ? null : <div className="production-drip-queue-info"><Loader2 size={15} className={visibleRequest.status === "PENDING" || visibleRequest.status === "BUILDING" ? "production-drip-spin" : ""} />
              {visibleRequest.status === "PENDING"
                ? (visibleRequest.jobAttempts === 0
                  ? tr(`Запрос сохранён. Задание ещё не начато (${visibleRequest.jobState ?? "состояние недоступно"}); ${visibleRequest.itemCount} товар(ов) сохранено. Можно закрыть окно — состояние останется в очереди.`, `Request saved. Job has not started yet (${visibleRequest.jobState ?? "status unavailable"}); ${visibleRequest.itemCount} item(s) saved. You may close this window — status remains in queue.`)
                  : tr(`Задание ожидает повтора (${visibleRequest.jobState ?? "состояние недоступно"}). Обработано ${visibleRequest.preparedCount} из ${visibleRequest.itemCount}.`, `Job awaiting retry (${visibleRequest.jobState ?? "status unavailable"}). Processed ${visibleRequest.preparedCount} of ${visibleRequest.itemCount}.`))
                : visibleRequest.status === "BUILDING"
                  ? tr(`Создание плана: ${visibleRequest.preparedCount} из ${visibleRequest.itemCount} товаров. Подготовка карточек ещё не означает QC или публикацию.`, `Building plan: ${visibleRequest.preparedCount} of ${visibleRequest.itemCount} products. Preparing listings does not mean QC or publishing yet.`)
                  : visibleRequest.status === "FAILED"
                    ? tr("План не завершён. Сохранённые товары и прогресс показаны ниже.", "Plan build did not finish. Saved items and progress are shown below.")
                    : tr("Запрос завершён, но batch пока не найден; это не считается публикацией.", "Request finished, but batch was not found yet; this does not count as publishing.")}
            </div>}

            {loading && manifestRows.length === 0 ? <ApiState kind="loading" label={tr("Обновляем список товаров…", "Refreshing item list…")} /> : manifestRows.length ? <div className="production-drip-items-wrap"><table className="production-drip-items-table"><thead><tr><th>{tr("Фото", "Photo")}</th><th>{tr("Название товара", "Product title")}</th><th>EAN</th><th>{tr("День выгрузки", "Scheduled day")}</th><th>{tr("Статус", "Status")}</th></tr></thead><tbody>
              {manifestRows.map((item) => {
                const batchItem = showingManifest ? null : item as RestartDripBatchItem;
                const manifestItem = showingManifest ? item as RestartDripPlanningRequestDetails["items"][number] : null;
                const stage = batchItem?.status ?? manifestItem?.queueStatus
                  ?? (!visibleRequest.standaloneBatch && ["PENDING", "BUILDING", "FAILED"].includes(visibleRequest.status)
                    ? visibleRequest.status : manifestItem?.operationStatus ?? visibleRequest.status);
                const online = batchItem?.status === "PUBLISHED" ? tr("ONLINE подтверждён", "ONLINE confirmed") : batchItem?.status === "AWAITING_ONLINE" ? tr("Ожидает подтверждения", "Awaiting confirmation") : batchItem?.onlineStatus ? batchItem.onlineStatus : tr("Нет подтверждения", "Not confirmed");
                const image = safeImage(batchItem?.imageUrl || manifestItem?.imageUrl);
                const rawPreparationError = batchItem?.preparationErrors?.[0];
                const preparationError = typeof rawPreparationError === "string" ? rawPreparationError
                  : rawPreparationError?.message || [readableQueueError(rawPreparationError?.code, isEn), rawPreparationError?.field].filter(Boolean).join(": ");
                const rowError = preparationError || readableQueueError(batchItem?.lastErrorCode || batchItem?.processingErrorCode || batchItem?.submissionErrorCode || manifestItem?.queueErrorCode, isEn);
                const category = batchItem?.category || manifestItem?.category;
                const candidateEpisodeId = batchItem?.candidateEpisodeId || manifestItem?.candidateEpisodeId || null;
                const isOpeningThis = Boolean(candidateEpisodeId && openingProductId === candidateEpisodeId);
                const keyValue = batchItem ? `item-${batchItem.id}` : `manifest-${manifestItem!.rowNumber}`;
                return <Fragment key={keyValue}><tr>
                  <td className="production-drip-photo">{candidateEpisodeId ? <button type="button" className="production-drip-photo-button" disabled={Boolean(openingProductId)} onClick={() => void openProductDrawer(candidateEpisodeId)} title={tr("Открыть карточку товара", "Open product details")}>{image ? <img src={image} alt="" loading="lazy" /> : <span className="production-drip-image-fallback"><Layers size={15} /></span>}</button> : (image ? <img src={image} alt="" loading="lazy" /> : <span className="production-drip-image-fallback"><Layers size={15} /></span>)}</td><td><div className="production-drip-product-cell"><span>{candidateEpisodeId ? <button type="button" className="production-drip-product-title-btn" disabled={Boolean(openingProductId)} onClick={() => void openProductDrawer(candidateEpisodeId)} title={tr("Открыть карточку товара", "Open product details")}>{batchItem?.title || manifestItem?.title || tr("Без названия", "Untitled")}{isOpeningThis ? <Loader2 size={13} className="production-drip-spin" /> : null}</button> : <strong>{batchItem?.title || manifestItem?.title || tr("Без названия", "Untitled")}</strong>}<small>{batchItem?.factoryName || manifestItem?.factoryName || factoryName || tr("Фабрика не указана", "Factory unspecified")} · {batchItem?.sourceType || manifestItem?.sourceType || "—"}</small>{category ? <small>{tr("Категория:", "Category:")} {category}</small> : null}{rowError ? <small className="is-error-text">{rowError}</small> : null}</span></div></td>
                  <td><span className="production-drip-ean">{manifestItem?.newEan || batchItem?.targetSku || manifestItem?.targetSku || "—"}</span><small>{tr("Исходный:", "Source:")} {batchItem?.sourceEan || manifestItem?.sourceEan || "—"}</small><details className="production-drip-identifiers"><summary>{tr("SKU и операция", "SKU & operation")}</summary><small>{tr("Исходный SKU:", "Source SKU:")} {batchItem?.sourceSku || manifestItem?.sourceSku || "—"}</small><small>{tr("Новый SKU:", "New SKU:")} {batchItem?.targetSku || manifestItem?.targetSku || manifestItem?.newEan || "—"}</small><small>{tr("Операция:", "Operation:")} {batchItem?.operationId || manifestItem?.operationId || "—"}</small></details></td>
                  <td>{batchItem ? <><small>{dateText(batchItem.scheduledAt, selectedBatch?.timezone, locale)} · {tr("день", "day")} {batchItem.scheduledDay ?? "—"}</small><small>{tr("Попытки:", "Attempts:")} {batchItem.totalAttempts} · {tr("ревизия", "revision")} {batchItem.revisionNumber ?? "—"}</small></> : <><small>{manifestItem?.scheduledAt ? dateText(manifestItem.scheduledAt, visibleRequest.timezone, locale) : visibleRequest.standaloneBatch ? tr(`Черновик · старт ${dateText(selectedBatch?.scheduledStartAt, selectedBatch?.timezone, locale)}`, `Draft · start ${dateText(selectedBatch?.scheduledStartAt, selectedBatch?.timezone, locale)}`) : tr("Ожидает формирования плана", "Awaiting plan build")}</small></>}</td>
                  <td><span className={`production-drip-status ${statusClass(stage)}`}>{itemLabels[stage] ?? stage}</span><small>{rowError ? tr("Требует внимания", "Needs attention") : ""}</small></td>
                </tr>
                {batchItem ? <tr className="production-drip-details-row"><td colSpan={5}><details><summary>{tr("Подробности · QC, отправка, ONLINE и наличие", "Details · QC, submission, ONLINE & availability")}</summary><div className="production-drip-details-grid">
                  <div><strong>{tr("Подготовка и QC", "Preparation & QC")}</strong><span>{tr("Операция:", "Operation:")} {batchItem.operationId}</span><span>{tr("Ревизия:", "Revision:")} {batchItem.revisionNumber ?? "—"} · QC: {batchItem.qcResultId ?? "—"}</span><span>{tr("Готово:", "Ready:")} {dateText(batchItem.readyAt, undefined, locale)}</span><span>QC: {batchItem.qcOutcome ?? tr("Ожидает результата", "Awaiting result")}{batchItem.qcCreatedAt ? ` · ${dateText(batchItem.qcCreatedAt, undefined, locale)}` : ""}</span>
                    {(batchItem.preparationErrors ?? []).map((entry, index) => {
                      const text = typeof entry === "string" ? readableQueueError(entry, isEn) : [entry.message || readableQueueError(entry.code, isEn), entry.field, entry.value ? `${tr("Значение:", "Value:")} ${entry.value}` : "", entry.allowedValues?.length ? `${tr("Допустимо:", "Allowed:")} ${entry.allowedValues.join(", ")}` : ""].filter(Boolean).join(" · ");
                      return <span className="is-error-text" key={`prep-${index}`}>{text}</span>;
                    })}
                    {(batchItem.qcIssues ?? []).map((entry, index) => <span className="is-error-text" key={`${entry.code ?? "qc"}-${index}`}>{entry.code ?? tr("Замечание QC", "QC issue")} · {entry.outcome ?? ""}</span>)}
                  </div>
                  <div><strong>{tr("Отправка и обработка OTTO", "OTTO submission & processing")}</strong><span>{tr("Попытка:", "Attempt:")} {batchItem.submissionAttemptNumber ?? "—"} · {tr("состояние:", "state:")} {batchItem.submissionStatus ?? tr("не отправлялось", "not sent")}</span>
                    <span>HTTP: {batchItem.submissionHttpStatus ?? "—"} · {tr("задача OTTO:", "OTTO task:")} {batchItem.taskState ?? batchItem.processingState ?? "—"}</span>
                    <span>{tr("Последняя проверка обработки:", "Last processing check:")} {dateText(batchItem.processingUpdatedAt, undefined, locale)}</span>
                    <span>{tr("Начало:", "Started:")} {dateText(batchItem.submissionStartedAt, undefined, locale)} · {tr("ответ:", "response:")} {dateText(batchItem.submissionCompletedAt, undefined, locale)}</span>
                    {batchItem.submissionErrorCode || batchItem.processingErrorCode ? <span className="is-error-text">{batchItem.processingErrorCode ?? batchItem.submissionErrorCode}</span> : null}
                  </div>
                  <div><strong>{tr("Подтверждение и наличие", "Confirmation & availability")}</strong><span>{online} · ONLINE: {batchItem.onlineStatus ?? tr("Нет наблюдения", "No observation")} · {dateText(batchItem.onlineObservedAt, undefined, locale)}</span>
                    <span>Stock: {batchItem.stockVerified ? tr("Применено в OTTO", "Applied in OTTO") : availabilityLabel(batchItem.stockStatus, isEn)} · delivery: {batchItem.deliveryVerified ? tr("Применено в OTTO", "Applied in OTTO") : availabilityLabel(batchItem.deliveryStatus, isEn)}</span>
                    {batchItem.operationId && batchItem.operationStatus === "AWAITING_ONLINE" && batchItem.submissionState === "CONFIRMED" && batchItem.onlineStatus !== "ONLINE" && batchItem.status !== "PUBLISHED"
                      ? <button type="button" className="production-drip-inline-button" disabled={busy} onClick={() => void recheckOnline(batchItem.operationId)}><RefreshCw size={12} /> {tr("Проверить ONLINE", "Check ONLINE")}</button>
                      : null}
                  </div>
                </div></details></td></tr> : null}
                </Fragment>;
              })}
            </tbody></table></div> : <ApiState kind="empty" title={tr("Товаров пока нет", "No items yet")} description={visibleRequest.status === "PENDING" || visibleRequest.status === "BUILDING" ? tr("Сохранённый запрос появится в таблице после чтения manifest.", "The saved request will appear in the table after reading the manifest.") : visibleRequest.standaloneBatch ? tr("В сохранённом черновике нет доступных операций.", "No available operations in this saved draft.") : tr("Для этого запроса backend не вернул элементы.", "Backend returned no items for this request.")} />}
            {itemPageInfo && itemPageInfo.totalPages > 1 ? <div className="production-drip-pagination production-drip-item-pagination"><span>{tr(`Страница ${itemPageInfo.page} из ${itemPageInfo.totalPages} · товаров ${itemPageInfo.totalItems.toLocaleString(locale)}`, `Page ${itemPageInfo.page} of ${itemPageInfo.totalPages} · ${itemPageInfo.totalItems.toLocaleString(locale)} items`)}</span><button type="button" disabled={itemPage <= 1 || loading} onClick={() => setItemPage((value) => value - 1)} aria-label={tr("Предыдущая страница товаров", "Previous item page")}><ChevronLeft size={16} /></button><button type="button" disabled={itemPage >= itemPageInfo.totalPages || loading} onClick={() => setItemPage((value) => value + 1)} aria-label={tr("Следующая страница товаров", "Next item page")}><ChevronRight size={16} /></button></div> : null}
          </> : null}
        </main>
      </div>
      {busy ? <div className="production-drip-queue-busy" role="status"><Loader2 size={17} className="production-drip-spin" /> {tr("Сохраняем действие…", "Saving action…")}</div> : null}
      <footer className="production-drip-queue-footer"><span>{itemPageInfo ? `${tr("Товаров:", "Items:")} ${itemPageInfo.totalItems.toLocaleString(locale)}` : tr("Выберите план выгрузки", "Select a publishing plan")} · {account}</span><button type="button" className="production-drip-action-button" onClick={onClose}>{tr("Закрыть", "Close")}</button></footer>
    </section>
  </div>
  {drawerProduct ? <div className="production-drip-drawer-layer"><ProductDrawer product={drawerProduct} onClose={() => setDrawerProduct(null)} demoMode={false} onProductSaved={() => { setRefreshVersion((value) => value + 1); onPlanUpdated?.(); }} /></div> : null}
  </>;
}
