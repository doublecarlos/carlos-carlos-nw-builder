// The pool of builds: id→Build map, loading, selectors, and every mutation that
// creates/destroys them. Where each one sits in the sidebar -- top level or inside a folder --
// is folders.ts's business, which this file delegates every ordering call to. Build content
// edits live in buildEditor.ts.
//
// Creating, duplicating, deleting and moving builds each record one step on the nav undo
// stack (`navHistory.ts`). A build leaving the pool always goes through the trash, so undoing
// a create and undoing a delete are the same two primitives run in opposite directions:
// `trashBuild` and `restoreBuild`. Neither records anything.
import { computed, ref, toRaw, watch } from "vue";
import { useDebounceFn } from "@vueuse/core";
import { onPageHide } from "../lib/page-lifecycle";
import { downloadJson } from "../lib/download";
import * as storage from "../storage/storage";
import * as history from "./history";
import * as landing from "./landing";
import * as layers from "./layers";
import * as navHistory from "./navHistory";
import type { NavStepOutcome } from "./navHistory";
import * as trash from "./trash";
import * as selection from "./selection";
import * as folders from "./folders";
import type { RowPlacement } from "./folders";
import { buildOrder } from "./meta";
import { flagStorageFailed, showNotice, showUndoNotice } from "./notice";
import { db as engineDb } from "./resolved";
import { applyChoice } from "../lib/apply-choice";
import {
  unpackCatalog,
  unpackNotice,
  type UnpackedCatalog,
} from "./buildCatalog";
import { migrateAutoReplacements } from "../storage/migrations/catalog/item-ids";
import { migrateSharedInputs } from "../storage/migrations/catalog/shared-inputs";
import {
  clearSlotContents,
  pruneUnavailableSlots,
} from "../lib/slot-availability";
import type {
  Build,
  BuildNavEntry,
  BuildOption,
  Db,
  TrashEntry,
} from "../types";

const SAVE_DEBOUNCE_MS = 250;

const _builds = ref<Map<string, Build>>(new Map());
trash.setLiveCheck("build", (id) => _builds.value.has(id));
const _loading = ref(true);

/** Every build in sidebar order -- folder contents expanded in place, so the flat list the
 *  rest of the app reads (compare pickers, bundle export, the Go To palette) is unchanged by
 *  grouping. `folders.entries` is what the sidebar itself renders. */
export const builds = computed(() =>
  folders.orderedBuildIds.value
    .map((id) => _builds.value.get(id)!)
    .filter(Boolean),
);

/** The sidebar tree: the rows of each container in order, each folder with its own. */
export const navEntries = computed<BuildNavEntry[]>(() => {
  const toEntries = (ids: string[]): BuildNavEntry[] =>
    ids.flatMap<BuildNavEntry>((id) => {
      const folder = folders.byId(id);
      if (folder)
        return [{ kind: "folder", folder, entries: toEntries(folder.items) }];
      const b = _builds.value.get(id);
      return b ? [{ kind: "build", build: b }] : [];
    });
  return toEntries(folders.itemsOf(null));
});

/** The selected build, else the first one. Null only when there are no builds. */
export const build = computed<Build | null>(() => {
  const sel = selection.selection.value;
  if (sel?.kind === "build" && _builds.value.has(sel.id)) {
    return _builds.value.get(sel.id)!;
  }
  const first = folders.orderedBuildIds.value[0];
  return first ? _builds.value.get(first)! : null;
});

export const loading = computed(() => _loading.value);

export function get(id: string): Build | undefined {
  return _builds.value.get(id);
}

export function isDownloaded(id: string): boolean {
  const b = _builds.value.get(id);
  if (!b?.downloaded?.snapshot) return false;
  return storage.sameContent(
    b as { downloaded?: unknown },
    b.downloaded.snapshot as { downloaded?: unknown },
  );
}

export function downloadedAt(id: string): number | null {
  return _builds.value.get(id)?.downloaded?.at ?? null;
}

/** The folders holding a build as tree steps, or undefined at the top level. */
function folderSteps(id: string) {
  const steps = folders
    .ancestorsOf(id)
    .map((folder) => ({ key: folder.id, label: folder.name }));
  return steps.length ? steps : undefined;
}

