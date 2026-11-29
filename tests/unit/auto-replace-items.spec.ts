// `replacedBy.autoReplace`: a rename or other stat-neutral swap the app applies without asking
// wherever a build meets its catalog, while a plain `replacedBy` stays an offer the player
// accepts. Built on a purpose-made catalog so a data edit cannot move these.
import { describe, it, expect } from "vitest";
import * as db from "../../src/data/db";
import * as catalogLint from "../../src/data/catalog-lint";
import * as storage from "../../src/storage/storage";
import {
  migrateAutoReplacements,
  migrateItemIds,
  replacements,
} from "../../src/storage/migrations/catalog/item-ids";
import { NW_SCHEMA } from "../../src/data/data";
import type { Bonus, Build, Item, SlotsData } from "../../src/types";

const slotsData: SlotsData = {
  sections: [{ id: "gear", label: "Gear", slotIds: [] }],
  slots: [
    {
      id: "ring1",
      label: "Ring 1",
      section: "gear",
      type: "item_picker",
      filter: "test_ring",
    },
    {
      id: "boons.tier1",
      label: "Boons",
      section: "gear",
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
      optionsFrom: { filter: "test_ring" },
    },
  ],
};

const stub = (id: string, to: string, extra: Partial<Item> = {}): Item => ({
  id,
  name: id,
  filter: "no_category",
  hideFromPicker: true,
  replacedBy: { item: to, autoReplace: true },
  ...extra,
});

const ring: Item = {
  id: "ring",
  name: "Ring",
  filter: "test_ring",
  dynamicStats: [{ stat: "power", min: 0, max: 100, default: 0 }],
};
const boon: Item = {
  id: "boon",
  name: "Boon",
  filter: "test_boon",
  inlineRepetition: { min: 0, max: 5, default: 0 },
};
const items: Item[] = [
  ring,
  boon,
  stub("old-ring", "ring", {
    replacedBy: { item: "ring", autoReplace: true, values: { power: 40 } },
  }),
  stub("old-boon", "boon", { filter: "test_boon" }),
  // A rename of an item later retired with an offer: auto to `mid`, offer on to `ring`.
  stub("renamed", "mid"),
  {
    id: "mid",
    name: "Mid",
    filter: "test_ring",
    hideFromPicker: true,
    replacedBy: "ring",
  },
  // An offer whose target was later renamed: the offer stays an offer.
  {
    id: "offered",
    name: "Offered",
    filter: "test_ring",
    replacedBy: "old-ring",
  },
];
const testDb = db.build(items, [], NW_SCHEMA, slotsData);

function buildWith(overrides: Partial<Build> = {}): Build {
  return {
    id: "b",
    name: "b",
    choices: {},
    values: {},
    bonusValues: {},
    assignments: {},
    listRows: {},
    disabledSlots: {},
    context: { class: "" },
    compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
    ...overrides,
  } as unknown as Build;
}

