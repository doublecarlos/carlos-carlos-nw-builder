// `ItemPickerSlot.path`: a picker feeds the id of the item it holds into the build context at a
// path, in the namespace `build_parameter` paths share. This is how the class reaches every
// `class` reader, and the retired `Item.publishes` must stay inert but loadable.
import { describe, it, expect } from "vitest";
import * as db from "../../src/data/db";
import * as bonus from "../../src/engine/bonus";
import * as catalog from "../../src/data/catalog";
import * as catalogLint from "../../src/data/catalog-lint";
import { toItemsFile } from "../../src/data/catalogExport";
import { evaluate } from "../../src/engine/conditions";
import { migrateAutoReplacements } from "../../src/storage/migrations/catalog/item-ids";
import { pathOptions } from "../../src/lib/picker-path";
import { NW_SCHEMA } from "../../src/data/data";
import type {
  AuthoredSlot,
  Build,
  ConditionWhen,
  Item,
  Schema,
  Slot,
  SlotsData,
} from "../../src/types";

const emptySchema: Schema = {
  stats: [],
  statByKey: {},
  statKeys: [],
  multiplicativeStats: [],
  ratingStats: [],
  abilityStats: [],
  ratingConversion: [],
  statContributions: [],
  forteSplit: {},
  roles: { dps: { label: "DPS", hpBonus: 1, damageBonus: 1.2 } },
};

const bard: Item = { id: "bard", name: "Bard", filter: "cls" };
const wizard: Item = { id: "wizard", name: "Wizard", filter: "cls" };
const renamedBard: Item = {
  id: "class-bard",
  name: "Bard",
  filter: "cls",
  hideFromPicker: true,
  replacedBy: { item: "bard", autoReplace: true },
};

const classPicker: Slot = {
  id: "options.class",
  label: "Class",
  section: "options",
  type: "item_picker",
  filter: "cls",
  path: "class",
  toggleable: true,
};

const slotsData: SlotsData = {
  sections: [{ id: "options", label: "Options", slotIds: [] }],
  slots: [classPicker],
  presets: [],
};

const testDb = db.build(
  [bard, wizard, renamedBard],
  [],
  emptySchema,
  slotsData,
);

function testBuild(
  choices: Record<string, string> = {},
  disabledSlots: Record<string, boolean> = {},
): Build {
  return {
    id: "b",
    name: "b",
    choices,
    values: {},
    bonusValues: {},
    assignments: {},
    listRows: {},
    disabledSlots,
    context: {} as Build["context"],
    compare: { id: "", highlight: false, onlyDiff: false, statLines: false },
  };
}

describe("a picker naming a path", () => {
  it("sets the path to its pick's id, and leaves it unset while empty", () => {
    const picked = bonus.collect(
      testDb,
      testBuild({ "options.class": "wizard" }),
    ).ctx;
    expect(picked.params.get("class")).toBe("wizard");

    const empty = bonus.collect(testDb, testBuild()).ctx;
    expect(empty.params.has("class")).toBe(false);
    expect(empty.class).toBeUndefined();
  });

  it("feeds both the dedicated `class` leaf and the generic `param` leaf", () => {
    const ctx = bonus.collect(
      testDb,
      testBuild({ "options.class": "wizard" }),
    ).ctx;
    expect(ctx.class).toBe("wizard");
    expect(evaluate({ class: "wizard" }, ctx)).toBe(true);
    expect(evaluate({ param: { key: "class", equals: "wizard" } }, ctx)).toBe(
      true,
    );
  });

  it("sets nothing while the slot is switched off", () => {
    const ctx = bonus.collect(
      testDb,
      testBuild({ "options.class": "wizard" }, { "options.class": true }),
    ).ctx;
    expect(ctx.params.has("class")).toBe(false);
  });

  it("is what the picker filtering reads", () => {
    expect(
      db.pickedValue(testDb, testBuild({ "options.class": "bard" }), "class"),
    ).toBe("bard");
    expect(db.pickedValue(testDb, testBuild(), "class")).toBeUndefined();
  });

  // A build saved before a class item was renamed keeps its class once it meets the catalog.
  it("keeps the class of a build holding a renamed class item", () => {
    const migrated = migrateAutoReplacements(
      testDb,
      testBuild({ "options.class": "class-bard" }),
    );
    expect(bonus.collect(testDb, migrated).ctx.class).toBe("bard");
  });

  it("offers its candidates as the path's vocabulary, hidden stubs left out", () => {
    expect(
      pathOptions(slotsData.slots, testDb.items, "class")?.map((o) => o.value),
    ).toEqual(["bard", "wizard"]);
  });
});

