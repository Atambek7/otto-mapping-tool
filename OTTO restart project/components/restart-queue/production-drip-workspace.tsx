"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock, ChevronLeft, ChevronRight, CirclePause, CirclePlay, ListChecks,
  Play, RefreshCw, ShieldCheck, X,
} from "lucide-react";
import { ApiState } from "@/components/api-state";
import { WorkflowStepper } from "@/components/workflow-stepper";
import { RestartApiClient, RestartApiError } from "@/features/api/client";
import type {
  RestartDripBatch, RestartDripBatchItem, RestartDripBatchStatus,
  RestartDripSchedulePreview, RestartDripScheduleRequest, RestartProduct,
  RestartQueuePage, RestartSettings,
} from "@/features/api/types";
import { useLocaleText } from "@/features/i18n";
import { useRestartAccount } from "@/features/state/restart-account";
import "./production-drip-workspace.css";

const api = new RestartApiClient();
const PAGE_SIZE = 50;

function getBatchStatusLabels(isEn: boolean): Record<RestartDripBatchStatus, string> {
  return isEn
    ? { DRAFT: "Draft", SCHEDULED: "Scheduled", ACTIVE: "Active", PAUSED: "Paused", COMPLETED: "Completed", CANCELLED: "Cancelled" }
    : { DRAFT: "Черновик", SCHEDULED: "Запланирована", ACTIVE: "Активна", PAUSED: "Приостановлена", COMPLETED: "Завершена", CANCELLED: "Отменена" };
}

function errorText(error: unknown, isEn = false): string {
  if (error instanceof RestartApiError) return `${error.message} (${error.code})`;
  return error instanceof Error ? error.message : (isEn ? "Failed to execute OttoRestart request." : "Не удалось выполнить запрос OttoRestart.");
}

function idempotencyKey(action: string, isEn = false): string {
  if (!globalThis.crypto?.randomUUID) throw new Error(isEn ? "Browser does not support secure idempotency keys." : "Браузер не поддерживает безопасные ключи повторного запроса.");
  return `drip-${action}-${globalThis.crypto.randomUUID()}`;
}

function formattedDate(value: string, timezone?: string | null, locale = "ru-RU"): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium", timeStyle: "short", ...(timezone ? { timeZone: timezone } : {}),
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function itemStatusLabel(status: string, isEn = false): string {
  const labels: Record<string, string> = isEn
    ? {
        SCHEDULED: "Scheduled",
        READY_TO_SUBMIT: "Ready for next step",
        NEEDS_REVIEW: "Needs review",
        CANCELLED: "Cancelled",
      }
    : {
        SCHEDULED: "Ожидает времени",
        READY_TO_SUBMIT: "Готов к следующему этапу",
        NEEDS_REVIEW: "Нужна проверка",
        CANCELLED: "Отменена",
      };
  return labels[status] ?? status;
}

function queueStateLabel(state: string, isEn = false): string {
  const labels: Record<string, string> = isEn
    ? {
        PENDING: "Pending",
        RUNNING: "Running",
        RETRY_WAIT: "Retry wait",
        SUCCEEDED: "Succeeded",
        DEAD: "Stopped with error",
        CANCELLED: "Cancelled",
      }
    : {
        PENDING: "Ожидает",
        RUNNING: "Выполняется",
        RETRY_WAIT: "Ожидает повтора",
        SUCCEEDED: "Завершено",
        DEAD: "Остановлено с ошибкой",
        CANCELLED: "Отменено",
      };
  return labels[state] ?? state;
}

