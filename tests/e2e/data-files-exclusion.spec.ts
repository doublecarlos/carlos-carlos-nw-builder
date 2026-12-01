// A maintainer keeps a layer of their own enabled in the app but out of the composed data
// files, from a toggle in the layer's sidebar menu. Playwright drives a dev build, where
// maintainer mode starts on.
import { test, expect, type Page } from "@playwright/test";
import { openBuilder } from "./support/app";
import { layerRow, openRowMenu } from "./support/nav";
import { importTestCatalog } from "./support/testCatalog";

const LAYER = "Test catalog (imported)";
const ITEM_ID = "test-own-item";

async function importOwnLayer(page: Page) {
  await importTestCatalog(page, {
    items: [{ id: ITEM_ID, name: "Test Own Item", filter: "no_category" }],
  });
}

const toggle = (menu: ReturnType<Page["locator"]>) =>
  menu.getByRole("checkbox", { name: "Keep out of data files" });

async function itemsFileText(page: Page): Promise<string> {
  await layerRow(page, LAYER).locator(".nav-name").click();
  await page.getByTestId("layer-export-toggle").click();
  const modal = page.getByTestId("layer-export");
  await modal.getByRole("button", { name: "db-items.json" }).click();
  const text = modal.locator("textarea");
  await expect(text).not.toHaveValue("Loading…");
  return text.inputValue();
}

test("a layer kept out of the data files still shows in the app but not in the export", async ({
  page,
}) => {
  await openBuilder(page);
  await importOwnLayer(page);
  const row = layerRow(page, LAYER);

  const menu = await openRowMenu(row);
  await expect(toggle(menu)).not.toBeChecked();
  await toggle(menu).click();
  // The menu stays open on a toggle, so the new state shows where it was set.
  await expect(toggle(menu)).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // The row says so without opening the menu.
  await expect(
    row.getByRole("img", { name: "Kept out of data files" }),
  ).toBeVisible();

  expect(await itemsFileText(page)).not.toContain(ITEM_ID);
  await expect(page.getByTestId("layer-export-note")).toContainText(
    `except ${LAYER}`,
  );
});

test("the export takes the layer again once the toggle is cleared", async ({
  page,
}) => {
  await openBuilder(page);
  await importOwnLayer(page);
  const row = layerRow(page, LAYER);

  const menu = await openRowMenu(row);
  await toggle(menu).click();
  await expect(toggle(menu)).toBeChecked();
  await toggle(menu).click();
  await expect(toggle(menu)).not.toBeChecked();
  await page.keyboard.press("Escape");

  await expect(
    row.getByRole("img", { name: "Kept out of data files" }),
  ).toHaveCount(0);
  expect(await itemsFileText(page)).toContain(ITEM_ID);
});

// Only maintainer mode has data files, so a player never meets the toggle.
test("offers no toggle outside maintainer mode", async ({ page }) => {
  await page.goto("/?maintainer=0");
  const newBuild = page.getByTestId("landing-new-build");
  await expect(newBuild).toBeVisible({ timeout: 15000 });
  await newBuild.click();
  await importOwnLayer(page);

  const menu = await openRowMenu(layerRow(page, LAYER));
  await expect(menu.getByRole("button", { name: "Duplicate" })).toBeVisible();
  await expect(toggle(menu)).toHaveCount(0);
});

// The toggle sits among the menu's commands, so the arrow keys have to reach it too.
test("the arrow keys reach the toggle among the commands", async ({ page }) => {
  await openBuilder(page);
  await importOwnLayer(page);
  const menu = await openRowMenu(layerRow(page, LAYER));

  await menu.getByRole("button", { name: "Download…" }).focus();
  await page.keyboard.press("ArrowDown");
  await expect(toggle(menu)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(toggle(menu)).toBeChecked();
  // On past it to the next command, whichever is enabled.
  await page.keyboard.press("ArrowDown");
  await expect(menu.locator("button:focus")).toHaveCount(1);
});
