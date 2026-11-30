// "Move to layer" on an entry's form: the edit leaves this layer for the picked one, the editor
// follows it there as a new place, and a layer that already has the entry asks before it is
// overwritten.
import { test, expect, type Page } from "@playwright/test";
import { openBuilder } from "./support/app";
import { formBarControl } from "./support/layerEditor";
import { addLayer, confirmDialog, layerRow } from "./support/nav";

const NAME = "ZZZ Moved Item";
const param = (page: Page, key: string) =>
  new URL(page.url()).searchParams.get(key);

/** Two layers, with Layer 1 open on a shipped item it has renamed. Returns the item's id. */
async function editInLayerOne(page: Page) {
  await openBuilder(page);
  await addLayer(page);
  await addLayer(page);
  await layerRow(page, "Layer 1").locator(".nav-name").click();
  await page.locator(".editor-row").nth(3).click();
  await expect.poll(() => param(page, "item")).not.toBeNull();
  await page.getByTestId("item-name-input").fill(NAME);
  await expect(
    page.locator(".editor-row", { hasText: NAME }).getByText("edited"),
  ).toBeVisible();
  return param(page, "item")!;
}

async function moveTo(page: Page, layer: string, { keep = false } = {}) {
  await formBarControl(page, "transfer-entry-open");
  const dialog = page.getByTestId("transfer-entry");
  if (keep) await dialog.getByTestId("transfer-keep-source").click();
  await dialog
    .getByTestId("transfer-target")
    .filter({ hasText: layer })
    .click();
}

test("moving an edited item opens it in the target layer, and Back returns", async ({
  page,
}) => {
  const id = await editInLayerOne(page);
  const source = param(page, "layer");

  await moveTo(page, "Layer 2");

  // The editor follows the entry: the target layer is selected, on the same item, edited there.
  await expect(
    layerRow(page, "Layer 2").locator("[aria-current]"),
  ).toBeVisible();
  await expect.poll(() => param(page, "item")).toBe(id);
  await expect(page.getByTestId("item-name-input")).toHaveValue(NAME);
  await expect(
    page.locator(".editor-row", { hasText: NAME }).getByText("edited"),
  ).toBeVisible();

  // Back lands on the source, which no longer edits the item: the row still reads the
  // composed name Layer 2 now provides, but without this layer's badge.
  await page.goBack();
  await expect.poll(() => param(page, "layer")).toBe(source);
  const row = page.locator(".editor-row", { hasText: NAME });
  await expect(row).toHaveCount(1);
  await expect(row.getByText("edited")).toHaveCount(0);
});

test("a copy stays put, and moving onto a layer that has the entry asks first", async ({
  page,
}) => {
  await editInLayerOne(page);
  const source = param(page, "layer");

  await moveTo(page, "Layer 2", { keep: true });
  // A copy keeps the source's form where it was.
  await expect.poll(() => param(page, "layer")).toBe(source);
  await expect(page.getByTestId("item-name-input")).toHaveValue(NAME);

  await formBarControl(page, "transfer-entry-open");
  const target = page
    .getByTestId("transfer-target")
    .filter({ hasText: "Layer 2" });
  await expect(target.getByTestId("transfer-target-has-entry")).toBeVisible();
  await target.click();

  // Cancelling the overwrite leaves the entry in this layer.
  await expect(confirmDialog(page)).toBeVisible();
  await page.getByTestId("confirm-cancel").click();
  await expect.poll(() => param(page, "layer")).toBe(source);
  await expect(
    page.locator(".editor-row", { hasText: NAME }).getByText("edited"),
  ).toBeVisible();
});
