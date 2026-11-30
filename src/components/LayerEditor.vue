<script setup lang="ts">
// The layer editor: browse/add/edit/remove everything one layer can author (items, bonuses,
// filters, tags, sections, slots and presets), lint the composed catalog, and export the results.
//
// Takes the selected Layer as a prop and writes through `layers.updateOverlay`. When the
// layer is disabled, the editor shows a muted banner saying its changes are not applied.
//
// The editor never writes to disk, since this is a static client app. It edits the layer's
// overlay (see catalog.ts) and hands you the file contents to paste back.
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onMounted,
  onScopeDispose,
  onUnmounted,
  provide,
  reactive,
  ref,
  useTemplateRef,
  watch,
} from "vue";
import BaseModal from "./ui/BaseModal.vue";
import * as viewport from "../stores/viewport";
import * as confirm from "../stores/confirm";
import * as draftGuard from "../stores/draftGuard";
import ItemForm from "./game/ItemForm.vue";
import BonusForm from "./game/BonusForm.vue";
import FilterForm from "./game/FilterForm.vue";
import TagForm from "./game/TagForm.vue";
import PresetForm from "./game/PresetForm.vue";
import SectionForm from "./game/SectionForm.vue";
import SlotForm from "./game/SlotForm.vue";
import LayerExportModal from "./game/LayerExportModal.vue";
/** Async so the window and the tooltip parser it pulls in stay out of the main chunk
 *  alongside the OCR engine it loads. It only ever renders behind a `v-if`.
 *
 *  The template shows a placeholder modal until the chunk arrives, since otherwise the
 *  button appears to do nothing at all. */
const tooltipImportLoaded = ref(false);
const TooltipImportModal = defineAsyncComponent(() =>
  import("./game/TooltipImportModal.vue").then((mod) => {
    tooltipImportLoaded.value = true;
    return mod;
  }),
);
import LayerValidationDrawer from "./game/LayerValidationDrawer.vue";
import LayerEntryList from "./game/LayerEntryList.vue";
import LayerSlotOutline from "./game/LayerSlotOutline.vue";
import LayerActionsMenu from "./game/LayerActionsMenu.vue";
import HistoryButtons from "./ui/HistoryButtons.vue";
import IconButton from "./ui/IconButton.vue";
import RailGutter from "./ui/RailGutter.vue";
import BaseCheckbox from "./ui/BaseCheckbox.vue";
import BaseBadge from "./ui/BaseBadge.vue";
import TabStrip from "./ui/TabStrip.vue";
import {
  FORM_BAR_CONTEXT,
  FORM_BAR_ENTRY_ACTIONS,
} from "../lib/form-bar-context";
import TabButton from "./ui/TabButton.vue";
import TransferEntryDialog, {
  type TransferTarget,
} from "./game/TransferEntryDialog.vue";
import { hasEntry } from "../lib/layer-transfer";
import * as pendingEdits from "../stores/pendingEdits";
import * as selection from "../stores/selection";
import {
  ArrowRightLeft,
  Download,
  Redo2,
  RotateCcw,
  TriangleAlert,
  Undo2,
  Upload,
} from "@lucide/vue";
import * as catalog from "../data/catalog";
import * as catalogLint from "../data/catalog-lint";
import * as storage from "../storage/storage";
import { isRetired, slotLabel } from "../data/db";
import { showNotice } from "../stores/notice";
import { navigation } from "../lib/navigation";
import type { Route, RoutePatch } from "../lib/route-model";
import * as engine from "../stores/resolved";
import * as history from "../stores/history";
import * as layers from "../stores/layers";
import * as layerEditorUi from "../stores/layerEditorUi";
import * as rails from "../stores/rails";
import {
  keepsRow,
  unhide,
  type EntryListFilters,
  type FilterableRow,
} from "../lib/entry-list-filter";
import {
  defaultItemListFilter,
  type ItemListFilter,
} from "../lib/item-list-filter";
import { editorDb } from "../lib/editor-db";
import type { MakeSharedScope } from "../lib/bonus-draft";
import {
  makeSharedOverlay,
  takenSharedIds,
  shadowedEntries,
  type MakeSharedRequest,
} from "../lib/make-shared";
import { viewportKind } from "../lib/shell-layout";
import { layerEditorLayout, viewOf } from "../lib/layer-editor-layout";
import { useItemUndoRedo } from "../composables/useUndoRedo";
import { provideEditorDb } from "../composables/useEditorDb";
import { provideMakeShared } from "../composables/useMakeSharedContext";
import type {
  CatalogGroup,
  CatalogOverlay,
  Db,
  Item,
  Bonus,
  BonusOption,
  FilterDef,
  TagDef,
  SectionPreset,
  AuthoredSlot,
  SlotSection,
  LintFinding,
  Layer,
} from "../types";
import type {
  EditorRow,
  EditorRowKind,
  ItemRow,
  BonusRow,
  FilterRow,
  TagRow,
} from "./game/LayerEntryList.vue";
import {
  buildOutline,
  outlineFilterable,
  outlineRows,
  type OutlineKind,
  type OutlineMove,
  type OutlineRow,
} from "../lib/slot-outline";

const storedEntriesCollapsed = rails.collapsed("layerEntries");
const entriesWidth = rails.width("layerEntries");

// The two panes only sit side by side from `lg` up; below it they stack, and a pinned width
// would be a width on a full-bleed row. Matches the `lg:flex-row` on their container.
const sideBySide = viewport.isDesktop;

const props = defineProps<{ layer: Layer }>();

const overlay = computed(() => props.layer.overlay);
function setOverlay(newValue: CatalogOverlay) {
  layers.updateOverlay(props.layer.id, newValue);
}

/** Every overlay write is "snapshot the undo stack, then store the new overlay"; only the
 *  snapshot's action id and message vary. */
function commit(
  actionId: string | null,
  message: string,
  next: CatalogOverlay,
) {
  history.snapshot("layer", props.layer.id, actionId, message, overlay.value);
  setOverlay(next);
}

/** The editor's own catalog, see `editorDb`. */
const db = computed(() =>
  editorDb(engine.overlays.value, () => engine.db.value, overlay.value),
);

// Nested controls that offer catalog-derived choices read this editor's catalog, not the engine's.
provideEditorDb(db);

/** This layer's own remembered section/filter/selection -- see the store's own doc comment.
 *  A computed, not a plain const: the nav can switch `props.layer` directly from one layer
 *  to another without this component unmounting, and a stale binding would leak writes into
 *  the previous layer's stored state. */
const ui = computed(() => layerEditorUi.getState(props.layer.id));

/** The phone's master-detail half, which the route decides. */
const view = computed(() => viewOf(navigation.route.value));

const layout = computed(() =>
  layerEditorLayout(
    viewportKind(viewport.isDesktop.value, viewport.isPhone.value),
    view.value,
  ),
);

/** A phone's open form has the pane to itself: the layer header, tabs and banners belong to
 *  the list, and the form's own bar carries Back. */
const formOnly = computed(() => layout.value.form && layout.value.back);

provide(
  FORM_BAR_CONTEXT,
  computed(() =>
    formOnly.value
      ? {
          back: () => void backToList(),
          actions: [
            {
              key: "undo",
              label: "Undo",
              icon: Undo2,
              disabled: !canUndo.value,
              run: () => undo(),
            },
            {
              key: "redo",
              label: "Redo",
              icon: Redo2,
              disabled: !canRedo.value,
              run: () => redo(),
            },
          ],
        }
      : null,
  ),
);

/** The stored collapse applies only where the list is a rail; a phone's list always shows. */
const entriesCollapsed = computed(
  () => layout.value.entriesRail && storedEntriesCollapsed.value,
);

/** Only an open rail in a side-by-side layout gets a width of its own. */
const entriesStyle = computed(() =>
  sideBySide.value && !entriesCollapsed.value
    ? { width: `${entriesWidth.value}px` }
    : undefined,
);

/** The form bar's Back from a phone's form to its list. Leaving unmounts the form, so a dirty
 *  draft asks first. The list keeps its entry marked, but the route stops naming it, so a
 *  reload lands where the user was. */
async function backToList() {
  if (!(await draftGuard.confirmDiscard())) return;
  await navigation.retreat(routeParamsFor(activeGroup.value, null));
}

/** Writes this editor's route params. `transient` keeps a step like arrow-key browsing off
 *  history. */
function writeRoute(params: RoutePatch, { transient = false } = {}) {
  navigation.write(params, { transient });
}

const query = ref("");
const statusFilter = ref("all"); // all | changed | added | edited | removed
const itemFilter = ref<ItemListFilter>(defaultItemListFilter());

/** An overlay group, as the editor authors it: each has a form and a tab. */
type EditorGroup = CatalogGroup;

/** One entry per overlay group; adding a group is an entry here plus its form in the template.
 *  Several groups can share a `tab`. `labelIn` returns null for an id that no longer resolves. */
