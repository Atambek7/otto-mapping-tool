"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  Eye,
  Image as ImageIcon,
  Layers,
  Link2,
  Loader2,
  RefreshCw,
  Sliders,
  Sparkles,
  Tag,
  XCircle,
} from "lucide-react";
import {
  defaultLibraryFilters,
  exportLibraryLinks,
  filterLibraryLinks,
  LibraryControls,
  LibraryLinksSkeleton,
  LibraryLinksTable,
  LibrarySummaryCards,
  LibraryToolbar,
  type LibraryFilters,
} from "@/components/catalogs/library-operations";
import { ProductDrawer } from "@/components/catalogs/product-drawer";
import { ApiState } from "@/components/api-state";
import { useRestartAccount } from "@/features/state/restart-account";
import { useRestartTimezone } from "@/features/state/restart-timezone";
import { useLocaleText, useTranslation, type SupportedLanguage } from "@/features/i18n";
import { presentRestartEvent, type EventIconKind } from "@/features/catalogs/event-presenter";
import { toCatalogProductItem } from "@/features/catalogs/use-catalog-products";
import type { CatalogProductItem } from "@/features/catalogs/types";
import { RestartApiClient, RestartApiError } from "@/features/api/client";
import type {
  RestartEanEntry,
  RestartAvailabilityAction,
  RestartEvent,
  RestartEventSummary,
  RestartEventTone,
  RestartEventView,
  RestartLibraryLink,
  RestartPageInfo,
} from "@/features/api/types";

const api = new RestartApiClient();
type LibraryTab = "links" | "pool" | "history";

function getPoolStatusLabel(status: string | undefined, t: (key: string) => string): string {
  switch (status?.toUpperCase()) {
    case "AVAILABLE":
      return t("library.statusAvailable");
    case "RESERVED":
      return t("library.statusReserved");
    case "USED":
      return t("library.statusUsed");
    case "QUARANTINED":
      return t("library.statusQuarantined");
    case "EXHAUSTED":
      return t("library.statusExhausted");
    default:
      return status ?? "—";
  }
}

function getEligibilityLabel(eligibility: string | undefined, t: (key: string) => string): string {
  switch (eligibility?.toUpperCase()) {
    case "ELIGIBLE":
      return t("library.eligibilityEligible");
    case "INELIGIBLE":
      return t("library.eligibilityIneligible");
    case "UNVERIFIED":
      return t("library.eligibilityUnverified");
    case "EXEMPT":
      return t("library.eligibilityExempt");
    default:
      return eligibility ?? "—";
  }
}

function getProvenanceLabel(provenance: string | undefined, t: (key: string) => string): string {
  switch (provenance?.toUpperCase()) {
    case "MANUAL_IMPORT":
      return t("library.provenanceManualImport");
    case "GS1_CERTIFICATE":
      return t("library.provenanceGs1Certificate");
    case "OPERATOR_POOL":
      return t("library.provenanceOperatorPool");
    case "EXTERNAL_SYNC":
      return t("library.provenanceExternalSync");
    case "LEGACY_UNVERIFIED":
      return t("library.provenanceLegacyUnverified");
    default:
      return provenance ?? "—";
  }
}

