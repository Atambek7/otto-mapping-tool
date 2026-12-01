"use client";

import Link from "next/link";
import { Check, ClipboardCheck, Layers3, PackageSearch, Workflow } from "lucide-react";
import { useLocaleText } from "@/features/i18n";

export type RestartStage = "candidates" | "batches" | "quality" | "queue";

export function WorkflowStepper({ active }: { active: RestartStage }) {
  const { tr } = useLocaleText();
  const stages = [
    { id: "candidates", label: tr("Кандидаты", "Candidates"), href: "/review", icon: PackageSearch },
    { id: "batches", label: tr("Партия Restart", "Restart batch"), href: "/batches", icon: Layers3 },
    { id: "quality", label: "Quality Control", href: "/quality-control", icon: ClipboardCheck },
    { id: "queue", label: tr("Очередь", "Queue"), href: "/queue", icon: Workflow },
  ] as const;
  return <nav className="workflow-stepper" aria-label={tr("Этапы Restart", "Restart stages")}>
    {stages.map(({ id, label, href, icon: Icon }, index) => {
      const current = id === active;
      const previous = stages.findIndex((stage) => stage.id === active) > index;
      const className = `workflow-step${current ? " current" : ""}${previous ? " complete" : ""}`;
      const content = <><span className="workflow-step-icon">{previous ? <Check size={15} /> : <Icon size={15} />}</span><span>{label}</span></>;
      if (id === "quality") {
        return <span className={className} aria-current={current ? "step" : undefined} title={tr("Автоматическая проверка выполняется внутри Drip Feed", "Automatic verification runs inside Drip Feed")} key={id}>{content}</span>;
      }
      return <Link className={className} href={href} aria-current={current ? "step" : undefined} key={id}>{content}</Link>;
    })}
  </nav>;
}
