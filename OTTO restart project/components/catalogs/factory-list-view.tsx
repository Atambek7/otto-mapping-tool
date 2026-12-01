"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowUpDown,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Eye,
  EyeOff,
  Layers,
  LayoutGrid,
  List,
  Package,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { useRestartAccount } from "@/features/state/restart-account";
import { catalogDemoService } from "@/features/catalogs/service";
import { getOttoRestartMode, isOttoRestartDemoMode } from "@/features/runtime-mode";
import { RuntimeModeGate } from "@/components/runtime-mode-gate";
import { ApiState } from "@/components/api-state";
import { RestartApiClient } from "@/features/api/client";
import { useLocaleText, useTranslation } from "@/features/i18n";
import type { RestartFactory, RestartFactoryListResponse } from "@/features/api/types";
import type { AfterbuyFactoryItem } from "@/features/catalogs/types";

const restartApi = new RestartApiClient();

function formatDate(dateStr?: string | null, locale = "ru-RU"): string {
  if (!dateStr) return "";
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString(locale, {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  } catch {
    return dateStr;
  }
}

function effectiveFactoryStage(factory: RestartFactory): "ACTIVE_DRIP" | "COMPLETE" | "NOT_COMPLETE" {
  if (factory.hasActiveDrip) return "ACTIVE_DRIP";
  if (
    factory.status === "COMPLETE" &&
    (factory.totalCandidates === 0 || factory.publishedCount >= factory.totalCandidates)
  ) {
    return "COMPLETE";
  }
  return "NOT_COMPLETE";
}

function effectiveFactoryWorkTier(factory: RestartFactory): number {
  if (typeof factory.workTier === "number") return factory.workTier;
  if (factory.hasActiveDrip) return 3;
  if (factory.newCandidatesCount > 0) return 0;
  if (effectiveFactoryStage(factory) === "COMPLETE") return 3;
  const touched =
    typeof factory.touched === "boolean"
      ? factory.touched
      : (factory.dripTotalCount ?? 0) > 0 || factory.publishedCount > 0 || Boolean(factory.dripCompleted);
  return touched ? 2 : 1;
}

function ProductionFactoryListView() {
  const router = useRouter();
  const { t } = useTranslation();
  const { tr, locale } = useLocaleText();
  const { account, ready: accountReady } = useRestartAccount();
  const [response, setResponse] = useState<RestartFactoryListResponse | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE_DRIP" | "COMPLETE" | "NOT_COMPLETE" | "WITH_PUBLISHED" | "WITH_NEW">("ALL");
  const [showHidden, setShowHidden] = useState(false);
  const [updatingVisibility, setUpdatingVisibility] = useState(false);
  const [sortBy, setSortBy] = useState<"work-order" | "count-desc" | "new-first" | "count-asc" | "name">("work-order");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const silentRefreshRef = useRef(false);
  const lastLiveRefreshAtRef = useRef(0);

  useEffect(() => {
    if (!accountReady) return;
    const controller = new AbortController();
    const isSilent = silentRefreshRef.current;
    silentRefreshRef.current = false;
    if (!isSilent) {
      setLoading(true);
      setError(null);
    }
    restartApi
      .listFactories(account, { visibility: showHidden ? "hidden" : "active", signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResponse(data);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted && !isSilent) {
          setResponse(null);
          setError(reason instanceof Error ? reason.message : tr("Backend фабрик недоступен.", "Factories backend unavailable."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && !isSilent) setLoading(false);
      });
    return () => controller.abort();
  }, [account, accountReady, refreshKey, showHidden]);

  useEffect(() => {
    if (!accountReady) return;
    const handleImportProgress = (event: Event) => {
      if (document.visibilityState === "hidden") return;
      const detail = (event as CustomEvent<{ account?: string; runState?: string }>).detail;
      if (detail?.account && detail.account !== account) return;
      const isTerminal = detail?.runState === "SUCCEEDED" || detail?.runState === "PARTIAL" || detail?.runState === "FAILED";
      const now = Date.now();
      if (!isTerminal && now - lastLiveRefreshAtRef.current < 10_000) return;
      lastLiveRefreshAtRef.current = now;
      silentRefreshRef.current = true;
      setRefreshKey((k) => k + 1);
    };
    window.addEventListener("ottorestart:import-progress", handleImportProgress);
    return () => window.removeEventListener("ottorestart:import-progress", handleImportProgress);
  }, [account, accountReady]);

  const stageCounts = useMemo(() => {
    const all = response?.items ?? [];
    let activeDrip = 0;
    let complete = 0;
    let notComplete = 0;
    let withPublished = 0;
    let withNew = 0;
    for (const factory of all) {
      const stage = effectiveFactoryStage(factory);
      if (stage === "ACTIVE_DRIP") activeDrip += 1;
      else if (stage === "COMPLETE") complete += 1;
      else notComplete += 1;
      if (factory.publishedCount > 0) withPublished += 1;
      if (factory.newCandidatesCount > 0) withNew += 1;
    }
    return { activeDrip, complete, notComplete, withPublished, withNew };
  }, [response]);

  const items = useMemo(() => {
    let result = [...(response?.items ?? [])];
    if (statusFilter === "WITH_PUBLISHED") {
      result = result.filter((item) => item.publishedCount > 0);
    } else if (statusFilter === "WITH_NEW") {
      result = result.filter((item) => item.newCandidatesCount > 0);
    } else if (statusFilter !== "ALL") {
      result = result.filter((item) => effectiveFactoryStage(item) === statusFilter);
    }
    const needle = search.trim().toLocaleLowerCase(locale);
    if (needle) {
      result = result.filter((item) =>
        `${item.name} ${item.id}`.toLocaleLowerCase(locale).includes(needle)
      );
    }
    const comparators: Record<typeof sortBy, (a: RestartFactory, b: RestartFactory) => number> = {
      "work-order": (a, b) =>
        effectiveFactoryWorkTier(a) - effectiveFactoryWorkTier(b) ||
        b.newCandidatesCount - a.newCandidatesCount ||
        b.totalCandidates - a.totalCandidates,
      "count-desc": (a, b) => b.totalCandidates - a.totalCandidates,
      "new-first": (a, b) => b.newCandidatesCount - a.newCandidatesCount || b.totalCandidates - a.totalCandidates,
      "count-asc": (a, b) => a.totalCandidates - b.totalCandidates,
      name: (a, b) => a.name.localeCompare(b.name),
    };
    return result.sort((a, b) => {
      const endA = effectiveFactoryWorkTier(a) === 3 ? 1 : 0;
      const endB = effectiveFactoryWorkTier(b) === 3 ? 1 : 0;
      if (endA !== endB) return endA - endB;
      return comparators[sortBy](a, b);
    });
  }, [response, search, sortBy, statusFilter, locale]);

  function toggleSelect(id: string, e?: React.MouseEvent) {
    if (e) e.stopPropagation();
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  }

  function toggleSelectAll() {
    if (selectedIds.length === items.length && items.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(items.map((i) => i.id));
    }
  }

  async function handleVisibilityUpdate(hidden: boolean) {
    if (!selectedIds.length || updatingVisibility) return;
    setUpdatingVisibility(true);
    setError(null);
    try {
      const requestId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      for (let offset = 0; offset < selectedIds.length; offset += 500) {
        const chunk = selectedIds.slice(offset, offset + 500);
        await restartApi.setFactoriesVisibility(account, chunk, hidden, `factory-vis-${requestId}-${offset}`);
      }
      if (!hidden && showHidden && items.length <= selectedIds.length) {
        setShowHidden(false);
      }
      setSelectedIds([]);
      setRefreshKey((value) => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("Не удалось обновить видимость фабрик.", "Failed to update factory visibility."));
    } finally {
      setUpdatingVisibility(false);
    }
  }

  if (!accountReady || (loading && !response)) {
    return <ApiState kind="loading" label={tr("Загружаем подтверждённые данные фабрик…", "Loading confirmed factory data…")} />;
  }

  if (error && !response) {
    return (
      <ApiState
        kind="error"
        title={tr("Фабрики недоступны", "Factories unavailable")}
        description={error}
        onRetry={() => setRefreshKey((value) => value + 1)}
      />
    );
  }

  const metrics = response;

  return (
    <div className="catalog-page">
      {/* Breadcrumb */}
      <nav className="catalog-breadcrumb" aria-label={t("factories.breadcrumbTitle")}>
        <Link href="/">{t("factories.breadcrumbHome")}</Link>
        <span className="breadcrumb-separator">/</span>
        <span className="current">{t("factories.breadcrumbTitle")}</span>
      </nav>

      {/* Header */}
      <div className="factory-header">
        <div className="factory-title-block">
          <h1>{t("factories.title")}</h1>
          <p>{t("factories.subtitle", { account })}</p>
        </div>
        <button
          type="button"
          className="catalog-action-btn"
          onClick={() => setRefreshKey((value) => value + 1)}
          disabled={loading}
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          <span>{t("factories.refreshList")}</span>
        </button>
      </div>

      {error ? <div className="api-state api-state-error" role="alert">{error}</div> : null}

      {/* 5-Column Compact Summary Strip (Clickable Status Filters) */}
      <div className="factory-summary-strip">
        <div className="summary-strip-item">
          <span className="summary-strip-label">{t("factories.totalProducts")}</span>
          <span className="summary-strip-val val-accent tabular-nums">
            {(metrics?.totalCandidates ?? 0).toLocaleString(locale)}
          </span>
        </div>
        <button
          type="button"
          className={`summary-strip-item is-clickable${!showHidden && statusFilter === "ALL" ? " is-active is-tone-all" : ""}`}
          aria-pressed={!showHidden && statusFilter === "ALL"}
          onClick={() => {
            setShowHidden(false);
            setSelectedIds([]);
            setStatusFilter("ALL");
          }}
        >
          <span className="summary-strip-label">{t("factories.factoriesCount")}</span>
          <span className="summary-strip-val val-white tabular-nums">
            {metrics?.totalCount ?? 0}
          </span>
        </button>
        <button
          type="button"
          className={`summary-strip-item is-clickable${!showHidden && statusFilter === "ACTIVE_DRIP" ? " is-active is-tone-drip" : ""}`}
          aria-pressed={!showHidden && statusFilter === "ACTIVE_DRIP"}
          onClick={() => {
            setShowHidden(false);
            setSelectedIds([]);
            setStatusFilter((prev) => (prev === "ACTIVE_DRIP" ? "ALL" : "ACTIVE_DRIP"));
          }}
        >
          <span className="summary-strip-label">{tr("АКТИВНЫЙ DRIP", "ACTIVE DRIP")}</span>
          <span className="summary-strip-val val-accent tabular-nums">
            {stageCounts.activeDrip}
          </span>
        </button>
        <button
          type="button"
          className={`summary-strip-item is-clickable${!showHidden && statusFilter === "COMPLETE" ? " is-active is-tone-complete" : ""}`}
          aria-pressed={!showHidden && statusFilter === "COMPLETE"}
          onClick={() => {
            setShowHidden(false);
            setSelectedIds([]);
            setStatusFilter((prev) => (prev === "COMPLETE" ? "ALL" : "COMPLETE"));
          }}
        >
          <span className="summary-strip-label">{t("factories.complete")}</span>
          <span className="summary-strip-val val-emerald tabular-nums">
            {stageCounts.complete}
          </span>
        </button>
        <button
          type="button"
          className={`summary-strip-item is-clickable${!showHidden && statusFilter === "NOT_COMPLETE" ? " is-active is-tone-not-complete" : ""}`}
          aria-pressed={!showHidden && statusFilter === "NOT_COMPLETE"}
          onClick={() => {
            setShowHidden(false);
            setSelectedIds([]);
            setStatusFilter((prev) => (prev === "NOT_COMPLETE" ? "ALL" : "NOT_COMPLETE"));
          }}
        >
          <span className="summary-strip-label">{t("factories.notComplete")}</span>
          <span className="summary-strip-val val-amber tabular-nums">
            {stageCounts.notComplete}
          </span>
        </button>
      </div>

      {/* Toolbar (Matches Photo 2 Layout) */}
      <div className="catalog-toolbar">
        <div className="catalog-toolbar-left">
          <div className="catalog-search-wrap">
            <Search size={16} />
            <input
              type="text"
              className="catalog-search-input"
              aria-label={t("factories.searchPlaceholder")}
              placeholder={t("factories.searchPlaceholder")}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
        </div>

        <div className="catalog-toolbar-actions">
          {/* New Candidates Filter Button */}
          {(stageCounts.withNew > 0 || statusFilter === "WITH_NEW") && (
            <button
              type="button"
              className={`catalog-action-btn ${!showHidden && statusFilter === "WITH_NEW" ? "btn-accent" : ""}`}
              onClick={() => {
                setShowHidden(false);
                setSelectedIds([]);
                setStatusFilter((prev) => (prev === "WITH_NEW" ? "ALL" : "WITH_NEW"));
              }}
            >
              <Sparkles size={13} />
              <span>{tr("Новые", "New")} ({stageCounts.withNew})</span>
            </button>
          )}

          {/* Published Filter Button */}
          <button
            type="button"
            className={`catalog-action-btn ${!showHidden && statusFilter === "WITH_PUBLISHED" ? "btn-accent" : ""}`}
            onClick={() => {
              setShowHidden(false);
              setSelectedIds([]);
              setStatusFilter((prev) => (prev === "WITH_PUBLISHED" ? "ALL" : "WITH_PUBLISHED"));
            }}
          >
            <CheckCircle2 size={13} />
            <span>{tr("Опубликованные", "Published")} ({stageCounts.withPublished})</span>
          </button>

          {/* Active Drip Filter Button */}
          <button
            type="button"
            className={`catalog-action-btn ${!showHidden && statusFilter === "ACTIVE_DRIP" ? "btn-accent" : ""}`}
            onClick={() => {
              setShowHidden(false);
              setSelectedIds([]);
              setStatusFilter((prev) => (prev === "ACTIVE_DRIP" ? "ALL" : "ACTIVE_DRIP"));
            }}
          >
            <Clock size={13} />
            <span>{tr("Активный Drip", "Active Drip")} ({stageCounts.activeDrip})</span>
          </button>

          {((metrics?.hiddenCount ?? 0) > 0 || showHidden) ? (
            <button
              type="button"
              className={`catalog-action-btn ${showHidden ? "btn-accent" : ""}`}
              onClick={() => {
                setSelectedIds([]);
                setStatusFilter("ALL");
                setShowHidden((prev) => !prev);
              }}
            >
              {showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
              <span>{t("factories.hiddenFilterBtn")} ({metrics?.hiddenCount ?? 0})</span>
            </button>
          ) : null}

          {/* Sort Dropdown with icons */}
          <div className="catalog-sort-wrap">
            <ArrowUpDown size={13} className="catalog-sort-icon-left" />
            <select
              value={sortBy}
              onChange={(event) => setSortBy(event.target.value as typeof sortBy)}
              aria-label={tr("Сортировка фабрик", "Sort factories")}
            >
              <option value="work-order">{tr("Сначала непроработанные", "Untouched first")}</option>
              <option value="count-desc">{t("factories.sortByCountDesc")}</option>
              <option value="new-first">{t("factories.sortByNew")}</option>
              <option value="count-asc">{t("factories.sortByCountAsc")}</option>
              <option value="name">{t("factories.sortByName")}</option>
            </select>
            <ChevronDown size={13} className="catalog-sort-icon-right" />
          </div>

          {/* Select All Button */}
          <button
            type="button"
            className="catalog-action-btn"
            onClick={toggleSelectAll}
          >
            <span>{selectedIds.length === items.length && items.length > 0 ? t("factories.deselectAll") : t("factories.selectAll")}</span>
          </button>

          {/* View Mode Toggle */}
          <div className="view-mode-toggle">
            <button
              type="button"
              className={`view-toggle-btn ${viewMode === "list" ? "active" : ""}`}
              onClick={() => setViewMode("list")}
              title={tr("Список", "List")}
              aria-label={tr("Список", "List")}
            >
              <List size={15} />
            </button>
            <button
              type="button"
              className={`view-toggle-btn ${viewMode === "grid" ? "active" : ""}`}
              onClick={() => setViewMode("grid")}
              title={tr("Сетка", "Grid")}
              aria-label={tr("Сетка", "Grid")}
            >
              <LayoutGrid size={15} />
            </button>
          </div>
        </div>
      </div>

      {loading && response ? <ApiState kind="loading" label={tr("Обновляем состояние фабрик…", "Refreshing factories status…")} /> : null}

      {/* Main Content: 3-Column Grid vs List (Matches Photo 2) */}
      {items.length ? (
        viewMode === "grid" ? (
          <div className="factory-grid">
            {items.map((factory) => {
              const isSelected = selectedIds.includes(factory.id);
              const stage = effectiveFactoryStage(factory);
              return (
                <div
                  key={`${factory.account}:${factory.id}`}
                  onClick={() => router.push(`/afterbuy/${encodeURIComponent(factory.id)}`)}
                  className={`factory-card ${isSelected ? "selected" : ""} ${(factory.newCandidatesCount ?? 0) > 0 ? "has-new-candidates" : ""}`}
                >
                  {/* Top Bar: Checkbox on left; Badges & Link Arrow on right (Photo 2) */}
                  <div className="factory-card-top">
                    <div className="checkbox-area" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="factory-card-checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(factory.id)}
                        aria-label={tr(`Выбрать фабрику ${factory.name}`, `Select factory ${factory.name}`)}
                      />
                    </div>

                    <div className="factory-card-top-right">
                      {stage === "ACTIVE_DRIP" && (
                        <span className="factory-status-badge badge-active-drip">
                          <Clock size={11} />
                          {factory.dripStatus === "PAUSED"
                            ? tr("Drip · Пауза", "Drip · Paused")
                            : tr("Активный Drip", "Active Drip")}
                        </span>
                      )}
                      {stage === "COMPLETE" && (
                        <span className="factory-status-badge badge-complete">
                          <CheckCircle2 size={11} />
                          COMPLETE
                        </span>
                      )}
                      {stage === "NOT_COMPLETE" && (
                        <span className="factory-status-badge badge-not-complete">
                          <AlertCircle size={11} />
                          NOT COMPLETE
                        </span>
                      )}
                      {factory.newCandidatesCount > 0 && (
                        <span
                          className="factory-status-badge badge-new-candidates"
                          title={tr(`Появились новые товары: ${factory.newCandidatesCount}`, `New products detected: ${factory.newCandidatesCount}`)}
                        >
                          <Sparkles size={11} />
                          +{factory.newCandidatesCount} {tr("новых", "new")}
                        </span>
                      )}
                      <button
                        type="button"
                        className="factory-arrow-btn"
                        title={t("factories.open")}
                        onClick={(e) => {
                          e.stopPropagation();
                          router.push(`/afterbuy/${encodeURIComponent(factory.id)}`);
                        }}
                      >
                        <ArrowUpRight size={14} />
                      </button>
                    </div>
                  </div>

                  {/* Middle Info: Icon box + Name + ID (Photo 2) */}
                  <div className="factory-card-middle">
                    <div className="factory-icon-box">
                      <Layers size={18} />
                    </div>
                    <div className="factory-info">
                      <span className="factory-name" title={factory.name}>
                        {factory.name}
                      </span>
                      <span className="factory-id">ID: {factory.id}</span>
                    </div>
                  </div>

                  <div className="factory-card-divider" />

                  {/* Bottom Row: Product count & 3M/12M pills (Photo 2) */}
                  <div className="factory-card-bottom">
                    <div className="factory-items-count">
                      <Package size={14} />
                      <span>{factory.totalCandidates.toLocaleString(locale)} {t("factories.products312M")}</span>
                      {factory.publishedCount > 0 && (
                        <span className="factory-published-inline">
                          · {tr("Опубл.", "Pub.")}: {factory.publishedCount.toLocaleString(locale)}
                        </span>
                      )}
                    </div>

                    <div className="factory-period-pills">
                      {factory.period3mCount > 0 && (
                        <span className="period-pill pill-3m">3M: {factory.period3mCount}</span>
                      )}
                      {factory.period12mCount > 0 && (
                        <span className="period-pill pill-12m">12M: {factory.period12mCount}</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* List View (Dense Enterprise Row Mode) */
          <div className="factory-list-wrap">
            {items.map((factory) => {
              const isSelected = selectedIds.includes(factory.id);
              const stage = effectiveFactoryStage(factory);
              return (
                <div
                  key={`${factory.account}:${factory.id}`}
                  onClick={() => router.push(`/afterbuy/${encodeURIComponent(factory.id)}`)}
                  className={`factory-list-row ${isSelected ? "selected" : ""}`}
                >
                  <div className="factory-list-row-left">
                    <div className="checkbox-area" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="factory-card-checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelect(factory.id)}
                        aria-label={tr(`Выбрать фабрику ${factory.name}`, `Select factory ${factory.name}`)}
                      />
                    </div>
                    <div className="factory-icon-box sm">
                      <Layers size={16} />
                    </div>
                    <div className="factory-info">
                      <div className="factory-name-row">
                        <span className="factory-name" title={factory.name}>
                          {factory.name}
                        </span>
                        {stage === "ACTIVE_DRIP" && (
                          <span className="factory-status-badge badge-active-drip">
                            <Clock size={11} />
                            {factory.dripStatus === "PAUSED"
                              ? tr("Drip · Пауза", "Drip · Paused")
                              : tr("Активный Drip", "Active Drip")}
                          </span>
                        )}
                        {stage === "COMPLETE" && (
                          <span className="factory-status-badge badge-complete">
                            <CheckCircle2 size={11} /> COMPLETE
                          </span>
                        )}
                        {stage === "NOT_COMPLETE" && (
                          <span className="factory-status-badge badge-not-complete">
                            <AlertCircle size={11} /> NOT COMPLETE
                          </span>
                        )}
                        {factory.newCandidatesCount > 0 && (
                          <span
                            className="factory-status-badge badge-new-candidates"
                            title={tr(`Появились новые товары: ${factory.newCandidatesCount}`, `New products detected: ${factory.newCandidatesCount}`)}
                          >
                            <Sparkles size={11} />
                            +{factory.newCandidatesCount} {tr("новых", "new")}
                          </span>
                        )}
                      </div>
                      <span className="factory-id">ID: {factory.id}</span>
                    </div>
                  </div>

                  <div className="factory-list-row-right">
                    <div className="factory-items-count">
                      <Package size={14} />
                      <span>{factory.totalCandidates.toLocaleString(locale)} {t("factories.products312M")}</span>
                    </div>
                    <div className="factory-period-pills">
                      {factory.period3mCount > 0 && (
                        <span className="period-pill pill-3m">3M: {factory.period3mCount}</span>
                      )}
                      {factory.period12mCount > 0 && (
                        <span className="period-pill pill-12m">12M: {factory.period12mCount}</span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="catalog-action-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        router.push(`/afterbuy/${encodeURIComponent(factory.id)}`);
                      }}
                    >
                      <span>{t("factories.open")}</span>
                      <ArrowUpRight size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : loading ? null : (
        <ApiState
          kind="empty"
          title={t("common.noData")}
          description={t("common.empty")}
        />
      )}

      {/* Floating Batch Action Bar */}
      {selectedIds.length > 0 && (
        <div className="batch-action-bar-floating">
          <div className="batch-action-count">
            <span className="batch-badge">{selectedIds.length}</span>
            <span>{t("factories.selectedCount", { count: selectedIds.length })}</span>
          </div>
          <div className="batch-divider" />
          <button
            type="button"
            className="catalog-action-btn"
            disabled={updatingVisibility}
            onClick={() => void handleVisibilityUpdate(!showHidden)}
          >
            {showHidden ? <Eye size={13} /> : <EyeOff size={13} />}
            <span>
              {updatingVisibility
                ? t("factories.updatingVisibility")
                : showHidden
                  ? t("factories.restoreFactories")
                  : t("factories.hideFactories")}
            </span>
          </button>
          <button
            type="button"
            className="catalog-action-btn"
            onClick={() => setSelectedIds([])}
          >
            <X size={13} />
            <span>{t("factories.deselectAll")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

function DemoFactoryListView() {
  const router = useRouter();
  const { tr, locale } = useLocaleText();
  const { account } = useRestartAccount();
  const isDemo = isOttoRestartDemoMode("afterbuy");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "COMPLETE" | "NOT_COMPLETE">("ALL");
  const [sortBy, setSortBy] = useState<"count-desc" | "new-first" | "count-asc" | "name">("count-desc");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const [asyncData, setAsyncData] = useState<{
    items: AfterbuyFactoryItem[];
    metrics: {
      totalCandidates: number;
      totalFactories: number;
      count3m: number;
      count12m: number;
      cachedCount: number;
      completeCount: number;
      notCompleteCount: number;
      unknownCount: number;
      totalNewCandidates: number;
    };
  } | null>(null);

  useEffect(() => {
    if (!isDemo) {
      setAsyncData(null);
      return;
    }
    const demo = catalogDemoService.getFactories(account, search);
    setAsyncData({
      items: demo.items,
      metrics: {
        ...demo.metrics,
        completeCount: 0,
        notCompleteCount: demo.items.length,
        unknownCount: 0,
        totalNewCandidates: 0,
      },
    });
  }, [account, search, sortBy, refreshTrigger, isDemo]);

  const { items, metrics } = useMemo(() => {
    if (!asyncData) {
      return {
        items: [],
        metrics: {
          totalCandidates: 0,
          totalFactories: 0,
          count3m: 0,
          count12m: 0,
          cachedCount: 0,
          completeCount: 0,
          notCompleteCount: 0,
          unknownCount: 0,
          totalNewCandidates: 0,
        },
      };
    }

    let sorted = [...asyncData.items];
    if (sortBy === "count-desc") {
      sorted.sort((a, b) => b.totalCandidates - a.totalCandidates);
    } else if (sortBy === "new-first") {
      sorted.sort((a, b) => {
        const aNew = a.newCandidatesCount || 0;
        const bNew = b.newCandidatesCount || 0;
        if (aNew !== bNew) return bNew - aNew;
        return b.totalCandidates - a.totalCandidates;
      });
    } else if (sortBy === "count-asc") {
      sorted.sort((a, b) => a.totalCandidates - b.totalCandidates);
    } else if (sortBy === "name") {
      sorted.sort((a, b) => a.name.localeCompare(b.name));
    }

    if (statusFilter !== "ALL") {
      sorted = sorted.filter(() => statusFilter === "NOT_COMPLETE");
    }

    return { items: sorted, metrics: asyncData.metrics };
  }, [asyncData, sortBy, statusFilter]);

  function toggleSelectAll() {
    if (selectedIds.length === items.length && items.length > 0) {
      setSelectedIds([]);
    } else {
      setSelectedIds(items.map((i) => i.id));
    }
  }

  function toggleSelect(id: string, e?: React.MouseEvent) {
    if (e) e.stopPropagation();
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  }

  if (!isDemo) {
    return <RuntimeModeGate title={tr("Каталог фабрик недоступен", "Factories catalog unavailable")} demoEnabled={false} />;
  }

  return (
    <RuntimeModeGate title={tr("Каталог фабрик недоступен", "Factories catalog unavailable")} demoEnabled={isDemo} showDemoBanner={false}>
      <div className="catalog-page">
        {/* Breadcrumb */}
        <nav className="catalog-breadcrumb" aria-label={tr("Хлебные крошки", "Breadcrumb")}>
          <Link href="/">{tr("Добро пожаловать", "Welcome")}</Link>
          <span className="breadcrumb-separator">/</span>
          <span className="current">{tr("Фабрики", "Factories")}</span>
        </nav>

        {/* Header */}
        <div className="factory-header">
          <div className="factory-title-block">
            <h1>{tr("Фабрики", "Factories")}</h1>
            <p>{tr(`Управление каталогами поставщиков и рабочими пространствами маппинга для ${account}`, `Manage supplier catalogs and mapping workspaces for ${account}`)}</p>
          </div>
          <button
            type="button"
            className="catalog-action-btn"
            onClick={() => setRefreshTrigger((n) => n + 1)}
          >
            <RefreshCw size={14} />
            <span>{tr("Обновить список", "Refresh list")}</span>
          </button>
        </div>

        {/* 5-Column Compact Summary Strip (Clickable Status Filters) */}
        <div className="factory-summary-strip">
          <div className="summary-strip-item">
            <span className="summary-strip-label">{tr("ВСЕГО ТОВАРОВ", "TOTAL PRODUCTS")}</span>
            <span className="summary-strip-val val-accent tabular-nums">
              {metrics.totalCandidates.toLocaleString(locale)}
            </span>
          </div>
          <button
            type="button"
            className={`summary-strip-item is-clickable${statusFilter === "ALL" ? " is-active is-tone-all" : ""}`}
            aria-pressed={statusFilter === "ALL"}
            onClick={() => {
              setStatusFilter("ALL");
            }}
          >
            <span className="summary-strip-label">{tr("ФАБРИК", "FACTORIES")}</span>
            <span className="summary-strip-val val-white tabular-nums">
              {metrics.totalFactories}
            </span>
          </button>
          <button
            type="button"
            className={`summary-strip-item is-clickable${statusFilter === "COMPLETE" ? " is-active is-tone-complete" : ""}`}
            aria-pressed={statusFilter === "COMPLETE"}
            onClick={() => {
              setStatusFilter((prev) => (prev === "COMPLETE" ? "ALL" : "COMPLETE"));
            }}
          >
            <span className="summary-strip-label">COMPLETE</span>
            <span className="summary-strip-val val-emerald tabular-nums">
              {metrics.completeCount}
            </span>
          </button>
          <button
            type="button"
            className={`summary-strip-item is-clickable${statusFilter === "NOT_COMPLETE" ? " is-active is-tone-not-complete" : ""}`}
            aria-pressed={statusFilter === "NOT_COMPLETE"}
            onClick={() => {
              setStatusFilter((prev) => (prev === "NOT_COMPLETE" ? "ALL" : "NOT_COMPLETE"));
            }}
          >
            <span className="summary-strip-label">NOT COMPLETE</span>
            <span className="summary-strip-val val-amber tabular-nums">
              {metrics.notCompleteCount}
            </span>
          </button>
        </div>

        {/* Toolbar (Matches Photo 2) */}
        <div className="catalog-toolbar">
          <div className="catalog-toolbar-left">
            <div className="catalog-search-wrap">
              <Search size={16} />
              <input
                type="text"
                className="catalog-search-input"
                placeholder={tr("Поиск фабрики по названию или ID...", "Search factory by name or ID...")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          <div className="catalog-toolbar-actions">

            <div className="catalog-sort-wrap">
              <ArrowUpDown size={13} className="catalog-sort-icon-left" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                aria-label={tr("Сортировка фабрик", "Sort factories")}
              >
                <option value="count-desc">{tr("Товары (по убыванию)", "Products (descending)")}</option>
                <option value="new-first">{tr("Сначала новые", "New first")}</option>
                <option value="count-asc">{tr("Товары (по возрастанию)", "Products (ascending)")}</option>
                <option value="name">{tr("По названию (A-Z)", "By name (A-Z)")}</option>
              </select>
              <ChevronDown size={13} className="catalog-sort-icon-right" />
            </div>

            <button
              type="button"
              className="catalog-action-btn"
              onClick={toggleSelectAll}
            >
              <span>{selectedIds.length === items.length && items.length > 0 ? tr("Снять выбор", "Deselect all") : tr("Выбрать все", "Select all")}</span>
            </button>

            <div className="view-mode-toggle">
              <button
                type="button"
                className={`view-toggle-btn ${viewMode === "list" ? "active" : ""}`}
                onClick={() => setViewMode("list")}
                title={tr("Список", "List")}
                aria-label={tr("Список", "List")}
              >
                <List size={15} />
              </button>
              <button
                type="button"
                className={`view-toggle-btn ${viewMode === "grid" ? "active" : ""}`}
                onClick={() => setViewMode("grid")}
                title={tr("Сетка", "Grid")}
                aria-label={tr("Сетка", "Grid")}
              >
                <LayoutGrid size={15} />
              </button>
            </div>
          </div>
        </div>

        {/* Grid vs List */}
        {items.length ? (
          viewMode === "grid" ? (
            <div className="factory-grid">
              {items.map((factory) => {
                const isSelected = selectedIds.includes(factory.id);
                const status = factory.status || "UNKNOWN";

                return (
                  <div
                    key={factory.id}
                    onClick={() => router.push(`/afterbuy/${encodeURIComponent(factory.id)}`)}
                    className={`factory-card ${isSelected ? "selected" : ""} ${(factory.newCandidatesCount ?? 0) > 0 ? "has-new-candidates" : ""}`}
                  >
                    <div className="factory-card-top">
                      <div className="checkbox-area" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          className="factory-card-checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(factory.id)}
                          aria-label={tr(`Выбрать фабрику ${factory.name}`, `Select factory ${factory.name}`)}
                        />
                      </div>

                      <div className="factory-card-top-right">
                        {status === "COMPLETE" && (
                          <span className="factory-status-badge badge-complete">
                            <CheckCircle2 size={11} />
                            COMPLETE
                          </span>
                        )}
                        {status === "NOT_COMPLETE" && (
                          <span className="factory-status-badge badge-not-complete">
                            <AlertCircle size={11} />
                            NOT COMPLETE
                          </span>
                        )}
                        <button
                          type="button"
                          className="factory-arrow-btn"
                          title={tr("Открыть фабрику", "Open factory")}
                          onClick={(e) => {
                            e.stopPropagation();
                            router.push(`/afterbuy/${encodeURIComponent(factory.id)}`);
                          }}
                        >
                          <ArrowUpRight size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="factory-card-middle">
                      <div className="factory-icon-box">
                        <Layers size={18} />
                      </div>
                      <div className="factory-info">
                        <span className="factory-name" title={factory.name}>
                          {factory.name}
                        </span>
                        <span className="factory-id">ID: {factory.id}</span>
                      </div>
                    </div>

                    <div className="factory-card-divider" />

                    <div className="factory-card-bottom">
                      <div className="factory-items-count">
                        <Package size={14} />
                        <span>{factory.totalCandidates.toLocaleString(locale)} {tr("товаров 3/12M", "3/12M products")}</span>
                      </div>

                      <div className="factory-period-pills">
                        <span className="period-pill pill-3m">3M: {factory.candidatesCount3m}</span>
                        <span className="period-pill pill-12m">12M: {factory.candidatesCount12m}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="factory-list-wrap">
              {items.map((factory) => {
                const isSelected = selectedIds.includes(factory.id);
                const status = factory.status || "UNKNOWN";

                return (
                  <div
                    key={factory.id}
                    onClick={() => router.push(`/afterbuy/${encodeURIComponent(factory.id)}`)}
                    className={`factory-list-row ${isSelected ? "selected" : ""}`}
                  >
                    <div className="factory-list-row-left">
                      <div className="checkbox-area" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          className="factory-card-checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(factory.id)}
                          aria-label={tr(`Выбрать фабрику ${factory.name}`, `Select factory ${factory.name}`)}
                        />
                      </div>
                      <div className="factory-icon-box sm">
                        <Layers size={16} />
                      </div>
                      <div className="factory-info">
                        <div className="factory-name-row">
                          <span className="factory-name" title={factory.name}>
                            {factory.name}
                          </span>
                          {status === "COMPLETE" && (
                            <span className="factory-status-badge badge-complete">
                              <CheckCircle2 size={11} /> COMPLETE
                            </span>
                          )}
                          {status === "NOT_COMPLETE" && (
                            <span className="factory-status-badge badge-not-complete">
                              <AlertCircle size={11} /> NOT COMPLETE
                            </span>
                          )}
                        </div>
                        <span className="factory-id">ID: {factory.id}</span>
                      </div>
                    </div>

                    <div className="factory-list-row-right">
                      <div className="factory-items-count">
                        <Package size={14} />
                        <span>{factory.totalCandidates.toLocaleString(locale)} {tr("товаров 3/12M", "3/12M products")}</span>
                      </div>
                      <div className="factory-period-pills">
                        <span className="period-pill pill-3m">3M: {factory.candidatesCount3m}</span>
                        <span className="period-pill pill-12m">12M: {factory.candidatesCount12m}</span>
                      </div>
                      <button
                        type="button"
                        className="catalog-action-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          router.push(`/afterbuy/${encodeURIComponent(factory.id)}`);
                        }}
                      >
                        <span>{tr("Открыть", "Open")}</span>
                        <ArrowUpRight size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          <div style={{ textAlign: "center", padding: "40px", color: "var(--muted)" }}>
            <p>{tr("Фабрики по выбранным критериям не найдены.", "No factories found for the selected criteria.")}</p>
          </div>
        )}

        {/* Floating Batch Action Bar */}
        {selectedIds.length > 0 && (
          <div className="batch-action-bar-floating">
            <div className="batch-action-count">
              <span className="batch-badge">{selectedIds.length}</span>
              <span>{tr("Выбрано фабрик:", "Selected factories:")} {selectedIds.length}</span>
            </div>
            <div className="batch-divider" />
            <button
              type="button"
              className="catalog-action-btn"
              onClick={() => setSelectedIds([])}
            >
              <X size={13} />
              <span>{tr("Снять выбор", "Deselect all")}</span>
            </button>
          </div>
        )}
      </div>
    </RuntimeModeGate>
  );
}

export function FactoryListView() {
  const { tr } = useLocaleText();
  const mode = getOttoRestartMode();
  if (mode === "DEMO" || isOttoRestartDemoMode("afterbuy")) return <DemoFactoryListView />;
  if (mode === "PRODUCTION" || mode === "TEST") return <ProductionFactoryListView />;
  return <RuntimeModeGate title={tr("Каталог фабрик недоступен", "Factories catalog unavailable")} />;
}
