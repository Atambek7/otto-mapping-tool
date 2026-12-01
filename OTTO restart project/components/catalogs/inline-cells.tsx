"use client";

import React, { useState, useRef, useEffect } from "react";
import { Check, Edit2, Loader2, Search, Tag, X } from "lucide-react";
import type { RestartAccount } from "@/features/api/types";
import { useLocaleText } from "@/features/i18n";
import { MAX_PREPARED_TITLE_CODEPOINTS, titleCodePointLength } from "@/features/catalogs/title-policy";
import {
  calculateRestartPriceCents,
  formatPriceEur,
} from "@/features/catalogs/service";

// ============================================================================
// 1. INLINE TITLE CELL
// ============================================================================
interface InlineTitleCellProps {
  title: string;
  onSave: (newTitle: string) => void;
  onOpenDrawer?: () => void;
  readOnly?: boolean;
  titleOrigin?: "SOURCE" | "DRAFT" | "PREPARED";
  className?: string;
}

export const InlineTitleCell = React.memo(function InlineTitleCell({
  title,
  onSave,
  onOpenDrawer,
  readOnly = false,
  titleOrigin = "PREPARED",
  className = "",
}: InlineTitleCellProps) {
  const { tr } = useLocaleText();
  const [isEditing, setIsEditing] = useState(false);
  const [value, setValue] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isEditing) {
      setValue(title);
    }
  }, [title, isEditing]);

  useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isEditing]);

  const currentLen = titleCodePointLength(value.trim());
  const isExceeded = currentLen > MAX_PREPARED_TITLE_CODEPOINTS;

  function handleSave() {
    const clean = value.trim();
    if (!clean) {
      setValue(title);
      setIsEditing(false);
      return;
    }
    if (clean !== title) {
      onSave(clean);
    }
    setIsEditing(false);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSave();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setValue(title);
      setIsEditing(false);
    }
  }

  if (isEditing) {
    return (
      <div
        className={`inline-edit-wrap inline-title-editing ${className}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="inline-input-group">
          <input
            ref={inputRef}
            type="text"
            className={`inline-text-input ${isExceeded ? "input-exceeded" : ""}`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={handleSave}
            placeholder={tr("Название товара...", "Product title...")}
          />
          <span
            className={`inline-char-badge ${isExceeded ? "badge-exceeded" : "badge-valid"}`}
            title={
              isExceeded
                ? tr(
                    `Подготовленное название OttoRestart длиннее внутреннего лимита 70 символов на ${currentLen - MAX_PREPARED_TITLE_CODEPOINTS}.`,
                    `Prepared OttoRestart title exceeds the 70-char internal limit by ${currentLen - MAX_PREPARED_TITLE_CODEPOINTS}.`,
                  )
                : tr(
                    "Подготовленное название в пределах внутреннего лимита OttoRestart.",
                    "Prepared title is within the internal OttoRestart limit.",
                  )
            }
          >
            {currentLen}/70
          </span>
        </div>

        <div className="inline-edit-actions">
          <button
            type="button"
            className="inline-save-btn"
            onMouseDown={(e) => {
              e.preventDefault();
              handleSave();
            }}
            title={tr("Сохранить (Enter)", "Save (Enter)")}
            aria-label={tr("Сохранить название", "Save title")}
          >
            <Check size={13} />
          </button>
          <button
            type="button"
            className="inline-cancel-btn"
            onMouseDown={(e) => {
              e.preventDefault();
              setValue(title);
              setIsEditing(false);
            }}
            title={tr("Отмена (Esc)", "Cancel (Esc)")}
            aria-label={tr("Отменить редактирование", "Cancel editing")}
          >
            <X size={13} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`prod-title-cell ${className}`}>
      <span
        className="prod-title-text"
        title={`${title} ${tr("(нажмите для открытия карточки)", "(click to open product details)")}`}
        onClick={onOpenDrawer}
      >
        {title}
      </span>

      <span
        className={`char-len-badge ${titleOrigin === "SOURCE" ? "badge-source" : isExceeded ? "badge-exceeded" : "badge-valid"}`}
        title={
          titleOrigin === "SOURCE"
            ? tr(
                `Исходное название: ${currentLen} символов. Оно хранится отдельно; при подготовке будет создана отдельная проверенная версия до 70 символов.`,
                `Source title: ${currentLen} chars. Stored separately; a validated version up to 70 chars will be created during preparation.`,
              )
            : isExceeded
              ? tr(
                  `Подготовленное название OttoRestart: ${currentLen}/70 символов. Подготовка/QC блокируется до исправления.`,
                  `Prepared OttoRestart title: ${currentLen}/70 chars. Preparation/QC is blocked until fixed.`,
                )
              : tr(
                  `Подготовленное название OttoRestart: ${currentLen}/70 символов.`,
                  `Prepared OttoRestart title: ${currentLen}/70 chars.`,
                )
        }
      >
        {titleOrigin === "SOURCE" ? `${currentLen} ${tr("исходное", "source")}` : `(${currentLen}/70)`}
      </span>

      {!readOnly ? <button
        type="button"
        className="inline-pencil-btn"
        onClick={(e) => {
          e.stopPropagation();
          setIsEditing(true);
        }}
        title={tr("Редактировать название прямо в строке", "Edit title inline")}
        aria-label={tr("Редактировать название", "Edit title")}
      >
        <Edit2 size={12} />
      </button> : null}
    </div>
  );
});

// ============================================================================
// 2. INLINE PRICE CELL
// ============================================================================
interface InlinePriceCellProps {
  oldStandardPriceCents: number;
  account: RestartAccount;
  onSavePriceCents: (newCents: number) => void;
  readOnly?: boolean;
  priceAvailable?: boolean;
  className?: string;
}

export const InlinePriceCell = React.memo(function InlinePriceCell({
  oldStandardPriceCents,
  account,
  onSavePriceCents,
  readOnly = false,
  priceAvailable = true,
  className = "",
}: InlinePriceCellProps) {
  const { tr } = useLocaleText();
  const [isEditing, setIsEditing] = useState(false);
  const currentEur = (oldStandardPriceCents / 100).toFixed(2);
  const [inputValue, setInputValue] = useState(currentEur);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isEditing) {
      setInputValue((oldStandardPriceCents / 100).toFixed(2));
    }
  }, [oldStandardPriceCents, isEditing]);

  useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [isEditing]);

  function handleSave() {
    const raw = inputValue.replace(",", ".").trim();
    const num = parseFloat(raw);
    if (isNaN(num) || num <= 0) {
      setInputValue(currentEur);
      setIsEditing(false);
      return;
    }
    const cents = Math.round(num * 100);
    if (cents !== oldStandardPriceCents) {
      onSavePriceCents(cents);
    }
    setIsEditing(false);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSave();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setInputValue(currentEur);
      setIsEditing(false);
    }
  }

  if (isEditing) {
    return (
      <div
        className={`inline-edit-wrap inline-price-editing ${className}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="inline-price-input-box">
          <input
            ref={inputRef}
            type="text"
            className="inline-price-input"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onBlur={handleSave}
            placeholder="0.00"
          />
          <span className="price-currency-tag">€</span>
        </div>

        <button
          type="button"
          className="inline-save-btn"
          onMouseDown={(e) => {
            e.preventDefault();
            handleSave();
          }}
          title={tr("Сохранить цену (Enter)", "Save price (Enter)")}
        >
          <Check size={13} />
        </button>
      </div>
    );
  }

  if (readOnly) return <div className={`prod-price-cell ${className}`}><span className="prod-price-main">{priceAvailable ? formatPriceEur(oldStandardPriceCents) : tr("Цена не подтверждена", "Price unverified")}</span></div>;

  return (
    <div
      className={`prod-price-cell ${className}`}
      onClick={(e) => {
        e.stopPropagation();
        setIsEditing(true);
      }}
      title={tr("Нажмите, чтобы изменить цену", "Click to edit price")}
    >
      <span className="prod-price-main">
        {priceAvailable || oldStandardPriceCents > 0 ? formatPriceEur(oldStandardPriceCents) : tr("Задать цену", "Set price")}
        <Edit2 size={11} className="price-hover-pencil" />
      </span>
    </div>
  );
});