describe("the automatic pass", () => {
  // Every place a build stores an item id moves, or an old build silently loses that pick.
  it("moves a pick, an assignment count and an optionsFrom value, seeds included", () => {
    const b = buildWith({
      choices: { ring1: "old-ring" },
      assignments: { "boons.tier1": { "old-boon": 3 } },
      context: {
        class: "",
        flavour: "old-ring",
      } as unknown as Build["context"],
    });
    const migrated = migrateAutoReplacements(testDb, b);
    expect(migrated.choices.ring1).toBe("ring");
    expect(migrated.assignments["boons.tier1"]).toEqual({ boon: 3 });
    expect(
      (migrated.context as unknown as Record<string, unknown>).flavour,
    ).toBe("ring");
    expect(migrated.values.ring1?.stat?.power).toBe(40);
  });

  it("is idempotent", () => {
    const once = migrateAutoReplacements(
      testDb,
      buildWith({ choices: { ring1: "old-ring" } }),
    );
    expect(migrateAutoReplacements(testDb, once)).toBe(once);
  });

  // An unmoved snapshot would make every migrated build read as edited since its download.
  it("moves the downloaded snapshot too, so the build still reads as downloaded", () => {
    const content = buildWith({ choices: { ring1: "old-ring" } });
    const b: Build = {
      ...content,
      downloaded: { snapshot: structuredClone(content), at: 1 },
    };
    const migrated = migrateAutoReplacements(testDb, b);
    expect(migrated.downloaded?.snapshot.choices.ring1).toBe("ring");
    const { snapshot } = migrated.downloaded!;
    expect(storage.sameContent(migrated, snapshot as Build)).toBe(true);
  });

  it("stops at the first offer hop, so the renamed item's offer still stands", () => {
    const migrated = migrateAutoReplacements(
      testDb,
      buildWith({ choices: { ring1: "renamed" } }),
    );
    expect(migrated.choices.ring1).toBe("mid");
    expect(replacements(testDb, migrated)).toEqual(new Map([["mid", "ring"]]));
  });

  it("follows a run of renames to its end in one pass", () => {
    const renamed = db.build(
      [ring, stub("twice", "once"), stub("once", "ring")],
      [],
      NW_SCHEMA,
      slotsData,
    );
    const migrated = migrateAutoReplacements(
      renamed,
      buildWith({ choices: { ring1: "twice" } }),
    );
    expect(migrated.choices.ring1).toBe("ring");
  });

  // The pass runs on every edit, so a loop that moved a pick would move it back on the next.
  it("leaves a pick on a loop of renames where it is", () => {
    const looped = db.build(
      [stub("a", "b"), stub("b", "a")],
      [],
      NW_SCHEMA,
      slotsData,
    );
    for (const id of ["a", "b"]) {
      const b = buildWith({ choices: { ring1: id } });
      expect(migrateAutoReplacements(looped, b)).toBe(b);
    }
  });

  it("leaves an offer alone, even when its target was renamed", () => {
    const b = buildWith({ choices: { ring1: "offered" } });
    expect(migrateAutoReplacements(testDb, b)).toBe(b);
    // Accepting follows the whole chain, through the rename.
    expect(migrateItemIds(testDb, b).choices.ring1).toBe("ring");
  });
});

describe("validating an autoReplace stub", () => {
  const lint = (list: Item[], bonuses: Bonus[] = []) =>
    catalogLint
      .validateReplacements(list, NW_SCHEMA, bonuses)
      .map((finding) => `${finding.name}: ${finding.message}`);

  it("passes a hidden stub carrying only its identity", () => {
    expect(lint([ring, stub("old", "ring")])).toEqual([]);
  });

  // A stub in a slot's category would be listed beside its replacement whenever hidden items
  // are shown.
  it("warns about a stub left in a slot's category", () => {
    expect(lint([ring, stub("old", "ring", { filter: "test_ring" })])).toEqual([
      expect.stringMatching(/^old: .*belongs in "no_category"/),
    ]);
  });

  it("reports a stub still offered as a pick", () => {
    expect(
      lint([ring, stub("old", "ring", { hideFromPicker: undefined })]),
    ).toEqual([expect.stringMatching(/^old: .*hideFromPicker/)]);
  });

  // Nothing reads a stub's content, so a copy of it would only rot.
  it("reports a stub carrying content", () => {
    expect(
      lint([ring, stub("old", "ring", { gameIds: ["1"], bonuses: ["b"] })]),
    ).toEqual([expect.stringMatching(/^old: .*gameIds, bonuses/)]);
  });

  it("reports a flag that is not a boolean", () => {
    const bad = stub("old", "ring", {
      replacedBy: { item: "ring", autoReplace: "yes" as unknown as boolean },
    });
    expect(lint([ring, bad])).toEqual([
      expect.stringMatching(/^old: .*true or false/),
    ]);
  });

  // An auto hop's seeds land where the run of auto hops ends, not past the offer after it.
  it("checks an auto hop's seeds against where the auto run ends", () => {
    const retired: Item = {
      id: "retired",
      name: "Retired",
      filter: "test_ring",
      hideFromPicker: true,
      replacedBy: "ring",
    };
    const seeded = stub("old", "retired", {
      replacedBy: { item: "retired", autoReplace: true, values: { power: 1 } },
    });
    expect(lint([ring, retired, seeded])).toEqual([
      expect.stringMatching(/^old: .*"retired" declares no dynamicStats/),
    ]);
  });
});
