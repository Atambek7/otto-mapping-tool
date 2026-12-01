"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Database,
  Factory,
  FileText,
  Globe,
  Loader2,
  ScanSearch,
  Sparkles,
  Upload,
} from "lucide-react";
import { useRestartAccount } from "@/features/state/restart-account";
import { catalogDemoService } from "@/features/catalogs/service";
import { RestartApiClient } from "@/features/api/client";
import { describeImportError, describeImportRunError } from "@/features/catalogs/import-diagnostics";
import type { RestartDiscoveryCandidate, RestartDiscoveryRun, RestartDiscoverySchedule, RestartImportRunRow } from "@/features/api/types";
import { RuntimeModeGate } from "@/components/runtime-mode-gate";
import { useLocaleText } from "@/features/i18n";
import { useRestartTimezone } from "@/features/state/restart-timezone";
import { getOttoRestartMode, isOttoRestartDemoMode } from "@/features/runtime-mode";
import "./discover.css";

const restartApi = new RestartApiClient();

export function DiscoverView() {
  const { tr, locale, isEn } = useLocaleText();
  const { formatEventTime } = useRestartTimezone();
  const { account } = useRestartAccount();
  const mode = getOttoRestartMode();
  const isDemo = isOttoRestartDemoMode("discover");

  // Bulk Import State
  const [importText, setImportText] = useState("");
  const [importLoading, setImportLoading] = useState(false);
  const [importResult, setImportResult] = useState<any | null>(null);
  const [importRun, setImportRun] = useState<any | null>(null);
  const [baselineRun, setBaselineRun] = useState<any | null>(null);
  const [importRows, setImportRows] = useState<RestartImportRunRow[]>([]);
  const [importFilename, setImportFilename] = useState("paste_input.txt");
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [scanRun, setScanRun] = useState<RestartDiscoveryRun | null>(null);
  const [scanCandidates, setScanCandidates] = useState<RestartDiscoveryCandidate[]>([]);
  const [onlyDiscoveryCandidates, setOnlyDiscoveryCandidates] = useState(true);
  const [candidatesPage, setCandidatesPage] = useState(1);
  const [candidatesTotalPages, setCandidatesTotalPages] = useState(1);
  const [candidatesTotalCount, setCandidatesTotalCount] = useState<number | null>(null);
  const [candidatesCandidateCount, setCandidatesCandidateCount] = useState<number | null>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [schedule, setSchedule] = useState<RestartDiscoverySchedule | null>(null);
  const [scheduleEnabledDraft, setScheduleEnabledDraft] = useState(false);
  const [scheduleSaving, setScheduleSaving] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [scanFromDate, setScanFromDate] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importIdempotencyKey = useRef<string | null>(null);

  useEffect(() => {
    if (!scanFromDate) {
      setScanFromDate(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
    }
  }, [scanFromDate]);

  useEffect(() => {
    setImportRun(null);
    setBaselineRun(null);
    setImportRows([]);
    setImportError(null);
    setScanRun(null);
    setScanCandidates([]);
    setCandidatesPage(1);
    setCandidatesTotalPages(1);
    setCandidatesTotalCount(null);
    setCandidatesCandidateCount(null);
    setScanError(null);
    setScheduleError(null);
    if (mode !== "PRODUCTION" || isDemo) {
      setSchedule(null);
      return;
    }
    const controller = new AbortController();
    void Promise.all([
      restartApi.getDiscoverySchedule(account, controller.signal),
      restartApi.listDiscoveryRuns(account, { limit: 1, signal: controller.signal }),
      restartApi.listImportRuns(account, 20, controller.signal),
    ]).then(async ([nextSchedule, runs, importRuns]) => {
      if (controller.signal.aborted) return;
      setSchedule(nextSchedule);
      setScheduleEnabledDraft(nextSchedule.enabled);
      const latestBaseline = importRuns.items.find((item) => item.runType === "FILE_IMPORT" && item.runMode === "BASELINE");
      setBaselineRun(latestBaseline ?? null);
      let rememberedRunId: string | null = null;
      try {
        rememberedRunId = window.localStorage.getItem(`otto_restart:last_import_run:${account}`);
      } catch {
        // The run remains available through the API even when browser storage is disabled.
      }
      if (rememberedRunId) {
        void restartApi.getImportRun(rememberedRunId, account, controller.signal).then(async (savedRun) => {
          if (controller.signal.aborted) return;
          setImportRun(savedRun);
        }).catch((error: any) => {
          if (!controller.signal.aborted) setImportError(`${error?.code ?? "RUN_STATUS_ERROR"}: ${error?.message ?? tr("Не удалось восстановить последний импорт.", "Failed to restore last import.")}`);
        });
      }
      const latest = runs.items[0];
      if (!latest) return;
      setScanRun(latest);
      const runId = latest.id ?? latest.runId;
      if (!runId) return;
      const [freshRun, candidates] = await Promise.all([
        restartApi.getDiscoveryRun(runId, account, controller.signal),
        restartApi.getDiscoveryCandidates(runId, account, {
          page: 1,
          pageSize: 100,
          onlyCandidates: true,
          signal: controller.signal,
        }),
      ]);
      if (!controller.signal.aborted) {
        setScanRun(freshRun);
        applyCandidatesResponse(candidates);
      }
    }).catch((error: any) => {
      if (!controller.signal.aborted) setScanError(`${error?.code ?? "DISCOVERY_STATUS_ERROR"}: ${error?.message ?? tr("Не удалось загрузить статус обнаружения.", "Failed to load discovery status.")}`);
    });
    return () => controller.abort();
  }, [account, isDemo, mode]);

  function resetImportState() {
    setImportResult(null);
    setImportRun(null);
    setImportRows([]);
    setImportError(null);
    importIdempotencyKey.current = null;
  }

  function handleFillSample() {
    setImportText("DEMO-SKU-3M\nDEMO-SKU-12M");
    setImportFile(null);
    setImportFilename("paste_input.txt");
    resetImportState();
  }

  async function handleImportSubmit(e: React.FormEvent) {
    e.preventDefault();
    if ((!importText.trim() && !importFile) || importLoading) return;

    setImportLoading(true);
    setImportError(null);
    setImportResult(null);

    try {
      const filename = importFile?.name ?? importFilename;
      const res = isDemo
        ? await catalogDemoService.pasteImportContentAsync(account, importText, filename, true)
        : importFile
          ? await restartApi.previewSourceImportFile(account, importFile)
          : await restartApi.previewSourceImport(account, importText, filename);
      const status = String(res?.status ?? res?.summary?.status ?? res?.code ?? "");
      const message = String(res?.message ?? res?.error ?? res?.detail ?? "");
      if (res && typeof res === "object" && (res.summary || status)) {
        setImportResult({ ...res, status, message });
      } else {
        setImportError(`${status || "UNVERIFIED"}: ${message || tr("Backend не подтвердил результат.", "Backend did not confirm result.")}`);
        return;
      }

      if (isDemo) return;
      if (res?.previewCompleted !== true) {
        setImportError(tr("PREVIEW_UNVERIFIED: backend не подтвердил проверку файла.", "PREVIEW_UNVERIFIED: backend did not confirm file validation."));
        return;
      }
      const validRows = Number(res?.counts?.valid ?? 0);
      if (!Number.isFinite(validRows) || validRows < 1) {
        setImportError(tr("NO_VALID_ROWS: исправьте формат EAN/SKU перед импортом.", "NO_VALID_ROWS: fix EAN/SKU format before importing."));
        return;
      }

      if (!importIdempotencyKey.current) importIdempotencyKey.current = `manual-${crypto.randomUUID()}`;
      const accepted = importFile
        ? await restartApi.commitSourceImportFile(account, importFile, importIdempotencyKey.current)
        : await restartApi.commitSourceImport(account, importText, importIdempotencyKey.current, filename);
      try {
        window.localStorage.setItem(`otto_restart:last_import_run:${account}`, accepted.runId);
      } catch {
        // Do not turn an accepted server-side import into a UI error.
      }
      setImportResult(null);
      setImportRows([]);
      const initialRun = { ...accepted, id: accepted.runId, runState: accepted.status };
      setImportRun(initialRun);
      window.dispatchEvent(new CustomEvent("ottorestart:import-started", { detail: { account, runId: accepted.runId } }));
      const freshRun = await restartApi.getImportRun(accepted.runId, account);
      setImportRun(freshRun);
    } catch (err: any) {
      setImportError(`LOOKUP_ERROR: ${err?.message || tr("Не удалось получить ответ backend.", "Failed to get backend response.")}`);
    } finally {
      setImportLoading(false);
    }
  }

  async function handleImportRunRefresh() {
    const runId = importRun?.id ?? importRun?.runId;
    if (!runId || importLoading) return;
    setImportLoading(true);
    setImportError(null);
    try {
      const result = await restartApi.getImportRun(runId, account);
      setImportRun(result);
      if (["SUCCEEDED", "PARTIAL", "FAILED", "CANCELLED"].includes(result.runState)) {
        const rows = await restartApi.getImportRunRows(runId, account, { page: 1, pageSize: 100 });
        setImportRows(rows.items);
        if (result.runMode === "BASELINE") setBaselineRun(result);
      }
    } catch (err: any) {
      setImportError(`${err?.code ?? "RUN_STATUS_ERROR"}: ${err?.message || tr("Не удалось обновить статус импорта.", "Failed to refresh import status.")}`);
    } finally {
      setImportLoading(false);
    }
  }

  async function handleConfirmBaseline() {
    const runId = baselineRun?.runId ?? baselineRun?.id;
    if (!runId || !baselineRun?.runState || !["SUCCEEDED", "PARTIAL"].includes(baselineRun.runState) || importLoading) return;
    setImportLoading(true);
    setImportError(null);
    try {
      await restartApi.confirmDiscoveryBaseline(account, runId);
      const nextSchedule = await restartApi.getDiscoverySchedule(account);
      setSchedule(nextSchedule);
      setScheduleEnabledDraft(nextSchedule.enabled);
    } catch (error: any) {
      setImportError(`${error?.code ?? "BASELINE_CONFIRMATION_ERROR"}: ${error?.message ?? tr("Backend не подтвердил baseline.", "Backend did not confirm baseline.")}`);
    } finally {
      setImportLoading(false);
    }
  }

  const hasActiveCursor = Boolean(schedule?.lastSuccessfulCutoff);
  const scanRunId = scanRun?.id ?? scanRun?.runId ?? null;
  const isScanActive = Boolean(
    scanRun && !["SUCCEEDED", "PARTIAL", "FAILED", "CANCELLED"].includes(String(scanRun.runState ?? "")),
  );
  const hasPendingRouting = scanCandidates.some((candidate) =>
    ["PENDING", "PROCESSING"].includes(String(candidate.routingState ?? "")),
  );

  function applyCandidatesResponse(res: {
    items: RestartDiscoveryCandidate[];
    page?: number;
    totalPages?: number;
    totalCount?: number;
    candidateCount?: number;
  }) {
    setScanCandidates(res.items);
    setCandidatesPage(Math.max(1, Number(res.page ?? 1) || 1));
    setCandidatesTotalPages(Math.max(1, Number(res.totalPages ?? 1) || 1));
    setCandidatesTotalCount(typeof res.totalCount === "number" ? res.totalCount : null);
    setCandidatesCandidateCount(typeof res.candidateCount === "number" ? res.candidateCount : null);
  }

  function formatUtcTimestamp(value: string | null | undefined): string {
    if (!value) return "—";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return "—";
    try {
      return `${new Intl.DateTimeFormat(locale, {
        dateStyle: "short",
        timeStyle: "medium",
        timeZone: "UTC",
      }).format(parsed)} UTC`;
    } catch {
      return `${parsed.toISOString().slice(0, 19).replace("T", " ")} UTC`;
    }
  }

  async function handleCandidateQueryChange(nextOnlyCandidates: boolean, nextPage: number) {
    const runId = scanRun?.id ?? scanRun?.runId;
    setOnlyDiscoveryCandidates(nextOnlyCandidates);
    setCandidatesPage(nextPage);
    if (!runId || scanLoading) return;
    setScanLoading(true);
    setScanError(null);
    try {
      const candidates = await restartApi.getDiscoveryCandidates(runId, account, {
        page: nextPage,
        pageSize: 100,
        onlyCandidates: nextOnlyCandidates,
      });
      applyCandidatesResponse(candidates);
    } catch (error: any) {
      setScanError(formatScanError(error, tr("Не удалось загрузить список кандидатов.", "Failed to load candidates list.")));
    } finally {
      setScanLoading(false);
    }
  }

  function formatScanError(error: any, fallback: string): string {
    const code = String(error?.code ?? "SCAN_ERROR");
    const message = String(error?.message ?? fallback);
    if (code === "CURSOR_WINDOW_TOO_WIDE") {
      return tr(
        "С последней проверки прошло больше 16 дней — загрузите свежий базовый список (Baseline) ниже и повторите проверку.",
        "More than 16 days have passed since the last check — import and confirm a current baseline below before scanning.",
      );
    }
    if (code === "FROM_DATE_MANAGED_BY_CURSOR") {
      return tr(
        "Для аккаунта уже сохранена дата последней проверки — обновите страницу и нажмите «Проверить новые товары сейчас».",
        "A check window is already tracked for this account — refresh the page and click Check new products now.",
      );
    }
    if (code === "SCAN_ALREADY_ACTIVE") {
      return tr(
        "Проверка для этого аккаунта уже запущена. Дождитесь завершения текущей проверки.",
        "A check is already running for this account. Please wait until it finishes.",
      );
    }
    return `${message} (${code})`;
  }

  function describeRunErrorCode(code: string, page?: unknown): string {
    const pageSuffix = page != null ? ` (${tr("стр.", "page")} ${String(page)})` : "";
    switch (code) {
      case "DISCOVERY_APPLY_FAILED":
        return tr("Не удалось применить результаты проверки к каталогу.", "Could not apply check results to the catalog.") + pageSuffix;
      case "DISCOVERY_OBSERVATION_LIMIT":
        return tr("Слишком много изменений в OTTO за выбранный период.", "Too many OTTO changes in the selected period.") + pageSuffix;
      case "HTTP_429":
        return tr("OTTO временно ограничил частоту запросов — попробуйте чуть позже.", "OTTO temporarily rate-limited requests — please try again shortly.") + pageSuffix;
      default:
        return `${code}${pageSuffix}`;
    }
  }

  function describeScanRunState(state: string | undefined): { label: string; tone: string } {
    switch (String(state ?? "")) {
      case "PENDING":
        return { label: tr("В очереди", "Queued"), tone: "is-muted" };
      case "RUNNING":
        return { label: tr("Читаем OTTO…", "Reading OTTO…"), tone: "is-info" };
      case "STAGED":
        return { label: tr("Готовим результаты…", "Preparing results…"), tone: "is-info" };
      case "APPLYING":
        return { label: tr("Распределяем по каталогам…", "Applying to catalogs…"), tone: "is-info" };
      case "SUCCEEDED":
        return { label: tr("Выполнено", "Completed"), tone: "is-ok" };
      case "PARTIAL":
        return { label: tr("Завершено с замечаниями", "Completed with warnings"), tone: "is-warn" };
      case "FAILED":
        return { label: tr("Ошибка", "Failed"), tone: "is-err" };
      case "CANCELLED":
        return { label: tr("Отменено", "Cancelled"), tone: "is-muted" };
      default:
        return { label: String(state ?? "—"), tone: "is-muted" };
    }
  }

  function renderPeriodBadge(candidate: RestartDiscoveryCandidate) {
    if (candidate.period === "3M") {
      return <span className="discover-pill is-3m">{tr("3M · 3 мес.", "3M · 3 mo.")}</span>;
    }
    if (candidate.period === "12M") {
      return <span className="discover-pill is-12m">{tr("12M · 12 мес.", "12M · 12 mo.")}</span>;
    }
    if (candidate.classification === "NONE") {
      return <span className="discover-pill is-muted">{tr("Нет 3/12", "No 3/12")}</span>;
    }
    if (candidate.classification === "UNCHECKABLE" || candidate.classification === "AMBIGUOUS") {
      return <span className="discover-pill is-warn">{tr("Нужна проверка", "Needs review")}</span>;
    }
    return <span className="discover-pill is-muted">{candidate.classification}</span>;
  }

  function renderRouteBadge(candidate: RestartDiscoveryCandidate) {
    if (candidate.sourceType === "AFTERBUY" || candidate.sourceType === "AFTERCOOL") {
      return <span className="discover-pill is-afterbuy">{tr("Afterbuy (фабрика)", "Afterbuy (factory)")}</span>;
    }
    if (candidate.sourceType === "OTTO_DIRECT") {
      return <span className="discover-pill is-direct">OTTO Direct</span>;
    }
    if (candidate.classification === "NONE") {
      return <span className="discover-pill is-muted">—</span>;
    }
    switch (candidate.routingState) {
      case "PROCESSING":
        return <span className="discover-pill is-info">{tr("Ищем источник…", "Finding source…")}</span>;
      case "PENDING":
        return <span className="discover-pill is-info">{tr("В очереди поиска", "Queued for routing")}</span>;
      case "REVIEW":
        return <span className="discover-pill is-warn">{tr("Проверить вручную", "Manual review")}</span>;
      case "ERROR":
        return <span className="discover-pill is-err">{tr("Ошибка маршрута", "Routing error")}</span>;
      default:
        return <span className="discover-pill is-muted">{tr("Определяется", "Pending")}</span>;
    }
  }

  function describeCandidateOutcome(candidate: RestartDiscoveryCandidate): string {
    if (candidate.routingErrorCode) {
      return describeImportError(candidate.routingErrorCode, isEn);
    }
    switch (candidate.reductionState) {
      case "OPENED":
        return tr("Новый товар 3M/12M", "New 3M/12M product");
      case "UPDATED":
        return tr("Ограничение подтверждено / обновлено", "Restriction confirmed / updated");
      case "CLOSED":
        return tr("Снят с 3M/12M (вышел в ONLINE)", "Cleared (back ONLINE)");
      case "REPEATED":
        return tr("Уже был в списке (без изменений)", "Already tracked (unchanged)");
      case "NONE":
        return tr("Продаётся без ограничений 3M/12M", "Active without 3M/12M");
      case "PENDING":
        return tr("Ожидает обработки", "Waiting to process");
      case "IDENTITY_CONFLICT":
        return tr("Конфликт данных SKU / EAN", "SKU / EAN data conflict");
      case "STALE":
      case "CONFLICT":
      case "UNORDERED":
        return tr("Спорное или устаревшее время ответа OTTO", "Stale or conflicting OTTO timestamp");
      case "UNCHECKABLE":
        return tr("Не удалось распознать ответ OTTO", "Could not verify OTTO response");
      case "AMBIGUOUS":
        return tr("Противоречивые коды 3M и 12M", "Conflicting 3M and 12M codes");
      default:
        return candidate.reductionState ?? "—";
    }
  }

  async function handleStartScan() {
    if (scanLoading || mode !== "PRODUCTION") return;
    if (!hasActiveCursor && !scanFromDate) {
      setScanError(tr("FROM_DATE_REQUIRED: укажите начальную UTC-дату ограниченного сканирования.", "FROM_DATE_REQUIRED: specify a UTC start date for bounded scan."));
      return;
    }
    setScanLoading(true);
    setScanError(null);
    setScanCandidates([]);
    try {
      const fromDate = hasActiveCursor ? undefined : `${scanFromDate}T00:00:00Z`;
      const accepted = await restartApi.createDiscoveryScan(account, `manual-scan-${crypto.randomUUID()}`, fromDate);
      setScanRun(accepted);
      const runId = accepted.runId ?? accepted.id;
      if (runId) {
        const [freshRun, candidates, freshSchedule] = await Promise.all([
          restartApi.getDiscoveryRun(runId, account),
          restartApi.getDiscoveryCandidates(runId, account, {
            page: 1,
            pageSize: 100,
            onlyCandidates: onlyDiscoveryCandidates,
          }),
          restartApi.getDiscoverySchedule(account),
        ]);
        setScanRun(freshRun);
        applyCandidatesResponse(candidates);
        setSchedule(freshSchedule);
        setScheduleEnabledDraft(freshSchedule.enabled);
      }
    } catch (error: any) {
      setScanError(formatScanError(error, tr("Не удалось поставить обнаружение в очередь.", "Failed to enqueue discovery scan.")));
    } finally {
      setScanLoading(false);
    }
  }

  async function handleRefreshScan() {
    const runId = scanRun?.id ?? scanRun?.runId;
    if (!runId || scanLoading) return;
    setScanLoading(true);
    setScanError(null);
    try {
      const [freshRun, candidates, freshSchedule] = await Promise.all([
        restartApi.getDiscoveryRun(runId, account),
        restartApi.getDiscoveryCandidates(runId, account, {
          page: candidatesPage,
          pageSize: 100,
          onlyCandidates: onlyDiscoveryCandidates,
        }),
        restartApi.getDiscoverySchedule(account),
      ]);
      setScanRun(freshRun);
      applyCandidatesResponse(candidates);
      setSchedule(freshSchedule);
      setScheduleEnabledDraft(freshSchedule.enabled);
    } catch (error: any) {
      setScanError(formatScanError(error, tr("Не удалось обновить скан.", "Failed to refresh scan.")));
    } finally {
      setScanLoading(false);
    }
  }

  useEffect(() => {
    if (mode !== "PRODUCTION" || isDemo || !scanRunId || (!isScanActive && !hasPendingRouting)) {
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const poll = async () => {
      try {
        const [freshRun, candidates] = await Promise.all([
          restartApi.getDiscoveryRun(scanRunId, account, controller.signal),
          restartApi.getDiscoveryCandidates(scanRunId, account, {
            page: candidatesPage,
            pageSize: 100,
            onlyCandidates: onlyDiscoveryCandidates,
            signal: controller.signal,
          }),
        ]);
        if (cancelled || controller.signal.aborted) return;
        setScanRun(freshRun);
        applyCandidatesResponse(candidates);
        const stillActive = !["SUCCEEDED", "PARTIAL", "FAILED", "CANCELLED"].includes(String(freshRun.runState ?? ""));
        const stillPending = candidates.items.some((candidate) =>
          ["PENDING", "PROCESSING"].includes(String(candidate.routingState ?? "")),
        );
        if (!stillActive) {
          const freshSchedule = await restartApi.getDiscoverySchedule(account, controller.signal);
          if (!cancelled && !controller.signal.aborted) {
            setSchedule(freshSchedule);
            setScheduleEnabledDraft(freshSchedule.enabled);
          }
        }
        if (!stillActive && !stillPending) return;
      } catch (error: any) {
        if (!cancelled && !controller.signal.aborted && error?.name !== "AbortError") {
          setScanError(formatScanError(error, tr("Не удалось обновить скан.", "Failed to refresh scan.")));
        }
      }
      if (!cancelled && !controller.signal.aborted) {
        timer = setTimeout(poll, 3000);
      }
    };

    timer = setTimeout(poll, isScanActive ? 1500 : 3000);
    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [account, isDemo, mode, scanRunId, isScanActive, hasPendingRouting, candidatesPage, onlyDiscoveryCandidates]);

  async function handleSaveSchedule() {
    if (!schedule || scheduleSaving || mode !== "PRODUCTION") return;
    setScheduleSaving(true);
    setScheduleError(null);
    try {
      const next = await restartApi.updateDiscoverySchedule({
        account,
        enabled: scheduleEnabledDraft,
        timezone: schedule.timezone,
        weekday: schedule.weekday,
        localTime: schedule.localTime,
      });
      setSchedule(next);
      setScheduleEnabledDraft(next.enabled);
    } catch (error: any) {
      setScheduleError(`${error?.code ?? "SCHEDULE_ERROR"}: ${error?.message ?? tr("Не удалось сохранить расписание.", "Failed to save schedule.")}`);
    } finally {
      setScheduleSaving(false);
    }
  }

  function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFile(file);
    setImportFilename(file.name);
    resetImportState();

    if (file.name.toLowerCase().endsWith(".xlsx")) {
      // Never decode binary XLSX packages into the text area.
      setImportText("");
    } else {
      const reader = new FileReader();
      reader.onload = (event) => {
        const text = event.target?.result;
        if (typeof text === "string") {
          setImportText(text);
          resetImportState();
        }
      };
      reader.readAsText(file, "utf-8");
    }
    e.currentTarget.value = "";
  }

  useEffect(() => {
    const runId = importRun?.id ?? importRun?.runId;
    const state = String(importRun?.runState ?? "");
    if (!runId || ["SUCCEEDED", "PARTIAL", "FAILED", "CANCELLED"].includes(state)) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const fresh = await restartApi.getImportRun(runId, account);
        if (cancelled) return;
        setImportRun(fresh);
        if (["SUCCEEDED", "PARTIAL", "FAILED", "CANCELLED"].includes(fresh.runState)) {
          if (fresh.runMode === "BASELINE") setBaselineRun(fresh);
          return;
        }
      } catch (error: any) {
        if (!cancelled) setImportError(`${error?.code ?? "RUN_STATUS_ERROR"}: ${error?.message ?? tr("Не удалось обновить статус импорта.", "Failed to refresh import status.")}`);
      }
      if (!cancelled) timer = setTimeout(poll, 3000);
    };
    timer = setTimeout(poll, 1500);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [account, importRun?.id, importRun?.runId, importRun?.runState]);

  // Terminal-state row loading has its own effect. Updating runState inside
  // polling cancels that poll, so its asynchronous row response must not own
  // the final result table.
  useEffect(() => {
    const runId = importRun?.id ?? importRun?.runId;
    if (!runId || !["SUCCEEDED", "PARTIAL", "FAILED", "CANCELLED"].includes(String(importRun?.runState))) return;
    const controller = new AbortController();
    restartApi.getImportRunRows(runId, account, { page: 1, pageSize: 100, signal: controller.signal })
      .then((rows) => { if (!controller.signal.aborted) setImportRows(rows.items); })
      .catch((error) => { if (!controller.signal.aborted) setImportError(error instanceof Error ? error.message : tr("Не удалось загрузить строки импорта.", "Failed to load import rows.")); });
    return () => controller.abort();
  }, [account, importRun?.id, importRun?.runId, importRun?.runState]);

  const importStatus = String(importResult?.status ?? importResult?.summary?.status ?? "UNVERIFIED");
  const importSummary = importResult?.summary ?? {};
  const isDemoPreview =
    isDemo &&
    importStatus === "DEMO_ONLY" &&
    importSummary.dataScope === "DEMO_ONLY" &&
    (importResult?.dryRun === true || importSummary.dryRun === true);

  return (
    <RuntimeModeGate title={tr("Обнаружение 3M/12M недоступно", "3M/12M discovery unavailable")} demoEnabled={isDemo || mode === "PRODUCTION" || mode === "TEST"} showDemoBanner={false}>
      <div className="discover-page">
        {/* 1. Header */}
        <header className="discover-header">
          <div className="discover-header-title">
            <h1>{tr("Выявить новые 3/12", "Discover new 3/12")}</h1>
            <p>
              {tr(
                "Поиск новых товаров без продаж за 3 или 12 месяцев в OTTO и автоматическое распределение по фабрикам Afterbuy или в каталог OTTO Direct.",
                "Find products with 3M or 12M no-sales restrictions on OTTO and automatically route them to Afterbuy factories or OTTO Direct.",
              )}
            </p>
          </div>
          <div className="discover-account-badge">
            <Database size={13} />
            <span>{tr("Аккаунт", "Account")} {account}</span>
          </div>
        </header>

        {/* 2. Account-scoped bounded discovery */}
        <section
          className="discover-scanner-card"
          aria-label={tr("Панель управления сканером 3/12M", "3/12M scanner control panel")}
        >
          <div className="discover-scanner-header">
            <div className="discover-scanner-intro">
              <div className="discover-scanner-icon">
                <ScanSearch size={24} />
              </div>
              <div className="discover-scanner-title">
                <h2>{tr("Проверка товаров в OTTO", "OTTO product check")}</h2>
                <div className="discover-scanner-status">
                  {schedule?.enabled ? <span className="discover-pulse-dot" aria-hidden="true" /> : null}
                  <span>
                    {schedule?.enabled
                      ? tr("Еженедельная автопроверка включена", "Weekly auto-check enabled")
                      : tr("Автопроверка выключена — можно запускать вручную", "Auto-check disabled — manual runs available")}
                  </span>
                </div>
              </div>
            </div>

            <button type="button" className="discover-trigger-btn" disabled={scanLoading || mode !== "PRODUCTION"} onClick={handleStartScan}>
              {scanLoading ? <Loader2 size={16} className="discover-spinner" /> : <ScanSearch size={16} />}
              <span>{scanLoading ? tr("Запуск проверки…", "Starting check…") : tr("Проверить новые товары сейчас", "Check new products now")}</span>
            </button>
          </div>

          <p className="discover-scanner-desc">
            {tr(
              "Система проверяет только свежие изменения статусов в выбранном аккаунте OTTO (без полной выгрузки каталога) и сразу направляет найденные 3M/12M товары в Afterbuy или OTTO Direct.",
              "Checks only recent status changes in the selected OTTO account (without scanning the full catalog) and routes detected 3M/12M products to Afterbuy or OTTO Direct.",
            )}
          </p>
          {hasActiveCursor ? (
            <div className="discover-progress-block" role="status">
              <span>
                {tr("Последняя успешная проверка:", "Last successful check:")}{" "}
                <strong>{formatEventTime(schedule?.lastSuccessfulCutoff).full}</strong>
                {" · "}
                {tr("следующее окно поиска с", "next check window from")}{" "}
                <strong>{formatUtcTimestamp(schedule?.nextWindowFrom ?? schedule?.lastSuccessfulCutoff)}</strong>{" "}
                ({tr("с запасом 48 ч", "with 48h safety overlap")})
              </span>
            </div>
          ) : (
            <label className="discover-scan-date">
              {tr("Проверить изменения в OTTO с даты (UTC, максимум за 16 дней)", "Check OTTO changes since date (UTC, max 16 days)")}
              <input type="date" value={scanFromDate} onChange={(event) => setScanFromDate(event.target.value)} disabled={scanLoading} />
            </label>
          )}
          {scanRun ? (() => {
            const cov = (scanRun.coverage ?? {}) as Record<string, unknown>;
            const recordsRead = Number(cov.recordsRead ?? scanRun.totalRows ?? 0) || 0;
            const opened = Number(cov.opened ?? 0) || 0;
            const updated = Number(cov.updated ?? 0) || 0;
            const closed = Number(cov.closed ?? 0) || 0;
            const afterbuyCount = scanCandidates.filter((c) => c.sourceType === "AFTERBUY" || c.sourceType === "AFTERCOOL").length;
            const directCount = scanCandidates.filter((c) => c.sourceType === "OTTO_DIRECT").length;
            const pendingCount = scanCandidates.filter((c) => ["PENDING", "PROCESSING"].includes(String(c.routingState ?? ""))).length;
            const reviewOrErrorCount = scanCandidates.filter((c) => ["REVIEW", "ERROR"].includes(String(c.routingState ?? ""))).length;
            const runErrors = Array.isArray(scanRun.errors) ? scanRun.errors : [];
            const lastErrCode = typeof cov.lastErrorCode === "string" ? cov.lastErrorCode : null;
            const lastErrPage = typeof cov.lastErrorPage === "number" ? cov.lastErrorPage : null;
            const runErrorLabel = runErrors.length
              ? runErrors.map((err) => describeRunErrorCode(String(err.code ?? "SCAN_ERROR"), err.page)).join("; ")
              : lastErrCode
                ? describeRunErrorCode(lastErrCode, lastErrPage)
                : null;
            const stateBadge = describeScanRunState(scanRun.runState);
            const shortRunId = String(scanRun.id ?? scanRun.runId ?? "").slice(0, 8);
            const totalRestrictedCount = candidatesCandidateCount ?? (opened + updated);
            return (
              <>
                <div className="discover-run-bar" role="status">
                  <div className="discover-run-bar-left">
                    <span className={`discover-pill ${stateBadge.tone}`}>{stateBadge.label}</span>
                    {scanRun.finishedAt || scanRun.startedAt || scanRun.createdAt ? (
                      <span>
                        {tr("Проверка от", "Checked at")} <strong>{formatEventTime(scanRun.finishedAt ?? scanRun.startedAt ?? scanRun.createdAt).full}</strong>
                      </span>
                    ) : null}
                    {scanRun.windowFrom ? (
                      <span>
                        {tr("(период с", "(window from")} {formatEventTime(scanRun.windowFrom).full})
                      </span>
                    ) : null}
                    {shortRunId ? <span className="discover-run-id">#{shortRunId}</span> : null}
                    {(isScanActive || hasPendingRouting) ? (
                      <span className="discover-pill is-info">{tr("Автообновление каждые 3 сек.", "Auto-refreshing every 3s")}</span>
                    ) : null}
                  </div>
                  <div className="discover-run-bar-actions">
                    <button type="button" className="discover-sample-btn" onClick={handleRefreshScan} disabled={scanLoading}>
                      {scanLoading ? tr("Обновление…", "Refreshing…") : tr("Обновить", "Refresh")}
                    </button>
                  </div>
                </div>

                {runErrorLabel ? (
                  <div className="discover-progress-block discover-error-block" role="alert">
                    <span>{tr("Внимание:", "Attention:")} {runErrorLabel}</span>
                  </div>
                ) : null}

                <div className="discover-kpi-grid">
                  <div className={`discover-kpi-card ${opened > 0 ? "is-accent" : ""}`}>
                    <span className="discover-kpi-label">{tr("Новых 3M/12M найдено", "New 3M/12M found")}</span>
                    <strong className="discover-kpi-value">{opened}</strong>
                    <span className="discover-kpi-sub">
                      {tr("подтверждено повторно", "re-confirmed")}: {updated}
                    </span>
                  </div>
                  <div className="discover-kpi-card">
                    <span className="discover-kpi-label">{tr("Вышли в ONLINE (сняты)", "Back ONLINE (cleared)")}</span>
                    <strong className="discover-kpi-value">{closed}</strong>
                    <span className="discover-kpi-sub">{tr("убраны из очереди 3M/12M", "closed in restart list")}</span>
                  </div>
                  <div className="discover-kpi-card">
                    <span className="discover-kpi-label">{tr("Проверено товаров в OTTO", "OTTO products checked")}</span>
                    <strong className="discover-kpi-value">{recordsRead.toLocaleString(locale)}</strong>
                    <span className="discover-kpi-sub">{tr("всего обновлений за период", "status updates in window")}</span>
                  </div>
                  <div className="discover-kpi-card">
                    <span className="discover-kpi-label">{tr("Маршрутизация (на странице)", "Routing (current page)")}</span>
                    <strong className="discover-kpi-value">{afterbuyCount + directCount}</strong>
                    <span className="discover-kpi-sub">
                      Afterbuy: {afterbuyCount} · Direct: {directCount}
                      {pendingCount > 0 ? ` · ${tr("в очереди", "queued")}: ${pendingCount}` : ""}
                      {reviewOrErrorCount > 0 ? ` · ${tr("проверка", "review")}: ${reviewOrErrorCount}` : ""}
                    </span>
                  </div>
                </div>

                <div className="discover-table-toolbar">
                  <div className="discover-segmented" role="tablist" aria-label={tr("Фильтр таблицы результатов", "Result table filter")}>
                    <button
                      type="button"
                      className={`discover-seg-btn ${onlyDiscoveryCandidates ? "is-active" : ""}`}
                      onClick={() => handleCandidateQueryChange(true, 1)}
                      disabled={scanLoading}
                    >
                      {tr("Товары 3M/12M", "3M/12M products")} ({totalRestrictedCount})
                    </button>
                    <button
                      type="button"
                      className={`discover-seg-btn ${!onlyDiscoveryCandidates ? "is-active" : ""}`}
                      onClick={() => handleCandidateQueryChange(false, 1)}
                      disabled={scanLoading}
                    >
                      {tr("Все проверенные в OTTO", "All OTTO records")} ({recordsRead})
                    </button>
                  </div>

                  <div className="discover-pagination">
                    {(afterbuyCount > 0 || directCount > 0 || opened > 0 || totalRestrictedCount > 0) ? (
                      <>
                        <Link href="/afterbuy" className="discover-sample-btn">{tr("Фабрики Afterbuy", "Afterbuy factories")} <ArrowRight size={13} /></Link>
                        <Link href="/direct-otto" className="discover-sample-btn">OTTO Direct <ArrowRight size={13} /></Link>
                      </>
                    ) : null}
                    {candidatesTotalPages > 1 ? (
                      <>
                        <button
                          type="button"
                          className="discover-sample-btn"
                          disabled={scanLoading || candidatesPage <= 1}
                          onClick={() => handleCandidateQueryChange(onlyDiscoveryCandidates, candidatesPage - 1)}
                        >
                          {tr("Назад", "Prev")}
                        </button>
                        <span>
                          {tr("Стр.", "Page")} {candidatesPage} / {candidatesTotalPages}
                          {candidatesTotalCount !== null ? ` (${candidatesTotalCount})` : ""}
                        </span>
                        <button
                          type="button"
                          className="discover-sample-btn"
                          disabled={scanLoading || candidatesPage >= candidatesTotalPages}
                          onClick={() => handleCandidateQueryChange(onlyDiscoveryCandidates, candidatesPage + 1)}
                        >
                          {tr("Вперёд", "Next")}
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </>
            );
          })() : null}
          {scanError ? <div className="discover-progress-block discover-error-block" role="alert">{scanError}</div> : null}
          {scanCandidates.length ? (
            <div className="discover-candidate-table-wrap">
              <table className="catalog-product-table discover-candidate-table">
                <thead>
                  <tr>
                    <th>OTTO SKU</th>
                    <th>{tr("Срок 3/12", "3/12 Period")}</th>
                    <th>{tr("Куда попал", "Destination")}</th>
                    <th>{tr("Фабрика", "Factory")}</th>
                    <th>{tr("Название товара", "Product title")}</th>
                    <th>{tr("Что произошло", "Outcome")}</th>
                  </tr>
                </thead>
                <tbody>{scanCandidates.map((candidate) => (
                  <tr key={`${candidate.requestedSku}-${candidate.episodeId ?? "observation"}`}>
                    <td><code>{candidate.requestedSku}</code></td>
                    <td>{renderPeriodBadge(candidate)}</td>
                    <td>{renderRouteBadge(candidate)}</td>
                    <td>{candidate.factoryName ?? candidate.factoryId ?? "—"}</td>
                    <td className="discover-title-cell" title={candidate.title ?? undefined}>{candidate.title ?? "—"}</td>
                    <td title={candidate.routingErrorCode ?? candidate.reductionState ?? undefined}>
                      {describeCandidateOutcome(candidate)}
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          ) : scanRun && !isScanActive ? (
            <div className="discover-empty-state" role="status">
              <span>
                {onlyDiscoveryCandidates
                  ? tr("Товары с ограничениями 3M/12M в этой проверке не обнаружены.", "No 3M/12M restrictions found in this check.")
                  : tr("За выбранный период изменений в OTTO не было.", "No OTTO product changes found for this period.")}
              </span>
              {onlyDiscoveryCandidates && Number((scanRun.coverage as any)?.recordsRead ?? scanRun.totalRows ?? 0) > 0 ? (
                <button
                  type="button"
                  className="discover-sample-btn"
                  onClick={() => handleCandidateQueryChange(false, 1)}
                  disabled={scanLoading}
                >
                  {tr("Показать все проверенные товары", "Show all checked products")}
                </button>
              ) : null}
            </div>
          ) : null}
        </section>

        <section className="discover-schedule-card" aria-label={tr("Базовый список и недельное расписание", "Baseline list and weekly schedule")}>
          <div className="discover-schedule-heading">
            <div>
              <h3>{tr("Автоматическая еженедельная проверка", "Weekly automatic check")}</h3>
              <p>{tr("Система может сама проверять OTTO раз в неделю. Для включения автопроверки должен быть загружен и подтверждён базовый список каталога (Baseline).", "Automatically checks OTTO once a week. Requires a confirmed baseline catalog list.")}</p>
            </div>
            <span className={`discover-schedule-badge ${schedule?.baselineConfirmed ? "is-confirmed" : ""}`}>
              {schedule?.baselineConfirmed ? tr("БАЗА ПОДТВЕРЖДЕНА", "BASELINE CONFIRMED") : tr("НУЖЕН BASELINE", "BASELINE REQUIRED")}
            </span>
          </div>
          {baselineRun ? (
            <div className="discover-progress-block">
              <span>
                {tr("Базовый каталог", "Baseline catalog")} ·{" "}
                <strong>{describeScanRunState(baselineRun.runState).label}</strong> ·{" "}
                {tr("строк", "rows")}: <strong>{baselineRun.totalRows}</strong>
                {Number((baselineRun.summary as Record<string, unknown> | undefined)?.protectedFactoryCount ?? 0) > 0
                  ? ` · ${tr("запрещ. фабрики (пропущено)", "protected factories (skipped)")}: ${Number((baselineRun.summary as Record<string, unknown>).protectedFactoryCount)}`
                  : ""}
                {(() => {
                  const s = baselineRun.summary as Record<string, unknown> | undefined;
                  const prot = Number(s?.protectedFactoryCount ?? 0) || 0;
                  const inCat = Number(s?.alreadyInCatalogCount ?? 0) || 0;
                  const dups = Number(s?.duplicateIdentifierCount ?? 0) || 0;
                  const inFile = Number(s?.duplicateInFileCount ?? 0) || 0;
                  const parts: string[] = [];
                  if (inCat > 0) parts.push(`${tr("уже в каталоге", "already in catalog")}: ${inCat}`);
                  const rem = Math.max(0, Number(baselineRun.errorCount || 0) - prot - inCat - inFile);
                  if (dups > 0 && rem === dups) parts.push(`${tr("дубли EAN", "duplicate EANs")}: ${dups}`);
                  else if (rem > 0) parts.push(`${tr("пропущено/ошибки", "skipped/errors")}: ${rem}`);
                  return parts.length ? ` · ${parts.join(" · ")}` : "";
                })()}
              </span>
              {!schedule?.baselineConfirmed && ["SUCCEEDED", "PARTIAL"].includes(baselineRun.runState) ? (
                <button type="button" className="discover-sample-btn" onClick={handleConfirmBaseline} disabled={importLoading}>
                  {tr("Подтвердить базовый список", "Confirm baseline list")}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="discover-schedule-controls">
            <label className="discover-schedule-toggle">
              <input
                type="checkbox"
                checked={scheduleEnabledDraft}
                onChange={(event) => setScheduleEnabledDraft(event.target.checked)}
                disabled={!schedule?.baselineConfirmed || scheduleSaving || mode !== "PRODUCTION"}
              />
              {tr("Запускать каждую неделю", "Run every week")}
            </label>
            <label>{tr("День недели", "Day of week")}
              <select value={schedule?.weekday ?? 0} onChange={(event) => setSchedule((current) => current ? { ...current, weekday: Number(event.target.value) } : current)} disabled={!schedule?.baselineConfirmed || scheduleSaving}>
                <option value={0}>{tr("Понедельник", "Monday")}</option><option value={1}>{tr("Вторник", "Tuesday")}</option><option value={2}>{tr("Среда", "Wednesday")}</option>
                <option value={3}>{tr("Четверг", "Thursday")}</option><option value={4}>{tr("Пятница", "Friday")}</option><option value={5}>{tr("Суббота", "Saturday")}</option><option value={6}>{tr("Воскресенье", "Sunday")}</option>
              </select>
            </label>
            <label>{tr("Время", "Time")}
              <input type="time" value={schedule?.localTime ?? "03:00"} onChange={(event) => setSchedule((current) => current ? { ...current, localTime: event.target.value } : current)} disabled={!schedule?.baselineConfirmed || scheduleSaving} />
            </label>
            <label>{tr("Часовой пояс", "Timezone")}
              <input value={schedule?.timezone ?? "Europe/Berlin"} readOnly aria-label={tr("IANA часовой пояс", "IANA timezone")} />
            </label>
            <button type="button" className="discover-sample-btn" onClick={handleSaveSchedule} disabled={!schedule || scheduleSaving || mode !== "PRODUCTION"}>
              {scheduleSaving ? tr("Сохранение…", "Saving…") : tr("Сохранить расписание", "Save schedule")}
            </button>
          </div>
          {schedule?.nextAt ? (
            <p className="discover-schedule-note">
              {tr("Следующий автоматический запуск:", "Next automatic run:")}{" "}
              <strong>{formatEventTime(schedule.nextAt).full}</strong> ({schedule.timezone})
            </p>
          ) : (
            <p className="discover-schedule-note">
              {tr("Когда расписание выключено, вы в любой момент можете запустить проверку кнопкой «Проверить новые товары сейчас».", "When disabled, you can always trigger a check manually above.")}
            </p>
          )}
          {scheduleError ? <div className="discover-progress-block discover-error-block" role="alert">{scheduleError}</div> : null}
        </section>

        {/* 3. Bulk Import Section (Phase A) */}
        <section className="discover-import-card" aria-label={tr("Первоначальный массовый импорт", "Initial bulk import")}>
          <div className="discover-import-header">
            <div className="discover-import-icon">
              <FileText size={22} />
            </div>
            <div className="discover-import-title">
              <h3>{tr("Массовый импорт списков (XLSX / CSV / TXT)", "Bulk list import (XLSX / CSV / TXT)")}</h3>
              <p>
                {tr(
                  "Предпросмотр проверяет формат локально (до 50 000 строк / 20 МБ). Импорт BASELINE сопоставляет товары через OTTO (локальный срез или API) и Aftercool без перегрузки сервисов.",
                  "Preview validates the format locally (up to 50,000 rows / 20 MB). BASELINE import matches products via OTTO (local snapshot or API) and Aftercool without overloading services.",
                )}
              </p>
            </div>
          </div>

          <form onSubmit={handleImportSubmit} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {importFile && importFile.name.toLowerCase().endsWith(".xlsx") ? (
              <div className="discover-xlsx-selected-box" role="status">
                <div>
                  <strong>{tr("Выбран Excel-файл:", "Selected Excel file:")}</strong> <code>{importFile.name}</code>{" "}
                  <span style={{ color: "var(--color-muted)", fontSize: "12px" }}>
                    ({(importFile.size / (1024 * 1024)).toFixed(2)} {tr("МБ", "MB")})
                  </span>
                </div>
                <button
                  type="button"
                  className="discover-sample-btn"
                  onClick={() => {
                    setImportFile(null);
                    setImportFilename("paste_input.txt");
                    resetImportState();
                  }}
                  disabled={importLoading}
                >
                  {tr("Убрать файл", "Remove file")}
                </button>
              </div>
            ) : (
              <textarea
                className="discover-import-textarea"
                placeholder={tr("Вставьте список EAN или SKU (по одному в строке, либо CSV: ean;period;factory_id)...", "Paste a list of EANs or SKUs (one per line, or CSV: ean;period;factory_id)...")}
                value={importText}
                onChange={(e) => {
                  setImportText(e.target.value);
                  setImportFile(null);
                  setImportFilename("paste_input.txt");
                  if (fileInputRef.current) fileInputRef.current.value = "";
                  resetImportState();
                }}
                disabled={importLoading}
              />
            )}

            <input
              type="file"
              ref={fileInputRef}
              style={{ display: "none" }}
              accept=".xlsx,.csv,.txt"
              onChange={handleFileSelected}
            />

            <div className="discover-import-controls">
              <div className="discover-import-options">
                <span className="discover-checkbox-label" role="status">
                  <span>{isDemo ? tr("DEMO: только локальный предпросмотр", "DEMO: local preview only") : tr("Сначала проверяется формат, затем запускается импорт для выбранного аккаунта", "Format is validated first, then import starts for the selected account")}</span>
                </span>

                <button
                  type="button"
                  className="discover-sample-btn"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={importLoading}
                >
                  <Upload size={13} style={{ display: "inline", marginRight: "6px" }} />
                  {tr("Выбрать файл (.xlsx, .csv, .txt)", "Choose file (.xlsx, .csv, .txt)")}
                </button>

                {isDemo ? <button
                  type="button"
                  className="discover-sample-btn"
                  onClick={handleFillSample}
                  disabled={importLoading}
                >
                  {tr("Тестовый список", "Sample list")}
                </button> : null}
              </div>

              <div className="discover-import-actions">
                <button
                  type="submit"
                  className="discover-submit-import-btn"
                  disabled={(!importText.trim() && (!importFile || isDemo)) || importLoading}
                >
                  {importLoading ? (
                    <>
                      <Loader2 size={14} className="discover-spinner" />
                      <span>{tr("Обработка...", "Processing...")}</span>
                    </>
                  ) : (
                    <>
                      <Sparkles size={14} />
                      <span>
                        {isDemo ? tr("Предпросмотр", "Preview") : tr("Импортировать", "Import")}
                        {importFile ? ` · ${importFile.name}` : ` (${importText.split("\n").filter((l) => l.trim()).length})`}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </form>

          {(importRun?.runId || importRun?.id) ? (
            <div className="discover-progress-block" role="status">
              <span>Run {importRun.runId ?? importRun.id} · {importRun.runState ?? importRun.status ?? "PENDING"}</span>
              {importRun.jobId ? <span> · Job {importRun.jobId}</span> : null}
              {importRun.processedCount !== undefined ? <span> · {tr("обработано", "processed")} {importRun.processedCount}/{importRun.totalRows}</span> : null}
              {importRun.afterbuyCount !== undefined ? <span> · Afterbuy {importRun.afterbuyCount}</span> : null}
              {importRun.directOttoCount !== undefined ? <span> · Direct OTTO {importRun.directOttoCount}</span> : null}
              {Number((importRun.summary as Record<string, unknown> | undefined)?.protectedFactoryCount ?? 0) > 0 ? (
                <span> · {tr("запрещ. фабрики (пропущено)", "protected factories (skipped)")} {Number((importRun.summary as Record<string, unknown>).protectedFactoryCount)}</span>
              ) : null}
              {Number((importRun.summary as Record<string, unknown> | undefined)?.alreadyInCatalogCount ?? 0) > 0 ? (
                <span> · {tr("уже в каталоге (пропущено)", "already in catalog (skipped)")} {Number((importRun.summary as Record<string, unknown>).alreadyInCatalogCount)}</span>
              ) : null}
              {(() => {
                const s = importRun.summary as Record<string, unknown> | undefined;
                const prot = Number(s?.protectedFactoryCount ?? 0) || 0;
                const inCat = Number(s?.alreadyInCatalogCount ?? 0) || 0;
                const inFile = Number(s?.duplicateInFileCount ?? 0) || 0;
                const dups = Number(s?.duplicateIdentifierCount ?? 0) || 0;
                const rem = Math.max(0, Number(importRun.errorCount ?? 0) - prot - inCat - inFile);
                if (importRun.errorCount === undefined || rem === 0) return null;
                if (dups > 0 && rem === dups) return <span> · {tr("дубли EAN (пропущено)", "duplicate EANs (skipped)")} {dups}</span>;
                return <span> · {tr("пропущено/ошибки", "skipped/errors")} {rem}</span>;
              })()}
              {!isDemo ? <button type="button" className="discover-sample-btn" onClick={handleImportRunRefresh} disabled={importLoading}>{tr("Обновить статус", "Refresh status")}</button> : null}
            </div>
          ) : null}

          {importRun?.errors?.length ? (
            <ul className="discover-unverified-list" role="alert">
              {importRun.errors.map((error: any, index: number) => (
                <li key={`${error.code ?? "run-error"}-${index}`}>{describeImportRunError(error, isEn)}</li>
              ))}
            </ul>
          ) : null}

          {importRows.length ? (
            <div className="discover-candidate-table-wrap">
              <table className="catalog-product-table discover-candidate-table">
                <thead><tr><th>{tr("Строка", "Row")}</th><th>EAN / SKU</th><th>{tr("Статус", "Status")}</th><th>{tr("Маршрут", "Route")}</th><th>{tr("Фабрика / source_file", "Factory / source_file")}</th><th>{tr("Причина", "Reason")}</th></tr></thead>
                <tbody>{importRows.map((item) => {
                  const row = item.row ?? {};
                  const aftercool = row.aftercoolSelection as Record<string, unknown> | undefined;
                  const factory = aftercool?.factory_name ?? aftercool?.factory_id ?? "—";
                  const sourceFile = aftercool?.source_file;
                  const excluded = aftercool?.excluded_factory_match_count;
                  const errors = item.errors.map((error) => error.code).filter(Boolean).map((code) => describeImportError(code, isEn)).join("; ");
                  return (
                    <tr key={item.id}>
                      <td>{item.rowNumber}</td>
                      <td><code>{item.normalizedIdentifier ?? item.rawIdentifier}</code></td>
                      <td>{item.rowState}</td>
                      <td>{String(row.routeStatus ?? "—")}</td>
                      <td>{[String(factory), sourceFile ? String(sourceFile) : null, excluded !== undefined ? `${tr("исключено совпадений", "excluded matches")}: ${String(excluded)}` : null].filter(Boolean).join(" · ")}</td>
                      <td>{errors || String(row.errorCode ?? "—")}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          ) : null}

          {importError && (
            <div className="discover-progress-block" style={{ borderLeft: "3px solid #ef4444" }}>
              <span style={{ color: "#ef4444", fontSize: "13px" }}>{importError}</span>
            </div>
          )}

          {importResult && (
            <div className="discover-import-results">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontWeight: 700, fontSize: "13px", color: "var(--color-ink)" }}>
                  {isDemoPreview
                    ? tr("DEMO · только локальный предпросмотр; данные не сохранены", "DEMO · local preview only; data not saved")
                    : `${importStatus} · ${tr("локальная проверка формата", "local format validation")}`}
                </span>
                <span style={{ fontSize: "12px", color: "var(--color-muted)" }}>
                  {importSummary.filename ? `${tr("Файл:", "File:")} ${importSummary.filename}` : tr("Задание ещё не создано", "Job not created yet")}
                </span>
              </div>

              {isDemoPreview ? <div className="discover-results-strip">
                <div className="discover-result-metric">
                  <span>{tr("Демо-примеры:", "Demo samples:")}</span>
                  <strong>{importSummary.uniqueValidCount ?? 0}</strong>
                </div>
                <div className="discover-result-metric">
                  <span>{tr("3 месяца · DEMO:", "3 months · DEMO:")}</span>
                  <strong style={{ color: "#f59e0b" }}>{importSummary.period3mCount ?? 0}</strong>
                </div>
                <div className="discover-result-metric">
                  <span>{tr("12 месяцев · DEMO:", "12 months · DEMO:")}</span>
                  <strong style={{ color: "#f43f5e" }}>{importSummary.period12mCount ?? 0}</strong>
                </div>
                <div className="discover-result-metric">
                  <span>{tr("Источник:", "Source:")}</span>
                  <strong>DEMO_ONLY</strong>
                </div>
                {importSummary.skippedExistingCount > 0 && (
                  <div className="discover-result-metric">
                    <span>{tr("Демо-дубликаты:", "Demo duplicates:")}</span>
                    <strong style={{ color: "var(--color-muted)" }}>{importSummary.skippedExistingCount}</strong>
                  </div>
                )}
              </div> : <div className="discover-results-strip">
                <div className="discover-result-metric"><span>{tr("Статус классификации:", "Classification status:")}</span><strong>UNVERIFIED</strong></div>
                <div className="discover-result-metric"><span>{tr("Не подтверждено строк:", "Unverified rows:")}</span><strong>{importSummary.unverifiedCount ?? importSummary.totalParsed ?? "—"}</strong></div>
                <div className="discover-result-metric"><span>{tr("Причина:", "Reason:")}</span><strong>{importResult.message || "NOT_IMPLEMENTED"}</strong></div>
              </div>}

              {isDemoPreview && importSummary.samplePreview && importSummary.samplePreview.length > 0 && (
                <div style={{ marginTop: "8px", overflowX: "auto" }}>
                  <table className="catalog-product-table" style={{ fontSize: "11px" }}>
                    <thead>
                      <tr>
                        <th>EAN / SKU</th>
                        <th>{tr("Период", "Period")}</th>
                        <th>{tr("Источник", "Source")}</th>
                        <th>{tr("Фабрика", "Factory")}</th>
                        <th>{tr("Название", "Title")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importSummary.samplePreview.slice(0, 5).map((p: any, idx: number) => (
                        <tr key={idx}>
                          <td><code>{p.identifier}</code></td>
                          <td>
                            <span className={`period-pill ${p.period === "3M" ? "pill-3m" : "pill-12m"}`}>
                              {p.period}
                            </span>
                          </td>
                          <td>{p.source_type === "AFTERBUY" ? "Afterbuy" : tr("Прямой OTTO", "Direct OTTO")}</td>
                          <td>{p.factory_name || "—"}</td>
                          <td style={{ maxWidth: "250px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {p.title}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {!isDemoPreview && importSummary.unverifiedSample?.length > 0 ? (
                <ul className="discover-unverified-list">
                  {importSummary.unverifiedSample.slice(0, 10).map((row: any, idx: number) => (
                    <li key={`${row.identifier ?? "row"}-${idx}`}>
                      <code>{row.identifier ?? "—"}</code> · {row.status ?? importStatus}: {row.reason ?? tr("Нет подтверждённых данных.", "No confirmed data.")}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          )}
        </section>

        {/* 4. Two Core Distribution Cards (Options) */}
        <section
          className="discover-options-section"
          aria-label={tr("Куда попадают товары 3/12M", "Where 3/12M products go")}
        >
          <div className="discover-section-heading">
            <h2>{tr("Куда попадают найденные товары 3/12M", "Where detected 3/12M products go")}</h2>
            <p>
              {tr(
                "Система автоматически проверяет каждый найденный товар по EAN и направляет его в один из двух разделов:",
                "Every detected product is checked by EAN and automatically routed to one of two catalogs:",
              )}
            </p>
          </div>

          <div className="discover-options-grid">
            {/* Card 1: Direct OTTO */}
            <article className="discover-option-card">
              <div className="discover-option-top">
                <div className="discover-option-badge-row">
                  <span className="discover-source-chip chip-otto-direct">
                    {tr("Без поставщика в Afterbuy", "Not found in Afterbuy")}
                  </span>
                  <span className="discover-option-number">OTTO Direct</span>
                </div>

                <div className="discover-option-header-content">
                  <div className="discover-option-icon-box icon-box-otto">
                    <Globe size={22} />
                  </div>
                  <div className="discover-option-title-wrap">
                    <h3>{tr("Товары напрямую из OTTO", "Direct OTTO products")}</h3>
                    <p>{tr("Карточка и данные берутся с маркетплейса", "Product card imported directly from OTTO")}</p>
                  </div>
                </div>

                <p className="discover-option-body">
                  {tr(
                    "Если товар не найден в базе Aftercool/Afterbuy (или поставщик отсутствует), система берёт описание, цену и фото напрямую из OTTO и добавляет товар в этот раздел.",
                    "If the EAN is not found in Aftercool/Afterbuy, the system imports title, price, and photos directly from OTTO into this catalog.",
                  )}
                </p>
              </div>

              <Link href="/direct-otto" className="discover-option-btn">
                <span>{tr("Открыть OTTO Direct", "Open OTTO Direct")}</span>
                <ArrowRight size={15} />
              </Link>
            </article>

            {/* Card 2: Afterbuy / Aftercool */}
            <article className="discover-option-card">
              <div className="discover-option-top">
                <div className="discover-option-badge-row">
                  <span className="discover-source-chip chip-afterbuy">
                    {tr("Привязано к фабрике", "Matched to a factory")}
                  </span>
                  <span className="discover-option-number">Afterbuy</span>
                </div>

                <div className="discover-option-header-content">
                  <div className="discover-option-icon-box icon-box-afterbuy">
                    <Factory size={22} />
                  </div>
                  <div className="discover-option-title-wrap">
                    <h3>{tr("Каталоги фабрик Afterbuy", "Afterbuy factory catalogs")}</h3>
                    <p>{tr("Группировка по производителям", "Grouped by manufacturer factories")}</p>
                  </div>
                </div>

                <p className="discover-option-body">
                  {tr(
                    "Если товар найден по EAN в Aftercool/Afterbuy, система определяет его фабрику и добавляет в соответствующий каталог для подготовки и массовой выгрузки (Drip Feed).",
                    "If the EAN matches a product in Aftercool/Afterbuy, it is automatically assigned to its factory for preparation and Drip Feed publishing.",
                  )}
                </p>
              </div>

              <Link href="/afterbuy" className="discover-option-btn">
                <span>{tr("Открыть фабрики Afterbuy", "Open Afterbuy factories")}</span>
                <ArrowRight size={15} />
              </Link>
            </article>
          </div>
        </section>

        {/* 5. Content-manager Pipeline Guide */}
        <section
          className="discover-architecture-card"
          aria-label={tr("Как работает поиск 3/12M", "How 3/12M discovery works")}
        >
          <div className="discover-architecture-header">
            <Sparkles size={18} style={{ color: "var(--color-accent)" }} />
            <h3>{tr("Как работает поиск новых товаров 3M/12M", "How 3M/12M product discovery works")}</h3>
          </div>

          <div className="discover-steps-grid">
            <div className="discover-step-item">
              <div className="discover-step-head">
                <span className="discover-step-number">1</span>
                <span>{tr("Шаг 1", "Step 1")}</span>
              </div>
              <div className="discover-step-title">{tr("Проверка статусов в OTTO", "Check OTTO statuses")}</div>
              <p className="discover-step-desc">
                {tr(
                  "Система считывает свежие изменения в OTTO и находит товары, получившие отметку 3M или 12M без продаж, а также закрывает те, что снова вышли в ONLINE.",
                  "Reads recent OTTO status changes, finds new 3M/12M no-sales restrictions, and closes products that returned ONLINE.",
                )}
              </p>
            </div>

            <div className="discover-step-item">
              <div className="discover-step-head">
                <span className="discover-step-number">2</span>
                <span>{tr("Шаг 2", "Step 2")}</span>
              </div>
              <div className="discover-step-title">{tr("Определение источника по EAN", "Source lookup by EAN")}</div>
              <p className="discover-step-desc">
                {tr(
                  "Для каждого нового товара автоматически проверяется база Aftercool/Afterbuy: если товар есть у фабрики — он попадёт в Afterbuy, иначе — в OTTO Direct.",
                  "Looks up each product's EAN in Aftercool/Afterbuy: factory-matched items go to Afterbuy, otherwise to OTTO Direct.",
                )}
              </p>
            </div>

            <div className="discover-step-item">
              <div className="discover-step-head">
                <span className="discover-step-number">3</span>
                <span>{tr("Шаг 3", "Step 3")}</span>
              </div>
              <div className="discover-step-title">{tr("Готово к перевыпуску", "Ready for republishing")}</div>
              <p className="discover-step-desc">
                {tr(
                  "Контент-менеджеру остаётся открыть нужную фабрику или раздел OTTO Direct, проверить карточки и запустить выгрузку.",
                  "Content managers simply open the assigned factory or OTTO Direct section, review titles/photos, and schedule publishing.",
                )}
              </p>
            </div>
          </div>
        </section>
      </div>
    </RuntimeModeGate>
  );
}