interface GroupDef {
  group: EditorGroup;
  tab: string;
  routerKey:
    "item" | "bonus" | "preset" | "slot" | "filter" | "tag" | "sectionId";
  noun: string;
  existsIn(db: Db, id: string): boolean;
  labelIn(db: Db, id: string): string | null;
  /** The flat list's rows. Absent for the Slots tab's groups, which render as an outline. */
  rowsFrom?(db: Db, overlay: CatalogOverlay): EditorRow[];
  /** Clears this group's own duplicate seed before blanking the selection. */
  createNew(): void;
  /** Whether an entry can move to another layer on its own. Slots and sections tie into each
   *  other's layout, so they cannot. */
  transferable: boolean;
}
const GROUPS: Record<EditorGroup, GroupDef> = {
  items: {
    group: "items",
    tab: "items",
    routerKey: "item",
    noun: "item",
    existsIn: (db, id) => Boolean(db.get(id)),
    labelIn: (db, id) => db.get(id)?.name ?? null,
    rowsFrom: itemRowsFrom,
    createNew: () => newItem(),
    transferable: true,
  },
  bonuses: {
    group: "bonuses",
    tab: "bonuses",
    routerKey: "bonus",
    noun: "bonus",
    existsIn: (db, id) => Boolean(db.bonusById.get(id)),
    labelIn: (db, id) => {
      const bonus = db.bonusById.get(id);
      return bonus ? bonus.name || bonus.id : null;
    },
    rowsFrom: bonusRowsFrom,
    createNew: () => newBonus(),
    transferable: true,
  },
  filters: {
    group: "filters",
    tab: "vocabulary",
    routerKey: "filter",
    noun: "category",
    existsIn: (db, id) => filterNames(db).includes(id),
    labelIn: (db, id) => (filterNames(db).includes(id) ? id : null),
    rowsFrom: filterRowsFrom,
    createNew: () => newEntry("filters"),
    transferable: true,
  },
  tags: {
    group: "tags",
    tab: "vocabulary",
    routerKey: "tag",
    noun: "tag",
    existsIn: (db, id) => catalogLint.knownTags(db).includes(id),
    labelIn: (db, id) => (catalogLint.knownTags(db).includes(id) ? id : null),
    rowsFrom: tagRowsFrom,
    createNew: () => newEntry("tags"),
    transferable: true,
  },
  sections: {
    group: "sections",
    tab: "slots",
    routerKey: "sectionId",
    noun: "section",
    existsIn: (db, id) => db.sections.some((section) => section.id === id),
    labelIn: (db, id) => {
      const section = db.sections.find((candidate) => candidate.id === id);
      return section ? section.label || section.id : null;
    },
    createNew: () => newSection(),
    transferable: false,
  },
  slots: {
    group: "slots",
    tab: "slots",
    routerKey: "slot",
    noun: "slot",
    existsIn: (db, id) => db.slotById.has(id),
    labelIn: (db, id) => {
      const slot = db.slotById.get(id);
      return slot ? slot.label || slot.id : null;
    },
    createNew: () => newSlot(),
    transferable: false,
  },
  sectionPresets: {
    group: "sectionPresets",
    tab: "slots",
    routerKey: "preset",
    noun: "preset",
    existsIn: (db, id) => db.presets.some((preset) => preset.id === id),
    labelIn: (db, id) => {
      const preset = db.presets.find((candidate) => candidate.id === id);
      return preset ? preset.label || preset.id : null;
    },
    createNew: () => newPreset(),
    transferable: true,
  },
};

/** The tabs across the top, in render order. The id is the `section` route param; the first
 *  tab is the default and leaves the param off the URL. */
interface TabDef {
  id: string;
  label: string;
  testid: string;
  countIn(db: Db, overlay: CatalogOverlay): number;
  /** Authors data whose shape may still change, so the tab shows a warning. */
  advanced?: boolean;
}
const TABS: TabDef[] = [
  {
    id: "items",
    label: "Items",
    testid: "tab-items",
    countIn: (db) => db.items.length,
  },
  {
    id: "bonuses",
    label: "Bonuses",
    testid: "tab-bonuses",
    countIn: (db) => db.bonuses.length,
  },
  {
    id: "vocabulary",
    label: "Vocabulary",
    testid: "tab-vocabulary",
    // Every row, across both of the tab's groups.
    countIn: (db, ovl) =>
      filterRowsFrom(db, ovl).length + tagRowsFrom(db, ovl).length,
    advanced: true,
  },
  {
    id: "slots",
    label: "Slots",
    testid: "tab-slots",
    // Every outline row, across all three of the tab's groups.
    countIn: (db) =>
      db.sections.length + db.authoredSlots.length + db.presets.length,
    advanced: true,
  },
];

/** Tab ids an older URL or stored state may name, and the tab that took each over. */
const TAB_ALIASES: Record<string, string> = { filters: "vocabulary" };

const EDITOR_GROUPS = Object.keys(GROUPS) as EditorGroup[];

/** The groups a tab hosts, in `GROUPS` order. */
const groupsOfTab = (tab: string) =>
  EDITOR_GROUPS.filter((group) => GROUPS[group].tab === tab);

const tab = ref<string>(TABS[0].id);

const tabIsAdvanced = computed(
  () => TABS.find((entry) => entry.id === tab.value)?.advanced ?? false,
);

/** The group each multi-group tab last showed, used when nothing is selected. */
const lastGroup = reactive<Record<string, EditorGroup>>({});

/** Remembers `group` as its tab's last shown. */
const showGroup = (group: EditorGroup) => {
  lastGroup[GROUPS[group].tab] = group;
};

/** The group whose form the active tab is showing. */
const activeGroup = computed<EditorGroup>(() => {
  const groups = groupsOfTab(tab.value);
  const last = lastGroup[tab.value];
  if (last && groups.includes(last)) return last;
  return groups[0] ?? "items";
});

/** Maps the singular row/lint kind ("sectionPreset") to its plural overlay group name. */
const GROUP_OF_KIND: Record<LintFinding["kind"], EditorGroup> = {
  item: "items",
  bonus: "bonuses",
  filter: "filters",
  tag: "tags",
  sectionPreset: "sectionPresets",
  slot: "slots",
  section: "sections",
};

/** The active group's row kind, for the flat list to mark its selection by. */
const activeKind = computed(
  () =>
    (Object.keys(GROUP_OF_KIND) as LintFinding["kind"][]).find(
      (kind) => GROUP_OF_KIND[kind] === activeGroup.value,
    ) as EditorRowKind,
);

/** This layer's current selection, one id per overlay group. */
const selectedBySection = reactive<Record<EditorGroup, string | null>>({
  items: null,
  bonuses: null,
  filters: null,
  tags: null,
  sections: null,
  sectionPresets: null,
  slots: null,
});

/** The layer's own history, with an open form's draft steps in front of it. The buttons act on
 *  it whatever has focus; only the keyboard follows the undo scope. */
const { canUndo, canRedo, undoLabel, redoLabel, undo, redo } =
  useItemUndoRedo();

const showExport = ref(false);
const showTooltipImport = ref(false);
const exportTab = ref("overlay"); // overlay | items | bonuses | slots | vocabulary
const newItemCounter = ref(0);
/** Seed values for the next brand-new item/bonus draft, set by "Duplicate" and consumed
 *  once at that form's mount -- cleared whenever a plain "New" is requested instead so a
 *  stale duplicate doesn't leak into an unrelated blank draft.
 *
 *  An item seed can also arrive from outside: BuildEditor's Ctrl/Cmd+click on an empty slot
 *  row leaves a blank item pre-narrowed to that row for this mount to pick up. Taken here at
 *  setup rather than in `onMounted` so ItemForm's very first render already builds its draft
 *  from it, with no remount needed to notice it. */
const newItemSeed = layerEditorUi.takeNewItemSeed();
const duplicateItemSeed = ref<Item | null>(newItemSeed);
const duplicateBonusSeed = ref<Bonus | null>(null);
/** Same one-shot handoff as `newItemSeed`, from BuildSection's "Create new from current". */
const newPresetSeed = layerEditorUi.takeNewPresetSeed();
const duplicatePresetSeed = ref<SectionPreset | null>(newPresetSeed);
const duplicateSlotSeed = ref<AuthoredSlot | null>(null);

/** How a slot reads in notices and history: its label, else its category's, else its id. */
const slotName = (slot: AuthoredSlot) => slotLabel(slot, db.value.filterLabels);
/** The section the outline's "New" menu named, read once by the blank draft it opens. */
const newEntrySection = ref("");

const form = ref<InstanceType<typeof ItemForm> | null>(null);
const bonusForm = ref<InstanceType<typeof BonusForm> | null>(null);
const filterForm = ref<InstanceType<typeof FilterForm> | null>(null);
const tagForm = ref<InstanceType<typeof TagForm> | null>(null);
const presetForm = ref<InstanceType<typeof PresetForm> | null>(null);
const sectionForm = ref<InstanceType<typeof SectionForm> | null>(null);
const slotForm = ref<InstanceType<typeof SlotForm> | null>(null);

/** One row per composed-catalog entry plus one per tombstone, sorted by what the row reads
 *  as (`shownName`, the name unless given). Removed entries are gone from `db`, so without
 *  the tombstone pass (`catalog.tombstoneIds`) a deletion would vanish from the list with no
 *  way back. */
function editorRows<E, R extends EditorRow>(
  entries: E[],
  toRow: (entity: E) => R,
  tombstones: string[],
  toTombstoneRow: (id: string) => R,
  shownName: (row: R) => string = (row) => row.name,
): R[] {
  const rows = entries.map(toRow);
  for (const id of tombstones) rows.push(toTombstoneRow(id));
  return rows.sort((a, b) => shownName(a).localeCompare(shownName(b)));
}

/** A category or tag row leads with its label, so the Vocabulary list sorts by it. */
const vocabularyName = (row: FilterRow | TagRow) =>
  row.def?.label?.trim() || row.name;

function itemRowsFrom(catalogDb: Db, ovl: CatalogOverlay): ItemRow[] {
  return editorRows<Item, ItemRow>(
    catalogDb.items,
    (item) => ({
      key: item.id,
      name: item.name,
      filter:
        (item.filter && catalogDb.filterLabels.get(item.filter)) ||
        item.filter ||
        "",
      item,
      status: catalog.statusOf(ovl, "items", item.id),
      kind: "item",
    }),
    catalog.tombstoneIds(ovl, "items"),
    (id) => ({
      key: id,
      // A tombstone only ever hides a shipped item, so its name is still in `base()`.
      name: catalog.base().items.find((item) => item.id === id)?.name ?? id,
      filter: "-",
      item: null,
      status: "removed",
      kind: "item",
    }),
  );
}

