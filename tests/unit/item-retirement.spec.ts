// `Item.hideFromPicker` (an item withheld from lists that offer a new pick) and
// `Item.replacedBy` (a lookup that forwards to whatever superseded it), plus the build
// rewrite that persists the second one.
//
// Mostly built from purpose-made items rather than the shipped catalog: nothing shipped was
// retired when these were written, and pinning them on entries that exist today would make the
// tests hostage to a data edit. The export round trip at the end is the exception, since what
// it guards is how a *real* download is composed back.
import { describe, it, expect } from "vitest";
import * as db from "../../src/data/db";
import * as catalog from "../../src/data/catalog";
import * as catalogLint from "../../src/data/catalog-lint";
import * as storage from "../../src/storage/storage";
import * as engine from "../../src/engine/engine";
import {
  migrateItemIds,
  migrateSlotItem,
  replacements,
} from "../../src/storage/migrations/catalog/item-ids";
import { optionsFromItems } from "../../src/lib/param-options";
import { REPLACEMENT_DEPTH } from "../../src/lib/item-replacement";
import { NW_SCHEMA } from "../../src/data/data";
import type { Build, Item, SlotsData } from "../../src/types";

const slotsData: SlotsData = {
  sections: [
    { id: "gear", label: "Gear", slotIds: [] },
    { id: "boons", label: "Boons", slotIds: [] },
  ],
  slots: [
    {
      id: "ring1",
      label: "Ring 1",
      section: "gear",
      type: "item_picker",
      filter: "test_ring",
    },
    {
      id: "ring2",
      label: "Ring 2",
      section: "gear",
      type: "item_picker",
      filter: "test_ring",
    },
    {
      id: "boons.tier1",
      label: "Boons",
      section: "boons",
      type: "point_assignment",
      filter: "test_boon",
    },
    {
      id: "options.flavour",
      label: "Flavour",
      section: "gear",
      type: "build_parameter",
      paramType: "list",
      path: "flavour",
      optionsFrom: { filter: "test_flavour" },
    },
  ],
};

const live: Item = { id: "live", name: "Live Ring", filter: "test_ring" };
const hidden: Item = {
  id: "hidden",
  name: "Hidden Ring",
  filter: "test_ring",
  hideFromPicker: true,
};
const oldRing: Item = {
  id: "old-ring",
  name: "Old Ring",
  filter: "test_ring",
  hideFromPicker: true,
  replacedBy: "new-ring",
};
const newRing: Item = { id: "new-ring", name: "New Ring", filter: "test_ring" };
const hiddenBoon: Item = {
  id: "hidden-boon",
  name: "Hidden Boon",
  filter: "test_boon",
  hideFromPicker: true,
  inlineRepetition: { min: 0, max: 5, default: 0 },
};
const liveBoon: Item = {
  id: "live-boon",
  name: "Live Boon",
  filter: "test_boon",
  inlineRepetition: { min: 0, max: 5, default: 0 },
};

const items = [live, hidden, oldRing, newRing, hiddenBoon, liveBoon];
const testDb = db.build(items, [], NW_SCHEMA, slotsData);

function buildWith(overrides: Partial<Build> = {}): Build {
  return {
    id: "b",
    name: "b",
    choices: {},
    values: {},
    assignments: {},
    listRows: {},
    disabledSlots: {},
    context: { class: "" },
    compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    ...overrides,
  } as unknown as Build;
}

