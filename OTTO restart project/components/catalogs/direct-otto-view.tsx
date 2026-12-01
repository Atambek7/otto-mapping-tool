"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Image as ImageIcon, Loader2, RefreshCw, Upload, X } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { RestartApiClient, RestartApiError } from "@/features/api/client";
import { useLocaleText, useTranslation } from "@/features/i18n";
import { CatalogProductsTable } from "./catalog-products-table";
import { useCatalogProducts } from "@/features/catalogs/use-catalog-products";

const UI_MESSAGE_SOURCE = "ottorestart-ui";
const EXTENSION_MESSAGE_SOURCE = "ottorestart-extension";

export function DirectOttoView() {
  const { t } = useTranslation();
  const { tr } = useLocaleText();
  const {
    account,
    isDemo,
    hasLoaded,
    serverData,
    setServerPage,
    loadingMore,
    hasMore,
    loadMore,
    loadAll,
    updateServerFilters,
    items,
    metrics,
    loading,
    error,
    toastMessage,
    showToast,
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
  } = useCatalogProducts({ source: "OTTO_DIRECT" });

  const api = useMemo(() => new RestartApiClient(), []);
  const [extensionReady, setExtensionReady] = useState(false);
  const [extensionVersion, setExtensionVersion] = useState("");
  const [extensionTargetedSupported, setExtensionTargetedSupported] = useState(false);
  const [extensionWavesSupported, setExtensionWavesSupported] = useState(false);
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalStatusText, setPortalStatusText] = useState<string | null>(null);
  const [portalError, setPortalError] = useState<string | null>(null);
  const [isPortalModalOpen, setIsPortalModalOpen] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [overwriteExisting, setOverwriteExisting] = useState(false);
  const [savingCsv, setSavingCsv] = useState(false);
  const activeRequestIdRef = useRef<string | null>(null);
  const activePortalTargetIdsRef = useRef<string[]>([]);
  const handshakeTimerRef = useRef<number | null>(null);

  const clearHandshakeTimer = useCallback(() => {
    if (handshakeTimerRef.current !== null) {
      window.clearTimeout(handshakeTimerRef.current);
      handshakeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || data.source !== EXTENSION_MESSAGE_SOURCE) return;

      if (data.type === "OTTO_RESTART_EXTENSION_PONG" || data.type === "OTTO_RESTART_EXTENSION_READY") {
        setExtensionReady(true);
        const caps = Array.isArray(data.capabilities) ? data.capabilities : [];
        const version = typeof data.version === "string" ? data.version : "";
        setExtensionVersion(version);
        setExtensionTargetedSupported(caps.includes("targeted-selection") || version >= "1.1.0");
        setExtensionWavesSupported(caps.includes("resumable-waves") || version >= "1.3.0");
        return;
      }

      const reqId = typeof data.requestId === "string" ? data.requestId : "";
      if (activeRequestIdRef.current && reqId && reqId !== activeRequestIdRef.current) return;

      if (data.type === "OTTO_RESTART_PORTAL_MEDIA_ACK" || data.type === "OTTO_RESTART_PORTAL_MEDIA_PROGRESS") {
        clearHandshakeTimer();
        setExtensionReady(true);
        setPortalBusy(true);
        if (typeof data.message === "string" && data.message) {
          setPortalStatusText(data.message);
        }
        return;
      }

      if (data.type === "OTTO_RESTART_PORTAL_MEDIA_RESULT") {
        clearHandshakeTimer();
        activeRequestIdRef.current = null;
        setPortalBusy(false);
        if (data.ok) {
          const updatedCount = Number(data.updatedCount ?? 0);
          const savedAssetsCount = Number(data.savedAssetsCount ?? 0);
          const totalMissing = Number(data.totalMissing ?? 0);
          const notFoundCount = Number(data.notFoundCount ?? 0);
          const errorCount = Number(data.errorCount ?? 0);
          const stopped = Boolean(data.stopped);
          const errPart = errorCount > 0 ? tr(`, ошибок (повторятся): ${errorCount}`, `, errors (will retry): ${errorCount}`) : "";
          setPortalError(null);
          setIsPortalModalOpen(false);
          if (stopped) {
            const msg = tr(
              `Загрузка остановлена: обновлено товаров ${updatedCount} (изображений: ${savedAssetsCount}, не найдено: ${notFoundCount}${errPart}). Прогресс сохранён — при следующем запуске продолжится с места остановки.`,
              `Sync stopped: updated ${updatedCount} products (images: ${savedAssetsCount}, not found: ${notFoundCount}${errPart}). Progress saved — next run will resume from here.`,
            );
            setPortalStatusText(msg);
            showToast(msg, 6000);
            const targetIds = activePortalTargetIdsRef.current;
            activePortalTargetIdsRef.current = [];
            if (updatedCount > 0) {
              if (targetIds.length > 0 && targetIds.length <= 25) {
                void refreshProductsById(targetIds);
              } else {
                onRefresh();
              }
            }
          } else if (totalMissing === 0 && updatedCount === 0) {
            setPortalStatusText(tr("Нет товаров OTTO_DIRECT без фото для этого аккаунта.", "No OTTO_DIRECT products without photos for this account."));
            showToast(tr("Все выбранные товары уже имеют фото.", "All selected products already have photos."));
          } else if (updatedCount === 0 && savedAssetsCount === 0) {
            const msg = tr(
              `В открытой вкладке OTTO Partner Connect фото не найдены (проверено товаров: ${totalMissing}${errPart}). Проверьте, что в portal.otto.market выбран именно аккаунт ${account}.`,
              `No photos found in the open OTTO Partner Connect tab (checked products: ${totalMissing}${errPart}). Verify that account ${account} is selected in portal.otto.market.`,
            );
            setPortalStatusText(msg);
            showToast(msg, 5500);
          } else {
            const msg = tr(
              `Загружены фото из OTTO Portal: обновлено товаров ${updatedCount}, сохранено изображений ${savedAssetsCount}${notFoundCount > 0 ? `, не найдено: ${notFoundCount}` : ""}${errPart}.`,
              `Loaded photos from OTTO Portal: updated ${updatedCount} products, saved ${savedAssetsCount} images${notFoundCount > 0 ? `, not found: ${notFoundCount}` : ""}${errPart}.`,
            );
            setPortalStatusText(msg);
            showToast(msg, 4500);
            const targetIds = activePortalTargetIdsRef.current;
            activePortalTargetIdsRef.current = [];
            if (targetIds.length > 0 && targetIds.length <= 25) {
              void refreshProductsById(targetIds);
            } else {
              onRefresh();
            }
          }
        } else {
          activePortalTargetIdsRef.current = [];
          const errMsg = typeof data.error === "string" && data.error
            ? data.error
            : tr("Не удалось получить фото из OTTO Partner Connect.", "Failed to fetch photos from OTTO Partner Connect.");
          setPortalError(errMsg);
          setPortalStatusText(null);
          setIsPortalModalOpen(true);
        }
      }
    };

    window.addEventListener("message", handleMessage);
    window.postMessage(
      { source: UI_MESSAGE_SOURCE, type: "OTTO_RESTART_EXTENSION_PING" },
      window.location.origin,
    );
    return () => {
      window.removeEventListener("message", handleMessage);
      clearHandshakeTimer();
    };
  }, [account, clearHandshakeTimer, onRefresh, refreshProductsById, showToast, tr]);

  const handleStopPortalMedia = useCallback(() => {
    const reqId = activeRequestIdRef.current;
    if (!reqId) return;
    window.postMessage(
      {
        source: UI_MESSAGE_SOURCE,
        type: "OTTO_RESTART_STOP_PORTAL_MEDIA",
        requestId: reqId,
      },
      window.location.origin,
    );
  }, []);

  const handleFetchPortalMedia = useCallback((selectedIds?: string[]) => {
    if (isDemo) {
      showToast(tr("В демо-режиме синхронизация с OTTO Portal отключена.", "OTTO Portal sync is disabled in demo mode."));
      return;
    }
    if (portalBusy) return;
    const rawSelectedIds = Array.isArray(selectedIds)
      ? Array.from(new Set(selectedIds.filter((value): value is string => Boolean(value))))
      : [];
    const selectedSet = rawSelectedIds.length > 0 ? new Set(rawSelectedIds) : null;
    const itemsById = new Map(items.map((item) => [item.id, item]));
    const isSingleExplicitSelection = rawSelectedIds.length === 1;
    const isFullCatalogWave = !selectedSet || rawSelectedIds.length > 5000;

    let targetIds: string[] = [];
    let skippedWithImageCount = 0;
    if (!isFullCatalogWave && selectedSet) {
      if (isSingleExplicitSelection) {
        targetIds = rawSelectedIds;
      } else {
        for (const id of rawSelectedIds) {
          const item = itemsById.get(id);
          if (item && item.imageUrl && item.imageUrl.trim().length > 0) {
            skippedWithImageCount += 1;
            continue;
          }
          targetIds.push(id);
        }
        if (targetIds.length === 0) {
          const msg = tr(
            `У всех выбранных товаров (${rawSelectedIds.length}) уже есть фото в каталоге — загрузка не требуется.`,
            `All selected products (${rawSelectedIds.length}) already have photos in the catalog — sync not needed.`,
          );
          setPortalStatusText(msg);
          showToast(msg, 4500);
          return;
        }
      }
    }

    const isLargeSelection = !isFullCatalogWave && targetIds.length > 200;
    const selectedCandidateIds = isFullCatalogWave ? [] : targetIds;
    const selectedEans = isFullCatalogWave || isLargeSelection
      ? []
      : targetIds
          .map((id) => {
            const item = itemsById.get(id);
            return (item?.sourceEan || item?.ean || "").trim();
          })
          .filter(Boolean);
    if (isSingleExplicitSelection) {
      setOverwriteExisting(true);
    }

    if (rawSelectedIds.length > 0 && extensionReady && !extensionTargetedSupported) {
      setPortalStatusText(null);
      setPortalError(
        tr(
          `В браузере установлена старая версия расширения (${extensionVersion || "1.0.0"}), которая не поддерживает выбор конкретных товаров. Скачайте обновлённое расширение v1.3.5 ниже, замените файлы в папке расширения, нажмите ↻ в chrome://extensions и обновите эту страницу (F5).`,
          `An older extension version (${extensionVersion || "1.0.0"}) is installed that does not support targeted product selection. Download extension v1.3.5 below, replace the files in the extension folder, click ↻ in chrome://extensions, and refresh this page (F5).`,
        ),
      );
      setIsPortalModalOpen(true);
      return;
    }

    if ((isLargeSelection || rawSelectedIds.length > 200) && extensionReady && !extensionWavesSupported) {
      setPortalStatusText(null);
      setPortalError(
        tr(
          `Выбрано ${rawSelectedIds.length} товаров. Установленная версия расширения (${extensionVersion || "< 1.3.0"}) поддерживает выбор до 200 товаров за раз. Скачайте обновлённое расширение v1.3.5 ниже для волновой возобновляемой загрузки 30 000+ товаров, замените файлы, нажмите ↻ в chrome://extensions и обновите страницу (F5).`,
          `Selected ${rawSelectedIds.length} products. The installed extension (${extensionVersion || "< 1.3.0"}) supports up to 200 products at once. Download extension v1.3.5 below for resumable wave sync of 30,000+ products, replace the files, click ↻ in chrome://extensions, and refresh this page (F5).`,
        ),
      );
      setIsPortalModalOpen(true);
      return;
    }

    clearHandshakeTimer();
    const requestId = `pm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeRequestIdRef.current = requestId;
    activePortalTargetIdsRef.current = isFullCatalogWave || isLargeSelection ? [] : selectedCandidateIds;
    setPortalError(null);
    const skippedSuffix = skippedWithImageCount > 0 ? tr(`; пропущено с фото: ${skippedWithImageCount}`, `; skipped with photos: ${skippedWithImageCount}`) : "";
    setPortalStatusText(
      isFullCatalogWave
        ? tr(`Запуск волновой загрузки фото (только товары без фото, ${account})...`, `Starting wave photo sync (products without photos only, ${account})...`)
        : tr(`Ожидание ответа Chrome-расширения OttoRestart (${targetIds.length} без фото${skippedSuffix})...`, `Waiting for OttoRestart Chrome extension response (${targetIds.length} without photos${skippedSuffix})...`),
    );
    setPortalBusy(true);

    window.postMessage(
      {
        source: UI_MESSAGE_SOURCE,
        type: "OTTO_RESTART_FETCH_PORTAL_MEDIA",
        requestId,
        account,
        mode: isFullCatalogWave || isLargeSelection ? "waves" : "targeted",
        selectedCandidateIds,
        selectedEans,
        includeResolved: isSingleExplicitSelection,
        overwrite: isSingleExplicitSelection,
      },
      window.location.origin,
    );

    handshakeTimerRef.current = window.setTimeout(() => {
      if (activeRequestIdRef.current !== requestId) return;
      activeRequestIdRef.current = null;
      setPortalBusy(false);
      setPortalStatusText(null);
      setPortalError(
        extensionReady
          ? tr("Расширение не ответило вовремя. Перезагрузите расширение в chrome://extensions и вкладку OttoRestart.", "Extension did not respond in time. Reload the extension in chrome://extensions and this OttoRestart tab.")
          : tr("Chrome-расширение OttoRestart Media Bridge не обнаружено в этом браузере.", "OttoRestart Media Bridge Chrome extension was not detected in this browser."),
      );
      setIsPortalModalOpen(true);
    }, 900);
  }, [account, clearHandshakeTimer, extensionReady, extensionTargetedSupported, extensionVersion, extensionWavesSupported, isDemo, items, portalBusy, showToast, tr]);

  const handleCsvFileChange = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setCsvText(content);
      setPortalError(null);
    } catch {
      setPortalError(tr("Не удалось прочитать CSV-файл.", "Failed to read the CSV file."));
    } finally {
      event.target.value = "";
    }
  }, [tr]);

  const handleSubmitCsv = useCallback(async () => {
    if (!csvText.trim()) return;
    setSavingCsv(true);
    setPortalError(null);
    try {
      const res = await api.savePortalMediaAssets(account, {
        csvText,
        overwrite: overwriteExisting,
      });
      setIsPortalModalOpen(false);
      setCsvText("");
      const msg = tr(
        `Импорт фото завершён (${res.account}): обновлено товаров ${res.updatedCount}, сохранено изображений ${res.savedAssetsCount}.`,
        `Photo import completed (${res.account}): updated ${res.updatedCount} products, saved ${res.savedAssetsCount} images.`,
      );
      setPortalStatusText(msg);
      showToast(msg, 4500);
      onRefresh();
    } catch (err) {
      const message = err instanceof RestartApiError
        ? err.message
        : err instanceof Error
          ? err.message
          : tr("Ошибка сохранения фото из CSV", "Failed to save photos from CSV");
      setPortalError(message);
    } finally {
      setSavingCsv(false);
    }
  }, [account, api, csvText, onRefresh, overwriteExisting, showToast, tr]);

  if (loading && !hasLoaded) {
    return <ApiState kind="loading" label={t("common.loading")} />;
  }

  if (error && !hasLoaded) {
    return (
      <ApiState
        kind="error"
        title={t("common.error")}
        description={error}
        onRetry={onRefresh}
      />
    );
  }

  return (
    <div className="catalog-page">
      {/* Breadcrumb */}
      <nav className="catalog-breadcrumb" aria-label="Breadcrumb">
        <Link href="/afterbuy">{t("nav.sectionCatalogs")}</Link>
        <span className="breadcrumb-separator">/</span>
        <span className="current">{t("directOtto.title")}</span>
      </nav>

      {/* Header */}
      <div className="factory-header">
        <div className="factory-title-block">
          <h1>{t("directOtto.title")}</h1>
          <p className="tabular-nums">
            {t("directOtto.subtitle")} ({account})
          </p>
        </div>

        <div className="factory-header-actions">
          <button
            type="button"
            className="catalog-action-btn"
            onClick={() => handleFetchPortalMedia()}
            disabled={portalBusy}
            title={extensionReady ? tr("Синхронизировать фото через Chrome-расширение", "Sync photos via Chrome extension") : t("directOtto.fetchPortalMediaBtn")}
          >
            {portalBusy ? <Loader2 size={14} className="spin" /> : <ImageIcon size={14} />}
            <span>{portalBusy ? t("directOtto.fetchingPortalMediaBtn") : t("directOtto.fetchPortalMediaBtn")}</span>
          </button>
          <button
            type="button"
            className="catalog-action-btn"
            onClick={onRefresh}
            title={t("common.refresh")}
          >
            <RefreshCw size={14} />
            <span>{t("common.refresh")}</span>
          </button>
        </div>
      </div>

      {extensionReady && extensionVersion && extensionVersion !== "1.3.5" && !portalBusy && (
        <div className="portal-media-status-banner" role="status">
          <ImageIcon size={14} />
          <span>
            {tr(
              `Доступно обновление Chrome-расширения OttoRestart: установлена v${extensionVersion}, актуальная v1.3.5 (скип товаров с фото и защита массовой загрузки от сбоев CDN).`,
              `OttoRestart Chrome extension update available: installed v${extensionVersion}, latest v1.3.5 (skips products that already have photos and protects bulk sync from CDN glitches).`,
            )}
          </span>
          <a
            href="/restart/ottorestart-extension.zip"
            download="ottorestart-extension-v1.3.5.zip"
            className="catalog-action-btn"
            style={{ marginLeft: "auto", padding: "4px 10px", fontSize: "12px", textDecoration: "none" }}
          >
            {tr("Скачать v1.3.5 (.zip)", "Download v1.3.5 (.zip)")}
          </a>
        </div>
      )}

      {portalStatusText && (
        <div className="portal-media-status-banner" role="status">
          {portalBusy ? <Loader2 size={14} className="spin" /> : <ImageIcon size={14} />}
          <span>{portalStatusText}</span>
          {portalBusy && (
            <button
              type="button"
              className="catalog-action-btn"
              style={{ marginLeft: "auto", padding: "4px 10px", fontSize: "12px" }}
              onClick={handleStopPortalMedia}
            >
              {tr("Остановить", "Stop")}
            </button>
          )}
        </div>
      )}

      {/* Toast Notification */}
      {toastMessage && (
        <div className="catalog-toast" role="status">
          <Check size={16} />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Unified Catalog Products Table */}
      {error && <ApiState kind="error" title={t("common.error")} description={error} onRetry={onRefresh} />}
      <CatalogProductsTable
        key={account}
        demoMode={isDemo}
        sourceType="DIRECT_OTTO"
        factoryId={isDemo ? "direct-otto" : undefined}
        factoryName={t("directOtto.title")}
        items={items}
        metrics={metrics}
        onRefresh={onRefresh}
        onTitleSave={handleTitleSave}
        onPriceSave={handlePriceSave}
        onCategorySave={handleCategorySave}
        onDrawerSave={handleDrawerSave}
        onAssignDemoEan={handleAssignEans}
        onApplyAiTitles={handleApplyAiTitles}
        onApplyAiAttributes={() => showToast(tr("Атрибуты проверены по снимку OTTO.", "Attributes checked against OTTO snapshot."))}
        onApplyAiCategories={() => showToast(tr("Категории проверены по каталогу OTTO.", "Categories checked against OTTO catalog."))}
        onSyncFromOtto={handleSyncFromOtto}
        onMarkNewSeen={handleMarkNewSeen}
        onFetchPortalMedia={handleFetchPortalMedia}
        portalMediaBusy={portalBusy}
        showToast={showToast}
        serverPage={!isDemo && hasLoaded && serverData ? { ...serverData.page, over70Count: serverData.metrics?.over70Count ?? 0, categories: serverData.metrics?.categories ?? [] } : undefined}
        serverLoading={loading || Boolean(error)}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onLoadMore={() => void loadMore()}
        onLoadAll={() => void loadAll()}
        onServerFiltersChange={updateServerFilters}
        onServerPageChange={setServerPage}
      />

      {isPortalModalOpen && (
        <div
          className="drip-modal-backdrop"
          onClick={() => {
            if (!savingCsv) setIsPortalModalOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="portal-media-modal-title"
        >
          <div className="drip-modal-window" onClick={(e) => e.stopPropagation()}>
            <div className="drip-modal-header">
              <div className="drip-header-left">
                <div className="drip-icon-box">
                  <ImageIcon size={20} />
                </div>
                <div>
                  <div className="drip-title-row">
                    <h2 id="portal-media-modal-title" className="drip-title-h2">
                      {t("directOtto.portalModalTitle")}
                    </h2>
                    <span className="drip-account-chip">{account}</span>
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="drip-close-btn"
                onClick={() => setIsPortalModalOpen(false)}
                disabled={savingCsv}
                aria-label={t("common.close")}
              >
                <X size={16} />
              </button>
            </div>

            <div className="drip-modal-body" style={{ padding: 20 }}>
              <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 12 }}>
                {t("directOtto.portalModalDesc")}
              </p>

              <div className="portal-media-help-box">
                <div>
                  <strong>{tr("1. Автоматический способ (Chrome Extension v1.3.5):", "1. Automatic method (Chrome Extension v1.3.5):")}</strong>{" "}
                  {extensionReady
                    ? extensionVersion === "1.3.5"
                      ? tr("расширение v1.3.5 активно — убедитесь, что рядом открыта авторизованная вкладка OTTO Partner Connect (portal.otto.market), и нажмите «Повторить через расширение».", "extension v1.3.5 is active — make sure an authenticated OTTO Partner Connect tab (portal.otto.market) is open alongside this page and click \"Retry via extension\".")
                      : tr(`обнаружена устаревшая версия расширения (${extensionVersion || "< 1.3.3"}) — скачайте архив v1.3.5 ниже, замените файлы расширения, нажмите ↻ в chrome://extensions и обновите эту страницу (F5).`, `outdated extension detected (${extensionVersion || "< 1.3.3"}) — download v1.3.5 below, replace extension files, click ↻ in chrome://extensions, and refresh this page (F5).`)
                    : tr("скачайте и распакуйте расширение v1.3.5 в chrome://extensions (Developer mode → Load unpacked), откройте portal.otto.market и обновите эту страницу.", "download and unpack extension v1.3.5 in chrome://extensions (Developer mode → Load unpacked), open portal.otto.market, and refresh this page.")}
                  <div style={{ marginTop: 8 }}>
                    <a
                      href="/restart/ottorestart-extension.zip"
                      download="ottorestart-extension-v1.3.5.zip"
                      className="catalog-action-btn"
                      style={{ display: "inline-flex", textDecoration: "none" }}
                    >
                      {tr("Скачать расширение v1.3.5 (.zip)", "Download extension v1.3.5 (.zip)")}
                    </a>
                  </div>
                </div>
                <div style={{ marginTop: 6 }}>
                  <strong>{tr("2. Запасной способ (CSV):", "2. Fallback method (CSV):")}</strong>{" "}
                  {tr("загрузите CSV, выгруженный F12-скриптом из OTTO Partner Connect, или вставьте его содержимое ниже.", "upload the CSV exported from OTTO Partner Connect via the F12 script, or paste its content below.")}
                </div>
              </div>

              {portalError && (
                <div
                  style={{
                    marginBottom: 12,
                    padding: "10px 12px",
                    borderRadius: 8,
                    background: "var(--status-error-bg)",
                    border: "1px solid var(--status-error-border)",
                    color: "var(--status-error-ink)",
                    fontSize: 12,
                  }}
                >
                  {portalError}
                </div>
              )}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 8, flexWrap: "wrap" }}>
                <label htmlFor="portal-media-csv-input" style={{ fontSize: 12, fontWeight: 600 }}>
                  {t("directOtto.portalPasteLabel")}
                </label>
                <label className="catalog-action-btn" style={{ cursor: "pointer" }}>
                  <Upload size={13} />
                  <span>{tr("Выбрать .csv", "Choose .csv")}</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCsvFileChange}
                    style={{ display: "none" }}
                  />
                </label>
              </div>

              <textarea
                id="portal-media-csv-input"
                rows={7}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                placeholder={'ean,productUuid,position,filename,assetId,url,originalUrl,status,error\n4062292451157,uuid,0,main.jpg,asset123,https://i.otto.de/i/otto/asset123,,ASSET_FOUND,'}
                style={{
                  width: "100%",
                  padding: 10,
                  borderRadius: 8,
                  border: "1px solid var(--color-rule)",
                  background: "var(--color-paper-3)",
                  color: "var(--color-ink)",
                  fontFamily: "monospace",
                  fontSize: 12,
                  boxSizing: "border-box",
                }}
              />

              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, marginTop: 10, fontSize: 12, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={overwriteExisting}
                  onChange={(e) => setOverwriteExisting(e.target.checked)}
                />
                <span>{tr("Перезаписывать уже сохранённое фото товара", "Overwrite existing saved product photo")}</span>
              </label>
            </div>

            <div className="drip-modal-footer" style={{ padding: "14px 20px", display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <button
                type="button"
                className="drip-btn-secondary"
                onClick={() => handleFetchPortalMedia()}
                disabled={portalBusy || savingCsv}
              >
                {portalBusy ? t("directOtto.fetchingPortalMediaBtn") : tr("Повторить через расширение", "Retry via extension")}
              </button>
              <div style={{ display: "flex", gap: 10 }}>
                <button
                  type="button"
                  className="drip-btn-secondary"
                  onClick={() => setIsPortalModalOpen(false)}
                  disabled={savingCsv}
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  className="drip-btn-primary"
                  disabled={savingCsv || !csvText.trim()}
                  onClick={() => void handleSubmitCsv()}
                >
                  {savingCsv ? t("common.loading") : t("directOtto.portalSubmitBtn")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
