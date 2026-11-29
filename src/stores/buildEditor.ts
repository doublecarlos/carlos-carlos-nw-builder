// Every mutation that writes the active build's *content* goes through here, plus copying a
// section from it into other builds. Each one snapshots before mutating, since the history
// store owns the undo stack, and ends with `builds.finishEdit` (`finishBulkEdit` for several
// builds), which empties any slot the edit made unavailable.
import { computed, shallowReactive, shallowRef, toRaw, watch } from "vue";
import * as storage from "../storage/storage";
import * as builds from "./builds";
import * as compare from "./compare";
import * as history from "./history";
import * as navHistory from "./navHistory";
import { db, hiddenSlots, sharedRows } from "./resolved";
import { retiredSlots } from "../data/db";
import {
  migrateItemIds,
  migrateSlotItem,
  replacements,
} from "../storage/migrations/catalog/item-ids";
import { getPath, setPath } from "../lib/build-path";
import { booleanLabel } from "../lib/boolean-label";
import { deepEqual } from "../lib/deep-equal";
import { changedSlots } from "../lib/build-changes";
import { assignedRows, repetitionRows } from "../lib/inline-repetition";
import {
  clearSlotData,
  copySlotData,
  moveSlotData,
  replaceSlotData,
  storedSlotIds,
} from "../lib/slot-fields";
import { slotShown } from "../lib/slot-availability";
import { isSharedSlot } from "../engine/shared-inputs";
import { itemLabel } from "../engine/insignia";
import { applyChoice } from "../lib/apply-choice";
import {
  expandSlots,
  listRowCount,
  moveListRowData,
  parseRowSlotId,
  rowSlotId,
} from "../lib/item-picker-list";
import { moveKey, removeKey, rowKeys } from "../lib/list-row-keys";
import {
  inputKey,
  storedInput,
  writeInput,
  writeTypedValues,
} from "../lib/build-inputs";
import type {
  BonusValues,
  Build,
  BuildParameterSlot,
  InputAddress,
  ItemPickerListSlot,
  ItemPickerSlot,
  PointAssignmentSlot,
  SectionPreset,
  Slot,
  SlotValues,
} from "../types";

// Re-export computed accessors so BuildBar.vue etc. can keep importing from buildEditor.
export const canUndo = history.canUndo;
export const canRedo = history.canRedo;
export const undoLabel = history.undoLabel;
export const redoLabel = history.redoLabel;

// Keep the history store's activeKeyOverride in sync with the current build, so the
// undo/redo buttons work even before the selection is set (first load, fresh browser).
watch(
  () => builds.build.value?.id,
  (id) => {
    history.activeKeyOverride.value = id ? `build:${id}` : null;
  },
  { immediate: true },
);

function slotLabel(slotId: string) {
  return db.value.slotFor(slotId)?.label ?? slotId;
}

/** The active build's slot list with every `item_picker_list` expanded into the rows it holds
 *  -- what every section-wide walk below iterates, so a list's rows are handled as the ordinary
 *  picks they are. */
function buildSlots(source?: Build | null) {
  return expandSlots(db.value.slots, source ?? builds.build.value);
}

/** The rows the latest undo or redo changed, for the editor to show them. A new object per
 *  step, so the same rows changing twice still counts twice. */
export const historyStep = shallowRef<{ slotIds: string[] } | null>(null);

/** Restores a history snapshot and records which rows it changed. The build is replaced, not
 *  edited in place, so `before` still holds the state it replaced. */
function restoreStep(json: string, before: Build) {
  builds.restoreSnapshot(json);
  const after = builds.build.value;
  if (after?.id === before.id)
    historyStep.value = { slotIds: changedSlots(db.value, before, after) };
}

export function undo() {
  const b = builds.build.value;
  if (!b) return;
  const json = history.undo("build", b.id, b);
  if (json != null) restoreStep(json, b);
}

export function redo() {
  const b = builds.build.value;
  if (!b) return;
  const json = history.redo("build", b.id, b);
  if (json != null) restoreStep(json, b);
}

