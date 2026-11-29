// `replacedBy.autoReplace` in a layer: an edit or a reference under a renamed id lands on the
// replacement when the overlay loads, and the lint reports what still names a stub. Built on a
// purpose-made base so a data edit cannot move these.
import { describe, it, expect } from "vitest";
import * as catalog from "../../src/data/catalog";
import {
  staleItemEntries,
  validateItemRefs,
} from "../../src/data/catalog-lint";
import * as storage from "../../src/storage/storage";
import {
  canonicalizeOverlayItems,
  type OverlayBase,
} from "../../src/storage/migrations/catalog/overlay-item-ids";
import type {
  AuthoredSlot,
  Bonus,
  CatalogOverlay,
  Item,
} from "../../src/types";

const stub = (id: string, to: string): Item => ({
  id,
  name: id,
  filter: "no_category",
  hideFromPicker: true,
  replacedBy: { item: to, autoReplace: true },
});

const slots: AuthoredSlot[] = [
  {
    id: "options.class",
    label: "Class",
    section: "options",
    type: "item_picker",
    filter: "test_class",
    path: "class",
  },
  {
    id: "options.flavour",
    label: "Flavour",
    section: "options",
    type: "build_parameter",
    paramType: "list",
    path: "flavour",
    optionsFrom: { filter: "test_ring" },
  },
  {
    id: "options.mode",
    label: "Mode",
    section: "options",
    type: "build_parameter",
    paramType: "list",
    path: "mode",
    options: [{ value: "old-ring", label: "Not an item" }],
  },
  {
    id: "boons",
    label: "Boons",
    section: "options",
    type: "point_assignment",
    filter: "test_ring",
  },
];

const base: OverlayBase = {
  items: [
    { id: "ring", name: "Ring", filter: "test_ring" },
    { id: "mage", name: "Mage", filter: "test_class" },
    stub("old-ring", "ring"),
    stub("old-mage", "mage"),
  ],
  slots,
};

const overlayWith = (parts: Partial<CatalogOverlay>): CatalogOverlay => ({
  ...catalog.emptyOverlay(),
  ...parts,
});

const bonusNaming = (when: Bonus["grants"]): Bonus => ({
  id: "b",
  name: "B",
  grants: when,
});

describe("canonicalizing an overlay", () => {
  it("leaves an entry saved under an old id where it is", () => {
    // Moving it would override the new item with a copy of the old one: the author's call,
    // offered as a fix by `staleItemEntries`.
    const overlay = overlayWith({
      items: {
        "old-ring": { id: "old-ring", name: "Edited", filter: "test_ring" },
        "old-mage": null,
      },
    });
    expect(canonicalizeOverlayItems(overlay, base)).toBe(overlay);
  });

  it("rewrites item conditions, including leaves reading an item-valued path", () => {
    const overlay = overlayWith({
      bonuses: {
        b: bonusNaming([
          {
            when: {
              equipped: { item: "old-ring" },
              class: ["old-mage", "mage"],
              any: [{ param: { key: "flavour", equals: "old-ring" } }],
            },
            stats: { power: 1 },
          },
          {
            variants: [
              { when: { not: { equipped: { item: "old-ring" } } }, stats: {} },
            ],
          },
        ]),
      },
    });
    const out = canonicalizeOverlayItems(overlay, base);
    expect(out.bonuses.b!.grants).toEqual([
      {
        when: {
          equipped: { item: "ring" },
          class: ["mage", "mage"],
          any: [{ param: { key: "flavour", equals: "ring" } }],
        },
        stats: { power: 1 },
      },
      {
        variants: [
          { when: { not: { equipped: { item: "ring" } } }, stats: {} },
        ],
      },
    ]);
  });

  it("leaves a param holding plain values alone, even one spelled like an old id", () => {
    const overlay = overlayWith({
      bonuses: {
        b: bonusNaming([
          { when: { param: { key: "mode", equals: "old-ring" } }, stats: {} },
        ]),
      },
    });
    expect(canonicalizeOverlayItems(overlay, base)).toBe(overlay);
  });

  it("rewrites slot defaults, conditions and presets", () => {
    const overlay = overlayWith({
      slots: {
        "options.class": { ...slots[0], default: "old-mage" } as AuthoredSlot,
        "gear.ring": {
          id: "gear.ring",
          label: "Ring",
          section: "gear",
          type: "item_picker",
          filter: "test_ring",
          availableWhen: { class: "old-mage" },
        },
      },
      sectionPresets: {
        p: {
          id: "p",
          label: "P",
          section: "options",
          choices: { "options.class": "old-mage" },
          params: { "options.flavour": "old-ring", "options.mode": "old-ring" },
          assignments: { boons: { "old-ring": 2 } },
        },
      },
    });
    const out = canonicalizeOverlayItems(overlay, base);
    expect(out.slots["options.class"]).toMatchObject({ default: "mage" });
    expect(out.slots["gear.ring"]).toMatchObject({
      availableWhen: { class: "mage" },
    });
    expect(out.sectionPresets.p).toMatchObject({
      choices: { "options.class": "mage" },
      params: { "options.flavour": "ring", "options.mode": "old-ring" },
      assignments: { boons: { ring: 2 } },
    });
  });

  it("rewrites item fields naming an item", () => {
    const overlay = overlayWith({
      items: {
        gem: {
          id: "gem",
          name: "Gem",
          allowedClass: ["old-mage"],
          preferredVariant: "old-ring",
          defaultParams: { "options.flavour": "old-ring" },
        },
      },
    });
    expect(canonicalizeOverlayItems(overlay, base).items.gem).toMatchObject({
      allowedClass: ["mage"],
      preferredVariant: "ring",
      defaultParams: { "options.flavour": "ring" },
    });
  });

  it("leaves a replacedBy chain through a stub intact", () => {
    // Collapsing it would drop the seeds of the hops it skips.
    const overlay = overlayWith({
      items: {
        retired: {
          id: "retired",
          name: "Retired",
          hideFromPicker: true,
          replacedBy: "old-ring",
        },
      },
    });
    expect(canonicalizeOverlayItems(overlay, base)).toBe(overlay);
  });

  it("applies the layer's own stubs", () => {
    // A layer can rename one of its own custom items.
    const overlay = overlayWith({
      items: {
        custom: { id: "custom", name: "Custom", filter: "test_ring" },
        "old-custom": stub("old-custom", "custom"),
      },
      bonuses: {
        b: bonusNaming([
          { when: { equipped: { item: "old-custom" } }, stats: {} },
        ]),
      },
    });
    const out = canonicalizeOverlayItems(overlay, base);
    expect(out.items["old-custom"]).toEqual(overlay.items["old-custom"]);
    expect(out.bonuses.b!.grants![0].when).toEqual({
      equipped: { item: "custom" },
    });
  });

  it("is idempotent, and returns the same overlay when there is nothing to do", () => {
    const overlay = overlayWith({
      items: { "old-ring": { id: "old-ring", name: "Edited" } },
      bonuses: {
        b: bonusNaming([
          { when: { equipped: { item: "old-ring" } }, stats: {} },
        ]),
      },
    });
    const once = canonicalizeOverlayItems(overlay, base);
    expect(canonicalizeOverlayItems(once, base)).toBe(once);
  });

  it("runs wherever a stored layer overlay is normalized", () => {
    const raw = overlayWith({
      items: {
        custom: { id: "custom", name: "Custom", filter: "no_category" },
        "old-custom": stub("old-custom", "custom"),
      },
      bonuses: {
        b: bonusNaming([
          { when: { equipped: { item: "old-custom" } }, stats: {} },
        ]),
      },
    });
    const out = storage.normalizeLayerOverlay(raw);
    expect(out.bonuses.b!.grants![0].when).toEqual({
      equipped: { item: "custom" },
    });
  });
});