/** Same shape as `itemRowsFrom`, one row per bonus rather than per item, so the same
 * list/search/keyboard-nav code serves both without knowing which it's showing. */
function bonusRowsFrom(catalogDb: Db, ovl: CatalogOverlay): BonusRow[] {
  return editorRows<Bonus, BonusRow>(
    catalogDb.bonuses,
    (bonus) => ({
      key: bonus.id,
      name: bonus.name || bonus.id,
      filter: `${(bonus.grants ?? []).length} grant(s)`,
      bonus,
      status: catalog.statusOf(ovl, "bonuses", bonus.id),
      kind: "bonus",
    }),
    catalog.tombstoneIds(ovl, "bonuses"),
    (id) => ({
      key: id,
      name: id,
      filter: "-",
      bonus: null,
      status: "removed",
      kind: "bonus",
    }),
  );
}

/** Every category the editor knows: the declared ones plus every one in use. */
function filterNames(catalogDb: Db): string[] {
  return [
    ...new Set<string>([
      ...catalogDb.filters.map((filter) => filter.id),
      ...catalog.usedFilters(catalogDb.items, catalogDb.authoredSlots),
    ]),
  ].sort();
}

/** One row per category. An undeclared one is a `base` row; a tombstoned declaration shows as
 *  removed even while items still use the category. */
function filterRowsFrom(catalogDb: Db, ovl: CatalogOverlay): FilterRow[] {
  const counts = new Map<string, number>();
  for (const item of catalogDb.items) {
    if (item.filter)
      counts.set(item.filter, (counts.get(item.filter) ?? 0) + 1);
  }
  const declared = new Map(
    catalogDb.filters.map((filter) => [filter.id, filter]),
  );
  const tombstones = catalog.tombstoneIds(ovl, "filters");
  const removed = new Set(tombstones);
  return editorRows<string, FilterRow>(
    filterNames(catalogDb).filter((name) => !removed.has(name)),
    (name) => ({
      key: name,
      name,
      filter: `${counts.get(name) ?? 0} item(s)`,
      def: declared.get(name) ?? null,
      status: catalog.statusOf(ovl, "filters", name),
      kind: "filter",
    }),
    tombstones,
    (id) => ({
      key: id,
      name: id,
      // Not rendered for removed rows, but search still reads it.
      filter: "-",
      def: null,
      status: "removed",
      kind: "filter",
    }),
    vocabularyName,
  );
}

/** One row per tag, the way `filterRowsFrom` lists categories. */
function tagRowsFrom(catalogDb: Db, ovl: CatalogOverlay): TagRow[] {
  const declared = new Map(catalogDb.tags.map((tag) => [tag.id, tag]));
  const tombstones = catalog.tombstoneIds(ovl, "tags");
  const removed = new Set(tombstones);
  return editorRows<string, TagRow>(
    catalogLint.knownTags(catalogDb).filter((name) => !removed.has(name)),
    (name) => ({
      key: name,
      name,
      filter: `${catalogDb.itemsByTag.get(name)?.length ?? 0} item(s)`,
      def: declared.get(name) ?? null,
      status: catalog.statusOf(ovl, "tags", name),
      kind: "tag",
    }),
    tombstones,
    (id) => ({
      key: id,
      name: id,
      filter: "-",
      def: null,
      status: "removed",
      kind: "tag",
    }),
    vocabularyName,
  );
}

/** The active tab's rows, group by group in `GROUPS` order. */
const rows = computed<EditorRow[]>(() =>
  groupsOfTab(tab.value).flatMap(
    (group) => GROUPS[group].rowsFrom?.(db.value, overlay.value) ?? [],
  ),
);

/** The tab strip, with counts that stay current while another tab is showing. */
const tabs = computed(() =>
  TABS.map((entry) => ({
    ...entry,
    count: entry.countIn(db.value, overlay.value),
  })),
);

const listFilters = computed<EntryListFilters>(() => ({
  status: statusFilter.value,
  query: query.value,
  items: itemFilter.value,
}));

/** What the list filters read off a row. */
const filterable = (row: EditorRow): FilterableRow =>
  row.kind === "item"
    ? {
        ...row,
        // The column shows the category's label; its id finds the item too.
        filter: row.item?.filter
          ? `${row.filter} ${row.item.filter}`
          : row.filter,
        retired: row.item ? isRetired(db.value, row.item.id) : false,
      }
    : {
        // A filter or tag is found by its label as well as its id.
        name:
          (row.kind === "filter" || row.kind === "tag") &&
          row.def?.label?.trim()
            ? `${row.def.label.trim()} ${row.name}`
            : row.name,
        filter: row.filter,
        status: row.status,
      };

const filtered = computed(() =>
  rows.value.filter((row) => keepsRow(listFilters.value, filterable(row))),
);

const entryList = useTemplateRef("entryList");
const slotOutline = useTemplateRef("slotOutline");

/** `group`'s selected entry as the list filters read it: a flat list row, or the Slots tab's
 *  outline row. */
function shownRow(group: EditorGroup): FilterableRow | undefined {
  const key = selectedBySection[group];
  if (!key) return undefined;
  if (GROUPS[group].tab !== "slots") {
    const row = rows.value.find(
      (entry) => entry.key === key && GROUP_OF_KIND[entry.kind] === group,
    );
    return row && filterable(row);
  }
  const kind = OUTLINE_KIND_OF[group];
  const row = outlineRows(buildOutline(db.value, overlay.value)).find(
    (entry) => entry.kind === kind && entry.key === key,
  );
  return row && outlineFilterable(row);
}

/** After a jump to `group`'s entry: clears the list filters hiding it, says so, and on desktop
 *  focuses its row so the arrow keys browse from there. */
async function showInList(group: EditorGroup) {
  const row = shownRow(group);
  if (row) {
    const { filters, cleared } = unhide(listFilters.value, row);
    if (cleared.length) {
      statusFilter.value = filters.status;
      query.value = filters.query;
      itemFilter.value = filters.items;
      const last = cleared.pop();
      const named = cleared.length ? `${cleared.join(", ")} and ${last}` : last;
      showNotice(`Cleared the ${named} to show "${row.name}"`);
    }
  }
  if (layout.value.back) return;
  await nextTick();
  const list = tab.value === "slots" ? slotOutline.value : entryList.value;
  list?.focusCurrent();
}

const statusFilterOptions = [
  { value: "all", label: "all" },
  { value: "changed", label: "changed only" },
  { value: "added", label: "added" },
  { value: "edited", label: "edited" },
  { value: "removed", label: "removed" },
];

const selected = computed(() => {
  if (selectedBySection.items == null) return null;
  return db.value.get(selectedBySection.items);
});

const selectedBonus = computed(() => {
  if (selectedBySection.bonuses == null) return null;
  return db.value.bonusById.get(selectedBySection.bonuses) ?? null;
});

const selectedPreset = computed(() => {
  if (selectedBySection.sectionPresets == null) return null;
  return (
    db.value.presets.find((p) => p.id === selectedBySection.sectionPresets) ??
    null
  );
});

const selectedSlot = computed<AuthoredSlot | null>(
  () =>
    db.value.authoredSlots.find(
      (candidate) => candidate.id === selectedBySection.slots,
    ) ?? null,
);

const selectedSection = computed<SlotSection | null>(
  () =>
    db.value.sections.find(
      (candidate) => candidate.id === selectedBySection.sections,
    ) ?? null,
);

/** What the outline shows as open. Only one Slots tab group is selected at a time. */
/** The outline row kind of each Slots tab group. */
const OUTLINE_KIND_OF: Partial<Record<EditorGroup, OutlineKind>> = {
  sections: "section",
  slots: "slot",
  sectionPresets: "sectionPreset",
};

const outlineSelection = computed<{ kind: OutlineKind; key: string } | null>(
  () => {
    for (const [group, kind] of Object.entries(OUTLINE_KIND_OF) as [
      EditorGroup,
      OutlineKind,
    ][]) {
      const key = selectedBySection[group];
      if (key) return { kind, key };
    }
    return null;
  },
);

/** The declaration behind the selected category, or null if it has none yet. */
const selectedFilter = computed(
  () =>
    db.value.filters.find(
      (filter) => filter.id === selectedBySection.filters,
    ) ?? null,
);
const selectedFilterId = computed(() => selectedBySection.filters);

/** The declaration behind the selected tag, or null if it has none yet. */
const selectedTag = computed(
  () => db.value.tags.find((tag) => tag.id === selectedBySection.tags) ?? null,
);
const selectedTagId = computed(() => selectedBySection.tags);

/** The status badge for whichever entity is currently selected. One computed rather than
 *  one per group: `EntryStatus` doesn't vary by entity type, and only one form is ever
 *  showing. */
const selectedStatus = computed(() => {
  const id = selectedBySection[activeGroup.value];
  return id == null
    ? "base"
    : catalog.statusOf(overlay.value, activeGroup.value, id);
});

/** The item form's category choices, the same list the Vocabulary tab shows. */
const filters = computed<string[]>(() => filterNames(db.value));
/** The Items tab's category choices, read by label where a category has one. */
const categoryOptions = computed(() =>
  filters.value.map((id) => ({
    value: id,
    label: db.value.filterLabels.get(id) ?? id,
  })),
);

/** Every known bonus id, for id-collision avoidance and the `excludes` vocabulary. */
const allBonusIds = computed<string[]>(() =>
  [...new Set<string>(db.value.bonuses.map((bonus) => bonus.id))].sort(),
);

