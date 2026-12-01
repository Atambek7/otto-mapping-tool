"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, Pencil, X } from "lucide-react";
import { RestartApiClient, RestartApiError } from "@/features/api/client";
import type { RestartAccount } from "@/features/api/types";
import type { CatalogProductItem } from "@/features/catalogs/types";
import { assignSelectedEan, buildBulkProposal, saveBulkProposal, type BulkContentProposal, type CatalogBulkAction } from "@/features/catalogs/bulk-actions";
import { useLocaleText } from "@/features/i18n";
import "./production-bulk-actions.css";

interface ResultRow {
  id: string; label: string; key: string; checked: boolean;
  proposal?: BulkContentProposal; ean?: string; error?: string; applied?: boolean;
}

export function ProductionBulkActions({ action, products, account, onClose, onSaved, onActionCompleted }: {
  action: CatalogBulkAction; products: CatalogProductItem[]; account: RestartAccount;
  onClose: () => void; onSaved: () => void;
  onActionCompleted?: (action: CatalogBulkAction, candidateIds: string[]) => void;
}) {
  const { tr, isEn } = useLocaleText();
  const titles: Record<CatalogBulkAction, string> = {
    "assign-ean": tr("Назначить новые EAN", "Assign New EANs"),
    defaults: tr("Стандартные значения", "Default Values"),
    "ai-title": tr("ИИ-названия", "AI Titles"),
    "ai-category": tr("ИИ-категории", "AI Categories"),
    "ai-attributes": tr("ИИ-характеристики по фото", "AI Attributes from Photo"),
  };
  const api = useMemo(() => new RestartApiClient(), []);
  const dialog = useRef<HTMLDialogElement>(null);
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const [rows, setRows] = useState<ResultRow[]>(() => products.map((product) => ({
    id: product.id, label: `${product.sourceEan || product.ean} · ${product.title}`,
    key: crypto.randomUUID(), checked: true,
  })));
  const [phase, setPhase] = useState<"idle" | "running" | "review" | "saving" | "done">("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState("");
  const busy = phase === "running" || phase === "saving";
  const isEan = action === "assign-ean";
  const isAiTitle = action === "ai-title";
  const pending = rows.filter((row) => row.proposal?.changes.length && row.checked && !row.applied);

  function startEditingTitle(rowId: string, currentProposed: string) {
    setEditingRowId(rowId);
    setEditingTitleValue(currentProposed);
  }

  function cancelEditingTitle() {
    setEditingRowId(null);
    setEditingTitleValue("");
  }

  function commitEditingTitle(rowId: string) {
    const nextTitle = editingTitleValue.trim();
    if (!nextTitle) {
      cancelEditingTitle();
      return;
    }
    const titleField = isEn ? "Title" : "Название";
    setRows((current) =>
      current.map((item) => {
        if (item.id !== rowId || !item.proposal) return item;
        const updatedAfter = { ...item.proposal.after, title: nextTitle };
        const otherChanges = item.proposal.changes.filter(
          (c) => c.field !== "Название" && c.field !== "Title",
        );
        const updatedChanges =
          item.proposal.before.title !== nextTitle
            ? [{ field: titleField, before: item.proposal.before.title, after: nextTitle }, ...otherChanges]
            : otherChanges;
        return {
          ...item,
          proposal: {
            ...item.proposal,
            after: updatedAfter,
            changes: updatedChanges,
          },
        };
      }),
    );
    setEditingRowId(null);
    setEditingTitleValue("");
  }

  useEffect(() => {
    mounted.current = true;
    dialog.current?.showModal();
    return () => { mounted.current = false; controller.current?.abort(); dialog.current?.close(); };
  }, []);

  useEffect(() => {
    const hasUnsavedWork = busy || (!isEan && pending.length > 0);
    if (!hasUnsavedWork) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [busy, isEan, pending.length]);

  async function requestProposals() {
    if (busy) return;
    const targets = rows.filter((row) => !row.applied && !row.ean && (!row.proposal || row.error));
    if (!targets.length) return;
    const abort = new AbortController(); controller.current = abort;
    setPhase("running"); setProgress({ done: 0, total: targets.length });
    let cursor = 0, completed = 0;
    const assignedIds: string[] = [];
    const noChangeIds: string[] = [];
    async function worker() {
      while (!abort.signal.aborted) {
        const row = targets[cursor++]; if (!row) return;
        try {
          const result = isEan
            ? { ean: await assignSelectedEan(api, row.id, account, row.key, abort.signal, isEn) }
            : { proposal: await buildBulkProposal(api, action as Exclude<CatalogBulkAction, "assign-ean">, row.id, account, abort.signal, isEn) };
          if (isEan && "ean" in result && result.ean) {
            assignedIds.push(row.id);
          } else if (!isEan && "proposal" in result && result.proposal && result.proposal.changes.length === 0) {
            noChangeIds.push(row.id);
          }
          if (mounted.current) setRows((current) => current.map((item) => item.id === row.id ? { ...item, ...result, error: undefined } : item));
        } catch (error) {
          if (mounted.current) setRows((current) => current.map((item) => item.id === row.id ? { ...item, error: abort.signal.aborted ? tr("Запрос отменён", "Request cancelled") : error instanceof Error ? error.message : String(error) } : item));
        } finally {
          completed += 1;
          if (mounted.current) setProgress({ done: completed, total: targets.length });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(isEan ? 1 : 2, targets.length) }, () => worker()));
    if (mounted.current) {
      setPhase(isEan ? "done" : "review");
      if (isEan) {
        if (assignedIds.length) onActionCompleted?.(action, assignedIds);
        onSaved();
      } else if (noChangeIds.length) {
        onActionCompleted?.(action, noChangeIds);
      }
    }
  }

  async function applySelected() {
    if (busy || !pending.length) return;
    setPhase("saving"); setProgress({ done: 0, total: pending.length });
    const targets = [...pending];
    let cursor = 0, done = 0;
    const savedIds: string[] = [];
    async function saveWorker() {
      while (true) {
        const row = targets[cursor++];
        if (!row) return;
        try {
          await saveBulkProposal(api, row.proposal!, `${row.key}-save`);
          savedIds.push(row.id);
          if (mounted.current) setRows((current) => current.map((item) => item.id === row.id ? { ...item, applied: true, error: undefined } : item));
        } catch (error) {
          const message = error instanceof RestartApiError && error.code === "VERSION_CONFLICT"
            ? tr("Карточка уже изменена. Закройте окно и обновите данные; чужие изменения не перезаписаны.", "Card has already been modified. Close and refresh; external edits were not overwritten.")
            : error instanceof Error ? error.message : String(error);
          if (mounted.current) setRows((current) => current.map((item) => item.id === row.id ? { ...item, error: message } : item));
        } finally {
          done += 1;
          if (mounted.current) setProgress({ done, total: targets.length });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, targets.length) }, () => saveWorker()));
    if (mounted.current) {
      setPhase("review");
      if (savedIds.length) onActionCompleted?.(action, savedIds);
      onSaved();
    }
  }

  return <dialog ref={dialog} className="production-bulk-dialog" aria-labelledby="production-bulk-title" onCancel={(event) => {
    event.preventDefault(); if (phase !== "saving") { controller.current?.abort(); onClose(); }
  }}>
    <header><div><h2 id="production-bulk-title">{titles[action]}</h2><p>{account} · {tr(`выбрано ${products.length} товаров`, `selected ${products.length} products`)}</p></div><button type="button" aria-label={tr("Закрыть", "Close")} disabled={phase === "saving"} onClick={() => { controller.current?.abort(); onClose(); }}><X size={20} /></button></header>
    <div className="production-bulk-body">
      <p className="production-bulk-note">{isEan
        ? tr("Будет назначен один свободный EAN из пула каждому выбранному товару. Уже назначенные EAN сохранятся. Публикация не запускается.", "One available pool EAN will be assigned to each selected product. Existing EANs are preserved. Publication is not started.")
        : tr("Получите предложения, проверьте изменения и сохраните выбранные карточки на сервере. Цена и EAN не меняются. После сохранения потребуется повторная проверка карточки.", "Generate proposals, review changes, and save selected cards on the server. Price and EAN remain unchanged. Card re-validation is required after saving.")}</p>
      {busy ? <div className="production-bulk-progress" role="status"><Loader2 size={16} className="spin" />{phase === "saving" ? tr("Сохранение", "Saving") : isEan ? tr("Назначение EAN", "Assigning EAN") : tr("Подготовка предложений", "Preparing proposals")}: {progress.done} / {progress.total}<progress value={progress.done} max={progress.total || 1} /></div> : null}
      {rows.map((row) => <article className="production-bulk-product" key={row.id}>
        <div className="production-bulk-product-heading">{!isEan && row.proposal?.changes.length && !row.applied ? <input type="checkbox" checked={row.checked} disabled={busy} aria-label={`${tr("Сохранить", "Save")} ${row.label}`} onChange={(event) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, checked: event.target.checked } : item))} /> : null}<strong>{row.label}</strong>{row.applied ? <span className="production-bulk-success"><Check size={14} />{tr("Сохранено", "Saved")}</span> : null}</div>
        {row.ean ? <p className="production-bulk-success">{tr("Назначен EAN:", "Assigned EAN:")} <code>{row.ean}</code></p> : null}
        {row.error ? <p role="alert" className="production-bulk-error">{row.error}</p> : null}
        {row.proposal ? row.proposal.changes.length ? <div className="production-bulk-diff"><div className="production-bulk-diff-head"><span>{tr("Поле", "Field")}</span><span>{tr("Сейчас", "Current")}</span><span>{tr("Предлагается", "Proposed")}</span></div>{row.proposal.changes.map((change) => {
          const canEditTitle = isAiTitle && !row.applied && !busy && (change.field === "Название" || change.field === "Title");
          const isEditingThis = canEditTitle && editingRowId === row.id;
          return <div key={change.field}>
            <strong>{change.field}</strong>
            <span>{change.before || "—"}</span>
            {isEditingThis ? (
              <div className="production-bulk-edit-wrap">
                <input
                  type="text"
                  className="production-bulk-edit-input"
                  value={editingTitleValue}
                  autoFocus
                  onChange={(e) => setEditingTitleValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitEditingTitle(row.id);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelEditingTitle();
                    }
                  }}
                  aria-label={tr("Редактировать предлагаемое название", "Edit proposed title")}
                />
                <span className={`production-bulk-edit-len ${editingTitleValue.trim().length > 70 ? "is-over" : ""}`}>
                  {editingTitleValue.trim().length}/70
                </span>
                <button
                  type="button"
                  className="production-bulk-edit-icon is-confirm"
                  title={tr("Применить", "Apply")}
                  aria-label={tr("Применить", "Apply")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => commitEditingTitle(row.id)}
                >
                  <Check size={14} />
                </button>
                <button
                  type="button"
                  className="production-bulk-edit-icon"
                  title={tr("Отмена", "Cancel")}
                  aria-label={tr("Отмена", "Cancel")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={cancelEditingTitle}
                >
                  <X size={14} />
                </button>
              </div>
            ) : (
              <span className="production-bulk-proposed-cell">
                <span>{change.after || "—"}</span>
                {canEditTitle ? (
                  <button
                    type="button"
                    className="production-bulk-edit-btn"
                    title={tr("Редактировать название вручную", "Edit title manually")}
                    aria-label={tr("Редактировать название вручную", "Edit title manually")}
                    onClick={() => startEditingTitle(row.id, change.after || "")}
                  >
                    <Pencil size={13} />
                  </button>
                ) : null}
              </span>
            )}
          </div>;
        })}</div> : <p className="production-bulk-note">{tr("Изменений не требуется.", "No changes required.")}</p> : null}
      </article>)}
    </div>
    <footer><span>{isEan
      ? `${tr("EAN назначены:", "EANs assigned:")} ${rows.filter((row) => row.ean).length}${rows.some((row) => row.error) ? ` · ${tr("ошибок:", "errors:")} ${rows.filter((row) => row.error).length}` : ""}`
      : `${tr("Сохранено:", "Saved:")} ${rows.filter((row) => row.applied).length} · ${tr("к сохранению:", "to save:")} ${pending.length}${rows.some((row) => row.error) ? ` · ${tr("ошибок:", "errors:")} ${rows.filter((row) => row.error).length}` : ""}`}</span><div>
      <button type="button" className="catalog-action-btn" disabled={phase === "saving"} onClick={() => { controller.current?.abort(); onClose(); }}>{tr("Закрыть", "Close")}</button>
      {!busy && rows.some((row) => !row.applied && !row.ean && (!row.proposal || row.error)) ? <button type="button" className="catalog-action-btn" onClick={() => void requestProposals()}>{phase === "idle" ? isEan ? tr("Назначить EAN", "Assign EANs") : tr("Получить предложения", "Get proposals") : tr("Повторить ошибки", "Retry errors")}</button> : null}
      {!isEan && pending.length ? <button type="button" className="primary-action" disabled={busy} onClick={() => void applySelected()}>{tr("Сохранить изменения", "Save changes")} ({pending.length})</button> : null}
    </div></footer>
  </dialog>;
}
