// Layers: named catalog overlays that can be toggled on/off independently. The engine folds
// every enabled layer's overlay on top of the base catalog. The list reads highest-priority
// first: the topmost layer wins.
//
// Creating, duplicating, deleting, moving, renaming and enabling layers each record one step
// on the nav undo stack (`navHistory.ts`); overlay edits stay on the layer's own content
// stack. A layer leaving the pool always goes through the trash, so undoing a create and
// undoing a delete are the same two primitives run in opposite directions: `trashLayer` and
// `restoreLayer`. Neither records anything.
import { computed, ref, toRaw } from "vue";
import { useDebounceFn } from "@vueuse/core";
import { onPageHide } from "../lib/page-lifecycle";
import { downloadJson } from "../lib/download";
import { reorderIndex, stepGap } from "../composables/useDragAndDrop";
import * as storage from "../storage/storage";
import * as history from "./history";
import * as navHistory from "./navHistory";
import type { NavStepOutcome } from "./navHistory";
import * as trash from "./trash";
import * as pendingEdits from "./pendingEdits";
import * as selection from "./selection";
import * as maintainer from "./maintainer";
import { layerOrder, persistMeta } from "./meta";
import { flagStorageFailed, showNotice, showUndoNotice } from "./notice";
import * as catalog from "../data/catalog";
import { deepEqual } from "../lib/deep-equal";
import * as layerTransfer from "../lib/layer-transfer";
import type {
  Layer,
  CatalogGroup,
  CatalogOverlay,
  SectionPreset,
  TrashEntry,
} from "../types";

const SAVE_DEBOUNCE_MS = 250;

const _layers = ref<Map<string, Layer>>(new Map());
trash.setLiveCheck("layer", (id) => _layers.value.has(id));

export const layers = computed(() =>
  layerOrder.value.map((id) => _layers.value.get(id)!).filter(Boolean),
);

/** Enabled layers in fold order, for the engine to fold over the base catalog. Reversed
 * against the displayed order: folding last is what wins, and the top layer has priority. */
export const enabledOverlays = computed(() =>
  layers.value
    .filter((l) => l.enabled)
    .map((l) => l.overlay)
    .reverse(),
);

/** Whether a layer stays out of the composed data files. Only maintainer mode has data
 *  files, so outside it the flag is inert. */
export function keptOutOfDataFiles(layer: Layer): boolean {
  return maintainer.enabled.value && layer.excludeFromDataFiles === true;
}

/** `enabledOverlays` without the layers kept out of the data files: what the maintainer
 *  export composes. */
export const dataFileOverlays = computed(() =>
  layers.value
    .filter((l) => l.enabled && !keptOutOfDataFiles(l))
    .map((l) => l.overlay)
    .reverse(),
);

/** The layer anything new is written to, or null when one would have to be created: the
 * topmost enabled one, so the edit written there is visible and not shadowed by another layer.
 * A layer kept out of the data files is passed over while another enabled one exists, so
 * catalog additions land where the export will pick them up.
 * Side-effect free, so the UI can name it before the edit commits to creating one. */
export const targetLayer = computed<Layer | null>(
  () =>
    layers.value.find((layer) => layer.enabled && !keptOutOfDataFiles(layer)) ??
    layers.value.find((layer) => layer.enabled) ??
    null,
);

/** `targetLayer`, guaranteed to exist: creates a "Layer 1" when there is nothing to target. */
export function ensureTargetLayer(): Layer {
  return targetLayer.value ?? createLayer();
}

/** The topmost enabled layer whose overlay already defines `id` in `group`: the one the
 * composed catalog took it from, and so the only one an edit can land in and still be visible.
 * Null for a shipped entry no enabled layer has touched yet. */
function ownerLayer(group: CatalogGroup, id: string): Layer | null {
  return (
    layers.value.find((layer) => layer.enabled && layer.overlay[group]?.[id]) ??
    null
  );
}

/** The layer an edit of an existing entry goes to: its owner, else `targetLayer`. */
export function editLayerFor(group: CatalogGroup, id: string): Layer | null {
  return ownerLayer(group, id) ?? targetLayer.value;
}

/** `editLayerFor`, guaranteed to exist the way `ensureTargetLayer` is. */
export function ensureEditLayer(group: CatalogGroup, id: string): Layer {
  return ownerLayer(group, id) ?? ensureTargetLayer();
}

