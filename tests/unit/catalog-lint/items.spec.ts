// Per-item lint inside `validate`: ids, categories, fields, publishes, defaults and game ids.
import { describe, it, expect } from "vitest";
import * as catalog from "../../../src/data/catalog";
import * as catalogLint from "../../../src/data/catalog-lint";
import { NW_SLOTS, NW_ITEMS, NW_BONUSES } from "../../../src/data/data";
import type { Item } from "../../../src/types";

describe("catalogLint.validate (class lookup after path trim)", () => {
  it("still finds allowedClass values through the class slot", () => {
    const findings = catalogLint.validate(
      [
        {
          id: "test-item",
          name: "Test Item",
          filter: "gear_head",
          allowedClass: ["not-a-class"],
        },
      ],
      [],
    );
    expect(
      findings.some(
        (f) => f.name === "test-item" && /allowedClass/.test(f.message),
      ),
    ).toBe(true);
  });
});

describe("catalogLint.validate: defaultParams lint", () => {
  it("reports a defaultParams key that is not a build_parameter slot id", () => {
    const findings = catalogLint.validate(
      [
        {
          id: "test-item",
          name: "Test Item",
          filter: "paragon",
          defaultParams: { "not-a-slot": "dps" },
        },
      ],
      [],
    );
    expect(
      findings.some(
        (f) =>
          f.name === "test-item" &&
          /not a build_parameter slot/.test(f.message),
      ),
    ).toBe(true);
  });

  it("reports a defaultParams value that is not one of its slot's options", () => {
    const findings = catalogLint.validate(
      [
        {
          id: "test-item",
          name: "Test Item",
          filter: "paragon",
          defaultParams: { "options.role": "not-a-role" },
        },
      ],
      [],
    );
    expect(
      findings.some(
        (f) =>
          f.name === "test-item" && /not one of its options/.test(f.message),
      ),
    ).toBe(true);
  });

  it("the shipped Hellbringer paragon's defaultParams pass validation", () => {
    const findings = catalogLint.validate(NW_ITEMS, NW_BONUSES);
    expect(
      findings.some(
        (f) =>
          f.name === "paragon-hellbringer" && /defaultParams/.test(f.message),
      ),
    ).toBe(false);
  });
});

describe("catalogLint.validate: item id lint", () => {
  it("reports a missing id, naming the item by its display name", () => {
    const findings = catalogLint.validate(
      [{ name: "No Id", filter: "gear_head" }] as unknown as Item[],
      [],
    );
    expect(
      findings.some((f) => f.name === "No Id" && /no id/.test(f.message)),
    ).toBe(true);
  });

  it("reports a duplicate id, but not a duplicate name", () => {
    const items = [
      { id: "dup", name: "Item A", filter: "gear_head" },
      { id: "dup", name: "Item B", filter: "gear_head" },
    ];
    const findings = catalogLint.validate(items, []);
    expect(findings.some((f) => /duplicate item id/.test(f.message))).toBe(
      true,
    );
    expect(findings.some((f) => /duplicate.*name/i.test(f.message))).toBe(
      false,
    );
  });

  it("two items sharing a display name are both clean otherwise", () => {
    const items = [
      { id: "ring-a", name: "Ring", filter: "gear_ring" },
      { id: "ring-b", name: "Ring", filter: "gear_ring" },
    ];
    // Scoped to these two items -- validate() also lints the real shipped NW_SLOTS (e.g.
    // linkedItem references), which this synthetic two-item catalog can never satisfy.
    const findings = catalogLint
      .validate(items, [])
      .filter((f) => f.name === "ring-a" || f.name === "ring-b");
    expect(findings).toEqual([]);
  });
});

describe("catalogLint.validate: item shortDescription/longDescription", () => {
  it("does not flag shortDescription/longDescription as an unknown field", () => {
    const items = [
      {
        id: "cindersilk-hood",
        name: "Cindersilk Hood",
        filter: "gear_head",
        shortDescription: "AP when killing mobs",
        longDescription: "When you kill an enemy, gain 3% Action Points.",
      },
    ];
    const findings = catalogLint
      .validate(items, [])
      .filter((f) => f.name === "cindersilk-hood");
    expect(findings).toEqual([]);
  });
});

