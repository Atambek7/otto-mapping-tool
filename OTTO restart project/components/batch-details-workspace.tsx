"use client";

import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import Link from "next/link";
import { ArrowLeft, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { RestartApiClient } from "@/features/api/client";
import type { RestartAccount, RestartBatch, RestartBatchItem, RestartPageInfo } from "@/features/api/types";
import { useLocaleText } from "@/features/i18n";

export function BatchDetailsWorkspace({ batchId }: { batchId: string }) {
  const { tr, locale } = useLocaleText();
  const [account, setAccount] = useState<RestartAccount | "">("");
  const [batch, setBatch] = useState<RestartBatch | null>(null);
  const [items, setItems] = useState<RestartBatchItem[]>([]);
  const [pageInfo, setPageInfo] = useState<RestartPageInfo | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const client = useMemo(() => { try { return new RestartApiClient(); } catch { return null; } }, []);

  useEffect(() => {
    if (!account) return;
    let active = true;
    setLoading(true); setError("");
    const api = client;
    if (!api) {
      setError(tr("Не удалось создать клиент OttoRestart. Проверьте BFF и конфигурацию авторизации.", "Failed to initialize OttoRestart client. Check BFF and auth configuration."));
      setLoading(false);
      return;
    }
    void Promise.all([
      api.getBatch(batchId, account),
      api.listBatchItems(batchId, account, { page, pageSize: 50, query: query || undefined }),
    ]).then(([batchResult, itemResult]) => {
      if (!active) return;
      setBatch(batchResult); setItems(itemResult.items); setPageInfo(itemResult.page);
    }).catch((cause: unknown) => {
      if (active) setError(cause instanceof Error ? cause.message : tr("Не удалось загрузить партию.", "Failed to load batch."));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [account, batchId, client, page, query, reload, tr]);

  function applySearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setPage(1); setQuery(search.trim());
  }

  return <div className="workspace-stack">
    <div className="detail-toolbar"><Link className="text-link" href="/batches"><ArrowLeft size={14} /> {tr("Все партии", "All batches")}</Link>
      <label className="field-label detail-account">{tr("Аккаунт партии", "Batch account")}
        <select value={account} onChange={(event) => { setAccount(event.target.value as RestartAccount | ""); setBatch(null); setItems([]); setPage(1); }}>
          <option value="">{tr("Выберите аккаунт", "Select account")}</option><option value="JV">JV</option><option value="XL">XL</option>
        </select>
      </label>
    </div>
    {loading ? <ApiState kind="loading" label={tr("Загружаем партию и список EAN…", "Loading batch and EAN list…")} /> : null}
    {error ? <ApiState kind="error" description={error} onRetry={() => setReload((value) => value + 1)} /> : null}
    {batch ? <section className="surface-card batches-list-card">
      <div className="card-heading"><div><div className="eyebrow">{batch.account} · {batch.period}</div><h2>{batch.name}</h2><p>{batch.itemCount.toLocaleString(locale)} {tr("кандидатных EAN · создана", "candidate EANs · created")} {new Date(batch.createdAt).toLocaleString(locale)}</p></div><span className="status-pill">{batch.status}</span></div>
      <form className="item-search" onSubmit={applySearch}><input aria-label={tr("Поиск EAN", "Search EAN")} placeholder={tr("Найти исходный EAN", "Find source EAN")} value={search} onChange={(event) => setSearch(event.target.value)} /><button className="primary-action button-action" type="submit">{tr("Поиск", "Search")}</button></form>
      {items.length ? <div className="restart-table-wrap"><table className="restart-table"><thead><tr><th>{tr("Строка", "Row")}</th><th>{tr("Исходный EAN", "Source EAN")}</th><th>{tr("Аккаунт", "Account")}</th><th>{tr("Подготовка", "Preparation")}</th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.id}><td>{item.rowNumber}</td><td className="mono-value">{item.sourceEan}</td><td>{item.account}</td><td><span className="status-pill">{tr("Импортирован", "Imported")}</span></td></tr>)}</tbody>
      </table></div> : <div className="table-empty">{tr("Кандидатов по этому фильтру нет.", "No candidates match this filter.")}</div>}
      {pageInfo ? <div className="pagination-bar"><span>{tr("Страница", "Page")} {pageInfo.page} {tr("из", "of")} {Math.max(1, pageInfo.totalPages)} · {tr("всего", "total")} {pageInfo.totalItems.toLocaleString(locale)}</span><div>
        <button type="button" aria-label={tr("Предыдущая страница", "Previous page")} disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)}><ChevronLeft size={16} /></button>
        <button type="button" aria-label={tr("Следующая страница", "Next page")} disabled={page >= pageInfo.totalPages || loading} onClick={() => setPage((value) => value + 1)}><ChevronRight size={16} /></button>
      </div></div> : null}
      <div className="safe-note"><RefreshCw size={14} /> {tr("Здесь пока только импортированные кандидаты. Проверки OTTO и публикация отключены.", "Only imported candidates are shown here. OTTO checks and publishing are disabled.")}</div>
    </section> : null}
  </div>;
}
