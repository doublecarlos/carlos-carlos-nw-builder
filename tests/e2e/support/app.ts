// Shared helpers for driving BuildEditor through the real app shell. Kept to what more than one
// spec needs -- selectors that lean on BuildEditor's own `data-cursor-key` attributes, since those
// are the same hooks the keyboard cursor itself relies on, and a stable choose-item flow.
import { expect, type Locator, type Page } from "@playwright/test";
import { shippedItemName } from "./shippedData";

/** Loads the app into a fresh browser context and gets into the builder. With storage on
 * IndexedDB, a fresh context has no data, so the landing screen shows first - clicking
 * "New build" steps past it. */
export async function openBuilder(page: Page) {
  await page.goto("/");
  // Wait for hydration to settle on one of the two things it can show, then step past the
  // landing screen if that is the one. Waiting for either -- rather than probing for the
  // button on a timeout -- is what keeps a slow hydration under parallel load from quietly
  // skipping the click and stranding the test on the landing.
  const newBuildBtn = page.getByTestId("landing-new-build");
  await expect(newBuildBtn.or(headerRow(page, "gear")).first()).toBeVisible({
    timeout: 15000,
  });
  if (await newBuildBtn.isVisible()) {
    await newBuildBtn.click();
    // Park the pointer out of the way: the button sits mid-viewport, and a later `hover()`
    // that lands on the same point fires no mousemove, so hover cards never open.
    await page.mouse.move(0, 0);
  }
  await expect(headerRow(page, "gear")).toBeVisible({ timeout: 10000 });
}

export function headerRow(page: Page, sectionId: string): Locator {
  return page.locator(`[data-cursor-key="header:${sectionId}"]`);
}

/** Clicks a section's header to expand it, unless it's expanded already (a prior toggle in the
 *  same test, or a build switch, can leave collapse state ambiguous from the test's point of
 *  view). The header button's `aria-expanded` says which. */
export async function ensureSectionExpanded(page: Page, sectionId: string) {
  const header = headerRow(page, sectionId);
  if ((await header.getAttribute("aria-expanded")) === "false")
    await header.click();
}

/** Opens every build section through the toolbar. That button disables itself once nothing is
 *  left to expand, which is the case when every section already starts open. */
export async function expandAllSections(page: Page) {
  const expandAll = page.getByRole("button", { name: /expand all/i });
  if (await expandAll.isEnabled()) await expandAll.click();
}

export function slotRow(page: Page, slotId: string): Locator {
  return page.locator(`[data-cursor-key="slot:${slotId}"]`);
}

/**
 * Parks the keyboard cursor on a row without focusing the control it holds -- the starting
 * point for any arrow-key assertion, since real focus *is* the cursor and arrows need
 * somewhere to start from.
 *
 * Clicks the row's right-hand gutter, past whatever control sits on its left. The row's label
 * used to serve as this target, back when its `for` named an id no control claimed; now that
 * the association works, clicking a label focuses (and opens) that row's control, which is the
 * opposite of parking. The gutter's last few pixels, since a mouse row keeps its info button
 * just inside them.
 */
export async function parkCursorOnRow(page: Page, slotId: string) {
  const row = slotRow(page, slotId);
  const box = await row.boundingBox();
  if (!box) throw new Error(`slot row "${slotId}" has no layout box`);
  await row.click({ position: { x: box.width - 3, y: box.height / 2 } });
  await expect(row).toHaveAttribute("data-cursor-key", `slot:${slotId}`);
}

/**
 * Moves focus off whatever field or row holds it, the precondition for any shortcut guarded by
 * `isFormControl`. Clicks the header's very corner rather than its center: the bar is a row of
 * controls, and on touch each one's tap area reaches a few pixels past its edge.
 */
export async function blurToHeader(page: Page) {
  await page.getByTestId("app-header").click({ position: { x: 1, y: 1 } });
}

/** An `item_picker_list`'s add-a-row button, and the rows it grows. */
export function listAddButton(page: Page, listId: string): Locator {
  return page.getByTestId(`list-add:${listId}`);
}

/** Grows an `item_picker_list` by `count` rows and returns the last row added. */
export async function addListRows(page: Page, listId: string, count = 1) {
  const before = await slotRow(page, `${listId}#1`).count();
  for (let i = 0; i < count; i += 1) await listAddButton(page, listId).click();
  const last = before + count;
  await expect(slotRow(page, `${listId}#${last}`)).toBeVisible();
  return slotRow(page, `${listId}#${last}`);
}