describe("validating references to a stub", () => {
  const items: Item[] = [...base.items];
  const lint = (parts: { items?: Item[]; bonuses?: Bonus[] }) =>
    validateItemRefs({
      items: parts.items ?? items,
      bonuses: parts.bonuses ?? [],
      presets: [],
      slots,
    });

  it("reports a condition naming a stub, with the item it resolves to", () => {
    const findings = lint({
      bonuses: [
        bonusNaming([{ when: { equipped: { item: "old-ring" } }, stats: {} }]),
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      level: "error",
      kind: "bonus",
      name: "b",
    });
    expect(findings[0].message).toContain('"ring"');
  });

  it("passes a catalog naming only live ids, and a replacedBy chain through a stub", () => {
    const findings = lint({
      items: [
        ...items,
        {
          id: "retired",
          name: "Retired",
          hideFromPicker: true,
          replacedBy: "old-ring",
        },
      ],
      bonuses: [
        bonusNaming([{ when: { equipped: { item: "ring" } }, stats: {} }]),
      ],
    });
    expect(findings).toEqual([]);
  });

  it("reports nothing for a catalog without stub references", () => {
    expect(lint({ items: [{ id: "ring", name: "Ring" }] })).toEqual([]);
  });
});

describe("an entry saved under a shipped stub's id", () => {
  const shipped = base.items;

  it("is reported with a fix moving it onto the replacement", () => {
    const overlay = overlayWith({
      items: {
        "old-ring": { id: "old-ring", name: "Edited" },
        "old-mage": null,
      },
    });
    const findings = staleItemEntries(overlay, shipped);
    expect(findings.map((finding) => finding.fix)).toEqual([
      { kind: "moveItem", from: "old-ring", to: "ring" },
      { kind: "moveItem", from: "old-mage", to: "mage" },
    ]);
    expect(findings.every((finding) => finding.level === "error")).toBe(true);
  });

  it("is offered a drop instead when the layer already has the new id", () => {
    // The entry under the new id is what builds read, so it wins.
    const overlay = overlayWith({
      items: {
        "old-ring": { id: "old-ring", name: "Old edit" },
        ring: { id: "ring", name: "New edit" },
      },
    });
    expect(staleItemEntries(overlay, shipped).map((f) => f.fix)).toEqual([
      { kind: "dropItem", from: "old-ring", to: "ring" },
    ]);
  });

  it("is not reported for the layer's own stub or an unrelated entry", () => {
    const overlay = overlayWith({
      items: {
        "old-ring": stub("old-ring", "ring"),
        ring: { id: "ring", name: "Edited" },
      },
    });
    expect(staleItemEntries(overlay, shipped)).toEqual([]);
  });

  it("moves with its id, tombstones included, and never over an entry", () => {
    const overlay = overlayWith({
      items: {
        "old-ring": { id: "old-ring", name: "Edited" },
        "old-mage": null,
      },
    });
    const moved = catalog.moveItem(
      catalog.moveItem(overlay, "old-ring", "ring"),
      "old-mage",
      "mage",
    );
    expect(moved.items).toEqual({
      ring: { id: "ring", name: "Edited" },
      mage: null,
    });
    expect(catalog.moveItem(moved, "ring", "mage")).toBe(moved);
  });
});
