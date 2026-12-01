import type { Metadata } from "next";
import { DemoHistoryWorkspace } from "@/components/demo/history-workspace";
import { RestartHistoryWorkspace } from "@/components/restart-history-workspace";
import { LocalizedPageHeading } from "@/components/localized-page-heading";
import { RuntimeModeGate } from "@/components/runtime-mode-gate";
import { getOttoRestartMode, isOttoRestartDemoMode } from "@/features/runtime-mode";

export const metadata: Metadata = { title: "История" };

export default function HistoryPage() {
  const mode = getOttoRestartMode();
  if (mode === "PRODUCTION" || mode === "TEST") return <section className="page-section">
    <LocalizedPageHeading
      eyebrowRu="ДАННЫЕ"
      eyebrowEn="DATA"
      titleRu="История OttoRestart"
      titleEn="OttoRestart History"
      descRu="События backend отдельно по выбранному аккаунту."
      descEn="Backend events scoped by selected account."
      chipRu="API · production"
      chipEn="API · production"
    />
    <RestartHistoryWorkspace />
  </section>;
  if (mode !== "DEMO" && !isOttoRestartDemoMode()) return <RuntimeModeGate title="История недоступна" />;
  return <section className="page-section">
    <LocalizedPageHeading
      eyebrowRu="ДАННЫЕ"
      eyebrowEn="DATA"
      titleRu="История OttoRestart"
      titleEn="OttoRestart History"
      descRu="Журнал действий в текущей demo-сессии."
      descEn="Action log for the current demo session."
      chipRu="DEMO · session audit"
      chipEn="DEMO · session audit"
    />
    <DemoHistoryWorkspace />
  </section>;
}
