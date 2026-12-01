"use client";

import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { RestartApiClient } from "@/features/api/client";
import type { RestartAccount, RestartEvent } from "@/features/api/types";
import { useLocaleText } from "@/features/i18n";

export function RestartHistoryWorkspace() {
  const { tr, locale } = useLocaleText();
  const [account, setAccount] = useState<RestartAccount | "">("");
  const [events, setEvents] = useState<RestartEvent[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const client = useMemo(() => { try { return new RestartApiClient(); } catch { return null; } }, []);

  const load = async (selected: RestartAccount) => {
    setLoading(true); setError("");
    try {
      const api = client ?? new RestartApiClient();
      const result = await api.listEvents(selected, { page: 1, pageSize: 50 });
      setEvents(result.items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("Не удалось загрузить историю.", "Failed to load history."));
    } finally { setLoading(false); }
  };

  useEffect(() => { if (account) void load(account); else setEvents([]); /* account drives this request */ }, [account]);

  return <div className="workspace-stack">
    <section className="surface-card batches-list-card">
      <div className="card-heading"><div><h2>{tr("События OttoRestart", "OttoRestart Events")}</h2><p>{tr("История импорта партий и загрузки EAN, отдельно по аккаунту.", "Batch import and EAN upload history, scoped by account.")}</p></div>
        {account ? <button className="icon-button" aria-label={tr("Обновить историю", "Refresh history")} onClick={() => void load(account)} type="button"><RefreshCw size={15} /></button> : null}
      </div>
      <label className="field-label detail-account">{tr("Аккаунт OTTO", "OTTO account")}
        <select value={account} onChange={(event) => setAccount(event.target.value as RestartAccount | "")}>
          <option value="">{tr("Выберите аккаунт", "Select account")}</option><option value="JV">JV</option><option value="XL">XL</option>
        </select>
      </label>
      {loading ? <ApiState kind="loading" label={tr("Загружаем историю…", "Loading history…")} /> : null}
      {error ? <ApiState kind="error" description={error} onRetry={() => { if (account) void load(account); }} /> : null}
      {account && !loading && !error ? events.length ? <div className="restart-table-wrap"><table className="restart-table"><thead><tr><th>{tr("Событие", "Event")}</th><th>{tr("Объект", "Object")}</th><th>{tr("Детали", "Details")}</th><th>{tr("Время", "Time")}</th></tr></thead>
        <tbody>{events.map((event) => <tr key={event.id}><td><span className="status-pill">{event.eventType}</span></td><td>{event.entityType} · <span className="mono-value">{event.entityId.slice(0, 12)}</span></td><td>{event.summary}</td><td>{new Date(event.createdAt).toLocaleString(locale)}</td></tr>)}</tbody>
      </table></div> : <div className="table-empty">{tr("Событий пока нет.", "No events yet.")}</div> : null}
    </section>
  </div>;
}
