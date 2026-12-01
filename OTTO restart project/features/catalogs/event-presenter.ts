import type { RestartEvent, RestartEventTone } from "../api/types";
import type { SupportedLanguage } from "../i18n";

export type Language = SupportedLanguage;

export type EventIconKind =
  | "online"
  | "check"
  | "error"
  | "warning"
  | "progress"
  | "queue"
  | "media"
  | "ean"
  | "sync"
  | "plan"
  | "settings"
  | "review";

export interface PresentedEventContext {
  productTitle: string | null;
  productTitleFull: string | null;
  eanLabel: string | null;
  primaryEan: string | null;
  skuLabel: string | null;
  factoryLabel: string | null;
  batchLabel: string | null;
  actorLabel: string | null;
  candidateEpisodeId: string | null;
  imageUrl: string | null;
}

export interface PresentedRestartEvent {
  tone: RestartEventTone;
  icon: EventIconKind;
  title: string;
  badge: string;
  subtitle: string | null;
  context: PresentedEventContext;
  technicalHint: string;
}

type CopyPair = { ru: string; en: string };

const SUCCESS_TYPES = new Set([
  "OTTO_PUBLICATION_CONFIRMED",
  "OTTO_AVAILABILITY_VERIFIED",
  "OTTO_AVAILABILITY_READBACK_VERIFIED",
  "OTTO_MEDIA_UPDATE_VERIFIED",
  "RESTART_RETRY_AUTHORIZED",
  "DRIP_ITEM_READY_TO_SUBMIT",
  "DRIP_TRIGGER_NOW_COMPLETED",
]);

const ERROR_TYPES = new Set([
  "DRIP_PREPARATION_FAILED",
  "OTTO_SUBMISSION_PREPARED_REJECTED",
  "OTTO_SUBMISSION_DISPATCH_INTERRUPTED",
  "OTTO_PROCESSING_NEEDS_REVIEW",
  "OTTO_AVAILABILITY_NEEDS_REVIEW",
  "OTTO_AVAILABILITY_DISPATCH_INTERRUPTED",
  "OTTO_AVAILABILITY_VERIFY_NEEDS_REVIEW",
  "OTTO_ONLINE_CONFIRMATION_NEEDS_REVIEW",
  "PRODUCT_EDIT_INVALIDATED_APPROVAL",
  "RESTART_AUTHORIZATION_EXPIRED",
  "RESTART_OPERATION_CANCELLED",
  "DRIP_BATCH_CANCELLED",
  "DISCOVERY_SCHEDULE_PAUSED",
]);

const SETTINGS_TYPES = new Set([
  "AI_MODEL_UPDATED",
  "DISCOVERY_BASELINE_CONFIRMED",
  "DISCOVERY_SCHEDULE_ENABLED",
  "DISCOVERY_SCHEDULE_DISABLED",
  "DRIP_BATCH_DRAFT_CREATED",
  "DRIP_BATCH_STARTED",
  "DRIP_BATCH_RESUMED",
]);

const INFO_TYPES = new Set([
  "EAN_POOL_IMPORTED",
  "EAN_RESERVED",
  "EAN_ASSIGNED",
  "PORTAL_MEDIA_IMPORTED",
  "PRODUCT_SOURCE_SYNCHRONIZED",
  "SOURCE_LINKED",
  "IMPORT_RUN_REPLACED",
  "RESTART_OPERATION_CREATED",
  "RESTART_REVISION_CREATED",
  "RESTART_MANUAL_REVIEW_RECORDED",
  "RESTART_HISTORY_REVIEWED",
  "OTTO_AVAILABILITY_MANUALLY_RESOLVED",
  "GTIN_EVIDENCE_SUBMITTED",
]);

const ISSUE_CODE_LABELS: Record<string, CopyPair> = {
  OTTO_PACKAGE_ATTRIBUTES_MISMATCH: {
    ru: "Атрибуты не соответствуют категории OTTO",
    en: "Attributes do not match OTTO category requirements",
  },
  OTTO_PACKAGE_CATEGORY_MISMATCH: {
    ru: "Категория карточки не соответствует правилам OTTO",
    en: "Product category does not match OTTO rules",
  },
  OTTO_PACKAGE_MEDIA_MISMATCH: {
    ru: "Недостаточно или некорректные фотографии",
    en: "Missing or invalid product images",
  },
  OTTO_DESCRIPTION_MISSING: {
    ru: "Отсутствует описание товара",
    en: "Product description is missing",
  },
  OTTO_DESCRIPTION_TOO_LONG: {
    ru: "Описание превышает лимит символов OTTO",
    en: "Description exceeds OTTO character limit",
  },
  OTTO_BULLET_POINTS_INVALID: {
    ru: "Буллиты не соответствуют требованиям OTTO",
    en: "Bullet points fail OTTO validation",
  },
  OTTO_SKU_NOT_INDEXED: {
    ru: "Новый SKU ещё не проиндексирован в OTTO",
    en: "Target SKU is not yet indexed by OTTO",
  },
  OTTO_TASK_TARGET_SKU_MISMATCH: {
    ru: "Задача OTTO не подтвердила целевой SKU",
    en: "OTTO task did not confirm target SKU",
  },
  MARKETPLACE_ONLINE_DEADLINE: {
    ru: "Товар не успел выйти ONLINE в отведённое время",
    en: "Product did not confirm ONLINE before deadline",
  },
  TITLE_UNCHANGED: {
    ru: "Название совпадает с исходным — нужно обновить заголовок",
    en: "Title matches source — update title before publishing",
  },
  IMAGE_URL_INVALID: {
    ru: "Некорректная или недоступная ссылка на фото товара",
    en: "Invalid or unreachable product image URL",
  },
  "300003_INVALID_MEDIA_ASSET_LINK": {
    ru: "OTTO не смог загрузить фото по ссылке (300003)",
    en: "OTTO could not load product image URL (300003)",
  },
  ATTRIBUTE_TYPE_INVALID: {
    ru: "Неверный формат значения в атрибутах карточки",
    en: "Invalid value type in product attributes",
  },
  ATTRIBUTE_MULTI_VALUE_NOT_ALLOWED: {
    ru: "В одиночный атрибут передано несколько значений",
    en: "Multiple values passed to a single-value attribute",
  },
  OTTO_PROHIBITED_ENVIRONMENTAL_CLAIM: {
    ru: "Обнаружено запрещённое эко-утверждение в тексте",
    en: "Prohibited environmental claim found in product copy",
  },
  OTTO_BRAND_ID_MISSING: {
    ru: "Не указан Brand ID для аккаунта OTTO",
    en: "Missing OTTO Brand ID",
  },
  OTTO_LOGISTICS_INVALID: {
    ru: "Некорректные параметры логистики/упаковки",
    en: "Invalid logistics or packaging parameters",
  },
  SOURCE_PRICE_UNAVAILABLE: {
    ru: "Не удалось определить цену товара",
    en: "Could not resolve product price",
  },
  SOURCE_PRICE_CHANGED: {
    ru: "Цена источника изменилась — нужна повторная проверка",
    en: "Source price changed — re-validation required",
  },
  OTTO_TASK_SKU_FAILED: {
    ru: "OTTO отклонил карточку при обработке SKU",
    en: "OTTO rejected the SKU during task processing",
  },
};