describe("hideFromPicker on an item", () => {
  it("drops the item from a picker offering a new choice", () => {
    const ids = db
      .forSlotAndBuild(testDb, "ring1", buildWith())
      .map((item) => item.id);
    expect(ids).toContain("live");
    expect(ids).not.toContain("hidden");
  });

  it("keeps it in the list of the slot holding it, so the pick can be restored", () => {
    const ids = db
      .forSlotAndBuild(
        testDb,
        "ring1",
        buildWith({ choices: { ring1: "hidden" } }),
      )
      .map((item) => item.id);
    expect(ids).toContain("hidden");
  });

  it("still hides it from every other slot while one slot holds it", () => {
    const ids = db
      .forSlotAndBuild(
        testDb,
        "ring2",
        buildWith({ choices: { ring1: "hidden" } }),
      )
      .map((item) => item.id);
    expect(ids).not.toContain("hidden");
  });

  it("leaves the engine's own candidate list alone, so an equipped one still calculates", () => {
    expect(testDb.forSlot("ring1").map((item) => item.id)).toContain("hidden");
  });

  it("drops it from an optionsFrom parameter's option set", () => {
    const offered = optionsFromItems({ filter: "test_ring" }, items).map(
      (item) => item.id,
    );
    expect(offered).toContain("live");
    expect(offered).not.toContain("hidden");
  });
});

describe("hideFromPicker on a point_assignment row", () => {
  // These rows all render at once, so "in use" is a nonzero count rather than a current pick:
  // dropping an assigned row would strand points the engine still counts.
  const rowsFor = (values: Record<string, number>) =>
    testDb
      .forSlot("boons.tier1")
      .filter((item) => db.stillOffered(item, (values[item.id] ?? 0) > 0))
      .map((item) => item.id);

  it("drops a hidden row holding no points", () => {
    expect(rowsFor({})).toEqual(["live-boon"]);
  });

  it("keeps a hidden row that still holds points", () => {
    expect(rowsFor({ "hidden-boon": 2 })).toContain("hidden-boon");
  });
});

describe("replacedBy is an offer, not a redirect", () => {
  it("leaves a lookup on the item the id actually names", () => {
    expect(testDb.get("old-ring")?.id).toBe("old-ring");
  });

  it("reports what that id would migrate to, separately", () => {
    expect(testDb.replacementFor("old-ring")?.id).toBe("new-ring");
  });

  it("answers null for an item nothing supersedes", () => {
    expect(testDb.replacementFor("new-ring")).toBeNull();
  });

  it("follows a chain to its end", () => {
    const chained = db.build(
      [
        { id: "a", name: "A", filter: "test_ring", replacedBy: "b" },
        { id: "b", name: "B", filter: "test_ring", replacedBy: "c" },
        { id: "c", name: "C", filter: "test_ring" },
      ],
      [],
      NW_SCHEMA,
      slotsData,
    );
    expect(chained.replacementFor("a")?.id).toBe("c");
    expect(chained.get("a")?.id).toBe("a");
  });

  it("offers nothing when the chain dangles", () => {
    const dangling = db.build(
      [{ id: "a", name: "A", filter: "test_ring", replacedBy: "gone" }],
      [],
      NW_SCHEMA,
      slotsData,
    );
    expect(dangling.replacementFor("a")).toBeNull();
    expect(dangling.get("a")?.id).toBe("a");
  });

  // A loop has no end to land on: any id the walk settled on would move again on the next.
  it("offers nothing anywhere on a cycle, or on a tail running into one", () => {
    const cyclic = db.build(
      [
        { id: "tail", name: "Tail", filter: "test_ring", replacedBy: "a" },
        { id: "a", name: "A", filter: "test_ring", replacedBy: "b" },
        { id: "b", name: "B", filter: "test_ring", replacedBy: "a" },
      ],
      [],
      NW_SCHEMA,
      slotsData,
    );
    for (const id of ["tail", "a", "b"])
      expect(cyclic.replacementFor(id)).toBeNull();
  });

  // Past the cap the walk would stop partway and move again on the next pass.
  it("offers nothing on a chain past the hop cap, and follows one at the cap", () => {
    const chain = (hops: number) =>
      db.build(
        Array.from({ length: hops + 1 }, (_, i) => ({
          id: `i${i}`,
          name: `I${i}`,
          filter: "test_ring",
          ...(i < hops ? { replacedBy: `i${i + 1}` } : {}),
        })),
        [],
        NW_SCHEMA,
        slotsData,
      );
    expect(chain(REPLACEMENT_DEPTH).replacementFor("i0")?.id).toBe(
      `i${REPLACEMENT_DEPTH}`,
    );
    expect(chain(REPLACEMENT_DEPTH + 1).replacementFor("i0")).toBeNull();
  });

  it("counts a retired id and its replacement separately against maxCopies", () => {
    // They are distinct catalog entries until the player migrates, so a cap on one says
    // nothing about the other -- the same way any two items with the same cap are independent.
    const capped = db.build(
      [
        { id: "old", name: "Old", filter: "test_ring", replacedBy: "new" },
        { id: "new", name: "New", filter: "test_ring", maxCopies: 1 },
      ],
      [],
      NW_SCHEMA,
      slotsData,
    );
    const ids = db
      .forSlotAndBuild(
        capped,
        "ring2",
        buildWith({ choices: { ring1: "old" } }),
      )
      .map((item) => item.id);
    expect(ids).toContain("new");
  });
});