describe("catalogLint.validate: gameIds lint", () => {
  it("does not flag a well-formed gameIds list", () => {
    const items = [
      {
        id: "some-item",
        name: "Some Item",
        filter: "gear_head",
        gameIds: ["Head_Heavyheal_Test"],
      },
    ];
    const findings = catalogLint
      .validate(items, [])
      .filter((f) => f.name === "some-item");
    expect(findings).toEqual([]);
  });

  it("does not flag gameIds as an unknown field", () => {
    const items = [
      {
        id: "some-item",
        name: "Some Item",
        filter: "gear_head",
        gameIds: ["Some_Gid"],
      },
    ];
    const findings = catalogLint
      .validate(items, [])
      .filter((f) => /neither a stat nor an item field/.test(f.message));
    expect(findings).toEqual([]);
  });

  it("reports an unknown quality as an error", () => {
    const items = [
      { id: "q", name: "Q", filter: "gear_head", quality: "shiny" },
      { id: "ok", name: "Ok", filter: "gear_head", quality: "mythic" },
    ] as Item[];
    const own = catalogLint
      .validate(items, [])
      .filter((f) => /quality/.test(f.message));
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ level: "error", name: "q" });
  });

  it("reports a non-string / empty gameIds entry as an error", () => {
    const items = [
      {
        id: "bad-item",
        name: "Bad Item",
        filter: "gear_head",
        gameIds: ["", 5 as unknown as string],
      },
    ];
    const findings = catalogLint.validate(items, []);
    const own = findings.filter((f) => f.name === "bad-item");
    expect(own).toHaveLength(2);
    expect(own.every((f) => f.level === "error")).toBe(true);
    expect(own.every((f) => /not a non-empty string/.test(f.message))).toBe(
      true,
    );
  });

  it("warns on a duplicate entry within one item's own gameIds", () => {
    const items = [
      {
        id: "dup-item",
        name: "Dup Item",
        filter: "gear_head",
        gameIds: ["Same_Gid", "Same_Gid"],
      },
    ];
    const finding = catalogLint
      .validate(items, [])
      .find((f) => f.name === "dup-item");
    expect(finding?.level).toBe("warn");
    expect(finding?.message).toMatch(/duplicate entry/);
  });

  it("errors when two items of the same filter claim one game id, naming both", () => {
    const items = [
      {
        id: "item-a",
        name: "Item A",
        filter: "gear_head",
        gameIds: ["Shared_Gid"],
      },
      {
        id: "item-b",
        name: "Item B",
        filter: "gear_head",
        gameIds: ["Shared_Gid"],
      },
    ];
    const finding = catalogLint
      .validate(items, [])
      .find((f) => /claimed by multiple/.test(f.message));
    expect(finding?.level).toBe("error");
    expect(finding?.message).toContain("item-a");
    expect(finding?.message).toContain("item-b");
  });

  it("allows one game id across items of different filters -- an enchantment's slot forms", () => {
    // One in-game Celestial Garnet, three catalog entries; the importer tells them apart by
    // which slot accepts which, so this is legitimate data, not an ambiguity.
    const items = [
      {
        id: "garnet-power",
        name: "Celestial Garnet",
        filter: "enchantment_offense",
        gameIds: ["Enchantment_Standard_D_V2_R6_Account"],
      },
      {
        id: "garnet-defense",
        name: "Celestial Garnet",
        filter: "enchantment_defense",
        gameIds: ["Enchantment_Standard_D_V2_R6_Account"],
      },
      {
        id: "garnet-forte",
        name: "Celestial Garnet",
        filter: "enchantment_utility",
        gameIds: ["Enchantment_Standard_D_V2_R6_Account"],
      },
    ];
    expect(
      catalogLint
        .validate(items, [])
        .some((f) => /claimed by multiple/.test(f.message)),
    ).toBe(false);
  });

  it("still errors on the third same-filter claimant among otherwise legitimate forms", () => {
    const items = [
      {
        id: "garnet-power",
        name: "Celestial Garnet",
        filter: "enchantment_offense",
        gameIds: ["Shared_Gid"],
      },
      {
        id: "garnet-defense",
        name: "Celestial Garnet",
        filter: "enchantment_defense",
        gameIds: ["Shared_Gid"],
      },
      {
        id: "garnet-defense-copy",
        name: "Celestial Garnet (copy)",
        filter: "enchantment_defense",
        gameIds: ["Shared_Gid"],
      },
    ];
    const findings = catalogLint
      .validate(items, [])
      .filter((f) => /claimed by multiple/.test(f.message));
    expect(findings).toHaveLength(1);
    expect(findings[0].message).toContain("garnet-defense");
    expect(findings[0].message).toContain("garnet-defense-copy");
    expect(findings[0].message).not.toContain("garnet-power");
  });

  it("the same item listing one game id twice is not also reported as a cross-item conflict", () => {
    const items = [
      {
        id: "dup-item",
        name: "Dup Item",
        filter: "gear_head",
        gameIds: ["Same_Gid", "Same_Gid"],
      },
    ];
    const findings = catalogLint.validate(items, []);
    expect(findings.some((f) => /claimed by multiple/.test(f.message))).toBe(
      false,
    );
  });
});

