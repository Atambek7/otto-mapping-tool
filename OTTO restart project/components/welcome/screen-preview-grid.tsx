"use client";

import Link from "next/link";
import {
  Armchair,
  ArrowRight,
  BookOpen,
  CalendarDays,
  Check,
  Factory,
  Layers,
  Send,
  Settings2,
  ShieldCheck,
  Sofa,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { useLocaleText } from "@/features/i18n";

interface ScreenItem {
  title: string;
  desc: string;
  href: string;
  icon: LucideIcon;
  mockupKind: "afterbuy" | "candidates" | "qc" | "queue";
}

/* 1. Afterbuy Illustration: Stylized catalog miniatures and factory cards */
function AfterbuyIllustration() {
  const { tr } = useLocaleText();
  return (
    <div className="screen-illustration ill-afterbuy" aria-hidden="true">
      <div className="ill-header-strip">
        <span className="ill-strip-badge">
          <Factory size={12} />
          <span>{tr("Каталоги фабрик", "Factory catalogs")}</span>
        </span>
        <span className="ill-strip-pill">Aftercool JV / XL</span>
      </div>

      <div className="ill-afterbuy-cards">
        <div className="ill-mini-factory">
          <div className="ill-factory-icon">
            <Armchair size={13} />
          </div>
          <div className="ill-factory-info">
            <span className="ill-f-name">Elena_S 504014</span>
            <div className="ill-f-meta">
              <span className="pill-3m-mini">3M</span>
              <span>{tr("14 тов.", "14 items")}</span>
            </div>
          </div>
        </div>

        <div className="ill-mini-factory">
          <div className="ill-factory-icon accent">
            <Sofa size={13} />
          </div>
          <div className="ill-factory-info">
            <span className="ill-f-name">Timur_18 503916</span>
            <div className="ill-f-meta">
              <span className="pill-12m-mini">12M</span>
              <span>{tr("38 тов.", "38 items")}</span>
            </div>
          </div>
        </div>

        <div className="ill-mini-factory">
          <div className="ill-factory-icon">
            <Layers size={13} />
          </div>
          <div className="ill-factory-info">
            <span className="ill-f-name">Bemente 504123</span>
            <div className="ill-f-meta">
              <span className="pill-3m-mini">3M</span>
              <span>{tr("21 тов.", "21 items")}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* 2. Candidates 3/12M Illustration: Compact product table with 3M/12M badges and status pills */
function CandidatesIllustration() {
  const { tr } = useLocaleText();
  return (
    <div className="screen-illustration ill-candidates" aria-hidden="true">
      <div className="ill-mini-table">
        <div className="ill-table-head">
          <span>{tr("Товар", "Product")}</span>
          <span>{tr("Период", "Period")}</span>
          <span>{tr("Цена", "Price")}</span>
          <span>{tr("Статус", "Status")}</span>
        </div>

        <div className="ill-table-row">
          <div className="ill-prod-cell">
            <span className="ill-thumb-mini" />
            <span className="ill-p-title">Ecksofa Modern L-Form</span>
          </div>
          <div>
            <span className="pill-3m-mini">3M</span>
          </div>
          <span className="ill-price-val">839,99 €</span>
          <div>
            <span className="ill-status-pill green">{tr("Готово", "Ready")}</span>
          </div>
        </div>

        <div className="ill-table-row">
          <div className="ill-prod-cell">
            <span className="ill-thumb-mini" />
            <span className="ill-p-title">Esstisch Massivholz Dunkel</span>
          </div>
          <div>
            <span className="pill-12m-mini">12M</span>
          </div>
          <span className="ill-price-val">1 184,99 €</span>
          <div>
            <span className="ill-status-pill amber">{tr("ИИ-назв.", "AI title")}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* 3. Quality Control Illustration: Checklist with checkmarks, glowing shield, and validation pills */
function QualityControlIllustration() {
  const { tr } = useLocaleText();
  return (
    <div className="screen-illustration ill-qc" aria-hidden="true">
      <div className="ill-qc-layout">
        <div className="ill-qc-badge-box">
          <div className="ill-qc-shield">
            <ShieldCheck size={22} strokeWidth={2.4} />
          </div>
          <span className="ill-qc-score">100% QC</span>
          <span className="ill-qc-sub">{tr("Проверено", "Verified")}</span>
        </div>

        <div className="ill-qc-checklist">
          <div className="ill-qc-item">
            <div className="ill-check-dot">
              <Check size={10} strokeWidth={3} />
            </div>
            <span className="ill-qc-label">{tr("Заголовок OTTO", "OTTO Title")}</span>
            <span className="ill-qc-tag green">{tr("≤ 70 симв.", "≤ 70 chars")}</span>
          </div>

          <div className="ill-qc-item">
            <div className="ill-check-dot">
              <Check size={10} strokeWidth={3} />
            </div>
            <span className="ill-qc-label">{tr("Категория", "Category")}</span>
            <span className="ill-qc-tag blue">OTTO Verified</span>
          </div>

          <div className="ill-qc-item">
            <div className="ill-check-dot">
              <Check size={10} strokeWidth={3} />
            </div>
            <span className="ill-qc-label">{tr("Характеристики", "Attributes")}</span>
            <span className="ill-qc-tag amber">{tr("8/8 заполнены", "8/8 filled")}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

/* 4. Queue / Scheduler Illustration: Timeline with scheduled batches, rate and status blocks */
function QueueIllustration() {
  const { tr } = useLocaleText();
  return (
    <div className="screen-illustration ill-queue" aria-hidden="true">
      <div className="ill-timeline-header">
        <div className="ill-timeline-title">
          <CalendarDays size={12} />
          <span>{tr("График Drip Feed", "Drip Feed Schedule")}</span>
        </div>
        <span className="ill-timeline-rate">
          <Zap size={10} /> {tr("10 тов. / час", "10 items / hr")}
        </span>
      </div>

      <div className="ill-timeline-track">
        <div className="ill-time-markers">
          <span>10:00</span>
          <span>12:00</span>
          <span>14:00</span>
          <span>16:00</span>
        </div>

        <div className="ill-timeline-blocks">
          <div className="ill-slot done" title={tr("Партия #14 — Отправлено", "Batch #14 — Sent")}>
            <span className="slot-label">{tr("День 1 (25)", "Day 1 (25)")}</span>
          </div>

          <div className="ill-slot active" title={tr("Drip Feed #15 — В процессе", "Drip Feed #15 — Running")}>
            <span className="slot-label">{tr("Drip Feed День 2", "Drip Feed Day 2")}</span>
          </div>

          <div className="ill-slot pending" title={tr("Партия #16 — Запланировано", "Batch #16 — Scheduled")}>
            <span className="slot-label">{tr("День 3", "Day 3")}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ScreenPreviewGrid() {
  const { tr } = useLocaleText();
  const screens: ScreenItem[] = [
    {
      title: tr("Товары Afterbuy", "Afterbuy Products"),
      desc: tr("Каталоги фабрик и единая таблица товаров 3/12M.", "Factory catalogs and unified 3/12M product table."),
      href: "/afterbuy",
      icon: Factory,
      mockupKind: "afterbuy",
    },
    {
      title: tr("Напрямую из ОТТО", "Direct OTTO"),
      desc: tr("Снятые позиции OTTO и оптимизация карточек.", "Delisted OTTO items and listing optimization."),
      href: "/direct-otto",
      icon: Send,
      mockupKind: "candidates",
    },
    {
      title: "OTTO Library",
      desc: tr("Библиотека связей и пул свободных EAN.", "EAN link library and available EAN pool."),
      href: "/library",
      icon: BookOpen,
      mockupKind: "qc",
    },
    {
      title: tr("Настройки", "Settings"),
      desc: tr("Конфигурация аккаунтов JV/XL и интеграций.", "JV/XL account and integration configuration."),
      href: "/settings",
      icon: Settings2,
      mockupKind: "queue",
    },
  ];

  return (
    <section className="welcome-screens-section" aria-labelledby="screens-title">
      <div className="section-title-wrap">
        <h3 id="screens-title" className="section-heading-title">
          {tr("Основные экраны системы", "Core system screens")}
        </h3>
        <p className="section-heading-subtitle">
          {tr("Ключевые разделы OTTO Restart, с которых стоит начать работу.", "Key OTTO Restart sections to start working with.")}
        </p>
      </div>

      <div className="screens-preview-grid">
        {screens.map((screen) => {
          const Icon = screen.icon;
          return (
            <Link
              key={screen.href}
              href={screen.href}
              className="screen-nav-card"
              title={`${tr("Перейти в раздел:", "Open section:")} ${screen.title}`}
            >
              {/* Dynamic Screen UI Illustration */}
              {screen.mockupKind === "afterbuy" && <AfterbuyIllustration />}
              {screen.mockupKind === "candidates" && <CandidatesIllustration />}
              {screen.mockupKind === "qc" && <QualityControlIllustration />}
              {screen.mockupKind === "queue" && <QueueIllustration />}

              {/* Card Meta Content */}
              <div className="screen-card-content">
                <div className="screen-card-topline">
                  <h4 className="screen-card-title">
                    <Icon size={16} strokeWidth={2} style={{ color: "var(--accent)" }} />
                    <span>{screen.title}</span>
                  </h4>
                  <ArrowRight size={15} className="screen-card-arrow" />
                </div>
                <p className="screen-card-desc">{screen.desc}</p>
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