function formatSingleOttoError(code: string | null, rawTitle: string | null, lang: Language): string | null {
  const normCode = code?.trim() || null;
  const title = rawTitle?.trim() || null;

  if (normCode === "102053_WRONG_TYPE") {
    const attrMatch = title?.match(/Attributes\s+['"«]([^'"»]+)['"»]/i);
    if (attrMatch?.[1]) {
      return lang === "en"
        ? `Wrong value format for attribute «${attrMatch[1]}»`
        : `Неверный формат атрибута «${attrMatch[1]}»`;
    }
    return lang === "en" ? "Wrong attribute value type for OTTO" : "Неверный тип значения атрибута для OTTO";
  }

  if (normCode === "100005_INVALID_VALUE_CATEGORY") {
    const catMatch = title?.match(/['"«]([^'"»]+)['"»]/);
    if (catMatch?.[1]) {
      return lang === "en"
        ? `Category «${catMatch[1]}» is not valid on OTTO`
        : `Категория «${catMatch[1]}» не поддерживается OTTO`;
    }
    return lang === "en" ? "Invalid OTTO product category" : "Недопустимая категория товара в OTTO";
  }

  if (normCode && ISSUE_CODE_LABELS[normCode]) {
    return pick(ISSUE_CODE_LABELS[normCode], lang);
  }

  if (title) {
    return truncateText(title, 110);
  }

  return normCode;
}

function extractDetailedErrorSummary(event: RestartEvent, lang: Language): string | null {
  const meta = event.metadata ?? {};
  const ctx = event.context ?? {};
  const collected: string[] = [];

  const pushUnique = (msg: string | null) => {
    if (!msg) return;
    if (!collected.includes(msg)) collected.push(msg);
  };

  const scanPerSku = (source: unknown) => {
    if (!Array.isArray(source)) return;
    for (const entry of source) {
      if (!entry || typeof entry !== "object") continue;
      const errors = (entry as Record<string, unknown>).errors;
      if (!Array.isArray(errors)) continue;
      for (const err of errors) {
        if (!err || typeof err !== "object") continue;
        const rec = err as Record<string, unknown>;
        pushUnique(formatSingleOttoError(asStr(rec.code), asStr(rec.title) ?? asStr(rec.message), lang));
      }
    }
  };

  scanPerSku(meta.perSkuResults);
  scanPerSku(ctx.errorDetails);

  if (ctx.errorDetails && !Array.isArray(ctx.errorDetails) && typeof ctx.errorDetails === "object") {
    const issues = (ctx.errorDetails as Record<string, unknown>).issues;
    if (Array.isArray(issues)) {
      for (const issue of issues) {
        if (!issue || typeof issue !== "object") continue;
        const rec = issue as Record<string, unknown>;
        pushUnique(formatSingleOttoError(asStr(rec.code), asStr(rec.message) ?? asStr(rec.title), lang));
      }
    }
  }

  if (Array.isArray(meta.codes)) {
    for (const entry of meta.codes) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      pushUnique(formatSingleOttoError(asStr(rec.code), asStr(rec.message), lang));
    }
  }

  if (Array.isArray(meta.issueCodes)) {
    for (const code of meta.issueCodes) {
      if (typeof code === "string") {
        pushUnique(formatSingleOttoError(code, null, lang));
      }
    }
  }

  if (!collected.length) {
    const errCode = asStr(meta.errorCode);
    if (errCode) {
      pushUnique(formatSingleOttoError(errCode, null, lang));
    }
  }

  if (!collected.length) return null;
  if (collected.length <= 2) return collected.join(" · ");
  const rest = collected.length - 2;
  const more = lang === "en" ? `+${rest} more` : `и ещё ${rest}`;
  return `${collected.slice(0, 2).join(" · ")} (${more})`;
}

function pick(pair: CopyPair, lang: Language): string {
  return lang === "en" ? pair.en : pair.ru;
}

function asStr(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return null;
}

function asNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function truncateText(text: string, maxLen = 64): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatActionLabel(meta: Record<string, unknown>, lang: Language): string {
  const action = asStr(meta.action)?.toUpperCase();
  if (action === "QUANTITY" || action === "STOCK") {
    return lang === "en" ? "Stock" : "Остаток";
  }
  if (action === "DELIVERY_INFORMATION" || action === "DELIVERY") {
    return lang === "en" ? "Delivery" : "Доставка";
  }
  return lang === "en" ? "Availability" : "Наличие";
}

function translateIssueCode(code: string | null, lang: Language): string | null {
  if (!code) return null;
  const known = ISSUE_CODE_LABELS[code];
  if (known) return pick(known, lang);
  return code;
}

function formatActor(rawActor: string | null, lang: Language): string | null {
  if (!rawActor) return null;
  if (rawActor.startsWith("system:") || rawActor.startsWith("operator:")) {
    return lang === "en" ? "System" : "Система";
  }
  return rawActor;
}