/** Every known bonus as a BonusComboBox choice, listed by name the way its rows lead. */
const bonusOptions = computed<BonusOption[]>(() =>
  db.value.bonuses
    .map((bonus) => ({ value: bonus.id, label: bonus.name ?? bonus.id }))
    .sort((a, b) => a.label.localeCompare(b.label)),
);

/** The item form's tag choices, the same list the Vocabulary tab and the condition tag
 *  picker show, so a declared tag no item carries yet is offered too. */
const tagList = computed(() => catalogLint.knownTags(db.value));

const changedCount = computed(() => catalog.changedCount(overlay.value));

/** Entry count badge: non-tombstone entries in the overlay. */
const entryCount = computed(() => catalog.entryCount(overlay.value));

/** Whether each group's open form has unsaved edits. ItemForm exposes no `dirty`. */
const draftDirty: Partial<Record<EditorGroup, () => boolean>> = {
  bonuses: () => bonusForm.value?.dirty ?? false,
  filters: () => filterForm.value?.dirty ?? false,
  tags: () => tagForm.value?.dirty ?? false,
  sections: () => sectionForm.value?.dirty ?? false,
  sectionPresets: () => presetForm.value?.dirty ?? false,
  slots: () => slotForm.value?.dirty ?? false,
};

const hasUnsavedDraft = (row: EditorRow | OutlineRow) => {
  const group = GROUP_OF_KIND[row.kind];
  if (row.key !== selectedBySection[group]) return false;
  return draftDirty[group]?.() ?? false;
};

/** Per group, every id a new entry must not collide with: every layer's overlay, enabled or
 *  not, plus the composed db. Groups are separate id spaces, so an item and its bonus can
 *  share an id. */
const allocatableIds = computed(() => {
  const { items, bonuses, presets, slots, sections, filters, tags } =
    engine.db.value;
  const composed: Record<EditorGroup, { id: string }[]> = {
    items,
    bonuses,
    sectionPresets: presets,
    slots,
    sections,
    filters,
    tags,
  };
  return Object.fromEntries(
    catalog.GROUPS.map((group) => [
      group,
      [
        ...new Set([
          ...layers.allocatableIds(group),
          ...composed[group].map((entry) => entry.id),
        ]),
      ],
    ]),
  ) as Record<EditorGroup, string[]>;
});

/** Every tag a new declaration must not repeat: known here or named by any layer. */
const takenTags = computed(() => [
  ...new Set([
    ...catalogLint.knownTags(db.value),
    ...allocatableIds.value.tags,
  ]),
]);

const findings = computed(() => [
  ...catalogLint.staleItemEntries(overlay.value),
  ...catalogLint.validate(
    db.value.items,
    db.value.bonuses,
    undefined,
    db.value.presets,
    db.value.authoredSlots,
    db.value.sections,
    db.value.filters,
    overlay.value.sectionOrder,
    db.value.tags,
  ),
]);

const errorCount = computed(
  () => findings.value.filter((f) => f.level === "error").length,
);
const warnCount = computed(
  () => findings.value.filter((f) => f.level === "warn").length,
);

// --- routing --------------------------------------------------------------------------
// This component owns the `item`/`bonus`/`filter`/`tag`/`preset`/`slot`/`sectionId`/
// `section`/`status`/`q` params; `section` is the tab, `sectionId` a selected layout section.
// `select`'s `push` flag keeps arrow-key browsing out of the back/forward history.

/** The route params that select `id` in `group` and clear every other group's key. */
function routeParamsFor(group: EditorGroup, id: string | null): RoutePatch {
  const params: RoutePatch = { new: null };
  for (const other of EDITOR_GROUPS) params[GROUPS[other].routerKey] = null;
  params[GROUPS[group].routerKey] = id;
  return params;
}

/** Only this group's own key, for saves and deletes that stay on the same tab. */
function routeParamFor(group: EditorGroup, id: string | null): RoutePatch {
  return { [GROUPS[group].routerKey]: id, new: null };
}

/** The params of `group`'s new draft. */
const newDraftParams = (group: EditorGroup): RoutePatch => ({
  ...routeParamsFor(group, null),
  new: group,
});

/** Whether `source.status` names one of `statusFilterOptions`' own values. */
function isValidStatusFilter(value: unknown) {
  return statusFilterOptions.some((option) => option.value === value);
}

/** The tab/selection fields `restoreSelection` reads. Not `Record<string, string>`: only
 *  a type without an index signature of its own accepts both a parsed route and
 *  `LayerEditorUiState` without a cast. */
interface SelectionSource {
  section?: string;
  item?: string;
  bonus?: string;
  preset?: string;
  slot?: string;
  sectionId?: string;
  filter?: string;
  tag?: string;
  /** The group whose new draft is open. In the URL only. */
  new?: string;
  /** Stored per layer, never in the URL: the group each multi-group tab last showed. */
  lastGroup?: Readonly<Record<string, string>>;
}

/** Applies a parsed route or the stored `ui` state to `tab`/`selectedBySection`. A renamed tab
 *  lands on its successor, an unknown one falls back to the first, and an id that no longer
 *  resolves is dropped. */
function restoreSelection(source: SelectionSource) {
  const section = source.section ?? "";
  const named = TAB_ALIASES[section] ?? section;
  const target = TABS.find((entry) => entry.id === named) ?? TABS[0];
  tab.value = target.id;
  const groups = groupsOfTab(target.id);
  const fresh = groups.find((group) => group === source.new);
  for (const group of groups) {
    const id = source[GROUPS[group].routerKey];
    selectedBySection[group] =
      !fresh && id && GROUPS[group].existsIn(db.value, id) ? id : null;
  }
  // A new draft, else the selected group, decides which form opens; otherwise the tab's last
  // shown group.
  const chosen =
    fresh ??
    groups.find((group) => selectedBySection[group]) ??
    groups.find((group) => group === source.lastGroup?.[target.id]);
  if (chosen) showGroup(chosen);
}

/** Clears every duplicate seed: one belongs only to the draft it was set up for. */
function dropSeeds() {
  duplicateItemSeed.value = null;
  duplicateBonusSeed.value = null;
  duplicatePresetSeed.value = null;
  duplicateSlotSeed.value = null;
}

/** Applies a route to this layer's tab, selection and list filters. */
function applyRoute(route: Route) {
  const marked = { ...selectedBySection };
  restoreSelection(route);
  // A phone's route names an entry only while its form shows, so its list keeps the entry
  // the form showed marked.
  if (layout.value.back && viewOf(route) === "list")
    Object.assign(selectedBySection, marked);
  // A fresh blank form, never a draft left from before.
  if (route.new) newItemCounter.value++;
  statusFilter.value =
    route.status && isValidStatusFilter(route.status) ? route.status : "all";
  query.value = route.q ?? "";
}

/** Names what this editor shows in the URL without a history step, after a remount or a layer
 *  switch restored it from memory. A phone names the entry only if its form was showing. */
function syncRoute(formShowing: boolean) {
  const group = activeGroup.value;
  writeRoute(
    {
      section: tabParam(tab.value),
      ...routeParamsFor(
        group,
        formShowing || !layout.value.back ? selectedBySection[group] : null,
      ),
      status: statusFilter.value === "all" ? null : statusFilter.value,
      q: query.value || null,
    },
    { transient: true },
  );
}

/** A traversal to another layer, for the layer watcher below to restore from. */
let arrivingRoute: Route | null = null;

// Back or Forward within this layer applies here. One that switches layers lands through the
// layer watcher, and a fresh mount reads the route in `onMounted`.
onScopeDispose(
  navigation.onTraverse((route) => {
    dropSeeds();
    if (route.layer !== props.layer.id) {
      arrivingRoute = route;
      return;
    }
    applyRoute(route);
  }),
);

/** The `section` param for a tab: the default tab leaves it off the URL entirely. */
const tabParam = (target: string) => (target === TABS[0].id ? null : target);

async function switchTab(target: string) {
  if (tab.value === target) return;
  if (!(await draftGuard.confirmDiscard())) return;
  tab.value = target;
  // A phone lands on the new tab's list, the way into any of its entries.
  const group = activeGroup.value;
  writeRoute({
    section: tabParam(target),
    ...routeParamsFor(
      group,
      layout.value.back ? null : selectedBySection[group],
    ),
  });
}

async function select(
  row: EditorRow | OutlineRow,
  { transient = false }: { transient?: boolean } = {},
) {
  if (row.status === "removed") return;
  const group = GROUP_OF_KIND[row.kind];
  if (activeGroup.value === group && selectedBySection[group] === row.key) {
    // A phone's marked row reopens its form, and the route names the entry again.
    if (view.value === "list")
      writeRoute(routeParamsFor(group, row.key), { transient });
    return;
  }
  if (!(await draftGuard.confirmDiscard())) return;
  // Clear the sibling groups too, or their forms would stay selected behind the new one.
  for (const sibling of groupsOfTab(GROUPS[group].tab))
    selectedBySection[sibling] = null;
  selectedBySection[group] = row.key;
  showGroup(group);
  writeRoute(routeParamsFor(group, row.key), { transient });
}

const selectedKey = computed(() => selectedBySection[activeGroup.value]);

/** Blanks `group`'s selection so its form mounts as an empty draft. The counter is what
 *  forces that remount even when the selection was already null. */
async function newEntry(group: EditorGroup) {
  if (!(await draftGuard.confirmDiscard())) return;
  for (const sibling of groupsOfTab(GROUPS[group].tab))
    selectedBySection[sibling] = null;
  showGroup(group);
  newItemCounter.value++;
  writeRoute(newDraftParams(group));
}

