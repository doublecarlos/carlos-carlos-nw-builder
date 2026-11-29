// A layer entry saved under an id the shipped catalog auto-replaces applies to nothing, as
// builds only hold the new id. It is left in place on load, since moving it overrides the new
// item, and the validation drawer offers the move instead.
import { test, expect } from "@playwright/test";
import { openBuilder, undoButton } from "./support/app";
import { layerRow } from "./support/nav";
import { importTestCatalog } from "./support/testCatalog";
import { storedRecords } from "./support/storage";
import type { Layer } from "../../src/types";

// A shipped stub: `class-bard` forwards to `bard`.
const OLD_ID = "class-bard";
const NEW_ID = "bard";

test("the validation drawer moves a stale entry onto the replacement, undoably", async ({
  page,
}) => {
  await openBuilder(page);
  await importTestCatalog(page, {
    items: [{ id: OLD_ID, name: "Test Old Bard", filter: "no_category" }],
  });
  await layerRow(page, "Test catalog (imported)").locator(".nav-name").click();

  const fix = page.getByTestId("validation-fix");
  await expect(fix).toHaveCount(1);
  await expect(fix).toContainText(NEW_ID);
  await fix.click();
  await expect(fix).toHaveCount(0);

  // The entry now sits under the new id, with its content.
  await expect
    .poll(async () => {
      const layers = await storedRecords<Layer>(page, "layers");
      const items = layers.find((l) => l.name === "Test catalog (imported)")
        ?.overlay.items;
      return items && { old: OLD_ID in items, moved: items[NEW_ID]?.name };
    })
    .toEqual({ old: false, moved: "Test Old Bard" });

  await undoButton(page).click();
  await expect(fix).toHaveCount(1);
});