describe("retiredChoices", () => {
  it("reports a pick whose item has been superseded", () => {
    const found = db.retiredChoices(
      testDb,
      buildWith({ choices: { ring1: "old-ring" } }),
    );
    expect(found).toEqual([{ slotId: "ring1", from: "old-ring", to: newRing }]);
  });

  it("says nothing about a pick that is merely hidden", () => {
    expect(
      db.retiredChoices(testDb, buildWith({ choices: { ring1: "hidden" } })),
    ).toEqual([]);
  });
});

describe("retiredSlots", () => {
  it("reports hidden and replaced picks alike, and skips live ones", () => {
    const found = db.retiredSlots(
      testDb,
      buildWith({ choices: { ring1: "hidden", ring2: "old-ring" } }),
    );
    expect(found).toEqual(
      new Map([
        ["ring1", ["hidden"]],
        ["ring2", ["old-ring"]],
      ]),
    );
    expect(
      db.retiredSlots(testDb, buildWith({ choices: { ring1: "live" } })).size,
    ).toBe(0);
  });

  it("counts a point-assignment row only while it is assigned", () => {
    const at = (count: number) =>
      db.retiredSlots(
        testDb,
        buildWith({ assignments: { "boons.tier1": { "hidden-boon": count } } }),
      );
    expect(at(2).get("boons.tier1")).toEqual(["hidden-boon"]);
    expect(at(0).size).toBe(0);
  });

  it("reaches an optionsFrom param holding a retired item", () => {
    const withFlavour = db.build(
      [
        ...items,
        {
          id: "old-flavour",
          name: "Old Flavour",
          filter: "test_flavour",
          hideFromPicker: true,
        },
      ],
      [],
      NW_SCHEMA,
      slotsData,
    );
    const found = db.retiredSlots(
      withFlavour,
      buildWith({ context: { class: "", flavour: "old-flavour" } as never }),
    );
    expect(found.get("options.flavour")).toEqual(["old-flavour"]);
  });

  it("ignores a choice stored under a slot that no longer exists", () => {
    expect(
      db.retiredSlots(testDb, buildWith({ choices: { gone: "hidden" } })).size,
    ).toBe(0);
  });
});

