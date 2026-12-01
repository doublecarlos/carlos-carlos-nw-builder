<script setup lang="ts">
// Left sidebar: builds (optionally grouped into folders), customization layers, and recently
// deleted. Owns shared state (menus, rename, confirm) and delegates list rendering to
// NavBuilds / NavLayers / NavTrash.
import { nextTick, ref, useTemplateRef, watch } from "vue";
import { useEventListener } from "@vueuse/core";
import {
  Copy,
  Download,
  Folder,
  FolderInput,
  FolderOutput,
  FolderPlus,
  Pencil,
  Plus,
  RotateCcw,
  Trash,
} from "@lucide/vue";
import NavBuilds from "./NavBuilds.vue";
import NavLayers from "./NavLayers.vue";
import NavTrash from "./NavTrash.vue";
import * as builds from "../stores/builds";
import * as folders from "../stores/folders";
import * as layers from "../stores/layers";
import * as navHistory from "../stores/navHistory";
import * as maintainer from "../stores/maintainer";
import * as selection from "../stores/selection";
import * as buildEditor from "../stores/buildEditor";
import * as trash from "../stores/trash";
import * as confirm from "../stores/confirm";
import { coarsePointer } from "../stores/viewport";
import type { NavMenuItem } from "../lib/nav-menu";
import type { TrashEntry } from "../types";

const root = useTemplateRef("root");
const openMenu = ref<{ type: string; id: string } | null>(null);
const menuOrigin = ref<{ anchor: DOMRect; trigger: HTMLElement } | null>(null);
const renaming = ref<{ type: string; id: string } | null>(null);
const renameText = ref("");

const buildFilter = ref("");
const layerFilter = ref("");
const trashExpanded = ref(false);

// --- time-ago helper ------------------------------------------------------------------

