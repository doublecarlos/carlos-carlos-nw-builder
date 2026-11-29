// Builds saved before the class became an `item_picker` pick stored it as `context.class`.
import { describe, it, expect } from "vitest";
import * as bonus from "../../src/engine/bonus";
import * as catalog from "../../src/data/catalog";
import * as storage from "../../src/storage/storage";

describe("migrating options.class from a stored context value", () => {
  it("an old build's context.class becomes the class item's pick", () => {
    const migrated = storage.normalize({
      id: "old",
      name: "Old build",
      context: { class: "warlock" },
    });
    expect(migrated.choices["options.class"]).toBe("class-warlock");
  });

  it("leaves a build that already made the pick alone", () => {
    const migrated = storage.normalize({
      id: "old",
      name: "Old build",
      context: { class: "warlock" },
      choices: { "options.class": "class-bard" },
    });
    expect(migrated.choices["options.class"]).toBe("class-bard");
  });

  it("leaves a stored class no item stands for rather than guessing", () => {
    const migrated = storage.normalize({
      id: "old",
      name: "Old build",
      context: { class: "artificer" },
    });
    expect(migrated.choices["options.class"]).toBeUndefined();
  });

  it("does nothing to a build that never named a class", () => {
    const migrated = storage.normalize({ id: "old", name: "Old build" });
    expect(migrated.choices["options.class"]).toBeUndefined();
  });

  it("the migrated pick resolves back to the class it used to name", () => {
    const migrated = storage.normalize({
      id: "old",
      name: "Old build",
      context: { class: "warlock" },
    });
    const { ctx } = bonus.collect(catalog.makeDb([]), migrated);
    expect(ctx.class).toBe("warlock");
  });
});