// --- build content edits --------------------------------------------------------------------

export function setChoice(slotId: string, id: string) {
  const b = builds.build.value;
  if (!b) return;
  const slot = slotLabel(slotId);
  const item = id ? db.value.get(id) : undefined;
  const label = id ? (item ? itemLabel(db.value, item) : id) : "";
  history.snapshot(
    "build",
    b.id,
    `choice:${slotId}`,
    id ? `${slot} → ${label}` : `clear ${slot}`,
    b,
  );
  // Applied here rather than by a watcher, which would re-apply itself to the state an undo had
  // just restored.
  applyChoice(db.value, b, slotId, id);
  builds.finishEdit(b.id);
}

/** Every row id of `listId` this build stores anything under -- what a clear has to drop, and
 *  not derivable from the row count alone once a stale key outlives a shortened list. */
function listRowIds(b: Build, listId: string): string[] {
  return storedSlotIds(b).filter(
    (slotId) => parseRowSlotId(slotId)?.listId === listId,
  );
}

// --- list row identities ------------------------------------------------------------------

const storedRowKeys = shallowReactive(new Map<string, readonly string[]>());
let nextRowKey = 0;
const rowKeysId = (buildId: string, listId: string) => `${buildId}
${listId}`;

/** One key per row of `slot` in `b`, following each row's content as rows move and go, for
 *  the editor's row motion (lib/list-row-keys.ts). */
export function listRowKeys(
  b: Build,
  slot: ItemPickerListSlot,
): readonly string[] {
  return rowKeys(
    storedRowKeys.get(rowKeysId(b.id, slot.id)),
    listRowCount(b, slot),
  );
}

function setRowKeys(b: Build, listId: string, keys: readonly string[]) {
  storedRowKeys.set(rowKeysId(b.id, listId), keys);
}

/** The list container behind a row id, with the row's 1-based index, when it is in range. */
function listRowOf(b: Build, rowId: string) {
  const row = parseRowSlotId(rowId);
  const slot = row ? db.value.slotById.get(row.listId) : undefined;
  if (!row || slot?.type !== "item_picker_list") return null;
  const count = listRowCount(b, slot);
  return row.index > count ? null : { slot, index: row.index, count };
}

/** Appends an empty row to an `item_picker_list`. */
export function addListRow(slot: ItemPickerListSlot) {
  const b = builds.build.value;
  if (!b) return;
  history.snapshot("build", b.id, null, `add ${slot.label} row`, b);
  const keys = listRowKeys(b, slot);
  b.listRows[slot.id] = listRowCount(b, slot) + 1;
  setRowKeys(b, slot.id, [...keys, `n${++nextRowKey}`]);
  builds.finishEdit(b.id);
}

/** Moves one row of an `item_picker_list` to row `to` (1-based, clamped to the list), the rows
 *  between shifting by one. Each row takes its pick, magnitudes and repetition counts along. */
export function moveListRow(rowId: string, to: number) {
  const b = builds.build.value;
  if (!b) return;
  const row = listRowOf(b, rowId);
  if (!row) return;
  const target = Math.min(Math.max(to, 1), row.count);
  if (target === row.index) return;

  history.snapshot(
    "build",
    b.id,
    null,
    `move ${slotLabel(rowId)} to ${target}`,
    b,
  );
  const keys = listRowKeys(b, row.slot);
  moveListRowData(b, row.slot.id, row.index, target);
  setRowKeys(b, row.slot.id, moveKey(keys, row.index, target));
  builds.finishEdit(b.id);
}

/**
 * Drops one row of an `item_picker_list`, closing the gap: row ids are positional, so every
 * row below the removed one shifts up by one and takes its stored pick, magnitudes and
 * repetition counts with it.
 */
