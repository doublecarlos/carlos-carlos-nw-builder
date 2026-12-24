// Reinforcement slots are named by their gear piece and select by a tag per piece instead of a
// kit or jewel filter. Builds and layers saved before that still name the old slot ids, and a
// layer can hold kits, jewels and slot copies on the retired filters; without the move those
// picks are lost and those items vanish from every reinforcement picker.
import { describe, expect, it } from "vitest";
import * as db from "../../src/data/db";
import {
  REINFORCEMENT_FILTER,
  RENAMED_SLOTS,
  RETIRED_FILTER_TAGS,
  SLOT_TAGS,
} from "../../src/storage/migrations/format/reinforcement-slots";
import * as storage from "../../src/storage/storage";

const KIT_TAGS = RETIRED_FILTER_TAGS.reinforcement_armor_kit!;
const JEWEL_TAGS = RETIRED_FILTER_TAGS.reinforcement_jewel!;

describe("reinforcement slot migration", () => {
  it("moves a build's picks and off states onto the new slot ids", () => {
    const build = storage.normalize({
      choices: {
        "reinforcements.armorKit1": "kit",
        "reinforcements.jewel3": "jewel",
      },
      disabledSlots: { "reinforcements.jewel3": true },
    });
    expect(build.choices).toMatchObject({
      "reinforcements.head": "kit",
      "reinforcements.ring2": "jewel",
    });
    expect(build.choices).not.toHaveProperty("reinforcements.armorKit1");
    expect(build.disabledSlots).toEqual({ "reinforcements.ring2": true });
  });

  it("moves a layer's kit and jewel onto the shared filter and their slot tags", () => {
    const overlay = storage.normalizeLayerOverlay({
      items: {
        kit: {
          id: "kit",
          name: "Kit",
          filter: "reinforcement_armor_kit",
          tags: ["mine"],
        },
        jewel: { id: "jewel", name: "Jewel", filter: "reinforcement_jewel" },
      },
    });
    expect(overlay.items.kit).toMatchObject({
      filter: REINFORCEMENT_FILTER,
      tags: ["mine", ...KIT_TAGS],
    });
    expect(overlay.items.jewel).toMatchObject({
      filter: REINFORCEMENT_FILTER,
      tags: [...JEWEL_TAGS],
    });
  });

  // A shipped slot narrows to its own piece, so a later piece-specific item lands only there.
  // Any other slot keeps offering everything its filter did.
  it("moves slot copies onto the new ids and off the retired filters", () => {
    const overlay = storage.normalizeLayerOverlay({
      slots: {
        "reinforcements.armorKit1": {
          id: "reinforcements.armorKit1",
          label: "Renamed head reinforcement",
          type: "item_picker",
          filter: "reinforcement_armor_kit",
          parent: "gear.head",
        },
        "reinforcements.jewel4": null,
        "misc.jewels": {
          id: "misc.jewels",
          label: "Jewels",
          section: "misc",
          type: "item_picker",
          filter: "reinforcement_jewel",
        },
      },
    });
    expect(overlay.slots).not.toHaveProperty("reinforcements.armorKit1");
    const head = overlay.slots["reinforcements.head"];
    expect(head).not.toHaveProperty("filter");
    expect(head).toMatchObject({
      id: "reinforcements.head",
      tags: ["reinforcement:head"],
    });
    // A deleted shipped slot stays deleted under its new id.
    expect(overlay.slots).toHaveProperty("reinforcements.waist", null);
    expect(overlay.slots["misc.jewels"]).toMatchObject({
      tags: [...JEWEL_TAGS],
    });
  });

  it("moves the slot ids a layer's sections and presets name", () => {
    const overlay = storage.normalizeLayerOverlay({
      sections: {
        gear: {
          id: "gear",
          label: "Gear",
          slotIds: ["gear.ring1", "reinforcements.jewel2"],
        },
      },
      sectionPresets: {
        p: {
          id: "p",
          label: "P",
          section: "gear",
          choices: { "reinforcements.jewel2": "jewel" },
          clears: ["reinforcements.armorKit4"],
        },
      },
    });
    expect(overlay.sections.gear?.slotIds).toEqual([
      "gear.ring1",
      "reinforcements.ring1",
    ]);
    expect(overlay.sectionPresets.p).toMatchObject({
      choices: { "reinforcements.ring1": "jewel" },
      clears: ["reinforcements.boots"],
    });
  });

  // The frozen tables and the catalog are written separately; a drifted id or tag would
  // migrate builds and layers onto something no shipped slot is.
  it("moves onto the shipped slots and the tags they select by", () => {
    const shipped = db.fromData();
    const drifted = Object.values(RENAMED_SLOTS).filter((slotId) => {
      const slot = shipped.slots.find(({ id }) => id === slotId);
      return (
        slot?.type !== "item_picker" || slot.tags?.join() !== SLOT_TAGS[slotId]
      );
    });
    expect(drifted).toEqual([]);
    const selected = new Set(
      shipped.slots.flatMap((slot) =>
        slot.type === "item_picker" ? (slot.tags ?? []) : [],
      ),
    );
    expect(
      [...KIT_TAGS, ...JEWEL_TAGS].filter((tag) => !selected.has(tag)),
    ).toEqual([]);
  });
});
