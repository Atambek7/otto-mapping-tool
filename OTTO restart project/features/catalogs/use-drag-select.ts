import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";

export interface DragSelectionState {
  isDragging: boolean;
  anchorIndex: number | null;
  handleRowPointerDown: (index: number, id: string, event: React.PointerEvent<HTMLElement>) => void;
  handleCheckboxClick: (index: number, id: string, event: React.MouseEvent<HTMLInputElement>) => void;
}

/**
 * Compute next selection set after dragging from `anchorIndex` to `currentIndex`.
 * Pure helper exported for unit testing.
 */
export function applyDragRangeSelection(
  baseIds: readonly string[],
  orderedIds: readonly string[],
  anchorIndex: number,
  currentIndex: number,
  mode: "select" | "deselect",
): string[] {
  if (orderedIds.length === 0) return [...baseIds];
  const start = Math.max(0, Math.min(anchorIndex, currentIndex));
  const end = Math.min(orderedIds.length - 1, Math.max(anchorIndex, currentIndex));
  const next = new Set(baseIds);
  for (let i = start; i <= end; i += 1) {
    const rowId = orderedIds[i];
    if (!rowId) continue;
    if (mode === "select") {
      next.add(rowId);
    } else {
      next.delete(rowId);
    }
  }
  return Array.from(next);
}

const INTERACTIVE_SELECTOR =
  "a, button, select, textarea, [contenteditable='true'], [data-no-drag-select], input:not([type='checkbox'])";

/**
 * Index-based drag selection & Shift+Click range selection compatible with virtualized tables.
 */