export function removeListRow(rowId: string) {
  const b = builds.build.value;
  if (!b) return;
  const row = listRowOf(b, rowId);
  if (!row) return;
  const { slot, count } = row;

  history.snapshot("build", b.id, null, `remove ${slotLabel(rowId)}`, b);
  const keys = listRowKeys(b, slot);
  for (let index = row.index; index < count; index += 1) {
    moveSlotData(b, rowSlotId(slot.id, index + 1), rowSlotId(slot.id, index));
  }
  moveSlotData(b, rowSlotId(slot.id, count));
  b.listRows[slot.id] = count - 1;
  setRowKeys(b, slot.id, removeKey(keys, row.index));
  builds.finishEdit(b.id);
}

/** Names the value at `address` in an undo label. */
function inputLabel(address: InputAddress): string {
  const itemName = (id: string) => db.value.get(id)?.name ?? id;
  const bonusName = (id: string) => db.value.bonusById.get(id)?.name ?? id;
  switch (address.store) {
    case "values":
      return `${slotLabel(address.slotId)} ${address.key}`;
    case "bonusValues":
      return `${bonusName(address.bonusId)} ${address.key}`;
    case "assignments":
      return `${slotLabel(address.slotId)} ${itemName(address.itemId)}`;
    case "context":
      return address.path;
  }
}

/** A typed value as an undo label shows it. */
function shownValue(value: number | boolean | null) {
  if (value === null) return "(none)";
  if (typeof value === "boolean") return booleanLabel(value);
  return String(value);
}

/** Sets one typed value. `null` clears it back to its default. `label` names the value in the
 *  undo entry, as the control showing it does. */
export function setInput(
  address: InputAddress,
  value: number | boolean | null,
  label = inputLabel(address),
) {
  const b = builds.build.value;
  if (!b) return;
  history.snapshot(
    "build",
    b.id,
    inputKey(address),
    `${label} → ${shownValue(value)}`,
    b,
  );
  writeInput(b, address, value);
  builds.finishEdit(b.id);
}

/** Takes one `toggleable` slot's pick out of the calculation, or puts it back, leaving the
 *  pick itself untouched. */
export function setSlotDisabled(slot: ItemPickerSlot, disabled: boolean) {
  const b = builds.build.value;
  if (!b) return;
  history.snapshot(
    "build",
    b.id,
    `disabled:${slot.id}`,
    `${disabled ? "disable" : "enable"} ${slot.label}`,
    b,
  );
  if (disabled) b.disabledSlots[slot.id] = true;
  else delete b.disabledSlots[slot.id];
  builds.finishEdit(b.id);
}

export function applyFromCompare(slotId: string) {
  const other = compare.compareBuild.value;
  if (!other) return;
  const b = builds.build.value;
  if (!b) return;
  const slot = slotLabel(slotId);
  const id = other.choices[slotId] || "";
  const label = id ? (db.value.get(id)?.name ?? id) : "";
  history.snapshot(
    "build",
    b.id,
    `choice:${slotId}`,
    id
      ? `${slot} → ${label} (from "${other.name}")`
      : `clear ${slot} (from "${other.name}")`,
    b,
  );
  // A list row past this build's count is one the compare build has: add it first.
  growListTo(b, slotId);
  copySlotData(b, other, slotId);
  builds.finishEdit(b.id);
}

/** Copies one typed value from the compare build, clearing it when the compare build stores
 *  none. */
export function applyInputFromCompare(address: InputAddress) {
  const other = compare.compareBuild.value;
  if (!other) return;
  const b = builds.build.value;
  if (!b) return;
  const value = storedInput(other, address) ?? null;
  history.snapshot(
    "build",
    b.id,
    inputKey(address),
    `${inputLabel(address)} → ${shownValue(value)} (from "${other.name}")`,
    b,
  );
  writeInput(b, address, value);
  builds.finishEdit(b.id);
}

export function setParam(
  slot: BuildParameterSlot,
  value: string | number | boolean,
) {
  const b = builds.build.value;
  if (!b) return;
  const shown =
    typeof value === "boolean"
      ? booleanLabel(value)
      : (slot.options?.find((o) => o.value === value)?.label ??
        String(value || "none"));
  history.snapshot(
    "build",
    b.id,
    `param:${slot.id}`,
    `${slot.label} → ${shown}`,
    b,
  );
  setPath(b.context, slot.path, value);
  builds.finishEdit(b.id);
}