// ============================================================================
// 3. INLINE CATEGORY CELL
// ============================================================================
interface InlineCategoryCellProps {
  category: string;
  isSyncedWithOtto?: boolean;
  hasAiCategory?: boolean;
  categoriesList?: string[];
  onSearchCategories?: (query: string, signal: AbortSignal) => Promise<string[]>;
  onSaveCategory: (newCategory: string) => void;
  readOnly?: boolean;
  className?: string;
}

const DEFAULT_CATEGORIES = [
  "Esstische",
  "Couchtische",
  "Stühle & Sessel",
  "Schreibtische",
  "Kommoden & Sideboards",
  "Kleiderschränke",
  "Betten & Matratzen",
  "Regale & Raumteiler",
  "TV- & Mediamöbel",
  "Gartenmöbel",
  "Polstermöbel",
];

export const InlineCategoryCell = React.memo(function InlineCategoryCell({
  category,
  isSyncedWithOtto = false,
  hasAiCategory = false,
  categoriesList = DEFAULT_CATEGORIES,
  onSearchCategories,
  onSaveCategory,
  readOnly = false,
  className = "",
}: InlineCategoryCellProps) {
  const { tr } = useLocaleText();
  const [isEditing, setIsEditing] = useState(false);
  const [search, setSearch] = useState("");
  const [remoteOptions, setRemoteOptions] = useState<string[] | null>(null);
  const [searchingRemote, setSearchingRemote] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isEditing) {
      inputRef.current?.focus();
    } else {
      setRemoteOptions(null);
      setSearchingRemote(false);
    }
  }, [isEditing]);

  useEffect(() => {
    if (!isEditing || !onSearchCategories) return;
    const trimmed = search.trim();
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearchingRemote(true);
      void onSearchCategories(trimmed, controller.signal)
        .then((results) => {
          if (!controller.signal.aborted) {
            setRemoteOptions(results);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setRemoteOptions(null);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setSearchingRemote(false);
          }
        });
    }, trimmed ? 180 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isEditing, search, onSearchCategories]);

  // Click outside to close dropdown
  useEffect(() => {
    if (!isEditing) return;
    function handleClickOutside(e: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setIsEditing(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isEditing]);

  const localFiltered = categoriesList.filter((cat) =>
    cat.toLowerCase().includes(search.toLowerCase())
  );
  const filtered = remoteOptions !== null
    ? Array.from(new Set([...remoteOptions, ...localFiltered]))
    : localFiltered;

  if (readOnly) return <div className={`category-cell-stack ${className}`}><span className="category-badge">{category || tr("Без категории", "No category")}</span>{isSyncedWithOtto ? <span className="badge-otto-synced">{tr("Синхр. с ОТТО", "Synced with OTTO")}</span> : null}</div>;

  function handleSelect(cat: string) {
    onSaveCategory(cat);
    setIsEditing(false);
    setSearch("");
  }

  return (
    <div
      ref={containerRef}
      className={`category-cell-stack ${className} ${isEditing ? "category-editing-active" : ""}`}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="category-badge-wrap"
        onClick={() => setIsEditing((prev) => !prev)}
        title={tr("Нажмите, чтобы изменить категорию", "Click to change category")}
      >
        <span className="category-badge">
          {category || tr("Без категории", "No category")}
          <Edit2 size={10} className="category-hover-pencil" />
        </span>
      </div>

      {isSyncedWithOtto ? (
        <span
          className="badge-otto-synced"
          title={tr("Категория и характеристики синхронизированы из OTTO", "Category and attributes synced from OTTO")}
        >
          {tr("Синхр. с ОТТО", "Synced with OTTO")}
        </span>
      ) : hasAiCategory ? (
        <span
          className="badge-ai-assigned"
          title={tr("Категория определена с помощью ИИ", "Category assigned via AI")}
        >
          <Tag size={10} /> {tr("ИИ-категория", "AI Category")}
        </span>
      ) : null}

      {/* Dropdown Combobox */}
      {isEditing && (
        <div className="category-combobox-dropdown">
          <div className="combobox-search-box">
            {searchingRemote ? <Loader2 size={13} className="spin" /> : <Search size={13} />}
            <input
              ref={inputRef}
              type="text"
              placeholder={tr("Поиск категории...", "Search category...")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (search.trim()) {
                    handleSelect(search.trim());
                  }
                } else if (e.key === "Escape") {
                  setIsEditing(false);
                }
              }}
            />
          </div>

          <div className="combobox-options-list">
            {filtered.length > 0 ? (
              filtered.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`combobox-option ${cat === category ? "selected" : ""}`}
                  onClick={() => handleSelect(cat)}
                >
                  <span>{cat}</span>
                  {cat === category && <Check size={13} />}
                </button>
              ))
            ) : (
              <div className="combobox-empty">{tr("Категория не найдена", "Category not found")}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