function newItem() {
  duplicateItemSeed.value = null;
  newEntry("items");
}

function newBonus() {
  duplicateBonusSeed.value = null;
  newEntry("bonuses");
}

/** The entry list's "create" click: the kind its menu named, else the active group. */
function createEntry(kind?: EditorRowKind) {
  GROUPS[kind ? GROUP_OF_KIND[kind] : activeGroup.value].createNew();
}

/** Opens a new item draft pre-filled from the currently selected item -- an explicit Save
 *  is still required, and that Save is what mints the copy's id (from whatever name ends
 *  up in the draft, so retyping the name before saving is what changes it). */
async function duplicateItem() {
  const item = selected.value;
  if (!item) return;
  if (!(await draftGuard.confirmDiscard())) return;
  duplicateItemSeed.value = item;
  selectedBySection.items = null;
  newItemCounter.value++;
  writeRoute(newDraftParams("items"));
  showNotice(`Duplicating "${item.name}". Edit and save to create a copy.`);
}

/** Opens a new item draft seeded from a pasted tooltip. Like "Duplicate", the seed is only
 *  a draft -- an explicit Save is what mints the item, so every parsed value stays editable
 *  and anything the parser could not read is simply an empty field. */
async function createFromTooltip(draft: Partial<Item>) {
  if (!(await draftGuard.confirmDiscard())) return;
  tab.value = "items";
  selectedBySection.items = null;
  duplicateItemSeed.value = { id: "", name: "", ...draft } as Item;
  newItemCounter.value++;
  writeRoute(newDraftParams("items"));
  showTooltipImport.value = false;
  showNotice(
    `Filled ${Object.keys(draft).length} field(s) from the tooltip. Review and save to create the item.`,
  );
}

/** How the tooltip window should name the item its "apply" buttons write into, or null when
 *  no item form is on screen to receive them. A new unsaved draft counts: applying is how a
 *  draft started from one screenshot picks up a value read off the next. */
const applyTarget = computed(() => {
  if (activeGroup.value !== "items") return null;
  return selected.value ? `"${selected.value.name}"` : "the new item";
});

/** Sends values read off a tooltip into the item form beside the window. The form merges them
 *  into its own draft, which means an existing item takes them as an ordinary live edit --
 *  covered by the layer's history like any other -- and a new draft simply gains them. */
function applyFromTooltip({
  patch,
  label,
}: {
  patch: Partial<Item>;
  label: string;
}) {
  form.value?.applyPatch(patch);
  showNotice(`Applied ${label} from the tooltip to ${applyTarget.value}`);
}

async function duplicateBonus() {
  const bonus = selectedBonus.value;
  if (!bonus) return;
  if (!(await draftGuard.confirmDiscard())) return;
  duplicateBonusSeed.value = bonus;
  selectedBySection.bonuses = null;
  newItemCounter.value++;
  writeRoute(newDraftParams("bonuses"));
  showNotice(
    `Duplicating "${bonus.name || bonus.id}". Edit and save to create a copy.`,
  );
}

function newPreset() {
  duplicatePresetSeed.value = null;
  newEntry("sectionPresets");
}

function newSection() {
  newEntry("sections");
}

function newSlot() {
  duplicateSlotSeed.value = null;
  newEntry("slots");
}

/** Opens a new slot draft pre-filled from the selected one. Save mints the copy's id. */
async function duplicateSlot() {
  const slot = selectedSlot.value;
  if (!slot) return;
  if (!(await draftGuard.confirmDiscard())) return;
  duplicateSlotSeed.value = slot;
  selectedBySection.slots = null;
  showGroup("slots");
  newItemCounter.value++;
  writeRoute(newDraftParams("slots"));
  showNotice(
    `Duplicating "${slotName(slot)}". Edit and save to create a copy.`,
  );
}

// --- overlay writes ---------------------------------------------------------------------
// Save/live-edit/delete/revert, shared by every group in GROUPS.

/** Writes `entity` into `group` and selects it. `label` comes from the entity rather than
 *  `labelIn`, since a brand-new entry is not in `db` until this write lands. */
function saveEntry(
  group: EditorGroup,
  id: string,
  entity: catalog.CatalogEntry,
  label: string,
) {
  const { noun } = GROUPS[group];
  commit(
    `save-${group}:${id}`,
    `Save ${noun} "${label}"`,
    catalog.upsert(overlay.value, group, id, entity),
  );
  selectedBySection[group] = id;
  // A saved draft is now the entry: the same place, named.
  writeRoute(routeParamFor(group, id), { transient: true });
  showNotice(`Saved ${noun} "${label}"`);
}

/** Live-edit handler: debounced changes from an existing entry go here. `label` is the
 *  form's own "what changed" text, which becomes the undo step's label. */
function updateEntry(
  group: EditorGroup,
  id: string,
  entity: catalog.CatalogEntry,
  label: string,
) {
  commit(
    `edit-${group}:${id}`,
    label,
    catalog.upsert(overlay.value, group, id, entity),
  );
}

/** Leaves a deleted entry's form for the list, the way Back would: its place is gone. */
function leaveDeleted(group: EditorGroup) {
  void navigation.retreat(routeParamFor(group, null));
}

function deleteEntry(group: EditorGroup) {
  const { noun, labelIn } = GROUPS[group];
  const id = selectedBySection[group]!;
  const label = labelIn(db.value, id) ?? id;
  commit(
    `delete-${group}:${id}`,
    `Delete ${noun} "${label}"`,
    catalog.remove(overlay.value, group, id),
  );
  selectedBySection[group] = null;
  leaveDeleted(group);
  showNotice(`Removed ${noun} "${label}"`);
}

function revertEntry(group: EditorGroup) {
  const { noun, labelIn } = GROUPS[group];
  const id = selectedBySection[group]!;
  const label = labelIn(db.value, id) ?? id;
  commit(
    `revert-${group}:${id}`,
    `Revert ${noun} "${label}"`,
    catalog.revert(overlay.value, group, id),
  );
  showNotice(`Reverted ${noun} "${label}" to the shipped version`);
}

// --- transfer to another layer ------------------------------------------------------------

/** The group whose open entry the layer picker is moving, or null while it is closed. */
const transferGroup = ref<EditorGroup | null>(null);

/** The open entry of `group` as notices name it, e.g. `item "Sword"`. */
function entryWhat(group: EditorGroup, id: string): string {
  const { noun, labelIn } = GROUPS[group];
  return `${noun} "${labelIn(db.value, id) ?? id}"`;
}

/** Every other layer in priority order, for the picker. */
const transferTargets = computed<TransferTarget[]>(() => {
  const group = transferGroup.value;
  const id = group && selectedBySection[group];
  if (!group || !id) return [];
  return layers.layers.value
    .filter((layer) => layer.id !== props.layer.id)
    .map((layer) => ({
      id: layer.id,
      name: layer.name,
      enabled: layer.enabled,
      hasEntry: hasEntry(layer.overlay, group, id),
    }));
});

// Only an entry this layer edits or adds has anything to move.
provide(
  FORM_BAR_ENTRY_ACTIONS,
  computed(() => {
    const group = activeGroup.value;
    const status = selectedStatus.value;
    const movable =
      GROUPS[group].transferable &&
      selectedBySection[group] &&
      (status === "edited" || status === "added") &&
      layers.layers.value.length > 1;
    return movable
      ? [
          {
            key: "transfer",
            title: "Move to layer…",
            icon: ArrowRightLeft,
            testid: "transfer-entry-open",
            run: () => openTransfer(group),
          },
        ]
      : [];
  }),
);

/** Debounced live edits land in this layer first, so they move along. */
function openTransfer(group: EditorGroup) {
  pendingEdits.flushAll();
  transferGroup.value = group;
}

async function transferTo(toId: string, keepSource: boolean) {
  const group = transferGroup.value;
  transferGroup.value = null;
  const id = group && selectedBySection[group];
  const target = layers.layers.value.find((layer) => layer.id === toId);
  if (!group || !id || !target) return;
  const what = entryWhat(group, id);
  if (hasEntry(target.overlay, group, id)) {
    const { ok } = await confirm.ask({
      title: "Overwrite entry",
      message: `“${target.name}” already has its own ${what}. Replace it with this one?`,
      confirmLabel: "Overwrite",
      danger: true,
      note: "The notice's Undo reverses this.",
    });
    if (!ok) return;
  }
  if (
    !layers.transferEntry(props.layer.id, toId, group, id, { keepSource, what })
  )
    return;
  if (!keepSource) followTo(toId, group, id);
}

/** Opens the moved entry in its new layer. The source's form would otherwise show what the
 *  layers below provide, or nothing. Selecting the layer is a new place, so Back returns. */
function followTo(layerId: string, group: EditorGroup, id: string) {
  const { tab: target, routerKey } = GROUPS[group];
  const state = layerEditorUi.getState(layerId);
  for (const sibling of groupsOfTab(target))
    state[GROUPS[sibling].routerKey] = "";
  state[routerKey] = id;
  state.section = target;
  state.lastGroup = { ...state.lastGroup, [target]: group };
  state.view = "detail";
  void selection.selectLayer(layerId);
}

function restore(row: EditorRow | OutlineRow) {
  const group = GROUP_OF_KIND[row.kind];
  const { noun } = GROUPS[group];
  commit(
    `restore-${group}:${row.key}`,
    `Restore ${noun} "${row.name}"`,
    catalog.revert(overlay.value, group, row.key),
  );
  showNotice(`Restored ${noun} "${row.name}"`);
}