export function resetParamToDefault(slot: BuildParameterSlot) {
  const b = builds.build.value;
  if (!b) return;
  history.snapshot(
    "build",
    b.id,
    `param:${slot.id}`,
    `${slot.label} → default`,
    b,
  );
  setPath(b.context, slot.path, slot.default);
  builds.finishEdit(b.id);
}

export function applyParamFromCompare(slot: BuildParameterSlot) {
  const other = compare.compareBuild.value;
  if (!other) return;
  const b = builds.build.value;
  if (!b) return;
  const fromVal = getPath(other.context, slot.path);
  history.snapshot(
    "build",
    b.id,
    `param:${slot.id}`,
    `${slot.label} → ${fromVal ?? "(none)"} (from "${other.name}")`,
    b,
  );
  setPath(b.context, slot.path, fromVal);
  builds.finishEdit(b.id);
}

/** Slot id to the retired item ids it holds, for the slot list's retired filter. */
export const retiredBySlot = computed(() => {
  const b = builds.build.value;
  return b ? retiredSlots(db.value, b) : new Map<string, string[]>();
});

/** Every retired item the active build stores, with its replacement's name when it has one.
 *  Replacements come off `replacements`, not `retiredChoices`, so a retirement reaching the
 *  build only through a point-assignment count is offered too. */
export const retired = computed(() => {
  const b = builds.build.value;
  if (!b) return [];
  const map = replacements(db.value, b);
  const ids = new Set(map.keys());
  for (const held of retiredBySlot.value.values())
    for (const id of held) ids.add(id);
  const name = (id: string) => db.value.get(id)?.name ?? id;
  return [...ids].map((id) => {
    const to = map.get(id);
    return { from: name(id), to: to ? name(to) : null };
  });
});

/** Swaps every retired item the active build holds. One undoable step; the seeds keep the
 *  build's numbers where they were. */
export function applyRetiredItems() {
  const b = builds.build.value;
  if (!b) return;
  // Unwrapped, as the migration clones the context and `structuredClone` rejects a proxy.
  const raw = toRaw(b);
  const migrated = migrateItemIds(db.value, raw);
  if (migrated === raw) return;
  const count = retired.value.filter(({ to }) => to).length;
  history.snapshot(
    "build",
    b.id,
    null,
    `update ${count} retired item${count === 1 ? "" : "s"}`,
    b,
  );
  builds.replaceActive(migrated);
  builds.finishEdit(b.id);
}

/** One slot's retired pick swapped, leaving the rest alone -- the per-row counterpart. */
export function applyRetiredItem(slotId: string) {
  const b = builds.build.value;
  if (!b) return;
  const from = b.choices?.[slotId];
  const to = from ? db.value.replacementFor(from) : null;
  if (!to) return;
  history.snapshot(
    "build",
    b.id,
    `retired:${slotId}`,
    `${slotLabel(slotId)} → ${to.name}`,
    b,
  );
  builds.replaceActive(migrateSlotItem(db.value, b, slotId));
  builds.finishEdit(b.id);
}

export function resetAssignmentsToDefault(
  slot: PointAssignmentSlot | ItemPickerSlot,
) {
  const b = builds.build.value;
  if (!b) return;
  history.snapshot(
    "build",
    b.id,
    `assignment:${slot.id}`,
    `${slot.label} → default`,
    b,
  );
  const reset: Record<string, number> = {};
  for (const item of repetitionRows(db.value, b, slot))
    reset[item.id] = item.inlineRepetition!.default;
  b.assignments[slot.id] = reset;
  builds.finishEdit(b.id);
}

/** A workspace operation rather than a content edit, so it lands on the nav undo stack. */
export function renameBuild(name: string) {
  const b = builds.build.value;
  if (!b || b.name === name) return;
  const { id, name: previous } = b;
  builds.setName(id, name);
  navHistory.record({
    label: `rename build → "${name}"`,
    undo: () => builds.setName(id, previous),
    redo: () => builds.setName(id, name),
  });
}

