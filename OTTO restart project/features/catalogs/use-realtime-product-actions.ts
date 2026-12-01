"use client";

import { useEffect, useRef } from "react";
import type { RestartAccount } from "@/features/api/types";

export type OperatorActionKey =
  | "sync"
  | "defaults"
  | "ai-attributes"
  | "ai-title"
  | "assign-ean"
  | "ai-category"
  | "drip"
  | "portal-media";

export const ALLOWED_OPERATOR_ACTION_KEYS = new Set<OperatorActionKey>([
  "sync",
  "defaults",
  "ai-attributes",
  "ai-title",
  "assign-ean",
  "ai-category",
  "drip",
  "portal-media",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function extractLegacyLocalActions(raw: string | null): Partial<Record<OperatorActionKey, string[]>> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const byAction: Partial<Record<OperatorActionKey, Set<string>>> = {};
    for (const [productId, actions] of Object.entries(parsed as Record<string, unknown>)) {
      if (!UUID_RE.test(productId) || !actions || typeof actions !== "object" || Array.isArray(actions)) {
        continue;
      }
      for (const [actionKey, flag] of Object.entries(actions as Record<string, unknown>)) {
        if (!flag || !ALLOWED_OPERATOR_ACTION_KEYS.has(actionKey as OperatorActionKey)) continue;
        const key = actionKey as OperatorActionKey;
        if (!byAction[key]) byAction[key] = new Set<string>();
        byAction[key]!.add(productId);
      }
    }
    const result: Partial<Record<OperatorActionKey, string[]>> = {};
    for (const [key, set] of Object.entries(byAction) as Array<[OperatorActionKey, Set<string>]>) {
      if (set.size > 0) result[key] = Array.from(set);
    }
    return result;
  } catch {
    return {};
  }
}

export interface ProductActionMarkedEvent {
  account: RestartAccount;
  action: string;
  candidateIds: string[];
  at?: string;
  by?: string;
}

export function mergeOperatorActionMap(
  prev: Record<string, Record<string, { at?: string; by?: string }>>,
  candidateIds: string[],
  action: string,
  meta: { at?: string; by?: string } = {},
): Record<string, Record<string, { at?: string; by?: string }>> {
  if (!candidateIds.length || !action) return prev;
  let changed = false;
  const next = { ...prev };
  for (const id of candidateIds) {
    if (!id) continue;
    const existing = next[id];
    const currentMeta = existing?.[action];
    if (currentMeta && currentMeta.at === meta.at && currentMeta.by === meta.by) {
      continue;
    }
    next[id] = { ...(existing || {}), [action]: meta };
    changed = true;
  }
  return changed ? next : prev;
}

export function useRealtimeProductActions({
  account,
  enabled,
  onActionMarked,
}: {
  account: RestartAccount;
  enabled: boolean;
  onActionMarked: (event: ProductActionMarkedEvent) => void;
}) {
  const callbackRef = useRef(onActionMarked);
  callbackRef.current = onActionMarked;

  useEffect(() => {
    if (!enabled || typeof window === "undefined" || typeof EventSource === "undefined") {
      return;
    }

    const url = `/restart/api/backend/events/stream?account=${encodeURIComponent(account)}`;
    const source = new EventSource(url, { withCredentials: true });

    const handleMarked = (rawEvent: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(rawEvent.data || "{}")) as Partial<ProductActionMarkedEvent>;
        if (
          parsed &&
          parsed.account === account &&
          typeof parsed.action === "string" &&
          Array.isArray(parsed.candidateIds) &&
          parsed.candidateIds.length > 0
        ) {
          callbackRef.current({
            account: parsed.account,
            action: parsed.action,
            candidateIds: parsed.candidateIds.filter((id): id is string => typeof id === "string" && id.length > 0),
            at: typeof parsed.at === "string" ? parsed.at : undefined,
            by: typeof parsed.by === "string" ? parsed.by : undefined,
          });
        }
      } catch {
        // Ignore malformed SSE payloads
      }
    };

    source.addEventListener("product_action_marked", handleMarked as EventListener);

    return () => {
      source.removeEventListener("product_action_marked", handleMarked as EventListener);
      source.close();
    };
  }, [account, enabled]);
}
