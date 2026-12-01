"use client";

import Link from "next/link";
import { ArrowRight, BookOpenText, Factory, Send, type LucideIcon } from "lucide-react";
import { useLocaleText } from "@/features/i18n";

interface StepItem {
  number: number;
  title: string;
  desc: string;
  icon: LucideIcon;
  href: string;
  actionText: string;
}

export function QuickStartSteps() {
  const { tr } = useLocaleText();
  const steps: StepItem[] = [
    {
      number: 1,
      title: tr("Товары Afterbuy", "Afterbuy Products"),
      desc: tr(
        "Откройте каталог фабрики Afterbuy, фильтруйте товары 3/12M, редактируйте цены, категории и атрибуты прямо в таблице.",
        "Open an Afterbuy factory catalog, filter 3/12M items, and edit prices, categories, and attributes inline.",
      ),
      icon: Factory,
      href: "/afterbuy",
      actionText: tr("Открыть Afterbuy", "Open Afterbuy"),
    },
    {
      number: 2,
      title: tr("Напрямую из ОТТО", "Direct OTTO"),
      desc: tr(
        "Работайте со снятыми позициями каталога OTTO, оптимизируйте названия до 70 символов и проверяйте статусы.",
        "Work with delisted OTTO catalog items, optimize titles up to 70 characters, and track statuses.",
      ),
      icon: Send,
      href: "/direct-otto",
      actionText: tr("Открыть каталог OTTO", "Open Direct OTTO"),
    },
    {
      number: 3,
      title: "OTTO Library",
      desc: tr(
        "Контролируйте связи исходных и новых идентификаторов, пул свободных EAN и историю рестарт-событий.",
        "Manage source-to-new identifier links, available EAN pool, and restart operation history.",
      ),
      icon: BookOpenText,
      href: "/library",
      actionText: tr("Перейти в Library", "Open Library"),
    },
  ];

  return (
    <section id="quick-route" className="welcome-quick-route-section" aria-labelledby="quick-route-title">
      <div className="section-title-wrap">
        <h3 id="quick-route-title" className="section-heading-title">
          {tr("Быстрый маршрут", "Quick start")}
        </h3>
        <p className="section-heading-subtitle">
          {tr("Три основных шага для обработки товаров и подготовки их к публикации.", "Three core steps to prepare items for publication.")}
        </p>
      </div>

      <div className="quick-steps-row">
        {steps.map((step) => {
          const Icon = step.icon;
          return (
            <Link
              key={step.number}
              href={step.href}
              className="step-card"
              title={`${tr("Шаг", "Step")} ${step.number}: ${step.title}`}
            >
              <div className="step-topline">
                <div className="step-number-circle">{step.number}</div>
                <div className="step-icon-wrap">
                  <Icon size={18} strokeWidth={2} />
                </div>
              </div>

              <div className="step-body">
                <h4 className="step-title">{step.title}</h4>
                <p className="step-desc">{step.desc}</p>
              </div>

              <span className="step-action-hint">
                <span>{step.actionText}</span>
                <ArrowRight size={13} />
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
