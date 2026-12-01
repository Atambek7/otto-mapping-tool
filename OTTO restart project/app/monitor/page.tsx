import type { Metadata } from "next";
import { WorkMonitorView } from "@/components/catalogs/work-monitor-view";

export const metadata: Metadata = {
  title: "Мониторинг работы",
  description: "Фабрики и каталоги OttoRestart с начатой подготовкой, Drip Feed или публикациями",
};

export default function WorkMonitorPage() {
  return <WorkMonitorView />;
}
