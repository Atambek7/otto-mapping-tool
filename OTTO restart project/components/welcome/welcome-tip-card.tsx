"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Lightbulb, X } from "lucide-react";
import { useLocaleText } from "@/features/i18n";

export function WelcomeTipCard() {
  const { tr } = useLocaleText();
  const [dismissed, setDismissed] = useState(false);

  if (dismissed) {
    return (
      <div style={{ display: "flex", justifyContent: "flex-end", paddingTop: "8px" }}>
        <button
          type="button"
          className="tip-collapsed-pill"
          onClick={() => setDismissed(false)}
          title={tr("Показать блок советов", "Show tip card")}
        >
          <Lightbulb size={14} />
          <span>{tr("Показать совет", "Show tip")}</span>
        </button>
      </div>
    );
  }

  return (
    <aside className="welcome-tip-card" role="complementary" aria-labelledby="tip-title">
      <div className="tip-card-header">
        <div className="tip-icon-title">
          <div className="tip-badge-icon">
            <Lightbulb size={17} strokeWidth={2.4} />
          </div>
          <h4 id="tip-title" className="tip-header-title">
            {tr("Совет", "Tip")}
          </h4>
        </div>

        <button
          type="button"
          className="tip-close-btn"
          onClick={() => setDismissed(true)}
          title={tr("Скрыть совет", "Hide tip")}
          aria-label={tr("Скрыть совет", "Hide tip")}
        >
          <X size={15} />
        </button>
      </div>

      <p className="tip-main-text">
        {tr(
          "Начните с раздела «Товары Afterbuy» или «Товары напрямую из OTTO», чтобы отфильтровать карточки 3/12 месяцев и настроить Drip Feed.",
          "Start in \"Afterbuy Products\" or \"Direct OTTO Products\" to filter 3/12M items and configure Drip Feed.",
        )}
      </p>

      <div className="tip-checklist">
        <div className="tip-check-item">
          <div className="tip-check-icon">
            <Check size={11} strokeWidth={3} />
          </div>
          <span>{tr("Ознакомьтесь с основными разделами.", "Explore the core sections.")}</span>
        </div>

        <div className="tip-check-item">
          <div className="tip-check-icon">
            <Check size={11} strokeWidth={3} />
          </div>
          <span>{tr("Используйте OTTO Library для работы с данными.", "Use OTTO Library to manage identifier links and data.")}</span>
        </div>

        <div className="tip-check-item">
          <div className="tip-check-icon">
            <Check size={11} strokeWidth={3} />
          </div>
          <span>{tr("Проверяйте товары перед публикацией.", "Review products before publishing.")}</span>
        </div>
      </div>

      <Link href="/afterbuy" className="tip-cta-btn">
        <span>{tr("Перейти к каталогам Afterbuy", "Go to Afterbuy Catalogs")}</span>
        <ArrowRight size={14} />
      </Link>
    </aside>
  );
}
