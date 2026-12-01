import test from "node:test";
import assert from "node:assert/strict";
import {
  extractLegacyLocalActions,
  mergeOperatorActionMap,
} from "../features/catalogs/use-realtime-product-actions.ts";

test("mergeOperatorActionMap merges actions across multiple products without mutating previous map", () => {
  const initial = {
    "p-1": { defaults: { at: "2026-12-01T10:00:00Z", by: "atambek" } },
  };
  const updated = mergeOperatorActionMap(initial, ["p-1", "p-2"], "ai-title", {
    at: "2026-12-01T10:05:00Z",
    by: "roman",
  });

  assert.notEqual(updated, initial);
  assert.deepEqual(initial["p-1"], { defaults: { at: "2026-12-01T10:00:00Z", by: "atambek" } });
  assert.equal(updated["p-1"].defaults.by, "atambek");
  assert.equal(updated["p-1"]["ai-title"].by, "roman");
  assert.equal(updated["p-2"]["ai-title"].by, "roman");

  const noop = mergeOperatorActionMap(updated, ["p-1", "p-2"], "ai-title", {
    at: "2026-12-01T10:05:00Z",
    by: "roman",
  });
  assert.equal(noop, updated);
});

test("extractLegacyLocalActions filters valid UUIDs and allowed actions and groups by action", () => {
  const id1 = "11111111-1111-4111-8111-111111111111";
  const id2 = "22222222-2222-4222-8222-222222222222";
  const raw = JSON.stringify({
    [id1]: { defaults: true, "ai-attributes": true, unknown: true, "ai-title": false },
    [id2]: { defaults: true, "ai-title": true },
    "not-a-uuid": { defaults: true },
  });

  const grouped = extractLegacyLocalActions(raw);
  assert.deepEqual(grouped, {
    defaults: [id1, id2],
    "ai-attributes": [id1],
    "ai-title": [id2],
  });
  assert.deepEqual(extractLegacyLocalActions("invalid-json"), {});
  assert.deepEqual(extractLegacyLocalActions(null), {});
});