export function resolveEventTone(event: RestartEvent): RestartEventTone {
  if (event.tone) return event.tone;

  const meta = event.metadata ?? {};
  const summary = (event.summary ?? "").toUpperCase();
  const type = event.eventType;

  if (SUCCESS_TYPES.has(type)) return "success";
  if (ERROR_TYPES.has(type)) return "error";
  if (SETTINGS_TYPES.has(type)) return "settings";
  if (INFO_TYPES.has(type)) return "info";

  if (type === "RESTART_QC_COMPLETED") {
    const decision = (asStr(meta.decision) ?? "").toUpperCase();
    if (decision.startsWith("PASSED") || summary.includes("PASSED")) return "success";
    if (decision === "MANUAL_REQUIRED" || summary.includes("MANUAL_REQUIRED")) return "progress";
    return "error";
  }
  if (type === "OTTO_SUBMISSION_RESULT_RECORDED") {
    const attemptStatus = (asStr(meta.attemptStatus) ?? asStr(meta.status) ?? "").toUpperCase();
    if (attemptStatus === "ACCEPTED" || attemptStatus === "SUCCEEDED" || attemptStatus === "OK") return "success";
    if (attemptStatus === "REJECTED" || attemptStatus === "FAILED" || attemptStatus === "ERROR") return "error";
    return "progress";
  }
  if (type === "OTTO_AVAILABILITY_RESULT_RECORDED") {
    const status = (asStr(meta.status) ?? asStr(meta.attemptStatus) ?? "").toUpperCase();
    if (status === "ACCEPTED" || status === "SUCCEEDED" || status === "APPLIED") return "success";
    if (status === "RETRY_WAIT" || status === "UNKNOWN") return "progress";
    if (status === "REJECTED" || status === "FAILED" || status === "ERROR" || asStr(meta.errorCode)) return "error";
    const http = asStr(meta.httpStatus);
    if (http === "200" || http === "202") return "success";
    return "progress";
  }
  if (type === "OTTO_PROCESSING_RESULT" || type === "OTTO_MEDIA_UPDATE_PROCESSING") {
    const result = (asStr(meta.result) ?? "").toUpperCase();
    if (result === "FAILED" || result === "REJECTED" || result === "ERROR" || asStr(meta.errorCode)) return "error";
    if (result === "SUCCEEDED" || result === "OK" || type === "OTTO_PROCESSING_RESULT") return "success";
    return "progress";
  }
  if (type === "GTIN_EVIDENCE_REVIEWED") {
    const decision = (asStr(meta.decision) ?? "").toUpperCase();
    return decision === "APPROVE" || decision === "APPROVED" || summary.includes("APPROVED") ? "success" : "error";
  }
  return "progress";
}

function buildContext(event: RestartEvent, lang: Language): PresentedEventContext {
  const ctx = event.context ?? {};
  const meta = event.metadata ?? {};

  const fullTitle =
    asStr(ctx.productTitle) ??
    asStr(meta.title) ??
    asStr(meta.productTitle) ??
    null;

  const sourceEan =
    asStr(ctx.sourceEan) ??
    asStr(meta.sourceEan) ??
    asStr(meta.ean) ??
    asStr(meta.selectedEan) ??
    null;

  const newEan =
    asStr(ctx.newEan) ??
    asStr(meta.newEan) ??
    asStr(meta.targetEan) ??
    null;

  const targetSku =
    asStr(ctx.targetSku) ??
    asStr(meta.targetSku) ??
    asStr(meta.sku) ??
    null;

  let eanLabel: string | null = null;
  if (sourceEan && newEan && sourceEan !== newEan) {
    eanLabel = `${sourceEan} → ${newEan}`;
  } else if (newEan) {
    eanLabel = newEan;
  } else if (sourceEan) {
    eanLabel = sourceEan;
  }

  const skuLabel =
    targetSku && targetSku !== newEan && targetSku !== sourceEan
      ? `SKU: ${targetSku}`
      : null;

  const factoryLabel =
    asStr(ctx.factoryName) ??
    asStr(meta.factoryName) ??
    null;

  const batchLabel =
    asStr(ctx.batchName) ??
    null;

  const actorLabel = formatActor(asStr(ctx.actor) ?? asStr(meta.actor), lang);
  const candidateEpisodeId = asStr(ctx.candidateEpisodeId) ?? asStr(meta.candidateEpisodeId) ?? null;
  const rawImageUrl = asStr(ctx.imageUrl) ?? asStr(meta.heroUrl) ?? null;
  const imageUrl = rawImageUrl && /^https?:\/\//i.test(rawImageUrl) ? rawImageUrl : null;
  const primaryEan = newEan ?? sourceEan ?? null;

  return {
    productTitle: fullTitle ? truncateText(fullTitle, 64) : null,
    productTitleFull: fullTitle,
    eanLabel,
    primaryEan,
    skuLabel,
    factoryLabel,
    batchLabel,
    actorLabel,
    candidateEpisodeId,
    imageUrl,
  };
}

function formatHumanFallback(eventType: string, summary: string, lang: Language): { title: string; badge: string } {
  const words = eventType
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((word) => (word === "otto" || word === "ean" || word === "qc" || word === "gtin" || word === "ai" ? word.toUpperCase() : word));
  const readableBadge = words.slice(0, 3).join(" ");
  const title = summary?.trim() || (words.length ? words.join(" ") : (lang === "en" ? "System event" : "Событие системы"));
  return {
    title: truncateText(title, 96),
    badge: readableBadge || (lang === "en" ? "Event" : "Событие"),
  };
}