function timeAgo(ms: number): string {
  const seconds = Math.floor((Date.now() - ms) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  const days = Math.floor(seconds / 86400);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

// --- nav row kinds --------------------------------------------------------------------

/** Builds and folders share one row id space in the Builds section, so every handler that
 *  NavBuilds routes through (menu, rename, delete, move) asks which kind it is dealing with
 *  rather than taking a second set of props/emits for folders. */
function rowType(id: string): "build" | "folder" {
  return folders.byId(id) ? "folder" : "build";
}

// --- menus ---------------------------------------------------------------------------

function isMenuOpen(type: string, id: string) {
  return openMenu.value?.type === type && openMenu.value?.id === id;
}

function openMenuFor(type: string, id: string, event: MouseEvent) {
  if (isMenuOpen(type, id)) {
    openMenu.value = null;
    menuOrigin.value = null;
    return;
  }
  const trigger = event.currentTarget as HTMLElement;
  const anchor = trigger.closest(".nav-row")!.getBoundingClientRect();
  menuOrigin.value = { anchor, trigger };
  openMenu.value = { type, id };
}

function closeMenu() {
  openMenu.value = null;
  menuOrigin.value = null;
}

// --- rename ---------------------------------------------------------------------------

function startRename(type: string, id: string, name: string) {
  closeMenu();
  renaming.value = { type, id };
  renameText.value = name;
}

function commitRename() {
  if (!renaming.value) return;
  const { type, id } = renaming.value;
  const name = renameText.value.trim();
  renaming.value = null;
  if (name) {
    if (type === "build") {
      selection.selectBuild(id);
      buildEditor.renameBuild(name);
    } else if (type === "folder") {
      folders.renameFolder(id, name);
    } else {
      layers.renameLayer(id, name);
    }
  }
  // The rename <input> unmounts as soon as `renaming` clears, taking focus with it --
  // land back on the row's own button so keyboard nav (arrows, F2, Delete) can continue.
  focusRow(id);
}

function cancelRename() {
  const cancelled = renaming.value;
  renaming.value = null;
  if (cancelled) focusRow(cancelled.id);
}

// --- confirmation dialogs -------------------------------------------------------------
// Only the deletes confirm; reset and the reverts are undoable and post an undo notice instead.
// `skip` is the Shift key from the originating event, threaded down by the Nav* components.

const TRASH_NOTE = "Restorable from Recently deleted for 7 days.";

function buildName(id: string) {
  return builds.builds.value.find((b) => b.id === id)?.name ?? "";
}

function layerName(id: string) {
  return layers.layers.value.find((l) => l.id === id)?.name ?? "";
}

async function confirmDeleteBuild(id: string, skip: boolean) {
  const { ok } = await confirm.askUnless(skip, {
    title: "Delete build",
    message: `Delete “${buildName(id)}”?`,
    confirmLabel: "Delete",
    danger: true,
    note: TRASH_NOTE,
  });
  if (ok) deleteBuildRow(id);
  return ok;
}

/** Unchecked leaves `folders.deleteFolder` to free the builds to the top level as it always
 *  does; the checkbox is the only path here that deletes builds, as one step with the folder. */
async function confirmDeleteFolder(id: string, skip: boolean) {
  const folder = folders.byId(id);
  if (!folder) return false;
  const count = folders.buildsWithin(id).length;
  const { ok, checked } = await confirm.askUnless(skip, {
    title: "Delete folder",
    message: `Delete folder “${folder.name}”?`,
    confirmLabel: "Delete",
    danger: true,
    note: count ? TRASH_NOTE : undefined,
    checkbox: count
      ? {
          label: `Also delete the ${count} build${count === 1 ? "" : "s"} inside`,
          checked: true,
        }
      : undefined,
  });
  if (!ok) return false;
  if (checked) builds.deleteFolderWithBuilds(id);
  else folders.deleteFolder(id);
  closeMenu();
  return true;
}

async function confirmDeleteLayer(id: string, skip: boolean) {
  const { ok } = await confirm.askUnless(skip, {
    title: "Delete layer",
    message: `Delete “${layerName(id)}”?`,
    confirmLabel: "Delete",
    danger: true,
    note: TRASH_NOTE,
  });
  if (ok) deleteLayerRow(id);
  return ok;
}

async function confirmPurge(entry: TrashEntry, skip: boolean) {
  const { ok } = await confirm.askUnless(skip, {
    title: "Delete permanently",
    message: `Permanently delete “${entry.item.name}”?`,
    confirmLabel: "Delete permanently",
    danger: true,
    note: "This cannot be undone.",
  });
  if (ok) purgeTrash(entry);
}

/** Delete/Backspace on a nav row, Shift+Delete going ahead without the dialog. */
async function onDeleteRequest(
  type: "build" | "folder" | "layer",
  id: string,
  skip: boolean,
) {
  const deleted =
    type === "build"
      ? await confirmDeleteBuild(id, skip)
      : type === "folder"
        ? await confirmDeleteFolder(id, skip)
        : await confirmDeleteLayer(id, skip);
  if (!deleted) {
    focusRow(id);
    return;
  }
  // The deleted row's button (and the keyboard focus on it) is gone -- refocus whatever the
  // store auto-selected next so the keyboard cursor isn't dropped. A deleted folder selects
  // nothing on its own: its builds either went too or only moved up to the top level.
  const next = selection.selection.value;
  if (type !== "folder" && next && next.kind === type) focusRow(next.id);
}

/** Focuses a nav row's own button by id, once Vue has applied whatever DOM change (reorder,
 *  rename exit, re-selection after delete) is in flight. Used everywhere a keyboard-driven
 *  action would otherwise drop focus to <body> and strand the keyboard cursor. */
async function focusRow(id: string) {
  await nextTick();
  root.value?.querySelector<HTMLElement>(`[data-nav-key="${id}"]`)?.focus();
}

// A nav undo/redo re-selects the row it touched; the store cannot reach the DOM, so it asks
// for the focus to follow and the sidebar answers here.
watch(navHistory.focusRequest, (request) => {
  if (request) focusRow(request.focusId);
});

// --- build actions --------------------------------------------------------------------

function duplicateCurrentBuild(id: string) {
  selection.selectBuild(id);
  builds.duplicateBuild();
  closeMenu();
}
function deleteBuildRow(id: string) {
  builds.deleteBuild(id);
  closeMenu();
}
function exportBuild(id: string) {
  builds.downloadBuild(id);
  closeMenu();
}
function resetBuild(id: string) {
  selection.selectBuild(id);
  buildEditor.resetAll();
  closeMenu();
}
/** The reorder shortcut on any Builds-section row: it moves inside whichever container the
 *  row is already in. */
function moveRow(id: string, delta: number) {
  folders.moveRow(id, delta);
  focusRow(id);
}
/** A drop, or a Move to pick: puts a build or folder at `toIndex` of `folderId` (the end when
 *  left out), or of the top level when null. */
function placeRow(id: string, folderId: string | null, toIndex?: number) {
  folders.placeRow(id, folderId, toIndex);
  closeMenu();
  focusRow(id);
}

// --- folder actions -------------------------------------------------------------------

function newBuildInFolder(id: string) {
  builds.createBuild(id);
  closeMenu();
}
function newFolderInFolder(id: string) {
  const created = folders.createFolder(undefined, false, id);
  closeMenu();
  focusRow(created);
}
function revertBuild(id: string) {
  builds.revertToDownloaded(id);
  closeMenu();
}

function isBuildRevertable(id: string): boolean {
  const b = builds.builds.value.find((bb) => bb.id === id);
  if (!b?.downloaded?.snapshot) return false;
  return !builds.isDownloaded(id);
}

// --- layer actions --------------------------------------------------------------------

function toggleLayerEnabled(id: string) {
  const layer = layers.layers.value.find((l) => l.id === id);
  if (layer) layers.setLayerEnabled(id, !layer.enabled);
}

async function moveLayerUp(id: string) {
  await layers.moveLayer(id, -1);
  focusRow(id);
}
async function moveLayerDown(id: string) {
  await layers.moveLayer(id, 1);
  focusRow(id);
}
async function reorderLayer(id: string, toIndex: number) {
  await layers.moveLayerTo(id, toIndex);
  focusRow(id);
}
function duplicateLayerRow(id: string) {
  layers.duplicateLayer(id);
  closeMenu();
}
function exportLayer(id: string) {
  layers.downloadLayer(id);
  closeMenu();
}
function deleteLayerRow(id: string) {
  layers.deleteLayer(id);
  closeMenu();
}
function revertLayer(id: string) {
  layers.revertToDownloaded(id);
  closeMenu();
}

function isLayerRevertable(id: string): boolean {
  const l = layers.layers.value.find((ll) => ll.id === id);
  if (!l?.downloaded?.snapshot) return false;
  return !layers.isDownloaded(id);
}

function layerIndex(id: string) {
  return layers.layers.value.findIndex((l) => l.id === id);
}

// --- trash actions --------------------------------------------------------------------

function restoreTrashEntry(entry: TrashEntry) {
  if (entry.kind === "build") builds.restoreFromTrash(entry);
  else layers.restoreFromTrash(entry);
  closeMenu();
}

function purgeTrash(entry: TrashEntry) {
  trash.purge(entry);
  // Purging the last thing the app held puts it back where a first visit starts.
  builds.showLandingIfEmptied();
  closeMenu();
}

// --- menu items computed --------------------------------------------------------------

/** One "Move to…" entry opening the folder tree, the keyboard-reachable counterpart to
 *  dragging a row. A folder is left out of its own list along with everything inside it, and
 *  a spot the row is already in, or that would nest past the depth limit, is shown disabled
 *  so the tree keeps its shape. Absent when there is nowhere else to go. */
function moveToItems(id: string): NavMenuItem[] {
  const current = folders.parentOf(id)?.id ?? null;
  const isFolder = rowType(id) === "folder";
  const targets: NavMenuItem[] = [
    {
      action: "move-to:",
      label: "Top level",
      icon: FolderOutput,
      disabled: current === null,
    },
    ...folders.folderTree.value
      .filter(({ folder }) => !isFolder || !folders.isWithin(folder.id, id))
      .map(({ folder, depth }) => ({
        action: `move-to:${folder.id}`,
        label: folder.name,
        icon: Folder,
        indent: depth - 1,
        disabled: folder.id === current || !folders.canPlace(id, folder.id),
      })),
  ];
  if (targets.every((target) => target.disabled)) return [];
  return [
    {
      action: "move-to",
      label: "Move to…",
      icon: FolderInput,
      submenu: { title: "Move to", items: targets },
    },
  ];
}

/** The F2 hint only means something with a keyboard to hand. */
const renameItem = () => ({
  action: "rename",
  label: coarsePointer.value ? "Rename" : "Rename (F2)",
  icon: Pencil,
});

const buildMenuItems = (id: string) => [
  renameItem(),
  { action: "duplicate", label: "Duplicate", icon: Copy },
  { action: "download", label: "Download…", icon: Download },
  ...moveToItems(id),
  {
    action: "revert",
    label: "Revert to last downloaded",
    disabled: !isBuildRevertable(id),
    icon: RotateCcw,
  },
  { action: "reset", label: "Reset", icon: RotateCcw },
  { action: "delete", label: "Delete…", danger: true, icon: Trash },
];

const folderMenuItems = (id: string) => [
  renameItem(),
  { action: "new-build", label: "New build here", icon: Plus },
  ...(folders.canNestIn(id)
    ? [{ action: "new-folder", label: "New folder here", icon: FolderPlus }]
    : []),
  ...moveToItems(id),
  { action: "delete", label: "Delete folder…", danger: true, icon: Trash },
];

/** The Builds section renders one menu for whichever row is open, build or folder. */
function navMenuItems() {
  const open = openMenu.value;
  if (open?.type === "folder") return folderMenuItems(open.id);
  if (open?.type === "build") return buildMenuItems(open.id);
  return [];
}

/** The data files only exist in maintainer mode, so the toggle shows only there. */
function dataFilesItem(id: string): NavMenuItem[] {
  if (!maintainer.enabled.value) return [];
  const layer = layers.layers.value.find((l) => l.id === id);
  return [
    {
      action: "toggle-data-files",
      label: "Keep out of data files",
      checked: layer?.excludeFromDataFiles === true,
    },
  ];
}

const layerMenuItems = (id: string): NavMenuItem[] => [
  renameItem(),
  { action: "duplicate", label: "Duplicate", icon: Copy },
  { action: "download", label: "Download…", icon: Download },
  ...dataFilesItem(id),
  {
    action: "revert",
    label: "Revert to last downloaded",
    disabled: !isLayerRevertable(id),
    icon: RotateCcw,
  },
  { action: "delete", label: "Delete…", danger: true, icon: Trash },
];

const trashMenuItems = () => [
  { action: "restore", label: "Restore", icon: RotateCcw },
  {
    action: "purge",
    label: "Delete permanently…",
    danger: true,
    icon: Trash,
  },
];

// --- menu action dispatchers ----------------------------------------------------------

/** One dispatcher for both row kinds in the Builds section - see `rowType`. */
function onNavMenuAction(action: string, id: string, skip: boolean) {
  if (rowType(id) === "folder") onFolderMenuAction(action, id, skip);
  else onBuildMenuAction(action, id, skip);
}

/** NavContextMenu closes itself before a command reaches these, so a modal never opens in
 *  front of a menu still on the row. */
function onFolderMenuAction(action: string, id: string, skip: boolean) {
  if (action.startsWith("move-to:")) {
    placeRow(id, action.slice("move-to:".length) || null);
    return;
  }
  switch (action) {
    case "rename":
      startRename("folder", id, folders.byId(id)?.name ?? "");
      break;
    case "new-build":
      newBuildInFolder(id);
      break;
    case "new-folder":
      newFolderInFolder(id);
      break;
    case "delete":
      confirmDeleteFolder(id, skip);
      break;
  }
}

function onBuildMenuAction(action: string, id: string, skip: boolean) {
  if (action.startsWith("move-to:")) {
    placeRow(id, action.slice("move-to:".length) || null);
    return;
  }
  switch (action) {
    case "rename":
      startRename("build", id, buildName(id));
      break;
    case "duplicate":
      duplicateCurrentBuild(id);
      break;
    case "download":
      exportBuild(id);
      break;
    case "revert":
      revertBuild(id);
      break;
    case "reset":
      resetBuild(id);
      break;
    case "delete":
      confirmDeleteBuild(id, skip);
      break;
  }
}

function toggleDataFiles(id: string) {
  const layer = layers.layers.value.find((l) => l.id === id);
  if (layer) layers.setExcludedFromDataFiles(id, !layer.excludeFromDataFiles);
}

function onLayerMenuAction(action: string, id: string, skip: boolean) {
  switch (action) {
    case "toggle-data-files":
      toggleDataFiles(id);
      break;
    case "rename":
      startRename("layer", id, layerName(id));
      break;
    case "duplicate":
      duplicateLayerRow(id);
      break;
    case "download":
      exportLayer(id);
      break;
    case "revert":
      revertLayer(id);
      break;
    case "delete":
      confirmDeleteLayer(id, skip);
      break;
  }
}

function onTrashMenuAction(action: string, key: string, skip: boolean) {
  const entry = trash.trashed.value.find(
    (t) => `${t.kind}_${t.item.id}` === key,
  );
  if (!entry) return;
  if (action === "restore") restoreTrashEntry(entry);
  else if (action === "purge") confirmPurge(entry, skip);
}

// --- document event handlers for closing menus ----------------------------------------

function onScrollCapture() {
  closeMenu();
}

useEventListener(document, "scroll", onScrollCapture, {
  capture: true,
  passive: true,
});
</script>

<template>
  <nav
    ref="root"
    class="flex flex-col gap-0.5 bg-surface p-2"
    data-testid="library"
    data-undo-scope="nav"
  >
    <NavBuilds
      :entries="builds.navEntries.value"
      :selected-id="
        selection.highlighted.value?.kind === 'build'
          ? selection.highlighted.value.id
          : null
      "
      :filter="buildFilter"
      :renaming-id="
        renaming?.type === 'build' || renaming?.type === 'folder'
          ? renaming.id
          : null
      "
      :rename-text="renameText"
      :menu-open-id="
        openMenu?.type === 'build' || openMenu?.type === 'folder'
          ? openMenu.id
          : null
      "
      :menu-items="navMenuItems()"
      :menu-origin="menuOrigin"
      :can-place="folders.canPlace"
      @update:filter="(v) => (buildFilter = v)"
      @select="(id) => selection.pickBuild(id)"
      @rename-start="
        (id, name) => {
          renaming = { type: rowType(id), id };
          renameText = name;
        }
      "
      @rename-commit="commitRename"
      @rename-cancel="cancelRename"
      @menu-open="(id, ev) => openMenuFor(rowType(id), id, ev)"
      @menu-action="(a, id, skip) => onNavMenuAction(a, id, skip)"
      @menu-close="closeMenu"
      @move-up="(id) => moveRow(id, -1)"
      @move-down="(id) => moveRow(id, 1)"
      @place="(id, folderId, toIndex) => placeRow(id, folderId, toIndex)"
      @move-into="(id, folderId) => placeRow(id, folderId)"
      @folder-toggle="(id) => folders.toggleCollapsed(id)"
      @delete-request="(id, skip) => onDeleteRequest(rowType(id), id, skip)"
      @create="builds.createBuild()"
      @create-folder="folders.createFolder()"
    />

    <NavLayers
      :layers="layers.layers.value"
      :selected-id="
        selection.highlighted.value?.kind === 'layer'
          ? selection.highlighted.value.id
          : null
      "
      :filter="layerFilter"
      :renaming-id="renaming?.type === 'layer' ? renaming.id : null"
      :rename-text="renameText"
      :menu-open-id="openMenu?.type === 'layer' ? openMenu.id : null"
      :menu-items="
        openMenu?.type === 'layer' ? layerMenuItems(openMenu.id) : []
      "
      :menu-origin="menuOrigin"
      :can-move-up="(id) => layerIndex(id) !== 0"
      :can-move-down="(id) => layerIndex(id) !== layers.layers.value.length - 1"
      :kept-out-of-data-files="layers.keptOutOfDataFiles"
      @update:filter="(v) => (layerFilter = v)"
      @select="(id) => selection.pickLayer(id)"
      @toggle-enabled="(id) => toggleLayerEnabled(id)"
      @rename-start="
        (id, name) => {
          renaming = { type: 'layer', id };
          renameText = name;
        }
      "
      @rename-commit="commitRename"
      @rename-cancel="cancelRename"
      @menu-open="(id, ev) => openMenuFor('layer', id, ev)"
      @menu-action="(a, id, skip) => onLayerMenuAction(a, id, skip)"
      @menu-close="closeMenu"
      @move-up="(id) => moveLayerUp(id)"
      @move-down="(id) => moveLayerDown(id)"
      @reorder="(id, toIndex) => reorderLayer(id, toIndex)"
      @delete-request="(id, skip) => onDeleteRequest('layer', id, skip)"
      @create="layers.createLayer()"
    />

    <NavTrash
      :entries="trash.trashed.value"
      :expanded="trashExpanded"
      :menu-open-id="openMenu?.type === 'trash' ? openMenu.id : null"
      :menu-items="openMenu?.type === 'trash' ? trashMenuItems() : []"
      :menu-origin="menuOrigin"
      :time-ago="timeAgo"
      @toggle-expand="trashExpanded = !trashExpanded"
      @restore="(entry) => restoreTrashEntry(entry)"
      @menu-open="(id, ev) => openMenuFor('trash', id, ev)"
      @menu-action="(a, id, skip) => onTrashMenuAction(a, id, skip)"
      @menu-close="closeMenu"
    />
  </nav>
</template>
