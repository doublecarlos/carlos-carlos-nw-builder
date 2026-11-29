// Condition lint: a `when` naming an unknown param or value silently never matches.
import { describe, it, expect } from "vitest";
import * as catalogLint from "../../../src/data/catalog-lint";
import type { Bonus, ConditionWhen } from "../../../src/types";

// The `param` leaf lint. Exercised through `validate()` (not a standalone function) since the
// checks live inside `checkConditions`, keyed on the real slots.json paths -- `class` (list),
// `duration` (number), `toggles.combat` (a toggle slot, boolean).
describe("catalogLint.validate: param condition lint", () => {
  const bonusWith = (when: ConditionWhen): Bonus[] => [
    { id: "test-bonus", grants: [{ when, stats: {} }] },
  ];
  // Scoped to `kind === "bonus"` so these helpers isolate the condition lint under test
  // from unrelated findings validate() also produces against the real shipped NW_SLOTS (e.g.
  // linkedItem lint, which items=[] can never satisfy).
  const errorsFor = (when: ConditionWhen) =>
    catalogLint
      .validate([], bonusWith(when))
      .filter((f) => f.level === "error" && f.kind === "bonus");
  const warningsFor = (when: ConditionWhen) =>
    catalogLint
      .validate([], bonusWith(when))
      .filter(
        (f) =>
          f.level === "warn" &&
          f.kind === "bonus" &&
          f.message !== "not attached to any item",
      );

  it("an unresolvable key is an error -- the condition can never be active", () => {
    const errors = errorsFor({ param: { key: "does-not-exist", is: true } });
    expect(
      errors.some((f) =>
        /not a build_parameter's or item_picker's path/.test(f.message),
      ),
    ).toBe(true);
  });

  it('an empty "key" is an error', () => {
    const errors = errorsFor({ param: { key: "" } });
    expect(errors.some((f) => /no "key"/.test(f.message))).toBe(true);
  });

  it('a number slot rejects "equals"/"is" and requires atLeast/below', () => {
    const errors = errorsFor({ param: { key: "duration", equals: "30" } });
    expect(errors.some((f) => /is a number/.test(f.message))).toBe(true);
  });

  it('a boolean slot rejects atLeast/below and requires "is"', () => {
    const errors = errorsFor({ param: { key: "m32Forte", atLeast: 1 } });
    expect(errors.some((f) => /is a boolean/.test(f.message))).toBe(true);
  });

  it('a list slot requires "equals"', () => {
    const errors = errorsFor({ param: { key: "role", atLeast: 1 } });
    expect(errors.some((f) => /is a list/.test(f.message))).toBe(true);
  });

  it('a list slot\'s "equals" must be one of its declared options', () => {
    const errors = errorsFor({
      param: { key: "role", equals: "not-a-role" },
    });
    expect(
      errors.some((f) => /not one of its declared options/.test(f.message)),
    ).toBe(true);
  });

  it("a well-formed param condition against a real slot is clean", () => {
    expect(errorsFor({ param: { key: "duration", atLeast: 10 } })).toEqual([]);
  });

  it("warns (not errors) when a param duplicates a dedicated leaf", () => {
    const when = { param: { key: "role", equals: "dps" } };
    expect(errorsFor(when)).toEqual([]);
    expect(
      warningsFor(when).some((f) =>
        /dedicated "role" condition/.test(f.message),
      ),
    ).toBe(true);
  });

  it('warns for a toggle path, pointing at the dedicated "toggle" leaf', () => {
    const warnings = warningsFor({
      param: { key: "toggles.combat", is: true },
    });
    expect(
      warnings.some((f) => /dedicated "toggle" condition/.test(f.message)),
    ).toBe(true);
  });

  it("does not warn for a param with no dedicated leaf (the actual escape-hatch case)", () => {
    // `magnitude` is a real build_parameter slot with no dedicated condition leaf of its own --
    // exactly what `param` exists for.
    const warnings = warningsFor({ param: { key: "magnitude", atLeast: 10 } });
    expect(warnings).toEqual([]);
  });

  // Every leaf that takes a list matches it as "one of", `toggle` included, so both
  // spellings of a multi-toggle gate are well-formed data.
  it("the list-taking leaves accept one value or several", () => {
    expect(errorsFor({ toggle: "combat" })).toEqual([]);
    expect(errorsFor({ toggle: ["combat", "party"] })).toEqual([]);
    expect(errorsFor({ role: ["dps", "healer"] })).toEqual([]);
    expect(errorsFor({ damageType: ["fire", "cold"] })).toEqual([]);
    expect(
      errorsFor({ all: [{ toggle: "combat" }, { toggle: "party" }] }),
    ).toEqual([]);
  });
});