export const filledSlots = computed(() => {
  const b = builds.build.value;
  return b ? Object.values(b.choices).filter(Boolean).length : 0;
});

/** A blank build from the composed catalog, so clearing resets layer-added slots too. */
const freshDefaults = () => storage.defaultBuild("New build", db.value);

export function clearSlots() {
  const b = builds.build.value;
  if (!b) return;
  history.snapshot(
    "build",
    b.id,
    null,
    `clear all ${filledSlots.value} slots`,
    b,
  );
  const fresh = freshDefaults();
  // Not `{}`: a slot with a `default` is "cleared" back to that default, exactly as a
  // build_parameter is.
  replaceSlotData(b, fresh);
  b.listRows = fresh.listRows;
  builds.finishEdit(b.id);
}

export function resetAll() {
  const b = builds.build.value;
  if (!b) return;
  history.snapshot("build", b.id, null, "reset build", b);
  const fresh = storage.defaultBuild(b.name, db.value);
  fresh.id = b.id;
  builds.replaceActive(fresh);
  builds.finishEdit(b.id, `Reset “${b.name}”`);
}

const copyLabel = (sectionIds: string[], source: Build) =>
  `copy ${sectionIds.length} section(s) from "${source.name}"`;

export function copySection(fromId: string, sectionIds: string[]) {
  const source = builds.builds.value.find((item) => item.id === fromId);
  if (!source) return;

  const b = builds.build.value;
  if (!b) return;

  history.snapshot("build", b.id, null, copyLabel(sectionIds, source), b);
  copySectionInto(b, source, sectionIds);
  builds.finishEdit(b.id);
}

/** Copies the active build's sections into each of `targetIds`. Each target gets its own undo
 *  step, and one notice takes back all of them. `label` names the copied section. */
export function copySectionTo(
  targetIds: string[],
  sectionIds: string[],
  label: string,
) {
  const source = builds.build.value;
  if (!source) return;
  const targets = targetIds
    .filter((id) => id !== source.id)
    .flatMap((id) => builds.get(id) ?? []);
  if (!targets.length) return;

  for (const target of targets) {
    history.snapshot(
      "build",
      target.id,
      null,
      copyLabel(sectionIds, source),
      target,
    );
    copySectionInto(target, source, sectionIds);
  }
  const count =
    targets.length === 1 ? `“${targets[0].name}”` : `${targets.length} builds`;
  builds.finishBulkEdit(
    targets.map((target) => target.id),
    `Copied “${label}” to ${count}`,
  );
}

/** Overwrites `sectionIds` in `b` with `source`'s, per slot type. */
function copySectionInto(b: Build, source: Build, sectionIds: string[]) {
  const wanted = new Set(sectionIds);
  // Row counts first: the walk below is over the *source's* rows, so this build has to be as
  // long as it before any of them can be copied across. Existing rows are cleared so a longer
  // list leaves no hidden rows past the new count.
  for (const slot of db.value.slots) {
    if (!wanted.has(slot.section) || slot.type !== "item_picker_list") continue;
    for (const rowId of listRowIds(b, slot.id)) clearSlotData(b, rowId);
    b.listRows[slot.id] = listRowCount(source, slot);
  }
  for (const slot of buildSlots(source)) {
    if (!wanted.has(slot.section)) continue;

    if (slot.type === "build_parameter") {
      setPath(b.context, slot.path, getPath(source.context, slot.path));
      continue;
    }

    if (slot.type === "point_assignment") {
      const rows: Record<string, number> = {};
      for (const { item, count } of assignedRows(db.value, source, slot))
        rows[item.id] = count;
      b.assignments[slot.id] = rows;
      continue;
    }

    if (slot.type !== "item_picker") continue;
    copySlotData(b, source, slot.id);
  }
}

/** Resets one slot to its default from `fresh`, per type like `copySection`. `fresh` is passed
 *  in so clearing several slots builds it once. */
