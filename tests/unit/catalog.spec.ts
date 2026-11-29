// catalog.ts: ids, tombstones, composing layers and the overlay a build carries.
import { describe, it, expect } from "vitest";
import * as catalog from "../../src/data/catalog";
import { NW_SLOTS, NW_ITEMS, NW_BONUSES } from "../../src/data/data";
import type {
  Bonus,
  BuildParameterSlot,
  Item,
  Slot,
  SectionPreset,
  CatalogOverlay,
  Db,
  Build,
} from "../../src/types";

describe("catalog.nextId", () => {
  it("slugifies a name with no existing collision", () => {
    expect(catalog.nextId("Brutality (Pref)", [])).toBe("brutality-pref");
  });

  it("disambiguates against existing ids by appending -2, -3, ...", () => {
    expect(catalog.nextId("Brutality", ["brutality"])).toBe("brutality-2");
    expect(catalog.nextId("Brutality", ["brutality", "brutality-2"])).toBe(
      "brutality-3",
    );
  });

  it("falls back to the given default when the name slugifies to nothing", () => {
    expect(catalog.nextId("!!!", [], "bonus")).toBe("bonus");
  });
});

describe("catalog.tombstoneIds", () => {
  it("returns the ids tombstoned in the given group, ignoring adds and other groups", () => {
    const overlay: CatalogOverlay = {
      items: {
        "added-item": { id: "added-item" } as Item,
        "removed-item": null,
      },
      bonuses: { "removed-bonus": null },
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    };
    expect(catalog.tombstoneIds(overlay, "items")).toEqual(["removed-item"]);
    expect(catalog.tombstoneIds(overlay, "bonuses")).toEqual(["removed-bonus"]);
  });

  it("returns an empty array for a group with nothing tombstoned", () => {
    expect(catalog.tombstoneIds(catalog.emptyOverlay(), "slots")).toEqual([]);
  });
});

describe("catalog.compose: layer overlay (two layers, same item id)", () => {
  it("the later overlay wins when both define the same item id", () => {
    const early: CatalogOverlay = {
      items: {
        "shared-item": {
          id: "shared-item",
          name: "Original",
          filter: "gear_head",
        },
      },
      bonuses: {},
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    };
    const later: CatalogOverlay = {
      items: {
        "shared-item": {
          id: "shared-item",
          name: "Override",
          filter: "gear_head",
        },
      },
      bonuses: {},
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    };
    const composed = catalog.compose([early, later]);
    const item = composed.items.find((i) => i.id === "shared-item");
    expect(item?.name).toBe("Override");
  });

  it("disabling the later overlay makes the earlier one show through", () => {
    const early: CatalogOverlay = {
      items: {
        "shared-item": {
          id: "shared-item",
          name: "Original",
          filter: "gear_head",
        },
      },
      bonuses: {},
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    };
    // Disabling the later layer means not passing it to compose
    const composed = catalog.compose([early]);
    const item = composed.items.find((i) => i.id === "shared-item");
    expect(item?.name).toBe("Original");
  });

  it("a tombstone (null) in the later overlay hides the base item", () => {
    const early: CatalogOverlay = {
      items: {
        "shared-item": {
          id: "shared-item",
          name: "Original",
          filter: "gear_head",
        },
      },
      bonuses: {},
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    };
    const later: CatalogOverlay = {
      items: { "shared-item": null },
      bonuses: {},
      sectionPresets: {},
      slots: {},
      sections: {},
      filters: {},
      tags: {},
    };
    const composed = catalog.compose([early, later]);
    expect(composed.items.find((i) => i.id === "shared-item")).toBeUndefined();
  });
});

