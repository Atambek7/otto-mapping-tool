"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Clock, Layers, Pause, Play, RefreshCw, X } from "lucide-react";
import { RestartApiClient, RestartApiError } from "@/features/api/client";
import type { RestartAccount, RestartSettings } from "@/features/api/types";
import {
  buildBatchBannerViewModel,
  buildPlanningBannerViewModel,
  isBatchPublishedComplete,
  pickBannerPlanningRequest,
  rankBannerBatches,
  resolveDripApiFactoryId,
  type DripBannerViewModel,
} from "@/features/catalogs/drip-banner-utils";
import { dripFeedService } from "@/features/catalogs/drip-feed-service";
import { useLocaleText } from "@/features/i18n";

const api = new RestartApiClient();
const POLL_INTERVAL_MS = 10_000;

export interface ActiveDripFeedBannerProps {
  demoMode?: boolean;
  account: RestartAccount;
  factoryId?: string;
  sourceType: "AFTERBUY" | "DIRECT_OTTO";
  refreshSignal?: number;
  onOpenQueue: (target?: { batchId?: string; requestId?: string }) => void;
  onPlanMutated?: (message?: string) => void;
}

function idempotencyKey(action: string, errMsg: string): string {
  if (!globalThis.crypto?.randomUUID) {
    throw new Error(errMsg);
  }
  return `drip-banner-${action}-${globalThis.crypto.randomUUID()}`;
}

function readableBannerError(error: unknown, fallback: string): string {
  if (error instanceof RestartApiError) {
    return `${error.message} (${error.code})`;
  }
  return error instanceof Error ? error.message : fallback;
}

