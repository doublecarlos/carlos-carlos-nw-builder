// Filter declaration lint: a misspelled field silently hides a form group.
import { describe, it, expect } from "vitest";
import * as catalogLint from "../../../src/data/catalog-lint";
import { NW_FILTERS } from "../../../src/data/data";
import { filterFieldsOf } from "../../../src/data/db";

describe("catalogLint.validateFilterFields", () => {
  it("passes an entry naming only real item fields", () => {
    const findings = catalogLint.validateFilterFields({
      mount: ["insigniaSlots"],
      insignia: ["insigniaShape", "preferredVariant"],
    });
    expect(findings).toEqual([]);
  });

  it("reports a field that is not an item field", () => {
    const findings = catalogLint.validateFilterFields({
      mount: ["insigniaSlots", "insigniaSlot"],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0].level).toBe("error");
    expect(findings[0].message).toContain('"insigniaSlot"');
    expect(findings[0].message).toContain('"mount"');
  });

  it("reports a stat key, which rides on an item but is not one of its fields", () => {
    const findings = catalogLint.validateFilterFields({ gear_head: ["power"] });
    expect(findings).toHaveLength(1);
  });

  it("finds nothing wrong with the shipped declaration", () => {
    expect(
      catalogLint.validateFilterFields(filterFieldsOf(NW_FILTERS)),
    ).toEqual([]);
  });
});