/** Builds as picker options, each tagged with the folder path holding it. Every surface listing
 *  builds outside the sidebar goes through this, so the grouping that tells two same-named
 *  builds apart travels with them. `list` is expected in sidebar order, which `builds` already
 *  is -- that is what puts each folder's builds together for the picker to head them. */
export function toOptions(list: Build[]): BuildOption[] {
  return list.map((b) => ({
    value: b.id,
    label: b.name,
    path: folderSteps(b.id),
  }));
}

export const otherBuilds = computed(() => {
  const active = build.value;
  return toOptions(builds.value.filter((b) => !active || b.id !== active.id));
});

// --- mutations --------------------------------------------------------------------------

export function replaceActive(newBuild: Build) {
  _builds.value.set(newBuild.id, newBuild);
  if (!folders.orderedBuildIds.value.includes(newBuild.id))
    folders.appendBuild(newBuild.id);
  markDirty(newBuild.id);
  selection.selectBuild(newBuild.id);
}

/** Puts an undo/redo snapshot back as the active build. A persisted snapshot can predate a
 *  format change, so it goes through `normalize` like any stored build. */
export function restoreSnapshot(json: string) {
  const b = storage.normalize(JSON.parse(json));
  syncStored(b);
  replaceActive(b);
}

// --- slot availability ----------------------------------------------------------------------

/** Brings `b` in line with the catalog in place: applies the automatic item replacements,
 *  moves the input values the catalog relocated, then empties its unavailable slots. Every way
 *  a build meets the catalog ends here: a load, an import, an undo restore, a catalog change
 *  and every edit. `prev` is the catalog `b` was last in line with, when known. */
function syncStored(
  b: Build,
  prev?: Db,
): { moved: boolean; cleared: string[] } {
  const db = engineDb.value;
  // Computed on the raw build, as the migration may clone the context and `structuredClone`
  // rejects a proxy; written back through `b` so the change is reactive.
  const raw = toRaw(b);
  const replaced = migrateAutoReplacements(db, raw);
  if (replaced !== raw) Object.assign(b, replaced);
  const moved = migrateSharedInputs(db, b, prev) || replaced !== raw;
  const { cleared } = pruneUnavailableSlots(db, toRaw(b));
  for (const slotId of cleared) {
    const slot = db.slotById.get(slotId);
    if (slot) clearSlotContents(b, slot);
  }
  return { moved, cleared };
}

/**
 * Every build edit ends here. Syncs the build with the catalog (`syncStored`) inside the edit's
 * own undo step, then shows `done` (the edit's own notice, if any) and what was cleared, with an
 * undo that takes back both.
 */
export function finishEdit(id: string, done = "") {
  const b = _builds.value.get(id);
  if (!b) return;
  const cleared = syncStored(b)
    .cleared.map(
      (slotId) => engineDb.value.slotById.get(slotId)?.label ?? slotId,
    )
    .join(", ");
  const text = cleared
    ? done
      ? `${done}; cleared ${cleared}`
      : `Cleared ${cleared}`
    : done;
  if (text) showUndoNotice(text, () => undoFor(id));
}

/**
 * `finishEdit` for one edit made to several builds, which need not include the selected one.
 * Each is synced and saved, and one notice offers an undo that takes back every build without
 * moving the selection.
 */
export function finishBulkEdit(ids: string[], done: string) {
  for (const id of ids) {
    const b = _builds.value.get(id);
    if (!b) continue;
    syncStored(b);
    markDirty(id);
  }
  showUndoNotice(done, () => {
    for (const id of ids) undoInPlace(id);
  });
}

/** Undo on one build's own stack, restoring it where it is rather than selecting it. */
function undoInPlace(id: string) {
  const b = _builds.value.get(id);
  if (!b) return;
  const json = history.undo("build", id, b, { select: false });
  if (json == null) return;
  const restored = storage.normalize(JSON.parse(json));
  syncStored(restored);
  _builds.value.set(id, restored);
  markDirty(id);
}

/** The catalog `syncAll` last brought every stored build in line with. */
let syncedDb: Db | undefined;

/** Brings every stored build in line with the catalog, for a catalog change or a load. Not
 *  undoable: the catalog, not an edit, is what changed. */