export function pickerInput(row: Locator): Locator {
  // The row's own picker comes first; a shared picker a reader's bonus reads follows it.
  return row.getByTestId("picker-input").first();
}

/** The open floating menu. It lives in <body>, so `scope` only supplies the page. */
export function pickerMenu(scope: Locator): Locator {
  return scope.page().getByTestId("picker-menu");
}

/** The id a closed combobox shows beside its label (`showValue`), given its input. */
export function comboBoxValueId(input: Locator): Locator {
  return input.locator("xpath=..").getByTestId("combobox-value-id");
}

/** A combobox's in-field clear button, given its input. */
export function comboBoxClear(input: Locator): Locator {
  return input.locator("xpath=..").getByTestId("combobox-clear");
}

/** The detail panel beside the floating menu a combobox inside `scope` opened. */
export function pickerAside(scope: Locator): Locator {
  return scope.page().getByTestId("picker-aside");
}

/** A point_assignment row's stepper input for one item id. */
export function assignmentInput(row: Locator, itemId: string): Locator {
  return row.getByTestId(`assignment-input-${itemId}`);
}

/** A point_assignment row's item-name label -- the hover-card trigger for that item. */
export function assignmentLabel(row: Locator, itemId: string): Locator {
  return row.getByTestId(`assignment-label-${itemId}`);
}

/** Clicks the -/+ button next to a point_assignment row's stepper input. Ctrl/Cmd+click (via
 *  `modifiers`) jumps straight to that direction's bound instead of stepping by one. */
export async function stepAssignment(
  row: Locator,
  itemId: string,
  dir: "increase" | "decrease",
  options?: { modifiers?: ("Control" | "Meta")[] },
) {
  const wrapper = assignmentInput(row, itemId).locator("..");
  await wrapper
    .getByLabel(dir === "increase" ? "Increase" : "Decrease")
    .click({ modifiers: options?.modifiers });
}

/** A row's control for one of a bonus's inputs. */
export function bonusInputControl(
  row: Locator,
  bonusId: string,
  key: string,
): Locator {
  return row.getByTestId(`bonus-input-${bonusId}-${key}`);
}

/** The row currently holding real focus -- a header button, a slot row's invisible cursor
 * anchor, or a slot row's picker input all make their row match `:focus-within`, which is the
 * native-focus replacement for the old virtual-cursor `.is-cursor` class. */
export function cursorRow(page: Page): Locator {
  return page.locator("[data-cursor-key]:focus-within");
}

export async function cursorKey(page: Page): Promise<string | null> {
  return cursorRow(page).getAttribute("data-cursor-key");
}

/** Below `md` a build editor picker opens full-screen (ComboBoxScreen). */
export function isPhoneViewport(page: Page): boolean {
  return (page.viewportSize()?.width ?? Infinity) < 768;
}

/** A picker's full-screen surface on a phone. */
export function pickerScreen(page: Page): Locator {
  return page.getByTestId("picker-screen");
}

/** Opens a slot's picker, types the item's full (unique) name to filter down to it, and clicks
 * the matching row -- the same path a user takes, not a shortcut around ItemPicker. On a phone
 * that happens on the picker's full-screen surface. */
export async function chooseItem(page: Page, slotId: string, itemName: string) {
  const row = slotRow(page, slotId);
  const input = pickerInput(row);
  await input.click();
  const phone = isPhoneViewport(page);
  const list = phone ? pickerScreen(page) : pickerMenu(row);
  await (phone ? list.getByTestId("picker-search") : input).fill(itemName);
  // A universal insignia slot lists one candidate under every bonus heading it belongs to, so
  // an exact-name match is not always a single row.
  await list.getByText(itemName, { exact: true }).first().click();
  // Park the pointer clear of the row. The option just clicked can sit inside the row's own
  // box, and the item card opens on `mouseenter` -- a later `.hover()` on a row the pointer
  // never left would fire nothing.
  await page.mouse.move(0, 0);
}

/**
 * Hovers something that opens the shared item card, with the card's own preconditions met: the
 * target scrolled into view first, since the card closes on any scroll and a hover that has to
 * scroll would close what it just opened, and the pointer parked outside beforehand, since the
 * card opens on `mouseenter` and a pointer a previous click left inside would fire nothing.
 *
 * The scroll is the hover's own, done by a trial hover: Firefox's driver places a target
 * differently from `scrollIntoViewIfNeeded` and scrolls again on the real hover. A frame then
 * passes so the scroll event lands before the pointer arrives, as it would for a user.
 */