export function useDragSelect(options: {
  orderedIds: readonly string[];
  selectedIds: readonly string[];
  onChange: (nextIds: string[]) => void;
  disabled?: boolean;
}): DragSelectionState {
  const { orderedIds, selectedIds, onChange, disabled = false } = options;

  const orderedIdsRef = useRef(orderedIds);
  const selectedIdsRef = useRef(selectedIds);
  const onChangeRef = useRef(onChange);
  orderedIdsRef.current = orderedIds;
  selectedIdsRef.current = selectedIds;
  onChangeRef.current = onChange;

  const [isDragging, setIsDragging] = useState(false);
  const anchorIndexRef = useRef<number | null>(null);
  const dragActiveRef = useRef(false);
  const dragModeRef = useRef<"select" | "deselect">("select");
  const dragBaseIdsRef = useRef<string[]>([]);
  const dragMovedRef = useRef(false);
  const lastHoverIndexRef = useRef<number | null>(null);
  const pointerYRef = useRef<number>(0);
  const suppressNextCheckboxClickRef = useRef(false);
  const suppressResetTimerRef = useRef<number | null>(null);

  const scheduleSuppressReset = useCallback(() => {
    if (suppressResetTimerRef.current !== null) {
      window.clearTimeout(suppressResetTimerRef.current);
    }
    suppressResetTimerRef.current = window.setTimeout(() => {
      suppressNextCheckboxClickRef.current = false;
      suppressResetTimerRef.current = null;
    }, 0);
  }, []);

  const finishDrag = useCallback(() => {
    if (!dragActiveRef.current) return;
    dragActiveRef.current = false;
    setIsDragging(false);
    document.body.style.userSelect = "";
    if (dragMovedRef.current || suppressNextCheckboxClickRef.current) {
      suppressNextCheckboxClickRef.current = true;
      scheduleSuppressReset();
    }
    dragMovedRef.current = false;
    lastHoverIndexRef.current = null;
  }, [scheduleSuppressReset]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && selectedIdsRef.current.length > 0) {
        const active = document.activeElement as HTMLElement | null;
        if (active && active.matches("input, textarea, select, [contenteditable='true']")) {
          return;
        }
        onChangeRef.current([]);
        anchorIndexRef.current = null;
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    if (!isDragging) return;

    const updateFromPoint = (clientX: number, clientY: number) => {
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      const row = el?.closest<HTMLElement>("[data-row-index]");
      if (!row) return;
      const idx = Number(row.dataset.rowIndex);
      if (!Number.isInteger(idx) || idx < 0) return;
      if (idx === lastHoverIndexRef.current) return;
      lastHoverIndexRef.current = idx;
      if (anchorIndexRef.current === null) return;
      if (idx !== anchorIndexRef.current) {
        dragMovedRef.current = true;
      }
      const next = applyDragRangeSelection(
        dragBaseIdsRef.current,
        orderedIdsRef.current,
        anchorIndexRef.current,
        idx,
        dragModeRef.current,
      );
      onChangeRef.current(next);
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!dragActiveRef.current) return;
      pointerYRef.current = event.clientY;
      updateFromPoint(event.clientX, event.clientY);
    };

    const handlePointerUp = () => finishDrag();

    let rafId = 0;
    const autoScroll = () => {
      if (!dragActiveRef.current) return;
      const edge = 72;
      const y = pointerYRef.current;
      const h = window.innerHeight;
      if (y > 0 && y < edge) {
        window.scrollBy(0, -Math.max(4, Math.round((edge - y) / 4)));
      } else if (y > h - edge) {
        window.scrollBy(0, Math.max(4, Math.round((y - (h - edge)) / 4)));
      }
      rafId = window.requestAnimationFrame(autoScroll);
    };
    rafId = window.requestAnimationFrame(autoScroll);

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    window.addEventListener("blur", handlePointerUp);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("blur", handlePointerUp);
    };
  }, [isDragging, finishDrag]);

  const handleRowPointerDown = useCallback(
    (index: number, id: string, event: React.PointerEvent<HTMLElement>) => {
      if (disabled || event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target && target.closest(INTERACTIVE_SELECTOR)) return;

      const isCheckbox = Boolean(target && target.matches("input[type='checkbox']"));
      const currentSelected = selectedIdsRef.current;
      const alreadySelected = currentSelected.includes(id);

      if (event.shiftKey && anchorIndexRef.current !== null) {
        event.preventDefault();
        const mode: "select" | "deselect" = alreadySelected ? "deselect" : "select";
        const next = applyDragRangeSelection(
          currentSelected,
          orderedIdsRef.current,
          anchorIndexRef.current,
          index,
          mode,
        );
        onChangeRef.current(next);
        if (isCheckbox) {
          suppressNextCheckboxClickRef.current = true;
          window.addEventListener("pointerup", scheduleSuppressReset, { once: true });
          window.addEventListener("pointercancel", scheduleSuppressReset, { once: true });
        }
        return;
      }

      // Only initiate drag from checkbox cell or non-interactive row area
      if (!isCheckbox && target?.closest(".td-name, .td-ean, .td-price, .td-category, .td-status")) {
        return;
      }

      dragActiveRef.current = true;
      dragMovedRef.current = false;
      anchorIndexRef.current = index;
      lastHoverIndexRef.current = index;
      dragModeRef.current = alreadySelected ? "deselect" : "select";
      dragBaseIdsRef.current = [...currentSelected];
      pointerYRef.current = event.clientY;
      document.body.style.userSelect = "none";
      setIsDragging(true);

      const next = applyDragRangeSelection(
        dragBaseIdsRef.current,
        orderedIdsRef.current,
        index,
        index,
        dragModeRef.current,
      );
      onChangeRef.current(next);
      if (isCheckbox) {
        if (suppressResetTimerRef.current !== null) {
          window.clearTimeout(suppressResetTimerRef.current);
          suppressResetTimerRef.current = null;
        }
        suppressNextCheckboxClickRef.current = true;
      }
    },
    [disabled, scheduleSuppressReset],
  );

  const handleCheckboxClick = useCallback(
    (index: number, id: string, event: React.MouseEvent<HTMLInputElement>) => {
      event.stopPropagation();
      if (suppressNextCheckboxClickRef.current) {
        suppressNextCheckboxClickRef.current = false;
        return;
      }
      const currentSelected = selectedIdsRef.current;
      const alreadySelected = currentSelected.includes(id);
      if (event.shiftKey && anchorIndexRef.current !== null) {
        const next = applyDragRangeSelection(
          currentSelected,
          orderedIdsRef.current,
          anchorIndexRef.current,
          index,
          alreadySelected ? "deselect" : "select",
        );
        onChangeRef.current(next);
        return;
      }
      anchorIndexRef.current = index;
      onChangeRef.current(
        alreadySelected ? currentSelected.filter((x) => x !== id) : [...currentSelected, id],
      );
    },
    [],
  );

  return {
    isDragging,
    anchorIndex: anchorIndexRef.current,
    handleRowPointerDown,
    handleCheckboxClick,
  };
}