/** Every id any layer's overlay names in `group`, enabled or not, since disabled layers are
 *  missing from the composed catalog. The caller adds the composed ids. */
export function allocatableIds(group: CatalogGroup): string[] {
  const ids: string[] = [];
  for (const layer of _layers.value.values())
    ids.push(...Object.keys(layer.overlay[group] ?? {}));
  return ids;
}

// --- mutations --------------------------------------------------------------------------

/** Puts a layer into the pool at `index` in the fold order. */
function addLayer(layer: Layer, index: number) {
  _layers.value.set(layer.id, layer);
  layerOrder.value.splice(
    Math.max(0, Math.min(layerOrder.value.length, index)),
    0,
    layer.id,
  );
  markDirty(layer.id);
  persistMeta();
}

/** Moves a layer to the trash. Returns the index it had in the fold order, or null when there
 *  is no such layer. Selection moves on to the bottom layer when the trashed one was selected. */
function trashLayer(id: string): number | null {
  const layer = _layers.value.get(id);
  const index = layerOrder.value.indexOf(id);
  if (!layer || index === -1) return null;

  clearDirty(id);
  _layers.value.delete(id);
  layerOrder.value = layerOrder.value.filter((oid) => oid !== id);
  persistMeta();
  storage.deleteLayerRecord(id).catch(() => {});

  trash._add("layer", layer);

  if (
    selection.selection.value?.kind === "layer" &&
    selection.selection.value.id === id
  ) {
    const next = layerOrder.value[layerOrder.value.length - 1];
    if (next) selection.selectLayer(next);
  }
  return index;
}

/** Takes a layer back out of the trash to `index`. False when nothing is left to restore. */
function restoreLayer(id: string, index: number): boolean {
  const item = trash.takeById("layer", id);
  if (!item) return false;
  addLayer(item, index);
  return true;
}

/** The nav step primitives. A trashed row is gone, so the row to focus after trashing is
 *  whatever layer the selection landed on. */
function trashStep(id: string): NavStepOutcome {
  if (trashLayer(id) === null) return false;
  const sel = selection.selection.value;
  return { focusId: sel?.kind === "layer" ? sel.id : null };
}

function restoreStep(id: string, index: number): NavStepOutcome {
  if (!restoreLayer(id, index)) return false;
  selection.selectLayer(id);
  return { focusId: id };
}

/** Records a layer that `addLayer` just put in the pool: undoing sends it to the trash, the
 *  same way a delete does, so nothing edited into it is lost. */
function recordAdded(label: string, id: string) {
  const index = layerOrder.value.indexOf(id);
  navHistory.record({
    label,
    undo: () => trashStep(id),
    redo: () => restoreStep(id, index),
  });
}

/** Applies one layer field and lands the selection on the layer, for rename and enable. */
function setField<K extends "name" | "enabled">(
  id: string,
  key: K,
  value: Layer[K],
): NavStepOutcome {
  const layer = _layers.value.get(id);
  if (!layer) return false;
  layer[key] = value;
  markDirty(id);
  selection.selectLayer(id);
  return { focusId: id };
}

export function createLayer(name?: string): Layer {
  const n = _layers.value.size + 1;
  const layer = storage.defaultLayer(name ?? `Layer ${n}`);
  addLayer(layer, layerOrder.value.length);
  selection.selectLayer(layer.id);
  showNotice(`Created “${layer.name}”`);
  recordAdded(`create layer "${layer.name}"`, layer.id);
  return layer;
}

export function renameLayer(id: string, name: string) {
  const layer = _layers.value.get(id);
  if (!layer || layer.name === name) return;
  const previous = layer.name;
  layer.name = name;
  markDirty(id);
  navHistory.record({
    label: `rename layer → "${name}"`,
    undo: () => setField(id, "name", previous),
    redo: () => setField(id, "name", name),
  });
}

export function duplicateLayer(id: string) {
  const source = _layers.value.get(id);
  if (!source) return;
  const copy = storage.normalizeLayer({
    ...source,
    id: storage.newId("l"),
    name: `${source.name} copy`,
  });
  addLayer(copy, layerOrder.value.length);
  selection.selectLayer(copy.id);
  showNotice(`Duplicated as “${copy.name}”`);
  recordAdded(`duplicate layer "${source.name}"`, copy.id);
}

