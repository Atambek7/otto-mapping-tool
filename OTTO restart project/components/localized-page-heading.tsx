"use client";

import { useLocaleText } from "@/features/i18n";

export function LocalizedPageHeading({
  eyebrowRu,
  eyebrowEn,
  titleRu,
  titleEn,
  descRu,
  descEn,
  chipRu,
  chipEn,
}: {
  eyebrowRu: string;
  eyebrowEn: string;
  titleRu: string;
  titleEn: string;
  descRu: string;
  descEn: string;
  chipRu: string;
  chipEn: string;
}) {
  const { tr } = useLocaleText();
  return (
    <div className="page-heading">
      <div>
        <div className="eyebrow">{tr(eyebrowRu, eyebrowEn)}</div>
        <h1>{tr(titleRu, titleEn)}</h1>
        <p>{tr(descRu, descEn)}</p>
      </div>
      <span className="phase-chip">
        <span /> {tr(chipRu, chipEn)}
      </span>
    </div>
  );
}
