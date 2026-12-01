"use client";

import { useEffect, useState, useCallback, useMemo, useRef, startTransition } from "react";
import { useRestartAccount } from "@/features/state/restart-account";
import { getOttoRestartMode, isOttoRestartDemoMode } from "@/features/runtime-mode";
import { RestartApiClient } from "@/features/api/client";
import { catalogDemoService, formatPriceEur } from "@/features/catalogs/service";
import { useLocaleText } from "@/features/i18n";
import type { RestartProduct, RestartPeriod, RestartProductListResponse } from "@/features/api/types";
import type {
  CatalogProductItem,
  FactoryProductsMetrics,
  ProductRestartStatus,
  CatalogServerFilters,
} from "./types";
import { titleCodePointLength } from "./title-policy";

const restartApi = new RestartApiClient();

interface CatalogSessionCacheEntry {
  items: CatalogProductItem[];
  serverData: RestartProductListResponse;
  serverPage: number;
  complete: boolean;
  savedAt: number;
}

const SESSION_CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_SESSION_CACHE_ENTRIES = 8;
const catalogSessionCache = new Map<string, CatalogSessionCacheEntry>();
const catalogMetricsSessionCache = new Map<
  string,
  { savedAt: number; metrics: NonNullable<RestartProductListResponse["metrics"]> }
>();

function writeSessionCache(key: string, entry: CatalogSessionCacheEntry): void {
  if (catalogSessionCache.has(key)) {
    catalogSessionCache.delete(key);
  }
  catalogSessionCache.set(key, entry);
  while (catalogSessionCache.size > MAX_SESSION_CACHE_ENTRIES) {
    const oldest = catalogSessionCache.keys().next().value;
    if (!oldest) break;
    catalogSessionCache.delete(oldest);
  }
}

function readSessionCache(key: string): CatalogSessionCacheEntry | null {
  const entry = catalogSessionCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.savedAt > SESSION_CACHE_TTL_MS) {
    catalogSessionCache.delete(key);
    return null;
  }
  return entry;
}