export function deleteLayer(id: string) {
  const name = _layers.value.get(id)?.name;
  const index = trashLayer(id);
  if (index === null) return;
  showNotice(`Deleted "${name}"`);
  navHistory.record({
    label: `delete layer "${name}"`,
    undo: () => restoreStep(id, index),
    redo: () => trashStep(id),
  });
}

export function setLayerEnabled(id: string, on: boolean) {
  const layer = _layers.value.get(id);
  if (!layer || layer.enabled === on) return;
  layer.enabled = on;
  markDirty(id);
  navHistory.record({
    label: `${on ? "enable" : "disable"} layer "${layer.name}"`,
    undo: () => setField(id, "enabled", !on),
    redo: () => setField(id, "enabled", on),
  });
}

/** Writes the data-file flag, stored only when set so a cleared layer matches its download. */
function writeExcluded(layer: Layer, on: boolean) {
  if (on) layer.excludeFromDataFiles = true;
  else delete layer.excludeFromDataFiles;
  markDirty(layer.id);
}

/** The undo/redo step for the flag, landing the selection on the layer like `setField`. */
function applyExcluded(id: string, on: boolean): NavStepOutcome {
  const layer = _layers.value.get(id);
  if (!layer) return false;
  writeExcluded(layer, on);
  selection.selectLayer(id);
  return { focusId: id };
}

export function setExcludedFromDataFiles(id: string, on: boolean) {
  const layer = _layers.value.get(id);
  if (!layer || (layer.excludeFromDataFiles === true) === on) return;
  writeExcluded(layer, on);
  navHistory.record({
    label: `${on ? "keep" : "include"} layer "${layer.name}" ${on ? "out of" : "in"} data files`,
    undo: () => applyExcluded(id, !on),
    redo: () => applyExcluded(id, on),
  });
}

/** Puts a layer at an absolute index in the fold order. */
function setLayerIndex(id: string, index: number): NavStepOutcome {
  const from = layerOrder.value.indexOf(id);
  if (from === -1) return false;
  layerOrder.value.splice(from, 1);
  layerOrder.value.splice(
    Math.max(0, Math.min(layerOrder.value.length, index)),
    0,
    id,
  );
  persistMeta();
  selection.selectLayer(id);
  return { focusId: id };
}

/** See builds.ts's `moveBuildTo` -- same "index relative to the list before removal" contract. */
export async function moveLayerTo(id: string, toIndex: number) {
  const idx = layerOrder.value.indexOf(id);
  if (idx === -1) return;
  const clamped = Math.max(0, Math.min(layerOrder.value.length, toIndex));
  const insertAt = reorderIndex(idx, clamped);
  if (insertAt === idx) return;
  layerOrder.value.splice(idx, 1);
  layerOrder.value.splice(insertAt, 0, id);
  navHistory.record({
    label: "move layer",
    undo: () => setLayerIndex(id, idx),
    redo: () => setLayerIndex(id, insertAt),
  });
  await persistMeta();
}

export async function moveLayer(id: string, delta: number) {
  const idx = layerOrder.value.indexOf(id);
  if (idx === -1) return;
  await moveLayerTo(id, stepGap(idx, delta));
}

/** The single write path the layer editor uses - replaces the layer's overlay wholesale. */
export function updateOverlay(id: string, overlay: CatalogOverlay) {
  const layer = _layers.value.get(id);
  if (layer) {
    layer.overlay = overlay;
    markDirty(id);
  }
}

/** Puts an overlay undo/redo snapshot back. A persisted snapshot can predate a format change,
 *  so it is normalized like a stored layer's overlay. */
export function restoreOverlay(id: string, json: string) {
  updateOverlay(id, storage.normalizeLayerOverlay(JSON.parse(json)));
}

/**
 * Writes a section preset into the layer `ensureEditLayer` picks: the one that already defines
 * it, else the target layer for a shipped one, where it becomes an overlay edit over the shipped
 * entry, exactly what the layer editor's own preset form would produce. Returns the layer it
 * landed in, which the notice names: the write is invisible from the build editor otherwise.
 *
 * Snapshotted on that layer's undo stack, since that is the stack it belongs to -- the build
 * editor's own undo button drives the *build's*, so taking this back means selecting the layer
 * first. That asymmetry is why the control invoking this confirms before firing.
 */