describe("catalog.compose: sectionPresets overlay", () => {
  const presetOverlay = (preset: SectionPreset | null): CatalogOverlay => ({
    items: {},
    bonuses: {},
    sectionPresets: { "test-preset": preset },
    slots: {},
    sections: {},
    filters: {},
    tags: {},
  });

  it("a layer-added preset appears in the composed list", () => {
    const composed = catalog.compose([
      presetOverlay({
        id: "test-preset",
        label: "Test",
        section: "options",
        params: { "options.role": "dps" },
      }),
    ]);
    expect(
      composed.sectionPresets.find((p) => p.id === "test-preset")?.label,
    ).toBe("Test");
  });

  it("a later overlay's edit wins over an earlier one", () => {
    const early = presetOverlay({
      id: "test-preset",
      label: "Original",
      section: "options",
    });
    const later = presetOverlay({
      id: "test-preset",
      label: "Renamed",
      section: "options",
    });
    const composed = catalog.compose([early, later]);
    expect(
      composed.sectionPresets.find((p) => p.id === "test-preset")?.label,
    ).toBe("Renamed");
  });

  it("a tombstone (null) removes the preset from the composed list", () => {
    const added = presetOverlay({
      id: "test-preset",
      label: "Test",
      section: "options",
    });
    const removed = presetOverlay(null);
    const composed = catalog.compose([added, removed]);
    expect(
      composed.sectionPresets.find((p) => p.id === "test-preset"),
    ).toBeUndefined();
  });

  it("a tombstone over a shipped preset hides it, without touching the others", () => {
    const shipped = NW_SLOTS.presets?.[0];
    expect(shipped).toBeDefined();
    const composed = catalog.compose([
      {
        items: {},
        bonuses: {},
        sectionPresets: { [shipped!.id]: null },
        slots: {},
        sections: {},
        filters: {},
        tags: {},
      },
    ]);
    expect(
      composed.sectionPresets.find((p) => p.id === shipped!.id),
    ).toBeUndefined();
    expect(composed.sectionPresets.length).toBe(
      (NW_SLOTS.presets?.length ?? 0) - 1,
    );
  });
});

// --- referencedOverlay -------------------------------------------------------------------

/** Build a minimal Db for testing. Only `get`, `bonusById`, `slots` and `authoredSlots` are
 * exercised. The two slot lists are the same here: nothing in these fixtures uses
 * `optionsFrom`, which is the only thing that makes them differ. */
function testDb(items: Item[], bonuses: Bonus[], slots: Slot[] = []): Db {
  const itemsById = new Map(items.map((i) => [i.id, i]));
  const bonusesById = new Map(bonuses.map((s) => [s.id, s]));
  return {
    get: (id: string | null | undefined) => itemsById.get(id ?? "") ?? null,
    // No fixture here declares `replacedBy`, so nothing is superseded.
    replacementFor: () => null,
    bonusById: bonusesById,
    slots,
    authoredSlots: slots,
    sections: [],
    filters: [],
    tags: [],
  } as unknown as Db;
}

/** The first shipped item that attaches a shipped bonus by bare id, with that bonus. */
function shippedItemWithBonus(): { item: Item; bonus: Bonus } {
  for (const item of NW_ITEMS) {
    const attachment = item.bonuses?.[0];
    if (typeof attachment !== "string") continue;
    const bonus = NW_BONUSES.find((b) => b.id === attachment);
    if (bonus) return { item, bonus };
  }
  throw new Error("no shipped item attaches a shipped bonus by id");
}

// A real item that exists in the shipped base catalog - referencedOverlay should not emit it.
const BASE_ITEM_ID = "1-amethyst-awareness";

/** Cloned out of the shipped list rather than retyped: referencedOverlay diffs against base,
 *  so a hand-copied literal starts being emitted the moment the shipped entry gains a field. */
function shippedItem(id: string): Item {
  const item = NW_ITEMS.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`no shipped item with id ${id}`);
  return structuredClone(item);
}

const baseItem: Item = shippedItem(BASE_ITEM_ID);

const layerItem: Item = {
  id: "layer-item",
  name: "Layer Item",
  filter: "gear_ring",
  bonuses: ["layer-bonus"],
};

const layerBonus: Bonus = {
  id: "layer-bonus",
  grants: [{ stats: { power: 100 } }],
};

const excludedBonus: Bonus = {
  id: "excluded-bonus",
  grants: [{ stats: { power: 50 } }],
};

const chainedBonus: Bonus = {
  id: "chained-bonus",
  grants: [{ stats: { power: 25 } }],
  excludes: ["excluded-bonus"],
};

