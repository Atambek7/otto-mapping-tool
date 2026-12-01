"use client";

import { Database } from "lucide-react";
import { usePathname } from "next/navigation";
import { useLocaleText } from "@/features/i18n";
import { getOttoRestartMode, isOttoRestartDemoMode, type OttoRestartDemoTab } from "@/features/runtime-mode";

export function ApiConnectionStatus() {
  const { tr } = useLocaleText();
  const pathname = usePathname();
  const mode = getOttoRestartMode();
  const path = pathname.replace(/^\/restart(?=\/|$)/, "") || "/";
  let demoTab: OttoRestartDemoTab | undefined;
  if (path === "/discover") demoTab = "discover";
  else if (path === "/afterbuy" || path.startsWith("/afterbuy/")) demoTab = "afterbuy";
  else if (path === "/direct-otto") demoTab = "direct-otto";
  else if (path === "/library") demoTab = "library";
  const localDemo = mode === "DEMO" || (demoTab ? isOttoRestartDemoMode(demoTab) : false);
  const label = localDemo ? tr("Локальный режим", "Local Mode") : mode;
  return (
    <div
      className="connection-state"
      title={localDemo
        ? tr("Демо-данные локальные; OTTO/Aftercool API не вызываются.", "Demo data is local; OTTO/Aftercool APIs are not called.")
        : tr("Режим OttoRestart: ", "OttoRestart Mode: ") + mode}
    >
      <Database size={13} />
      <span>{label}</span>
    </div>
  );
}