export function updatePreset(preset: SectionPreset): Layer {
  const name = preset.label || preset.id;
  const selected = selection.selection.value;
  const layer = ensureEditLayer("sectionPresets", preset.id);
  // `ensureEditLayer` creates *and selects* a layer when there is none. Called from the
  // build editor, where being thrown into a brand-new layer is not what was asked for, so
  // whatever was selected goes back.
  if (selected && selection.selection.value?.id !== selected.id) {
    if (selected.kind === "build") selection.selectBuild(selected.id);
    else selection.selectLayer(selected.id);
  }

  history.snapshot(
    "layer",
    layer.id,
    null,
    `update preset "${name}"`,
    layer.overlay,
  );
  updateOverlay(
    layer.id,
    catalog.upsert(layer.overlay, "sectionPresets", preset.id, preset),
  );
  showUndoNotice(`Updated “${name}” in “${layer.name}”`, () =>
    undoFor(layer.id),
  );
  return layer;
}

/**
 * Moves `id`'s entry in `group` from one layer to another, or copies it with `keepSource`.
 * `what` names the entry in the undo labels and the notice, e.g. `item "Sword"`. Each layer
 * gets its own undo step; the notice's Undo takes back both. Returns whether anything moved.
 */
export function transferEntry(
  fromId: string,
  toId: string,
  group: CatalogGroup,
  id: string,
  { keepSource = false, what }: { keepSource?: boolean; what: string },
): boolean {
  const from = _layers.value.get(fromId);
  const to = _layers.value.get(toId);
  if (!from || !to || fromId === toId) return false;
  const result = layerTransfer.transferEntry(
    from.overlay,
    to.overlay,
    group,
    id,
    { keepSource },
  );
  if (!result) return false;
  if (!keepSource) {
    history.snapshot(
      "layer",
      fromId,
      null,
      `Move ${what} to “${to.name}”`,
      from.overlay,
    );
    updateOverlay(fromId, result.from);
  }
  history.snapshot(
    "layer",
    toId,
    null,
    `${keepSource ? "Copy" : "Move"} ${what} from “${from.name}”`,
    to.overlay,
  );
  updateOverlay(toId, result.to);
  showUndoNotice(
    `${keepSource ? "Copied" : "Moved"} ${what} to “${to.name}”`,
    () => {
      undoFor(toId);
      if (!keepSource) undoFor(fromId);
    },
  );
  return true;
}

/** Whether the layer matches its last downloaded snapshot, ignoring key order. */
export function isDownloaded(id: string): boolean {
  const layer = _layers.value.get(id);
  if (!layer?.downloaded?.snapshot) return false;
  return storage.sameContent<Layer>(layer, layer.downloaded.snapshot);
}

export function revertToDownloaded(id: string) {
  const layer = _layers.value.get(id);
  if (!layer?.downloaded?.snapshot) return;
  history.snapshot("layer", id, "revert", "Revert to downloaded", layer, true);
  const restored = storage.revertToDownloaded(layer) as Layer;
  _layers.value.set(id, restored);
  markDirty(id);
  showUndoNotice(`Reverted “${layer.name}” to the last downloaded copy`, () =>
    undoFor(id),
  );
}

/** One undo or redo step on a layer's own stack. A revert records the whole layer and every
 *  other edit only the overlay, so each step restores in the shape its entry recorded. */
function stepFor(id: string, direction: "undo" | "redo") {
  const layer = _layers.value.get(id);
  if (!layer) return;
  const whole = history.peek("layer", id, direction)?.whole === true;
  const step = direction === "undo" ? history.undo : history.redo;
  const json = step("layer", id, whole ? layer : layer.overlay);
  if (json == null) return;
  if (whole) {
    _layers.value.set(id, storage.normalizeLayer(JSON.parse(json)));
    markDirty(id);
  } else {
    restoreOverlay(id, json);
  }
}

export const undoFor = (id: string) => stepFor(id, "undo");
export const redoFor = (id: string) => stepFor(id, "redo");