export function syncAll() {
  const prev = syncedDb;
  syncedDb = engineDb.value;
  const names: string[] = [];
  for (const b of _builds.value.values()) {
    const { moved, cleared } = syncStored(b, prev);
    if (moved || cleared.length) markDirty(b.id);
    if (cleared.length) names.push(`“${b.name}”`);
  }
  if (names.length)
    showNotice(
      `Cleared slots that are no longer available in ${names.join(", ")}`,
    );
}

// A catalog change can move input values and hide slots in any build, open or not.
watch(engineDb, () => {
  if (!_loading.value) syncAll();
});

/** Puts a build into the pool at `placement`. */
function addBuild(b: Build, placement: RowPlacement) {
  _builds.value.set(b.id, b);
  folders.putRow(b.id, placement);
  markDirty(b.id);
}

/** Moves a build to the trash. Returns the placement it had, or null when there is no such
 *  build. Selection moves on to the first build when the trashed one was selected, or is
 *  cleared when none is left. */
function trashBuild(id: string): RowPlacement | null {
  const b = _builds.value.get(id);
  const placement = folders.placementOf(id);
  if (!b || !placement) return null;

  clearDirty(id);
  _builds.value.delete(id);
  folders.removeBuild(id);
  storage.deleteBuildRecord(id).catch(() => {});

  trash._add("build", b, placement.folderId);

  // Deleting the last build leaves the builder up with no builds, rather than the landing
  // screen: the build is sitting in the trash, and the landing would hide the nav it is
  // restored from.
  if (
    selection.selection.value?.kind === "build" &&
    selection.selection.value.id === id
  ) {
    const next = folders.orderedBuildIds.value[0];
    if (next) selection.selectBuild(next);
    else selection.clearSelection();
  }
  return placement;
}

/** Takes a build back out of the trash to `placement`. False when nothing is left to restore. */
function restoreBuild(id: string, placement: RowPlacement): boolean {
  const item = trash.takeById("build", id);
  if (!item) return false;
  syncStored(item);
  addBuild(item, placement);
  return true;
}

/** The nav step primitives. A trashed row is gone, so the row to focus after trashing is
 *  whatever build the selection landed on. */
function trashStep(id: string): NavStepOutcome {
  if (!trashBuild(id)) return false;
  const sel = selection.selection.value;
  return { focusId: sel?.kind === "build" ? sel.id : null };
}

function restoreStep(id: string, placement: RowPlacement): NavStepOutcome {
  if (!restoreBuild(id, placement)) return false;
  selection.selectBuild(id);
  return { focusId: id };
}

/** Records a build that `addBuild` just put in the pool: undoing sends it to the trash, the
 *  same way a delete does, so nothing the user typed into it is lost. */
function recordAdded(label: string, id: string) {
  const placement = folders.placementOf(id)!;
  navHistory.record({
    label,
    undo: () => trashStep(id),
    redo: () => restoreStep(id, placement),
  });
}

export function createBuild(folderId: string | null = null) {
  const b = storage.defaultBuild(
    `Build ${_builds.value.size + 1}`,
    engineDb.value,
  );
  addBuild(b, { folderId, index: Number.MAX_SAFE_INTEGER });
  selection.selectBuild(b.id);
  showNotice(`Created “${b.name}”`);
  recordAdded(`create build "${b.name}"`, b.id);
}

/** The landing screen's "New build": the first build, not a step to undo or announce. */
export function startBuild() {
  const b = storage.defaultBuild("Build 1", engineDb.value);
  addBuild(b, { folderId: null, index: Number.MAX_SAFE_INTEGER });
  selection.selectBuild(b.id);
}

export function duplicateBuild() {
  const source = build.value;
  if (!source) return;
  const copy = storage.duplicate(source);
  addBuild(copy, folders.placementAfter(source.id));
  selection.selectBuild(copy.id);
  showNotice(`Duplicated as “${copy.name}”`);
  recordAdded(`duplicate build "${source.name}"`, copy.id);
}

export function deleteBuild(id: string) {
  const name = _builds.value.get(id)?.name;
  const placement = trashBuild(id);
  if (!placement) return;
  showNotice(`Deleted "${name}"`);
  navHistory.record({
    label: `delete build "${name}"`,
    undo: () => restoreStep(id, placement),
    redo: () => trashStep(id),
  });
}