export async function hoverForCard(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await target.hover({ trial: true });
  await nextFrame(page);
  await page.mouse.move(0, 0);
  await target.hover();
}

/** Resolves after the page renders a frame, by which point pending scroll events have fired. */
export async function nextFrame(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

/** Picks a class in `options.class`, which is an ordinary item_picker over `class`-tagged
 * items -- the visible label is the class *item's* name, so it is read from the
 * shipped table rather than hardcoded. `classId` is the bare class ("warlock"). */
export async function chooseClass(page: Page, classId: string) {
  await chooseItem(page, "options.class", shippedItemName(`class-${classId}`));
}

/** The class item's own display name, for asserting what a picked class row shows. */
export function className(classId: string): string {
  return shippedItemName(`class-${classId}`);
}

/** Picks an option from a ComboBox.vue instance (the compare picker, a section's "copy from"
 * picker, …) -- same click-to-open/click-the-row interaction as `chooseItem` above, just over
 * a fixed option list instead of the item catalog. */
export async function chooseCombo(combo: Locator, label: string) {
  await combo.getByTestId("picker-input").click();
  await pickerMenu(combo).getByText(label, { exact: true }).click();
}

/** The build slot text filter input, above the section list. */
export function slotFilterInput(page: Page): Locator {
  return page.getByTestId("slot-filter-text");
}

/** The build slot stat filter's ComboBox, above the section list. */
export function slotFilterStatCombo(page: Page): Locator {
  return page.getByTestId("slot-filter-stat");
}

/** The button that resets both slot filters at once. */
export function slotFilterClearButton(page: Page): Locator {
  return page.getByTestId("slot-filter-clear");
}

/** The editor's undo button, over the selected build's or layer's own history. */
export function undoButton(page: Page): Locator {
  return page.getByTestId("editor-undo");
}

/** The editor's redo button, over the selected build's or layer's own history. */
export function redoButton(page: Page): Locator {
  return page.getByTestId("editor-redo");
}

/** The sidebar's undo button, over the list operations (create, rename, move, delete). */
export function navUndoButton(page: Page): Locator {
  return page.getByTestId("nav-undo");
}

/** The sidebar's redo button, over the list operations (create, rename, move, delete). */
export function navRedoButton(page: Page): Locator {
  return page.getByTestId("nav-redo");
}

/** The draft indicator in the editor header. */
export function draftIndicator(page: Page): Locator {
  return page.getByTestId("draft-indicator");
}

/** Hands a JSON file to the header's Import button - the app's only file entry point. */
export async function importText(
  page: Page,
  text: string,
  name = "import.json",
) {
  await page
    .getByTestId("app-header")
    .locator('input[type="file"]')
    .setInputFiles({
      name,
      mimeType: "application/json",
      buffer: Buffer.from(text, "utf-8"),
    });
}

/** Takes everything the import picker offers, as it stands. Only for files that raise it --
 *  one with nothing to decide imports without ever showing it. */
export async function confirmImport(page: Page) {
  const picker = page.getByTestId("import-picker");
  await expect(picker).toBeVisible();
  await page.getByTestId("import-confirm").click();
  await expect(picker).toBeHidden();
}

/** Fills the item form's filter combobox and commits it. `fill` alone leaves an uncommitted
 *  query (the combobox commits on blur), and the filter decides which field groups the form
 *  offers, so a test reaching for one has to commit it before that group exists to click. */
export async function setItemFilter(page: Page, filter: string) {
  const input = page.getByTestId("item-filter-input");
  await input.fill(filter);
  await input.blur();
  // A labeled category reads as its label with the id beside it, an unlabeled one as the id.
  const id = comboBoxValueId(input);
  await expect
    .poll(async () =>
      (await id.count()) ? id.innerText() : input.inputValue(),
    )
    .toBe(filter);
}

/** Flips one row of the build editor's "Picker options" menu, then closes it. The menu stays
 *  open across a toggle by design, so it has to be dismissed before it covers the row under
 *  test. `key` is the option's own key (`showHidden`, `searchById`, ...). */
export async function togglePickerOption(page: Page, key: string) {
  await page.getByTestId("picker-options").click();
  await page.getByTestId(`picker-options:${key}`).click();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId(`picker-options:${key}`)).toBeHidden();
}

/** Opens a section header's actions menu (presets, copy from a build, reset). */
export async function openSectionActions(page: Page, sectionId: string) {
  await page.getByTestId(`section-actions-${sectionId}`).click();
}