export function downloadLayer(id: string) {
  const layer = _layers.value.get(id);
  if (!layer) return;
  const json = storage.toLayerJson(layer);
  downloadJson(`${layer.name.replace(/[^\w.-]+/g, "-") || "layer"}.json`, json);
}

export function importLayerText(text: string) {
  try {
    const { layer, catalogStale } = storage.parseLayerJson(text);
    addLayer(layer, layerOrder.value.length);
    selection.selectLayer(layer.id);
    const stale = catalogStale
      ? ". Made against an older item catalog; some items may no longer resolve"
      : "";
    showNotice(`Imported “${layer.name}”${stale}`);
  } catch (error: unknown) {
    showNotice(
      `That file could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Writes one imported layer into the pool. `replacing` takes over the fold position of the
 *  layer whose id it carries, which goes to the trash; anything else is appended at the
 *  bottom. `importFile.ts` decides which of the two an entry is. */
export function upsertImported(layer: Layer, replacing: boolean) {
  const existing = _layers.value.get(layer.id);
  if (replacing && existing) trash._add("layer", existing);
  else if (!existing) {
    layerOrder.value.push(layer.id);
    persistMeta();
  }
  _layers.value.set(layer.id, layer);
  markDirty(layer.id);
}

/** Selects an imported layer, once the whole file has been written. */
export function selectImported(id: string) {
  if (_layers.value.has(id)) selection.selectLayer(id);
}

/** The trash UI's Restore: puts a trashed layer back at the bottom and selects it. When a
 *  live layer holds its id (an import replaced it), the restored copy gets a fresh one, so
 *  both stay. Records nothing on the nav stack. */
export function restoreFromTrash(entry: TrashEntry) {
  if (entry.kind !== "layer") return;
  const item = toRaw(trash.restore(entry) as Layer | null);
  if (!item) return;
  const layer = _layers.value.has(item.id)
    ? { ...item, id: storage.newId("l") }
    : item;
  addLayer(layer, layerOrder.value.length);
  selection.selectLayer(layer.id);
  showNotice(`Restored “${layer.name}”`);
}

/**
 * Hosts an incoming build's embedded catalog (`buildCatalog.ts`) in a layer. A layer whose
 * overlay already matches takes it, left exactly where the user put it; otherwise a new
 * top-priority one is created, the position the embedded overlay folded at, so the build
 * resolves the way its author saw it.
 *
 * Matching on content is what keeps one sender's five builds, or the same file imported
 * twice, down to a single layer. Records nothing on the nav stack: this is part of an import,
 * not a step the user took.
 */
export function adoptOverlay(
  name: string,
  overlay: CatalogOverlay,
): { layer: Layer; reused: boolean } {
  const match = layers.value.find((layer) => deepEqual(layer.overlay, overlay));
  if (match) return { layer: match, reused: true };
  const layer: Layer = { ...storage.defaultLayer(name), overlay };
  addLayer(layer, 0);
  return { layer, reused: false };
}

// --- bootstrap --------------------------------------------------------------------------

export function _init(layersMap: Map<string, Layer>, order: string[]) {
  _layers.value = layersMap;
  layerOrder.value = order;
}

// --- persistence (incremental - only dirty ids are written) -----------------------------

const _dirtyIds = new Set<string>();
let _loading = true;

// Starts every write before its first await, so a flush on page hide queues them all.
async function flushSave() {
  const ids = [..._dirtyIds];
  _dirtyIds.clear();
  await Promise.all(
    ids.map(async (id) => {
      const layer = _layers.value.get(id);
      if (!layer) return;
      try {
        await storage.putLayer(layer);
      } catch {
        flagStorageFailed(
          "Could not save to storage; export your layers to keep them.",
        );
      }
    }),
  );
}

const flushSaveDebounced = useDebounceFn(flushSave, SAVE_DEBOUNCE_MS);
// A write still waiting on the debounce would be lost if the page goes away first. Open forms
// commit their pending edits first, since those land in this store.
onPageHide(() => {
  pendingEdits.flushAll();
  void flushSave();
});

function markDirty(id: string) {
  if (_loading) return;
  _dirtyIds.add(id);
  flushSaveDebounced();
}

function clearDirty(id: string) {
  _dirtyIds.delete(id);
}

/** Called by bootstrap once hydration finishes so persistence can start. */
export function _setLoading(value: boolean) {
  _loading = value;
}
