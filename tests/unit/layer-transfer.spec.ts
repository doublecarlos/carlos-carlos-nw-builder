// Tests for lib/layer-transfer.ts: an entry moves verbatim, a copy leaves the source alone, and
// an existing entry in the target is detected so the UI can ask before overwriting it.
import { describe, expect, it } from "vitest";
import { emptyOverlay } from "../../src/data/catalog";
import { hasEntry, transferEntry } from "../../src/lib/layer-transfer";
import type { CatalogOverlay, Item } from "../../src/types";

const item = (id: string, name = id): Item => ({
  id,
  name,
  filter: "ring",
  bonuses: ["b1"],
});

const withItems = (items: CatalogOverlay["items"]): CatalogOverlay => ({
  ...emptyOverlay(),
  items,
});

describe("transferEntry", () => {
  it("moves the entry out of the source and into the target", () => {
    const from = withItems({ x: item("x", "Edited"), y: item("y") });
    const result = transferEntry(from, emptyOverlay(), "items", "x");
    expect(result?.to.items.x).toEqual(item("x", "Edited"));
    // Only the moved entry leaves the source.
    expect(result?.from.items).toEqual({ y: item("y") });
  });

  it("keeps the source as it was for a copy", () => {
    const from = withItems({ x: item("x") });
    const result = transferEntry(from, emptyOverlay(), "items", "x", {
      keepSource: true,
    });
    expect(result?.from).toEqual(from);
    expect(result?.to.items.x).toEqual(item("x"));
  });

  it("carries a tombstone as a tombstone", () => {
    const from = withItems({ x: null });
    const result = transferEntry(from, emptyOverlay(), "items", "x");
    expect(result?.to.items).toEqual({ x: null });
    expect(result?.from.items).toEqual({});
  });

  it("overwrites the target's own entry", () => {
    const from = withItems({ x: item("x", "Source") });
    const to = withItems({ x: item("x", "Target") });
    expect(hasEntry(to, "items", "x")).toBe(true);
    const result = transferEntry(from, to, "items", "x");
    expect(result?.to.items.x?.name).toBe("Source");
  });

  it("returns null when the source has nothing to move", () => {
    expect(
      transferEntry(emptyOverlay(), emptyOverlay(), "items", "x"),
    ).toBeNull();
  });

  it("leaves both inputs unchanged", () => {
    const from = withItems({ x: item("x") });
    const to = emptyOverlay();
    transferEntry(from, to, "items", "x");
    expect(from.items.x).toEqual(item("x"));
    expect(to.items).toEqual({});
  });
});

describe("hasEntry", () => {
  it("counts a tombstone as an entry, and an absent id as none", () => {
    const overlay = withItems({ x: null });
    expect(hasEntry(overlay, "items", "x")).toBe(true);
    expect(hasEntry(overlay, "items", "y")).toBe(false);
  });
});
