// Section preset lint: a preset naming the wrong slot type or value applies as nothing.
import { describe, it, expect } from "vitest";
import * as catalogLint from "../../../src/data/catalog-lint";
import { NW_SLOTS } from "../../../src/data/data";
import type { Slot, SectionPreset } from "../../../src/types";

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

describe("catalogLint.validatePresets", () => {
  const slots: Slot[] = [
    paramSlot("options.role", "role"),
    {
      id: "gear.head",
      label: "Head",
      section: "gear",
      type: "item_picker",
      filter: "gear_head",
    },
    pointAssignmentSlot("boons.tier1", "boon_tier1"),
    {
      id: "misc.misc",
      label: "Misc",
      section: "misc",
      type: "item_picker_list",
      filter: "misc",
    },
  ];

  const preset = (fields: Partial<SectionPreset>): SectionPreset => ({
    id: "test-preset",
    label: "Test",
    section: "options",
    ...fields,
  });

  it("the shipped slots.json presets are all well-formed", () => {
    expect(
      catalogLint.validatePresets(NW_SLOTS.presets ?? [], NW_SLOTS.slots),
    ).toEqual([]);
  });

  it("accepts a well-formed preset touching every field", () => {
    const findings = catalogLint.validatePresets(
      [
        preset({ section: "options", params: { "options.role": "dps" } }),
        preset({
          id: "gear-preset",
          section: "gear",
          choices: { "gear.head": "some-item" },
          values: { "gear.head": { stat: { power: 500 } } },
        }),
        preset({
          id: "boons-preset",
          section: "boons",
          assignments: { "boons.tier1": { "some-boon": 2 } },
        }),
      ],
      slots,
    );
    expect(findings).toEqual([]);
  });

  it("reports a reference to an unknown slot id", () => {
    const findings = catalogLint.validatePresets(
      [preset({ params: { "options.nope": "x" } })],
      slots,
    );
    expect(findings.some((f) => /not a known slot/.test(f.message))).toBe(true);
  });

  it("accepts a row of an item_picker_list under choices", () => {
    const findings = catalogLint.validatePresets(
      [preset({ section: "misc", choices: { "misc.misc#3": "x" } })],
      slots,
    );
    expect(findings).toEqual([]);
  });

  it("reports a row id whose list does not exist", () => {
    const findings = catalogLint.validatePresets(
      [preset({ section: "misc", choices: { "misc.nope#3": "x" } })],
      slots,
    );
    expect(findings.some((f) => /not a known slot/.test(f.message))).toBe(true);
  });

  it("reports a field targeting the wrong slot type", () => {
    const findings = catalogLint.validatePresets(
      [preset({ choices: { "options.role": "x" } })],
      slots,
    );
    expect(
      findings.some((f) =>
        /is a build_parameter slot.*item_picker/.test(f.message),
      ),
    ).toBe(true);
  });

  it("reports a slot belonging to a different section", () => {
    const findings = catalogLint.validatePresets(
      [preset({ section: "options", choices: { "gear.head": "x" } })],
      slots,
    );
    expect(
      findings.some((f) => /belongs to section "gear"/.test(f.message)),
    ).toBe(true);
  });

  it("reports a duplicate preset id", () => {
    const findings = catalogLint.validatePresets(
      [
        preset({ params: { "options.role": "dps" } }),
        preset({ params: { "options.role": "tank" } }),
      ],
      slots,
    );
    expect(findings.some((f) => /defined more than once/.test(f.message))).toBe(
      true,
    );
  });

  it("accepts a clears entry for any of the three value-holding slot types", () => {
    const findings = catalogLint.validatePresets(
      [
        preset({ section: "options", clears: ["options.role"] }),
        preset({ id: "gear-clear", section: "gear", clears: ["gear.head"] }),
        preset({
          id: "boons-clear",
          section: "boons",
          clears: ["boons.tier1"],
        }),
      ],
      slots,
    );
    expect(findings).toEqual([]);
  });

  it("reports a clears entry naming an unknown slot", () => {
    const findings = catalogLint.validatePresets(
      [preset({ clears: ["options.nope"] })],
      slots,
    );
    expect(
      findings.some((f) => /\(in clears\) is not a known slot/.test(f.message)),
    ).toBe(true);
  });

  it("reports a clears entry naming a slot in another section", () => {
    const findings = catalogLint.validatePresets(
      [preset({ section: "options", clears: ["gear.head"] })],
      slots,
    );
    expect(
      findings.some((f) => /belongs to section "gear"/.test(f.message)),
    ).toBe(true);
  });

  it("reports a clears entry naming a slot type that holds no value", () => {
    const findings = catalogLint.validatePresets(
      [preset({ section: "options", clears: ["options.sep"] })],
      [
        ...slots,
        { id: "options.sep", section: "options", type: "separator" as const },
      ],
    );
    expect(
      findings.some((f) => /holds no value to clear/.test(f.message)),
    ).toBe(true);
  });
});
