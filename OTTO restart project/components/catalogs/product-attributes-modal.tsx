"use client";

import {
  Check,
  CloudDownload,
  Copy,
  ExternalLink,
  Layers3,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import type { CatalogProductItem } from "@/features/catalogs/types";
import { formatPriceEur } from "@/features/catalogs/service";
import { useLocaleText } from "@/features/i18n";

interface ProductAttributesModalProps {
  product: CatalogProductItem | null;
  onClose: () => void;
  onSyncProduct?: (id: string) => void;
  onAiAttributes?: (id: string) => void;
}

export function ProductAttributesModal({
  product,
  onClose,
  onSyncProduct,
  onAiAttributes,
}: ProductAttributesModalProps) {
  const { tr } = useLocaleText();
  if (!product) return null;

  const targetPriceConfirmed = product.targetPriceStatus === "CALCULATED" && product.restartPriceCents !== undefined;

  const attributesList = Object.entries(product.attributes).filter(
    ([_, val]) => val !== undefined && val !== ""
  );

  return (
    <div className="product-modal-backdrop" onClick={onClose} role="dialog" aria-modal="true">
      <div className="product-modal-dialog" onClick={(e) => e.stopPropagation()}>
        {/* Header */}
        <div className="product-modal-header">
          <div className="modal-header-info">
            <span className="modal-header-tag">
              {product.isSyncedWithOtto ? (
                <span className="sync-status-badge badge-synced">
                  <CloudDownload size={13} /> {tr("DEMO: пример отмечен синхронизированным", "DEMO: sample marked as synced")}
                </span>
              ) : product.hasAiAttributes ? (
                <span className="sync-status-badge badge-ai">
                  <Sparkles size={13} /> {tr("Атрибуты сформированы ИИ", "AI-generated attributes")}
                </span>
              ) : (
                <span className="sync-status-badge badge-pending">
                  {tr("Требуется синхронизация атрибутов", "Attributes sync required")}
                </span>
              )}
            </span>
            <h2 className="modal-product-title">{product.title}</h2>
            <div className="modal-product-meta">
              <span>EAN: <strong>{product.ean}</strong></span>
              <span>·</span>
              <span>{tr("Фабрика:", "Factory:")} <strong>{product.factoryName || product.factoryId || tr("Прямая выгрузка", "Direct feed")}</strong></span>
              <span>·</span>
              <span>{tr("Аккаунт:", "Account:")} <strong>{product.account}</strong></span>
            </div>
          </div>

          <button
            type="button"
            className="modal-close-btn"
            onClick={onClose}
            aria-label={tr("Закрыть модальное окно", "Close modal")}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body Content */}
        <div className="product-modal-body">
          {/* Top Banner if synced with OTTO */}
          {product.isSyncedWithOtto && (
            <div className="otto-sync-banner">
              <div className="sync-banner-icon">
                <CloudDownload size={20} />
              </div>
              <div className="sync-banner-text">
                <strong>{tr("DEMO: показан пример данных карточки", "DEMO: sample product data shown")}</strong>
                <p>
                  {tr(
                    `Категория и ${attributesList.length} атрибутов взяты из локального примера. Запрос к OTTO не выполнялся.`,
                    `Category and ${attributesList.length} attributes are taken from local sample data. No OTTO request was made.`,
                  )}
                </p>
              </div>
            </div>
          )}

          {/* Category Section */}
          <div className="modal-section">
            <div className="modal-section-title">
              <Tag size={15} />
              <span>{tr("Категория OTTO", "OTTO category")}</span>
            </div>
            <div className="modal-category-box">
              <span className="category-hierarchy">
                {product.category || tr("Без категории", "No category")}
              </span>
              {product.isSyncedWithOtto && (
                <span className="verified-otto-pill">
                  <Check size={12} /> OTTO Verified
                </span>
              )}
            </div>
          </div>

          {/* Attributes Grid */}
          <div className="modal-section">
            <div className="modal-section-title">
              <SlidersHorizontal size={15} />
              <span>{tr("Характеристики и атрибуты", "Specifications & attributes")} ({attributesList.length})</span>
            </div>

            <div className="attributes-grid">
              {attributesList.length > 0 ? (
                attributesList.map(([key, val]) => (
                  <div className="attribute-card" key={key}>
                    <span className="attribute-key">{key}</span>
                    <strong className="attribute-val">{val}</strong>
                  </div>
                ))
              ) : (
                <div className="attributes-empty">
                  <p>{tr("Атрибуты ещё не заполнены. Нажмите «Синхронизация с ОТТО» или «Ai attributes».", "Attributes are not populated yet. Click \"Sync from OTTO\" or \"AI attributes\".")}</p>
                </div>
              )}
            </div>
          </div>

          {/* Pricing & Restart Context */}
          <div className="modal-section">
            <div className="modal-section-title">
              <Layers3 size={15} />
              <span>{tr("Контекст Restart 3/12M", "Restart 3/12M context")}</span>
            </div>
            <div className="restart-context-row">
              <div className="context-item">
                <span className="context-label">{tr("Базовая цена", "Base price")}</span>
                <strong className="context-val">OTTO {product.ottoSourcePriceCents == null ? "—" : formatPriceEur(product.ottoSourcePriceCents)}</strong>
                {product.aftercoolSourcePriceCents != null && <small>Aftercool {formatPriceEur(product.aftercoolSourcePriceCents)}</small>}
              </div>
              <div className="context-item">
                <span className="context-label">{tr("Цена Restart", "Restart price")}</span>
                <strong className="context-val color-green">
                  {targetPriceConfirmed
                    ? `${formatPriceEur(product.restartPriceCents!)} (${product.account === "JV" ? "-10 €" : "-20 €"}, ${tr("затем ,99", "then .99")})`
                    : tr("Не подтверждена", "Not confirmed")}
                </strong>
              </div>
              <div className="context-item">
                <span className="context-label">{tr("Период деактивации", "Deactivation period")}</span>
                <span className={`period-pill ${product.period === "3M" ? "pill-3m" : "pill-12m"}`}>
                  {product.period} ({product.errorCode})
                </span>
              </div>
              <div className="context-item">
                <span className="context-label">{tr("Статус готовности", "Readiness status")}</span>
                <span className="status-pill status-ready">
                  {product.status === "READY" ? tr("Готов к публикации", "Ready to publish") : product.status}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="product-modal-footer">
          <div className="modal-footer-left">
            <button
              type="button"
              className="modal-action-btn btn-ai"
              onClick={() => onAiAttributes && onAiAttributes(product.id)}
            >
              <Sparkles size={14} />
              {tr("Перегенерировать через ИИ", "Regenerate with AI")}
            </button>

            <button
              type="button"
              className="modal-action-btn btn-sync"
              onClick={() => onSyncProduct && onSyncProduct(product.id)}
            >
              <RefreshCw size={14} />
              {tr("Синхронизировать с ОТТО", "Sync with OTTO")}
            </button>
          </div>

          <button
            type="button"
            className="modal-btn-close"
            onClick={onClose}
          >
            {tr("Закрыть", "Close")}
          </button>
        </div>
      </div>
    </div>
  );
}
