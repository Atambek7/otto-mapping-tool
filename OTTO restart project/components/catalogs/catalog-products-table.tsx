"use client";

import { useMemo, useState, useTransition, useCallback, useEffect, useRef } from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Layers,
  Search,
  SlidersHorizontal,
  Sparkles,
  Tag,
  X,
  Zap,
} from "lucide-react";
import { useRestartAccount } from "@/features/state/restart-account";
import { RestartApiClient } from "@/features/api/client";
import { useLocaleText, useTranslation } from "@/features/i18n";
import {
  calculateRestartPriceCents,
  formatPriceEur,
  getProductComputedStatus,
} from "@/features/catalogs/service";
import type {
  CatalogProductItem,
  FactoryProductsMetrics,
  CatalogServerFilters,
  CatalogSyncResult,
} from "@/features/catalogs/types";
import { titleCodePointLength } from "@/features/catalogs/title-policy";
import { ProductSelectionBar } from "./product-selection-bar";
import { ProductionBulkActions } from "./production-bulk-actions";
import type { CatalogBulkAction } from "@/features/catalogs/bulk-actions";
import { ProductDrawer } from "./product-drawer";
import {
  ImageHoverPreview,
  type HoverImagePreviewState,
} from "./image-hover-preview";
import {
  InlineTitleCell,
  InlinePriceCell,
  InlineCategoryCell,
} from "./inline-cells";
import { ActiveDripFeedBanner } from "./active-drip-feed-banner";
import { DripFeedButton } from "./drip-feed-button";
import { DripQueueModal } from "./drip-queue-modal";
import { DripScheduleModal, isDripCandidate } from "./drip-schedule-modal";
import { useDragSelect } from "@/features/catalogs/use-drag-select";
import {
  extractLegacyLocalActions,
  mergeOperatorActionMap,
  useRealtimeProductActions,
  type OperatorActionKey,
} from "@/features/catalogs/use-realtime-product-actions";

export type StatusFilterType =
  | ""
  | "READY"
  | "3M"
  | "12M"
  | "ERROR"
  | "NO_ATTRIBUTES"
  | "NO_CATEGORY"
  | "PUBLISHED";

interface CatalogProductsTableProps {
  demoMode?: boolean;
  sourceType: "AFTERBUY" | "DIRECT_OTTO";
  factoryId?: string;
  factoryName?: string;
  items: CatalogProductItem[];
  metrics: FactoryProductsMetrics;
  onRefresh: () => void;
  onTitleSave: (id: string, newTitle: string) => void;
  onPriceSave: (id: string, newOldPriceCents: number) => void;
  onCategorySave: (id: string, newCategory: string) => void;
  onDrawerSave: (updated: CatalogProductItem) => void;
  onAssignDemoEan?: (selectedIds: string[]) => void;
  onApplyAiTitles: (selectedIds?: string[]) => void;
  onApplyAiAttributes: (selectedIds?: string[]) => void;
  onApplyAiCategories: (selectedIds?: string[]) => void;
  onSyncFromOtto: (
    selectedIds: string[],
    reportProgress: (current: number, total: number) => void,
  ) => Promise<CatalogSyncResult>;
  onFetchPortalMedia?: (selectedIds?: string[]) => void;
  portalMediaBusy?: boolean;
  onMarkNewSeen?: (candidateIds?: string[]) => Promise<void> | void;
  showToast: (msg: string) => void;
  serverPage?: { page: number; totalPages: number; total: number; over70Count: number; categories: string[] };
  serverLoading?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  onLoadAll?: () => void;
  onServerFiltersChange?: (filters: CatalogServerFilters) => void;
  onServerPageChange?: (page: number) => void;
}

