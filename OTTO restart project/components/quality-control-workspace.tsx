"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCheck, CircleAlert, FlaskConical, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { WorkflowStepper } from "@/components/workflow-stepper";
import { useRestartAccount } from "@/features/state/restart-account";
import { DemoReviewClient } from "@/features/review/client";
import { REVIEW_STATUS_LABELS } from "@/features/review/types";
import type { ReviewAction, ReviewItem, ReviewList } from "@/features/review/types";
import { useLocaleText } from "@/features/i18n";

const client = new DemoReviewClient();

function titleOf(item: ReviewItem) { return item.prepared?.title ?? item.old.title; }
function fieldsOf(item: ReviewItem) {
  const fields = new Set([...Object.keys(item.old.attributes), ...Object.keys(item.prepared?.attributes ?? {})]);
  return [...fields].map((key) => ({ key, before: item.old.attributes[key] ?? "—", after: item.prepared?.attributes[key] ?? "—" }));
}

export function QualityControlWorkspace() {
  const { tr } = useLocaleText();
  const { account, ready } = useRestartAccount();
  const [data, setData] = useState<ReviewList | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    setLoading(true); setError(""); setData(null); setSelectedId("");
    client.list(account, query, "", 1).then((result) => {
      if (!active) return;
      setData(result);
      const requestedId = new URL(window.location.href).searchParams.get("item");
      setSelectedId((current) => result.items.some((item) => item.id === current) ? current : result.items.find((item) => item.id === requestedId)?.id ?? result.items[0]?.id ?? "");
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : tr("Не удалось загрузить карточки для проверки.", "Failed to load items for quality control."));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [account, query, ready, reload, tr]);

  const item = data?.items.find((candidate) => candidate.id === selectedId) ?? data?.items[0] ?? null;
  async function act(action: ReviewAction) {
    if (!item || busy) return;
    if (action === "approve" && !window.confirm(tr(`Утвердить подготовленную версию в демо для ${account}? Публикация отключена.`, `Approve prepared version in demo for ${account}? Publishing is disabled.`))) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const updated = await client.act(item, action);
      setData((current) => current ? { ...current, items: current.items.map((row) => row.id === updated.id ? updated : row) } : current);
      setNotice(({
        prepare: tr("Карточка подготовлена в демо.", "Item prepared in demo."),
        suggest: tr("AI-заголовок создан демонстрационной заглушкой.", "AI title created by demo stub."),
        validate: tr("Проверка подготовленной карточки завершена.", "Prepared item validation completed."),
        approve: tr("Версия утверждена в демо-сессии.", "Version approved in demo session."),
        "refresh-price": tr("Цена обновлена в демо-снимке.", "Price updated in demo snapshot."),
        "simulate-price-change": tr("Демо-сценарий изменения цены выполнен.", "Demo price change scenario completed."),
      } satisfies Record<ReviewAction, string>)[action]);
    } catch (cause) { setError(cause instanceof Error ? cause.message : tr("Действие проверки не выполнено.", "Validation action failed.")); }
    finally { setBusy(false); }
  }
  function submitSearch(event: FormEvent<HTMLFormElement>) { event.preventDefault(); setQuery(search.trim()); }

  return <section className="page-section qc-page">
    <div className="page-heading"><div><div className="eyebrow">{tr("КОНТРОЛЬ КАЧЕСТВА", "QUALITY CONTROL")}</div><h1>Quality Control</h1><p>{tr("Сравнение исходной и подготовленной карточки перед demo-утверждением.", "Compare source and prepared listing before demo approval.")}</p></div><span className="phase-chip"><span /> {tr("DEMO · локальные fixtures", "DEMO · local fixtures")}</span></div>
    <WorkflowStepper active="quality" />
    <div className="qc-toolbar"><form className="item-search" onSubmit={submitSearch}><input aria-label={tr("Поиск карточки для проверки", "Search item to review")} placeholder={tr("Название, EAN или сценарий", "Title, EAN, or scenario")} value={search} onChange={(event) => setSearch(event.target.value)} /><button type="submit" className="demo-button">{tr("Найти", "Search")}</button></form><label className="qc-item-select"><span>{tr("Карточка", "Product")} · {account}</span><select aria-label={tr("Выбрать demo-карточку", "Select demo product")} value={item?.id ?? ""} onChange={(event) => setSelectedId(event.target.value)} disabled={!data?.items.length}>{(data?.items ?? []).map((candidate) => <option value={candidate.id} key={candidate.id}>{titleOf(candidate)} · {candidate.id}</option>)}</select></label><button type="button" className="icon-button" aria-label={tr("Обновить карточки", "Refresh items")} disabled={loading || busy} onClick={() => setReload((value) => value + 1)}><RefreshCw size={16} /></button></div>
    {loading ? <ApiState kind="loading" label={tr("Загружаем карточки для QC…", "Loading items for QC…")} /> : null}
    {error ? <ApiState kind="error" description={error} onRetry={() => setReload((value) => value + 1)} /> : null}
    {notice ? <p className="success-banner qc-notice" role="status">{notice}</p> : null}
    {!loading && !error && !item ? <ApiState kind="empty" title={tr("Карточки не найдены", "No items found")} description={tr("Измените поиск или переключите аккаунт.", "Adjust search or switch account.")} /> : null}
    {item ? <>
      <div className="qc-product-summary"><div><span className="qc-product-avatar">{item.old.title.slice(0, 1)}</span><div><strong>{titleOf(item)}</strong><small>{item.scenario} · {item.old.sku} · {item.old.ean}</small></div></div><span className={`review-status review-status-${item.status.toLowerCase()}`}>{REVIEW_STATUS_LABELS[item.status]}</span></div>
      <div className="qc-comparison-grid">
        <article className="qc-side-card"><div className="qc-side-heading"><div><span>{tr("01 · ИСХОДНЫЕ ДАННЫЕ", "01 · SOURCE DATA")}</span><h2>{tr("Старая карточка", "Source listing")}</h2></div><span className="qc-state-label">{tr("Источник · DEMO", "Source · DEMO")}</span></div><div className="qc-image-placeholder"><img src="/restart/demo-chair.svg" alt={tr("Синтетическое изображение товара", "Synthetic product image")} /></div><dl className="qc-details"><div><dt>{tr("Название", "Title")}</dt><dd>{item.old.title}</dd></div><div><dt>{tr("Категория", "Category")}</dt><dd>{item.old.category}</dd></div><div><dt>{tr("Старый EAN · DEMO", "Old EAN · DEMO")}</dt><dd className="mono-value">{item.old.ean}</dd></div><div><dt>{tr("Артикул", "SKU")}</dt><dd className="mono-value">{item.old.sku}</dd></div>{Object.entries(item.old.attributes).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value || "—"}</dd></div>)}</dl></article>
        <article className="qc-side-card qc-after-card"><div className="qc-side-heading"><div><span>{tr("02 · ПОДГОТОВЛЕННАЯ ВЕРСИЯ", "02 · PREPARED VERSION")}</span><h2>{tr("Новая карточка", "Prepared listing")}</h2></div><span className={`qc-state-label${item.prepared ? " ready" : ""}`}>{item.prepared ? tr("Подготовлено · DEMO", "Prepared · DEMO") : tr("Ожидает подготовки", "Awaiting preparation")}</span></div>
          {item.prepared ? <><div className="qc-image-placeholder"><img src="/restart/demo-chair.svg" alt={tr("Синтетическое изображение подготовленной карточки", "Synthetic prepared product image")} /></div><dl className="qc-details"><div><dt>{tr("Новый title", "New title")}</dt><dd>{item.prepared.title}</dd></div><div><dt>{tr("Категория", "Category")}</dt><dd>{item.prepared.category}</dd></div><div><dt>{tr("Новый EAN · DEMO", "New EAN · DEMO")}</dt><dd className="mono-value">{item.identity?.newEan ?? tr("Не назначен", "Not assigned")}</dd></div>{fieldsOf(item).map(({ key, before, after }) => <div key={key} className={before !== after ? "changed" : ""}><dt>{key}{before !== after ? <small>{before} →</small> : null}</dt><dd>{after || "—"}</dd></div>)}</dl></> : <div className="qc-not-prepared"><ShieldCheck size={30} /><strong>{tr("Версия ещё не подготовлена", "Version not prepared yet")}</strong><span>{tr("Подготовка использует только синтетические данные и отдельный DEMO-пул.", "Preparation uses synthetic data and a separate DEMO pool only.")}</span><button className="primary-action" type="button" disabled={busy} onClick={() => void act("prepare")}>{tr("Подготовить карточку · DEMO", "Prepare item · DEMO")}</button></div>}
          {item.issues.length ? <div className="qc-warnings"><strong><CircleAlert size={15} /> {tr("Замечания проверки", "Validation issues")}</strong>{item.issues.map((issue) => <span key={`${issue.code}-${issue.field}`}>{issue.field ? `${issue.field}: ` : ""}{issue.message}</span>)}</div> : item.prepared ? <div className="qc-clean"><ShieldCheck size={15} /> {tr("Нет сохранённых замечаний demo-валидации", "No saved demo validation issues")}</div> : null}
        </article>
      </div>
      <div className="qc-actions"><div><strong>{tr("Действия для этой демо-версии", "Actions for this demo version")}</strong><span>{tr("Внешние сервисы не вызываются; публикация отключена.", "External services are not called; publishing is disabled.")}</span></div><div>{item.prepared ? <><button type="button" className="review-secondary" disabled={busy} onClick={() => void act("suggest")}><Sparkles size={14} /> {tr("AI-title · демо", "AI title · demo")}</button><button type="button" className="review-secondary" disabled={busy} onClick={() => void act("validate")}>{tr("Проверить", "Validate")}</button><button type="button" className="primary-action" disabled={busy || item.status !== "READY_FOR_APPROVAL"} onClick={() => void act("approve")}><CheckCheck size={15} /> {tr("Утвердить в демо", "Approve in demo")}</button></> : null}<Link className="text-link" href={`/review?q=${encodeURIComponent(item.id)}`}>{tr("Полный редактор", "Full editor")} <ArrowRight size={14} /></Link></div></div>
    </> : null}
    <p className="qc-disclaimer"><FlaskConical size={14} /> {tr("Все значения на странице синтетические. EAN, цена и заголовки не подтверждают данные каталога OTTO.", "All values on this page are synthetic. EAN, price, and titles do not reflect real OTTO catalog data.")}</p>
  </section>;
}