describe("migrateItemIds", () => {
  it("returns the same object when nothing is retired", () => {
    const build = buildWith({ choices: { ring1: "live" } });
    expect(migrateItemIds(testDb, build)).toBe(build);
  });

  it("rewrites choices and assignments together", () => {
    const retiredBoon = db.build(
      [
        ...items,
        {
          id: "old-boon",
          name: "Old Boon",
          filter: "test_boon",
          replacedBy: "live-boon",
          inlineRepetition: { min: 0, max: 5, default: 0 },
        },
      ],
      [],
      NW_SCHEMA,
      slotsData,
    );
    const migrated = migrateItemIds(
      retiredBoon,
      buildWith({
        choices: { ring1: "old-ring", ring2: "live" },
        assignments: { "boons.tier1": { "old-boon": 3 } },
      }),
    );
    expect(migrated.choices).toEqual({ ring1: "new-ring", ring2: "live" });
    expect(migrated.assignments["boons.tier1"]).toEqual({ "live-boon": 3 });
  });

  it("leaves Build.values untouched, since it is keyed by slot rather than by item", () => {
    const values = { ring1: { stat: { power: 500 } } };
    const migrated = migrateItemIds(
      testDb,
      buildWith({ choices: { ring1: "old-ring" }, values }),
    );
    expect(migrated.values).toEqual(values);
  });

  it("moves an optionsFrom parameter's stored value, which is itself an item id", () => {
    const flavoured = db.build(
      [
        {
          id: "old-flavour",
          name: "Old",
          filter: "test_flavour",
          replacedBy: "new-flavour",
        },
        { id: "new-flavour", name: "New", filter: "test_flavour" },
      ],
      [],
      NW_SCHEMA,
      slotsData,
    );
    const migrated = migrateItemIds(
      flavoured,
      buildWith({ context: { class: "", flavour: "old-flavour" } as never }),
    );
    expect(
      (migrated.context as unknown as Record<string, unknown>).flavour,
    ).toBe("new-flavour");
  });

  it("is idempotent, so a second pass finds nothing left to move", () => {
    const once = migrateItemIds(
      testDb,
      buildWith({ choices: { ring1: "old-ring" } }),
    );
    expect(replacements(testDb, once).size).toBe(0);
    expect(migrateItemIds(testDb, once)).toBe(once);
  });
});

// The case the whole `values` half of `replacedBy` exists for: several fixed-value items
// collapsing onto one whose magnitude the player types.
describe("migrating onto a dynamic stat", () => {
  const seeded = db.build(
    [
      {
        id: "fixed-2",
        name: "Fixed 2%",
        filter: "test_ring",
        overall_damage: 0.02,
        hideFromPicker: true,
        replacedBy: {
          item: "dynamic",
          values: { overall_damage: 0.02 },
        },
      },
      {
        id: "dynamic",
        name: "Dynamic",
        filter: "test_ring",
        dynamicStats: [
          { stat: "overall_damage", min: 0, max: 0.08, default: 0.04 },
        ],
      },
    ],
    [],
    NW_SCHEMA,
    slotsData,
  );

  it("offers the replacement, same as the bare-id form", () => {
    expect(seeded.replacementFor("fixed-2")?.id).toBe("dynamic");
    expect(seeded.get("fixed-2")?.id).toBe("fixed-2");
  });

  it("carries the retired item's own value onto the slot instead of the new default", () => {
    const migrated = migrateItemIds(
      seeded,
      buildWith({ choices: { ring1: "fixed-2" } }),
    );
    expect(migrated.values.ring1).toEqual({ stat: { overall_damage: 0.02 } });
  });

  it("never overwrites a magnitude the player already typed", () => {
    const migrated = migrateItemIds(
      seeded,
      buildWith({
        choices: { ring1: "fixed-2" },
        values: { ring1: { stat: { overall_damage: 0.07 } } },
      }),
    );
    expect(migrated.values.ring1.stat?.overall_damage).toBe(0.07);
  });

  it("writes nothing for a bare-id replacement, which carries no values", () => {
    const migrated = migrateItemIds(
      testDb,
      buildWith({ choices: { ring1: "old-ring" } }),
    );
    expect(migrated.values.ring1).toBeUndefined();
  });

  it("reports a seed the final item declares no dynamicStats entry for", () => {
    const messages = catalogLint
      .validateReplacements([
        {
          id: "a",
          name: "A",
          filter: "f",
          replacedBy: { item: "b", values: { power: 500 } },
        },
        { id: "b", name: "B", filter: "f" },
      ])
      .map((finding) => finding.message);
    expect(messages).toEqual([
      'replacedBy seeds power, but "b" declares no dynamicStats entry for it; ' +
        "the value would be dropped on migration",
    ]);
  });

  it("reports a seed naming a stat the schema does not have", () => {
    const messages = catalogLint
      .validateReplacements([
        {
          id: "a",
          name: "A",
          filter: "f",
          replacedBy: { item: "b", values: { not_a_stat: 1 } },
        },
        { id: "b", name: "B", filter: "f" },
      ])
      .map((finding) => finding.message);
    expect(messages).toEqual([
      'replacedBy seeds "not_a_stat", which is not a stat in the schema',
    ]);
  });
});

