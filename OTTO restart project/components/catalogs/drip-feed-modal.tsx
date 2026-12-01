"use client";

import React, { useState } from "react";
import {
  Clock,
  SlidersHorizontal,
  TableProperties,
  AlertCircle,
  X,
  Send,
} from "lucide-react";
import { useRestartAccount } from "@/features/state/restart-account";
import { useLocaleText } from "@/features/i18n";

interface DripFeedModalProps {
  factoryId: string;
  factoryName?: string;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
  selectedEans?: string[];
}

export function DripFeedModal({
  factoryId,
  factoryName,
  isOpen,
  onClose,
  onSuccess,
  selectedEans,
}: DripFeedModalProps) {
  const { tr } = useLocaleText();
  const { account } = useRestartAccount();
  const [days, setDays] = useState<number>(7);
  const [dailyTime, setDailyTime] = useState<string>("08:00");
  const [executorType, setExecutorType] = useState<string>("otto_api");
  const [excludePublished, setExcludePublished] = useState<boolean>(false);
  const [antiCollisionEnabled, setAntiCollisionEnabled] = useState<boolean>(true);
  const [staggerDays, setStaggerDays] = useState<number>(2);

  if (!isOpen) return null;

  return (
    <div
      className="drip-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drip-modal-title"
    >
      <div className="drip-modal-container">
        {/* Header */}
        <div className="drip-modal-header">
          <div className="drip-modal-title-wrap">
            <div className="drip-modal-icon-badge">
              <Clock size={18} />
            </div>
            <div>
              <div className="drip-modal-header-heading">
                <h3 id="drip-modal-title">{tr("Публикация Drip Feed", "Drip Feed publishing")}</h3>
                <span className="drip-queue-account-badge">{account} Möbel</span>
              </div>
              <p className="drip-queue-subtitle">
                {tr("Каталог:", "Catalog:")} <strong>{factoryName || factoryId}</strong>
                {selectedEans && selectedEans.length > 0 && (
                  <span className="drip-selected-badge">
                    {" "}· {tr("выбрано:", "selected:")} {selectedEans.length} {tr("шт.", "pcs.")}
                  </span>
                )}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="drip-queue-close-btn"
            aria-label={tr("Закрыть", "Close")}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="drip-modal-body">
          {/* Strategy & Schedule */}
          <div>
            <div className="drip-section-header">
              <SlidersHorizontal size={14} />
              <span>{tr("Параметры расписания", "Schedule settings")}</span>
            </div>

            <div className="drip-param-grid">
              {/* Duration Days */}
              <div className="drip-param-card">
                <label className="drip-param-label">{tr("Продолжительность (дней)", "Duration (days)")}</label>
                <div className="drip-days-pill-row">
                  {[3, 5, 7, 14].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDays(d)}
                      className={`drip-day-pill ${days === d ? "active" : ""}`}
                    >
                      {d}d
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min="1"
                  max="90"
                  value={days}
                  onChange={(e) =>
                    setDays(Math.max(1, Math.min(90, parseInt(e.target.value) || 1)))
                  }
                  className="drip-input-number"
                  placeholder={tr("Своё число дней", "Custom days")}
                />
              </div>

              {/* Time */}
              <div className="drip-param-card">
                <label className="drip-param-label">{tr("Ежедневное время старта", "Daily start time")}</label>
                <input
                  type="time"
                  value={dailyTime}
                  onChange={(e) => setDailyTime(e.target.value)}
                  className="drip-input-time"
                />
                <span className="drip-param-hint">{tr("Часовой пояс: Europe/Berlin", "Timezone: Europe/Berlin")}</span>
              </div>

              {/* Delivery Channel */}
              <div className="drip-param-card">
                <label className="drip-param-label">{tr("Канал выгрузки", "Delivery channel")}</label>
                <select
                  value={executorType}
                  onChange={(e) => setExecutorType(e.target.value)}
                  className="drip-select-channel"
                >
                  <option value="otto_api">{tr("Прямой OTTO API", "Direct OTTO API")}</option>
                  <option value="batch_file">{tr("Экспортный CSV/ZIP пакет", "CSV/ZIP export package")}</option>
                </select>
                <span className="drip-param-hint">{tr("Отправка карточек с валидацией", "Send validated listings")}</span>
              </div>
            </div>

            {/* Anti-collision protection */}
            <div className="drip-anti-collision-box">
              <label className="drip-checkbox-label">
                <input
                  type="checkbox"
                  checked={antiCollisionEnabled}
                  onChange={(e) => setAntiCollisionEnabled(e.target.checked)}
                />
                <span>{tr("Защита от коллизий между аккаунтами (JV ↔ XL)", "Cross-account collision protection (JV ↔ XL)")}</span>
              </label>

              {antiCollisionEnabled && (
                <div className="drip-stagger-row">
                  <span>{tr("Смещение публикации для одинаковых карточек:", "Publishing stagger for matching listings:")}</span>
                  <div className="drip-stagger-buttons">
                    {[1, 2, 3, 5].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setStaggerDays(d)}
                        className={`stagger-btn ${staggerDays === d ? "active" : ""}`}
                      >
                        {d}{tr("д", "d")}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Distribution Preview */}
          <div>
            <div className="drip-section-header">
              <TableProperties size={14} />
              <span>{tr("Распределение по дням", "Daily distribution")}</span>
            </div>

            <div className="drip-dist-grid">
              <div className="drip-dist-card">
                <span className="label">{tr("Всего товаров", "Total products")}</span>
                <span className="val">24</span>
              </div>
              <div className="drip-dist-card">
                <span className="label">{tr("Готовы к выгрузке", "Ready to publish")}</span>
                <span className="val text-success">24</span>
              </div>
              <div className="drip-dist-card">
                <span className="label">{tr("В среднем в день", "Average per day")}</span>
                <span className="val text-accent">{Math.round(24 / days)} {tr("шт./день", "pcs/day")}</span>
              </div>
              <div className="drip-dist-card">
                <span className="label">{tr("Первый запуск", "First run")}</span>
                <span className="val">{tr("Завтра в", "Tomorrow at")} {dailyTime}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="drip-modal-footer">
          <button type="button" onClick={onClose} className="drip-queue-btn-close">
            {tr("Отмена", "Cancel")}
          </button>
          <button
            type="button"
            onClick={() => {
              onSuccess?.();
              onClose();
            }}
            className="drip-modal-submit-btn"
          >
            <Send size={13} />
            <span>{tr("Создать расписание Drip Feed", "Create Drip Feed schedule")}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