export function CatalogProductsTable({
  demoMode = false,
  sourceType,
  factoryId,
  factoryName,
  items,
  metrics,
  onRefresh,
  onTitleSave,
  onPriceSave,
  onCategorySave,
  onDrawerSave,
  onAssignDemoEan,
  onApplyAiTitles,
  onApplyAiAttributes,
  onApplyAiCategories,
  onSyncFromOtto,
  onFetchPortalMedia,
  portalMediaBusy = false,
  onMarkNewSeen,
  showToast,
  serverPage,
  serverLoading = false,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  onLoadAll,
  onServerFiltersChange,
  onServerPageChange,
}: CatalogProductsTableProps) {
  const { t } = useTranslation();
  const { tr } = useLocaleText();
  const { account } = useRestartAccount();
  const [, startTransition] = useTransition();
  const apiClient = useMemo(() => new RestartApiClient(), []);
  const handleSearchCategories = useCallback(
    async (query: string, signal: AbortSignal): Promise<string[]> => {
      const results = await apiClient.searchCategories(account, query, signal);
      return results.map((item) => item.name).filter(Boolean);
    },
    [account, apiClient]
  );

  // Filter & Search states
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilterType>("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [onlyOver70, setOnlyOver70] = useState(false);
  const [newOnly, setNewOnly] = useState(false);
  const [markingSeen, setMarkingSeen] = useState(false);
  const pubStorageKey = `ottorestart:pub-filter:${account}:${factoryId || sourceType}`;
  const [publicationFilter, setPublicationFilter] = useState<"hide" | "all" | "only">(() => {
    if (typeof window === "undefined") return "hide";
    const saved = window.localStorage.getItem(pubStorageKey);
    return saved === "all" || saved === "only" || saved === "hide" ? saved : "hide";
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    const saved = window.localStorage.getItem(pubStorageKey);
    setPublicationFilter(saved === "all" || saved === "only" || saved === "hide" ? saved : "hide");
    setNewOnly(false);
  }, [pubStorageKey]);

  const updatePublicationFilter = useCallback(
    (next: "hide" | "all" | "only") => {
      setPublicationFilter(next);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(pubStorageKey, next);
        } catch {
          // ignore storage quota failures
        }
      }
      if (next !== "only" && statusFilter === "PUBLISHED") {
        setStatusFilter("");
      }
    },
    [pubStorageKey, statusFilter],
  );

  // Sorting state
  const [sort, setSort] = useState<{
    col: "name" | "ean" | "price" | "category" | "status" | null;
    dir: "asc" | "desc";
  }>({ col: null, dir: "asc" });

  useEffect(() => {
    if (demoMode || !onServerFiltersChange) return;
    const effectivePub: "hide" | "all" | "only" =
      statusFilter === "PUBLISHED" ? "only" : publicationFilter;
    const timer = setTimeout(() => onServerFiltersChange({
      query: search.trim(),
      period: statusFilter === "3M" || statusFilter === "12M" ? statusFilter : undefined,
      status: statusFilter && statusFilter !== "3M" && statusFilter !== "12M" ? statusFilter : undefined,
      category: categoryFilter === "Без категории" ? "__EMPTY__" : categoryFilter || undefined,
      titleOver70: onlyOver70,
      newOnly,
      publication: effectivePub,
      pinNew: true,
      sortBy: sort.col || undefined,
      sortDir: sort.dir,
    }), 150);
    return () => clearTimeout(timer);
  }, [demoMode, onServerFiltersChange, search, statusFilter, categoryFilter, onlyOver70, newOnly, publicationFilter, sort]);

  // Selection & UI states
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectedSnapshots = useRef(new Map<string, CatalogProductItem>());
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const itemsById = useMemo(() => {
    const map = new Map<string, CatalogProductItem>();
    for (const item of items) map.set(item.id, item);
    return map;
  }, [items]);
  const selectedProducts = useMemo(() => {
    const result: CatalogProductItem[] = [];
    for (const id of selectedIds) {
      const fresh = itemsById.get(id);
      if (fresh) {
        selectedSnapshots.current.set(id, fresh);
        result.push(fresh);
      } else {
        const cached = selectedSnapshots.current.get(id);
        if (cached) result.push(cached);
      }
    }
    return result;
  }, [selectedIds, itemsById]);
  const [bulkAction, setBulkAction] = useState<CatalogBulkAction | null>(null);
  useEffect(() => { setSelectedIds([]); selectedSnapshots.current.clear(); }, [account, factoryId, sourceType, search, statusFilter, categoryFilter, onlyOver70, newOnly, publicationFilter, sort]);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (demoMode || !hasMore || loadingMore || serverLoading || !onLoadMore) return;
    const node = loadMoreSentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onLoadMore();
        }
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [demoMode, hasMore, loadingMore, serverLoading, onLoadMore, items.length]);
  const [copiedEan, setCopiedEan] = useState<string | null>(null);
  const [selectedProductForDrawer, setSelectedProductForDrawer] =
    useState<CatalogProductItem | null>(null);
  useEffect(() => {
    setSelectedProductForDrawer((current) => {
      if (!current) return null;
      const refreshed = itemsById.get(current.id);
      if (!refreshed) return current;
      const changed =
        refreshed.imageUrl !== current.imageUrl ||
        refreshed.title !== current.title ||
        refreshed.category !== current.category ||
        refreshed.newEan !== current.newEan ||
        refreshed.operationVersion !== current.operationVersion ||
        refreshed.ottoShopUrl !== current.ottoShopUrl;
      return changed ? refreshed : current;
    });
  }, [itemsById]);
  const [imgPreview, setImgPreview] = useState<HoverImagePreviewState | null>(
    null
  );
  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [queueRequestId, setQueueRequestId] = useState<string | undefined>();
  const [queueRequestAccount, setQueueRequestAccount] = useState<"JV" | "XL" | undefined>();
  const [queueBatchId, setQueueBatchId] = useState<string | undefined>();
  const [queueBatchAccount, setQueueBatchAccount] = useState<"JV" | "XL" | undefined>();
  const [bannerRefreshTick, setBannerRefreshTick] = useState(0);
  const [isDripScheduleOpen, setIsDripScheduleOpen] = useState(false);
  const [dripSelection, setDripSelection] = useState<CatalogProductItem[] | null>(null);
  const clickedStorageKey = `ottorestart:clicked-actions:${account}:${factoryId || sourceType}`;
  const [clickedActionsByProduct, setClickedActionsByProduct] = useState<
    Record<string, Record<string, { at?: string; by?: string } | boolean>>
  >({});

  useEffect(() => {
    if (!demoMode) {
      setClickedActionsByProduct({});
      return;
    }
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(clickedStorageKey);
      if (!raw) {
        setClickedActionsByProduct({});
        return;
      }
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        setClickedActionsByProduct(parsed as Record<string, Record<string, boolean>>);
      } else {
        setClickedActionsByProduct({});
      }
    } catch {
      setClickedActionsByProduct({});
    }
  }, [clickedStorageKey, demoMode, account]);

  useEffect(() => {
    if (demoMode || !items.length) return;
    setClickedActionsByProduct((prev) => {
      let next = prev;
      for (const item of items) {
        const actions = item.operatorActions;
        if (!actions) continue;
        const keys = Object.keys(actions);
        if (!keys.length) continue;
        const existing = next[item.id];
        let itemChanged = false;
        const mergedEntry = { ...(existing || {}) };
        for (const key of keys) {
          if (!mergedEntry[key]) {
            mergedEntry[key] = actions[key] || true;
            itemChanged = true;
          }
        }
        if (itemChanged) {
          if (next === prev) next = { ...prev };
          next[item.id] = mergedEntry;
        }
      }
      return next;
    });
  }, [demoMode, items]);

  useEffect(() => {
    if (demoMode || typeof window === "undefined") return;
    const migratedKey = `${clickedStorageKey}:migrated-v1`;
    let raw: string | null = null;
    try {
      if (window.localStorage.getItem(migratedKey) === "1") return;
      raw = window.localStorage.getItem(clickedStorageKey);
    } catch {
      return;
    }
    const grouped = extractLegacyLocalActions(raw);
    const entries = Object.entries(grouped) as Array<[OperatorActionKey, string[]]>;
    if (!entries.length) {
      try {
        window.localStorage.setItem(migratedKey, "1");
      } catch {
        // ignore storage errors
      }
      return;
    }
    let cancelled = false;
    void (async () => {
      let allSucceeded = true;
      for (const [actionKey, ids] of entries) {
        if (cancelled) return;
        for (let offset = 0; offset < ids.length; offset += 5000) {
          if (cancelled) return;
          const chunk = ids.slice(offset, offset + 5000);
          setClickedActionsByProduct((prev) =>
            mergeOperatorActionMap(
              prev as Record<string, Record<string, { at?: string; by?: string }>>,
              chunk,
              actionKey,
              {},
            ),
          );
          try {
            const key = `migrate-local:${account}:${actionKey}:${offset}:${chunk.length}`;
            await apiClient.markProductsAction(account, actionKey, chunk, key);
          } catch {
            allSucceeded = false;
          }
        }
      }
      if (!cancelled && allSucceeded) {
        try {
          window.localStorage.setItem(migratedKey, "1");
        } catch {
          // ignore storage errors
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [demoMode, account, clickedStorageKey, apiClient]);

  useRealtimeProductActions({
    account,
    enabled: !demoMode,
    onActionMarked: useCallback((event) => {
      setClickedActionsByProduct((prev) =>
        mergeOperatorActionMap(
          prev as Record<string, Record<string, { at?: string; by?: string }>>,
          event.candidateIds,
          event.action,
          { at: event.at, by: event.by },
        ),
      );
    }, []),
  });

  const markServerAction = useCallback(
    (
      actionKey:
        | "sync"
        | "defaults"
        | "ai-attributes"
        | "ai-title"
        | "assign-ean"
        | "ai-category"
        | "drip"
        | "portal-media",
      candidateIds: string[],
    ) => {
      if (demoMode) return;
      const uniqueIds = Array.from(new Set(candidateIds.filter(Boolean)));
      if (!uniqueIds.length) return;
      const nowIso = new Date().toISOString();
      setClickedActionsByProduct((prev) =>
        mergeOperatorActionMap(
          prev as Record<string, Record<string, { at?: string; by?: string }>>,
          uniqueIds,
          actionKey,
          { at: nowIso },
        ),
      );
      const idempotencyKey = `mark-action:${account}:${actionKey}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
      void apiClient
        .markProductsAction(account, actionKey, uniqueIds, idempotencyKey)
        .catch(() => {
          // Best-effort shared checkmark persistence; never interrupt primary action.
        });
    },
    [account, apiClient, demoMode],
  );

  const selectionClickedActions = useMemo(() => {
    if (selectedIds.length === 0) return {};
    const actionKeys = new Set<string>();
    for (const id of selectedIds) {
      const entry = clickedActionsByProduct[id];
      if (!entry) continue;
      for (const key of Object.keys(entry)) {
        if (entry[key]) actionKeys.add(key);
      }
    }
    const result: Record<string, boolean> = {};
    for (const key of actionKeys) {
      if (selectedIds.every((id) => Boolean(clickedActionsByProduct[id]?.[key]))) {
        result[key] = true;
      }
    }
    return result;
  }, [selectedIds, clickedActionsByProduct]);

  function handleSelectionActionClick(actionKey: string) {
    if (!demoMode || selectedIds.length === 0) return;
    setClickedActionsByProduct((prev) => {
      const next = { ...prev };
      for (const id of selectedIds) {
        next[id] = { ...(next[id] || {}), [actionKey]: true };
      }
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(clickedStorageKey, JSON.stringify(next));
        } catch {
          // ignore storage quota errors
        }
      }
      return next;
    });
  }

  // Windowed row virtualization so 5,000+ loaded rows stay at 60 FPS with ~50 DOM rows
  const VIRTUAL_THRESHOLD = 80;
  const VIRTUAL_ROW_HEIGHT = 79;
  const OVERSCAN_TOP = 15;
  const OVERSCAN_BOTTOM = 20;
  const tableBodyRef = useRef<HTMLTableSectionElement | null>(null);
  const [virtualRange, setVirtualRange] = useState<{ start: number; end: number }>({
    start: 0,
    end: 80,
  });

  // Unique categories list for combobox filter
  const categoryOptions = useMemo(() => {
    if (!demoMode) return serverPage?.categories || [];
    const set = new Set<string>();
    items.forEach((p) => {
      if (p.category && p.category !== "Без категории") {
        set.add(p.category);
      }
    });
    return Array.from(set).sort();
  }, [items, demoMode, serverPage?.categories]);

  // Count items with title > 70
  const over70Count = useMemo(() => {
    return demoMode ? items.filter((p) => titleCodePointLength(p.title) > 70).length : serverPage?.over70Count || 0;
  }, [items, demoMode, serverPage?.over70Count]);

  const displayedStatus = useCallback((item: CatalogProductItem): "READY" | "3M" | "12M" | "ERROR" | "NO_ATTRIBUTES" | "NO_CATEGORY" | "PUBLISHED" | "UNKNOWN" => {
    if (demoMode) return getProductComputedStatus(item);
    if (["READY", "ERROR", "NO_ATTRIBUTES", "NO_CATEGORY", "PUBLISHED"].includes(item.status)) return item.status as "READY" | "ERROR" | "NO_ATTRIBUTES" | "NO_CATEGORY" | "PUBLISHED";
    return "UNKNOWN";
  }, [demoMode]);

  // Filter & Sort pipeline
  const filteredItems = useMemo(() => {
    if (!demoMode) return items;
    return items.filter((product) => {
      // 1. Search text (name or EAN)
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const matchesName = product.title.toLowerCase().includes(q);
        const matchesEan = product.ean.toLowerCase().includes(q);
        if (!matchesName && !matchesEan) return false;
      }

      // 2. >70 filter & newOnly & publication filter
      if (onlyOver70 && titleCodePointLength(product.title) <= 70) {
        return false;
      }
      if (newOnly && !product.isNew) {
        return false;
      }
      const computedForPub = displayedStatus(product);
      const effectivePub = statusFilter === "PUBLISHED" ? "only" : publicationFilter;
      if (effectivePub === "hide" && computedForPub === "PUBLISHED") {
        return false;
      }
      if (effectivePub === "only" && computedForPub !== "PUBLISHED") {
        return false;
      }

      // 3. Category filter
      if (categoryFilter) {
        if (categoryFilter === "Без категории") {
          if (product.category && product.category !== "Без категории")
            return false;
        } else if (product.category !== categoryFilter) {
          return false;
        }
      }

      // 4. Status filter (the 5 target statuses)
      if (statusFilter) {
        const computed = displayedStatus(product);
        if (statusFilter === "3M" && product.period !== "3M") return false;
        if (statusFilter === "12M" && product.period !== "12M") return false;
        if (statusFilter === "READY" && computed !== "READY") return false;
        if (statusFilter === "ERROR" && computed !== "ERROR") return false;
        if (statusFilter === "NO_ATTRIBUTES" && computed !== "NO_ATTRIBUTES") return false;
        if (statusFilter === "NO_CATEGORY" && computed !== "NO_CATEGORY") return false;
        if (statusFilter === "PUBLISHED" && computed !== "PUBLISHED")
          return false;
      }

      return true;
    });
  }, [items, demoMode, displayedStatus, search, onlyOver70, newOnly, publicationFilter, categoryFilter, statusFilter]);

  const sortedItems = useMemo(() => {
    if (!demoMode) return filteredItems;
    if (!sort.col) return filteredItems;

    return [...filteredItems].sort((a, b) => {
      let comp = 0;
      if (sort.col === "name") {
        comp = a.title.localeCompare(b.title, "de");
      } else if (sort.col === "ean") {
        comp = a.ean.localeCompare(b.ean);
      } else if (sort.col === "price") {
        const priceA = (a.restartPriceCents != null && a.restartPriceCents > 0) ? a.restartPriceCents : a.oldStandardPriceCents;
        const priceB = (b.restartPriceCents != null && b.restartPriceCents > 0) ? b.restartPriceCents : b.oldStandardPriceCents;
        comp = priceA - priceB;
      } else if (sort.col === "category") {
        comp = (a.category || "").localeCompare(b.category || "", "de");
      } else if (sort.col === "status") {
        comp = displayedStatus(a).localeCompare(
          displayedStatus(b)
        );
      }
      return sort.dir === "asc" ? comp : -comp;
    });
  }, [filteredItems, sort, demoMode, displayedStatus]);

  // Handle KPI Tile clicks
  function handleKpiTileClick(targetStatus: StatusFilterType) {
    if (statusFilter === targetStatus) {
      setStatusFilter(""); // toggle off
      if (targetStatus === "PUBLISHED") {
        updatePublicationFilter("hide");
      }
    } else {
      setStatusFilter(targetStatus);
      if (targetStatus === "PUBLISHED") {
        updatePublicationFilter("only");
      } else if (publicationFilter === "only") {
        updatePublicationFilter("hide");
      }
    }
  }

  // Handle Sort Toggle
  function toggleSort(col: "name" | "ean" | "price" | "category" | "status") {
    startTransition(() => {
      setSort((prev) => {
        if (prev.col === col) {
          return { col, dir: prev.dir === "asc" ? "desc" : "asc" };
        }
        return { col, dir: "asc" };
      });
    });
  }

  // Handle Price Sort Buttons (↑ Min / ↓ Max)
  function handlePriceSort(dir: "asc" | "desc", e: React.MouseEvent) {
    e.stopPropagation();
    startTransition(() => {
      setSort({ col: "price", dir });
    });
  }

  // Toggle Selection
  const allFilteredSelected =
    sortedItems.length > 0 &&
    sortedItems.every((item) => selectedIdSet.has(item.id));

  const isVirtualized = sortedItems.length > VIRTUAL_THRESHOLD;
  useEffect(() => {
    if (!isVirtualized || typeof window === "undefined") return;
    let rafId = 0;
    const compute = () => {
      rafId = 0;
      const tbody = tableBodyRef.current;
      if (!tbody) return;
      const rect = tbody.getBoundingClientRect();
      const viewportH = window.innerHeight || 900;
      const scrolledPast = Math.max(0, -rect.top);
      const start = Math.max(0, Math.floor(scrolledPast / VIRTUAL_ROW_HEIGHT) - OVERSCAN_TOP);
      const visibleCount = Math.ceil(viewportH / VIRTUAL_ROW_HEIGHT);
      const end = Math.min(sortedItems.length, start + visibleCount + OVERSCAN_TOP + OVERSCAN_BOTTOM);
      setVirtualRange((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    const schedule = () => {
      if (!rafId) rafId = window.requestAnimationFrame(compute);
    };
    compute();
    window.addEventListener("scroll", schedule, { passive: true, capture: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [isVirtualized, sortedItems.length]);

  const effectiveStart = isVirtualized ? Math.min(virtualRange.start, sortedItems.length) : 0;
  const effectiveEnd = isVirtualized ? Math.min(Math.max(virtualRange.end, effectiveStart), sortedItems.length) : sortedItems.length;
  const visibleItems = isVirtualized ? sortedItems.slice(effectiveStart, effectiveEnd) : sortedItems;
  const topSpacerHeight = isVirtualized ? effectiveStart * VIRTUAL_ROW_HEIGHT : 0;
  const bottomSpacerHeight = isVirtualized ? Math.max(0, (sortedItems.length - effectiveEnd) * VIRTUAL_ROW_HEIGHT) : 0;

  const orderedRowIds = useMemo(() => sortedItems.map((item) => item.id), [sortedItems]);
  const { isDragging, handleRowPointerDown, handleCheckboxClick } = useDragSelect({
    orderedIds: orderedRowIds,
    selectedIds,
    onChange: setSelectedIds,
    disabled: serverLoading,
  });
  const newCandidatesCount = metrics.newCount ?? 0;

  function toggleSelectAll() {
    if (serverLoading) return;
    if (allFilteredSelected) {
      const pageIds = new Set(sortedItems.map((item) => item.id));
      setSelectedIds((current) => current.filter((id) => !pageIds.has(id)));
    } else {
      setSelectedIds((current) => [...new Set([...current, ...sortedItems.map((item) => item.id)])]);
    }
  }

  function toggleItemSelection(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    if (serverLoading) return;
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id]
    );
  }

  // Copy EAN with feedback
  function handleCopyEan(ean: string, e: React.MouseEvent) {
    e.stopPropagation();
    navigator.clipboard.writeText(ean);
    setCopiedEan(ean);
    showToast(tr(`EAN скопирован: ${ean}`, `EAN copied: ${ean}`));
    setTimeout(() => setCopiedEan(null), 2000);
  }

  // Drawer helper: ensure drawer always opens when clicked, with fresh key to prevent stale state
  const [drawerKey, setDrawerKey] = useState(0);

  function handleProductClick(product: CatalogProductItem) {
    if (serverLoading) return;
    setDrawerKey((k) => k + 1);
    setSelectedProductForDrawer({ ...product });
  }

  // Image Hover Preview
  function handleImageHover(
    product: CatalogProductItem,
    e: React.MouseEvent<HTMLElement>
  ) {
    const rect = e.currentTarget.getBoundingClientRect();
    setImgPreview({
      url: product.imageUrl,
      name: product.title,
      oldPrice: product.sourcePriceAvailable ? formatPriceEur(product.oldStandardPriceCents) : tr("Цена не подтверждена", "Price not confirmed"),
      ean: product.ean,
      category: product.category,
      rect: {
        top: rect.top,
        left: rect.left,
        right: rect.right,
        bottom: rect.bottom,
        height: rect.height,
      },
    });
  }

  function handleImageLeave() {
    setImgPreview(null);
  }

  return (
    <div className="ottoflow-catalog-container">
      {/* 1. TOP KPI SUMMARY TILES (Photo 2) */}
      <section
        className="ottoflow-kpi-strip"
        aria-label={tr("Сводка статусов каталога", "Catalog status summary")}
      >
        {/* Tile 1: Все товары */}
        <button
          type="button"
          onClick={() => handleKpiTileClick("")}
          className={`ottoflow-kpi-tile ${statusFilter === "" ? "kpi-active" : ""}`}
        >
          <span className="kpi-label">{t("products.totalCandidates")}</span>
          <span className="kpi-value text-white tabular-nums">{metrics.total}</span>
        </button>

        {/* Tile 2: Готовы */}
        <button
          type="button"
          onClick={() => handleKpiTileClick("READY")}
          className={`ottoflow-kpi-tile ${statusFilter === "READY" ? "kpi-active border-emerald-500" : ""}`}
        >
          <span className="kpi-label">{t("products.statusReady")}</span>
          <span className="kpi-value text-emerald-400 tabular-nums">{metrics.ready}</span>
        </button>

        {/* Tile 3: 3 месяца */}
        <button
          type="button"
          onClick={() => handleKpiTileClick("3M")}
          className={`ottoflow-kpi-tile ${statusFilter === "3M" ? "kpi-active border-amber-500" : ""}`}
        >
          <span className="kpi-label">{t("products.activeRestrictions3M")}</span>
          <span className="kpi-value text-amber-400 tabular-nums">{metrics.count3m}</span>
        </button>

        {/* Tile 4: 12 месяцев */}
        <button
          type="button"
          onClick={() => handleKpiTileClick("12M")}
          className={`ottoflow-kpi-tile ${statusFilter === "12M" ? "kpi-active border-orange-500" : ""}`}
        >
          <span className="kpi-label">{t("products.activeRestrictions12M")}</span>
          <span className="kpi-value text-orange-400 tabular-nums">{metrics.count12m}</span>
        </button>

        {/* Tile 5: Ошибки */}
        <button
          type="button"
          onClick={() => handleKpiTileClick("ERROR")}
          className={`ottoflow-kpi-tile ${statusFilter === "ERROR" ? "kpi-active border-rose-500" : ""}`}
        >
          <span className="kpi-label">{t("products.errors")}</span>
          <span className="kpi-value text-rose-400 tabular-nums">{metrics.errors}</span>
        </button>

        {/* Tile 6: Опубликованы */}
        <button
          type="button"
          onClick={() => handleKpiTileClick("PUBLISHED")}
          className={`ottoflow-kpi-tile ${statusFilter === "PUBLISHED" ? "kpi-active border-teal-500" : ""}`}
        >
          <span className="kpi-label">{t("products.published")}</span>
          <span className="kpi-value text-teal-400 tabular-nums">{metrics.published}</span>
        </button>
      </section>

      {/* 1.5 ACTIVE DRIP FEED STATUS BANNER */}
      <ActiveDripFeedBanner
        demoMode={demoMode}
        account={account}
        factoryId={factoryId}
        sourceType={sourceType}
        refreshSignal={bannerRefreshTick}
        onOpenQueue={(target) => {
          setQueueRequestId(target?.requestId);
          setQueueRequestAccount(target?.requestId ? account : undefined);
          setQueueBatchId(target?.batchId);
          setQueueBatchAccount(target?.batchId ? account : undefined);
          setIsQueueOpen(true);
        }}
        onPlanMutated={(message) => {
          if (message) showToast(message);
          onRefresh?.();
        }}
      />

      {/* 1.6 NEW CANDIDATES BANNER */}
      {(newCandidatesCount > 0 || newOnly) && (
        <div className="new-candidates-banner">
          <div className="new-candidates-banner-left">
            <Sparkles size={15} className="new-candidates-banner-icon" />
            <span>
              {tr(
                `Новые товары за последние 7 дней: ${newCandidatesCount}`,
                `New products detected (last 7 days): ${newCandidatesCount}`,
              )}
            </span>
          </div>
          <div className="new-candidates-banner-actions">
            <button
              type="button"
              className={`catalog-action-btn ${newOnly ? "btn-accent" : ""}`}
              onClick={() => setNewOnly((prev) => !prev)}
            >
              <span>{newOnly ? tr("Показать все", "Show all") : tr("Только новые", "New only")}</span>
            </button>
            {onMarkNewSeen && newCandidatesCount > 0 && (
              <button
                type="button"
                className="catalog-action-btn"
                disabled={markingSeen}
                onClick={async () => {
                  setMarkingSeen(true);
                  try {
                    await onMarkNewSeen();
                    setNewOnly(false);
                  } finally {
                    setMarkingSeen(false);
                  }
                }}
              >
                <span>{markingSeen ? tr("Отмечаем…", "Marking…") : tr("Отметить просмотренными", "Mark as seen")}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2. MAIN TOOLBAR (Photo 2) */}
      <div className="ottoflow-toolbar">
        {/* Search input on the left */}
        <div className="ottoflow-search-wrap">
          <Search size={16} className="search-icon" />
          <input
            type="text"
            className="ottoflow-search-input"
            placeholder={t("products.searchProducts")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              type="button"
              className="search-clear-btn"
              onClick={() => setSearch("")}
              title={tr("Очистить поиск", "Clear search")}
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Publication visibility segmented toggle */}
        <div className="publication-segment" role="group" aria-label={tr("Отображение опубликованных товаров", "Published products visibility")}>
          <button
            type="button"
            className={`publication-segment-btn ${publicationFilter === "hide" && statusFilter !== "PUBLISHED" ? "is-active" : ""}`}
            onClick={() => updatePublicationFilter("hide")}
            title={tr("Скрыть уже опубликованные товары", "Hide already published products")}
          >
            <span>{tr("Рабочие", "Working")}</span>
            {metrics.published > 0 && (
              <span className="publication-segment-hint">
                {tr(`−${metrics.published}`, `−${metrics.published}`)}
              </span>
            )}
          </button>
          <button
            type="button"
            className={`publication-segment-btn ${publicationFilter === "all" && statusFilter !== "PUBLISHED" ? "is-active" : ""}`}
            onClick={() => updatePublicationFilter("all")}
            title={tr("Показать все товары, включая опубликованные", "Show all products including published")}
          >
            <span>{tr("Все", "All")}</span>
          </button>
          <button
            type="button"
            className={`publication-segment-btn ${publicationFilter === "only" || statusFilter === "PUBLISHED" ? "is-active" : ""}`}
            onClick={() => updatePublicationFilter("only")}
            title={tr("Показать только опубликованные товары", "Show only published products")}
          >
            <span>{tr("Опубликованные", "Published")}</span>
            <span className="publication-segment-count">{metrics.published}</span>
          </button>
        </div>

        {/* Action buttons on the right */}
        <div className="ottoflow-toolbar-actions">
          {/* Drip Feed Button */}
          <DripFeedButton
            onClick={() => { setDripSelection(null); setIsDripScheduleOpen(true); }}
          />

          {/* Drip Queue Button */}
          <button
            type="button"
            className="ottoflow-action-btn btn-drip-queue"
            onClick={() => { setQueueRequestId(undefined); setQueueRequestAccount(undefined); setIsQueueOpen(true); }}
            title={tr("Очередь выгрузки Drip Feed", "Drip Feed publishing queue")}
          >
            <Layers size={14} />
            <span>{t("products.dripQueue")}</span>
          </button>

          {/* AI Title Button */}
          {demoMode ? <button
            type="button"
            className="ottoflow-action-btn btn-ai-titles"
            onClick={() => {
              onApplyAiTitles(selectedIds.length > 0 ? selectedIds : undefined);
              if (selectedIds.length > 0) setSelectedIds([]);
            }}
            title={
              selectedIds.length > 0
                ? tr(`Оптимизировать названия для ${selectedIds.length} выбранных товаров`, `Optimize titles for ${selectedIds.length} selected products`)
                : t("products.aiTitle")
            }
          >
            <Sparkles size={14} className="text-amber-400" />
            <span>
              {selectedIds.length > 0
                ? `${t("products.aiTitle")} (${selectedIds.length})`
                : t("products.aiTitle")}
            </span>
            {selectedIds.length === 0 && over70Count > 0 && (
              <span className="badge-counter-amber">{over70Count}</span>
            )}
          </button> : null}
        </div>
      </div>

      {/* 3. 7-COLUMN TABLE WITH INDIVIDUAL HEADER FILTERS (Photo 3) */}
      <div className="ottoflow-table-wrapper">
        <table className="ottoflow-table">
          <thead>
            <tr>
              {/* Col 1: Checkbox */}
              <th className="th-checkbox">
                <div className="th-header-top th-checkbox-top">
                  <input
                    type="checkbox"
                    className="table-checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleSelectAll}
                    aria-label={tr("Выбрать все товары на странице", "Select all products on page")}
                  />
                </div>
              </th>

              {/* Col 2: Photo */}
              <th className="th-photo">
                <div className="th-header-top">
                  <span>{t("products.colPhoto")}</span>
                </div>
              </th>

              {/* Col 3: Title + >70 Filter Button */}
              <th className="th-name">
                <div className="th-name-inner th-header-top">
                  <span
                    className="th-sortable-label"
                    onClick={() => toggleSort("name")}
                    title={tr("Сортировать по названию", "Sort by title")}
                  >
                    <span>{t("products.colTitle")}</span>
                    {sort.col === "name" && (
                      <span className="sort-arrow">
                        {sort.dir === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </span>

                  {/* >70 Filter Button */}
                  <button
                    type="button"
                    onClick={() => setOnlyOver70((prev) => !prev)}
                    className={`th-filter-btn-70 ${onlyOver70 ? "btn-70-active" : ""}`}
                    title={
                      onlyOver70
                        ? tr("Показаны только товары с длиной названия > 70. Нажмите для сброса.", "Showing only products with title length > 70. Click to reset.")
                        : tr("Показать только товары с длиной названия более 70 символов", "Show only products with title length over 70 characters")
                    }
                  >
                    <span>&gt;70</span>
                    {over70Count > 0 && (
                      <span className="btn-70-counter">{over70Count}</span>
                    )}
                    {onlyOver70 && <span className="btn-70-close">✕</span>}
                  </button>
                </div>
              </th>

              {/* Col 4: EAN */}
              <th className="th-ean">
                <div className="th-header-top">
                  <span
                    className="th-sortable-label"
                    onClick={() => toggleSort("ean")}
                    title={tr("Сортировать по EAN", "Sort by EAN")}
                  >
                    <span>EAN</span>
                    {sort.col === "ean" && (
                      <span className="sort-arrow">
                        {sort.dir === "asc" ? "↑" : "↓"}
                      </span>
                    )}
                  </span>
                </div>
              </th>

              {/* Col 5: Цена + Min/Max Sort Buttons */}
              <th className="th-price">
                <div className="th-price-stack">
                  <div className="th-header-top">
                    <span
                      className="th-sortable-label"
                      onClick={() => toggleSort("price")}
                    >
                      <span>{t("products.colPrice")}</span>
                      {sort.col === "price" && (
                        <span className="sort-arrow">
                          {sort.dir === "asc" ? "↑" : "↓"}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="th-price-sort-group">
                    <button
                      type="button"
                      className={`price-sort-btn ${sort.col === "price" && sort.dir === "asc" ? "price-sort-active" : ""}`}
                      onClick={(e) => handlePriceSort("asc", e)}
                      title="Min"
                    >
                      ↑ {t("products.minPrice")}
                    </button>
                    <button
                      type="button"
                      className={`price-sort-btn ${sort.col === "price" && sort.dir === "desc" ? "price-sort-active" : ""}`}
                      onClick={(e) => handlePriceSort("desc", e)}
                      title="Max"
                    >
                      ↓ {t("products.maxPrice")}
                    </button>
                  </div>
                </div>
              </th>

              {/* Col 6: Категория + A-Z + Combobox Filter */}
              <th className="th-category">
                <div className="th-category-stack">
                  <div className="th-category-header-row th-header-top">
                    <span
                      className="th-sortable-label"
                      onClick={() => toggleSort("category")}
                    >
                      <span>{t("products.colCategory")}</span>
                    </span>
                    <button
                      type="button"
                      className={`th-az-btn ${sort.col === "category" ? "az-active" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSort("category");
                      }}
                      title="A-Z"
                    >
                      A-Z{" "}
                      {sort.col === "category"
                        ? sort.dir === "asc"
                          ? "↑"
                          : "↓"
                        : ""}
                    </button>
                  </div>

                  {/* Category Combobox / Selector */}
                  <div className="th-category-select-wrap">
                    <select
                      className="th-category-select"
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      aria-label={t("products.colCategory")}
                    >
                      <option value="">{t("products.filterCategoryPlaceholder")}</option>
                      <option value="Без категории">{tr("Без категории", "No category")}</option>
                      {categoryOptions.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={12} className="select-dropdown-chevron" />
                  </div>
                </div>
              </th>

              {/* Col 7: Status + Status Dropdown Filter */}
              <th className="th-status">
                <div className="th-status-stack">
                  <div className="th-header-top">
                    <span
                      className="th-sortable-label"
                      onClick={() => toggleSort("status")}
                    >
                      <span>{t("products.colStatus")}</span>
                      {sort.col === "status" && (
                        <span className="sort-arrow">
                          {sort.dir === "asc" ? "↑" : "↓"}
                        </span>
                      )}
                    </span>
                  </div>

                  {/* Status Dropdown with 5 target statuses */}
                  <div className="th-status-select-wrap">
                    <select
                      className="th-status-select"
                      value={statusFilter}
                      onChange={(e) =>
                        setStatusFilter(e.target.value as StatusFilterType)
                      }
                      aria-label={t("products.colStatus")}
                    >
                      <option value="">{t("products.filterAllStatuses")}</option>
                      <option value="READY">{t("products.statusReady")}</option>
                      <option value="NO_ATTRIBUTES">{tr("Нет атрибутов", "Missing attributes")}</option>
                      <option value="NO_CATEGORY">{tr("Нет категории", "Missing category")}</option>
                      <option value="ERROR">{t("products.errors")}</option>
                      <option value="PUBLISHED">{t("products.published")}</option>
                    </select>
                    <ChevronDown size={12} className="select-dropdown-chevron" />
                  </div>
                </div>
              </th>
            </tr>
          </thead>

          <tbody ref={tableBodyRef}>
            {sortedItems.length === 0 ? (
              <tr>
                <td colSpan={7} className="td-empty-state">
                  <div className="empty-message-box">
                    <span>{tr("Товары не найдены по заданным фильтрам", "No products match the current filters")}</span>
                    {(search || statusFilter || categoryFilter || onlyOver70 || newOnly || publicationFilter !== "all") && (
                      <button
                        type="button"
                        className="empty-reset-btn"
                        onClick={() => {
                          setSearch("");
                          setStatusFilter("");
                          setCategoryFilter("");
                          setOnlyOver70(false);
                          setNewOnly(false);
                          updatePublicationFilter("all");
                        }}
                      >
                        {tr("Сбросить все фильтры", "Reset all filters")}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ) : (
              <>
              {topSpacerHeight > 0 && (
                <tr className="virtual-spacer-row" aria-hidden="true">
                  <td colSpan={7} style={{ height: `${topSpacerHeight}px`, padding: 0, border: 0 }} />
                </tr>
              )}
              {visibleItems.map((product, localIdx) => {
                const rowIndex = effectiveStart + localIdx;
                const isSelected = selectedIdSet.has(product.id);
                const computedStatus = displayedStatus(product);
                const isRowReadOnly = !demoMode && computedStatus === "PUBLISHED";
                return (
                  <tr
                    key={product.id}
                    data-row-index={rowIndex}
                    className={`ottoflow-table-row ${isVirtualized ? "is-virtual-row" : ""} ${isSelected ? "row-selected" : ""} ${product.isNew ? "row-is-new" : ""} ${isDragging ? "is-drag-selecting" : ""}`}
                    onPointerDown={(e) => handleRowPointerDown(rowIndex, product.id, e)}
                    onClick={() => {
                      if (!isDragging) handleProductClick(product);
                    }}
                  >
                    {/* Col 1: Checkbox */}
                    <td
                      className="td-checkbox"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        className="table-checkbox"
                        checked={isSelected}
                        onClick={(e) => handleCheckboxClick(rowIndex, product.id, e)}
                        onChange={() => {}}
                        aria-label={tr(`Выбрать ${product.title}`, `Select ${product.title}`)}
                      />
                    </td>

                    {/* Col 2: ФОТО */}
                    <td
                      className="td-photo"
                      onClick={() => handleProductClick(product)}
                    >
                      <div
                        className="photo-thumb-container"
                        onMouseEnter={(e) => handleImageHover(product, e)}
                        onMouseLeave={handleImageLeave}
                      >
                        {product.imageUrl ? (
                          <img
                            key={product.imageUrl}
                            src={product.imageUrl}
                            alt=""
                            className="photo-thumb-img"
                            loading="lazy"
                            onLoad={(e) => {
                              (e.target as HTMLElement).style.display = "";
                            }}
                            onError={(e) => {
                              (e.target as HTMLElement).style.display = "none";
                            }}
                          />
                        ) : (
                          <span className="photo-placeholder">—</span>
                        )}
                      </div>
                    </td>

                    {/* Col 3: Название товара + (len/70) Badge */}
                    <td
                      className="td-name"
                      onClick={(e) => {
                        // Let inline cell handle its editing, row handles open
                      }}
                    >
                      <div className="name-cell-wrapper">
                        {product.isNew && (
                          <span
                            className="product-new-badge"
                            title={tr("Новый товар из автоматического выявления", "Newly detected product")}
                          >
                            NEW
                          </span>
                        )}
                        <div className="title-inline-edit-area">
                          <InlineTitleCell
                            title={product.title}
                            titleOrigin={product.titleOrigin}
                            readOnly={isRowReadOnly}
                            onSave={(newTitle) =>
                              onTitleSave(product.id, newTitle)
                            }
                            onOpenDrawer={() =>
                              handleProductClick(product)
                            }
                          />
                        </div>
                      </div>
                    </td>

                    {/* Col 4: EAN */}
                    <td
                      className="td-ean"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="ean-cell-stack">
                        <button
                          type="button"
                          className={`ean-badge-btn ${product.hasNewEan ? "ean-badge-new" : ""}`}
                          onClick={(e) => handleCopyEan(product.ean, e)}
                          title={
                            product.hasNewEan && product.sourceEan
                              ? tr(`Новый EAN: ${product.ean} (исходный Aftercool EAN: ${product.sourceEan}). Нажмите, чтобы скопировать.`, `New EAN: ${product.ean} (source Aftercool EAN: ${product.sourceEan}). Click to copy.`)
                              : tr("Нажмите, чтобы скопировать EAN", "Click to copy EAN")
                          }
                        >
                          <span className="ean-text tabular-nums">{product.ean}</span>
                          {copiedEan === product.ean ? (
                            <Check size={12} className="text-emerald-400" />
                          ) : (
                            <Copy size={12} className="ean-copy-icon" />
                          )}
                        </button>
                        {product.hasNewEan && product.sourceEan && (
                          <div className="ean-origin-row">
                            <span className="ean-new-tag">{tr("Новый EAN", "New EAN")}</span>
                            <span className="ean-origin-text tabular-nums" title={tr(`Исходный Aftercool EAN: ${product.sourceEan}`, `Source Aftercool EAN: ${product.sourceEan}`)}>
                              ← {product.sourceEan}
                            </span>
                          </div>
                        )}
                      </div>
                    </td>

                    {/* Col 5: Финальная цена */}
                    <td
                      className="td-price"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <InlinePriceCell
                        oldStandardPriceCents={(product.restartPriceCents != null && product.restartPriceCents > 0) ? product.restartPriceCents : product.oldStandardPriceCents}
                        priceAvailable={product.priceAvailable || product.sourcePriceAvailable}
                        account={account}
                        readOnly={isRowReadOnly}
                        onSavePriceCents={(newCents) =>
                          onPriceSave(product.id, newCents)
                        }
                      />
                    </td>

                    {/* Col 6: Категория — ручной выбор и поиск по клику */}
                    <td
                      className="td-category"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <InlineCategoryCell
                        category={product.category}
                        readOnly={isRowReadOnly}
                        isSyncedWithOtto={product.isSyncedWithOtto}
                        hasAiCategory={product.hasAiCategory}
                        categoriesList={categoryOptions.length > 0 ? categoryOptions : undefined}
                        onSearchCategories={demoMode ? undefined : handleSearchCategories}
                        onSaveCategory={(newCat) =>
                          onCategorySave(product.id, newCat)
                        }
                      />
                    </td>

                    {/* Col 7: Статус */}
                    <td
                      className="td-status"
                      onClick={() => handleProductClick(product)}
                    >
                      {computedStatus === "READY" && (
                        <span className="status-pill status-ready">
                          <Check size={12} />
                          <span>{t("products.statusReady")}</span>
                        </span>
                      )}

                      {computedStatus === "3M" && (
                        <span className="status-pill status-3m">
                          <span>{t("products.activeRestrictions3M")}</span>
                        </span>
                      )}

                      {computedStatus === "12M" && (
                        <span className="status-pill status-12m">
                          <span>{t("products.activeRestrictions12M")}</span>
                        </span>
                      )}

                      {computedStatus === "ERROR" && (
                        <span
                          className="status-pill status-error"
                          title={
                            product.errorCode ||
                            t("products.statusError")
                          }
                        >
                          <span>{t("products.errors")}</span>
                        </span>
                      )}
                      {computedStatus === "NO_ATTRIBUTES" && <span className="status-pill status-no-attributes">{tr("Нет атрибутов", "Missing attributes")}</span>}
                      {computedStatus === "NO_CATEGORY" && <span className="status-pill status-no-category">{tr("Нет категории", "Missing category")}</span>}

                      {computedStatus === "PUBLISHED" && (
                        product.ottoShopUrl ? (
                          <a
                            href={product.ottoShopUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="status-pill status-published status-published-link"
                            title={tr("Открыть опубликованный товар на OTTO", "Open published product on OTTO")}
                          >
                            <span className="status-published-default">
                              <Check size={12} />
                              <span>{t("products.published")}</span>
                            </span>
                            <span className="status-published-hover">
                              <ExternalLink size={12} />
                              <span>{tr("Перейти на ОТТО", "Open on OTTO")}</span>
                            </span>
                          </a>
                        ) : (
                          <span
                            className="status-pill status-published"
                            title={`${t("products.statusPublished")} · ${tr("Ожидает статуса ONLINE на OTTO", "Waiting for ONLINE status on OTTO")}`}
                          >
                            <Check size={12} />
                            <span>{t("products.published")}</span>
                          </span>
                        )
                      )}

                      {computedStatus === "UNKNOWN" && (
                        <span className="status-pill status-no-category">{tr("Проверка статуса", "Checking status")}</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {bottomSpacerHeight > 0 && (
                <tr className="virtual-spacer-row" aria-hidden="true">
                  <td colSpan={7} style={{ height: `${bottomSpacerHeight}px`, padding: 0, border: 0 }} />
                </tr>
              )}
              </>
            )}
          </tbody>
        </table>
      </div>

      {!demoMode && serverPage && (
        <div
          ref={loadMoreSentinelRef}
          className="catalog-pagination"
          role="status"
          aria-label={tr("Статус списка товаров", "Product list status")}
        >
          <span>
            {serverLoading
              ? tr("Загрузка…", "Loading…")
              : loadingMore
                ? tr(`Автоподгрузка каталога… ${items.length} из ${serverPage.total}`, `Loading catalog… ${items.length} of ${serverPage.total}`)
                : hasMore
                  ? tr(`Показано ${items.length} из ${serverPage.total}`, `Showing ${items.length} of ${serverPage.total}`)
                  : tr(`Показаны все товары · ${items.length} из ${serverPage.total}`, `All products shown · ${items.length} of ${serverPage.total}`)}
          </span>
          {hasMore && !loadingMore && onLoadAll && (
            <button
              type="button"
              className="catalog-action-btn"
              disabled={serverLoading}
              onClick={onLoadAll}
            >
              {tr(`Догрузить оставшиеся (${serverPage.total - items.length})`, `Load remaining (${serverPage.total - items.length})`)}
            </button>
          )}
        </div>
      )}

      {/* 4. FLOATING SELECTION BAR (Photo 4) */}
      <ProductSelectionBar
        demoMode={demoMode}
        disabled={serverLoading}
        onProductionAction={demoMode ? undefined : setBulkAction}
        selectedCount={selectedIds.length}
        totalCount={items.length}
        selectionKey={selectedIds.join(",")}
        clickedActions={selectionClickedActions}
        onActionClick={demoMode ? handleSelectionActionClick : undefined}
        onClearSelection={() => setSelectedIds([])}
        onDripFeed={() => {
          setDripSelection(selectedProducts);
          setIsDripScheduleOpen(true);
        }}
        onSelectAll={() => { if (!serverLoading) setSelectedIds((current) => [...new Set([...current, ...sortedItems.map((i) => i.id)])]); }}
        onApplyDefaults={() => {
          showToast(
            tr(
              `DEMO: локальный preview стандартных параметров для ${selectedIds.length} товаров; данные не сохранены.`,
              `DEMO: local defaults preview for ${selectedIds.length} products; changes not saved.`,
            )
          );
        }}
        onAssignDemoEan={onAssignDemoEan ? () => {
          onAssignDemoEan(selectedIds);
          setSelectedIds([]);
        } : undefined}
        onApplyAiTitles={() => {
          onApplyAiTitles(selectedIds);
          setSelectedIds([]);
        }}
        onSyncFromOtto={async (reportProgress) => {
          try {
            const result = await onSyncFromOtto(selectedIds, reportProgress);
            if (!demoMode && result?.succeededIds?.length) {
              markServerAction("sync", result.succeededIds);
            }
          } finally {
            setSelectedIds([]);
          }
        }}
        onFetchPortalMedia={
          onFetchPortalMedia
            ? () => {
                if (!demoMode && selectedIds.length) {
                  markServerAction("portal-media", selectedIds);
                }
                onFetchPortalMedia(selectedIds);
              }
            : undefined
        }
        portalMediaBusy={portalMediaBusy}
        onApplyAiCategories={() => {
          onApplyAiCategories(selectedIds);
          setSelectedIds([]);
        }}
        onApplyAiAttributes={() => {
          onApplyAiAttributes(selectedIds);
          setSelectedIds([]);
        }}
      />

      {!demoMode && bulkAction && selectedIds.length > 0 ? <ProductionBulkActions
        action={bulkAction}
        account={account}
        products={selectedProducts}
        onClose={() => setBulkAction(null)}
        onSaved={onRefresh}
        onActionCompleted={(completedAction, ids) => markServerAction(completedAction, ids)}
      /> : null}

      {/* 5. PRODUCT DRAWER (Full side panel) */}
      {selectedProductForDrawer && (
        <ProductDrawer
          key={`${selectedProductForDrawer.id}-${drawerKey}`}
          product={selectedProductForDrawer}
          onClose={() => setSelectedProductForDrawer(null)}
          demoMode={demoMode}
          onSyncProduct={async (id) => {
            const result = await onSyncFromOtto([id], () => {});
            if (!result.succeededIds.includes(id)) throw new Error(result.failures[0] || tr("Синхронизация не выполнена.", "Sync failed."));
          }}
          onProductSaved={demoMode ? undefined : () => onRefresh()}
          onSaveProduct={demoMode ? (updated: CatalogProductItem) => {
            onDrawerSave(updated);
          } : undefined}
        />
      )}

      {/* 6. HOVER IMAGE PREVIEW */}
      <ImageHoverPreview preview={imgPreview} />

      {/* 7. DRIP FEED SCHEDULE MODAL */}
      <DripScheduleModal
        isOpen={isDripScheduleOpen}
        onClose={() => setIsDripScheduleOpen(false)}
        factoryName={factoryName}
        totalProductsCount={demoMode ? (dripSelection ?? items).length : (dripSelection ?? items).filter(isDripCandidate).length}
        products={dripSelection ?? items}
        selectionCount={dripSelection?.length}
        scopeFilters={{ source: sourceType === "DIRECT_OTTO" ? "OTTO_DIRECT" : "AFTERBUY", factoryId, query: search.trim(), period: statusFilter === "3M" || statusFilter === "12M" ? statusFilter : undefined, status: statusFilter && statusFilter !== "3M" && statusFilter !== "12M" ? statusFilter : undefined, category: categoryFilter || undefined, titleOver70: onlyOver70 }}
        onScheduleCreated={(result) => {
          setBannerRefreshTick((value) => value + 1);
          if (result.demo) {
            showToast(tr(`DEMO: план на ${result.itemCount} товаров не создавался в production.`, `DEMO: plan for ${result.itemCount} products was not created in production.`));
            return;
          }
          const scheduledIds = (dripSelection ?? []).map((p) => p.id);
          if (scheduledIds.length) {
            markServerAction("drip", scheduledIds);
          }
          setQueueRequestId(result.requestId ?? undefined);
          setQueueRequestAccount(result.account);
          setQueueBatchId(undefined);
          setQueueBatchAccount(undefined);
          setIsQueueOpen(true);
          showToast(tr(`Запрос Drip Feed принят (${result.itemCount} товаров). Открыл очередь для отслеживания создания плана.`, `Drip Feed request queued (${result.itemCount} products). Opened queue to track plan build.`));
        }}
      />

      {/* 8. DRIP FEED QUEUE MODAL */}
      <DripQueueModal
        demoMode={demoMode}
        isOpen={isQueueOpen}
        onClose={() => {
          setIsQueueOpen(false);
          setBannerRefreshTick((value) => value + 1);
        }}
        factoryId={factoryId}
        factoryName={factoryName}
        sourceType={sourceType === "DIRECT_OTTO" ? "OTTO_DIRECT" : "AFTERBUY"}
        initialRequestId={queueRequestId}
        initialRequestAccount={queueRequestAccount}
        initialBatchId={queueBatchId}
        initialBatchAccount={queueBatchAccount}
        onPlanUpdated={() => setBannerRefreshTick((value) => value + 1)}
      />
    </div>
  );
}
