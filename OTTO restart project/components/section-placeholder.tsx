"use client";

import { ArrowUpRight, Construction } from "lucide-react";
import { useLocaleText } from "@/features/i18n";

export function SectionPlaceholder({
  eyebrow,
  title,
  description,
}: {
  eyebrow: string;
  title: string;
  description: string;
}) {
  const { tr } = useLocaleText();
  return (
    <section className="page-section">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{eyebrow}</div>
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        <span className="phase-chip"><span /> {tr("Фаза 1 · интерфейс", "Phase 1 · interface")}</span>
      </div>
      <div className="empty-panel">
        <div className="empty-icon"><Construction size={22} /></div>
        <div>
          <h2>{tr("Раздел подготовлен", "Section prepared")}</h2>
          <p>{tr("Подключение данных и действия появятся на следующих этапах. Сейчас этот экран ничего не меняет в OTTO.", "Data wiring and actions will be added in upcoming stages. This screen makes no changes in OTTO.")}</p>
        </div>
        <ArrowUpRight className="empty-arrow" size={18} />
      </div>
    </section>
  );
}