function DurableBackgroundJobs({ account }: { account: "JV" | "XL" }) {
  const { tr, locale, isEn } = useLocaleText();
  const [data, setData] = useState<RestartQueuePage | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    api.getQueue(account, { page, pageSize: 20, signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setData(result);
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(errorText(cause, isEn));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [account, page, reload, isEn]);

  return <section className="surface-card production-drip-card">
    <div className="card-heading"><div><h2>{tr("Фоновые задания", "Background jobs")} · {account}</h2>
      <p>{tr("Сохранённые jobs OttoRestart. Просмотр только читает метаданные; payload и ключи идемпотентности не выдаются.", "Saved OttoRestart jobs. Read-only metadata view; payloads and idempotency keys are omitted.")}</p></div>
      <button type="button" className="review-secondary" disabled={loading} onClick={() => setReload((value) => value + 1)}><RefreshCw size={14} /> {tr("Обновить", "Refresh")}</button>
    </div>
    {data ? <div className="production-drip-section-heading"><div>
      <span className={`status-pill${data.status === "NEEDS_ATTENTION" ? " status-failed" : ""}`}>{tr("Состояние:", "State:")} {data.status}</span>
      <p>{tr("Ожидают", "Pending")} {data.counts.pending} · {tr("выполняются", "running")} {data.counts.running} · {tr("повтор", "retry")} {data.counts.retryWait} · {tr("завершены", "succeeded")} {data.counts.succeeded} · {tr("ошибки", "errors")} {data.counts.dead} · dispatch errors {data.counts.dispatchErrors}</p>
    </div></div> : null}
    {loading && !data ? <ApiState kind="loading" label={tr("Читаем очередь фоновых заданий…", "Reading background job queue…")} /> : null}
    {error ? <ApiState kind="error" description={error} onRetry={() => setReload((value) => value + 1)} /> : null}
    {!loading && !error && data?.items.length === 0 ? <ApiState kind="empty" title={tr("Фоновых заданий нет", "No background jobs")} description={tr("Для этого аккаунта backend вернул ноль сохранённых jobs.", "Backend returned zero saved jobs for this account.")} /> : null}
    {data?.items.length ? <div className="restart-table-wrap production-drip-table-wrap"><table className="restart-table">
      <thead><tr><th>{tr("Задание", "Job")}</th><th>{tr("Тип", "Type")}</th><th>{tr("Состояние", "State")}</th><th>{tr("Попытки", "Attempts")}</th><th>{tr("Создано / доступно", "Created / available")}</th><th>{tr("Ошибка", "Error")}</th></tr></thead>
      <tbody>{data.items.map((job) => <tr key={job.id}>
        <td className="mono-value">{job.id.slice(0, 8)}</td><td>{job.jobType}</td><td><span className="status-pill">{queueStateLabel(job.state, isEn)}</span></td>
        <td>{job.totalAttempts} / {job.maxAttempts}</td><td>{formattedDate(job.createdAt, undefined, locale)}<small>{tr("доступно", "available")} {formattedDate(job.availableAt, undefined, locale)}</small></td>
        <td>{job.lastErrorCode || job.lastDispatchErrorCode || "—"}</td>
      </tr>)}</tbody>
    </table></div> : null}
    {data && data.page.totalPages > 1 ? <div className="pagination-bar production-drip-pagination"><span>{tr("Страница", "Page")} {data.page.page} {tr("из", "of")} {data.page.totalPages} · {tr("всего", "total")} {data.page.totalItems.toLocaleString(locale)}</span><div>
      <button type="button" aria-label={tr("Предыдущая страница заданий", "Previous jobs page")} disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)}><ChevronLeft size={16} /></button>
      <button type="button" aria-label={tr("Следующая страница заданий", "Next jobs page")} disabled={page >= data.page.totalPages || loading} onClick={() => setPage((value) => value + 1)}><ChevronRight size={16} /></button>
    </div></div> : null}
  </section>;
}