async function resetAll(event: MouseEvent) {
  const { ok } = await confirm.askUnless(event.shiftKey, {
    title: "Discard changes",
    message: `Discard all ${changedCount.value} unsaved change${changedCount.value === 1 ? "" : "s"} in this layer?`,
    confirmLabel: "Discard",
    note: confirm.undoNote(),
  });
  if (!ok) return;
  commit(null, "Discard all changes", catalog.emptyOverlay());
  for (const group of EDITOR_GROUPS) selectedBySection[group] = null;
  void navigation.retreat(routeParamsFor(activeGroup.value, null));
  showNotice("Discarded every change. The layer is back to the shipped data.");
}

/** Shows `id` in `group`, switching tab if needed. */
async function jumpTo(group: EditorGroup, id: string) {
  if (!(await draftGuard.confirmDiscard())) return;
  const target = GROUPS[group].tab;
  tab.value = target;
  for (const sibling of groupsOfTab(target)) selectedBySection[sibling] = null;
  selectedBySection[group] = id;
  showGroup(group);
  writeRoute({
    section: tabParam(target),
    ...routeParamsFor(group, id),
  });
  void showInList(group);
}

/** Jump to whatever a validation finding points at. Findings carry `kind` precisely so this
 * doesn't have to guess from the id/name shape. */
function selectFinding(finding: LintFinding) {
  if (!finding.name) return;
  jumpTo(GROUP_OF_KIND[finding.kind], finding.name);
}

/** Apply a validation finding's fix to this layer. */
function applyFix({ fix }: LintFinding) {
  if (!fix) return;
  const next =
    fix.kind === "moveItem"
      ? catalog.moveItem(overlay.value, fix.from, fix.to)
      : catalog.revert(overlay.value, "items", fix.from);
  const verb = fix.kind === "moveItem" ? "Move" : "Drop";
  commit(null, `${verb} item "${fix.from}"`, next);
}

/** A bonus form's "Granted by" link: open that item. */
const openItem = (itemId: string) => jumpTo("items", itemId);

/** The item form's "edit filter" link: open that category's metadata. */
const openFilter = (filter: string) => jumpTo("filters", filter);

/** The item form's link on an unlabeled tag: open that tag's form. */
const openTag = (tag: string) => jumpTo("tags", tag);

// Per-group wrappers typing each form's payload.
const onSave = ({ item }: { item: Item }) =>
  saveEntry("items", item.id, item, item.name);
const onUpdateItem = ({ item, label }: { item: Item; label: string }) =>
  updateEntry("items", item.id, item, label);
const onDelete = () => deleteEntry("items");
const onRevert = () => revertEntry("items");

const onSaveBonusTop = ({ id, bonus }: { id: string; bonus: Bonus }) =>
  saveEntry("bonuses", id, bonus, bonus.name || id);
const onUpdateBonusTop = ({
  id,
  bonus,
  label,
}: {
  id: string;
  bonus: Bonus;
  label: string;
}) => updateEntry("bonuses", id, bonus, label);

/** Where "Make shared" writes, for the bonus form to say which bonuses it would copy in and
 *  which a higher layer overrides, and every slot id and parameter path the new shared
 *  input's id must stay clear of. */
const makeSharedScope = computed<MakeSharedScope>(() => ({
  inLayer: new Set(Object.keys(overlay.value.bonuses)),
  shadowedBy: shadowedEntries(layers.layers.value, props.layer.id, "bonuses"),
  taken: takenSharedIds(db.value, allocatableIds.value.slots),
}));

/** "Make shared" from the bonus form, as one undo step. */
function onMakeShared(request: MakeSharedRequest) {
  const { overlay: next } = makeSharedOverlay(
    overlay.value,
    db.value,
    makeSharedScope.value.taken,
    request,
  );
  commit(null, `Make input "${request.name}" shared`, next);
  const count = request.readers.length;
  showNotice(
    `Made “${request.name}” a shared input, read by ${count} bonus${count === 1 ? "" : "es"}`,
  );
}

// Offers the same action to every bonus form below, standalone or embedded in an item.
provideMakeShared({ scope: makeSharedScope, request: onMakeShared });

async function onDeleteBonusTop(event?: MouseEvent) {
  const bonus = selectedBonus.value;
  if (!bonus) return;
  const label = bonus.name || bonus.id;
  const members = db.value.bonusMembers.get(bonus.id) ?? [];
  const { ok, checked } = await confirm.askUnless(event?.shiftKey ?? false, {
    title: "Delete bonus",
    message: `Delete bonus “${label}”?`,
    confirmLabel: "Delete",
    danger: true,
    note: confirm.undoNote(),
    checkbox: members.length
      ? {
          label: `Also unlink from ${members.length} item${members.length === 1 ? "" : "s"}`,
          checked: true,
        }
      : undefined,
  });
  if (!ok) return;
  let next = overlay.value;
  if (checked) next = catalog.unlinkBonus(next, db.value.items, bonus.id);
  commit(
    `delete-bonuses:${bonus.id}`,
    `Delete bonus "${label}"`,
    catalog.remove(next, "bonuses", bonus.id),
  );
  selectedBySection.bonuses = null;
  leaveDeleted("bonuses");
  showNotice(`Removed bonus "${label}"`);
}
const onRevertBonusTop = () => revertEntry("bonuses");

const onSaveFilter = ({ filter }: { filter: FilterDef }) =>
  saveEntry("filters", filter.id, filter, filter.id);
const onUpdateFilter = ({
  filter,
  label,
}: {
  filter: FilterDef;
  label: string;
}) => updateEntry("filters", filter.id, filter, label);
const onDeleteFilter = () => deleteEntry("filters");
const onRevertFilter = () => revertEntry("filters");

const onSaveTag = ({ tag }: { tag: TagDef }) =>
  saveEntry("tags", tag.id, tag, tag.id);
const onUpdateTag = ({ tag, label }: { tag: TagDef; label: string }) =>
  updateEntry("tags", tag.id, tag, label);
const onDeleteTag = () => deleteEntry("tags");
const onRevertTag = () => revertEntry("tags");

const onSavePreset = ({ preset }: { preset: SectionPreset }) =>
  saveEntry("sectionPresets", preset.id, preset, preset.label || preset.id);
const onUpdatePreset = ({
  preset,
  label,
}: {
  preset: SectionPreset;
  label: string;
}) => updateEntry("sectionPresets", preset.id, preset, label);
const onDeletePreset = () => deleteEntry("sectionPresets");
const onRevertPreset = () => revertEntry("sectionPresets");

const onSaveSlot = ({ slot }: { slot: AuthoredSlot }) =>
  saveEntry("slots", slot.id, slot, slotName(slot));
const onUpdateSlot = ({ slot, label }: { slot: AuthoredSlot; label: string }) =>
  updateEntry("slots", slot.id, slot, label);
const onDeleteSlot = () => deleteEntry("slots");
const onRevertSlot = () => revertEntry("slots");

const onSaveSection = ({ section }: { section: SlotSection }) =>
  saveEntry("sections", section.id, section, section.label || section.id);
const onUpdateSection = ({
  section,
  label,
}: {
  section: SlotSection;
  label: string;
}) => updateEntry("sections", section.id, section, label);
const onRevertSection = () => revertEntry("sections");

/** Deleting a section offers to delete its slots and presets too. Declining leaves them
 *  orphaned, which lint reports. */
async function onDeleteSection(event?: MouseEvent) {
  const section = selectedSection.value;
  if (!section) return;
  const label = section.label || section.id;
  const members = [
    ...db.value.authoredSlots.filter((slot) => slot.section === section.id),
    ...db.value.presets.filter((preset) => preset.section === section.id),
  ];
  const { ok, checked } = await confirm.askUnless(event?.shiftKey ?? false, {
    title: "Delete section",
    message: `Delete section “${label}”?`,
    confirmLabel: "Delete",
    danger: true,
    note: confirm.undoNote(),
    checkbox: members.length
      ? {
          label: `Also delete its slots and presets (${members.length})`,
          checked: true,
        }
      : undefined,
  });
  if (!ok) return;
  let next = overlay.value;
  if (checked)
    next = catalog.removeSectionMembers(
      next,
      db.value.authoredSlots,
      db.value.presets,
      section.id,
    );
  commit(
    `delete-sections:${section.id}`,
    `Delete section "${label}"`,
    catalog.remove(next, "sections", section.id),
  );
  selectedBySection.sections = null;
  leaveDeleted("sections");
  showNotice(`Removed section "${label}"`);
}

// --- the Slots tab's outline --------------------------------------------------------------
// Selection and restore share the flat list's handlers; creating and reordering are specific
// to the outline.

/** The outline's "New" menu: opens the group's blank draft. The chosen section is stored
 *  separately, since clearing the selection loses it. */
function createInOutline({
  kind,
  sectionId,
}: {
  kind: OutlineKind;
  sectionId: string;
}) {
  newEntrySection.value = sectionId;
  if (kind === "section") newSection();
  else if (kind === "slot") newSlot();
  else newPreset();
}

/** A reorder from the outline, written straight to the overlay as one undo step. A no-op move
 *  leaves the overlay unchanged and adds no step. */
function moveInOutline(move: OutlineMove) {
  const layout = { sections: db.value.sections, slots: db.value.authoredSlots };
  const [label, next] =
    move.kind === "section"
      ? [
          `Move section "${GROUPS.sections.labelIn(db.value, move.key) ?? move.key}"`,
          catalog.moveSection(overlay.value, layout, move.key, move.index),
        ]
      : [
          `Move slot "${db.value.slotById.get(move.key)?.label || move.key}"`,
          catalog.moveSlot(
            overlay.value,
            layout,
            move.key,
            move.sectionId,
            move.index,
          ),
        ];
  if (next === overlay.value) return;
  commit(null, label, next);
}