/**
 * A download embeds the catalog entries its build depends on (`referencedOverlay`), and an
 * overlay entry is keyed by the id it is stored under while db.ts re-indexes it by the entry's
 * own `id`. Emitting a *resolved* item therefore files the replacement under the retired id, so
 * on import the retired id indexes under the replacement's name and disappears -- taking the
 * build's choice with it, and leaving a build that can be neither resolved nor migrated.
 */
// Fixed variants retired onto one item with a setting: the retired pick's value is seeded into
// the replacement's bonus input, so the swap keeps its numbers.
describe("migrating onto a bonus input", () => {
  const proc = {
    id: "proc",
    inputs: {
      stacks: { type: "number" as const, min: 0, max: 5, default: 0 },
    },
    grants: [],
  };
  const retired = (id: string, stacks: number, extra = {}): Item => ({
    id,
    name: id,
    filter: "test_ring",
    hideFromPicker: true,
    replacedBy: {
      item: "proc-item",
      bonusValues: { proc: { input: { stacks, ...extra } } },
    },
  });
  const seeded = db.build(
    [
      retired("proc-3", 3, { undeclared: 1 }),
      retired("proc-5", 5),
      {
        id: "proc-item",
        name: "Proc",
        filter: "test_ring",
        bonuses: ["proc"],
      },
    ],
    [proc],
    NW_SCHEMA,
    slotsData,
  );
  const migrate = (choices: Record<string, string>, overrides = {}) =>
    migrateItemIds(seeded, buildWith({ choices, ...overrides })).bonusValues;

  it("seeds the input the replacement's bonus declares, and nothing else", () => {
    expect(migrate({ ring1: "proc-3" })).toEqual({
      proc: { input: { stacks: 3 } },
    });
  });

  it("never overwrites a setting the build already holds", () => {
    expect(
      migrate(
        { ring1: "proc-3" },
        { bonusValues: { proc: { input: { stacks: 1 } } } },
      ),
    ).toEqual({ proc: { input: { stacks: 1 } } });
  });

  // One setting per build: two retired picks seeding it resolve the same way every time.
  it("lets the first slot win when two picks seed one setting", () => {
    expect(migrate({ ring2: "proc-5", ring1: "proc-3" })).toEqual({
      proc: { input: { stacks: 3 } },
    });
  });

  it("reports a seed for a bonus the replacement does not carry", () => {
    const messages = catalogLint
      .validateReplacements(
        [
          {
            id: "a",
            name: "A",
            filter: "f",
            replacedBy: {
              item: "b",
              bonusValues: { proc: { input: { stacks: 3 } } },
            },
          },
          { id: "b", name: "B", filter: "f" },
        ],
        NW_SCHEMA,
        [proc],
      )
      .map((finding) => finding.message);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("not on the replacement");
  });
});

