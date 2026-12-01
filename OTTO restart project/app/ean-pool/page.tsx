import type { Metadata } from "next";
import { DemoEanPoolWorkspace } from "@/components/demo/ean-pool-workspace";
import { EanPoolWorkspace } from "@/components/ean-pool-workspace";
import { LocalizedPageHeading } from "@/components/localized-page-heading";
import { RuntimeModeGate } from "@/components/runtime-mode-gate";
import { getOttoRestartMode, isOttoRestartDemoMode } from "@/features/runtime-mode";

export const metadata: Metadata = { title: "Пул новых EAN" };

export default function EanPoolPage() {
  const mode = getOttoRestartMode();
  if (mode === "PRODUCTION" || mode === "TEST") return <EanPoolWorkspace />;
  if (mode === "DEMO" || isOttoRestartDemoMode()) return <section className="page-section">
    <LocalizedPageHeading
      eyebrowRu="ДАННЫЕ"
      eyebrowEn="DATA"
      titleRu="Пул новых EAN"
      titleEn="New EAN Pool"
      descRu="Просмотр и тестирование пула синтетических идентификаторов."
      descEn="View and test the synthetic identifier pool."
      chipRu="DEMO · GTIN pool не подключён"
      chipEn="DEMO · GTIN pool disconnected"
    />
    <DemoEanPoolWorkspace />
  </section>;
  return <RuntimeModeGate title="Пул EAN недоступен" />;
}
