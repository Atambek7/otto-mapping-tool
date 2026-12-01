"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { RefreshCw } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { RestartApiClient } from "@/features/api/client";
import type { RestartAiStatus, RestartProduct, RestartProductListResponse } from "@/features/api/types";
import { useLocaleText } from "@/features/i18n";
import { useRestartAccount } from "@/features/state/restart-account";

type ViewKind = "review" | "quality";
export function ProductionOperationsWorkspace({ view = "review" }: { view?: ViewKind }) {
  const { tr, locale } = useLocaleText();
  const { account, ready, choose } = useRestartAccount();
  const [data, setData] = useState<RestartProductListResponse | null>(null);
  const [page, setPage] = useState(1);
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [aiStatus, setAiStatus] = useState<RestartAiStatus | null>(null);
  const [aiStatusLoading, setAiStatusLoading] = useState(false);
  const [aiBusyId, setAiBusyId] = useState("");
  const [titleSuggestions, setTitleSuggestions] = useState<Record<string, string>>({});
  const [aiError, setAiError] = useState("");
  const [reload, setReload] = useState(0);
  const client = useMemo(() => new RestartApiClient(), []);

  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const result = await client.listProducts(account, { page, pageSize: 50, query, includeMetrics: false, signal });
      if (!signal.aborted) setData(result);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : tr("Не удалось загрузить кандидатов.", "Failed to load candidates."));
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [account, client, page, query, tr]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [ready, load, reload]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    setAiStatus(null);
    setAiStatusLoading(true);
    setAiError("");
    void client.getAiStatus(account, controller.signal).then((status) => {
      if (!controller.signal.aborted) setAiStatus(status);
    }).catch((cause) => {
      if (!controller.signal.aborted) {
        setAiError(cause instanceof Error ? cause.message : tr("Не удалось прочитать статус AI.", "Failed to read AI status."));
      }
    }).finally(() => {
      if (!controller.signal.aborted) setAiStatusLoading(false);
    });
    return () => controller.abort();
  }, [account, client, ready, tr]);

  async function createOperation(product: RestartProduct) {
    if (busyId) return;
    if (product.dataScope !== "PRODUCTION" || product.classification !== "EXACT_CODE" || product.episodeState !== "OPEN") {
      setError(tr("Создать операцию можно только для открытого production-кандидата с точным кодом.", "Operations can only be created for an open production candidate with an exact code."));
      return;
    }
    const confirmed = window.confirm(
      tr(
        `Создать внутреннюю Restart-операцию для ${product.ean ?? product.sku ?? product.candidateEpisodeId}? Это сохранит операцию в базе. GPT, OTTO и Aftercool не вызываются; публикация не запускается.`,
        `Create internal Restart operation for ${product.ean ?? product.sku ?? product.candidateEpisodeId}? This saves the operation in DB. GPT, OTTO, and Aftercool are not called; publishing does not start.`,
      ),
    );
    if (!confirmed) return;
    setBusyId(product.candidateEpisodeId);
    setError("");
    setNotice("");
    try {
      const operation = await client.createOperation(
        account,
        product.candidateEpisodeId,
        window.crypto.randomUUID(),
      );
      setData((current) => current ? {
        ...current,
        items: current.items.map((row) => row.candidateEpisodeId === product.candidateEpisodeId
          ? {
            ...row, operationId: operation.id, operationStatus: operation.status, operationVersion: operation.version,
            currentRevisionNumber: operation.revisionNumber
          }
          : row),
      } : current);
      setNotice(tr(`Операция ${operation.id.slice(0, 8)} создана как DRAFT. Подготовка и QC выполняются автоматически при запуске Drip Feed.`, `Operation ${operation.id.slice(0, 8)} created as DRAFT. Preparation and QC run automatically when Drip Feed starts.`));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("Не удалось создать операцию.", "Failed to create operation."));
    } finally {
      setBusyId("");
    }
  }

  async function suggestTitle(product: RestartProduct) {
    if (aiBusyId || !aiStatus?.available || product.dataScope !== "PRODUCTION"
      || product.classification !== "EXACT_CODE" || product.episodeState !== "OPEN"
      || !product.title?.trim()) return;
    setAiBusyId(product.candidateEpisodeId);
    setAiError("");
    try {
      const result = await client.suggestTitle(account, product.title.trim(), undefined, {
        candidateEpisodeId: product.candidateEpisodeId,
        category: product.category || undefined,
      });
      setTitleSuggestions((current) => ({ ...current, [product.candidateEpisodeId]: result.title }));
    } catch (cause) {
      setAiError(cause instanceof Error ? cause.message : tr("Не удалось получить черновик названия.", "Failed to generate draft title."));
    } finally {
      setAiBusyId("");
    }
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(queryDraft.trim());
  }

  const title = view === "quality" ? tr("Проверка операций", "Operations review") : tr("Кандидаты Restart", "Restart candidates");

  return <section className="page-section">
    <div className="page-heading">
      <div><div className="eyebrow">{view === "quality" ? tr("КОНТРОЛЬ КАЧЕСТВА", "QUALITY CONTROL") : tr("ПОДГОТОВКА RESTART", "RESTART PREPARATION")}</div><h1>{title}</h1>
        <p>{tr("Подготовка читает подтверждённые данные OTTO и Aftercool. Подготовка ревизии и автоматический QC запускаются вместе с Drip Feed.", "Preparation reads confirmed OTTO and Aftercool data. Revision preparation and automatic QC run with Drip Feed.")}</p></div>
      <span className="phase-chip"><span /> API · {account}</span>
    </div>
    <div className="workspace-stack">
      <section className="surface-card batches-list-card">
        <div className="card-heading"><div><h2>{view === "quality" ? tr("Открытые source-кандидаты", "Open source candidates") : tr("Кандидаты по аккаунту", "Account candidates")}</h2>
          <p>{tr("Создайте DRAFT для нужного товара. Drip Feed подготовит ревизию и выполнит QC автоматически; в план попадут готовые карточки и исправимые ошибки.", "Create a DRAFT for the selected item. Drip Feed prepares the revision and runs QC automatically; ready listings and fixable errors enter the plan.")}</p></div>
          <button className="icon-button" type="button" aria-label={tr("Обновить кандидатов", "Refresh candidates")} disabled={loading || Boolean(busyId)} onClick={() => setReload((value) => value + 1)}><RefreshCw size={15} /></button>
        </div>
        {aiStatusLoading ? <p className="inline-note">{tr("Читаем статус AI-конфигурации; этот запрос не вызывает OpenAI.", "Reading AI config status; this request does not call OpenAI.")}</p> : null}
        {aiStatus && !aiStatus.available ? <p className="inline-note">{tr("AI-подсказки выключены или не настроены; ключ не проверяется внешним запросом.", "AI suggestions are disabled or not configured; API key is not probed externally.")}</p> : null}
        {aiError ? <p className="inline-note" role="alert">{aiError}</p> : null}
        <div className="import-form-grid">
          <label className="field-label">{tr("Аккаунт OTTO", "OTTO account")}
            <select value={account} onChange={(event) => { choose(event.target.value as "JV" | "XL"); setPage(1); setData(null); }}>
              <option value="JV">JV Möbel (JV)</option><option value="XL">XL Möbel (XL)</option>
            </select>
          </label>
          <form className="item-search" onSubmit={search}><input aria-label={tr("Поиск кандидатов", "Search candidates")} placeholder={tr("Старый EAN, SKU или название", "Old EAN, SKU, or title")} value={queryDraft} onChange={(event) => setQueryDraft(event.target.value)} /><button className="primary-action button-action" type="submit">{tr("Поиск", "Search")}</button></form>
        </div>
        {notice ? <div className="success-banner" role="status">{notice}</div> : null}
        {loading ? <ApiState kind="loading" label={tr("Загружаем production-кандидатов…", "Loading production candidates…")} /> : null}
        {error ? <ApiState kind="error" description={error} onRetry={() => setReload((value) => value + 1)} /> : null}
        {!loading && !error && data?.items.length === 0 ? <ApiState kind="empty" title={tr("Кандидаты не найдены", "No candidates found")} description={tr("Для аккаунта и фильтра нет открытых кандидатов.", "No open candidates match this account and filter.")} /> : null}
        {data?.items.length ? <div className="restart-table-wrap"><table className="restart-table">
          <thead><tr><th>{tr("Старый товар", "Source product")}</th><th>{tr("Период", "Period")}</th><th>{tr("Источник", "Source")}</th><th>{tr("Состояние", "State")}</th><th>{tr("Операция", "Operation")}</th><th>{tr("Действие", "Action")}</th></tr></thead>
          <tbody>{data.items.map((product) => <tr key={product.candidateEpisodeId}>
            <td><strong>{product.title || tr("Без названия в source snapshot", "Untitled in source snapshot")}</strong><br /><span className="mono-value">EAN {product.ean || "—"} · SKU {product.sku || "—"}</span>
              {titleSuggestions[product.candidateEpisodeId] ? <p className="inline-note">{tr("Черновик AI:", "AI draft:")} {titleSuggestions[product.candidateEpisodeId]} · {tr("проверьте вручную, не сохранён", "review manually, not saved")}</p> : null}</td>
            <td>{product.period || "—"}</td><td>{product.source} · {product.factoryName || product.factoryId || "—"}</td>
            <td><span className="status-pill">{product.dataScope} / {product.episodeState} / {product.classification}</span></td>
            <td>{product.operationId ? <><span className="status-pill">{product.operationStatus || "DRAFT"}</span><br /><span className="mono-value">{product.operationId.slice(0, 8)} · v{product.operationVersion ?? "—"} · rev {product.currentRevisionNumber ?? 0}</span></> : <span className="inline-note">{tr("Операция ещё не создана", "Operation not created yet")}</span>}</td>
            <td>{product.operationId ? <span className="inline-note">{product.operationStatus === "READY"
              ? tr("QC пройден. Карточка доступна для Drip Feed.", "QC passed. Listing ready for Drip Feed.")
              : tr("Подготовка и QC будут выполнены автоматически через Drip Feed.", "Preparation and QC run automatically via Drip Feed.")}</span> : <button type="button" className="primary-action button-action" disabled={Boolean(busyId) || product.dataScope !== "PRODUCTION" || product.episodeState !== "OPEN" || product.classification !== "EXACT_CODE"} onClick={() => void createOperation(product)}>{busyId === product.candidateEpisodeId ? tr("Сохраняем…", "Saving…") : tr("Создать DRAFT", "Create DRAFT")}</button>}
              {aiStatus?.available && product.title?.trim() && product.dataScope === "PRODUCTION" && product.episodeState === "OPEN" && product.classification === "EXACT_CODE" ? <button type="button" className="primary-action button-action" disabled={Boolean(aiBusyId)} onClick={() => void suggestTitle(product)}>{aiBusyId === product.candidateEpisodeId ? tr("Запрашиваем AI…", "Requesting AI…") : tr("Черновик названия AI", "AI title draft")}</button> : null}</td>
          </tr>)}</tbody>
        </table></div> : null}
        {data?.page ? <div className="pagination-bar"><span>{tr("Страница", "Page")} {data.page.page} {tr("из", "of")} {Math.max(1, data.page.totalPages)} · {tr("всего", "total")} {data.page.total.toLocaleString(locale)}</span><div>
          <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)}>{tr("Назад", "Previous")}</button>
          <button type="button" disabled={page >= data.page.totalPages || loading} onClick={() => setPage((value) => value + 1)}>{tr("Дальше", "Next")}</button>
        </div></div> : null}
      </section>
      <p className="safe-note">{tr("Подготовка использует account-scoped источники и локально резервирует GTIN после проверок. QC выполняется автоматически внутри Drip Feed. Внешняя публикация отдельно защищена серверными флагами.", "Preparation uses account-scoped sources and reserves GTINs locally after checks. QC runs automatically inside Drip Feed. External publishing is separately guarded by server flags.")}</p>
    </div>
  </section>;
}
