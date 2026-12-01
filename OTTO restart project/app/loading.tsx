"use client";

import { useLocaleText } from "@/features/i18n";
import "./loading.css";

export default function Loading() {
  const { tr } = useLocaleText();
  return (
    <div className="restart-route-loading" role="status" aria-live="polite">
      <span className="restart-route-loading-spinner" aria-hidden="true" />
      <span>{tr("Загружаем раздел OttoRestart…", "Loading OttoRestart section…")}</span>
    </div>
  );
}
