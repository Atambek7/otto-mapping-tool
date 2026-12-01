"use client";

import type { ReactNode } from "react";
import { FlaskConical } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { useLocaleText } from "@/features/i18n";
import { getOttoRestartMode, isOttoRestartDemoMode } from "@/features/runtime-mode";

export function RuntimeModeGate({
  title,
  children,
  demoEnabled = isOttoRestartDemoMode(),
  showDemoBanner = true,
}: {
  title: string;
  children?: ReactNode;
  demoEnabled?: boolean;
  showDemoBanner?: boolean;
}) {
  const { tr } = useLocaleText();
  if (!demoEnabled) {
    return (
      <ApiState
        kind="unavailable"
        title={title}
        description={tr(
          `Режим ${getOttoRestartMode()}: проверенный источник для этой страницы не подключён. Mock-данные отключены; backend может вернуть UNVERIFIED или NOT_IMPLEMENTED.`,
          `Mode ${getOttoRestartMode()}: no verified source is connected for this page. Mock data is disabled; backend may return UNVERIFIED or NOT_IMPLEMENTED.`,
        )}
      />
    );
  }

  return (
    <>
      {showDemoBanner ? (
        <div className="demo-mode-banner" role="status">
          <FlaskConical size={19} />
          <div>
            <strong>{tr("DEMO · только локальная симуляция", "DEMO · local simulation only")}</strong>
            <span>{tr("Данные и изменения не подтверждены OTTO/Aftercool и не являются production-состоянием.", "Data and edits are not verified by OTTO/Aftercool and do not reflect production state.")}</span>
          </div>
        </div>
      ) : null}
      {children}
    </>
  );
}
