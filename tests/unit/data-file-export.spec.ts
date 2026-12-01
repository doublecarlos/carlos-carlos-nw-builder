// What the maintainer export warns about when layers are kept out of the data files: only the
// problems leaving them out adds, never what the catalog on screen already reports.
import { describe, expect, it } from "vitest";
import * as catalog from "../../src/data/catalog";
import { exclusionFindings } from "../../src/lib/data-file-export";
import type { CatalogOverlay } from "../../src/types";

const overlay = (part: Partial<CatalogOverlay>): CatalogOverlay => ({
  ...catalog.emptyOverlay(),
  ...part,
});

// A shared layer adds a bonus that only the kept-out layer's item carries.
const shared = overlay({
  bonuses: { test_shared_bonus: { id: "test_shared_bonus", name: "Shared" } },
});
const mine = overlay({
  items: {
    test_own_item: {
      id: "test_own_item",
      name: "Own",
      filter: "mount",
      bonuses: ["test_shared_bonus"],
    },
  },
});

describe("exclusionFindings", () => {
  it("reports what the export loses by leaving a layer out", () => {
    const findings = exclusionFindings(
      catalog.compose([shared, mine]),
      catalog.compose([shared]),
    );
    expect(findings.map((f) => f.name ?? "")).toEqual([
      expect.stringContaining("test_shared_bonus"),
    ]);
  });

  it("reports nothing when the export is the catalog on screen", () => {
    const composed = catalog.compose([shared, mine]);
    expect(exclusionFindings(composed, composed)).toEqual([]);
  });
});