function PoolPage({ items }: { items: RestartEanEntry[] }) {
  const { formatDate } = useRestartTimezone();
  const { t } = useTranslation();
  return items.length ? (
    <div className="restart-table-wrap library-table-wrap">
      <table className="restart-table library-table">
        <thead><tr><th>{t("library.colEanId")}</th><th>{t("library.colPoolStatus")}</th><th>{t("library.colEligibility")}</th><th>{t("library.colProvenance")}</th><th>{t("library.colVerification")}</th></tr></thead>
        <tbody>{items.map((item) => (
          <tr key={item.ean}>
            <td className="mono-value tabular-nums">{item.ean}</td>
            <td><span className={`status-pill${item.status === "AVAILABLE" ? " status-ready" : ""}`}>{getPoolStatusLabel(item.status, t)}</span></td>
            <td>{getEligibilityLabel(item.eligibilityStatus, t)}</td>
            <td>{getProvenanceLabel(item.provenanceSource, t)}</td>
            <td className="tabular-nums">{formatDate(item.verifiedAt)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  ) : <ApiState kind="empty" title={t("library.emptyPool")} description={t("library.emptyPoolDesc")} />;
}

function renderPresentedEventIcon(kind: EventIconKind) {
  switch (kind) {
    case "online":
      return <Sparkles size={16} />;
    case "check":
      return <CheckCircle2 size={16} />;
    case "error":
      return <XCircle size={16} />;
    case "warning":
      return <AlertTriangle size={16} />;
    case "progress":
    case "sync":
      return <RefreshCw size={16} />;
    case "queue":
      return <Clock size={16} />;
    case "media":
      return <ImageIcon size={16} />;
    case "ean":
      return <Tag size={16} />;
    case "plan":
      return <Layers size={16} />;
    case "settings":
      return <Sliders size={16} />;
    case "review":
      return <Eye size={16} />;
    default:
      return <Clock size={16} />;
  }
}

const HISTORY_TONE_FILTERS: Array<{ id: RestartEventTone | "all"; key: string }> = [
  { id: "all", key: "library.historyFilterAll" },
  { id: "success", key: "library.historyFilterSuccess" },
  { id: "error", key: "library.historyFilterError" },
  { id: "progress", key: "library.historyFilterProgress" },
  { id: "info", key: "library.historyFilterInfo" },
  { id: "settings", key: "library.historyFilterSettings" },
];

function HistoryPage({
  items,
  summary,
  viewMode,
  onSelectView,
  toneFilter,
  onSelectTone,
  openingProductId,
  onOpenProduct,
  onShowLinkByEan,
}: {
  items: RestartEvent[];
  summary: RestartEventSummary | null;
  viewMode: RestartEventView;
  onSelectView: (view: RestartEventView) => void;
  toneFilter: RestartEventTone | "all";
  onSelectTone: (tone: RestartEventTone | "all") => void;
  openingProductId: string | null;
  onOpenProduct: (candidateEpisodeId: string) => void;
  onShowLinkByEan: (ean: string) => void;
}) {
  const { formatEventTime } = useRestartTimezone();
  const { t, i18n } = useTranslation();
  const lang: SupportedLanguage = i18n.language === "en" ? "en" : "ru";

  return (
    <div className="library-history-wrap">
      <div className="library-history-toolbar-row">
        <div className="library-history-view-toggle" role="group" aria-label={t("library.tabHistory")}>
          <button
            type="button"
            onClick={() => onSelectView("important")}
            className={`library-history-view-btn${viewMode === "important" ? " is-active" : ""}`}
          >
            <span>{t("library.historyViewImportant")}</span>
            {summary ? <span className="library-history-filter-count">{summary.importantCount}</span> : null}
          </button>
          <button
            type="button"
            onClick={() => onSelectView("all")}
            className={`library-history-view-btn${viewMode === "all" ? " is-active" : ""}`}
          >
            <span>{t("library.historyViewAll")}</span>
            {summary ? <span className="library-history-filter-count">{summary.allCount}</span> : null}
          </button>
        </div>
        <span className="library-history-view-hint">
          {viewMode === "important" ? t("library.historyViewHintImportant") : t("library.historyViewHintAll")}
        </span>
      </div>

      <div className="library-history-filters" role="group" aria-label={t("library.tabHistory")}>
        {HISTORY_TONE_FILTERS.map((chip) => {
          const active = toneFilter === chip.id;
          const count = summary?.toneCounts?.[chip.id];
          return (
            <button
              key={chip.id}
              type="button"
              onClick={() => onSelectTone(chip.id)}
              className={`library-history-filter-chip is-tone-${chip.id}${active ? " is-active" : ""}`}
            >
              {chip.id !== "all" ? <span className={`library-history-filter-dot is-tone-${chip.id}`} /> : null}
              <span>{t(chip.key)}</span>
              {typeof count === "number" ? <span className="library-history-filter-count">{count}</span> : null}
            </button>
          );
        })}
      </div>

      {items.length ? (
        <div className="library-history-container">
          {items.map((event) => {
            const timeInfo = formatEventTime(event.createdAt);
            const presented = presentRestartEvent(event, lang);
            const episodeId = presented.context.candidateEpisodeId;
            const isOpening = Boolean(episodeId && openingProductId === episodeId);
            return (
              <div key={event.id} className={`library-history-item is-tone-${presented.tone}`}>
                <div className="library-history-left">
                  <div className={`library-history-icon-box is-tone-${presented.tone}`} title={presented.technicalHint}>
                    {renderPresentedEventIcon(presented.icon)}
                  </div>
                  {presented.context.imageUrl ? (
                    episodeId ? (
                      <button
                        type="button"
                        className="library-history-thumb-btn"
                        disabled={Boolean(openingProductId)}
                        onClick={() => onOpenProduct(episodeId)}
                        title={t("library.historyOpenProduct")}
                      >
                        <img src={presented.context.imageUrl} alt="" className="library-history-thumb" loading="lazy" />
                      </button>
                    ) : (
                      <img src={presented.context.imageUrl} alt="" className="library-history-thumb" loading="lazy" />
                    )
                  ) : null}
                  <div className="library-history-details">
                    <div className="library-history-headline">
                      <span className="library-history-title">{presented.title}</span>
                      <span className={`library-history-type-pill is-tone-${presented.tone}`} title={presented.technicalHint}>
                        {presented.badge}
                      </span>
                    </div>
                    {presented.subtitle ? (
                      <div className="library-history-subtitle">{presented.subtitle}</div>
                    ) : null}
                    <div className="library-history-meta" title={presented.technicalHint}>
                      {presented.context.productTitle ? (
                        episodeId ? (
                          <button
                            type="button"
                            className="library-history-ctx-product-btn"
                            disabled={Boolean(openingProductId)}
                            onClick={() => onOpenProduct(episodeId)}
                            title={presented.context.productTitleFull ?? t("library.historyOpenProduct")}
                          >
                            {presented.context.productTitle}
                          </button>
                        ) : (
                          <span className="library-history-ctx-product" title={presented.context.productTitleFull ?? undefined}>
                            {presented.context.productTitle}
                          </span>
                        )
                      ) : null}
                      {presented.context.eanLabel ? (
                        <span className="library-history-ctx-chip is-mono">{presented.context.eanLabel}</span>
                      ) : null}
                      {presented.context.skuLabel ? (
                        <span className="library-history-ctx-chip is-mono">{presented.context.skuLabel}</span>
                      ) : null}
                      {presented.context.factoryLabel ? (
                        <span className="library-history-ctx-chip">{presented.context.factoryLabel}</span>
                      ) : null}
                      {presented.context.batchLabel && presented.context.batchLabel !== presented.context.factoryLabel ? (
                        <span className="library-history-ctx-chip is-batch">{presented.context.batchLabel}</span>
                      ) : null}
                      {presented.context.actorLabel ? (
                        <span className="library-history-ctx-actor">{presented.context.actorLabel}</span>
                      ) : null}
                    </div>
                  </div>
                </div>
                <div className="library-history-right-col">
                  <div className="library-history-time-badge" title={timeInfo.full}>
                    <Clock size={13} className="library-history-clock-icon" />
                    <span className="library-history-date">{timeInfo.date}</span>
                    <span className="library-history-dot">·</span>
                    <span className="library-history-clock">{timeInfo.time}</span>
                    <span className="library-history-tz">{timeInfo.tzBadge}</span>
                  </div>
                  {(episodeId || presented.context.primaryEan) ? (
                    <div className="library-history-actions-row">
                      {episodeId ? (
                        <button
                          type="button"
                          className="library-history-action-btn is-primary"
                          disabled={Boolean(openingProductId)}
                          onClick={() => onOpenProduct(episodeId)}
                        >
                          {isOpening ? <Loader2 size={12} className="spin" /> : <ExternalLink size={12} />}
                          <span>{isOpening ? t("library.historyOpeningProduct") : t("library.historyOpenProduct")}</span>
                        </button>
                      ) : null}
                      {presented.context.primaryEan ? (
                        <button
                          type="button"
                          className="library-history-action-btn"
                          onClick={() => onShowLinkByEan(presented.context.primaryEan!)}
                        >
                          <Link2 size={12} />
                          <span>{t("library.historyShowLink")}</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <ApiState kind="empty" title={t("library.emptyHistory")} description={t("library.emptyHistoryDesc")} />
      )}
    </div>
  );
}

export function ProductionLibraryView() {
  const { account, ready } = useRestartAccount();
  const { t } = useTranslation();
  const { tr } = useLocaleText();
  const [tab, setTab] = useState<LibraryTab>("links");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<LibraryFilters>(defaultLibraryFilters);
  const [historyView, setHistoryView] = useState<RestartEventView>("important");
  const [eventTone, setEventTone] = useState<RestartEventTone | "all">("all");
  const [page, setPage] = useState(1);
  const [links, setLinks] = useState<RestartLibraryLink[]>([]);
  const [pool, setPool] = useState<RestartEanEntry[]>([]);
  const [events, setEvents] = useState<RestartEvent[]>([]);
  const [eventSummary, setEventSummary] = useState<RestartEventSummary | null>(null);
  const [drawerProduct, setDrawerProduct] = useState<CatalogProductItem | null>(null);
  const [openingProductId, setOpeningProductId] = useState<string | null>(null);
  const [linkPage, setLinkPage] = useState<RestartPageInfo | null>(null);
  const [poolPage, setPoolPage] = useState<RestartPageInfo | null>(null);
  const [eventPage, setEventPage] = useState<RestartPageInfo | null>(null);
  const [linkSummary, setLinkSummary] = useState<{ linkedRecords: number; poolAvailable: number; poolTotal: number; eventsCount: number; factories?: { id: string; name: string }[] }>({ linkedRecords: 0, poolAvailable: 0, poolTotal: 0, eventsCount: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [availabilityWriteEnabled, setAvailabilityWriteEnabled] = useState(false);
  const [workingAction, setWorkingAction] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ kind: "success" | "error"; message: string } | null>(null);
  const delayedReloadRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (delayedReloadRef.current) clearTimeout(delayedReloadRef.current);
  }, []);
  const [resolutionTarget, setResolutionTarget] = useState<{ operationId: string; action: RestartAvailabilityAction } | null>(null);
  const [resolution, setResolution] = useState<"APPLIED" | "NOT_APPLIED">("APPLIED");
  const [evidenceReference, setEvidenceReference] = useState("");
  const [resolutionReason, setResolutionReason] = useState("");

  // EAN Pool Import Modal State
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  async function handleImportEans() {
    const rawLines = importText.split(/[\r\n,;\s]+/).map((s) => s.trim()).filter(Boolean);
    if (!rawLines.length) {
      setImportError(tr("Введите хотя бы один EAN-13.", "Enter at least one EAN-13."));
      return;
    }
    setIsImporting(true);
    setImportError(null);
    try {
      await api.importEanPool(account, rawLines);
      setImportText("");
      setIsImportOpen(false);
      setReload((v) => v + 1);
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : tr("Не удалось импортировать EAN в пул.", "Failed to import EANs into pool."));
    } finally {
      setIsImporting(false);
    }
  }

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const [linkResult, poolResult, eventResult] = await Promise.all([
        api.listLibraryLinks(account, { page, pageSize: 50, query, signal, factoryId: filters.factory === "all" ? undefined : filters.factory, publicationState: filters.status === "all" ? undefined : filters.status, operationStatus: filters.operation === "all" ? undefined : filters.operation, createdDays: filters.period === "all" ? undefined : Number(filters.period) }),
        api.listEanPool(account, { page, pageSize: 50, query, signal }),
        api.listEvents(account, { page, pageSize: 50, query, tone: eventTone === "all" ? undefined : eventTone, view: historyView, signal }),
      ]);
      setLinks(linkResult.items);
      setLinkPage(linkResult.page);
      setLinkSummary(linkResult.summary);
      setPool(poolResult.items);
      setPoolPage(poolResult.page);
      setEvents(eventResult.items);
      setEventPage(eventResult.page);
      setEventSummary(eventResult.summary ?? null);
      void api.getSettings(account, signal).then((settings) => {
        if (!signal.aborted) setAvailabilityWriteEnabled(settings.publication.availabilityWriteEnabled);
      }).catch(() => {
        if (!signal.aborted) setAvailabilityWriteEnabled(false);
      });
    } catch (cause) {
      if (signal.aborted) return;
      setLinks([]);
      setPool([]);
      setEvents([]);
      setEventSummary(null);
      setError(cause instanceof RestartApiError ? `${cause.code}: ${cause.message}` : cause instanceof Error ? cause.message : tr("Не удалось загрузить OttoRestart Library.", "Failed to load OttoRestart Library."));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [account, page, query, filters, eventTone, historyView, tr]);

  async function handleRetryAvailability(operationId: string, action: RestartAvailabilityAction) {
    const key = `${operationId}:${action}`;
    if (workingAction) return;
    setWorkingAction(key);
    setActionFeedback(null);
    try {
      const requestId = globalThis.crypto?.randomUUID?.();
      if (!requestId) throw new Error(t("library.secureKeyUnavailable"));
      const result = await api.retryAvailability(account, operationId, action, `availability-retry-${requestId}`);
      setActionFeedback({ kind: "success", message: t("library.retryQueued", { count: result.retryNumber }) });
      setReload((value) => value + 1);
    } catch (cause) {
      setActionFeedback({ kind: "error", message: cause instanceof Error ? cause.message : t("library.retryFailed") });
    } finally {
      setWorkingAction(null);
    }
  }

  async function handleVerifyAvailability(operationId: string, action: RestartAvailabilityAction) {
    const key = `${operationId}:${action}:VERIFY`;
    if (workingAction) return;
    setWorkingAction(key);
    setActionFeedback(null);
    try {
      const requestId = globalThis.crypto?.randomUUID?.();
      if (!requestId) throw new Error(t("library.secureKeyUnavailable"));
      const result = await api.verifyAvailability(account, operationId, action, `availability-verify-${requestId}`);
      if (result.verified) {
        setActionFeedback({ kind: "success", message: t("library.verifyAvailabilityConfirmed") });
      } else {
        setActionFeedback({ kind: "error", message: result.queued ? t("library.verifyAvailabilityQueued") : t("library.verifyAvailabilityFailed") });
        if (delayedReloadRef.current) clearTimeout(delayedReloadRef.current);
        delayedReloadRef.current = setTimeout(() => setReload((value) => value + 1), 2500);
      }
      setReload((value) => value + 1);
    } catch (cause) {
      setActionFeedback({ kind: "error", message: cause instanceof Error ? cause.message : t("library.verifyAvailabilityFailed") });
    } finally {
      setWorkingAction(null);
    }
  }

  async function handleRecheckOnline(operationId: string) {
    const key = `${operationId}:ONLINE_RECHECK`;
    if (workingAction) return;
    setWorkingAction(key);
    setActionFeedback(null);
    try {
      const requestId = globalThis.crypto?.randomUUID?.();
      if (!requestId) throw new Error(t("library.secureKeyUnavailable"));
      await api.recheckOnlineStatus(account, operationId, `online-recheck-${requestId}`);
      setActionFeedback({ kind: "success", message: t("library.onlineRecheckQueued") });
      setReload((value) => value + 1);
      if (delayedReloadRef.current) clearTimeout(delayedReloadRef.current);
      delayedReloadRef.current = setTimeout(() => setReload((value) => value + 1), 2500);
    } catch (cause) {
      setActionFeedback({ kind: "error", message: cause instanceof Error ? cause.message : t("library.onlineRecheckFailed") });
    } finally {
      setWorkingAction(null);
    }
  }

  async function handleResolveAvailability(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resolutionTarget || workingAction) return;
    const { operationId, action } = resolutionTarget;
    const key = `${operationId}:${action}`;
    setWorkingAction(key);
    setActionFeedback(null);
    try {
      const requestId = globalThis.crypto?.randomUUID?.();
      if (!requestId) throw new Error(t("library.secureKeyUnavailable"));
      await api.resolveAvailability(account, operationId, action, resolution, evidenceReference.trim(), resolutionReason.trim(), `availability-resolution-${requestId}`);
      setResolutionTarget(null);
      setEvidenceReference("");
      setResolutionReason("");
      setActionFeedback({ kind: "success", message: t("library.resolutionSaved") });
      setReload((value) => value + 1);
    } catch (cause) {
      setActionFeedback({ kind: "error", message: cause instanceof Error ? cause.message : t("library.resolutionFailed") });
    } finally {
      setWorkingAction(null);
    }
  }

  function showOperationHistory(operationId: string) {
    setSearch(operationId);
    setQuery(operationId);
    setHistoryView("all");
    setEventTone("all");
    setPage(1);
    setTab("history");
  }

  function showLinkByEan(ean: string) {
    setSearch(ean);
    setQuery(ean);
    setPage(1);
    setTab("links");
  }

  async function openProductFromHistory(candidateEpisodeId: string) {
    if (!candidateEpisodeId || openingProductId) return;
    setOpeningProductId(candidateEpisodeId);
    setActionFeedback(null);
    try {
      const product = await api.getProduct(candidateEpisodeId, account);
      setDrawerProduct(toCatalogProductItem(product));
    } catch (cause) {
      setActionFeedback({
        kind: "error",
        message: cause instanceof Error ? cause.message : t("library.errorUnavailable"),
      });
    } finally {
      setOpeningProductId(null);
    }
  }

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [ready, load, reload]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(search.trim());
  }

  const tabs: { id: LibraryTab; label: string }[] = [
    { id: "links", label: t("library.tabLinks") },
    { id: "pool", label: t("library.tabPool") },
    { id: "history", label: t("library.tabHistory") },
  ];

  const currentPage = tab === "links" ? linkPage : tab === "pool" ? poolPage : eventPage;
  const visibleLinks = links;
  const hasActiveFilters = Object.values(filters).some((value) => value !== "all");
  const tabCounts = {
    links: linkPage?.totalItems ?? linkSummary.linkedRecords,
    pool: poolPage?.totalItems ?? linkSummary.poolTotal,
    history: eventPage?.totalItems ?? linkSummary.eventsCount,
  };

  return (
    <section className="page-section library-page library-production-workspace">
      <div className="page-heading library-page-heading"><div className="library-page-title"><span><Layers size={20} /></span><div><h1>{t("library.title")}</h1><p>{t("library.subtitle", { account })}</p></div></div></div>
      <LibrarySummaryCards items={links} linkedRecords={linkPage?.totalItems ?? linkSummary.linkedRecords} availableEans={linkSummary.poolAvailable} eventCount={linkSummary.eventsCount} loading={loading} />
      <section className="surface-card library-card">
        <LibraryToolbar onExport={() => { const params = new URLSearchParams({ account, q: query }); if (filters.factory !== "all") params.set("factory_id", filters.factory); if (filters.status !== "all") params.set("publication_state", filters.status); if (filters.operation !== "all") params.set("operation_status", filters.operation); if (filters.period !== "all") params.set("created_days", filters.period); window.location.assign(`/restart/api/backend/library/links/export?${params}`); }} onRefresh={() => setReload((value) => value + 1)} onUpload={() => setIsImportOpen(true)} loading={loading} visibleCount={visibleLinks.length} showLinkFilters={tab === "links"} />
        <div className="library-tabs" role="tablist" aria-label={t("library.title")}>
          {tabs.map((value) => <button type="button" role="tab" aria-selected={tab === value.id} key={value.id} onClick={() => { setTab(value.id); setPage(1); }}>
            {value.label}<span className="tabular-nums">{tabCounts[value.id]}</span>
          </button>)}
        </div>
        <LibraryControls account={account} search={search} onSearchChange={setSearch} onClearSearch={() => { setSearch(""); setQuery(""); setPage(1); }} onSearch={submitSearch} items={links} factoryOptions={linkSummary?.factories} visibleCount={visibleLinks.length} showLinkFilters={tab === "links"} filters={filters} onFiltersChange={(next) => { setFilters(next); setPage(1); }} />
        {loading ? tab === "links" ? <LibraryLinksSkeleton /> : <ApiState kind="loading" label={t("library.loadingLibrary")} /> : null}
        {error ? <ApiState kind="error" title={t("library.errorUnavailable")} description={error} onRetry={() => setReload((value) => value + 1)} /> : null}
        {!loading && !error ? <>
          {actionFeedback && !resolutionTarget ? <div className={`library-action-feedback ${actionFeedback.kind}`} role="status">{actionFeedback.message}</div> : null}
          {tab === "links" ? <LibraryLinksTable key={`${account}:${reload}`} items={visibleLinks} account={account} availabilityWriteEnabled={availabilityWriteEnabled} workingAction={workingAction} onRetryAvailability={(operationId, action) => void handleRetryAvailability(operationId, action)} onVerifyAvailability={(operationId, action) => void handleVerifyAvailability(operationId, action)} onResolveAvailability={(operationId, action) => { setActionFeedback(null); setResolutionTarget({ operationId, action }); setResolution("APPLIED"); setEvidenceReference(""); setResolutionReason(""); }} onRecheckOnline={(operationId) => void handleRecheckOnline(operationId)} onShowOperationHistory={showOperationHistory} emptyTitle={query || hasActiveFilters ? t("library.noFilteredResults") : t("library.emptyLinks")} emptyDescription={query || hasActiveFilters ? t("library.noFilteredResultsDesc") : t("library.emptyLinksDesc")} onClearFilters={() => { setFilters(defaultLibraryFilters); setSearch(""); setQuery(""); setPage(1); }} /> : null}
          {tab === "pool" ? <PoolPage items={pool} /> : null}
          {tab === "history" ? (
            <HistoryPage
              items={events}
              summary={eventSummary}
              viewMode={historyView}
              onSelectView={(nextView) => {
                setPage(1);
                setHistoryView(nextView);
              }}
              toneFilter={eventTone}
              onSelectTone={(nextTone) => {
                setPage(1);
                setEventTone(nextTone);
              }}
              openingProductId={openingProductId}
              onOpenProduct={(id) => void openProductFromHistory(id)}
              onShowLinkByEan={showLinkByEan}
            />
          ) : null}
          {currentPage && currentPage.totalPages > 1 ? <div className="pagination-bar"><span>{t("common.page")} {currentPage.page} {t("common.of")} {currentPage.totalPages} · {currentPage.totalItems} {t("common.records")}</span><div>
            <button type="button" aria-label={t("common.prevPage")} disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))}><ArrowLeft size={14} /></button>
            <button type="button" aria-label={t("common.nextPage")} disabled={page >= currentPage.totalPages || loading} onClick={() => setPage((value) => value + 1)}><ArrowRight size={14} /></button>
          </div></div> : null}
        </> : null}
      </section>

      {isImportOpen ? (
        <div className="drip-modal-backdrop" onClick={() => setIsImportOpen(false)} role="dialog" aria-modal="true">
          <div className="drip-modal-window" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="drip-modal-header">
              <h2 className="drip-title-h2">{t("library.importModalTitle", { account })}</h2>
              <button type="button" className="drip-close-btn" onClick={() => setIsImportOpen(false)}>✕</button>
            </div>
            <div className="drip-modal-body" style={{ padding: 20 }}>
              <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 12 }}>
                {t("library.importModalDesc", { account })}
              </p>
              <textarea
                rows={8}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="4012345678901&#10;4012345678918&#10;4012345678925"
                style={{
                  width: "100%",
                  padding: 10,
                  borderRadius: 8,
                  border: "1px solid var(--border-color)",
                  background: "var(--surface-sunken)",
                  color: "inherit",
                  fontFamily: "monospace",
                  fontSize: 13,
                  boxSizing: "border-box",
                }}
              />
              {importError ? <p style={{ color: "#ef4444", fontSize: 12, marginTop: 8 }}>{importError}</p> : null}
            </div>
            <div className="drip-modal-footer" style={{ padding: 16, display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="button" className="drip-btn-secondary" onClick={() => setIsImportOpen(false)}>{t("common.cancel")}</button>
              <button
                type="button"
                className="drip-btn-primary"
                disabled={isImporting || !importText.trim()}
                onClick={handleImportEans}
              >
                {isImporting ? t("common.loading") : t("library.importSubmit")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {resolutionTarget ? (
        <div className="drip-modal-backdrop" onClick={() => { if (!workingAction) setResolutionTarget(null); }} role="dialog" aria-modal="true" aria-labelledby="library-availability-resolution-title">
          <form className="drip-modal-window" style={{ maxWidth: 560 }} onSubmit={(event) => void handleResolveAvailability(event)} onClick={(event) => event.stopPropagation()}>
            <div className="drip-modal-header">
              <h2 id="library-availability-resolution-title" className="drip-title-h2">{t("library.resolveModalTitle", { action: resolutionTarget.action === "QUANTITY" ? t("library.stock") : t("library.delivery") })}</h2>
              <button type="button" className="drip-close-btn" disabled={Boolean(workingAction)} onClick={() => setResolutionTarget(null)}>✕</button>
            </div>
            <div className="drip-modal-body" style={{ padding: 20, display: "grid", gap: 12 }}>
              <p style={{ fontSize: 13, color: "var(--text-muted)" }}>{t("library.resolveModalDesc")}</p>
              <label>{t("library.resolutionLabel")}<select value={resolution} onChange={(event) => setResolution(event.target.value as "APPLIED" | "NOT_APPLIED")}>
                <option value="APPLIED">{t("library.resolutionApplied")}</option>
                <option value="NOT_APPLIED">{t("library.resolutionNotApplied")}</option>
              </select></label>
              <label>{t("library.evidenceReference")}<input required maxLength={300} value={evidenceReference} onChange={(event) => setEvidenceReference(event.target.value)} placeholder={t("library.evidencePlaceholder")} /></label>
              <label>{t("library.resolutionReason")}<textarea required minLength={20} maxLength={2000} rows={4} value={resolutionReason} onChange={(event) => setResolutionReason(event.target.value)} /></label>
              {actionFeedback?.kind === "error" ? <p role="alert" style={{ color: "#ef4444", fontSize: 12 }}>{actionFeedback.message}</p> : null}
            </div>
            <div className="drip-modal-footer" style={{ padding: 16, display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button type="button" className="drip-btn-secondary" disabled={Boolean(workingAction)} onClick={() => setResolutionTarget(null)}>{t("common.cancel")}</button>
              <button type="submit" className="demo-button" disabled={Boolean(workingAction) || !evidenceReference.trim() || resolutionReason.trim().length < 20}>{workingAction ? t("library.resolutionSaving") : t("library.saveResolution")}</button>
            </div>
          </form>
        </div>
      ) : null}
      {drawerProduct ? (
        <ProductDrawer
          product={drawerProduct}
          onClose={() => setDrawerProduct(null)}
          demoMode={false}
          onProductSaved={() => setReload((value) => value + 1)}
        />
      ) : null}
    </section>
  );
}