describe("catalog lint for a picker's path", () => {
  const lint = (slots: AuthoredSlot[], items: Item[] = [bard, wizard]) =>
    catalogLint.validate(items, [], NW_SCHEMA, [], slots);
  const role: AuthoredSlot = {
    id: "options.role",
    section: "options",
    type: "build_parameter",
    paramType: "list",
    path: "class",
    default: "dps",
    options: [{ value: "dps", label: "DPS" }],
  };

  it("rejects a path a build_parameter already owns", () => {
    expect(
      lint([classPicker, role]).some((f) => /duplicates/.test(f.message)),
    ).toBe(true);
  });

  it("rejects a path another picker already names", () => {
    const twin: AuthoredSlot = { ...classPicker, id: "options.class2" };
    expect(
      lint([classPicker, twin]).some((f) =>
        /path "class" duplicates/.test(f.message),
      ),
    ).toBe(true);
  });

  it("rejects a path on a list picker", () => {
    const list = {
      id: "options.classes",
      section: "options",
      type: "item_picker_list",
      filter: "cls",
      path: "class",
    } as AuthoredSlot;
    expect(
      lint([list]).some((f) => /only meaningful on a single/.test(f.message)),
    ).toBe(true);
  });

  it("reads allowedClass against the class picker's candidates", () => {
    const feat = (allowedClass: string[]): Item => ({
      id: "feat",
      name: "Feat",
      filter: "cls",
      allowedClass,
    });
    const notAClass = (findings: { message: string }[]) =>
      findings.some((f) => /is not a class/.test(f.message));
    expect(notAClass(lint([classPicker], [bard, feat(["bard"])]))).toBe(false);
    expect(notAClass(lint([classPicker], [bard, feat(["rogue"])]))).toBe(true);
  });
});

describe("a param condition on a picker's path", () => {
  // The engine reads a picker's path the same way as a parameter's, so the lint has to accept
  // it, and check its values against the items the picker can hold.
  const errorsFor = (when: ConditionWhen) =>
    catalogLint
      .validate(
        [bard, wizard],
        [{ id: "b", grants: [{ when, stats: {} }] }],
        NW_SCHEMA,
        [],
        [{ ...classPicker, path: "options.mode" }],
      )
      .filter((f) => f.level === "error" && f.kind === "bonus")
      .map((f) => f.message);

  it("accepts a candidate's id", () => {
    expect(
      errorsFor({ param: { key: "options.mode", equals: ["bard", "wizard"] } }),
    ).toEqual([]);
  });

  it("rejects an id the picker cannot hold", () => {
    expect(
      errorsFor({ param: { key: "options.mode", equals: "rogue" } }),
    ).toEqual([expect.stringMatching(/"rogue", which is not one of/)]);
  });

  it("needs equals", () => {
    expect(errorsFor({ param: { key: "options.mode", is: true } })).toEqual([
      expect.stringMatching(/use "equals" with item ids/),
    ]);
  });
});

describe("the retired publishes field", () => {
  const legacy = {
    ...bard,
    publishes: { class: "bard" },
  } as Item;

  it("warns once per item instead of erroring", () => {
    const findings = catalogLint
      .validate([legacy], [], NW_SCHEMA, [], [classPicker])
      .filter((f) => /publishes/.test(f.message));
    expect(findings).toHaveLength(1);
    expect(findings[0].level).toBe("warn");
  });

  it("sets nothing", () => {
    const legacyDb = db.build([legacy], [], emptySchema, {
      ...slotsData,
      slots: [{ ...classPicker, path: undefined }],
    });
    const ctx = bonus.collect(
      legacyDb,
      testBuild({ "options.class": "bard" }),
    ).ctx;
    expect(ctx.class).toBeUndefined();
  });

  // A layer that edited a class item through the old form still carries the field.
  it("still loads from a layer, and is left out of an export", () => {
    const overlay = catalog.normalizeOverlay({ items: { bard: legacy } });
    const { items } = catalog.compose([overlay]);
    expect(items.find((item) => item.id === "bard")).toBeDefined();
    expect(toItemsFile([legacy])).not.toMatch(/publishes/);
  });
});
