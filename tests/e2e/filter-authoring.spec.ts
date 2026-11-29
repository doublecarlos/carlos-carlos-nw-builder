// End-to-end coverage for the filters in the layer editor's Vocabulary tab: authoring a
// category's copy cap and field groups, including categories that have no declaration yet.
import { test, expect, type Page } from "@playwright/test";
import { comboBoxValueId, openBuilder, setItemFilter } from "./support/app";
import { addLayer, layerRow } from "./support/nav";
import { TEST_HEAD } from "./support/testHead";
import { importTestCatalog } from "./support/testCatalog";

/** A category the test item carries with no declaration anywhere. */
const UNDECLARED = "test_undeclared";

/** Creates a layer, selects it, and opens the Vocabulary tab. */
async function openFiltersTab(page: Page) {
  await openBuilder(page);
  await addLayer(page);
  await layerRow(page, "Layer 1").locator(".nav-name").click();
  await page.getByTestId("tab-vocabulary").click();
}

/** Opens a new filter draft from the tab's "New" menu. */
async function newFilter(page: Page) {
  await page.getByTestId("new-vocabulary-entry").click();
  await page.getByTestId("new-filter").click();
}

/** The list row for one category, never a tag of the same name. */
const filterRow = (page: Page, name: string) =>
  page.locator('.editor-row[data-kind="filter"]', {
    has: page.getByText(name, { exact: true }),
  });

/** Searches for a category and opens its row. */
async function openFilter(page: Page, name: string) {
  await page.locator(".editor-search").fill(name);
  await filterRow(page, name).first().click();
  await expect(page.getByTestId("item-id-value")).toHaveText(name);
}

test("a category with no declaration lists its items and can be given metadata", async ({
  page,
}) => {
  await openBuilder(page);
  await importTestCatalog(page, {
    items: [
      { id: "test-undeclared", name: "Test Undeclared", filter: UNDECLARED },
    ],
  });
  await layerRow(page, "Test catalog (imported)").locator(".nav-name").click();
  await page.getByTestId("tab-vocabulary").click();

  const row = filterRow(page, UNDECLARED).first();
  await page.locator(".editor-search").fill(UNDECLARED);
  await expect(row).toContainText("item(s)");
  await expect(row.getByText("added")).toHaveCount(0);

  await openFilter(page, UNDECLARED);
  // The id is the category's own name, so there is nothing to type.
  await expect(page.getByTestId("filter-name-input")).toHaveCount(0);
  await expect(page.getByTestId("filter-item-count")).toContainText(
    /[1-9]\d* item\(s\)/,
  );

  await page.getByTestId("filter-default-max-copies").fill("2");
  await page.getByTestId("save-filter").click();

  await expect(row.getByText("added")).toBeVisible();
  await expect(page.getByTestId("filter-default-max-copies")).toHaveValue("2");
});

test("a shipped filter's cap reaches the item form's blank-field hint", async ({
  page,
}) => {
  await openFiltersTab(page);
  await openFilter(page, "gear_ring");
  await expect(page.getByTestId("filter-default-max-copies")).toHaveValue("1");

  await page.getByTestId("filter-default-max-copies").fill("3");

  await page.getByTestId("tab-items").click();
  await page.getByTestId("new-item").click();
  await page.getByTestId("item-name-input").fill("ZZZ Test Cap Item");
  await setItemFilter(page, "gear_ring");
  await expect(page.getByTestId("item-max-copies")).toHaveAttribute(
    "placeholder",
    "3 for this category",
  );
});

test("claiming a field group offers it in the item form for that category", async ({
  page,
}) => {
  await openFiltersTab(page);
  await openFilter(page, "gear_head");
  await page.getByTestId("filter-field-defaultParams").locator("input").check();

  await page.getByTestId("tab-items").click();
  await page.getByTestId("new-item").click();
  await page.getByTestId("item-name-input").fill("ZZZ Test Defaults Head");
  await setItemFilter(page, "gear_head");
  await expect(page.getByTestId("group-default-params")).toBeVisible();
  // Saved rather than left as a draft, so leaving the tab raises no discard prompt.
  await page.getByRole("button", { name: "Save item" }).click();

  // Unclaiming it withdraws the group again, so the checkbox is the whole contract.
  await page.getByTestId("tab-vocabulary").click();
  await openFilter(page, "gear_head");
  await page
    .getByTestId("filter-field-defaultParams")
    .locator("input")
    .uncheck();

  await page.getByTestId("tab-items").click();
  await page.getByTestId("new-item").click();
  await page.getByTestId("item-name-input").fill("ZZZ Test Plain Head");
  await setItemFilter(page, "gear_head");
  await expect(page.getByTestId("group-default-params")).toBeHidden();
});

test("removing a declaration leaves a restorable row", async ({ page }) => {
  await openFiltersTab(page);
  await openFilter(page, "artifact");
  await page.getByTestId("delete-filter").click();

  const row = filterRow(page, "artifact").first();
  await expect(row.getByText("removed")).toBeVisible();

  await row.getByRole("button", { name: "restore" }).click();
  await expect(row.getByText("removed")).toHaveCount(0);
  await openFilter(page, "artifact");
  await expect(page.getByTestId("filter-default-max-copies")).toHaveValue("1");
});

test("the item form's edit-filter link opens that category", async ({
  page,
}) => {
  await openBuilder(page);
  await importTestCatalog(page, { items: [TEST_HEAD] });
  // The layer the import unpacked the test item into.
  await layerRow(page, "Test catalog (imported)").locator(".nav-name").click();

  await page.locator(".editor-search").fill(TEST_HEAD.name);
  await page.locator(".editor-row").first().click();
  await expect(
    comboBoxValueId(page.getByTestId("item-filter-input")),
  ).toHaveText("gear_head");

  await page.getByTestId("edit-filter-link").click();
  await expect(page.getByTestId("filter-default-max-copies")).toBeVisible();
  await expect(page.getByTestId("item-id-value")).toHaveText("gear_head");
});

test("a new declaration's id keeps the snake_case a filter name is written in", async ({
  page,
}) => {
  await openFiltersTab(page);
  await newFilter(page);
  await page.getByTestId("filter-name-input").fill("zzz_test_trinket");
  await expect(page.getByTestId("item-id-value")).toHaveText(
    "zzz_test_trinket",
  );

  await page.getByTestId("filter-name-input").fill("zzz test trinket");
  await expect(page.getByTestId("item-id-value")).toHaveText(
    "zzz_test_trinket",
  );
});

test("a filter finding jumps to its row", async ({ page }) => {
  await openFiltersTab(page);
  await newFilter(page);
  await page.getByTestId("filter-name-input").fill("zzz unused");
  await page.getByTestId("filter-default-max-copies").fill("1");
  await page.getByTestId("save-filter").click();

  const finding = page
    .getByTestId("validation-drawer")
    .getByRole("button", { name: "zzz_unused" });
  await expect(finding).toBeVisible();

  await page.getByTestId("tab-items").click();
  await expect(page.getByTestId("new-item")).toBeVisible();

  await finding.click();
  await expect(page.getByTestId("new-vocabulary-entry")).toBeVisible();
  await expect(page.getByTestId("item-id-value")).toHaveText("zzz_unused");
});