function clearSessionCacheForScope(viewScope: string): void {
  const prefix = `${viewScope}|`;
  for (const key of Array.from(catalogSessionCache.keys())) {
    if (key.startsWith(prefix)) {
      catalogSessionCache.delete(key);
    }
  }
  catalogMetricsSessionCache.delete(viewScope);
}
export function toCatalogProductItem(p: RestartProduct): CatalogProductItem {
  const attrs: Record<string, string> = {};
  const renderAttributeValue = (value: unknown): string => {
    if (Array.isArray(value)) {
      return value.map((entry) => {
        if (entry && typeof entry === "object") {
          const record = entry as Record<string, unknown>;
          return String(record.value ?? record.name ?? JSON.stringify(entry));
        }
        return String(entry);
      }).join(", ");
    }
    if (value && typeof value === "object") return JSON.stringify(value);
    return value === null || value === undefined ? "" : String(value);
  };
  if (p.savedEdit) {
    Object.assign(attrs, p.savedEdit.attributes);
  } else if (Array.isArray(p.attributes)) {
    for (const a of p.attributes) {
      if (a && typeof a === "object" && a.name) {
        const rawValue = a.value ?? a.values;
        if (rawValue !== undefined && rawValue !== null) {
          attrs[String(a.name)] = renderAttributeValue(rawValue);
        }
      }
    }
  } else if (p.attributes && typeof p.attributes === "object") {
    for (const [k, v] of Object.entries(p.attributes)) {
      if (v !== undefined && v !== null) attrs[k] = renderAttributeValue(v);
    }
  }

  // Derive status
  let computedStatus: ProductRestartStatus = "UNKNOWN";
  const rawStatus = (p.status || p.operationStatus || "").toUpperCase();
  if (rawStatus === "READY") {
    computedStatus = "READY";
  } else if (rawStatus === "PUBLISHED") {
    computedStatus = "PUBLISHED";
  } else if (rawStatus === "SUBMITTED" || rawStatus === "QUEUED") {
    computedStatus = "QUEUED";
  } else if (rawStatus === "ERROR" || rawStatus === "FAILED" || rawStatus === "NEEDS_REVIEW") {
    computedStatus = "ERROR";
  } else if (rawStatus === "NO_ATTRIBUTES" || rawStatus === "NO_CATEGORY") {
    computedStatus = rawStatus;
  }

  const sourceTitle = p.sourceTitle ?? p.title ?? "";
  const draftTitle = p.draftTitle ?? p.savedEdit?.title ?? undefined;
  const preparedTitle = p.preparedTitle ?? undefined;
  const changedDraftTitle = draftTitle && draftTitle.trim() !== sourceTitle.trim() ? draftTitle : undefined;
  const effectiveTitle = changedDraftTitle ?? preparedTitle ?? sourceTitle;
  const ottoSourcePriceCents = p.ottoSourcePrice?.status === "CONFIRMED"
    && Number.isSafeInteger(p.ottoSourcePrice.amountCents) && (p.ottoSourcePrice.amountCents ?? 0) > 0
    ? p.ottoSourcePrice.amountCents! : null;
  const aftercoolSourcePriceCents = p.aftercoolSourcePrice?.status === "CONFIRMED"
    && Number.isSafeInteger(p.aftercoolSourcePrice.amountCents) && (p.aftercoolSourcePrice.amountCents ?? 0) > 0
    ? p.aftercoolSourcePrice.amountCents! : null;
  const sourcePriceAvailable = Boolean(p.pricePreview)
    || (p.ottoSourcePrice?.status === "CONFIRMED" && (p.ottoSourcePrice.amountCents ?? 0) > 0)
    || (p.aftercoolSourcePrice?.status === "CONFIRMED" && (p.aftercoolSourcePrice.amountCents ?? 0) > 0);
  const availableSourcePrices = [ottoSourcePriceCents, aftercoolSourcePriceCents]
    .filter((value): value is number => value !== null && value > 0);
  const displayBaseCents = p.pricePreview?.baseCents
    ?? (availableSourcePrices.length ? Math.max(...availableSourcePrices) : null)
    ?? 0;

  return {
    id: p.id || p.candidateEpisodeId,
    sourceType: p.source === "OTTO_DIRECT" ? "DIRECT_OTTO" : "AFTERBUY",
    factoryId: p.factoryId ?? undefined,
    factoryName: p.factoryName ?? undefined,
    account: p.account,
    ean: p.newEan || p.ean || "",
    sourceEan: p.ean ?? undefined,
    newEan: p.newEan ?? undefined,
    hasNewEan: Boolean(p.newEan),
    sku: p.targetSku || p.sku || "",
    title: effectiveTitle,
    sourceTitle,
    draftTitle,
    preparedTitle,
    titleOrigin: changedDraftTitle ? "DRAFT" : preparedTitle ? "PREPARED" : "SOURCE",
    imageUrl: p.imageUrl || "",
    galleryUrls: (() => {
      const urls: string[] = [];
      const seen = new Set<string>();
      const pushUrl = (value: unknown) => {
        if (typeof value !== "string") return;
        const cleaned = value.trim();
        if (!cleaned || seen.has(cleaned)) return;
        seen.add(cleaned);
        urls.push(cleaned);
      };
      pushUrl(p.imageUrl);
      const rawGallery = p.sourceData && typeof p.sourceData === "object"
        ? (p.sourceData as Record<string, unknown>).portalMediaGallery
        : undefined;
      if (Array.isArray(rawGallery)) {
        for (const item of rawGallery) {
          if (typeof item === "string") {
            pushUrl(item);
          } else if (item && typeof item === "object") {
            const rec = item as Record<string, unknown>;
            pushUrl(rec.url ?? rec.location);
          }
        }
      }
      return urls;
    })(),
    category: p.savedEdit?.category ?? p.category ?? "",
    oldStandardPriceCents: displayBaseCents,
    priceAvailable: Boolean(p.pricePreview),
    sourcePriceAvailable,
    ottoSourcePriceCents,
    aftercoolSourcePriceCents,
    targetPriceStatus: p.targetPriceStatus ?? (p.pricePreview ? "CALCULATED" : sourcePriceAvailable ? "PRICE_REVIEW_REQUIRED" : "PRICE_UNAVAILABLE"),
    priceReviewReason: p.priceReviewReason ?? null,
    restartPriceCents: p.pricePreview?.targetCents,
    restartUvpCents: p.pricePreview?.uvpCents,
    priceSource: p.pricePreview?.selectedSource
      ?? (availableSourcePrices.length === 0 ? undefined
        : ottoSourcePriceCents !== null && ottoSourcePriceCents > 0
          && (aftercoolSourcePriceCents === null || ottoSourcePriceCents >= aftercoolSourcePriceCents)
          ? "OTTO_STANDARD_PRICE" : "AFTERCOOL_START_PRICE"),
    priceCapturedAt: p.pricePreview?.capturedAt ?? p.ottoSourcePrice?.capturedAt,
    period: (p.period as RestartPeriod) || "3M",
    errorCode: p.period === "12M" ? "602016 - LOW_PERFORMER" : "602016 - Nonseller",
    status: computedStatus,
    existsInOtto: true,
    operationId: p.operationId ?? undefined,
    operationStatus: p.operationStatus ?? undefined,
    operationVersion: p.operationVersion ?? undefined,
    onlineMarketplaceStatus: p.onlineMarketplaceStatus ?? null,
    ottoShopUrl: p.ottoShopUrl ?? null,
    firstDetectedAt: p.firstDetectedAt ?? null,
    seenAt: p.seenAt ?? null,
    isNew: Boolean(p.isNew),
    operatorActions: p.operatorActions ?? {},
    attributes: attrs,
  };
}