export function presentRestartEvent(event: RestartEvent, lang: Language): PresentedRestartEvent {
  const meta = event.metadata ?? {};
  const tone = resolveEventTone(event);
  const context = buildContext(event, lang);
  const action = formatActionLabel(meta, lang);
  const httpStatus = asNum(meta.httpStatus);
  const errorCode = asStr(meta.errorCode);
  const revNumber = asNum(meta.revisionNumber);
  const count = asNum(meta.count);
  const technicalHint = `${event.eventType} · ${event.entityType}: ${event.entityId}`;

  const finish = (
    title: string,
    badge: string,
    icon: EventIconKind,
    subtitle: string | null = null,
  ): PresentedRestartEvent => ({
    tone,
    icon,
    title,
    badge,
    subtitle,
    context,
    technicalHint,
  });

  switch (event.eventType) {
    case "OTTO_PUBLICATION_CONFIRMED":
      return finish(
        pick({ ru: "Товар подтверждён и вышел ONLINE на OTTO", en: "Product confirmed ONLINE on OTTO" }, lang),
        pick({ ru: "ONLINE подтверждён", en: "ONLINE confirmed" }, lang),
        "online",
        pick({ ru: "Обработка карточки и видимость в каталоге OTTO подтверждены", en: "Processing and live catalog listing verified" }, lang),
      );

    case "OTTO_AVAILABILITY_VERIFIED": {
      const targetQty = asNum((meta.expected as Record<string, unknown> | undefined)?.quantity);
      const sub =
        targetQty !== null
          ? pick({ ru: `Проверено в OTTO · количество: ${targetQty} шт.`, en: `Verified via OTTO GET · quantity: ${targetQty}` }, lang)
          : pick({ ru: "Актуальное состояние подтверждено через OTTO API", en: "Live state confirmed via OTTO API" }, lang);
      return finish(
        lang === "en" ? `${action}: confirmed on OTTO` : `${action}: подтверждено в OTTO`,
        pick({ ru: "Применено в OTTO", en: "Verified on OTTO" }, lang),
        "check",
        sub,
      );
    }

    case "OTTO_AVAILABILITY_READBACK_VERIFIED":
      return finish(
        lang === "en" ? `${action}: OTTO readback matched` : `${action}: данные совпали с OTTO`,
        pick({ ru: "Сверка OK", en: "Readback OK" }, lang),
        "check",
        pick({ ru: "Свежий ответ OTTO GET полностью совпадает с целевым значением", en: "Fresh OTTO GET readback matches target configuration" }, lang),
      );

    case "OTTO_AVAILABILITY_RESULT_RECORDED": {
      if (tone === "success") {
        return finish(
          lang === "en" ? `${action}: OTTO accepted the update` : `${action}: OTTO принял обновление`,
          pick({ ru: "Принято OTTO", en: "Accepted" }, lang),
          "check",
          httpStatus
            ? pick({ ru: `Ответ OTTO HTTP ${httpStatus} · ожидает автосверку применения`, en: `OTTO HTTP ${httpStatus} · waiting for verification readback` }, lang)
            : pick({ ru: "Запрос принят в обработку OTTO", en: "Request accepted by OTTO" }, lang),
        );
      }
      if (tone === "error") {
        const translatedErr = translateIssueCode(errorCode, lang);
        return finish(
          lang === "en" ? `${action}: OTTO rejected update` : `${action}: OTTO отклонил обновление`,
          pick({ ru: "Отклонено OTTO", en: "Rejected" }, lang),
          "error",
          [httpStatus ? `HTTP ${httpStatus}` : null, translatedErr].filter(Boolean).join(" · ") || null,
        );
      }
      return finish(
        lang === "en" ? `${action}: waiting for OTTO index` : `${action}: ожидание индексации в OTTO`,
        pick({ ru: "Ожидает OTTO", en: "Waiting index" }, lang),
        "progress",
        translateIssueCode(errorCode, lang) ?? pick({ ru: "Запланирована повторная попытка", en: "Automatic retry queued" }, lang),
      );
    }

    case "OTTO_AVAILABILITY_JOB_ENQUEUED":
      return finish(
        lang === "en" ? `${action}: queued to send to OTTO` : `${action}: поставлено в очередь отправки`,
        pick({ ru: "В очереди", en: "Queued" }, lang),
        "queue",
        pick({ ru: "Будет отправлено после подтверждения карточки в OTTO", en: "Queued after product processing confirmation" }, lang),
      );

    case "OTTO_AVAILABILITY_DISPATCH_CLAIMED":
      return finish(
        lang === "en" ? `${action}: sending update to OTTO` : `${action}: отправляем обновление в OTTO`,
        pick({ ru: "Отправка", en: "Sending" }, lang),
        "progress",
        null,
      );

    case "OTTO_AVAILABILITY_VERIFY_ENQUEUED":
      return finish(
        lang === "en" ? `${action}: automatic OTTO check queued` : `${action}: запущена автосверка с OTTO`,
        pick({ ru: "Автосверка", en: "Auto-verify" }, lang),
        "progress",
        pick({ ru: "Проверяем через OTTO API, применилось ли обновление", en: "Read-only OTTO GET scheduled to confirm update" }, lang),
      );

    case "OTTO_AVAILABILITY_VERIFY_REQUESTED":
      return finish(
        lang === "en" ? `${action}: OTTO verification requested` : `${action}: запрошена сверка с OTTO`,
        pick({ ru: "Сверка OTTO", en: "Verify requested" }, lang),
        "progress",
        null,
      );

    case "OTTO_AVAILABILITY_RETRY_SCHEDULED":
      return finish(
        lang === "en" ? `${action}: automatic retry scheduled` : `${action}: запланирован автоповтор`,
        pick({ ru: "Автоповтор", en: "Retry scheduled" }, lang),
        "progress",
        translateIssueCode(errorCode, lang) ?? pick({ ru: "OTTO ещё не обновил индекс — повторим автоматически", en: "Transient OTTO response — retrying after backoff" }, lang),
      );

    case "OTTO_AVAILABILITY_RETRY_REQUESTED":
      return finish(
        lang === "en" ? `${action}: manual retry started` : `${action}: оператор запустил повтор`,
        pick({ ru: "Повтор вручную", en: "Manual retry" }, lang),
        "progress",
        null,
      );

    case "OTTO_AVAILABILITY_MANUALLY_RESOLVED": {
      const applied = asStr(meta.resolution)?.toUpperCase() === "APPLIED";
      return finish(
        lang === "en"
          ? `${action}: manually marked ${applied ? "applied" : "not applied"}`
          : `${action}: вручную отмечено «${applied ? "Применено" : "Не применено"}»`,
        pick({ ru: "Сверка вручную", en: "Manual review" }, lang),
        "review",
        asStr(meta.reason),
      );
    }

    case "OTTO_AVAILABILITY_NEEDS_REVIEW":
      return finish(
        lang === "en" ? `${action}: manual attention needed` : `${action}: требуется ручная проверка`,
        pick({ ru: "Нужна проверка", en: "Needs review" }, lang),
        "error",
        translateIssueCode(errorCode, lang) ?? (httpStatus ? `HTTP ${httpStatus}` : null),
      );

    case "OTTO_AVAILABILITY_DISPATCH_INTERRUPTED":
      return finish(
        lang === "en" ? `${action}: dispatch interrupted` : `${action}: сбой отправки в OTTO`,
        pick({ ru: "Сбой отправки", en: "Interrupted" }, lang),
        "error",
        translateIssueCode(errorCode, lang) ?? pick({ ru: "Соединение прервалось до ответа OTTO", en: "Worker interrupted before receiving OTTO response" }, lang),
      );

    case "OTTO_AVAILABILITY_VERIFY_NEEDS_REVIEW":
      return finish(
        lang === "en" ? `${action}: verification failed` : `${action}: сверка с OTTO не прошла`,
        pick({ ru: "Ошибка сверки", en: "Verify failed" }, lang),
        "error",
        translateIssueCode(errorCode, lang),
      );

    case "OTTO_PROCESSING_RESULT":
      if (tone === "error") {
        return finish(
          pick({ ru: "OTTO отклонил карточку при обработке", en: "OTTO rejected listing during processing" }, lang),
          pick({ ru: "Ошибка обработки", en: "Processing failed" }, lang),
          "error",
          extractDetailedErrorSummary(event, lang) ?? translateIssueCode(errorCode, lang) ?? asStr(meta.result),
        );
      }
      return finish(
        pick({ ru: "OTTO успешно обработал карточку товара", en: "OTTO finished processing the listing" }, lang),
        pick({ ru: "Обработано OK", en: "Processed OK" }, lang),
        "check",
        pick({ ru: "Целевой SKU принят и обработан маркетплейсом", en: "Target SKU processed cleanly on OTTO" }, lang),
      );

    case "OTTO_PROCESSING_NEEDS_REVIEW":
      return finish(
        pick({ ru: "Не удалось подтвердить обработку SKU в OTTO", en: "Could not confirm SKU processing on OTTO" }, lang),
        pick({ ru: "Нужна проверка", en: "Needs review" }, lang),
        "error",
        translateIssueCode(errorCode, lang),
      );

    case "OTTO_PROCESSING_POLL_UNAVAILABLE":
      return finish(
        pick({ ru: "OTTO API временно недоступен при проверке статуса", en: "OTTO status poll temporarily unavailable" }, lang),
        pick({ ru: "Пауза проверки", en: "Poll delayed" }, lang),
        "progress",
        translateIssueCode(errorCode, lang),
      );

    case "OTTO_PROCESSING_RECHECK_REQUESTED":
      return finish(
        pick({ ru: "Запущена повторная проверка задачи OTTO", en: "OTTO processing recheck started" }, lang),
        pick({ ru: "Перепроверка", en: "Rechecking" }, lang),
        "progress",
        null,
      );

    case "OTTO_ONLINE_CONFIRMATION_NEEDS_REVIEW":
      return finish(
        pick({ ru: "Товар пока не вышел ONLINE — нужна проверка", en: "Listing not yet confirmed ONLINE — review needed" }, lang),
        pick({ ru: "Нет ONLINE", en: "ONLINE missing" }, lang),
        "error",
        translateIssueCode(errorCode, lang),
      );

    case "OTTO_ONLINE_RECHECK_REQUESTED":
      return finish(
        pick({ ru: "Запущена немедленная проверка статуса ONLINE", en: "Immediate OTTO ONLINE check requested" }, lang),
        pick({ ru: "Проверка ONLINE", en: "Checking ONLINE" }, lang),
        "progress",
        null,
      );

    case "OTTO_SUBMISSION_JOB_ENQUEUED":
      return finish(
        pick({ ru: "Карточка поставлена в очередь отправки в OTTO", en: "Product queued for OTTO submission" }, lang),
        pick({ ru: "В очереди", en: "Queued" }, lang),
        "queue",
        null,
      );

    case "OTTO_SUBMISSION_ATTEMPT_PREPARED":
      return finish(
        pick({ ru: "Подготовлена отправка карточки в OTTO", en: "Submission payload prepared for OTTO" }, lang),
        pick({ ru: "Подготовлено", en: "Prepared" }, lang),
        "progress",
        null,
      );

    case "OTTO_SUBMISSION_DISPATCH_CLAIMED":
      return finish(
        pick({ ru: "Отправляем карточку товара в OTTO", en: "Submitting product listing to OTTO" }, lang),
        pick({ ru: "Отправка в OTTO", en: "Submitting" }, lang),
        "progress",
        null,
      );

    case "OTTO_SUBMISSION_RESULT_RECORDED":
      if (tone === "success") {
        return finish(
          pick({ ru: "OTTO принял карточку товара на обработку", en: "OTTO accepted listing submission" }, lang),
          pick({ ru: "Принято OTTO", en: "Accepted" }, lang),
          "check",
          httpStatus ? `HTTP ${httpStatus}` : null,
        );
      }
      if (tone === "error") {
        const detailed = extractDetailedErrorSummary(event, lang);
        return finish(
          pick({ ru: "OTTO отклонил отправку карточки", en: "OTTO rejected listing submission" }, lang),
          pick({ ru: "Отклонено OTTO", en: "Rejected" }, lang),
          "error",
          [httpStatus ? `HTTP ${httpStatus}` : null, detailed ?? translateIssueCode(errorCode, lang)].filter(Boolean).join(" · ") || null,
        );
      }
      return finish(
        pick({ ru: "Неопределённый ответ от OTTO при отправке", en: "Uncertain OTTO submission response" }, lang),
        pick({ ru: "Требует сверки", en: "Uncertain" }, lang),
        "warning",
        httpStatus ? `HTTP ${httpStatus}` : null,
      );

    case "OTTO_SUBMISSION_PREPARED_REJECTED":
      return finish(
        pick({ ru: "Отправка остановлена перед запросом в OTTO", en: "Submission blocked before sending to OTTO" }, lang),
        pick({ ru: "Остановлено", en: "Blocked" }, lang),
        "error",
        translateIssueCode(errorCode, lang),
      );

    case "OTTO_SUBMISSION_DISPATCH_INTERRUPTED":
      return finish(
        pick({ ru: "Отправка карточки прервалась до ответа OTTO", en: "Listing dispatch interrupted mid-flight" }, lang),
        pick({ ru: "Сбой отправки", en: "Interrupted" }, lang),
        "error",
        null,
      );

    case "RESTART_QC_COMPLETED": {
      const detailed = extractDetailedErrorSummary(event, lang);
      if (tone === "success") {
        return finish(
          pick({ ru: "Контроль качества (QC) успешно пройден", en: "Quality Control (QC) passed" }, lang),
          pick({ ru: "QC пройден", en: "QC passed" }, lang),
          "check",
          pick({ ru: "Автоматическая проверка карточки завершена без замечаний", en: "Deterministic listing check passed with no issues" }, lang),
        );
      }
      if (tone === "progress") {
        return finish(
          pick({ ru: "QC требует ручного подтверждения оператора", en: "QC requires manual operator review" }, lang),
          pick({ ru: "QC: вручную", en: "QC: manual" }, lang),
          "warning",
          detailed,
        );
      }
      return finish(
        pick({ ru: "QC обнаружил ошибки перед отправкой", en: "QC found issues before submission" }, lang),
        pick({ ru: "QC: ошибки", en: "QC: blocked" }, lang),
        "error",
        detailed,
      );
    }

    case "RESTART_OPERATION_CREATED":
      return finish(
        pick({ ru: "Создана операция перезапуска карточки", en: "Restart operation created" }, lang),
        pick({ ru: "Новая операция", en: "Created" }, lang),
        "ean",
        asStr(meta.period) ? `${lang === "en" ? "Cohort" : "Период"}: ${asStr(meta.period)}` : null,
      );

    case "RESTART_REVISION_CREATED":
      return finish(
        revNumber !== null
          ? pick({ ru: `Сохранена ревизия #${revNumber} для отправки`, en: `Prepared payload revision #${revNumber}` }, lang)
          : pick({ ru: "Сохранена новая версия карточки", en: "Prepared new product revision" }, lang),
        revNumber !== null
          ? pick({ ru: `Ревизия #${revNumber}`, en: `Revision #${revNumber}` }, lang)
          : pick({ ru: "Ревизия", en: "Revision" }, lang),
        "sync",
        null,
      );

    case "RESTART_OPERATION_CANCELLED":
      return finish(
        pick({ ru: "Операция перезапуска отменена", en: "Restart operation cancelled" }, lang),
        pick({ ru: "Отменена", en: "Cancelled" }, lang),
        "error",
        null,
      );

    case "RESTART_MANUAL_REVIEW_RECORDED":
      return finish(
        pick({ ru: "Оператор завершил ручную проверку карточки", en: "Manual operator review recorded" }, lang),
        pick({ ru: "Ручная проверка", en: "Manual review" }, lang),
        "review",
        null,
      );

    case "RESTART_HISTORY_REVIEWED":
      return finish(
        pick({ ru: "Проверена история предыдущих попыток", en: "Prior operation history reviewed" }, lang),
        pick({ ru: "История проверена", en: "History reviewed" }, lang),
        "review",
        null,
      );

    case "RESTART_RETRY_AUTHORIZED":
      return finish(
        pick({ ru: "Авторизована повторная попытка перезапуска", en: "Single restart retry authorized" }, lang),
        pick({ ru: "Повтор разрешён", en: "Retry authorized" }, lang),
        "check",
        asStr(meta.reason),
      );

    case "RESTART_AUTHORIZATION_EXPIRED":
      return finish(
        pick({ ru: "Истёк срок разрешения на повторный перезапуск", en: "Retry authorization expired" }, lang),
        pick({ ru: "Истекло", en: "Expired" }, lang),
        "error",
        null,
      );

    case "EAN_POOL_IMPORTED":
      return finish(
        count !== null
          ? pick({ ru: `В пул загружено ${count} новых EAN`, en: `Imported ${count} new EAN barcodes to pool` }, lang)
          : pick({ ru: "Загружены новые EAN в пул аккаунта", en: "New EAN barcodes imported to pool" }, lang),
        pick({ ru: "Импорт EAN", en: "EAN import" }, lang),
        "ean",
        asStr(meta.status) ? `${lang === "en" ? "Status" : "Статус"}: ${asStr(meta.status)}` : null,
      );

    case "EAN_RESERVED":
      return finish(
        pick({ ru: "Свободный EAN зарезервирован для товара", en: "Free EAN reserved for product" }, lang),
        pick({ ru: "Резерв EAN", en: "EAN reserved" }, lang),
        "ean",
        null,
      );

    case "EAN_ASSIGNED":
      return finish(
        pick({ ru: "Товару назначен новый OTTO EAN", en: "New OTTO EAN assigned to product" }, lang),
        pick({ ru: "EAN назначен", en: "EAN assigned" }, lang),
        "ean",
        null,
      );

    case "PORTAL_MEDIA_IMPORTED":
      return finish(
        count !== null
          ? pick({ ru: `Загружено ${count} фото из OTTO Partner Connect`, en: `Imported ${count} images from OTTO Partner Connect` }, lang)
          : pick({ ru: "Импортированы фотографии из портала OTTO", en: "Imported images from OTTO Partner Connect" }, lang),
        pick({ ru: "Медиа импорт", en: "Media imported" }, lang),
        "media",
        null,
      );

    case "PRODUCT_SOURCE_SYNCHRONIZED":
      return finish(
        pick({ ru: "Данные карточки и цена синхронизированы с OTTO", en: "Product data and target price synchronized" }, lang),
        pick({ ru: "Синхронизация", en: "Synced" }, lang),
        "sync",
        null,
      );

    case "PRODUCT_EDIT_INVALIDATED_APPROVAL":
      return finish(
        pick({ ru: "Карточка изменена — требуется повторная проверка QC", en: "Product edited — new QC review required" }, lang),
        pick({ ru: "Нужен новый QC", en: "QC reset" }, lang),
        "error",
        pick({ ru: "После ручной правки прежний QC сброшен", en: "Previous QC approval cleared after edits" }, lang),
      );

    case "SOURCE_LINKED":
      return finish(
        pick({ ru: "Привязан исходный товар из Aftercool", en: "Linked Aftercool source product" }, lang),
        pick({ ru: "Источник привязан", en: "Source linked" }, lang),
        "sync",
        asStr(meta.reason),
      );

    case "IMPORT_RUN_REPLACED":
      return finish(
        pick({ ru: "Черновой скан заменён новым файлом импорта", en: "Unstarted import run replaced" }, lang),
        pick({ ru: "Импорт заменён", en: "Import replaced" }, lang),
        "sync",
        null,
      );

    case "DRIP_BATCH_DRAFT_CREATED":
      return finish(
        pick({ ru: "Создан черновик плана выгрузки Drip Feed", en: "Drip Feed schedule draft created" }, lang),
        pick({ ru: "Черновик плана", en: "Plan draft" }, lang),
        "plan",
        asNum(meta.operationCount) !== null
          ? pick({ ru: `Товаров в плане: ${asNum(meta.operationCount)}`, en: `Products in plan: ${asNum(meta.operationCount)}` }, lang)
          : null,
      );

    case "DRIP_BATCH_STARTED":
      return finish(
        pick({ ru: "План постепенной выгрузки Drip Feed запущен", en: "Drip Feed schedule started" }, lang),
        pick({ ru: "План запущен", en: "Plan started" }, lang),
        "plan",
        null,
      );

    case "DRIP_BATCH_PAUSED":
      return finish(
        pick({ ru: "План выгрузки Drip Feed поставлен на паузу", en: "Drip Feed schedule paused" }, lang),
        pick({ ru: "План на паузе", en: "Plan paused" }, lang),
        "progress",
        null,
      );

    case "DRIP_BATCH_RESUMED":
      return finish(
        pick({ ru: "План выгрузки Drip Feed возобновлён", en: "Drip Feed schedule resumed" }, lang),
        pick({ ru: "План возобновлён", en: "Plan resumed" }, lang),
        "plan",
        null,
      );

    case "DRIP_BATCH_CANCELLED":
      return finish(
        pick({ ru: "План выгрузки Drip Feed отменён", en: "Drip Feed schedule cancelled" }, lang),
        pick({ ru: "План отменён", en: "Plan cancelled" }, lang),
        "error",
        null,
      );

    case "DRIP_AUTOMATIC_PREPARATION_STARTED":
      return finish(
        pick({ ru: "Запущена автоподготовка карточек плана", en: "Automatic batch preparation queued" }, lang),
        pick({ ru: "Автоподготовка", en: "Auto-prep" }, lang),
        "queue",
        count !== null ? pick({ ru: `В очереди: ${count} шт.`, en: `Queued: ${count} item(s)` }, lang) : null,
      );

    case "DRIP_ITEM_READY_TO_SUBMIT":
      return finish(
        pick({ ru: "Товар готов и передан на отправку в OTTO", en: "Item passed QC and released to submit" }, lang),
        pick({ ru: "Готов к отправке", en: "Ready to submit" }, lang),
        "check",
        null,
      );

    case "DRIP_PREPARATION_FAILED": {
      return finish(
        pick({ ru: "Автоподготовка товара остановилась с ошибкой", en: "Automatic product preparation requires fixes" }, lang),
        pick({ ru: "Ошибка подготовки", en: "Prep failed" }, lang),
        "error",
        extractDetailedErrorSummary(event, lang),
      );
    }

    case "DRIP_ERRORS_RETRIED":
      return finish(
        pick({ ru: "Ошибочные товары отправлены на переподготовку", en: "Failed items queued for re-preparation" }, lang),
        pick({ ru: "Повтор ошибок", en: "Errors retried" }, lang),
        "progress",
        count !== null ? pick({ ru: `Повторено: ${count} шт.`, en: `Retried: ${count} item(s)` }, lang) : null,
      );

    case "DRIP_BATCH_RELEASES_RETRIED":
      return finish(
        pick({ ru: "Перезапущены ожидающие отправки в плане", en: "Pending batch releases retried" }, lang),
        pick({ ru: "Повтор релизов", en: "Releases retried" }, lang),
        "progress",
        null,
      );

    case "DRIP_PLAN_REQUEST_RETRIED":
      return finish(
        pick({ ru: "Повторен запрос на формирование плана", en: "Drip plan creation retried" }, lang),
        pick({ ru: "Повтор плана", en: "Plan retried" }, lang),
        "progress",
        null,
      );

    case "DRIP_ANTI_COLLISION_DELAYED":
      return finish(
        pick({ ru: "Выпуск товара отложен для соблюдения интервала", en: "Release delayed by anti-collision spacing" }, lang),
        pick({ ru: "Отложен выпуск", en: "Spacing delay" }, lang),
        "progress",
        null,
      );

    case "DRIP_IMMEDIATE_DAY_REQUESTED":
      return finish(
        pick({ ru: "Запрошена досрочная выгрузка порции дня", en: "Immediate daily batch release requested" }, lang),
        pick({ ru: "Порция дня", en: "Daily push" }, lang),
        "queue",
        asStr(meta.day) ? `${lang === "en" ? "Day" : "День"}: ${asStr(meta.day)}` : null,
      );

    case "DRIP_TRIGGER_NOW_REQUESTED":
      return finish(
        pick({ ru: "Запрошена немедленная выгрузка из Drip Feed", en: "Immediate Drip Feed dispatch requested" }, lang),
        pick({ ru: "Выгрузить сейчас", en: "Trigger now" }, lang),
        "queue",
        null,
      );

    case "DRIP_TRIGGER_NOW_DISPATCHED":
      return finish(
        pick({ ru: "Порция Drip Feed передана на отправку сейчас", en: "Immediate Drip Feed batch dispatched" }, lang),
        pick({ ru: "Отправлено сейчас", en: "Dispatched now" }, lang),
        "progress",
        null,
      );

    case "DRIP_TRIGGER_NOW_COMPLETED":
      return finish(
        pick({ ru: "Немедленная выгрузка Drip Feed завершена", en: "Immediate Drip Feed dispatch completed" }, lang),
        pick({ ru: "Выгрузка завершена", en: "Completed" }, lang),
        "check",
        null,
      );

    case "DRIP_TRIGGER_NOW_SKIPPED":
      return finish(
        pick({ ru: "Немедленная выгрузка Drip Feed пропущена", en: "Immediate Drip Feed dispatch skipped" }, lang),
        pick({ ru: "Пропущено", en: "Skipped" }, lang),
        "warning",
        null,
      );

    case "DRIP_TRIGGER_NOW_NO_DUE_ITEMS":
      return finish(
        pick({ ru: "Нет товаров, готовых к немедленной выгрузке", en: "No due items ready to dispatch now" }, lang),
        pick({ ru: "Очередь пуста", en: "No due items" }, lang),
        "progress",
        null,
      );

    case "OTTO_CATEGORY_ATTRIBUTE_REPAIR":
      return finish(
        pick({ ru: "Убраны конфликтующие атрибуты для повторной отправки", en: "Stripped conflicting category attributes for retry" }, lang),
        pick({ ru: "Починка атрибутов", en: "Attr repair" }, lang),
        "progress",
        null,
      );

    case "OTTO_MEDIA_UPDATE_PREPARED":
    case "OTTO_MEDIA_UPDATE_DISPATCHING":
    case "OTTO_MEDIA_UPDATE_DISPATCHED":
    case "OTTO_MEDIA_UPDATE_RESPONSE":
    case "OTTO_MEDIA_UPDATE_PROCESSING":
    case "OTTO_MEDIA_UPDATE_VERIFIED":
      if (event.eventType === "OTTO_MEDIA_UPDATE_VERIFIED") {
        return finish(
          pick({ ru: "Обновление фотографий подтверждено в OTTO", en: "Product media update verified on OTTO" }, lang),
          pick({ ru: "Фото подтверждены", en: "Media verified" }, lang),
          "media",
          null,
        );
      }
      if (tone === "error") {
        return finish(
          pick({ ru: "Ошибка обновления фотографий в OTTO", en: "OTTO media update failed" }, lang),
          pick({ ru: "Ошибка медиа", en: "Media error" }, lang),
          "error",
          translateIssueCode(errorCode, lang),
        );
      }
      return finish(
        pick({ ru: "Обновление фотографий товара в OTTO", en: "Updating product images on OTTO" }, lang),
        pick({ ru: "Медиа OTTO", en: "Media update" }, lang),
        "media",
        null,
      );

    case "GTIN_EVIDENCE_SUBMITTED":
      return finish(
        pick({ ru: "Загружено подтверждение GTIN / EAN", en: "GTIN evidence document submitted" }, lang),
        pick({ ru: "GTIN подан", en: "GTIN submitted" }, lang),
        "ean",
        null,
      );

    case "GTIN_EVIDENCE_REVIEWED":
      if (tone === "success") {
        return finish(
          pick({ ru: "Подтверждение GTIN одобрено", en: "GTIN evidence approved" }, lang),
          pick({ ru: "GTIN одобрен", en: "GTIN approved" }, lang),
          "check",
          null,
        );
      }
      return finish(
        pick({ ru: "Подтверждение GTIN отклонено", en: "GTIN evidence rejected" }, lang),
        pick({ ru: "GTIN отклонён", en: "GTIN rejected" }, lang),
        "error",
        null,
      );

    case "AI_MODEL_UPDATED": {
      const model = asStr(meta.presetId) ?? asStr(meta.model);
      return finish(
        pick({ ru: "Изменена AI-модель аккаунта", en: "Account AI model updated" }, lang),
        pick({ ru: "Настройки AI", en: "AI settings" }, lang),
        "settings",
        model ? `${lang === "en" ? "Model" : "Модель"}: ${model}` : null,
      );
    }

    case "DISCOVERY_BASELINE_CONFIRMED": {
      const candidates = asNum(meta.candidateRows);
      return finish(
        pick({ ru: "Подтверждено покрытие скана каталога 3M/12M", en: "3M/12M baseline discovery coverage confirmed" }, lang),
        pick({ ru: "Базовый скан OK", en: "Baseline confirmed" }, lang),
        "settings",
        candidates !== null
          ? pick({ ru: `Кандидатов обнаружено: ${candidates.toLocaleString("ru-RU")}`, en: `Candidates found: ${candidates.toLocaleString("en-US")}` }, lang)
          : null,
      );
    }

    case "DISCOVERY_SCHEDULE_ENABLED":
      return finish(
        pick({ ru: "Включено еженедельное автосканирование OTTO", en: "Weekly OTTO discovery schedule enabled" }, lang),
        pick({ ru: "Автоскан ВКЛ", en: "Auto-scan ON" }, lang),
        "settings",
        asStr(meta.localTime) ? `${asStr(meta.localTime)} (${asStr(meta.timezone) ?? "Europe/Berlin"})` : null,
      );

    case "DISCOVERY_SCHEDULE_DISABLED":
      return finish(
        pick({ ru: "Отключено еженедельное автосканирование OTTO", en: "Weekly OTTO discovery schedule disabled" }, lang),
        pick({ ru: "Автоскан ВЫКЛ", en: "Auto-scan OFF" }, lang),
        "settings",
        null,
      );

    case "DISCOVERY_SCHEDULE_PAUSED":
      return finish(
        pick({ ru: "Еженедельное автосканирование приостановлено", en: "Weekly OTTO discovery schedule paused" }, lang),
        pick({ ru: "Автоскан пауза", en: "Auto-scan paused" }, lang),
        "error",
        null,
      );

    default: {
      const fb = formatHumanFallback(event.eventType, event.summary, lang);
      return finish(
        fb.title,
        fb.badge,
        tone === "error" ? "error" : tone === "success" ? "check" : tone === "settings" ? "settings" : "progress",
        null,
      );
    }
  }
}