// --- bonuses nested in the item form ------------------------------------------------------
// ItemForm's bonus sub-editor writes the same overlay group as the Bonuses tab, but must
// leave the selection and the URL alone: the item stays selected, so `saveEntry`/`deleteEntry`
// would move focus off it.

function onSaveBonus({ id, bonus }: { id: string; bonus: Bonus }) {
  const label = bonus.name || id;
  commit(
    `save-bonuses:${id}`,
    `Save bonus "${label}"`,
    catalog.upsert(overlay.value, "bonuses", id, bonus),
  );
  showNotice(`Saved bonus "${label}"`);
}

/** Live-edit handler for that sub-editor. ItemBonuses emits no "what changed" text of its
 *  own, so the undo step is labeled from the bonus itself. */
function onUpdateBonus({ id, bonus }: { id: string; bonus: Bonus }) {
  updateEntry("bonuses", id, bonus, `Edit bonus "${bonus.name || id}"`);
}

function onDeleteBonus(id: string) {
  const label = GROUPS.bonuses.labelIn(db.value, id) ?? id;
  commit(
    `delete-bonuses:${id}`,
    `Delete bonus "${label}"`,
    catalog.remove(overlay.value, "bonuses", id),
  );
  showNotice(`Removed bonus "${label}"`);
}

const overlayFileInput = useTemplateRef("overlayFileInput");