describe("catalog.referencedOverlay", () => {
  it("is empty for a build of only shipped items", () => {
    const db = testDb([baseItem], []);
    const build: Build = {
      id: "b1",
      name: "Test",
      choices: { gear_head: BASE_ITEM_ID },
      values: {},
      bonusValues: {},
      assignments: {},
      listRows: {},
      disabledSlots: {},
      context: {} as Build["context"],
      compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    };
    const overlay = catalog.referencedOverlay(db, build);
    // baseItem matches a real shipped item, so nothing should be emitted
    expect(catalog.isEmpty(overlay)).toBe(true);
  });

  it("picks up a layer-defined item and its bonuses", () => {
    const db = testDb([baseItem, layerItem], [layerBonus]);
    const build: Build = {
      id: "b1",
      name: "Test",
      choices: { gear_head: BASE_ITEM_ID, gear_ring: "layer-item" },
      values: {},
      bonusValues: {},
      assignments: {},
      listRows: {},
      disabledSlots: {},
      context: {} as Build["context"],
      compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    };
    // baseItem (BASE_ITEM_ID) is in base, so it should not appear in the overlay.
    // layer-item is NOT in base, so it should appear along with its bonus.
    const overlay = catalog.referencedOverlay(db, build);
    expect(overlay.items["layer-item"]).toBeDefined();
    expect(overlay.items["layer-item"]?.name).toBe("Layer Item");
    expect(overlay.bonuses["layer-bonus"]).toBeDefined();
    // baseItem is in base, so it should NOT be in the overlay
    expect(overlay.items[BASE_ITEM_ID]).toBeUndefined();
  });

  it("includes bonuses reachable through a bonus's excludes", () => {
    const db = testDb(
      [baseItem, { ...layerItem, bonuses: ["chained-bonus"] }],
      [layerBonus, chainedBonus, excludedBonus],
    );
    const build: Build = {
      id: "b1",
      name: "Test",
      choices: { gear_ring: "layer-item" },
      values: {},
      bonusValues: {},
      assignments: {},
      listRows: {},
      disabledSlots: {},
      context: {} as Build["context"],
      compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    };
    // The item carries chained-bonus, which excludes excluded-bonus.
    const overlay = catalog.referencedOverlay(db, build);
    expect(overlay.items["layer-item"]).toBeDefined();
    expect(overlay.bonuses["chained-bonus"]).toBeDefined();
    expect(overlay.bonuses["excluded-bonus"]).toBeDefined();
  });

  it("excludes layer entries the build does not reference", () => {
    const db = testDb([baseItem, layerItem], [layerBonus]);
    const build: Build = {
      id: "b1",
      name: "Test",
      choices: { gear_head: BASE_ITEM_ID },
      values: {},
      bonusValues: {},
      assignments: {},
      listRows: {},
      disabledSlots: {},
      context: {} as Build["context"],
      compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    };
    // build only references baseItem, not layerItem
    const overlay = catalog.referencedOverlay(db, build);
    expect(catalog.isEmpty(overlay)).toBe(true);
  });

  it("picks up a base item whose bonus a layer edited", () => {
    // referencedOverlay diffs against the shipped base catalog, so this case needs a real
    // base item carrying a real base bonus -- picked out of the shipped data rather than
    // hardcoded, so renaming any one entry cannot break the test.
    const shippedPair = shippedItemWithBonus();
    const baseItemWithBonus: Item = structuredClone(shippedPair.item);
    // Layer edits the bonus with different stats.
    const editedBonus: Bonus = {
      ...structuredClone(shippedPair.bonus),
      grants: [{ stats: { power: 999 } }], // different from base
    };
    const db = testDb([baseItemWithBonus], [editedBonus]);
    const build: Build = {
      id: "b1",
      name: "Test",
      choices: { group_buff: baseItemWithBonus.id },
      values: {},
      bonusValues: {},
      assignments: {},
      listRows: {},
      disabledSlots: {},
      context: {} as Build["context"],
      compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    };
    const overlay = catalog.referencedOverlay(db, build);
    // The item is unchanged from base, so it should NOT be emitted.
    expect(overlay.items[baseItemWithBonus.id]).toBeUndefined();
    // The bonus IS different from base, so it SHOULD be emitted.
    expect(overlay.bonuses[editedBonus.id]).toBeDefined();
    expect(overlay.bonuses[editedBonus.id]?.grants?.[0]?.stats?.power).toBe(
      999,
    );
  });

  it("does not emit a base item or its bonus when both match base", () => {
    // Use the actual base item without any bonuses - it should emit nothing.
    const db = testDb([baseItem], []);
    const build: Build = {
      id: "b1",
      name: "Test",
      choices: { gear_head: BASE_ITEM_ID },
      values: {},
      bonusValues: {},
      assignments: {},
      listRows: {},
      disabledSlots: {},
      context: {} as Build["context"],
      compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    };
    const overlay = catalog.referencedOverlay(db, build);
    expect(catalog.isEmpty(overlay)).toBe(true);
  });

  it("carries a custom build_parameter even though no choice references it", () => {
    const raceSlot: BuildParameterSlot = {
      id: "options.race",
      label: "Race",
      section: "options",
      type: "build_parameter",
      paramType: "list",
      path: "race",
      default: "",
      options: [
        { value: "half-orc", label: "Half-Orc" },
        { value: "elf", label: "Elf" },
      ],
    };
    const db = testDb([baseItem, layerItem], [layerBonus], [raceSlot]);
    const build: Build = {
      id: "b1",
      name: "Test",
      choices: {},
      values: {},
      bonusValues: {},
      assignments: {},
      listRows: {},
      disabledSlots: {},
      context: { race: "elf" } as unknown as Build["context"],
      compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    };
    const overlay = catalog.referencedOverlay(db, build);
    // A parameter equips nothing, so nothing rides along on its account -- but the
    // slot itself still travels, since every build_parameter reaches `ctx.params`.
    expect(overlay.items).toEqual({});
    expect(overlay.bonuses).toEqual({});
    // The slot itself still travels -- it is not in base, and every build_parameter reaches
    // `ctx.params` whether or not its current value selects a linked item.
    expect(overlay.slots).toEqual({ "options.race": raceSlot });
  });
});

