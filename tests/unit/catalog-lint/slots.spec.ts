// Slot shape and slot default lint. A duplicate path, or one shadowing a BuildContext field,
// would otherwise silently corrupt engine state (setPath clobbering `context.forte`/
// `context.toggles` wholesale, or two slots fighting over one value).
import { describe, it, expect } from "vitest";
import * as catalogLint from "../../../src/data/catalog-lint";
import { NW_SLOTS, NW_ITEMS } from "../../../src/data/data";
import type { BuildParameterSlot, Item, Slot } from "../../../src/types";

const paramSlot = (id: string, path: string): Slot => ({
  id,
  label: id,
  section: "options",
  type: "build_parameter",
  paramType: "boolean",
  path,
});

const pointAssignmentSlot = (id: string, filter: string): Slot => ({
  id,
  label: id,
  section: "boons",
  type: "point_assignment",
  filter,
});

describe("catalogLint.validateSlots", () => {
  it("the shipped slots.json has no duplicate or shadowing paths", () => {
    expect(catalogLint.validateSlots(NW_SLOTS.slots)).toEqual([]);
  });

  it("reports two slots sharing one path", () => {
    const slots = [paramSlot("a", "bolster"), paramSlot("b", "bolster")];
    const findings = catalogLint.validateSlots(slots);
    expect(findings).toHaveLength(1);
    expect(findings[0].level).toBe("error");
    expect(findings[0].message).toMatch(/duplicates/);
  });

  it("reports an empty path", () => {
    const findings = catalogLint.validateSlots([paramSlot("a", "")]);
    expect(findings.some((f) => /no path/.test(f.message))).toBe(true);
  });

  it("reports a custom parameter shadowing a bare compound BuildContext field", () => {
    const findings = catalogLint.validateSlots([paramSlot("a", "toggles")]);
    expect(
      findings.some((f) => /shadows a BuildContext field/.test(f.message)),
    ).toBe(true);
  });

  it("reports a custom parameter nesting under a scalar BuildContext field", () => {
    const findings = catalogLint.validateSlots([paramSlot("a", "class.tier")]);
    expect(
      findings.some((f) => /shadows a BuildContext field/.test(f.message)),
    ).toBe(true);
  });

  it("does not flag legitimate nesting into a compound field", () => {
    const findings = catalogLint.validateSlots([
      paramSlot("a", "toggles.myFeature"),
    ]);
    expect(findings).toEqual([]);
  });

  it("accepts a scaler on a numeric param", () => {
    const findings = catalogLint.validateSlots([
      {
        ...(paramSlot("a", "scalers.encounter") as BuildParameterSlot),
        paramType: "percent",
        scaler: { mode: "absolute" },
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("reports a scaler on a boolean or list param", () => {
    for (const paramType of ["boolean", "list"] as const) {
      const findings = catalogLint.validateSlots([
        {
          ...(paramSlot("a", "scalers.encounter") as BuildParameterSlot),
          paramType,
          scaler: { mode: "relative" },
        },
      ]);
      expect(
        findings.some((f) => /scaler is only meaningful/.test(f.message)),
      ).toBe(true);
    }
  });

  it("reports a scaler mode that is neither relative nor absolute", () => {
    const findings = catalogLint.validateSlots([
      {
        ...(paramSlot("a", "scalers.encounter") as BuildParameterSlot),
        paramType: "number",
        scaler: { mode: "multiply" as unknown as "absolute" },
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].message).toMatch(/scaler mode must be/);
  });

  it("accepts a well-formed item_picker slot using filter", () => {
    const findings = catalogLint.validateSlots([
      {
        id: "gear.head",
        label: "Head",
        section: "gear",
        type: "item_picker",
        filter: "gear_head",
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("accepts a well-formed item_picker slot using tags", () => {
    const findings = catalogLint.validateSlots([
      {
        id: "companions.offense",
        label: "Offense",
        section: "companions",
        type: "item_picker",
        tags: ["companion_power:offense"],
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("reports an item_picker slot with neither filter nor tags", () => {
    const findings = catalogLint.validateSlots([
      {
        id: "a",
        label: "a",
        section: "gear",
        type: "item_picker",
      },
    ]);
    expect(
      findings.some((f) => /neither a filter nor tags/.test(f.message)),
    ).toBe(true);
  });

  it("reports an item_picker slot with both filter and tags", () => {
    const findings = catalogLint.validateSlots([
      {
        id: "a",
        label: "a",
        section: "gear",
        type: "item_picker",
        filter: "gear_head",
        tags: ["gear:head"],
      },
    ]);
    expect(findings.some((f) => /both a filter and tags/.test(f.message))).toBe(
      true,
    );
  });

  it("accepts a well-formed point_assignment slot", () => {
    const findings = catalogLint.validateSlots([
      pointAssignmentSlot("boons.tier1", "boon_tier1"),
    ]);
    expect(findings).toEqual([]);
  });

  it("reports a point_assignment slot with no filter", () => {
    const findings = catalogLint.validateSlots([pointAssignmentSlot("a", "")]);
    expect(findings.some((f) => /no filter/.test(f.message))).toBe(true);
  });

  // An item_picker slot's `default`/`disallowEmpty` pair.
  it("accepts an item_picker slot with a default and disallowEmpty", () => {
    const findings = catalogLint.validateSlots([
      {
        id: "gear.head",
        label: "Head",
        section: "gear",
        type: "item_picker",
        filter: "gear_head",
        default: "helm-of-testing",
        disallowEmpty: true,
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("reports disallowEmpty without a default", () => {
    const findings = catalogLint.validateSlots([
      {
        id: "gear.head",
        label: "Head",
        section: "gear",
        type: "item_picker",
        filter: "gear_head",
        disallowEmpty: true,
      },
    ]);
    expect(
      findings.some((f) => /disallowEmpty needs a default/.test(f.message)),
    ).toBe(true);
  });
});

describe("catalogLint.validateSlotDefaults", () => {
  const item = (id: string, fields: Partial<Item> = {}): Item => ({
    id,
    name: id,
    filter: "gear_head",
    ...fields,
  });

  const headSlot = (fields: Partial<Slot> = {}): Slot =>
    ({
      id: "gear.head",
      label: "Head",
      section: "gear",
      type: "item_picker",
      filter: "gear_head",
      ...fields,
    }) as Slot;

  it("the shipped slots.json defaults all resolve", () => {
    expect(catalogLint.validateSlotDefaults(NW_SLOTS.slots, NW_ITEMS)).toEqual(
      [],
    );
  });

  it("accepts a default that is one of the slot's own candidates", () => {
    expect(
      catalogLint.validateSlotDefaults(
        [headSlot({ default: "helm" })],
        [item("helm")],
      ),
    ).toEqual([]);
  });

  it("reports a default naming an item that does not exist", () => {
    const findings = catalogLint.validateSlotDefaults(
      [headSlot({ default: "ghost" })],
      [item("helm")],
    );
    expect(findings.some((f) => /does not exist/.test(f.message))).toBe(true);
  });

  it("reports a default the slot itself would never offer", () => {
    const findings = catalogLint.validateSlotDefaults(
      [headSlot({ default: "boots" })],
      [item("boots", { filter: "gear_feet" })],
    );
    expect(
      findings.some((f) =>
        /not one of this slot's own candidates/.test(f.message),
      ),
    ).toBe(true);
  });

  it("resolves a tag-selected slot's default against its tags", () => {
    const tagSlot = headSlot({
      filter: undefined,
      tags: ["companion:offense"],
    });
    expect(
      catalogLint.validateSlotDefaults(
        [{ ...tagSlot, default: "pet" } as Slot],
        [item("pet", { filter: "companion", tags: ["companion:offense"] })],
      ),
    ).toEqual([]);
    expect(
      catalogLint.validateSlotDefaults(
        [{ ...tagSlot, default: "pet" } as Slot],
        [item("pet", { filter: "companion", tags: ["companion:defense"] })],
      ),
    ).toHaveLength(1);
  });
});
