const IMPORT_REASONS_RU: Record<string, string> = {
  PROTECTED_FACTORY_MATCH: "Товар найден в OTTO, но совпадения Aftercool относятся к защищённым фабрикам из списка «не трогать». Автоматическое распределение остановлено.",
  FACTORY_AMBIGUOUS: "Aftercool вернул несколько фабрик; требуется уточнить источник товара.",
  SKU_EAN_MISMATCH: "EAN в файле не совпадает с EAN, подтверждённым OTTO для этого SKU.",
  OTTO_EAN_UNCONFIRMED: "OTTO не подтвердил EAN товара.",
  OTTO_PRICE_IDENTITY_UNRESOLVED: "Ответ цены OTTO не подтвердил выбранный SKU.",
  DUPLICATE_IN_FILE: "Повторная строка в этом файле.",
};

const IMPORT_REASONS_EN: Record<string, string> = {
  PROTECTED_FACTORY_MATCH: "Product was found in OTTO, but Aftercool matches belong to protected \"do not touch\" factories. Automatic routing has stopped.",
  FACTORY_AMBIGUOUS: "Aftercool returned multiple factories; the product source needs clarification.",
  SKU_EAN_MISMATCH: "The EAN in the file does not match the EAN confirmed by OTTO for this SKU.",
  OTTO_EAN_UNCONFIRMED: "OTTO did not confirm the product EAN.",
  OTTO_PRICE_IDENTITY_UNRESOLVED: "OTTO pricing response did not confirm the selected SKU.",
  DUPLICATE_IN_FILE: "Duplicate row in this file.",
};

export function describeImportError(code: string, isEn = false): string {
  const reasons = isEn ? IMPORT_REASONS_EN : IMPORT_REASONS_RU;
  return reasons[code] ? `${code}: ${reasons[code]}` : code;
}

export function describeImportRunError(error: Record<string, unknown>, isEn = false): string {
  if (typeof error.code === "string") return describeImportError(error.code, isEn);
  if (error.rowStates && typeof error.rowStates === "object") {
    const states = error.rowStates as Record<string, unknown>;
    const count = (name: string) => typeof states[name] === "number" ? states[name] as number : 0;
    const valid = count("VALID");
    const unresolved = count("IDENTITY_UNRESOLVED");
    const errors = count("ERROR") + count("INVALID");
    const duplicates = count("DUPLICATE");
    return isEn
      ? `Row results: valid ${valid}, needs review ${unresolved}, errors ${errors}, duplicates ${duplicates}. Details are listed in the table below.`
      : `Результат строк: принято ${valid}, требуют разбора ${unresolved}, ошибок ${errors}, дублей ${duplicates}. Причины указаны в таблице ниже.`;
  }
  return isEn
    ? "Import completed with warnings. Details are shown in the result rows."
    : "Импорт завершён с замечаниями. Подробности указаны в строках результата.";
}