describe("catalog.unlinkBonus", () => {
  const item = (id: string, bonuses?: Item["bonuses"]): Item => ({
    id,
    name: id,
    filter: "gear_head",
    bonuses,
  });
  const bonus = (id: string): Bonus => ({ id, name: id, grants: [] });

  it("removes a bare attachment, leaving the item an overlay edit", () => {
    const items = [item("a", ["keep", "drop"])];
    const next = catalog.unlinkBonus({} as CatalogOverlay, items, "drop");
    expect(next.items?.a).toEqual({ ...items[0], bonuses: ["keep"] });
  });

  it("leaves items that do not reference the bonus untouched", () => {
    const items = [item("a", ["keep"]), item("b", ["drop"])];
    const next = catalog.unlinkBonus({} as CatalogOverlay, items, "drop");
    expect(next.items?.a).toBeUndefined();
    expect(next.items?.b).toEqual({ ...items[1], bonuses: [] });
  });

  it("keeps an unrelated bonus definition out of the result", () => {
    const overlay = catalog.upsert(
      {} as CatalogOverlay,
      "bonuses",
      "drop",
      bonus("drop"),
    );
    const next = catalog.unlinkBonus(overlay, [item("a", ["drop"])], "drop");
    expect(next.bonuses?.drop).toEqual(bonus("drop"));
  });
});

// Ids are machine identifiers, so `compose` orders them by codepoint on every path, the
// generated data files included: collation would make the committed order depend on the
// locale the regenerating machine runs in.
describe("catalog.compose id ordering", () => {
  const overlay: CatalogOverlay = {
    items: {
      "zz-custom": { id: "zz-custom", name: "Zed", filter: "gear_ring" },
      "aa-custom": { id: "aa-custom", name: "Ay", filter: "gear_ring" },
    },
    bonuses: {},
    sectionPresets: {},
    slots: {},
    sections: {},
    filters: {},
    tags: {},
  };

  it("orders items, bonuses and presets by codepoint", () => {
    const { items, bonuses, sectionPresets } = catalog.compose([overlay]);
    const codepoint = (ids: string[]) =>
      expect(ids).toEqual(
        [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      );
    codepoint(items.map((entry) => entry.id));
    codepoint(bonuses.map((entry) => entry.id));
    codepoint(sectionPresets.map((entry) => entry.id));
    expect(items.map((item) => item.id)).toContain("aa-custom");
  });
});
