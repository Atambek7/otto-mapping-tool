"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  EyeOff,
  Factory,
  Layers,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Search,
  Send,
  Wrench,
  X,
} from "lucide-react";
import { ApiState } from "@/components/api-state";
import { RuntimeModeGate } from "@/components/runtime-mode-gate";
import { ProductionDripQueueModal } from "@/components/catalogs/production-drip-queue-modal";
import { RestartApiClient } from "@/features/api/client";
import type {
  RestartWorkMonitorItem,
  RestartWorkMonitorResponse,
} from "@/features/api/types";
import { isOttoRestartDemoMode } from "@/features/runtime-mode";
import { useLocaleText } from "@/features/i18n";
import { useRestartAccount } from "@/features/state/restart-account";
import "./work-monitor.css";

const restartApi = new RestartApiClient();

type StageFilter = "ALL" | "ACTIVE_DRIP" | "PAUSED_DRIP" | "PREPARATION" | "ERRORS" | "COMPLETED";
type SortMode = "priority" | "activity" | "progress" | "errors" | "name";

function formatDateTime(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  try {
    return new Intl.DateTimeFormat(locale, {
      day: "2-digit",
      month: "2-digit",
      year: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function dripBadge(item: RestartWorkMonitorItem, isEn: boolean): { label: string; className: string; sub?: string } {
  const t = (ru: string, en: string) => (isEn ? en : ru);
  const drip = item.drip;
  if (!drip) {
    return {
      label: item.workStage === "COMPLETED" ? t("Завершено", "Completed") : t("Подготовка (без Drip)", "Preparation (no Drip)"),
      className: item.workStage === "COMPLETED" ? "is-complete" : "is-prep",
    };
  }
  const dayText =
    drip.currentDay && drip.totalDays
      ? t(` · День ${drip.currentDay}/${drip.totalDays}`, ` · Day ${drip.currentDay}/${drip.totalDays}`)
      : drip.totalDays
        ? t(` · ${drip.totalDays} дн.`, ` · ${drip.totalDays}d`)
        : "";
  const timeText = drip.dailyTime ? ` · ${drip.dailyTime}` : "";
  const subParts: string[] = [];
  if (drip.queuedCount > 0) subParts.push(`${t("в очереди:", "queued:")} ${drip.queuedCount}`);
  if (drip.failedCount > 0) subParts.push(`${t("ошибки Drip:", "Drip errors:")} ${drip.failedCount}`);
  if (!subParts.length && drip.itemCount > 0) subParts.push(`${t("в плане:", "in plan:")} ${drip.itemCount}`);

  if (drip.status === "ACTIVE") {
    return { label: `${t("Активен", "Active")}${dayText}${timeText}`, className: "is-active", sub: subParts.join(" · ") };
  }
  if (drip.status === "PAUSED") {
    return { label: `${t("На паузе", "Paused")}${dayText}`, className: "is-paused", sub: subParts.join(" · ") };
  }
  if (drip.status === "SCHEDULED") {
    return { label: `${t("Запланирован", "Scheduled")}${timeText}`, className: "is-active", sub: subParts.join(" · ") };
  }
  if (drip.status === "DRAFT") {
    return { label: t("Черновик Drip", "Drip Draft"), className: "is-prep", sub: subParts.join(" · ") };
  }
  if (drip.status === "COMPLETED") {
    return { label: t("Drip завершён", "Drip Completed"), className: "is-complete", sub: subParts.join(" · ") };
  }
  return { label: drip.status, className: "", sub: subParts.join(" · ") };
}

function ProductionWorkMonitorView() {
  const { isEn, locale, tr } = useLocaleText();
  const { account, ready: accountReady } = useRestartAccount();
  const [data, setData] = useState<RestartWorkMonitorResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stageFilter, setStageFilter] = useState<StageFilter>("ALL");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortMode>("priority");
  const [refreshKey, setRefreshKey] = useState(0);
  const silentRef = useRef(false);

  const [queueTarget, setQueueTarget] = useState<RestartWorkMonitorItem | null>(null);

  const triggerRefresh = useCallback((silent = false) => {
    silentRef.current = silent;
    setRefreshKey((v) => v + 1);
  }, []);

  useEffect(() => {
    if (!accountReady) return;
    const controller = new AbortController();
    const isSilent = silentRef.current;
    silentRef.current = false;

    if (!isSilent) {
      if (!data) setLoading(true);
      else setRefreshing(true);
      setError(null);
    }

    restartApi
      .getWorkMonitor(account, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setData(res);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted && !isSilent) {
          setError(reason instanceof Error ? reason.message : tr("Не удалось загрузить мониторинг работы.", "Failed to load work monitor."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, accountReady, refreshKey]);

  const hasActiveDrip = Boolean(data?.summary.activeDripCount && data.summary.activeDripCount > 0);

  // Silent auto-refresh every 30s while tab is visible and at least one Drip batch is ACTIVE
  useEffect(() => {
    if (!accountReady || !hasActiveDrip) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        triggerRefresh(true);
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [accountReady, hasActiveDrip, triggerRefresh]);

  const filteredItems = useMemo(() => {
    const raw = data?.items || [];
    const q = search.trim().toLowerCase();
    const list = raw.filter((item) => {
      if (stageFilter === "ACTIVE_DRIP" && item.workStage !== "ACTIVE_DRIP") return false;
      if (stageFilter === "PAUSED_DRIP" && item.workStage !== "PAUSED_DRIP") return false;
      if (stageFilter === "PREPARATION" && item.workStage !== "PREPARATION") return false;
      if (stageFilter === "COMPLETED" && item.workStage !== "COMPLETED") return false;
      if (stageFilter === "ERRORS" && !item.hasErrors) return false;
      if (q) {
        const hay = `${item.name} ${item.id} ${item.drip?.name || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (sortBy === "priority") return list;
    const sorted = [...list];
    if (sortBy === "activity") {
      sorted.sort((a, b) => (b.lastActivityAt || "").localeCompare(a.lastActivityAt || ""));
    } else if (sortBy === "progress") {
      sorted.sort((a, b) => b.progressPercent - a.progressPercent || b.publishedCount - a.publishedCount);
    } else if (sortBy === "errors") {
      sorted.sort(
        (a, b) =>
          b.errorCount + (b.drip?.failedCount || 0) - (a.errorCount + (a.drip?.failedCount || 0)) ||
          a.name.localeCompare(b.name),
      );
    } else if (sortBy === "name") {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    }
    return sorted;
  }, [data, search, sortBy, stageFilter]);

  const toggleFilter = (next: StageFilter) => {
    setStageFilter((prev) => (prev === next ? "ALL" : next));
  };

  if (loading && !data) {
    return <ApiState kind="loading" label={tr("Загрузка мониторинга фабрик в работе…", "Loading work monitor…")} />;
  }

  if (error && !data) {
    return <ApiState kind="error" title={tr("Ошибка загрузки", "Loading error")} description={error} onRetry={() => triggerRefresh(false)} />;
  }

  const summary = data?.summary ?? {
    totalInWork: 0,
    activeDripCount: 0,
    pausedDripCount: 0,
    preparationCount: 0,
    withErrorsCount: 0,
    completedCount: 0,
    totalPublished: 0,
    totalCandidates: 0,
  };

  return (
    <div className="catalog-page">
      <nav className="catalog-breadcrumb" aria-label="Breadcrumb">
        <Link href="/library">{tr("Данные", "Data")}</Link>
        <span className="breadcrumb-separator">/</span>
        <span className="current">{tr("Мониторинг работы", "Work Monitor")}</span>
      </nav>

      <div className="factory-header">
        <div className="factory-title-block">
          <h1>{tr("Мониторинг работы", "Work Monitor")}</h1>
          <p className="tabular-nums">
            {tr("Фабрики и каталоги с начатой подготовкой, Drip Feed или публикациями", "Factories and catalogs with started preparation, Drip Feed, or publications")} ({account}) · {tr("Опубликовано", "Published")}{" "}
            <strong>{summary.totalPublished}</strong> {tr("из", "of")} <strong>{summary.totalCandidates}</strong>
          </p>
        </div>

        <div className="factory-header-actions">
          {hasActiveDrip && (
            <span className="work-monitor-live-badge" title={tr("Автоматическое обновление каждые 30 сек при активном Drip Feed", "Auto-refreshes every 30s while Drip Feed is active")}>
              <span className="work-monitor-live-dot" />
              {tr("Автообновление 30с", "Auto-refresh 30s")}
            </span>
          )}
          <button
            type="button"
            className="catalog-action-btn"
            onClick={() => triggerRefresh(false)}
            disabled={refreshing}
          >
            <RefreshCw size={14} className={refreshing ? "spin" : undefined} />
            <span>{tr("Обновить", "Refresh")}</span>
          </button>
        </div>
      </div>

      {error && <ApiState kind="error" title={tr("Ошибка обновления", "Refresh error")} description={error} onRetry={() => triggerRefresh(false)} />}

      <div className="work-monitor-strip" role="group" aria-label={tr("Фильтр по статусам работы", "Filter by work status")}>
        <button
          type="button"
          className={`work-monitor-kpi${stageFilter === "ALL" ? " is-active" : ""}`}
          aria-pressed={stageFilter === "ALL"}
          onClick={() => setStageFilter("ALL")}
        >
          <span className="work-monitor-kpi-label">{tr("Всего в работе", "Total in work")}</span>
          <span className="work-monitor-kpi-value">{summary.totalInWork}</span>
        </button>

        <button
          type="button"
          className={`work-monitor-kpi is-tone-active${stageFilter === "ACTIVE_DRIP" ? " is-active" : ""}`}
          aria-pressed={stageFilter === "ACTIVE_DRIP"}
          onClick={() => toggleFilter("ACTIVE_DRIP")}
        >
          <span className="work-monitor-kpi-label">{tr("Активный Drip", "Active Drip")}</span>
          <span className="work-monitor-kpi-value">{summary.activeDripCount}</span>
        </button>

        <button
          type="button"
          className={`work-monitor-kpi is-tone-paused${stageFilter === "PAUSED_DRIP" ? " is-active" : ""}`}
          aria-pressed={stageFilter === "PAUSED_DRIP"}
          onClick={() => toggleFilter("PAUSED_DRIP")}
        >
          <span className="work-monitor-kpi-label">{tr("На паузе", "Paused")}</span>
          <span className="work-monitor-kpi-value">{summary.pausedDripCount}</span>
        </button>

        <button
          type="button"
          className={`work-monitor-kpi is-tone-prep${stageFilter === "PREPARATION" ? " is-active" : ""}`}
          aria-pressed={stageFilter === "PREPARATION"}
          onClick={() => toggleFilter("PREPARATION")}
        >
          <span className="work-monitor-kpi-label">{tr("Подготовка", "Preparation")}</span>
          <span className="work-monitor-kpi-value">{summary.preparationCount}</span>
        </button>

        <button
          type="button"
          className={`work-monitor-kpi is-tone-error${stageFilter === "ERRORS" ? " is-active" : ""}`}
          aria-pressed={stageFilter === "ERRORS"}
          onClick={() => toggleFilter("ERRORS")}
        >
          <span className="work-monitor-kpi-label">{tr("С ошибками", "With errors")}</span>
          <span className="work-monitor-kpi-value">{summary.withErrorsCount}</span>
        </button>

        <button
          type="button"
          className={`work-monitor-kpi is-tone-complete${stageFilter === "COMPLETED" ? " is-active" : ""}`}
          aria-pressed={stageFilter === "COMPLETED"}
          onClick={() => toggleFilter("COMPLETED")}
        >
          <span className="work-monitor-kpi-label">{tr("Завершены", "Completed")}</span>
          <span className="work-monitor-kpi-value">{summary.completedCount}</span>
        </button>
      </div>

      <div className="work-monitor-toolbar">
        <div className="work-monitor-search">
          <Search size={15} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={tr("Поиск по фабрике, ID или названию Drip…", "Search by factory, ID, or Drip plan…")}
            aria-label={tr("Поиск фабрик в работе", "Search factories in work")}
          />
          {search && (
            <button
              type="button"
              className="work-monitor-search-clear"
              onClick={() => setSearch("")}
              aria-label={tr("Очистить поиск", "Clear search")}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="work-monitor-controls">
          <select
            className="work-monitor-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortMode)}
            aria-label={tr("Сортировка", "Sort order")}
          >
            <option value="priority">{tr("Сортировка: По приоритету", "Sort: Priority")}</option>
            <option value="activity">{tr("Сортировка: По последней активности", "Sort: Last activity")}</option>
            <option value="progress">{tr("Сортировка: По % публикаций", "Sort: Publication %")}</option>
            <option value="errors">{tr("Сортировка: По ошибкам", "Sort: Errors")}</option>
            <option value="name">{tr("Сортировка: По названию (А–Я)", "Sort: Name (A–Z)")}</option>
          </select>
        </div>
      </div>

      <div className="work-monitor-table-wrap">
        {filteredItems.length === 0 ? (
          <div className="work-monitor-empty">
            <Activity size={28} />
            <h3>
              {summary.totalInWork === 0
                ? tr("Пока нет фабрик в работе", "No factories in work yet")
                : tr("По выбранному фильтру ничего не найдено", "Nothing matched the selected filter")}
            </h3>
            <p>
              {summary.totalInWork === 0
                ? tr(
                  "Как только вы сохраните правки, назначите новый EAN или запустите Drip Feed в «Товары Afterbuy» или «Товары напрямую из OTTO», фабрика автоматически появится здесь.",
                  "Once you save edits, assign a new EAN, or start Drip Feed in Afterbuy Products or Direct OTTO Products, the factory will appear here automatically.",
                )
                : tr("Сбросьте фильтр или поисковый запрос, чтобы увидеть все фабрики в работе.", "Reset the filter or search query to see all factories in work.")}
            </p>
            {stageFilter !== "ALL" || search ? (
              <button
                type="button"
                className="catalog-action-btn"
                onClick={() => {
                  setStageFilter("ALL");
                  setSearch("");
                }}
              >
                {tr("Показать все", "Show all")} ({summary.totalInWork})
              </button>
            ) : (
              <Link href="/afterbuy" className="catalog-action-btn" style={{ textDecoration: "none", display: "inline-flex" }}>
                {tr("Перейти к «Товары Afterbuy»", "Go to Afterbuy Products")}
              </Link>
            )}
          </div>
        ) : (
          <table className="work-monitor-table">
            <thead>
              <tr>
                <th>{tr("Фабрика / Каталог", "Factory / Catalog")}</th>
                <th>Drip Feed</th>
                <th>{tr("Прогресс публикаций", "Publication progress")}</th>
                <th>{tr("Подготовка и ошибки", "Preparation & errors")}</th>
                <th>{tr("Активность", "Activity")}</th>
                <th style={{ textAlign: "right" }}>{tr("Действия", "Actions")}</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const catalogHref =
                  item.sourceType === "OTTO_DIRECT"
                    ? "/direct-otto"
                    : `/afterbuy/${encodeURIComponent(item.id)}`;
                const displayName =
                  item.sourceType === "OTTO_DIRECT"
                    ? tr("Товары напрямую из OTTO", "Direct OTTO Products")
                    : item.name;
                const badge = dripBadge(item, isEn);
                const totalErr = item.errorCount + (item.drip?.failedCount || 0);
                return (
                  <tr key={`${item.sourceType}:${item.id}`}>
                    <td>
                      <div className="work-monitor-factory-cell">
                        <Link href={catalogHref} className="work-monitor-factory-link">
                          {item.sourceType === "OTTO_DIRECT" ? <Send size={15} /> : <Factory size={15} />}
                          <span>{displayName}</span>
                        </Link>
                        <div className="work-monitor-meta-row">
                          {item.sourceType === "OTTO_DIRECT" ? (
                            <span className="work-monitor-chip is-direct">OTTO Direct</span>
                          ) : (
                            <span className="work-monitor-chip">ID: {item.id}</span>
                          )}
                          {item.factoryStatus === "COMPLETE" && (
                            <span className="work-monitor-chip is-complete">
                              <CheckCircle2 size={11} /> COMPLETE
                            </span>
                          )}
                          {item.isHidden && (
                            <span className="work-monitor-chip">
                              <EyeOff size={11} /> {tr("Скрыта", "Hidden")}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>

                    <td>
                      <div className="work-monitor-drip-cell">
                        <div>
                          <span className={`work-monitor-chip ${badge.className}`}>
                            {item.workStage === "ACTIVE_DRIP" && <PlayCircle size={11} />}
                            {item.workStage === "PAUSED_DRIP" && <PauseCircle size={11} />}
                            {item.workStage === "PREPARATION" && <Wrench size={11} />}
                            {item.workStage === "COMPLETED" && <CheckCircle2 size={11} />}
                            {badge.label}
                          </span>
                        </div>
                        {badge.sub && <span className="work-monitor-drip-sub">{badge.sub}</span>}
                      </div>
                    </td>

                    <td className="work-monitor-progress-cell">
                      <div className="work-monitor-progress-head">
                        <span>
                          <strong>{item.publishedCount}</strong> / {item.totalCandidates}
                        </span>
                        <span>{item.progressPercent}%</span>
                      </div>
                      <div className="work-monitor-progress-bar">
                        <div
                          className={`work-monitor-progress-fill${item.workStage === "COMPLETED" ? " is-complete" : ""}`}
                          style={{ width: `${Math.min(100, Math.max(0, item.progressPercent))}%` }}
                        />
                      </div>
                    </td>

                    <td>
                      <div className="work-monitor-prep-pills">
                        <span className="work-monitor-chip">EAN: {item.eanAssignedCount}</span>
                        <span className="work-monitor-chip">{tr("Правки:", "Edits:")} {item.editedCount}</span>
                        {item.readyCount > 0 && (
                          <span className="work-monitor-chip is-active">{tr("Готово:", "Ready:")} {item.readyCount}</span>
                        )}
                        {totalErr > 0 && (
                          <span className="work-monitor-chip is-error">
                            <AlertTriangle size={11} /> {tr("Ошибки:", "Errors:")} {totalErr}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="tabular-nums" style={{ whiteSpace: "nowrap", color: "var(--text-muted)" }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                        <Clock3 size={12} />
                        {formatDateTime(item.lastActivityAt, locale)}
                      </span>
                    </td>

                    <td>
                      <div className="work-monitor-actions">
                        <button
                          type="button"
                          className="catalog-action-btn"
                          onClick={() => setQueueTarget(item)}
                          title={tr("Открыть очередь Drip Feed", "Open Drip Feed Queue")}
                        >
                          <Layers size={13} />
                          <span>{tr("Очередь Drip", "Drip Queue")}</span>
                        </button>
                        <Link
                          href={catalogHref}
                          className="catalog-action-btn"
                          style={{ textDecoration: "none", display: "inline-flex" }}
                        >
                          <span>{tr("Открыть", "Open")}</span>
                          <ArrowUpRight size={13} />
                        </Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {queueTarget && (
        <ProductionDripQueueModal
          isOpen={Boolean(queueTarget)}
          onClose={() => setQueueTarget(null)}
          factoryId={queueTarget.sourceType === "OTTO_DIRECT" ? undefined : queueTarget.id}
          factoryName={queueTarget.sourceType === "OTTO_DIRECT" ? tr("Товары напрямую из OTTO", "Direct OTTO Products") : queueTarget.name}
          sourceType={queueTarget.sourceType}
          initialBatchId={queueTarget.drip?.batchId}
          initialBatchAccount={account}
          onPlanUpdated={() => triggerRefresh(true)}
        />
      )}
    </div>
  );
}

export function WorkMonitorView() {
  const { tr } = useLocaleText();
  if (isOttoRestartDemoMode()) {
    return (
      <RuntimeModeGate
        title={tr("Мониторинг работы недоступен в демо-режиме", "Work Monitor is unavailable in demo mode")}
        demoEnabled={false}
      />
    );
  }
  return <ProductionWorkMonitorView />;
}
