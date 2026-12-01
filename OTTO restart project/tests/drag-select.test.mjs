import test from "node:test";
import assert from "node:assert/strict";
import { applyDragRangeSelection } from "../features/catalogs/use-drag-select.ts";

test("applyDragRangeSelection selects forward and backward ranges across virtualized indices", () => {
  const ordered = ["p0", "p1", "p2", "p3", "p4", "p5"];
  const forward = applyDragRangeSelection([], ordered, 1, 4, "select");
  assert.deepEqual(forward, ["p1", "p2", "p3", "p4"]);

  const backward = applyDragRangeSelection(["p0"], ordered, 4, 2, "select");
  assert.deepEqual(backward, ["p0", "p2", "p3", "p4"]);
});

test("applyDragRangeSelection deselects range while preserving outside selections", () => {
  const ordered = ["p0", "p1", "p2", "p3", "p4"];
  const result = applyDragRangeSelection(["p0", "p1", "p2", "p3", "p4"], ordered, 1, 3, "deselect");
  assert.deepEqual(result, ["p0", "p4"]);
});