export function ActiveDripFeedBanner({
  demoMode = true,
  account,
  factoryId,
  sourceType,
  refreshSignal = 0,
  onOpenQueue,
  onPlanMutated,
}: ActiveDripFeedBannerProps) {
  const { tr, isEn } = useLocaleText();
  const [banner, setBanner] = useState<DripBannerViewModel | null>(null);
  const [settings, setSettings] = useState<RestartSettings | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [localRefreshTick, setLocalRefreshTick] = useState(0);

  const currentAccountRef = useRef(account);
  currentAccountRef.current = account;
  const apiSourceType = sourceType === "DIRECT_OTTO" ? "OTTO_DIRECT" : "AFTERBUY";
  const apiFactoryId = resolveDripApiFactoryId(sourceType, factoryId);
  const demoFactoryId = factoryId || "direct-otto";

  const loadBannerState = useCallback(
    async (signal?: AbortSignal) => {
      if (demoMode) {
        const plan = dripFeedService.getActivePlan(demoFactoryId, account);
        if (!plan) {
          setBanner(null);
          return;
        }
        const total = Math.max(0, plan.total_products);
        const published = plan.progress?.published ?? 0;
        const processing = plan.progress?.processing ?? 0;
        const errors = plan.progress?.failed ?? 0;
        const percentage =
          plan.progress?.percentage ??
          (total > 0 ? Math.min(100, Math.round((published / total) * 100)) : 0);
        const isPaused = plan.status === "paused";
        setBanner({
          kind: "batch",
          id: String(plan.id),
          title: tr(`Активный Drip Feed: День ${plan.current_day} из ${plan.total_days}`, `Active Drip Feed: Day ${plan.current_day} of ${plan.total_days}`),
          statusText: isPaused ? tr("НА ПАУЗЕ", "PAUSED") : tr("ВЫПОЛНЯЕТСЯ", "RUNNING"),
          statusTone: isPaused ? "paused" : "running",
          isPaused,
          isAnimated: !isPaused,
          currentDay: plan.current_day,
          totalDays: plan.total_days,
          dailyTime: plan.daily_time || "09:00",
          timezoneLabel: tr("Берлин", "Berlin"),
          totalItems: total,
          publishedCount: published,
          processingCount: processing,
          errorsCount: errors,
          preparedCount: total,
          percentage,
        });
        return;
      }

      if (signal?.aborted) return;

      try {
        const [batchesRes, planningRes] = await Promise.all([
          api.listDripBatches(account, {
            factoryId: apiFactoryId,
            sourceType: apiSourceType,
            pageSize: 20,
            signal,
          }),
          api.listDripPlanningRequests(account, {
            factoryId: apiFactoryId,
            sourceType: apiSourceType,
            pageSize: 10,
            signal,
          }),
        ]);
        if (signal?.aborted || currentAccountRef.current !== account) return;

        const scopedBatches = batchesRes.items.filter((item) => item.account === account);
        const candidates = rankBannerBatches(scopedBatches);

        if (candidates.length > 0) {
          const headCandidates = candidates.slice(0, 3);
          const headBatches = await Promise.all(
            headCandidates.map((candidate) => api.getDripBatch(candidate.id, account, signal)),
          );
          if (signal?.aborted || currentAccountRef.current !== account) return;
          for (const fullBatch of headBatches) {
            if (fullBatch.account !== account) continue;
            if (isBatchPublishedComplete(fullBatch)) continue;
            setBanner(buildBatchBannerViewModel(fullBatch, new Date(), isEn));
            setActionError("");
            return;
          }
          for (const candidate of candidates.slice(3)) {
            const fullBatch = await api.getDripBatch(candidate.id, account, signal);
            if (signal?.aborted || currentAccountRef.current !== account) return;
            if (fullBatch.account !== account) continue;
            if (isBatchPublishedComplete(fullBatch)) continue;
            setBanner(buildBatchBannerViewModel(fullBatch, new Date(), isEn));
            setActionError("");
            return;
          }
        }

        const scopedPlanning = planningRes.items.filter((item) => item.account === account);
        const pendingPlan = pickBannerPlanningRequest(scopedPlanning);
        if (pendingPlan) {
          setBanner(buildPlanningBannerViewModel(pendingPlan, isEn));
          setActionError("");
          return;
        }

        setBanner(null);
      } catch {
        // Keep last visible state cleanly on transient network/polling hiccups
      }
    },
    [account, apiFactoryId, apiSourceType, demoFactoryId, demoMode, isEn, tr],
  );

  // Reset banner on account or factory switch to avoid cross-account flicker
  useEffect(() => {
    setBanner(null);
    setActionError("");
    if (settings?.account !== account) {
      setSettings(null);
    }
  }, [account, factoryId, settings?.account]);

  // Initial load + periodic background polling while tab is visible
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();

    const poll = async () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        await loadBannerState(controller.signal);
      }
      if (active && !controller.signal.aborted) {
        timer = setTimeout(() => {
          void poll();
        }, POLL_INTERVAL_MS);
      }
    };

    void poll();

    return () => {
      active = false;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [loadBannerState, refreshSignal, localRefreshTick]);

  const handleManualRefresh = async () => {
    if (refreshing || busyAction) return;
    setRefreshing(true);
    setActionError("");
    try {
      await loadBannerState();
    } finally {
      setRefreshing(false);
    }
  };

  const handleBatchAction = async (action: "pause" | "resume" | "cancel") => {
    if (!banner || busyAction) return;

    if (demoMode) {
      const planId = Number(banner.id);
      if (action === "pause" || action === "resume") {
        dripFeedService.togglePlanPause(planId);
      } else {
        if (!window.confirm(tr("Отменить активный Drip Feed план (DEMO)?", "Cancel active Drip Feed plan (DEMO)?"))) return;
        dripFeedService.cancelPlan(planId);
      }
      setLocalRefreshTick((t) => t + 1);
      onPlanMutated?.();
      return;
    }

    const batch = banner.batch;
    if (!batch || batch.account !== account) return;

    setActionError("");

    if (action === "resume") {
      let currentSettings = settings?.account === account ? settings : null;
      if (!currentSettings) {
        try {
          currentSettings = await api.getSettings(account);
          if (currentAccountRef.current !== account) return;
          setSettings(currentSettings);
        } catch (err) {
          setActionError(readableBannerError(err, tr("Не удалось обновить состояние Drip Feed.", "Failed to refresh Drip Feed state.")));
          return;
        }
      }
      const writesEnabled = Boolean(
        currentSettings.mode === "PRODUCTION" &&
          currentSettings.otto.readEnabled &&
          currentSettings.publication.productWriteEnabled,
      );
      const confirmed = window.confirm(
        tr(
          `Подтвердить действие: продолжить расписание «${batch.name}» (${account})? Worker повторно проверит поколение, QC и серверные флаги.${writesEnabled ? " По текущим флагам отправка товара в OTTO может быть разрешена после этих проверок." : " Отправка в OTTO сейчас заблокирована серверными флагами."}`,
          `Confirm action: resume schedule "${batch.name}" (${account})? Worker will re-check generation, QC, and server flags.${writesEnabled ? " Under current flags, product submission to OTTO may proceed after these checks." : " Product submission to OTTO is currently blocked by server flags."}`,
        ),
      );
      if (!confirmed) return;
    }

    if (action === "cancel") {
      const confirmed = window.confirm(
        tr(
          `Отменить будущие задания расписания «${batch.name}»? Уже начатые внешние операции не затрагиваются.`,
          `Cancel future jobs in schedule "${batch.name}"? Already started external operations are unaffected.`,
        ),
      );
      if (!confirmed) return;
    }

    setBusyAction(action);
    try {
      await api.controlDripBatch(
        batch.id,
        account,
        action,
        batch.version,
        idempotencyKey(action, tr("Браузер не поддерживает безопасные ключи повторного запроса.", "Browser does not support secure idempotency keys.")),
      );
      setLocalRefreshTick((t) => t + 1);
      onPlanMutated?.(
        action === "pause"
          ? tr("Drip Feed поставлен на паузу.", "Drip Feed paused.")
          : action === "resume"
            ? tr("Drip Feed возобновлён.", "Drip Feed resumed.")
            : tr("План Drip Feed отменён.", "Drip Feed plan cancelled."),
      );
    } catch (err) {
      setActionError(readableBannerError(err, tr("Не удалось обновить состояние Drip Feed.", "Failed to refresh Drip Feed state.")));
    } finally {
      setBusyAction(null);
    }
  };

  if (!banner) return null;

  const isPlanning = banner.kind === "planning";

  return (
    <section
      className={`otto-drip-banner is-${banner.statusTone}`}
      aria-label={tr("Активное состояние Drip Feed", "Active Drip Feed status")}
    >
      <div className="otto-drip-banner-main">
        <div
          className={`otto-drip-banner-icon ${banner.isAnimated ? "is-pulsing" : ""} ${banner.isPaused ? "is-paused" : ""}`}
          aria-hidden="true"
        >
          <Clock size={18} />
        </div>

        <div className="otto-drip-banner-content">
          <div className="otto-drip-banner-title-row">
            <span className="otto-drip-banner-title">{banner.title}</span>
            <span className={`otto-drip-banner-badge is-${banner.statusTone}`}>
              {banner.statusText}
            </span>
          </div>

          <div className="otto-drip-banner-meta">
            <span>
              {tr("Ежедневно в", "Daily at")} {banner.dailyTime} ({banner.timezoneLabel})
            </span>
            <span className="otto-drip-banner-dot">·</span>
            {isPlanning ? (
              <span>
                {tr("Подготовлено:", "Prepared:")}{" "}
                <strong className="otto-drip-banner-published">
                  {banner.preparedCount}
                </strong>{" "}
                / {banner.totalItems} {tr("товаров", "items")}
              </span>
            ) : (
              <span>
                {tr("Опубликовано:", "Published:")}{" "}
                <strong className="otto-drip-banner-published">
                  {banner.publishedCount}
                </strong>{" "}
                / {banner.totalItems} {tr("товаров", "items")}
              </span>
            )}
            {banner.processingCount > 0 && (
              <>
                <span className="otto-drip-banner-dot">·</span>
                <span className="otto-drip-banner-processing">
                  {tr("В обработке:", "Processing:")} <strong>{banner.processingCount}</strong>
                </span>
              </>
            )}
            {banner.errorsCount > 0 && (
              <>
                <span className="otto-drip-banner-dot">·</span>
                <span className="otto-drip-banner-errors">
                  {tr("Ошибок:", "Errors:")} {banner.errorsCount}
                </span>
              </>
            )}
          </div>

          <div
            className="otto-drip-banner-progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={banner.percentage}
          >
            <div
              className={`otto-drip-banner-progress-fill ${banner.isPaused ? "is-paused" : ""} ${banner.isAnimated && banner.percentage === 0 ? "is-indeterminate" : ""}`}
              style={{
                width:
                  banner.isAnimated && banner.percentage === 0
                    ? "18%"
                    : `${banner.percentage}%`,
              }}
            />
          </div>

          {actionError && (
            <div className="otto-drip-banner-inline-error" role="alert">
              {actionError}
            </div>
          )}
        </div>
      </div>

      <div className="otto-drip-banner-actions">
        <button
          type="button"
          className="otto-drip-banner-btn is-queue"
          onClick={() =>
            onOpenQueue(
              banner.kind === "planning"
                ? { requestId: banner.id }
                : { batchId: banner.id },
            )
          }
        >
          <Layers size={14} />
          <span>{tr("Список товаров", "Item list")}</span>
        </button>

        {!isPlanning && (banner.statusTone === "running" || banner.statusTone === "scheduled") && (
          <button
            type="button"
            className="otto-drip-banner-btn is-pause"
            disabled={busyAction !== null}
            onClick={() => void handleBatchAction("pause")}
          >
            <Pause size={14} />
            <span>{busyAction === "pause" ? tr("Пауза…", "Pausing…") : tr("Пауза", "Pause")}</span>
          </button>
        )}

        {!isPlanning && banner.statusTone === "paused" && (
          <button
            type="button"
            className="otto-drip-banner-btn is-resume"
            disabled={busyAction !== null}
            onClick={() => void handleBatchAction("resume")}
          >
            <Play size={14} />
            <span>{busyAction === "resume" ? tr("Запуск…", "Resuming…") : tr("Продолжить", "Resume")}</span>
          </button>
        )}

        {!isPlanning && (
          <button
            type="button"
            className="otto-drip-banner-btn is-cancel"
            disabled={busyAction !== null}
            onClick={() => void handleBatchAction("cancel")}
          >
            <X size={14} />
            <span>{busyAction === "cancel" ? tr("Отмена…", "Cancelling…") : tr("Отменить", "Cancel")}</span>
          </button>
        )}

        <button
          type="button"
          className="otto-drip-banner-refresh"
          onClick={() => void handleManualRefresh()}
          disabled={refreshing || busyAction !== null}
          title={tr("Обновить состояние Drip Feed", "Refresh Drip Feed status")}
          aria-label={tr("Обновить состояние Drip Feed", "Refresh Drip Feed status")}
        >
          <RefreshCw size={15} className={refreshing ? "spin-icon" : ""} />
        </button>
      </div>
    </section>
  );
}