function clearSlot(b: Build, slot: Slot, fresh: Build) {
  if (slot.type === "build_parameter") {
    setPath(b.context, slot.path, getPath(fresh.context, slot.path));
    return;
  }

  if (slot.type === "point_assignment") {
    b.assignments[slot.id] = fresh.assignments[slot.id];
    return;
  }

  if (slot.type === "item_picker_list") {
    for (const rowId of listRowIds(b, slot.id)) clearSlotData(b, rowId);
    b.listRows[slot.id] = fresh.listRows[slot.id] ?? 0;
    return;
  }

  if (slot.type !== "item_picker") return;
  copySlotData(b, fresh, slot.id);
}

/** Resets every slot in a section to its declared default. */
export function clearSection(sectionId: string, label: string) {
  const b = builds.build.value;
  if (!b) return;

  history.snapshot("build", b.id, null, `clear section "${label}"`, b);
  const fresh = freshDefaults();
  for (const slot of buildSlots()) {
    // A shared slot without a row of its own is not on screen to be cleared.
    if (isSharedSlot(slot) && !sharedRows.value.has(slot.id)) continue;
    if (slot.section === sectionId) clearSlot(b, slot, fresh);
  }
  builds.finishEdit(b.id, `Cleared ${label}`);
}

/**
 * Writes a `SectionPreset`'s defaults into the active build -- a merge, not `copySection`'s
 * full-section replace: only the slots/items a field mentions are written, everything else in
 * the section (and, within a `point_assignment` row, every item the preset doesn't name) is
 * left exactly as it was. One `history.snapshot` covers the whole apply as a single undo step.
 */
/**
 * Grows every `item_picker_list` the preset addresses to cover the highest row it names, so a
 * preset authored against 15 rows applies whole to a build holding none. Growth only: a list
 * already longer keeps its extra rows, the same way every other field of a preset merges.
 */
function growListsFor(b: Build, preset: SectionPreset) {
  const named = [
    ...(preset.clears ?? []),
    ...Object.keys(preset.params ?? {}),
    ...Object.keys(preset.choices ?? {}),
    ...Object.keys(preset.values ?? {}),
    ...Object.keys(preset.assignments ?? {}),
  ];
  for (const slotId of named) growListTo(b, slotId);
}

/** Grows the list behind a row id to hold that row. Any other id is left alone. */
function growListTo(b: Build, slotId: string) {
  const row = parseRowSlotId(slotId);
  const slot = row ? db.value.slotById.get(row.listId) : undefined;
  if (!row || slot?.type !== "item_picker_list") return;
  b.listRows[row.listId] = Math.max(listRowCount(b, slot), row.index);
}

export function applyPreset(preset: SectionPreset) {
  const b = builds.build.value;
  if (!b) return;

  history.snapshot("build", b.id, null, `apply preset "${preset.label}"`, b);

  growListsFor(b, preset);

  // First, so a slot named by both `clears` and a writing field below still ends up written.
  if (preset.clears?.length) {
    const fresh = freshDefaults();
    for (const slotId of preset.clears) {
      const slot = db.value.slotFor(slotId);
      if (slot) clearSlot(b, slot, fresh);
    }
  }

  // Before `params`, so a param the preset names wins over a picked item's `defaultParams`.
  for (const [slotId, itemId] of Object.entries(preset.choices ?? {})) {
    applyChoice(db.value, b, slotId, itemId);
  }

  for (const [slotId, value] of Object.entries(preset.params ?? {})) {
    const slot = db.value.slotById.get(slotId);
    if (slot?.type === "build_parameter") setPath(b.context, slot.path, value);
  }

  // The player asked for the preset, so it replaces what the build holds.
  writeTypedValues(b, preset, { overwrite: true });

  for (const [slotId, rows] of Object.entries(preset.assignments ?? {})) {
    b.assignments[slotId] = { ...b.assignments[slotId], ...rows };
  }
  builds.finishEdit(b.id);
}