describe("exporting a build that still holds a retired id", () => {
  const RETIRED = "old-export-item";
  const REPLACEMENT = "new-export-item";
  // Ids absent from the shipped base, so both ends genuinely have to travel in the overlay.
  const layer = catalog.upsert(
    catalog.upsert(catalog.emptyOverlay(), "items", RETIRED, {
      id: RETIRED,
      name: "Old Export Item",
      filter: "gear_ring",
      hideFromPicker: true,
      replacedBy: { item: REPLACEMENT, values: { overall_damage: 0.02 } },
    } as Item),
    "items",
    REPLACEMENT,
    {
      id: REPLACEMENT,
      name: "New Export Item",
      filter: "gear_ring",
      dynamicStats: [
        { stat: "overall_damage", min: 0, max: 0.08, default: 0.04 },
      ],
    } as Item,
  );

  const exported = () => {
    const source = catalog.makeDb([layer]);
    const build = storage.normalize({
      ...storage.defaultBuild("mine"),
      choices: { "gear.ring1": RETIRED },
    });
    const json = storage.toBuildJson(build, source);
    const imported = storage.normalize(JSON.parse(json).data);
    return { imported, db: catalog.makeDb([imported.catalog ?? null]) };
  };

  it("carries the retired entry under its own id, not the replacement's", () => {
    const { db: importedDb } = exported();
    expect(importedDb.get(RETIRED)?.id).toBe(RETIRED);
    expect(importedDb.get(RETIRED)?.replacedBy).toEqual({
      item: REPLACEMENT,
      values: { overall_damage: 0.02 },
    });
  });

  it("carries the replacement too, so the offer points at something real", () => {
    const { db: importedDb } = exported();
    expect(importedDb.replacementFor(RETIRED)?.id).toBe(REPLACEMENT);
  });

  it("leaves the imported build migratable, notice and all", () => {
    const { imported, db: importedDb } = exported();
    expect([...replacements(importedDb, imported)]).toEqual([
      [RETIRED, REPLACEMENT],
    ]);
    const migrated = migrateItemIds(importedDb, imported);
    expect(migrated.choices["gear.ring1"]).toBe(REPLACEMENT);
    expect(migrated.values["gear.ring1"]).toEqual({
      stat: { overall_damage: 0.02 },
    });
    // The notice is driven by this being empty -- a rewrite that leaves anything behind is a
    // button that visibly does nothing.
    expect(replacements(importedDb, migrated).size).toBe(0);
  });
});

/**
 * The invariant the offer rests on: accepting it swaps which item the build holds without
 * moving its numbers. Before the click the build calculates as the retired item's own fixed
 * stat; after it, as the replacement's dynamic stat seeded to the value carried across. The
 * two have to agree, or "update" would silently reprice the build.
 *
 * Pinned on the shipped Celestial Lion entries across all three percentages, because the 4%
 * one alone would pass even if the carried value were ignored -- its number happens to equal
 * the replacement's default.
 */
describe("accepting the offer does not move the numbers", () => {
  const SLOT = "companions.universal1";
  /** The build's summed damage, and the slot's dynamic share of it. */
  const damage = (build: Build) => {
    const result = engine.resolveBuild(catalog.makeDb([]), build);
    return {
      total: result.stages.sums.overall_damage,
      dynamic: result.ledger.find(
        (entry) =>
          entry.kind === "dynamic" &&
          entry.slotId === SLOT &&
          entry.stat === "overall_damage",
      )?.value,
    };
  };

  it.each([
    ["celestial-lion-s-presence-2-stalwart-golden-lion-damage-utility", 0.02],
    ["celestial-lion-s-presence-3-stalwart-golden-lion-damage-utility", 0.03],
    ["celestial-lion-s-presence-4-stalwart-golden-lion-damage-utility", 0.04],
  ])("holds %s at its own value either side of the rewrite", (id, want) => {
    const db = catalog.makeDb([]);
    const build = storage.normalize({
      ...storage.defaultBuild("imported"),
      choices: { [SLOT]: id },
    });
    // Before: the build still holds the retired item, whose own flat stat this is.
    const before = damage(build);
    expect(before.total).toBeCloseTo(want, 10);
    expect(before.dynamic).toBeUndefined();

    // After: the replacement's dynamic stat, seeded to the same number.
    const after = damage(migrateItemIds(db, build));
    expect(after.total).toBeCloseTo(want, 10);
    expect(after.dynamic).toBeCloseTo(want, 10);
  });
});

