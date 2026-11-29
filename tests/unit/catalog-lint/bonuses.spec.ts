// Bonus lint: occurrence and equipped targets, rank tiers and attachments to items.
import { describe, it, expect } from "vitest";
import * as catalogLint from "../../../src/data/catalog-lint";
import { NW_ITEMS, NW_BONUSES } from "../../../src/data/data";
import type { Bonus, Item } from "../../../src/types";

describe("catalogLint.validate: bonusOccurrences targets", () => {
  // The attachment lint also fires here (no items are passed); these tests are about the
  // target references, so it is filtered out rather than attached in every fixture.
  const findingsFor = (bonuses: Bonus[]) =>
    catalogLint
      .validate([], bonuses)
      .filter(
        (f) => f.kind === "bonus" && f.message !== "not attached to any item",
      );

  it("an omitted bonus and a reference to another bonus pass clean", () => {
    const findings = findingsFor([
      { id: "other", grants: [] },
      {
        id: "self",
        grants: [
          {
            when: {
              bonusOccurrences: {},
              any: [{ bonusOccurrences: { bonus: "other" } }],
            },
            tiers: [{ atLeast: 1, stats: {} }],
          },
        ],
      },
    ]);
    expect(findings).toEqual([]);
  });

  it("naming the owning bonus explicitly is a warning, wherever the leaf sits", () => {
    const findings = findingsFor([
      {
        id: "self",
        grants: [
          { when: { not: { bonusOccurrences: { bonus: "self" } } }, stats: {} },
          {
            variants: [
              { when: { bonusOccurrences: { bonus: "self" } }, stats: {} },
            ],
          },
        ],
      },
    ]);
    expect(findings.map((f) => [f.level, f.message])).toEqual([
      [
        "warn",
        'grant 1: bonusOccurrences names this bonus itself; omit "bonus"',
      ],
      [
        "warn",
        'grant 2: bonusOccurrences names this bonus itself; omit "bonus"',
      ],
    ]);
  });

  it("naming a bonus the catalog lacks is an error", () => {
    const findings = findingsFor([
      {
        id: "self",
        grants: [
          { when: { bonusOccurrences: { bonus: "no-such" } }, stats: {} },
        ],
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].level).toBe("error");
    expect(findings[0].message).toMatch(/"no-such".*does not exist/);
  });
});

describe("catalogLint.validate: equipped targets", () => {
  const findingsFor = (bonuses: Bonus[]) =>
    catalogLint
      .validate([], bonuses)
      .filter(
        (f) => f.kind === "bonus" && f.message !== "not attached to any item",
      );

  // conditions.ts reads only the tag when both are set, so the item would be silently
  // ignored; the editor offers one or the other for the same reason.
  it("an equipped leaf setting both a tag and an item is an error", () => {
    const findings = findingsFor([
      {
        id: "b",
        grants: [
          { when: { equipped: { tag: "t" } }, stats: {} },
          { when: { not: { equipped: { tag: "t", item: "i" } } }, stats: {} },
        ],
      },
    ]);
    expect(findings.map((f) => [f.level, f.message])).toEqual([
      [
        "error",
        'grant 2: equipped condition sets both "tag" and "item"; it matches one of them',
      ],
    ]);
  });
});

describe("catalogLint.validateRankTiers", () => {
  const ranked: Bonus = {
    id: "rank-bonus",
    grants: [
      {
        tiers: [
          { atLeast: 1, stats: { power: 1 } },
          { atLeast: 2, stats: { power: 2 } },
        ],
      },
    ],
  };
  const boon: Item = {
    id: "boon",
    name: "Boon",
    filter: "boons",
    bonuses: ["rank-bonus"],
    inlineRepetition: { min: 0, max: 3, default: 0 },
  };
  const ring: Item = {
    id: "ring",
    name: "Ring",
    filter: "gear_ring",
    bonuses: ["rank-bonus"],
  };

  it("passes a rank bonus with one inline-repeating carrier", () => {
    expect(catalogLint.validateRankTiers([boon], [ranked])).toEqual([]);
  });

  it("flags a second carrier adding to the rank", () => {
    const [finding] = catalogLint.validateRankTiers([boon, ring], [ranked]);
    expect(finding).toMatchObject({ level: "warn", name: "rank-bonus" });
    expect(finding.message).toMatch(/"boon".*"ring"/);
  });

  it("passes tiers read off their own measure", () => {
    const measured: Bonus = {
      ...ranked,
      grants: [{ ...ranked.grants![0], tierBy: { formula: "duration" } }],
    };
    expect(catalogLint.validateRankTiers([boon, ring], [measured])).toEqual([]);
  });

  it("passes copies of a bonus no carrier repeats inline", () => {
    const other: Item = { ...ring, id: "ring2" };
    expect(catalogLint.validateRankTiers([ring, other], [ranked])).toEqual([]);
  });
});

describe("catalogLint.validateBonusAttachments", () => {
  const item = (id: string, bonuses?: Item["bonuses"]): Item => ({
    id,
    name: id,
    filter: "gear_head",
    bonuses,
  });
  const bonus = (id: string): Bonus => ({
    id,
    name: id,
    grants: [],
  });

  it("reports a bonus no item attaches to", () => {
    const findings = catalogLint.validateBonusAttachments(
      [item("a", ["used"])],
      [bonus("used"), bonus("orphan")],
    );
    expect(findings).toHaveLength(1);
    expect(findings[0].level).toBe("warn");
    expect(findings[0].kind).toBe("bonus");
    expect(findings[0].name).toBe("orphan");
  });

  it("finds nothing wrong with the shipped catalog", () => {
    expect(catalogLint.validateBonusAttachments(NW_ITEMS, NW_BONUSES)).toEqual(
      [],
    );
  });
});