/** Deletes a folder, its subfolders and every build inside as one step: the builds go to
 *  the trash and the folder records go with them. Undo recreates the folders and puts back
 *  whichever of the builds the trash still holds, each where it was. */
export function deleteFolderWithBuilds(id: string) {
  const folder = folders.byId(id);
  if (!folder) return;
  const name = folder.name;
  const remove = () => {
    const placements = folders.buildsWithin(id).map((buildId) => ({
      buildId,
      placement: folders.placementOf(buildId)!,
    }));
    for (const { buildId } of placements) trashBuild(buildId);
    return { tree: folders.removeFolderTree(id)!, placements };
  };
  let removed = remove();
  showNotice(`Deleted folder “${name}” and its builds`);
  navHistory.record({
    label: `delete folder "${name}"`,
    undo: () => {
      folders.addFolderTree(removed.tree);
      for (const { buildId, placement } of removed.placements)
        restoreBuild(buildId, placement);
      return { focusId: id };
    },
    redo: () => {
      if (!folders.byId(id)) return false;
      removed = remove();
      return { focusId: null };
    },
  });
}

/** Renames a build in place. Records nothing: `buildEditor.renameBuild` is the recorded
 *  operation, and this is what its undo and redo run. */
export function setName(id: string, name: string): NavStepOutcome {
  const b = _builds.value.get(id);
  if (!b) return false;
  b.name = name;
  markDirty(id);
  selection.selectBuild(id);
  return { focusId: id };
}

/** Raises the landing screen again if emptying the trash left the app with nothing at all:
 *  no builds, no layers, and nothing else to restore. Lives here rather than in trash.ts,
 *  which builds and layers both import. */
export function showLandingIfEmptied() {
  if (builds.value.length > 0) return;
  if (layers.layers.value.length > 0) return;
  if (trash.trashed.value.length > 0) return;
  landing.show();
}

export function revertToDownloaded(id: string) {
  const b = _builds.value.get(id);
  if (!b?.downloaded?.snapshot) return;
  history.snapshot("build", id, "revert", "Revert to downloaded", b);
  const restored = storage.revertToDownloaded(b) as Build;
  _builds.value.set(id, restored);
  markDirty(id);
  finishEdit(id, `Reverted “${b.name}” to the last downloaded copy`);
}

/** Undo on one build's own stack whether or not it is selected, which is what an undo notice
 *  needs. `history.undo` selects the build, so the restore lands where the user is looking. */
export function undoFor(id: string) {
  const b = _builds.value.get(id);
  if (!b) return;
  const json = history.undo("build", id, b);
  if (json != null) restoreSnapshot(json);
}

/** `buildEditor.ts`'s `setChoice` for a build that need not be the active one -- used by the
 *  game-import report's "map to an item" action, which can patch a build the user isn't
 *  currently looking at (`importBuilds` only selects the last of several imported builds).
 *  No-ops if the build was since deleted (`deleteBuild` removes it from `_builds` immediately,
 *  not a soft delete). */
export function setChoiceFor(
  id: string,
  slotId: string,
  itemId: string,
  label: string,
) {
  const b = _builds.value.get(id);
  if (!b) return;
  history.snapshot("build", id, `choice:${slotId}`, label, b);
  applyChoice(engineDb.value, b, slotId, itemId);
  markDirty(id);
  finishEdit(id);
}

export function importBuilds(newBuilds: Build[], stale: boolean) {
  const unpacked: UnpackedCatalog[] = [];
  for (const b of newBuilds) {
    const result = unpackCatalog(b);
    syncStored(b);
    if (result) unpacked.push(result);
    _builds.value.set(b.id, b);
    folders.appendBuild(b.id);
    markDirty(b.id);
  }
  if (newBuilds.length) {
    selection.selectBuild(newBuilds[newBuilds.length - 1].id);
  }
  const parts: string[] = [];
  if (newBuilds.length === 1) {
    parts.push(`Imported "${newBuilds[0].name}"`);
  } else {
    parts.push(`Imported ${newBuilds.length} builds`);
  }
  if (stale)
    parts.push(
      "made against an older item catalog; some items may no longer resolve",
    );
  // One notice per import, not per build.
  const landed = unpackNotice(unpacked);
  if (landed) parts.push(landed);
  showNotice(parts.join(". "));
}