describe("catalogLint.validate: point_assignment-referenced items", () => {
  it("carries a point_assignment slot's own filter, resolved as a row via that filter", () => {
    const item = NW_ITEMS.find((i) => i.id === "boon-tier1-power");
    expect(item?.filter).toBe("boon_tier1");
    // Bounds themselves are game data, free to tune -- only the shape matters here.
    expect(item?.inlineRepetition?.min).toBeTypeOf("number");
    expect(item?.inlineRepetition?.max).toBeTypeOf("number");
    expect(item?.inlineRepetition?.default).toBeTypeOf("number");
  });

  it("a point_assignment slot's filter passes the 'matches no slot' check", () => {
    const findings = catalogLint.validate(NW_ITEMS, NW_BONUSES);
    expect(
      findings.some(
        (f) =>
          f.name === "boon-tier1-power" &&
          /no category|matches no slot/.test(f.message),
      ),
    ).toBe(false);
  });

  it("an item with no filter at all is still an error, same as any other item", () => {
    const items = [{ id: "orphan", name: "Orphan", filter: "" }];
    const findings = catalogLint.validate(items, []);
    expect(findings.some((f) => /no category/.test(f.message))).toBe(true);
  });

  it("the shipped 'boon_tier1' filter is not also claimed by an item_picker slot", () => {
    // validate()'s ambiguous-filter check reads NW_SLOTS directly (not a parameter), so this
    // documents the invariant it depends on rather than exercising the check with a synthetic
    // slot list.
    expect(
      NW_SLOTS.slots.some(
        (s) => s.type === "item_picker" && s.filter === "boon_tier1",
      ),
    ).toBe(false);
  });

  it("an item's inlineRepetition default outside its own min/max is an error", () => {
    const items: Item[] = [
      {
        id: "bad-boon",
        name: "Bad Boon",
        filter: "boon_tier1",
        inlineRepetition: { min: 1, max: 4, default: 0 },
      },
    ];
    const findings = catalogLint.validate(items, []);
    expect(
      findings.some(
        (f) => f.name === "bad-boon" && /must be between/.test(f.message),
      ),
    ).toBe(true);
  });

  it("a point_assignment filter with no inlineRepetition config on the item is a warning", () => {
    const items: Item[] = [
      {
        id: "unconfigured-boon",
        name: "Unconfigured Boon",
        filter: "boon_tier1",
      },
    ];
    const findings = catalogLint.validate(items, []);
    const finding = findings.find((f) => f.name === "unconfigured-boon");
    expect(finding?.level).toBe("warn");
    expect(finding?.message).toMatch(/no inlineRepetition config/);
  });
});

describe("catalogLint.validate: filters not meant to be picked directly", () => {
  it("an unrecognized filter still warns 'matches no slot'", () => {
    const items = [{ id: "stray", name: "Stray", filter: "totally_unknown" }];
    const findings = catalogLint.validate(items, []);
    expect(
      findings.some(
        (f) => f.name === "stray" && /matches no slot/.test(f.message),
      ),
    ).toBe(true);
  });

  // An item no slot picks says so with this one category instead of tripping the warning.
  it("the no_category category is exempt from the 'matches no slot' warning", () => {
    const items = [
      { id: "unslotted", name: "Unslotted", filter: catalog.NO_CATEGORY },
    ];
    const findings = catalogLint.validate(items, []);
    expect(findings.some((f) => f.name === "unslotted")).toBe(false);
  });

  it("only the exact no_category name is exempt", () => {
    const items = [
      { id: "param-item", name: "Param Item", filter: "some_build_param_x" },
    ];
    const findings = catalogLint.validate(items, []);
    expect(
      findings.some(
        (f) => f.name === "param-item" && /matches no slot/.test(f.message),
      ),
    ).toBe(true);
  });

  it("the 'matches no slot' warning names the category that silences it", () => {
    const items = [{ id: "stray", name: "Stray", filter: "totally_unknown" }];
    const findings = catalogLint.validate(items, []);
    const finding = findings.find((f) => f.name === "stray");
    expect(finding?.message).toContain(catalog.NO_CATEGORY);
  });
});

// An item reaches a build through a slot: an `item_picker`'s `filter` or `tags`, or a
// `point_assignment`'s filter. There used to be a fourth way in -- a build_parameter's
// `linkedItem` -- and items reached only that way were exempt from this check. That
// mechanism is gone, so the exemption went with it.
describe("catalogLint.validate: an item in no slot is still flagged", () => {
  it("an item with no filter and no picker tag has no way to be equipped", () => {
    const findings = catalogLint.validate(
      [{ id: "orphan", name: "Orphan", filter: "" }],
      [],
    );
    expect(
      findings.some(
        (f) => f.name === "orphan" && /no category/.test(f.message),
      ),
    ).toBe(true);
  });
});