async function importOverlay(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    commit(null, "Import overlay", storage.normalizeLayerOverlay(parsed));
    showNotice("Overlay imported");
  } catch (error: unknown) {
    showNotice(
      `Could not read that overlay: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  input.value = "";
}

watch(statusFilter, (value) => {
  writeRoute({ status: value === "all" ? null : value });
});
watch(query, (value) => {
  writeRoute({ q: value || null });
});

// Mirror every field this component owns into the per-layer store, so a later remount (a
// round trip through the build editor) has something to restore from once the URL itself
// has been cleared by `onUnmounted` below. `selectedBySection` is a reactive object, not a
// ref, so it deep-watches by default even inside this array of sources.
watch(
  [tab, lastGroup, selectedBySection, statusFilter, query, itemFilter],
  ([activeTab, groups, sel, status, q, items]) => {
    ui.value.section = activeTab;
    ui.value.lastGroup = { ...groups };
    ui.value.item = sel.items ?? "";
    ui.value.bonus = sel.bonuses ?? "";
    ui.value.filter = sel.filters ?? "";
    ui.value.tag = sel.tags ?? "";
    ui.value.preset = sel.sectionPresets ?? "";
    ui.value.slot = sel.slots ?? "";
    ui.value.sectionId = sel.sections ?? "";
    ui.value.status = status === "all" ? "" : status;
    ui.value.q = q;
    ui.value.itemFilter = items;
  },
);

/** Whether the URL itself carries any of this component's own params: true for a deep link or
 *  a back/forward navigation, false for a plain remount after switching editors (those params
 *  were wiped on the way out). Only in the true case should the URL outrank the per-layer
 *  store below. */
function hasRoutedLayerState(routed: Route) {
  return Boolean(
    routed.item ||
    routed.bonus ||
    routed.filter ||
    routed.tag ||
    routed.preset ||
    routed.slot ||
    routed.sectionId ||
    routed.new ||
    routed.section ||
    routed.status ||
    routed.q,
  );
}

/** Restores this layer from the route when it names something here, else from the per-layer
 *  store, and has the URL name what shows. */
function restoreLayer(routed: Route) {
  if (hasRoutedLayerState(routed)) {
    applyRoute(routed);
    syncRoute(viewOf(routed) === "detail");
  } else {
    const showing = ui.value.view === "detail";
    restoreSelection(ui.value);
    statusFilter.value = isValidStatusFilter(ui.value.status)
      ? ui.value.status
      : "all";
    query.value = ui.value.q;
    syncRoute(showing);
  }
  itemFilter.value = ui.value.itemFilter;
}

onMounted(() => {
  // Restore what this layer had open, unless a seed outranks it. When the layer changes, keep
  // the `item` param if the new layer's composed catalog still has that id, otherwise drop it.
  if (newPresetSeed) {
    // BuildSection's "Create new from current": the pre-filled draft *is* the point of the
    // jump, so it outranks whatever this layer had open, the same as `newItemSeed`.
    tab.value = "slots";
    showGroup("sectionPresets");
    selectedBySection.sectionPresets = null;
    ui.value.section = "slots";
    ui.value.lastGroup = { ...lastGroup };
    ui.value.preset = "";
    writeRoute(
      { section: "slots", ...newDraftParams("sectionPresets") },
      { transient: true },
    );
    showNotice("New preset from the current build. Name it and save.");
  } else if (newItemSeed) {
    showNewItemSeed(newItemSeed);
  } else {
    restoreLayer(navigation.route.value);
  }
  itemFilter.value = ui.value.itemFilter;
  // A jump from the build editor shows its item in the list.
  if (layerEditorUi.takeReveal(props.layer.id)) void showInList("items");
});

// The per-layer store remembers which half a phone showed, for a later remount.
watch(view, (next) => (ui.value.view = next));

// A nav pick can switch `props.layer` without remounting this component. Reset the local
// selection to the new layer's own state (and force a fresh blank form), so the previous
// layer's open draft does not linger into the new one. A traversal brings the route it
// landed on.
watch(
  () => props.layer.id,
  () => {
    dropSeeds();
    newItemCounter.value++;
    const routed = arrivingRoute;
    arrivingRoute = null;
    restoreLayer(routed ?? {});
  },
);

/** A seeded new-item draft: the blank draft *is* the point of the jump, so restoring whatever
 *  this layer had open before would throw it away. The per-layer memory is rewritten to match,
 *  since that is what a later remount restores from. */
function showNewItemSeed(seed: Item) {
  tab.value = "items";
  ui.value.section = "items";
  ui.value.item = "";
  writeRoute(
    { section: tabParam("items"), ...newDraftParams("items") },
    { transient: true },
  );
  const narrowedTo = [seed.filter, ...(seed.tags ?? [])]
    .filter(Boolean)
    .join(", ");
  showNotice(`New item, pre-filled for "${narrowedTo}"`);
}

// A seed sent while this editor is already showing. Registered after the layer watcher so a
// seed that arrives with a layer switch lands on the new layer's reset state. The sender has
// already confirmed any discard, through the selection change.
watch(layerEditorUi.newItemSeed, () => {
  const seed = layerEditorUi.takeNewItemSeed();
  if (!seed) return;
  for (const sibling of groupsOfTab(GROUPS.items.tab))
    selectedBySection[sibling] = null;
  showGroup("items");
  duplicateItemSeed.value = seed;
  newItemCounter.value++;
  showNewItemSeed(seed);
});

onUnmounted(() => {
  writeRoute(
    {
      item: null,
      bonus: null,
      filter: null,
      tag: null,
      preset: null,
      slot: null,
      sectionId: null,
      new: null,
      section: null,
      status: null,
      q: null,
    },
    { transient: true },
  );
});
</script>

<template>
  <div
    class="flex min-h-0 min-w-0 flex-1 flex-col"
    :class="formOnly ? 'p-1.5' : 'p-3'"
    data-undo-scope="editor"
  >
    <!-- Layer header strip -->
    <div
      v-if="!formOnly"
      class="mb-2 flex flex-none flow-wrap items-center gap-1.5"
    >
      <!-- With the actions in a menu, this row keeps the menu at its end and the tabs wrap
           below it. -->
      <div
        class="flex min-w-0 items-center gap-1.5"
        :class="layout.actions === 'menu' && 'w-full'"
      >
        <BaseCheckbox
          data-testid="layer-enabled"
          :model-value="props.layer.enabled"
          @update:model-value="
            (v) =>
              typeof v === 'boolean' &&
              layers.setLayerEnabled(props.layer.id, v)
          "
        />
        <strong class="min-w-0 truncate">{{ props.layer.name }}</strong>
        <span class="flex-none text-muted tabular-nums"
          >{{ entryCount }} entr{{ entryCount === 1 ? "y" : "ies" }}</span
        >
        <template v-if="layout.actions === 'menu'">
          <span class="flex-1"></span>
          <LayerActionsMenu
            :can-undo="canUndo"
            :can-redo="canRedo"
            :undo-label="undoLabel"
            :redo-label="redoLabel"
            :can-discard="Boolean(changedCount)"
            @undo="undo()"
            @redo="redo()"
            @export="showExport = true"
            @import="importOverlay"
            @discard="resetAll"
          />
        </template>
      </div>

      <span
        v-if="layout.actions === 'bar'"
        class="mx-1 h-4 w-px bg-line"
      ></span>

      <TabStrip>
        <TabButton
          v-for="entry in tabs"
          :key="entry.id"
          :active="tab === entry.id"
          :data-testid="entry.testid"
          @click="switchTab(entry.id)"
        >
          {{ entry.label }}
          <!-- Left out on a phone, so the four tabs fit one row. -->
          <span class="opacity-75 tabular-nums max-md:hidden">{{
            entry.count
          }}</span>
        </TabButton>
      </TabStrip>

      <span class="flex-1"></span>

      <BaseBadge v-if="changedCount" variant="edited"
        >{{ changedCount }} changed</BaseBadge
      >
      <BaseBadge v-if="errorCount" variant="error"
        >{{ errorCount }} error(s)</BaseBadge
      >
      <BaseBadge v-if="warnCount" variant="warn"
        >{{ warnCount }} warning(s)</BaseBadge
      >

      <span
        v-if="layout.actions === 'bar'"
        class="inline-flex flow-wrap gap-1.5 items-center text-lg"
      >
        <HistoryButtons
          testid="editor"
          :can-undo="canUndo"
          :can-redo="canRedo"
          :undo-label="undoLabel"
          :redo-label="redoLabel"
          @undo="undo()"
          @redo="redo()"
        />

        <span class="mx-1 h-4 w-px bg-line"></span>

        <IconButton
          title="Export…"
          data-testid="layer-export-toggle"
          @click="showExport = !showExport"
          ><Download
        /></IconButton>
        <IconButton
          title="Import"
          data-testid="layer-import"
          @click="overlayFileInput?.click()"
          ><Upload
        /></IconButton>
        <input
          ref="overlayFileInput"
          type="file"
          accept=".json"
          hidden
          @change="importOverlay"
        />

        <span class="mx-1 h-4 w-px bg-line"></span>

        <IconButton
          title="Discard changes"
          :disabled="!changedCount"
          @click="resetAll"
          ><RotateCcw
        /></IconButton>
      </span>
    </div>

    <!-- Disabled layer banner -->
    <div
      v-if="!props.layer.enabled && !formOnly"
      class="mb-2 rounded-md border border-warn/40 bg-warn/10 px-3 py-1.5 text-warn"
    >
      This layer is disabled; its changes are not currently applied to the
      build. Enable it to see its effects.
    </div>

    <p
      v-if="tabIsAdvanced && !formOnly"
      class="mb-2 flex items-center gap-1.5 text-warn"
      data-testid="advanced-tab-warning"
    >
      <TriangleAlert class="size-4 flex-none" />
      Editing these is an advanced feature and may break in future app versions.
    </p>

    <TransferEntryDialog
      v-if="transferGroup && selectedBySection[transferGroup]"
      :what="entryWhat(transferGroup, selectedBySection[transferGroup]!)"
      :targets="transferTargets"
      @pick="transferTo"
      @close="transferGroup = null"
    />

    <LayerExportModal
      v-if="showExport"
      v-model="exportTab"
      :overlay="overlay"
      @notice="showNotice"
      @close="showExport = false"
    />

    <TooltipImportModal
      v-if="showTooltipImport"
      :apply-target="applyTarget"
      @create="createFromTooltip"
      @apply="applyFromTooltip"
      @close="showTooltipImport = false"
    />
    <BaseModal
      v-if="showTooltipImport && !tooltipImportLoaded"
      title="Read an item from a tooltip"
      panel-class="w-[760px] max-w-[92vw]"
      @close="showTooltipImport = false"
    >
      <p class="p-4 text-muted">Loading…</p>
    </BaseModal>

    <LayerValidationDrawer
      v-if="findings.length && !formOnly"
      :findings="findings"
      @select="selectFinding"
      @fix="applyFix"
    />

    <div class="flex min-h-0 flex-1 flex-col items-stretch gap-3 lg:flex-row">
      <!-- Narrowed or collapsed, the list hands its width to the form beside it -- the same
           trade the build editor's rails offer. The gutter holds the toggle either way. A
           phone's list has the pane to itself, so it fills it and scrolls inside. Stacked on
           a tablet, the list is capped so the form below keeps most of the height, and the
           margin keeps a touch-sized toggle from poking past the page's edge. -->
      <div
        v-if="layout.list"
        class="flex min-h-0 items-stretch md:max-lg:mr-2 md:max-lg:max-h-[40%] [view-transition-name:rail-entries]"
        :class="[
          layout.form ? 'flex-none' : 'flex-1',
          entriesCollapsed && 'rounded-md border border-line bg-surface',
        ]"
        :style="entriesStyle"
        :data-testid="
          entriesCollapsed ? 'layer-entries-collapsed' : 'layer-entries-column'
        "
      >
        <LayerSlotOutline
          v-if="!entriesCollapsed && tab === 'slots'"
          ref="slotOutline"
          v-model:query="query"
          v-model:status-filter="statusFilter"
          :scroll-key="`${props.layer.id}:slots`"
          class="min-w-0 flex-1"
          :db="db"
          :overlay="overlay"
          :selected="outlineSelection"
          :status-filter-options="statusFilterOptions"
          :has-unsaved-draft="hasUnsavedDraft"
          @select="select"
          @create="createInOutline"
          @restore="restore"
          @move="moveInOutline"
        />
        <LayerEntryList
          v-else-if="!entriesCollapsed"
          ref="entryList"
          v-model:query="query"
          v-model:status-filter="statusFilter"
          v-model:item-filter="itemFilter"
          :scroll-key="`${props.layer.id}:${tab}`"
          class="min-w-0 flex-1"
          :rows="filtered"
          :categories="categoryOptions"
          :section="tab"
          :selected-key="selectedKey"
          :selected-kind="activeKind"
          :status-filter-options="statusFilterOptions"
          :has-unsaved-draft="hasUnsavedDraft"
          @select="select"
          @create="createEntry"
          @restore="restore"
        />
        <RailGutter
          v-if="layout.entriesRail"
          rail="layerEntries"
          side="left"
          label="the entry list"
          :collapsed="entriesCollapsed"
          :resizable="sideBySide"
        />
      </div>

      <div
        v-if="layout.form"
        class="min-w-0 flex-1 overflow-y-auto rounded-md border border-line bg-surface px-3 pb-3"
        data-testid="layer-form-pane"
      >
        <ItemForm
          v-if="activeGroup === 'items'"
          ref="form"
          :key="`item:${selectedKey ?? `__new__${newItemCounter}`}`"
          :source="selected"
          :duplicate-from="duplicateItemSeed"
          :status="selectedStatus"
          :db="db"
          :filters="filters"
          :all-bonus-ids="allBonusIds"
          :tags="tagList"
          :bonus-options="bonusOptions"
          :allocatable-ids="allocatableIds.items"
          :allocatable-bonus-ids="allocatableIds.bonuses"
          @save="onSave"
          @update:item="onUpdateItem"
          @delete="onDelete"
          @duplicate="duplicateItem"
          @revert="onRevert"
          @save-bonus="onSaveBonus"
          @delete-bonus="onDeleteBonus"
          @update-bonus="onUpdateBonus"
          @open-item="openItem"
          @open-filter="openFilter"
          @open-tag="openTag"
          @tooltip-import="showTooltipImport = !showTooltipImport"
        />
        <BonusForm
          v-else-if="activeGroup === 'bonuses'"
          ref="bonusForm"
          :key="`bonus:${selectedKey ?? `__new__${newItemCounter}`}`"
          :source="selectedBonus"
          :duplicate-from="duplicateBonusSeed"
          :status="selectedStatus"
          :db="db"
          :all-bonus-ids="allBonusIds"
          :bonus-options="bonusOptions"
          :allocatable-ids="allocatableIds.bonuses"
          @save="onSaveBonusTop"
          @update:bonus="onUpdateBonusTop"
          @delete="onDeleteBonusTop"
          @duplicate="duplicateBonus"
          @revert="onRevertBonusTop"
          @open-item="openItem"
        />
        <FilterForm
          v-else-if="activeGroup === 'filters'"
          ref="filterForm"
          :key="`filter:${selectedKey ?? `__new__${newItemCounter}`}`"
          :source="selectedFilter"
          :fixed-id="selectedFilterId"
          :status="selectedStatus"
          :db="db"
          :allocatable-ids="allocatableIds.filters"
          @save="onSaveFilter"
          @update:filter="onUpdateFilter"
          @delete="onDeleteFilter"
          @revert="onRevertFilter"
        />
        <TagForm
          v-else-if="activeGroup === 'tags'"
          ref="tagForm"
          :key="`tag:${selectedKey ?? `__new__${newItemCounter}`}`"
          :source="selectedTag"
          :fixed-id="selectedTagId"
          :status="selectedStatus"
          :db="db"
          :taken-ids="takenTags"
          @save="onSaveTag"
          @update:tag="onUpdateTag"
          @delete="onDeleteTag"
          @revert="onRevertTag"
        />
        <SectionForm
          v-else-if="activeGroup === 'sections'"
          ref="sectionForm"
          :key="`section:${selectedKey ?? `__new__${newItemCounter}`}`"
          :source="selectedSection"
          :status="selectedStatus"
          :db="db"
          :allocatable-ids="allocatableIds.sections"
          @save="onSaveSection"
          @update:section="onUpdateSection"
          @delete="onDeleteSection"
          @revert="onRevertSection"
          @open-slot="(id) => jumpTo('slots', id)"
          @open-preset="(id) => jumpTo('sectionPresets', id)"
        />
        <SlotForm
          v-else-if="activeGroup === 'slots'"
          ref="slotForm"
          :key="`slot:${selectedKey ?? `__new__${newItemCounter}`}`"
          :source="selectedSlot"
          :duplicate-from="duplicateSlotSeed"
          :default-section="newEntrySection"
          :status="selectedStatus"
          :db="db"
          :allocatable-ids="allocatableIds.slots"
          @save="onSaveSlot"
          @update:slot="onUpdateSlot"
          @delete="onDeleteSlot"
          @duplicate="duplicateSlot"
          @revert="onRevertSlot"
        />
        <PresetForm
          v-else
          ref="presetForm"
          :key="`preset:${selectedKey ?? `__new__${newItemCounter}`}`"
          :source="selectedPreset"
          :duplicate-from="duplicatePresetSeed"
          :default-section="newEntrySection"
          :status="selectedStatus"
          :db="db"
          :allocatable-ids="allocatableIds.sectionPresets"
          @save="onSavePreset"
          @update:preset="onUpdatePreset"
          @delete="onDeletePreset"
          @revert="onRevertPreset"
        />
      </div>
    </div>
  </div>
</template>