/** Writes one imported build into the pool. `replacing` takes over the row (and folder) of the
 *  build whose id it carries, which goes to the trash; anything else is appended.
 *  `importFile.ts` decides which of the two an entry is. Returns where the build's embedded
 *  catalog landed, for the caller's own notice. */
export function upsertImported(
  build: Build,
  replacing: boolean,
): UnpackedCatalog | null {
  const unpacked = unpackCatalog(build);
  syncStored(build);
  const existing = _builds.value.get(build.id);
  if (replacing && existing)
    trash._add("build", existing, folders.parentOf(build.id)?.id);
  else if (!existing) folders.appendBuild(build.id);
  _builds.value.set(build.id, build);
  markDirty(build.id);
  return unpacked;
}

/** The trash UI's Restore: puts a trashed build back at the bottom of the folder it was
 *  deleted from, or of the top level when that folder is gone, and selects it. When a live
 *  build holds its id (an import replaced it), the restored copy gets a fresh one, so both
 *  stay. Records nothing on the nav stack. */
export function restoreFromTrash(entry: TrashEntry) {
  if (entry.kind !== "build") return;
  const item = toRaw(trash.restore(entry) as Build | null);
  if (!item) return;
  const b = _builds.value.has(item.id)
    ? { ...item, id: storage.newId() }
    : item;
  const unpacked = unpackCatalog(b);
  const landed = unpacked && unpackNotice([unpacked]);
  syncStored(b);
  addBuild(b, {
    folderId: entry.folderId ?? null,
    index: Number.MAX_SAFE_INTEGER,
  });
  selection.selectBuild(b.id);
  showNotice([`Restored “${b.name}”`, landed].filter(Boolean).join(". "));
}

/** Selects an imported build, once the whole file has been written. */
export function selectImported(id: string) {
  if (_builds.value.has(id)) selection.selectBuild(id);
}

export function downloadBuild(id: string) {
  const b = _builds.value.get(id);
  if (!b) return;
  const json = storage.toBuildJson(b, engineDb.value);
  downloadJson(`${b.name.replace(/[^\w.-]+/g, "-") || "build"}.json`, json);
}

// --- bootstrap --------------------------------------------------------------------------

export function _init(buildsMap: Map<string, Build>, order: string[]) {
  _builds.value = buildsMap;
  buildOrder.value = order;
}

export function _setLoading(value: boolean) {
  _loading.value = value;
}

/** Lifts the embedded catalog off every hydrated build that still carries one, into the same
 *  layer an import would produce. Stored builds predating that unpacking keep resolving the
 *  way they did, with their custom entries now on show. Runs after `_setLoading(false)`, so
 *  the stripped build is written back and the migration happens once. */
export function _unpackStoredCatalogs() {
  for (const b of _builds.value.values()) {
    if (!b.catalog) continue;
    unpackCatalog(b);
    markDirty(b.id);
  }
}

// --- persistence (incremental - only dirty ids are written) -----------------------------

const _dirtyIds = new Set<string>();

// Starts every write before its first await, so a flush on page hide queues them all.
async function flushSave() {
  const ids = [..._dirtyIds];
  _dirtyIds.clear();
  await Promise.all(
    ids.map(async (id) => {
      const b = _builds.value.get(id);
      if (!b) return;
      try {
        await storage.putBuild(b);
      } catch {
        flagStorageFailed(
          "Could not save to storage; export your build to keep it.",
        );
      }
    }),
  );
}

const flushSaveDebounced = useDebounceFn(flushSave, SAVE_DEBOUNCE_MS);
// A write still waiting on the debounce would be lost if the page goes away first.
onPageHide(() => void flushSave());

function markDirty(id: string) {
  if (_loading.value) return;
  _dirtyIds.add(id);
  flushSaveDebounced();
}

function clearDirty(id: string) {
  _dirtyIds.delete(id);
}

// Deep-watch the active build so buildEditor.ts content edits (which mutate build.value in
// place) trigger persistence of just that build's record. Only edits: a swap to a different
// build is already stored, and the mutations that mint builds mark their own dirt.
watch(
  () => build.value,
  (b, prev) => {
    if (b && b.id === prev?.id && !_loading.value) markDirty(b.id);
  },
  { deep: true },
);