export function ProductionDripWorkspace() {
  const { tr, locale, isEn } = useLocaleText();
  const batchStatusLabels = useMemo(() => getBatchStatusLabels(isEn), [isEn]);
  const { account, ready: accountReady } = useRestartAccount();
  const [candidatePage, setCandidatePage] = useState(1);
  const [candidateData, setCandidateData] = useState<Awaited<ReturnType<typeof api.listProducts>> | null>(null);
  const [batches, setBatches] = useState<RestartDripBatch[]>([]);
  const [batchPage, setBatchPage] = useState(1);
  const [batchPageData, setBatchPageData] = useState<Awaited<ReturnType<typeof api.listDripBatches>> | null>(null);
  const [selected, setSelected] = useState<Map<string, RestartProduct>>(new Map());
  const [preview, setPreview] = useState<RestartDripSchedulePreview | null>(null);
  const [name, setName] = useState("");
  const [startDate, setStartDate] = useState("");
  const [dailyTime, setDailyTime] = useState("");
  const [timezone, setTimezone] = useState("");
  const [totalDays, setTotalDays] = useState(7);
  const [detail, setDetail] = useState<{ batchId: string; items: RestartDripBatchItem[]; page: number; totalPages: number } | null>(null);
  const [runtimeSettings, setRuntimeSettings] = useState<RestartSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsError, setSettingsError] = useState("");
  const [settingsReload, setSettingsReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const requestAccount = useRef(account);
  requestAccount.current = account;
  const selectedProducts = useMemo(() => [...selected.values()], [selected]);
  const selectedIds = useMemo(() => new Set(selected.keys()), [selected]);
  const sameCohort = selectedProducts.length > 0
    && selectedProducts.every((product) => product.period === selectedProducts[0].period
      && product.factoryId === selectedProducts[0].factoryId);
  const canPreview = sameCohort && selectedProducts.every((product) => product.operationId && product.status === "READY");
  const currentSettings = runtimeSettings?.account === account ? runtimeSettings : null;

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const [candidateResult, batchResult] = await Promise.all([
        api.listProducts(account, { page: candidatePage, pageSize: PAGE_SIZE, status: "READY", includeMetrics: false, signal }),
        api.listDripBatches(account, { page: batchPage, pageSize: 50, signal }),
      ]);
      if (signal.aborted || requestAccount.current !== account) return;
      setCandidateData(candidateResult);
      setBatches(batchResult.items);
      setBatchPageData(batchResult);
    } catch (cause) {
      if (!signal.aborted && requestAccount.current === account) setError(errorText(cause, isEn));
    } finally {
      if (!signal.aborted && requestAccount.current === account) setLoading(false);
    }
  }, [account, candidatePage, batchPage, isEn]);

  useEffect(() => {
    setCandidatePage(1);
    setBatchPage(1);
    setCandidateData(null);
    setBatches([]);
    setBatchPageData(null);
    setSelected(new Map());
    setPreview(null);
    setDetail(null);
  }, [account]);

  useEffect(() => {
    if (!accountReady) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [accountReady, account, load, reload]);

  useEffect(() => {
    if (!accountReady) return;
    const controller = new AbortController();
    setRuntimeSettings(null);
    setSettingsLoading(true);
    setSettingsError("");
    api.getSettings(account, controller.signal).then((value) => {
      if (!controller.signal.aborted && requestAccount.current === account) setRuntimeSettings(value);
    }).catch((cause) => {
      if (!controller.signal.aborted && requestAccount.current === account) setSettingsError(errorText(cause, isEn));
    }).finally(() => {
      if (!controller.signal.aborted) setSettingsLoading(false);
    });
    return () => controller.abort();
  }, [accountReady, account, settingsReload, isEn]);

  function updateSelection(product: RestartProduct, checked: boolean) {
    setSelected((current) => {
      const next = new Map(current);
      if (checked) next.set(product.id, product);
      else next.delete(product.id);
      return next;
    });
    setPreview(null);
    setNotice("");
  }

  function requestBody(): RestartDripScheduleRequest | null {
    if (!name.trim()) { setError(tr("Укажите название расписания.", "Enter schedule name.")); return null; }
    if (!startDate || !dailyTime || !timezone.trim()) {
      setError(tr("Укажите дату, время и IANA timezone расписания.", "Enter start date, time, and IANA timezone."));
      return null;
    }
    if (!canPreview) {
      setError(tr("Выберите только READY-операции одной фабрики и одного периода 3M/12M.", "Select only READY operations from a single factory and a single 3M/12M period."));
      return null;
    }
    return {
      account,
      name: name.trim(),
      operationIds: selectedProducts.map((product) => product.operationId as string),
      startDate,
      dailyTime,
      timezone: timezone.trim(),
      totalDays,
    };
  }

  async function previewSchedule() {
    setBusy(true); setError(""); setNotice(""); setPreview(null);
    try {
      const body = requestBody();
      if (!body) return;
      setPreview(await api.previewDripSchedule(body));
    } catch (cause) { setError(errorText(cause, isEn)); }
    finally { setBusy(false); }
  }

  async function createDraft() {
    if (!preview || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const body = requestBody();
      if (!body) return;
      await api.createDripBatch(body, idempotencyKey("create", isEn));
      setSelected(new Map()); setPreview(null); setName("");
      setNotice(tr("Черновик расписания сохранён в OttoRestart. Вызовов OTTO и публикации не было.", "Schedule draft saved in OttoRestart. No OTTO calls or publishing occurred."));
      setReload((value) => value + 1);
    } catch (cause) { setError(errorText(cause, isEn)); }
    finally { setBusy(false); }
  }

  async function controlBatch(batch: RestartDripBatch, action: "start" | "pause" | "resume" | "cancel" | "retry" | "retry-errors") {
    if (busy) return;
    if (["start", "resume", "retry", "retry-errors"].includes(action) && (!currentSettings || settingsLoading || settingsError)) {
      setSettingsError(tr("Не удалось подтвердить текущие серверные флаги. Обновите настройки перед запуском или повтором очереди.", "Failed to confirm current server flags. Refresh settings before starting or retrying the queue."));
      return;
    }
    if (action === "start" || action === "resume" || action === "retry") {
      const productWriteAvailable = Boolean(currentSettings?.mode === "PRODUCTION"
        && currentSettings.otto.readEnabled && currentSettings.publication.productWriteEnabled);
      const availabilityWriteAvailable = Boolean(currentSettings?.mode === "PRODUCTION"
        && currentSettings.otto.readEnabled && currentSettings.publication.availabilityWriteEnabled);
      const productStatus = productWriteAvailable
        ? tr("Серверные настройки РАЗРЕШАЮТ worker отправить товар в OTTO после наступления расписания и повторной проверки QC.", "Server settings ALLOW the worker to submit listings to OTTO after due time and QC re-check.")
        : tr("Отправка товара в OTTO сейчас заблокирована серверными флагами.", "Submitting listings to OTTO is currently disabled by server flags.");
      const availabilityStatus = availabilityWriteAvailable
        ? tr("Серверные настройки РАЗРЕШАЮТ worker отправить отдельные изменения доступности после подтверждённой обработки OTTO.", "Server settings ALLOW the worker to send availability updates after confirmed OTTO processing.")
        : tr("Изменения доступности в OTTO сейчас заблокированы серверными флагами.", "OTTO availability updates are currently disabled by server flags.");
      const actionLabel = action === "start" ? tr("Запустить", "Start") : action === "resume" ? tr("Продолжить", "Resume") : tr("Повторить очередь", "Retry queue");
      const timing = action === "retry"
        ? tr("Повтор получат только задания, разрешённые текущим состоянием и серверными проверками; уже просроченные задания могут стать доступными сразу.", "Only jobs permitted by current state and server checks will be retried; already overdue jobs may become eligible immediately.")
        : tr("Вызовы начнутся после наступления времени заданий и прохождения серверных проверок; при продолжении просроченные задания могут стать доступными сразу.", "Execution starts after scheduled timestamps and server checks; when resuming, overdue jobs may become eligible immediately.");
      if (!window.confirm(tr(`${actionLabel} расписание OttoRestart?\n\n${productStatus}\n${availabilityStatus}\n\n${timing}`, `${actionLabel} OttoRestart schedule?\n\n${productStatus}\n${availabilityStatus}\n\n${timing}`))) return;
    }
    if (action === "cancel" && !window.confirm(tr("Отменить будущие задания этого расписания? Уже начатые внешние операции не затрагиваются.", "Cancel upcoming tasks in this schedule? External operations already in progress are unaffected."))) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await api.controlDripBatch(batch.id, account, action, batch.version, idempotencyKey(action, isEn));
      if (["start", "resume", "retry", "retry-errors"].includes(action)) {
        const productWriteAvailable = Boolean(currentSettings?.mode === "PRODUCTION"
          && currentSettings.otto.readEnabled && currentSettings.publication.productWriteEnabled);
        const actionLabel = action === "start" ? tr("Расписание запущено", "Schedule started") : action === "resume" ? tr("Расписание продолжено", "Schedule resumed") : tr("Повтор очереди запрошен", "Queue retry requested");
        setNotice(productWriteAvailable
          ? tr(`${actionLabel}. При наступлении времени worker повторно проверит QC и флаги; отправка товара в OTTO возможна.`, `${actionLabel}. When due, the worker will re-check QC and flags; OTTO submission is permitted.`)
          : tr(`${actionLabel}. Отправка товара в OTTO заблокирована текущими серверными флагами.`, `${actionLabel}. OTTO submission is currently disabled by server flags.`));
      } else {
        setNotice(tr(`Состояние расписания обновлено: ${batchStatusLabels[batch.status]}. Внешние операции не запускались этим действием.`, `Schedule status updated: ${batchStatusLabels[batch.status]}. No external operations were triggered by this action.`));
      }
      setDetail(null);
      setReload((value) => value + 1);
    } catch (cause) { setError(errorText(cause, isEn)); }
    finally { setBusy(false); }
  }

  async function triggerBatchNow(batch: RestartDripBatch) {
    if (busy) return;
    if (batch.account !== account) {
      setError(tr("Аккаунт расписания изменился. Обновите список и повторите действие.", "Schedule account changed. Refresh list and retry."));
      return;
    }
    if (!currentSettings || settingsLoading || settingsError) {
      setSettingsError(tr("Не удалось подтвердить текущие серверные флаги. Обновите настройки перед немедленной отправкой.", "Failed to confirm current server flags. Refresh settings before triggering."));
      return;
    }
    const productWriteAvailable = Boolean(currentSettings.mode === "PRODUCTION"
      && currentSettings.otto.readEnabled && currentSettings.publication.productWriteEnabled);
    const productStatus = productWriteAvailable
      ? tr("Серверные настройки разрешают worker продолжить обычные проверки и отправку товара.", "Server settings allow the worker to continue normal checks and product submission.")
      : tr("Отправка товара сейчас заблокирована серверными флагами; worker сохранит эту защиту.", "Product submission is currently blocked by server flags; the worker keeps this safeguard.");
    const confirmed = window.confirm(
      tr(
        `Выгрузить сейчас уже наступившие задания расписания?\n\nАккаунт: ${batch.account}\nРасписание: ${batch.name}\n\nБудут переданы только release-задания, наступившие к моменту запроса. Будущие даты и состояние расписания не изменятся. ${productStatus}\n\nПродолжить?`,
        `Dispatch already-due tasks for this schedule now?\n\nAccount: ${batch.account}\nSchedule: ${batch.name}\n\nOnly release tasks due at this moment will be dispatched. Future dates and overall schedule remain unchanged. ${productStatus}\n\nContinue?`,
      ),
    );
    if (!confirmed) return;

    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api.triggerDripBatchNow(
        batch.id, account, batch.version, idempotencyKey("trigger-now", isEn),
      );
      setNotice(result.status === "QUEUED"
        ? tr(
            `Запрошена немедленная диспетчеризация ${result.dueItemCount} уже наступивших заданий для ${batch.account}. Worker повторно проверит состояние расписания, поколение, QC и серверные флаги; будущие позиции не изменены.`,
            `Immediate dispatch requested for ${result.dueItemCount} due task(s) on ${batch.account}. Worker will re-check schedule state, generation, QC, and server flags; future items remain unchanged.`,
          )
        : tr(
            `На момент запроса не было новых наступивших заданий для диспетчеризации (${batch.account} · ${batch.name}). Будущее расписание не изменено.`,
            `No new due tasks to dispatch right now (${batch.account} · ${batch.name}). Future schedule unchanged.`,
          ));
      setReload((value) => value + 1);
    } catch (cause) {
      setError(errorText(cause, isEn));
    } finally {
      setBusy(false);
    }
  }

  const [detailFilter, setDetailFilter] = useState("");
  async function showItems(batch: RestartDripBatch, page = 1, status = detailFilter) {
    setBusy(true); setError("");
    try {
      setDetailFilter(status);
      const result = await api.listDripBatchItems(batch.id, account, { page, pageSize: PAGE_SIZE, status: status || undefined });
      if (requestAccount.current !== account) return;
      setDetail({ batchId: batch.id, items: result.items, page: result.page.page, totalPages: result.page.totalPages });
    } catch (cause) { setError(errorText(cause, isEn)); }
    finally { setBusy(false); }
  }

  function changeScheduleField(change: () => void) {
    change();
    setPreview(null);
  }

  return <section className="page-section queue-scheduler-page production-drip-page">
    <div className="page-heading">
      <div><div className="eyebrow">OTTORESTART · DRIP FEED</div><h1>{tr("Очередь и расписание", "Queue & Schedule")}</h1>
        <p>{tr("Расписание и задания хранятся в backend OttoRestart. Внешние действия определяются серверными флагами и проверяются worker перед выполнением.", "Schedules and jobs are stored in OttoRestart backend. External writes depend on server flags and are verified by the worker before execution.")}</p></div>
      <span className="phase-chip"><ShieldCheck size={13} /> {currentSettings?.mode || (settingsError ? tr("Конфигурация недоступна", "Config unavailable") : tr("Проверяем настройки", "Checking settings"))}</span>
    </div>
    <WorkflowStepper active="queue" />

    {error ? <ApiState kind="error" description={error} onRetry={() => setReload((value) => value + 1)} /> : null}
    {notice ? <p className="production-drip-notice" role="status">{notice}</p> : null}

    <section className="surface-card production-drip-card" aria-label={tr("Текущие серверные разрешения", "Current server permissions")}>
      <div className="card-heading"><div><h2>{tr("Разрешения backend", "Backend permissions")} · {account}</h2>
        <p>{settingsLoading ? tr("Читаем текущую серверную конфигурацию…", "Reading current server config…") : settingsError ? tr("Старт, продолжение и повтор очереди заблокированы, пока конфигурация не подтверждена.", "Start, resume, and retry are locked until config is confirmed.") : tr("Статус отражает настройки backend на момент последнего чтения; worker повторно проверяет флаги при выполнении.", "Status reflects backend flags from the last read; worker re-checks flags before running.")}</p></div>
        <button type="button" className="review-secondary" disabled={settingsLoading} onClick={() => setSettingsReload((value) => value + 1)}><RefreshCw size={14} /> {tr("Обновить флаги", "Refresh flags")}</button></div>
      {settingsError ? <ApiState kind="error" description={settingsError} onRetry={() => setSettingsReload((value) => value + 1)} /> : null}
      {currentSettings ? <div className="production-drip-section-heading"><div>
        <span>{tr("OTTO чтение:", "OTTO read:")} <strong>{currentSettings.otto.readEnabled ? tr("включено", "enabled") : tr("выключено", "disabled")}</strong></span>
        <span> · {tr("Отправка товара:", "Product write:")} <strong>{currentSettings.publication.productWriteEnabled ? tr("разрешена флагом", "enabled by flag") : tr("заблокирована", "disabled")}</strong></span>
        <span> · {tr("Доступность:", "Availability:")} <strong>{currentSettings.publication.availabilityWriteEnabled ? tr("разрешена флагом", "enabled by flag") : tr("заблокирована", "disabled")}</strong></span>
      </div></div> : null}
    </section>

    <DurableBackgroundJobs account={account} />

    <section className="surface-card production-drip-card">
      <div className="card-heading"><div><h2>{tr("Новое расписание", "New schedule")}</h2><p>{tr("Доступны только сохранённые READY-операции с актуальным PASSED_AUTO QC.", "Only saved READY operations with valid PASSED_AUTO QC are available.")}</p></div>
        <span className="production-drip-lock"><ShieldCheck size={14} /> {tr("Старт требует подтверждения флагов", "Start requires confirmed flags")}</span></div>
      <div className="production-drip-form">
        <label>{tr("Название", "Name")}<input value={name} maxLength={160} onChange={(event) => changeScheduleField(() => setName(event.target.value))} placeholder={tr("Например, JV · 3M · ноябрь", "e.g., JV · 3M · Nov")} /></label>
        <label>{tr("Дата начала", "Start date")}<input type="date" value={startDate} onChange={(event) => changeScheduleField(() => setStartDate(event.target.value))} /></label>
        <label>{tr("Время", "Time")}<input type="time" value={dailyTime} onChange={(event) => changeScheduleField(() => setDailyTime(event.target.value))} /></label>
        <label>IANA timezone<input value={timezone} maxLength={100} onChange={(event) => changeScheduleField(() => setTimezone(event.target.value))} placeholder="Europe/Berlin" /></label>
        <label>{tr("Дней", "Days")}<input type="number" min={1} max={30} value={totalDays} onChange={(event) => changeScheduleField(() => setTotalDays(Math.max(1, Math.min(30, Number(event.target.value) || 1))))} /></label>
      </div>

      {loading ? <ApiState kind="loading" label={tr("Загружаем READY-операции и расписания…", "Loading READY operations and schedules…")} /> : candidateData ? <>
        <div className="production-drip-section-heading"><div><h3>{tr("READY-операции", "READY operations")} · {account}</h3><p>{tr("Выбрано", "Selected")} {selectedProducts.length}. {tr("Период и фабрика должны совпадать.", "Period and factory must match.")}</p></div>
          <button type="button" className="review-secondary" disabled={busy} onClick={() => setReload((value) => value + 1)}><RefreshCw size={14} /> {tr("Обновить", "Refresh")}</button></div>
        {!candidateData.items.length ? <ApiState kind="empty" title={tr("READY-операций нет", "No READY operations")} description={tr("Здесь появятся только операции, которые прошли backend QC.", "Only operations that passed backend QC appear here.")} /> : <>
          <div className="restart-table-wrap production-drip-table-wrap"><table className="restart-table"><thead><tr><th>{tr("Выбор", "Select")}</th><th>{tr("Исходный товар", "Source product")}</th><th>{tr("Период", "Period")}</th><th>{tr("Фабрика", "Factory")}</th><th>Target SKU / GTIN</th><th>QC</th></tr></thead>
            <tbody>{candidateData.items.map((product) => <tr key={product.id}>
              <td><input type="checkbox" aria-label={tr(`Выбрать ${product.sku ?? product.ean ?? product.id}`, `Select ${product.sku ?? product.ean ?? product.id}`)} checked={selectedIds.has(product.id)} disabled={busy || product.status !== "READY" || !product.operationId} onChange={(event) => updateSelection(product, event.target.checked)} /></td>
              <td><strong>{product.title || tr("Название отсутствует", "No title")}</strong><small>{product.sku || tr("SKU отсутствует", "No SKU")} · EAN {product.ean || "—"}</small></td>
              <td>{product.period || "—"}</td><td>{product.factoryName || product.factoryId || "—"}</td>
              <td>{product.targetSku || "—"}<small>{product.newEan || tr("GTIN не назначен", "GTIN not assigned")}</small></td>
              <td><span className="production-drip-ready">{product.status}</span></td>
            </tr>)}</tbody>
          </table></div>
          <div className="pagination-bar production-drip-pagination"><span>{tr("Страница", "Page")} {candidateData.page.page} {tr("из", "of")} {Math.max(1, candidateData.page.totalPages)} · {tr("всего", "total")} {candidateData.page.total.toLocaleString(locale)}</span><div>
            <button type="button" aria-label={tr("Предыдущая страница кандидатов", "Previous candidates page")} disabled={candidatePage <= 1 || busy} onClick={() => setCandidatePage((page) => page - 1)}><ChevronLeft size={16} /></button>
            <button type="button" aria-label={tr("Следующая страница кандидатов", "Next candidates page")} disabled={candidatePage >= candidateData.page.totalPages || busy} onClick={() => setCandidatePage((page) => page + 1)}><ChevronRight size={16} /></button>
          </div></div>
        </>}
      </> : null}

      {preview ? <div className="production-drip-preview" role="region" aria-label={tr("Предварительное распределение расписания", "Schedule preview distribution")}>
        <div><strong>{tr("Предварительное распределение", "Schedule preview")}</strong><span>{preview.itemCount} {tr("операций", "operations")} · {preview.period} · {preview.timezone}</span></div>
        <ul>{preview.distribution.map((day) => <li key={day.dayNumber}><span>{tr("День", "Day")} {day.dayNumber}</span><span>{formattedDate(day.scheduledAt, preview.timezone, locale)}</span><strong>{day.count}</strong></li>)}</ul>
        <p>{tr("Preview не сохраняется и не вызывает внешние сервисы.", "Preview is not saved and does not call external services.")}</p>
      </div> : null}
      <div className="production-drip-actions">
        <span>{selectedProducts.length ? `${selectedProducts.length} ${tr("выбрано", "selected")}${sameCohort ? ` · ${selectedProducts[0].period} · ${selectedProducts[0].factoryName || selectedProducts[0].factoryId || tr("фабрика не указана", "factory unspecified")}` : tr(" · смешанные фабрики/периоды", " · mixed factories/periods")}` : tr("Выберите READY-операции для preview.", "Select READY operations to preview.")}</span>
        <button type="button" className="review-secondary" disabled={busy || loading || !canPreview} onClick={() => void previewSchedule()}><CalendarClock size={14} /> Preview</button>
        <button type="button" className="primary-action" disabled={busy || !preview || !canPreview} onClick={() => void createDraft()}><ListChecks size={14} /> {tr("Сохранить черновик", "Save draft")}</button>
      </div>
    </section>

    <section className="surface-card production-drip-card">
      <div className="card-heading"><div><h2>{tr("Сохранённые расписания", "Saved schedules")} · {account}</h2><p>{tr("Постраничный список backend batches; управление меняет только локальные задания OttoRestart.", "Paginated backend batches; controls modify local OttoRestart tasks only.")}</p></div></div>
      {loading && !batches.length ? <ApiState kind="loading" label={tr("Загружаем расписания…", "Loading schedules…")} /> : !batches.length ? <ApiState kind="empty" title={tr("Сохранённых расписаний пока нет", "No saved schedules yet")} description={tr("После создания черновики появятся здесь.", "Drafts appear here after creation.")} /> : <div className="restart-table-wrap production-drip-table-wrap"><table className="restart-table"><thead><tr><th>{tr("Название", "Name")}</th><th>{tr("Аккаунт / когорта", "Account / cohort")}</th><th>{tr("Начало", "Start")}</th><th>{tr("Товары", "Products")}</th><th>{tr("Статус", "Status")}</th><th>{tr("Действия", "Actions")}</th></tr></thead>
        <tbody>{batches.map((batch) => <tr key={batch.id}>
          <td><strong>{batch.name}</strong><small>{batch.id.slice(0, 8)} · {tr("создана", "created")} {formattedDate(batch.createdAt, undefined, locale)}</small></td>
          <td>{batch.account} · {batch.period}<small>{batch.factoryId || tr("Фабрика не указана", "Factory unspecified")}</small></td>
          <td>{batch.scheduledStartAt ? formattedDate(batch.scheduledStartAt, batch.timezone, locale) : "—"}<small>{batch.dailyTime || ""} {batch.timezone || ""}</small></td>
          <td>{batch.itemCount}</td><td><span className={`status-pill production-drip-status status-${batch.status.toLowerCase()}`}>{batchStatusLabels[batch.status]}</span></td>
          <td><div className="production-drip-row-actions">
            <button type="button" className="review-secondary" disabled={busy || batch.status === "DRAFT"} onClick={() => void (detail?.batchId === batch.id ? setDetail(null) : showItems(batch))}>{tr("Состав", "Items")}</button>
            {batch.status === "DRAFT" ? <button type="button" className="review-secondary" disabled={busy || settingsLoading || !currentSettings || Boolean(settingsError)} onClick={() => void controlBatch(batch, "start")}><Play size={13} /> {tr("Старт", "Start")}</button> : null}
            {batch.status === "SCHEDULED" || batch.status === "ACTIVE" ? <button type="button" className="review-secondary" disabled={busy} onClick={() => void controlBatch(batch, "pause")}><CirclePause size={13} /> {tr("Пауза", "Pause")}</button> : null}
            {batch.status === "SCHEDULED" || batch.status === "ACTIVE" ? <button type="button" className="review-secondary production-drip-trigger" disabled={busy || settingsLoading || !currentSettings || Boolean(settingsError)} onClick={() => void triggerBatchNow(batch)}><Play size={13} /> {tr("Выгрузить сейчас", "Run now")}</button> : null}
            {batch.status === "PAUSED" ? <button type="button" className="review-secondary" disabled={busy || settingsLoading || !currentSettings || Boolean(settingsError)} onClick={() => void controlBatch(batch, "resume")}><CirclePlay size={13} /> {tr("Продолжить", "Resume")}</button> : null}
            {batch.status !== "CANCELLED" && batch.status !== "COMPLETED" ? <button type="button" className="review-secondary" disabled={busy} onClick={() => void controlBatch(batch, "cancel")}><X size={13} /> {tr("Отменить", "Cancel")}</button> : null}
            {batch.status !== "DRAFT" && batch.status !== "CANCELLED" ? <button type="button" className="review-secondary" disabled={busy || settingsLoading || !currentSettings || Boolean(settingsError)} onClick={() => void controlBatch(batch, "retry-errors")}><RefreshCw size={13} /> {tr("Повторить ошибочные товары", "Retry errors")}</button> : null}
            {batch.status === "SCHEDULED" || batch.status === "ACTIVE" || batch.status === "PAUSED" ? <button type="button" className="review-secondary" disabled={busy || settingsLoading || !currentSettings || Boolean(settingsError)} onClick={() => void controlBatch(batch, "retry")}><RefreshCw size={13} /> {tr("Повторить очередь", "Retry queue")}</button> : null}
          </div></td>
        </tr>)}</tbody></table></div>}
      {detail ? <div className="production-drip-item-detail">
        <div className="production-drip-section-heading"><div><h3>{tr("Элементы расписания", "Schedule items")}</h3><p>{tr("READY_TO_SUBMIT означает готовность к следующему backend-этапу, не отправку в OTTO.", "READY_TO_SUBMIT means ready for the next backend step, not submitted to OTTO.")}</p></div>
          <button type="button" className="review-secondary" onClick={() => setDetail(null)}>{tr("Закрыть", "Close")}</button></div>
        {!detail.items.length ? <ApiState kind="empty" title={tr("Элементов пока нет", "No items yet")} description={tr("Состав черновика не создаётся до явного старта расписания.", "Draft items are not generated until the schedule starts.")} /> : <><div role="tablist" aria-label={tr("Состояние товаров плана", "Schedule item status")}>{[["", tr("Все", "All")], ["waiting", tr("Ожидают", "Waiting")], ["processing", tr("Обрабатываются", "Processing")], ["errors", tr("Ошибки", "Errors")], ["published", tr("Опубликованы", "Published")]].map(([value,label]) => <button type="button" role="tab" aria-selected={detailFilter === value} key={value} disabled={busy} onClick={() => { const batch = batches.find((b) => b.id === detail.batchId); if (batch) void showItems(batch,1,value); }}>{label}</button>)}</div>
          <div className="restart-table-wrap production-drip-table-wrap"><table className="restart-table"><thead><tr><th>{tr("Время", "Time")}</th><th>{tr("Исходный SKU / EAN", "Source SKU / EAN")}</th><th>Target SKU</th><th>{tr("Ревизия", "Revision")}</th><th>{tr("Состояние", "State")}</th><th>{tr("Попытки", "Attempts")}</th></tr></thead>
          <tbody>{detail.items.map((item) => <tr key={item.id}><td>{formattedDate(item.scheduledAt, undefined, locale)}</td><td>{item.sourceSku || "—"}<small>EAN {item.sourceEan}</small></td><td>{item.targetSku || "—"}</td><td>v{item.revisionNumber} · {item.payloadHash?.slice(0, 12) || "—"}</td><td>{itemStatusLabel(item.status, isEn)}{item.lastErrorCode ? <small role="status">{item.lastErrorCode}</small> : null}</td><td>{item.releaseAttempts + item.totalAttempts}</td></tr>)}</tbody>
        </table></div></>}
        {detail.totalPages > 1 ? <div className="pagination-bar production-drip-pagination"><span>{tr("Страница", "Page")} {detail.page} {tr("из", "of")} {detail.totalPages}</span><div>
          <button type="button" aria-label={tr("Предыдущая страница элементов", "Previous items page")} disabled={busy || detail.page <= 1} onClick={() => { const batch = batches.find((row) => row.id === detail.batchId); if (batch) void showItems(batch, detail.page - 1); }}><ChevronLeft size={16} /></button>
          <button type="button" aria-label={tr("Следующая страница элементов", "Next items page")} disabled={busy || detail.page >= detail.totalPages} onClick={() => { const batch = batches.find((row) => row.id === detail.batchId); if (batch) void showItems(batch, detail.page + 1); }}><ChevronRight size={16} /></button>
        </div></div> : null}
      </div> : null}
      {batchPageData && batchPageData.page.totalPages > 1 ? <div className="pagination-bar production-drip-pagination"><span>{tr("Страница", "Page")} {batchPageData.page.page} {tr("из", "of")} {batchPageData.page.totalPages} · {tr("всего", "total")} {batchPageData.page.totalItems.toLocaleString(locale)}</span><div>
        <button type="button" aria-label={tr("Предыдущая страница расписаний", "Previous schedules page")} disabled={busy || batchPage <= 1} onClick={() => setBatchPage((page) => page - 1)}><ChevronLeft size={16} /></button>
        <button type="button" aria-label={tr("Следующая страница расписаний", "Next schedules page")} disabled={busy || batchPage >= batchPageData.page.totalPages} onClick={() => setBatchPage((page) => page + 1)}><ChevronRight size={16} /></button>
      </div></div> : null}
    </section>
  </section>;
}
