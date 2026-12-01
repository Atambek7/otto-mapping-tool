"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, FileSpreadsheet, RefreshCw, ShieldCheck } from "lucide-react";
import { ApiState } from "@/components/api-state";
import { RestartApiClient } from "@/features/api/client";
import type { RestartAccount, RestartBatch, RestartBatchPreview, RestartPeriod } from "@/features/api/types";
import { useLocaleText } from "@/features/i18n";

function makeClient() {
  return new RestartApiClient();
}

export function BatchImportWorkspace() {
  const { tr, locale } = useLocaleText();
  const [account, setAccount] = useState<RestartAccount | "">("");
  const [period, setPeriod] = useState<RestartPeriod | "">("");
  const [name, setName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<RestartBatchPreview | null>(null);
  const [batches, setBatches] = useState<RestartBatch[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const idempotencyKey = useRef<string | null>(null);

  const canCreate = Boolean(preview && preview.sourceEans.length && !preview.invalidEans.length && !preview.duplicateCount);
  const client = useMemo(() => {
    try { return makeClient(); } catch { return null; }
  }, []);

  async function loadBatches(selected: RestartAccount) {
    setError("");
    try {
      const api = client ?? makeClient();
      const result = await api.listBatches(selected, { page: 1, pageSize: 20 });
      setBatches(result.items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("Не удалось загрузить партии.", "Failed to load batches."));
    }
  }

  useEffect(() => {
    if (account) void loadBatches(account);
    else setBatches([]);
    // loadBatches is tied to the selected account/client in this workspace.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  function chooseFile(nextFile: File | null) {
    idempotencyKey.current = null;
    setFile(nextFile);
    setPreview(null);
    setNotice("");
    setError("");
    if (nextFile && !name) setName(nextFile.name.replace(/\.[^.]+$/, ""));
  }

  async function runPreview() {
    if (!file || !account) {
      setError(tr("Выберите аккаунт и файл со старыми EAN.", "Select an account and a file with old EANs."));
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const api = client ?? makeClient();
      await api.getCsrfToken();
      const result = await api.previewImportFile(file, account, period || undefined);
      setPreview(result);
      idempotencyKey.current = null;
      if (!name.trim()) setName(file.name.replace(/\.[^.]+$/, ""));
    } catch (cause) {
      setPreview(null);
      setError(cause instanceof Error ? cause.message : tr("Предварительная проверка не выполнена.", "Dry-run preview failed."));
    } finally {
      setBusy(false);
    }
  }

  async function createBatch() {
    if (!canCreate || !preview || !account || !period || !name.trim()) {
      setError(tr("Для создания укажите аккаунт, период и имя партии; Dry-Run должен пройти без ошибок.", "Specify account, period, and batch name; Dry-Run must succeed with zero errors."));
      return;
    }
    const confirmed = window.confirm(
      tr(
        `Создать партию «${name.trim()}» для ${account} (${period}) из ${preview.sourceEans.length} EAN? Никакие EAN из нового пула не будут зарезервированы, данные в OTTO не отправляются.`,
        `Create batch "${name.trim()}" for ${account} (${period}) with ${preview.sourceEans.length} EANs? No new pool EANs will be reserved and no data is sent to OTTO.`,
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const api = client ?? makeClient();
      if (!client) await api.getCsrfToken();
      const batch = await api.createBatch(
        { account, period, name: name.trim(), sourceEans: preview.sourceEans },
        idempotencyKey.current ?? (idempotencyKey.current = window.crypto.randomUUID()),
      );
      setNotice(tr(`Партия ${batch.name} создана. Импортировано строк: ${batch.itemCount}.`, `Batch ${batch.name} created. Imported rows: ${batch.itemCount}.`));
      idempotencyKey.current = null;
      setPreview(null);
      setFile(null);
      await loadBatches(account);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("Не удалось создать партию.", "Failed to create batch."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="workspace-stack">
      <section className="surface-card import-card">
        <div className="card-heading">
          <div><h2>{tr("Импорт старых EAN", "Import old EANs")}</h2><p>{tr("Сначала проверьте файл. Dry-Run не сохраняет партию и не расходует новые EAN.", "Check the file first. Dry-Run does not save the batch or consume new EANs.")}</p></div>
          <FileSpreadsheet className="muted-icon" size={18} />
        </div>
        <div className="import-form-grid">
          <label className="field-label">{tr("Аккаунт OTTO", "OTTO account")}
            <select value={account} onChange={(event) => { idempotencyKey.current = null; setAccount(event.target.value as RestartAccount | ""); setPreview(null); }}>
              <option value="">{tr("Выберите JV или XL", "Select JV or XL")}</option><option value="JV">JV Möbel (JV)</option><option value="XL">XL Möbel (XL)</option>
            </select>
          </label>
          <label className="field-label">{tr("Период Restart", "Restart period")}
            <select value={period} onChange={(event) => { idempotencyKey.current = null; setPeriod(event.target.value as RestartPeriod | ""); setPreview(null); }}>
              <option value="">{tr("Выберите период", "Select period")}</option><option value="3M">{tr("3 месяца", "3 months")}</option><option value="12M">{tr("12 месяцев", "12 months")}</option>
            </select>
          </label>
          <label className="field-label import-name">{tr("Название партии", "Batch name")}
            <input maxLength={160} value={name} onChange={(event) => { idempotencyKey.current = null; setName(event.target.value); }} placeholder={tr("Например, Restart октябрь JV", "e.g., Restart October JV")} />
          </label>
          <label className="field-label import-file">{tr("Файл со старыми EAN", "File with old EANs")}
            <input accept=".xlsx,.csv,.txt" type="file" onChange={(event) => chooseFile(event.target.files?.[0] ?? null)} />
            <small>{file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KB` : tr("XLSX, CSV или TXT · до 20 MB · максимум 10 000 строк", "XLSX, CSV, or TXT · up to 20 MB · max 10,000 rows")}</small>
          </label>
        </div>
        <div className="import-actions">
          <button className="primary-action button-action" disabled={busy || !file || !account} onClick={() => void runPreview()} type="button">
            {busy ? <RefreshCw className="is-spinning" size={15} /> : <ShieldCheck size={15} />} {tr("Проверить файл", "Check file")}
          </button>
          {preview ? <span className="inline-note">{tr("Проверена только структура файла и контрольная цифра EAN.", "Only file structure and EAN check digits were validated.")}</span> : null}
        </div>

        {error ? <ApiState kind="error" description={error} /> : null}
        {notice ? <div className="success-banner" role="status">{notice}</div> : null}

        {preview ? <div className="preview-result">
          <div className="preview-summary">
            <div><strong>{preview.inputCount}</strong><span>{tr("строк прочитано", "rows read")}</span></div>
            <div><strong>{preview.uniqueCount}</strong><span>{tr("уникальных EAN", "unique EANs")}</span></div>
            <div className={preview.duplicateCount ? "has-issue" : ""}><strong>{preview.duplicateCount}</strong><span>{tr("дублей", "duplicates")}</span></div>
            <div className={preview.invalidEans.length ? "has-issue" : ""}><strong>{preview.invalidEans.length}</strong><span>{tr("не прошли проверку", "failed check")}</span></div>
          </div>
          {preview.duplicates?.length ? <p className="issue-list"><strong>{tr("Дубли:", "Duplicates:")}</strong> {preview.duplicates.slice(0, 20).join(", ")}</p> : null}
          {preview.invalidEans.length ? <p className="issue-list"><strong>{tr("Некорректные значения:", "Invalid values:")}</strong> {preview.invalidEans.slice(0, 20).join(", ")}</p> : null}
          <div className="preview-footer"><span>{preview.warnings[0]}</span>
            <button className="primary-action button-action" disabled={busy || !canCreate || !period || !name.trim()} onClick={() => void createBatch()} type="button">
              {tr("Создать партию", "Create batch")} <ArrowRight size={15} />
            </button>
          </div>
        </div> : null}
      </section>

      <section className="surface-card batches-list-card">
        <div className="card-heading"><div><h2>{tr("Последние партии", "Recent batches")}</h2><p>{account ? `${tr("Аккаунт", "Account")} ${account} · ${tr("последние 20", "latest 20")}` : tr("Выберите аккаунт, чтобы загрузить список", "Select an account to load batches")}</p></div>
          {account ? <button className="icon-button" aria-label={tr("Обновить список партий", "Refresh batch list")} onClick={() => void loadBatches(account)} type="button"><RefreshCw size={15} /></button> : null}
        </div>
        {account && batches.length ? <div className="restart-table-wrap"><table className="restart-table"><thead><tr><th>{tr("Название", "Name")}</th><th>{tr("Период", "Period")}</th><th>{tr("Строк", "Rows")}</th><th>{tr("Статус", "Status")}</th><th>{tr("Создана", "Created")}</th></tr></thead>
          <tbody>{batches.map((batch) => <tr key={batch.id}><td><Link className="text-link" href={`/batches/${batch.id}`}>{batch.name}</Link></td><td>{batch.period}</td><td>{batch.itemCount.toLocaleString(locale)}</td><td><span className="status-pill">{batch.status}</span></td><td>{new Date(batch.createdAt).toLocaleString(locale)}</td></tr>)}</tbody>
        </table></div> : account ? <div className="table-empty">{tr("Пока нет партий в этом аккаунте.", "No batches in this account yet.")}</div> : null}
      </section>
    </div>
  );
}