/**
 * The inverse of `applyPreset`: snapshots one section of the active build into a
 * `SectionPreset` shape, for BuildSection's "Create new from current" to hand the layer editor
 * as an unsaved draft. Faithful rather than additive -- a slot sitting at its built-in default
 * lands in `clears` instead of being left out, so applying the result reproduces the section as
 * it stands now rather than merging into whatever happened to be there.
 *
 * `id` is left blank: the layer editor allocates one off the label the user finally types.
 */
export function presetFromSection(
  sectionId: string,
  label = "",
): SectionPreset {
  const preset: SectionPreset = { id: "", label, section: sectionId };
  const b = builds.build.value;
  if (!b) return preset;

  const fresh = freshDefaults();
  const params: Record<string, string | number | boolean> = {};
  const choices: Record<string, string> = {};
  const values: Record<string, SlotValues> = {};
  const assignments: Record<string, Record<string, number>> = {};
  const bonusValues: Record<string, BonusValues> = {};
  const clears: string[] = [];

  /** An item the snapshot references carries its bonuses' settings along. They are not
   *  stored per slot, so they'd otherwise be lost. */
  function carryItemState(itemId: string) {
    const item = db.value.get(itemId);
    for (const { bonus } of item ? db.value.bonusesFor(item) : []) {
      const settings = b!.bonusValues[bonus.id];
      if (settings) bonusValues[bonus.id] = structuredClone(toRaw(settings));
    }
  }

  for (const slot of buildSlots()) {
    // A hidden slot is not part of the section as it stands.
    if (slot.section !== sectionId || !slotShown(slot, hiddenSlots.value))
      continue;

    if (slot.type === "build_parameter") {
      const value = getPath(b.context, slot.path);
      if (value === undefined || value === "") clears.push(slot.id);
      else if (deepEqual(value, getPath(fresh.context, slot.path)))
        clears.push(slot.id);
      else params[slot.id] = value as string | number | boolean;
      continue;
    }

    if (slot.type === "point_assignment") {
      const row = b.assignments[slot.id];
      if (!row || deepEqual(row, fresh.assignments[slot.id])) {
        clears.push(slot.id);
        continue;
      }
      assignments[slot.id] = { ...row };
      for (const itemId of Object.keys(row)) carryItemState(itemId);
      continue;
    }

    if (slot.type !== "item_picker") continue;

    const choice = b.choices[slot.id];
    const value = b.values[slot.id];
    const repetitions = b.assignments[slot.id];
    const atDefault =
      choice === (fresh.choices[slot.id] ?? "") &&
      !Object.keys(value?.stat ?? {}).length &&
      !Object.keys(repetitions ?? {}).length;
    // Only when nothing hangs off the pick: `clears` would drop a magnitude or repetition
    // count the player did set.
    if (atDefault) {
      clears.push(slot.id);
      continue;
    }
    if (!choice) {
      clears.push(slot.id);
      continue;
    }
    choices[slot.id] = choice;
    carryItemState(choice);
    if (value?.stat && Object.keys(value.stat).length)
      values[slot.id] = { stat: { ...value.stat } };
    // An `item_picker` pick that repeats inline carries its count the same way a
    // point_assignment row does -- same field, same shape.
    if (repetitions && Object.keys(repetitions).length)
      assignments[slot.id] = { ...repetitions };
  }

  if (Object.keys(params).length) preset.params = params;
  if (Object.keys(choices).length) preset.choices = choices;
  if (Object.keys(values).length) preset.values = values;
  if (Object.keys(assignments).length) preset.assignments = assignments;
  if (Object.keys(bonusValues).length) preset.bonusValues = bonusValues;
  if (clears.length) preset.clears = clears;

  return preset;
}

/** `presetFromSection` re-taken into an existing preset's identity: same id, label and section,
 *  contents replaced wholesale by the section as it stands now. What the preset menu's
 *  per-preset "Update from current" writes back. */
export function presetUpdatedFromSection(preset: SectionPreset): SectionPreset {
  return { ...presetFromSection(preset.section, preset.label), id: preset.id };
}
