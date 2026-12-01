"use client";

import { useEffect, useState } from "react";
import type { CatalogBulkAction } from "@/features/catalogs/bulk-actions";
import { useLocaleText } from "@/features/i18n";
import {
  Check,
  CheckSquare,
  Clock,
  Database,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Tag,
  X,
  Zap,
} from "lucide-react";

interface ProductSelectionBarProps {
  demoMode?: boolean;
  disabled?: boolean;
  onProductionAction?: (action: CatalogBulkAction) => void;
  selectedCount: number;
  totalCount: number;
  selectionKey?: string;
  clickedActions?: Record<string, boolean>;
  onActionClick?: (actionKey: string) => void;
  onClearSelection: () => void;
  onSelectAll?: () => void;
  onDripFeed?: () => void;
  onApplyDefaults?: () => Promise<void> | void;
  onAssignDemoEan?: () => Promise<void> | void;
  onApplyAiTitles?: () => Promise<void> | void;
  onSyncFromOtto: (reportProgress: (current: number, total: number) => void) => Promise<void> | void;
  onFetchPortalMedia?: () => void;
  portalMediaBusy?: boolean;
  onApplyAiCategories: () => Promise<void> | void;
  onApplyAiAttributes: () => Promise<void> | void;
}

export function ProductSelectionBar({
  demoMode = false,
  disabled = false,
  onProductionAction,
  selectedCount,
  totalCount,
  selectionKey,
  clickedActions: controlledClickedActions,
  onActionClick,
  onClearSelection,
  onSelectAll,
  onDripFeed,
  onApplyDefaults,
  onAssignDemoEan,
  onApplyAiTitles,
  onSyncFromOtto,
  onFetchPortalMedia,
  portalMediaBusy = false,
  onApplyAiCategories,
  onApplyAiAttributes,
}: ProductSelectionBarProps) {
  const { isEn, tr } = useLocaleText();
  const [activeTask, setActiveTask] = useState<{
    label: string;
    current: number;
    total: number;
  } | null>(null);
  const [localClickedActions, setLocalClickedActions] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setLocalClickedActions({});
  }, [selectionKey]);

  useEffect(() => {
    if (selectedCount === 0) {
      setLocalClickedActions({});
    }
  }, [selectedCount]);

  const clickedActions = controlledClickedActions ?? localClickedActions;

  function markClicked(actionKey: string) {
    if (onActionClick) {
      onActionClick(actionKey);
      return;
    }
    if (controlledClickedActions) return;
    setLocalClickedActions((prev) => (prev[actionKey] ? prev : { ...prev, [actionKey]: true }));
  }

  function renderCheck(actionKey: string) {
    return clickedActions[actionKey] ? (
      <span className="selection-btn-check" aria-hidden="true">
        <Check size={12} strokeWidth={3} />
      </span>
    ) : null;
  }

  if (selectedCount === 0 && !activeTask) return null;

  async function runWithProgress(
    label: string,
    actionFn: () => Promise<void> | void
  ) {
    const total = selectedCount;
    setActiveTask({ label, current: 0, total });

    const stepInterval = Math.max(70, Math.floor(800 / (total + 1)));
    let currentStep = 0;

    const intervalId = setInterval(() => {
      currentStep += 1;
      if (currentStep <= total) {
        setActiveTask((prev) => (prev ? { ...prev, current: currentStep } : null));
      }
    }, stepInterval);

    try {
      await Promise.resolve(actionFn());
    } finally {
      clearInterval(intervalId);
      setActiveTask((prev) => (prev ? { ...prev, current: total } : null));
      setTimeout(() => {
        setActiveTask(null);
      }, 400);
    }
  }

  async function runSyncWithActualProgress(
    label: string,
    actionFn: (reportProgress: (current: number, total: number) => void) => Promise<void> | void,
  ) {
    const total = selectedCount;
    setActiveTask({ label, current: 0, total });
    const reportProgress = (current: number, reportedTotal: number) => {
      setActiveTask((previous) => previous ? {
        ...previous,
        total: Math.max(0, reportedTotal),
        current: Math.max(previous.current, Math.min(reportedTotal, current)),
      } : null);
    };
    try {
      await Promise.resolve(actionFn(reportProgress));
    } finally {
      setTimeout(() => setActiveTask(null), 400);
    }
  }

  // PROGRESS STATE
  if (activeTask) {
    const percent =
      activeTask.total > 0
        ? Math.min(100, Math.round((activeTask.current / activeTask.total) * 100))
        : 100;

    return (
      <aside
        className="catalog-selection-bar floating-bar-progress"
        role="progressbar"
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="selection-progress-box">
          <div className="selection-progress-header">
            <div className="progress-title-stack">
              <div className="progress-spinner-wrap">
                <Loader2 size={16} className="spin" />
              </div>
              <div className="progress-labels">
                <span className="progress-action-name">{activeTask.label}</span>
                <span className="progress-action-sub">
                  {tr(
                    `Обработано ${activeTask.current} из ${activeTask.total} товаров`,
                    `Processed ${activeTask.current} of ${activeTask.total} products`,
                  )}
                </span>
              </div>
            </div>

            <div className="progress-percentage-pill">{percent}%</div>
          </div>

          <div className="selection-progress-track">
            <div
              className="selection-progress-bar"
              style={{ width: `${percent}%` }}
            />
          </div>
        </div>
      </aside>
    );
  }

  const itemsWord = isEn
    ? selectedCount === 1
      ? "product"
      : "products"
    : selectedCount % 10 === 1 && selectedCount % 100 !== 11
      ? "товар"
      : selectedCount % 10 >= 2 &&
        selectedCount % 10 <= 4 &&
        (selectedCount % 100 < 10 || selectedCount % 100 >= 20)
        ? "товара"
        : "товаров";

  const totalWord = isEn
    ? totalCount === 1
      ? "product"
      : "products"
    : totalCount % 10 === 1 && totalCount % 100 !== 11
      ? "товара"
      : "товаров";

  return (
    <aside
      className="catalog-selection-bar floating-bar-actions"
      role="region"
      aria-label={tr("Панель массовых действий над выбранными товарами", "Bulk actions bar for selected products")}
    >
      <div className="selection-bar-inner">
        {/* Left Side: Circular Badge & Count Label matching Photo 4 */}
        <div className="selection-bar-info">
          <div className="selection-count-circle" title={`${tr("Выбрано", "Selected")} ${selectedCount} ${itemsWord}`}>
            {selectedCount}
          </div>

          <div className="selection-count-text-block">
            <div className="selection-count-headline">
              {tr("Выбрано:", "Selected:")} <strong>{selectedCount}</strong>
            </div>
            <div className="selection-count-subline">
              {tr("из", "of")} {totalCount} {totalWord}
            </div>
          </div>
        </div>

        <div className="selection-bar-divider" aria-hidden="true" />

        {/* Right Side: Action Buttons in operator workflow order */}
        <div className="selection-bar-actions">
          {/* 1. Синхронизация */}
          <button
            type="button"
            className={`selection-btn btn-action-sync${clickedActions["sync"] ? " is-clicked" : ""}`}
            disabled={disabled}
            onClick={() => {
              markClicked("sync");
              runSyncWithActualProgress(
                tr("Синхронизация карточек с каталогом OTTO...", "Syncing listings with OTTO catalog..."),
                onSyncFromOtto
              );
            }}
            title={tr("Синхронизация: подтянуть актуальные данные и категории из каталога OTTO", "Sync: fetch latest data and categories from OTTO catalog")}
          >
            <Database size={14} className="icon-db" />
            <span>{tr("Синхронизация", "Sync")}</span>
            {renderCheck("sync")}
          </button>

          {/* 2. Defaults */}
          {(demoMode || onProductionAction) ? <button
            type="button"
            className={`selection-btn btn-action-defaults${clickedActions["defaults"] ? " is-clicked" : ""}`}
            disabled={disabled}
            onClick={() => {
              markClicked("defaults");
              if (onProductionAction) {
                onProductionAction("defaults");
              } else {
                runWithProgress(
                  tr("Применение стандартных значений...", "Applying default attributes..."),
                  onApplyDefaults || (() => { })
                );
              }
            }}
            title={demoMode
              ? tr("Применить стандартные параметры фабрики и логистики", "Apply default factory and logistics attributes")
              : tr("Предложить стандартные характеристики выбранного аккаунта", "Propose standard attributes for the selected account")}
          >
            <Zap size={14} className="icon-zap" />
            <span>Defaults</span>
            {renderCheck("defaults")}
          </button> : null}

          {/* 3. AI Атрибуты */}
          {(demoMode || onProductionAction) ? <button
            type="button"
            className={`selection-btn btn-action-ai-attr${clickedActions["ai-attributes"] ? " is-clicked" : ""}`}
            disabled={disabled}
            onClick={() => {
              markClicked("ai-attributes");
              if (onProductionAction) {
                onProductionAction("ai-attributes");
              } else {
                runWithProgress(
                  tr("Генерация атрибутов (материал, габариты, цвет) через ИИ...", "Generating attributes (material, dimensions, color) via AI..."),
                  onApplyAiAttributes
                );
              }
            }}
            title={tr("Сгенерировать обязательные и рекомендуемые характеристики товаров через ИИ", "Generate required and recommended product attributes via AI")}
          >
            <Sparkles size={14} className="icon-sparkles-white" />
            <span>{tr("AI Атрибуты", "AI Attributes")}</span>
            {renderCheck("ai-attributes")}
          </button> : null}

          {/* 4. ИИ-название (count) */}
          {((demoMode && onApplyAiTitles) || onProductionAction) && (
            <button
              type="button"
              className={`selection-btn btn-action-ai-title${clickedActions["ai-title"] ? " is-clicked" : ""}`}
              disabled={disabled}
              onClick={() => {
                markClicked("ai-title");
                if (onProductionAction) {
                  onProductionAction("ai-title");
                } else if (onApplyAiTitles) {
                  runWithProgress(
                    tr(`Генерация ИИ-названий (≤70 симв.) для ${selectedCount} товаров...`, `Generating AI titles (≤70 chars) for ${selectedCount} products...`),
                    onApplyAiTitles
                  );
                }
              }}
              title={tr("Предложить подготовленные названия OttoRestart в пределах внутреннего лимита 70 символов; потребуется проверка", "Propose OttoRestart titles within 70-char limit; review required")}
            >
              <Sparkles size={14} className="icon-sparkles" />
              <span>{tr("ИИ-название", "AI Title")} ({selectedCount})</span>
              {renderCheck("ai-title")}
            </button>
          )}

          {/* 5. Новый EAN (count) */}
          {(demoMode && onAssignDemoEan) || onProductionAction ? (
            <button
              type="button"
              className={`selection-btn btn-action-new-ean${clickedActions["assign-ean"] ? " is-clicked" : ""}`}
              disabled={disabled}
              onClick={() => {
                markClicked("assign-ean");
                if (onProductionAction) {
                  onProductionAction("assign-ean");
                } else if (onAssignDemoEan) {
                  runWithProgress(tr("Назначение условных demo EAN…", "Assigning demo EANs…"), onAssignDemoEan);
                }
              }}
              title={demoMode ? tr("DEMO: назначить условные коды", "DEMO: assign placeholder codes") : tr("Назначить выбранным товарам свободные EAN из пула", "Assign available pool EANs to selected products")}
            >
              <Tag size={14} className="icon-tag-ean" />
              <span>{tr("Новый EAN", "New EAN")} ({selectedCount})</span>
              {renderCheck("assign-ean")}
            </button>
          ) : null}

          {/* 6. AI Категории */}
          {(demoMode || onProductionAction) ? <button
            type="button"
            className={`selection-btn btn-action-ai-cat${clickedActions["ai-category"] ? " is-clicked" : ""}`}
            disabled={disabled}
            onClick={() => {
              markClicked("ai-category");
              if (onProductionAction) {
                onProductionAction("ai-category");
              } else {
                runWithProgress(
                  tr("Определение категорий каталога OTTO через ИИ...", "Detecting OTTO catalog categories via AI..."),
                  onApplyAiCategories
                );
              }
            }}
            title={tr("Определить и назначить точную категорию каталога OTTO для выбранных товаров", "Detect and assign exact OTTO category for selected products")}
          >
            <Sparkles size={14} className="icon-sparkles-orange" />
            <span>{tr("AI Категории", "AI Categories")}</span>
            {renderCheck("ai-category")}
          </button> : null}

          {/* 7. Drip Feed (count) */}
          {onDripFeed && <button
            type="button"
            className={`selection-btn btn-action-drip${clickedActions["drip"] ? " is-clicked" : ""}`}
            disabled={disabled}
            onClick={() => {
              markClicked("drip");
              onDripFeed();
            }}
            title={tr("Создать план Drip Feed для выбранных товаров", "Create Drip Feed plan for selected products")}
          >
            <Clock size={14} /> <span>Drip Feed ({selectedCount})</span>
            {renderCheck("drip")}
          </button>}

          {/* Забрать фото из OTTO Portal (Direct OTTO) */}
          {onFetchPortalMedia && (
            <button
              type="button"
              className={`selection-btn btn-action-portal-media${clickedActions["portal-media"] ? " is-clicked" : ""}`}
              disabled={disabled || portalMediaBusy}
              onClick={() => {
                markClicked("portal-media");
                onFetchPortalMedia();
              }}
              title={tr("Забрать фото из OTTO Portal для выбранных товаров", "Fetch photos from OTTO Portal for selected products")}
            >
              {portalMediaBusy ? (
                <Loader2 size={14} className="spin" />
              ) : (
                <ImageIcon size={14} className="icon-portal-media" />
              )}
              <span>{tr("Забрать фото из OTTO Portal", "Fetch OTTO Portal Photos")}</span>
              {renderCheck("portal-media")}
            </button>
          )}

          {/* Dismiss / Clear Selection Button */}
          <button
            type="button"
            className="selection-close-btn"
            onClick={onClearSelection}
            title={tr("Снять выбор", "Clear selection")}
            aria-label={tr("Снять выбор", "Clear selection")}
          >
            <X size={15} />
          </button>
        </div>
      </div>
    </aside>
  );
}