export function useCatalogProducts({
  factoryId,
  source,
}: {
  factoryId?: string;
  source?: "AFTERBUY" | "OTTO_DIRECT";
}) {
  const { tr } = useLocaleText();
  const { account, ready: accountReady } = useRestartAccount();
  const [storedItems, setItems] = useState<CatalogProductItem[]>([]);
  const [loadedScope, setLoadedScope] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [serverPage, setServerPage] = useState(1);
  const [serverData, setServerData] = useState<RestartProductListResponse | null>(null);
  const [filters, setFilters] = useState<CatalogServerFilters>({ query: "", titleOver70: false, sortDir: "asc" });
  const filtersRef = useRef(filters);
  const silentRefreshRef = useRef(false);
  const lastLiveRefreshAtRef = useRef(0);
  const loadMoreControllerRef = useRef<AbortController | null>(null);
  const serverPageRef = useRef(1);
  const serverDataRef = useRef<RestartProductListResponse | null>(null);
  const loadingMoreRef = useRef(false);
  const metricsCacheRef = useRef(new Map<string, {
    refreshTrigger: number;
    metrics: NonNullable<RestartProductListResponse["metrics"]>;
  }>());

  serverPageRef.current = serverPage;
  serverDataRef.current = serverData;

  const mode = getOttoRestartMode();
  const demoTab = source === "OTTO_DIRECT" ? "direct-otto" : "afterbuy";
  const isDemo = isOttoRestartDemoMode(demoTab);
  const viewScope = `${account}|${source || ""}|${factoryId || ""}|${isDemo}`;
  const hasLoaded = loadedScope === viewScope;
  const items = hasLoaded ? storedItems : [];

  const showToast = useCallback((msg: string, durationMs = 3500) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), durationMs);
  }, []);

  // Fetch production data from backend API
  useEffect(() => {
    if (!accountReady) return;

    if (isDemo) {
      setLoading(false);
      if (source === "OTTO_DIRECT") {
        const res = catalogDemoService.getDirectOttoProducts(account, "", "", "", "");
        setItems(res.items);
      } else if (factoryId) {
        const res = catalogDemoService.getProductsByFactory(factoryId, account, "", "", "");
        setItems(res.items);
      }
      setLoadedScope(viewScope);
      return;
    }

    loadMoreControllerRef.current?.abort();
    loadMoreControllerRef.current = null;
    loadingMoreRef.current = false;
    setLoadingMore(false);

    const controller = new AbortController();
    const isSilent = silentRefreshRef.current;
    silentRefreshRef.current = false;
    const sessionKey = `${viewScope}|${JSON.stringify(filters)}`;
    const cachedSession = refreshTrigger === 0 && !isSilent ? readSessionCache(sessionKey) : null;
    const cachedMetricsEntry = catalogMetricsSessionCache.get(viewScope);
    const validCachedMetrics =
      cachedMetricsEntry && Date.now() - cachedMetricsEntry.savedAt < SESSION_CACHE_TTL_MS
        ? cachedMetricsEntry.metrics
        : metricsCacheRef.current.get(viewScope)?.refreshTrigger === refreshTrigger
          ? metricsCacheRef.current.get(viewScope)!.metrics
          : null;
    const shouldFetchMetrics = !validCachedMetrics;
    const INITIAL_PAGE_SIZE = 100;
    const STREAM_PAGE_SIZE = 500;
    const PREFETCH_CONCURRENCY = 3;

    // Instant restore from in-memory SPA session cache on tab revisit
    if (cachedSession) {
      const restoredMetrics = cachedSession.serverData.metrics ?? validCachedMetrics ?? null;
      const restoredServerData = { ...cachedSession.serverData, metrics: restoredMetrics };
      setItems(cachedSession.items);
      setServerPage(cachedSession.serverPage);
      setServerData(restoredServerData);
      setLoadedScope(viewScope);
      setLoading(false);
      setError(null);
      if (cachedSession.complete && restoredMetrics) {
        return () => {
          controller.abort();
        };
      }
    } else if (!isSilent) {
      setLoading(true);
      setError(null);
    }

    const run = async () => {
      try {
        // Kick off catalog KPI metrics in parallel so the product table renders immediately (~0.25s)
        // instead of blocking on the full-catalog LATERAL JSONB metrics aggregation.
        if (shouldFetchMetrics) {
          void restartApi
            .getProductMetrics(account, {
              source: source || undefined,
              factoryId: factoryId || undefined,
              signal: controller.signal,
            })
            .then((freshMetrics) => {
              if (controller.signal.aborted) return;
              catalogMetricsSessionCache.set(viewScope, { savedAt: Date.now(), metrics: freshMetrics });
              metricsCacheRef.current.set(viewScope, { refreshTrigger, metrics: freshMetrics });
              if (metricsCacheRef.current.size > 32) {
                const oldestScope = metricsCacheRef.current.keys().next().value;
                if (oldestScope) metricsCacheRef.current.delete(oldestScope);
              }
              startTransition(() => {
                setServerData((prev) => {
                  if (!prev) return prev;
                  const updated = { ...prev, metrics: freshMetrics };
                  const existing = readSessionCache(sessionKey);
                  if (existing) {
                    writeSessionCache(sessionKey, { ...existing, serverData: updated, savedAt: Date.now() });
                  }
                  return updated;
                });
              });
            })
            .catch(() => {
              // Keep table usable even if metrics refresh fails or is aborted.
            });
        }

        if (cachedSession?.complete) {
          return;
        }

        let baseItems: CatalogProductItem[];
        let streamTotalPages: number;
        let baseServerData: RestartProductListResponse;
        let startStreamPage = 1;

        if (cachedSession) {
          baseItems = cachedSession.items;
          baseServerData = cachedSession.serverData;
          streamTotalPages = Math.max(1, Math.ceil(cachedSession.serverData.page.total / STREAM_PAGE_SIZE));
          startStreamPage = Math.max(1, cachedSession.serverPage + 1);
          if (startStreamPage > streamTotalPages) return;
        } else {
          const first = await restartApi.listProducts(account, {
            factoryId: factoryId || undefined,
            source: source || undefined,
            page: 1,
            pageSize: INITIAL_PAGE_SIZE,
            includeMetrics: false,
            includeAttributes: false,
            ...filters,
            signal: controller.signal,
          });
          if (controller.signal.aborted) return;

          const resolvedMetrics = first.metrics ?? validCachedMetrics ?? null;
          baseItems = first.items.map(toCatalogProductItem);
          streamTotalPages = Math.max(1, Math.ceil(first.page.total / STREAM_PAGE_SIZE));
          const isComplete = first.page.total <= INITIAL_PAGE_SIZE;
          baseServerData = {
            ...first,
            page: {
              ...first.page,
              page: isComplete ? 1 : 0,
              pageSize: isComplete ? INITIAL_PAGE_SIZE : STREAM_PAGE_SIZE,
              totalPages: isComplete ? 1 : streamTotalPages,
            },
            metrics: resolvedMetrics,
          };
          setItems(baseItems);
          setServerPage(isComplete ? 1 : 0);
          setServerData(baseServerData);
          setLoadedScope(viewScope);
          if (!isSilent) setLoading(false);
          writeSessionCache(sessionKey, {
            items: baseItems,
            serverData: baseServerData,
            serverPage: isComplete ? 1 : 0,
            complete: isComplete,
            savedAt: Date.now(),
          });

          if (isComplete) return;
        }

        // Automatically stream all remaining items in 500-row chunks in the background
        // without requiring manual scrolling, while keeping already loaded items visible immediately.
        loadMoreControllerRef.current = controller;
        loadingMoreRef.current = true;
        setLoadingMore(true);
        const pageSlots: Array<CatalogProductItem[] | undefined> = new Array(streamTotalPages);
        if (cachedSession && startStreamPage > 1) {
          // Preserve already-cached prefix items before resuming at startStreamPage
          pageSlots[0] = baseItems;
          for (let i = 1; i < startStreamPage - 1; i += 1) {
            pageSlots[i] = [];
          }
        }
        let nextPageCursor = startStreamPage;
        let lastFlushedCount = baseItems.length;

        const flushContiguous = () => {
          const merged: CatalogProductItem[] = [];
          const seen = new Set<string>();
          let contiguousPages = 0;
          for (let idx = 0; idx < streamTotalPages; idx += 1) {
            const slot = pageSlots[idx];
            if (!slot) break;
            contiguousPages = idx + 1;
            for (const entry of slot) {
              if (!seen.has(entry.id)) {
                seen.add(entry.id);
                merged.push(entry);
              }
            }
          }
          const reachedEnd = contiguousPages >= streamTotalPages;
          if (merged.length > lastFlushedCount || (reachedEnd && merged.length > 0)) {
            lastFlushedCount = merged.length;
            const latestMetrics =
              catalogMetricsSessionCache.get(viewScope)?.metrics
              ?? baseServerData.metrics
              ?? validCachedMetrics
              ?? null;
            const nextServerData: RestartProductListResponse = {
              ...baseServerData,
              page: {
                ...baseServerData.page,
                page: contiguousPages,
                pageSize: STREAM_PAGE_SIZE,
                totalPages: streamTotalPages,
              },
              metrics: latestMetrics,
            };
            writeSessionCache(sessionKey, {
              items: merged,
              serverData: nextServerData,
              serverPage: contiguousPages,
              complete: reachedEnd,
              savedAt: Date.now(),
            });
            startTransition(() => {
              setItems(merged);
              setServerPage(contiguousPages);
              setServerData((prev) =>
                prev
                  ? {
                    ...prev,
                    page: nextServerData.page,
                    metrics: prev.metrics ?? latestMetrics,
                  }
                  : nextServerData,
              );
            });
          }
        };

        const worker = async () => {
          while (!controller.signal.aborted) {
            const pageNum = nextPageCursor;
            nextPageCursor += 1;
            if (pageNum > streamTotalPages) return;
            const res = await restartApi.listProducts(account, {
              factoryId: factoryId || undefined,
              source: source || undefined,
              page: pageNum,
              pageSize: STREAM_PAGE_SIZE,
              includeMetrics: false,
              includeAttributes: false,
              ...filters,
              signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            pageSlots[pageNum - 1] = res.items.map(toCatalogProductItem);
            flushContiguous();
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(PREFETCH_CONCURRENCY, Math.max(1, streamTotalPages - startStreamPage + 1)) }, () => worker()),
        );
        if (!controller.signal.aborted) {
          flushContiguous();
        }
      } catch (err: unknown) {
        if (!controller.signal.aborted && !isSilent && !loadedScope) {
          setError(err instanceof Error ? err.message : tr("Не удалось загрузить товары каталога.", "Failed to load catalog products."));
        } else if (!controller.signal.aborted && !isSilent && loading) {
          setError(err instanceof Error ? err.message : tr("Не удалось загрузить товары каталога.", "Failed to load catalog products."));
        }
      } finally {
        if (!controller.signal.aborted) {
          if (!isSilent) setLoading(false);
          if (loadMoreControllerRef.current === controller) {
            loadMoreControllerRef.current = null;
          }
          loadingMoreRef.current = false;
          setLoadingMore(false);
        }
      }
    };

    void run();

    return () => {
      controller.abort();
      loadMoreControllerRef.current?.abort();
    };
  }, [account, accountReady, factoryId, source, isDemo, refreshTrigger, filters, viewScope]);

  const loadMore = useCallback(async () => {
    if (isDemo || loading || loadingMoreRef.current) return;
    const current = serverDataRef.current;
    if (!current || current.page.page >= current.page.totalPages) return;
    const nextPage = current.page.page + 1;
    const controller = new AbortController();
    loadMoreControllerRef.current = controller;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const data = await restartApi.listProducts(account, {
        factoryId: factoryId || undefined,
        source: source || undefined,
        page: nextPage,
        pageSize: 500,
        includeMetrics: false,
        includeAttributes: false,
        ...filtersRef.current,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const mapped = data.items.map(toCatalogProductItem);
      startTransition(() => {
        setItems((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          const additions = mapped.filter((item) => !seen.has(item.id));
          return additions.length ? [...prev, ...additions] : prev;
        });
        setServerPage(nextPage);
        setServerData((prev) => ({
          ...data,
          metrics: prev?.metrics ?? data.metrics ?? metricsCacheRef.current.get(viewScope)?.metrics ?? null,
        }));
      });
    } catch {
      // keep currently loaded items intact if a background page append fails
    } finally {
      if (loadMoreControllerRef.current === controller) {
        loadMoreControllerRef.current = null;
      }
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [account, factoryId, isDemo, loading, source, viewScope]);

  const loadAll = useCallback(async () => {
    if (isDemo || loading || loadingMoreRef.current) return;
    const initial = serverDataRef.current;
    if (!initial || initial.page.page >= initial.page.totalPages) return;
    const controller = new AbortController();
    loadMoreControllerRef.current = controller;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      let nextPage = initial.page.page + 1;
      const totalPages = initial.page.totalPages;
      while (nextPage <= totalPages && !controller.signal.aborted) {
        const data = await restartApi.listProducts(account, {
          factoryId: factoryId || undefined,
          source: source || undefined,
          page: nextPage,
          pageSize: 500,
          includeMetrics: false,
          includeAttributes: false,
          ...filtersRef.current,
          signal: controller.signal,
        });
        if (controller.signal.aborted) break;
        const mapped = data.items.map(toCatalogProductItem);
        startTransition(() => {
          setItems((prev) => {
            const seen = new Set(prev.map((item) => item.id));
            const additions = mapped.filter((item) => !seen.has(item.id));
            return additions.length ? [...prev, ...additions] : prev;
          });
          setServerPage(nextPage);
          setServerData((prev) => ({
            ...data,
            metrics: prev?.metrics ?? data.metrics ?? metricsCacheRef.current.get(viewScope)?.metrics ?? null,
          }));
        });
        if (nextPage >= data.page.totalPages) break;
        nextPage += 1;
      }
    } catch {
      // keep already appended items
    } finally {
      if (loadMoreControllerRef.current === controller) {
        loadMoreControllerRef.current = null;
      }
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [account, factoryId, isDemo, loading, source, viewScope]);

  // Silently refresh catalog items & KPI counters while a background 3/12M import materializes batches
  useEffect(() => {
    if (!accountReady || isDemo) return;
    const handleImportProgress = (event: Event) => {
      if (document.visibilityState === "hidden") return;
      const detail = (event as CustomEvent<{ account?: string; runState?: string }>).detail;
      if (detail?.account && detail.account !== account) return;
      const isTerminal = detail?.runState === "SUCCEEDED" || detail?.runState === "PARTIAL" || detail?.runState === "FAILED";
      const now = Date.now();
      if (!isTerminal && now - lastLiveRefreshAtRef.current < 10_000) return;
      lastLiveRefreshAtRef.current = now;
      clearSessionCacheForScope(viewScope);
      silentRefreshRef.current = true;
      setRefreshTrigger((n) => n + 1);
    };
    window.addEventListener("ottorestart:import-progress", handleImportProgress);
    return () => window.removeEventListener("ottorestart:import-progress", handleImportProgress);
  }, [account, accountReady, isDemo, viewScope]);

  // Keep in-memory session cache synchronized when local edits update items in place
  useEffect(() => {
    if (isDemo || !hasLoaded || !serverData || loadingMore) return;
    const sessionKey = `${viewScope}|${JSON.stringify(filters)}`;
    const existing = readSessionCache(sessionKey);
    if (!existing) return;
    writeSessionCache(sessionKey, {
      ...existing,
      items: storedItems,
      serverData,
      serverPage,
    });
  }, [isDemo, hasLoaded, storedItems, serverData, serverPage, loadingMore, viewScope, filters]);

  const updateServerFilters = useCallback((next: CatalogServerFilters) => {
    if (JSON.stringify(filtersRef.current) === JSON.stringify(next)) return;
    filtersRef.current = next;
    setServerPage(1);
    setFilters(next);
  }, []);

  useEffect(() => {
    setServerPage(1);
    const initial: CatalogServerFilters = { query: "", titleOver70: false, sortDir: "asc" };
    filtersRef.current = initial;
    setFilters(initial);
  }, [account, factoryId, source, isDemo]);

  // Compute metrics
  const metrics: FactoryProductsMetrics = useMemo(() => {
    if (!isDemo && serverData?.metrics && hasLoaded) {
      const m = serverData.metrics;
      return {
        total: m.total, ready: m.statusCounts.READY || 0, count3m: m.count3m, count12m: m.count12m,
        needsAi: m.over70Count || 0,
        errors: m.statusCounts.ERROR || 0,
        published: m.statusCounts.PUBLISHED || 0, noCategory: 0, publishedOrExists: m.total,
        newCount: m.newCount || 0,
      };
    }
    return {
      total: items.length,
      ready: items.filter((i) => i.status === "READY").length,
      count3m: items.filter((i) => i.period === "3M").length,
      count12m: items.filter((i) => i.period === "12M").length,
      needsAi: items.filter((i) => titleCodePointLength(i.title || "") > 70).length,
      errors: items.filter((i) => i.status === "ERROR").length,
      published: items.filter((i) => i.status === "PUBLISHED").length,
      noCategory: items.filter((i) => !i.category).length,
      publishedOrExists: items.length,
      newCount: items.filter((i) => i.isNew).length,
    };
  }, [items, isDemo, serverData, hasLoaded]);

  // Actions
  const handleAssignEans = useCallback(
    async (selectedIds: string[]) => {
      if (!isDemo) {
        showToast(tr("Назначение EAN из каталога отключено. Используйте отдельный импорт EAN и проверенный workflow операции.", "EAN assignment from the catalog is disabled. Use dedicated EAN import and verified operation workflow."));
        return;
      }
      if (isDemo) {
        const result = catalogDemoService.assignDemoEans(account, selectedIds);
        setRefreshTrigger((n) => n + 1);
        showToast(result.assignedCount ? tr(`DEMO: коды назначены для ${result.assignedCount} карточек`, `DEMO: codes assigned for ${result.assignedCount} listings`) : tr("Уже назначены", "Already assigned"));
        return;
      }
      try {
        const res = await restartApi.assignProductEans(account, selectedIds);
        setRefreshTrigger((n) => n + 1);
        showToast(tr(`Назначен новый EAN и применена формула цены (-10€ JV / -20€ XL, затем ,99) для ${res.assignedCount} товаров.`, `New EAN assigned and pricing rule applied (-10€ JV / -20€ XL, then .99) for ${res.assignedCount} products.`));
      } catch (err: unknown) {
        showToast(tr(`Ошибка назначения EAN: ${err instanceof Error ? err.message : String(err)}`, `EAN assignment error: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
    [account, isDemo, showToast, tr]
  );

  const handleApplyAiTitles = useCallback(
    async (selectedIds?: string[]) => {
      if (!isDemo) {
        showToast(tr("Генерация названий в каталоге отключена: AI endpoint для этой операции не подключён.", "Title generation from the catalog is disabled: AI endpoint for this action is not connected."));
        return;
      }
      const targetIds = selectedIds && selectedIds.length > 0 ? selectedIds : items.map((p) => p.id);
      if (isDemo) {
        const count = catalogDemoService.applyAiTitles(targetIds);
        setRefreshTrigger((n) => n + 1);
        showToast(tr(`DEMO: оптимизированы названия для ${count} товаров.`, `DEMO: optimized titles for ${count} products.`));
        return;
      }
      try {
        const res = await restartApi.generateProductTitles(account, targetIds);
        setRefreshTrigger((n) => n + 1);
        showToast(tr(`ИИ-названия (≤70 симв.) сгенерированы для ${res.generatedCount} товаров.`, `AI titles (≤70 chars) generated for ${res.generatedCount} products.`));
      } catch (err: unknown) {
        showToast(tr(`Ошибка генерации названий: ${err instanceof Error ? err.message : String(err)}`, `Title generation error: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
    [account, isDemo, items, showToast, tr]
  );

  const saveInlineProductEdit = useCallback(
    async (
      id: string,
      patch: { title?: string; category?: string; priceCents?: number },
    ) => {
      const currentRow = items.find((item) => item.id === id);
      const { edit } = await restartApi.getProductEdit(id, account);
      let baseTitle = edit?.title ?? currentRow?.title ?? "";
      let baseCategory = edit?.category ?? currentRow?.category ?? "";
      let baseAttributes: Record<string, string> = edit?.attributes ? { ...edit.attributes } : {};
      const expectedVersion = edit?.version ?? 0;

      if (!edit) {
        const cleanAttributes = (raw?: Record<string, string | undefined>): Record<string, string> => {
          const out: Record<string, string> = {};
          if (!raw) return out;
          for (const [k, v] of Object.entries(raw)) {
            if (typeof v === "string" && v.trim()) out[k] = v;
          }
          return out;
        };
        try {
          const fullProduct = await restartApi.getProduct(id, account);
          const hydrated = toCatalogProductItem(fullProduct);
          baseTitle = hydrated.title || baseTitle;
          baseCategory = hydrated.category || baseCategory;
          baseAttributes = cleanAttributes(hydrated.attributes);
        } catch {
          baseAttributes = cleanAttributes(currentRow?.attributes);
        }
      }

      const nextTitle = (patch.title ?? baseTitle).trim();
      const nextCategory = (patch.category ?? baseCategory).trim();
      const idempotencyKey = `inline-edit-${id.slice(0, 12)}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const { edit: saved } = await restartApi.saveProductEdit(
        id,
        account,
        {
          title: nextTitle,
          category: nextCategory,
          attributes: baseAttributes,
          expectedVersion,
          ...(patch.priceCents !== undefined ? { priceCents: patch.priceCents } : {}),
        },
        idempotencyKey,
      );

      setItems((prev) =>
        prev.map((item) => {
          if (item.id !== id) return item;
          const updatedTitle = saved.title || nextTitle;
          const updatedCategory = saved.category ?? nextCategory;
          const updatedPriceCents =
            typeof saved.priceCents === "number" && saved.priceCents > 0
              ? saved.priceCents
              : patch.priceCents ?? item.oldStandardPriceCents;
          const titleChangedFromSource =
            updatedTitle.trim() !== (item.sourceTitle ?? "").trim();
          return {
            ...item,
            title: updatedTitle,
            draftTitle: updatedTitle,
            titleOrigin: titleChangedFromSource ? "DRAFT" : item.titleOrigin,
            category: updatedCategory,
            oldStandardPriceCents: updatedPriceCents,
            sourcePriceAvailable:
              updatedPriceCents > 0 ? true : item.sourcePriceAvailable,
          };
        }),
      );
      return saved;
    },
    [account, items]
  );

  const handleTitleSave = useCallback(
    async (id: string, newTitle: string) => {
      if (isDemo) {
        catalogDemoService.updateProductTitle(id, newTitle);
        setRefreshTrigger((n) => n + 1);
        showToast(tr(`DEMO: название изменено (${newTitle.length}/70 симв.).`, `DEMO: title updated (${newTitle.length}/70 chars).`));
        return;
      }
      try {
        await saveInlineProductEdit(id, { title: newTitle });
        showToast(tr(`Название сохранено (${newTitle.length}/70 симв.).`, `Title saved (${newTitle.length}/70 chars).`));
      } catch (err: unknown) {
        showToast(tr(`Ошибка сохранения названия: ${err instanceof Error ? err.message : String(err)}`, `Error saving title: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
    [isDemo, saveInlineProductEdit, showToast, tr]
  );

  const handlePriceSave = useCallback(
    async (id: string, newPriceCents: number) => {
      if (isDemo) {
        catalogDemoService.updateProductPrice(id, newPriceCents);
        setRefreshTrigger((n) => n + 1);
        showToast(tr(`DEMO: цена изменена: ${formatPriceEur(newPriceCents)}.`, `DEMO: price updated: ${formatPriceEur(newPriceCents)}.`));
        return;
      }
      try {
        await saveInlineProductEdit(id, { priceCents: newPriceCents });
        showToast(tr(`Цена сохранена: ${formatPriceEur(newPriceCents)}.`, `Price saved: ${formatPriceEur(newPriceCents)}.`));
      } catch (err: unknown) {
        showToast(tr(`Ошибка сохранения цены: ${err instanceof Error ? err.message : String(err)}`, `Error saving price: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
    [isDemo, saveInlineProductEdit, showToast, tr]
  );

  const handleCategorySave = useCallback(
    async (id: string, newCat: string) => {
      if (isDemo) {
        catalogDemoService.updateProductCategory(id, newCat);
        setRefreshTrigger((n) => n + 1);
        showToast(tr(`DEMO: категория изменена: ${newCat}.`, `DEMO: category updated: ${newCat}.`));
        return;
      }
      try {
        await saveInlineProductEdit(id, { category: newCat });
        showToast(tr(`Категория сохранена: ${newCat}.`, `Category saved: ${newCat}.`));
      } catch (err: unknown) {
        showToast(tr(`Ошибка сохранения категории: ${err instanceof Error ? err.message : String(err)}`, `Error saving category: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
    [isDemo, saveInlineProductEdit, showToast, tr]
  );

  const handleDrawerSave = useCallback(
    async (updated: CatalogProductItem) => {
      if (!isDemo) {
        showToast(tr("Сохранение карточки через legacy API закрыто. Откройте production workflow операции.", "Saving via legacy API is disabled. Use production operation workflow."));
        return;
      }
      if (isDemo) {
        catalogDemoService.updateProduct(updated);
        setRefreshTrigger((n) => n + 1);
        showToast(tr("DEMO: изменения сохранены.", "DEMO: changes saved."));
        return;
      }
      try {
        await restartApi.updateProduct(updated.id, account, {
          title: updated.title,
          priceCents: updated.oldStandardPriceCents,
          category: updated.category,
          attributes: updated.attributes,
        });
        setRefreshTrigger((n) => n + 1);
        showToast(tr(`Карточка ${updated.sku || updated.ean} успешно обновлена.`, `Listing ${updated.sku || updated.ean} updated.`));
      } catch (err: unknown) {
        showToast(tr(`Ошибка сохранения: ${err instanceof Error ? err.message : String(err)}`, `Save error: ${err instanceof Error ? err.message : String(err)}`));
      }
    },
    [account, isDemo, showToast, tr]
  );

  const refreshProductsById = useCallback(
    async (productIds: string[]) => {
      if (isDemo || !productIds.length) return;
      const uniqueIds = [...new Set(productIds.filter(Boolean))];
      if (!uniqueIds.length) return;
      const updatedMap = new Map<string, CatalogProductItem>();
      let cursor = 0;
      const worker = async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= uniqueIds.length) return;
          const id = uniqueIds[idx];
          try {
            const fresh = await restartApi.getProduct(id, account);
            updatedMap.set(id, toCatalogProductItem(fresh));
          } catch {
            // Keep existing item if single refresh fails
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, uniqueIds.length) }, () => worker()));
      if (!updatedMap.size) return;
      setItems((prev) => prev.map((item) => updatedMap.get(item.id) ?? item));
    },
    [account, isDemo],
  );

  const handleSyncFromOtto = useCallback(
    async (selectedIds: string[], onProgress?: (current: number, total: number) => void) => {
      if (loading || error) {
        const msg = tr("Обновите страницу товаров перед синхронизацией.", "Refresh the product list before syncing.");
        showToast(msg);
        return { succeededIds: [], failures: [msg] };
      }
      const targetIds = [...new Set(selectedIds)].filter((id) => id && items.some((item) => item.id === id));
      if (targetIds.length === 0) {
        const msg = tr("Выберите товары для синхронизации.", "Select products to sync.");
        showToast(msg);
        return { succeededIds: [], failures: [msg] };
      }

      if (isDemo) {
        const count = catalogDemoService.syncFromOtto(targetIds);
        targetIds.forEach((_, index) => onProgress?.(index + 1, targetIds.length));
        setRefreshTrigger((n) => n + 1);
        showToast(tr(`DEMO: синхронизированы ${count} выбранных товаров.`, `DEMO: synced ${count} selected products.`), 8000);
        return { succeededIds: count ? targetIds : [], failures: count ? [] : [tr("Не удалось синхронизировать выбранные товары.", "Failed to sync selected products.")] };
      }

      let cursor = 0;
      let completed = 0;
      let succeeded = 0;
      const succeededIds: string[] = [];
      const failures: string[] = [];
      const warnings: string[] = [];
      const worker = async () => {
        while (true) {
          const index = cursor++;
          if (index >= targetIds.length) return;
          const id = targetIds[index];
          const item = items.find((candidate) => candidate.id === id);
          try {
            if (!item) throw new Error(tr("Товар больше не находится в текущем каталоге.", "Product is no longer in the current catalog."));
            const idempotencyKey = typeof crypto !== "undefined" && "randomUUID" in crypto
              ? crypto.randomUUID()
              : `sync-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 10)}`;
            const syncResult = await restartApi.syncProduct(id, account, idempotencyKey, item.operationVersion);
            succeeded += 1;
            succeededIds.push(id);
            if (syncResult.targetPriceStatus === "PRICE_REVIEW_REQUIRED") {
              const reason = syncResult.priceReviewReason === "AFTERCOOL_START_PRICE_UNVERIFIED"
                ? tr("не подтверждён Aftercool Startpreis", "Aftercool Startpreis unconfirmed")
                : syncResult.priceReviewReason === "AFTERCOOL_IDENTITY_UNRESOLVED" || syncResult.priceReviewReason === "AFTERCOOL_IDENTITY_UNVERIFIED"
                  ? tr("не подтверждена карточка Aftercool", "Aftercool listing unconfirmed")
                  : tr("не хватает подтверждённых источников для расчёта", "missing confirmed price sources");
              warnings.push(
                tr(
                  `${item.title || item.sku || id}: данные OTTO сохранены, цена Restart ожидает проверки (${reason}).`,
                  `${item.title || item.sku || id}: OTTO data saved, Restart price awaiting review (${reason}).`,
                ),
              );
            }
          } catch (error: unknown) {
            const reason = error instanceof Error ? error.message : String(error);
            failures.push(`${item?.title || item?.sku || id}: ${reason}`);
          } finally {
            completed += 1;
            onProgress?.(completed, targetIds.length);
          }
        }
      };

      await Promise.all(Array.from({ length: Math.min(2, targetIds.length) }, () => worker()));
      if (succeededIds.length > 0 && succeededIds.length <= 25) {
        await refreshProductsById(succeededIds);
      } else if (succeededIds.length > 0) {
        clearSessionCacheForScope(viewScope);
        setRefreshTrigger((n) => n + 1);
      }
      const summary = tr(`Синхронизация завершена: успешно ${succeeded} из ${targetIds.length}.`, `Sync completed: ${succeeded} of ${targetIds.length} succeeded.`);
      const details = [
        failures.length ? `${tr("Ошибки:", "Errors:")} ${failures.join("; ")}` : "",
        warnings.length ? `${tr("Проверка цены:", "Price review:")} ${warnings.join("; ")}` : "",
      ].filter(Boolean).join(" ");
      showToast(details ? `${summary} ${details}` : summary, 12000);
      return { succeededIds, failures, warnings };
    },
    [account, isDemo, items, showToast, loading, error, viewScope, refreshProductsById, tr]
  );

  const onRefresh = useCallback(() => {
    clearSessionCacheForScope(viewScope);
    setServerPage(1);
    setRefreshTrigger((n) => n + 1);
  }, [viewScope]);

  const handleMarkNewSeen = useCallback(
    async (candidateIds?: string[]) => {
      if (isDemo) return;
      const key = `mark-seen:${account}:${factoryId || source || "all"}:${Date.now()}`;
      try {
        const res = await restartApi.markProductsSeen(
          account,
          candidateIds && candidateIds.length > 0
            ? { candidateIds }
            : { factoryId: factoryId || undefined, source: source || undefined },
          key,
        );
        const markedSet = candidateIds && candidateIds.length > 0 ? new Set(candidateIds) : null;
        setItems((prev) =>
          prev.map((item) =>
            !markedSet || markedSet.has(item.id)
              ? { ...item, isNew: false, seenAt: new Date().toISOString() }
              : item,
          ),
        );
        metricsCacheRef.current.delete(viewScope);
        clearSessionCacheForScope(viewScope);
        setServerData((prev) =>
          prev && prev.metrics
            ? {
                ...prev,
                metrics: {
                  ...prev.metrics,
                  newCount: markedSet ? Math.max(0, (prev.metrics.newCount || 0) - res.updatedCount) : 0,
                },
              }
            : prev,
        );
        showToast(
          tr(
            `Отмечено просмотренными: ${res.updatedCount}`,
            `Marked as seen: ${res.updatedCount}`,
          ),
        );
      } catch (err: unknown) {
        showToast(
          err instanceof Error
            ? err.message
            : tr("Не удалось отметить товары просмотренными.", "Failed to mark products as seen."),
        );
      }
    },
    [account, factoryId, isDemo, showToast, source, tr, viewScope],
  );

  const hasMore = Boolean(!isDemo && serverData && serverData.page.page < serverData.page.totalPages);

  return {
    account,
    mode,
    isDemo,
    hasLoaded,
    items,
    metrics,
    loading,
    loadingMore,
    hasMore,
    error,
    toastMessage,
    showToast,
    serverPage,
    serverData,
    setServerPage,
    loadMore,
    loadAll,
    updateServerFilters,
    onRefresh,
    refreshProductsById,
    handleAssignEans,
    handleApplyAiTitles,
    handleTitleSave,
    handlePriceSave,
    handleCategorySave,
    handleDrawerSave,
    handleSyncFromOtto,
    handleMarkNewSeen,
  };
}