/** The per-row "update" button: one slot's swap, leaving the rest of the build alone. */
describe("migrateSlotItem", () => {
  it("swaps only the slot named", () => {
    const migrated = migrateSlotItem(
      testDb,
      buildWith({ choices: { ring1: "old-ring", ring2: "old-ring" } }),
      "ring1",
    );
    expect(migrated.choices).toEqual({
      ring1: "new-ring",
      ring2: "old-ring",
    });
  });

  it("seeds that slot's carried value and no other's", () => {
    const seeded = db.build(
      [
        {
          id: "fixed",
          name: "Fixed",
          filter: "test_ring",
          replacedBy: { item: "dyn", values: { overall_damage: 0.02 } },
        },
        {
          id: "dyn",
          name: "Dyn",
          filter: "test_ring",
          dynamicStats: [
            { stat: "overall_damage", min: 0, max: 0.08, default: 0.04 },
          ],
        },
      ],
      [],
      NW_SCHEMA,
      slotsData,
    );
    const migrated = migrateSlotItem(
      seeded,
      buildWith({ choices: { ring1: "fixed", ring2: "fixed" } }),
      "ring1",
    );
    expect(migrated.values.ring1).toEqual({ stat: { overall_damage: 0.02 } });
    expect(migrated.values.ring2).toBeUndefined();
  });

  it("does nothing to a slot whose pick is not retired", () => {
    const build = buildWith({ choices: { ring1: "live" } });
    expect(migrateSlotItem(testDb, build, "ring1")).toBe(build);
  });
});

describe("the shipped catalog", () => {
  // Both retirement fields have to be in `validate`'s known-item-field allowlist, or every
  // entry carrying one is reported as a misspelled stat. Pinned on the real catalog rather
  // than a fixture, since the allowlist only matters for what actually ships.
  it("lints clean at error level", () => {
    const base = catalog.base();
    const errors = catalogLint
      .validate(
        base.items,
        base.bonuses,
        undefined,
        base.sectionPresets,
        base.slots,
      )
      .filter((finding) => finding.level === "error");
    expect(errors).toEqual([]);
  });
});

describe("validateReplacements", () => {
  const messages = (entries: Item[]) =>
    catalogLint.validateReplacements(entries).map((finding) => finding.message);

  it("passes a chain that ends somewhere real", () => {
    expect(messages([oldRing, newRing])).toEqual([]);
  });

  it("reports a self-reference", () => {
    expect(
      messages([{ id: "a", name: "A", filter: "f", replacedBy: "a" }]),
    ).toEqual(["replacedBy points at itself"]);
  });

  it("reports a dangling target", () => {
    expect(
      messages([{ id: "a", name: "A", filter: "f", replacedBy: "gone" }]),
    ).toEqual(['replacedBy "gone" does not exist']);
  });

  it("reports a chain past the hop cap, and passes one at the cap", () => {
    const chain = (hops: number): Item[] =>
      Array.from({ length: hops + 1 }, (_, i) => ({
        id: `i${i}`,
        name: `I${i}`,
        filter: "f",
        ...(i < hops ? { replacedBy: `i${i + 1}` } : {}),
      }));
    expect(messages(chain(REPLACEMENT_DEPTH))).toEqual([]);
    expect(messages(chain(REPLACEMENT_DEPTH + 1))).toEqual([
      `replacedBy chain runs past ${REPLACEMENT_DEPTH} hops`,
    ]);
  });

  it("reports a cycle once per member", () => {
    expect(
      messages([
        { id: "a", name: "A", filter: "f", replacedBy: "b" },
        { id: "b", name: "B", filter: "f", replacedBy: "a" },
      ]),
    ).toHaveLength(2);
  });
});
