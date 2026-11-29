<script setup lang="ts">
// Editing form for one item. Hybrid approach:
// - Existing items (source != null): live edits, changes emit immediately
// - New items (source == null): explicit Save button, draft until name is finalized
import { ref, computed, watch } from "vue";
import ItemBonuses from "./ItemBonuses.vue";
import BuildParamInput from "./BuildParamInput.vue";
import TokenInput from "../ui/TokenInput.vue";
import CreatableComboBox from "../ui/CreatableComboBox.vue";
import OptionRow from "../ui/OptionRow.vue";
import ComboBox from "../ui/ComboBox.vue";
import StatValueInput from "./StatValueInput.vue";
import StatRowList from "./StatRowList.vue";
import DynamicStatRowList from "./DynamicStatRowList.vue";
import IconButton from "../ui/IconButton.vue";
import ListAddRow from "../ui/ListAddRow.vue";
import RepeatableRows from "../ui/RepeatableRows.vue";
import { Plus, ScanText, Trash } from "@lucide/vue";
import BaseInput from "../ui/BaseInput.vue";
import DraftFormBar, { type FormBarAction } from "../ui/DraftFormBar.vue";
import FormField from "../ui/FormField.vue";
import FormGrid from "../ui/FormGrid.vue";
import BaseLink from "../ui/BaseLink.vue";
import IdField from "../ui/IdField.vue";
import OcrTextField from "../ui/OcrTextField.vue";
import { gameIdFrom } from "../../lib/ocr-paste";
import FormSection from "../ui/FormSection.vue";
import { NW_SCHEMA } from "../../data/data";
import * as viewport from "../../stores/viewport";
import { findParamSlot } from "../../lib/build-path";
import * as catalog from "../../data/catalog";
import type { EntryStatus } from "../../data/catalog";
import { useEditorDraft } from "../../composables/useEditorDraft";
import { reorderIndex } from "../../composables/useDragAndDrop";
import { statPickerOptions } from "../../lib/format";
import type {
  Item,
  Db,
  Bonus,
  BonusOption,
  BuildParameterSlot,
} from "../../types";
import { INSIGNIA_SHAPES } from "../../types";
import { QUALITIES, qualityColor, toneStyle } from "../../lib/item-quality";
import {
  buildDraft,
  toItem,
  diffLabel,
  hasDescription,
  hasInlineRepetition,
  FIELD_GROUPS,
  type ItemDraft,
  type ItemDraftContext,
  type FieldGroup,
} from "../../lib/item-draft";
import { settingGroups } from "../../lib/bonus-values-draft";
import BonusValuesFields from "./BonusValuesFields.vue";
import BaseCheckbox from "../ui/BaseCheckbox.vue";
import { showAllFields } from "../../stores/itemFormFields";
import FormSectionDescription from "../ui/FormSectionDescription.vue";

const props = withDefaults(
  defineProps<{
    /** The item being edited, or null for a brand-new one. */
    source?: Item | null;
    /** Seed values for a brand-new draft, copied from an existing item ("Duplicate").
     *  Ignored once `source` is set: only meaningful while creating a new item. */
    duplicateFrom?: Item | null;
    status?: EntryStatus;
    db: Db;
    filters?: string[];
    /** Every known bonus id, forwarded to ItemBonuses for id-collision avoidance. */
    allBonusIds?: string[];
    tags?: readonly string[];
    /** Every known bonus, forwarded to ItemBonuses for its pickers. */
    bonusOptions?: BonusOption[];
    allocatableIds?: string[];
    /** Bonus id pool, forwarded to ItemBonuses for new bonuses. */
    allocatableBonusIds?: string[];
  }>(),
  {
    source: null,
    duplicateFrom: null,
    status: "base",
    filters: () => [],
    allBonusIds: () => [],
    tags: () => [],
    bonusOptions: () => [],
    allocatableIds: () => [],
    allocatableBonusIds: () => [],
  },
);

const emit = defineEmits<{
  /** Emitted on every change for existing items (debounced). */
  "update:item": [payload: { item: Item; label: string }];
  /** Emitted on Save click for new items. */
  save: [payload: { item: Item }];
  delete: [];
  duplicate: [];
  revert: [];
  "save-bonus": [payload: { id: string; bonus: Bonus }];
  "delete-bonus": [id: string];
  "update-bonus": [payload: { id: string; bonus: Bonus }];
  "open-item": [itemId: string];
  /** Opens this item's category in the Vocabulary tab. */
  "open-filter": [filter: string];
  /** Opens one of this item's tags in the Vocabulary tab, to give it a label. */
  "open-tag": [tag: string];
  "tooltip-import": [];
}>();

/** Screenshot import is left off on a phone: game screenshots live on the computer the game
 *  runs on, and reading one is heavy work for a phone. */
const barActions = computed<FormBarAction[]>(() =>
  viewport.isPhone.value
    ? []
    : [
        {
          key: "tooltip-import",
          title: "From screenshot",
          icon: ScanText,
          testid: "tooltip-import-toggle",
          run: () => emit("tooltip-import"),
        },
      ],
);

// --- Common ---------------------------------------------------------------------------

function computeId(local: ItemDraft): string {
  return local.name.trim()
    ? catalog.nextId(
        local.name.trim(),
        props.allocatableIds.length
          ? props.allocatableIds
          : props.db.items.map((i) => i.id),
        "item",
      )
    : "";
}

/** The class vocabulary these checkboxes offer: every distinct value the catalog publishes
 * at `class`, labeled by the item that publishes it. A class param's options are still
 * honored as a fallback, so an overlay declaring the older param-based shape keeps working.
 * Blank values are dropped either way; "no class at all" is not a restriction. */
const classSlot = computed(() => findParamSlot(props.db.slots, "class"));
/** This saved item's tags with no label yet, each linked to its form. A new item's draft would
 *  be discarded by the jump, so it offers none until saved. */
const unlabeledTags = computed(() => {
  if (!props.source) return [];
  return draft.value.tags.filter((tag) => !props.db.tagLabels.has(tag));
});

/** Each known tag, read by its declared label where it has one, else by itself. */
const tagOptions = computed(() =>
  props.tags.map((tag) => ({
    value: tag,
    label: props.db.tagLabels.get(tag) ?? tag,
  })),
);
/** Each known filter, likewise. */
const filterOptions = computed(() =>
  props.filters.map((filter) => ({
    value: filter,
    label: props.db.filterLabels.get(filter) ?? filter,
  })),
);
/** `replacedBy` candidates. This item is left out: a self-reference is a lint error. */
const replacementOptions = computed(() => [
  { value: "", label: "- not replaced -" },
  ...props.db.items
    .filter((item) => item.id !== props.source?.id)
    .map((item) => ({ value: item.id, label: `${item.name} (${item.id})` }))
    .sort((a, b) => a.label.localeCompare(b.label)),
]);

const classes = computed(() => {
  const byValue = new Map<string, string>();
  for (const option of classSlot.value?.options ?? []) {
    if (option.value) byValue.set(option.value, option.label);
  }
  for (const item of props.db.items) {
    const value = item.publishes?.class;
    if (typeof value === "string" && value) byValue.set(value, item.name);
  }
  return [...byValue].map(([value, label]) => ({ value, label }));
});

// Off the composed catalog, so a layer-authored param can be seeded by `defaultParams`
// exactly like a shipped one.
const buildParamSlots = computed(() =>
  props.db.slots.filter(
    (slot): slot is BuildParameterSlot => slot.type === "build_parameter",
  ),
);
/** A shared input is the player's to set on its readers' rows, so no item seeds it. */
const defaultParamSlotOptions = computed(() =>
  buildParamSlots.value
    .filter((slot) => !slot.sharedInput)
    .map((slot) => ({
      value: slot.id,
      label: slot.label,
    })),
);
function slotForDefaultParam(slotId: string): BuildParameterSlot | undefined {
  return buildParamSlots.value.find((slot) => slot.id === slotId);
}

/** What a blank field resolves to: the filter's own default, or unlimited. */
const maxCopiesHint = computed(() => {
  const fallback =
    props.db.filterDefaults[draft.value.filter.trim()]?.defaultMaxCopies;
  return fallback === undefined ? "unlimited" : `${fallback} for this category`;
});

/** The id `toItem` writes: the source's own once one exists, otherwise whatever `computeId`
 *  works out from the draft's current name. */
function itemId(local: ItemDraft): string {
  return props.source?.id ?? computeId(local);
}

/** The item builds migrate onto: the end of the chain `replacedBy` starts. */
function replacementItem(local: ItemDraft): Item | null {
  const target = local.replacedBy.trim();
  return props.db.replacementFor(target) ?? props.db.get(target);
}

function draftContext(local: ItemDraft): ItemDraftContext {
  return {
    id: itemId(local),
    replacementBonusIds: replacementItem(local)?.bonuses ?? [],
  };
}

function save() {
  error.value = "";
  const item = toItem(draft.value, draftContext(draft.value));
  if (!item.name) {
    error.value = "The item needs a name.";
    return;
  }
  if (!item.filter) {
    error.value = "The item needs a category, or no slot can hold it.";
    return;
  }
  emit("save", { item });
}

/** Merge item-shaped values, currently the ones read off a tooltip screenshot, into the
 *  open draft. Imperative rather than a prop: the tooltip window is a sibling of this form, and
 *  routing its values through the layer overlay would reach a saved item but never an unsaved
 *  new draft, which is exactly the state the screenshot flow starts from. The draft watcher
 *  takes it from here, so the merge debounces out as an ordinary edit and joins undo like one.
 *
 *  The name and stats overwrite what is there: taking the screenshot's value is the point.
 *  `gameIds` appends instead, since one item legitimately carries several. */
function applyPatch(patch: Partial<Item>) {
  const statKeys = new Set<string>(NW_SCHEMA.statKeys);
  for (const [key, value] of Object.entries(patch)) {
    if (key === "name") {
      draft.value.name = String(value);
    } else if (key === "gameIds") {
      const added = (value as string[]).filter(
        (id) => !draft.value.gameIds.includes(id),
      );
      if (added.length)
        draft.value.gameIds = [...draft.value.gameIds, ...added];
    } else if (statKeys.has(key)) {
      const row = draft.value.stats.find((stat) => stat.key === key);
      if (row) row.value = value as number;
      else draft.value.stats.push({ key, value: value as number });
    }
  }
}

defineExpose({ applyPatch });

function addStat() {
  draft.value.stats.push({ key: "", value: 0 });
}
function removeStat(index: number) {
  draft.value.stats.splice(index, 1);
}

/** Each option carries its own tone, so the menu previews the palette. */
const qualityOptions = QUALITIES.map((q) => ({
  value: q.id,
  label: q.label,
  style: toneStyle(q.id),
}));

const shapeOptions = INSIGNIA_SHAPES.map((shape) => ({
  value: shape,
  label: shape,
}));

/** The empty row is "universal", so a slot cannot be both universal and shaped. */
const slotShapeOptions = [{ value: "", label: "universal" }, ...shapeOptions];

/** A universal slot's preference. A fixed slot grants no preferred bonus. */
const preferredOptions = [
  { value: "", label: "- no preference -" },
  ...shapeOptions,
];

const recipeOptions = [
  { value: "", label: "- pick a shape -" },
  ...shapeOptions,
];

/** Insignia that do not themselves declare a pairing, narrowed to this item's shape once one
 *  is chosen. A pairing across shapes is an authoring error `validate` rejects. */
const preferredVariantOptions = computed(() => [
  { value: "", label: "- no preferred item -" },
  ...props.db.items
    .filter(
      (item) =>
        item.insigniaShape &&
        !item.preferredVariant &&
        item.id !== props.source?.id &&
        (!draft.value.insigniaShape ||
          item.insigniaShape === draft.value.insigniaShape),
    )
    .map((item) => ({ value: item.id, label: `${item.name} (${item.id})` }))
    .sort((a, b) => a.label.localeCompare(b.label)),
]);

function addInsigniaSlot() {
  draft.value.insigniaSlots.push({ shape: "", preferred: "" });
}

function removeInsigniaSlot(index: number) {
  draft.value.insigniaSlots.splice(index, 1);
}

function addRecipeShape() {
  draft.value.insigniaRecipe.push("");
}

function removeRecipeShape(index: number) {
  draft.value.insigniaRecipe.splice(index, 1);
}

function addReplacedByValue() {
  draft.value.replacedByValues.push({ stat: "", value: null });
}

function removeReplacedByValue(index: number) {
  draft.value.replacedByValues.splice(index, 1);
}

function addDynamicStat() {
  draft.value.dynamicStats.push({
    stat: "",
    min: null,
    max: null,
    default: null,
    label: "",
  });
}
function removeDynamicStat(index: number) {
  draft.value.dynamicStats.splice(index, 1);
}

function addPublishes() {
  draft.value.publishes.push({ path: "", value: "" });
}
function removePublishes(index: number) {
  draft.value.publishes.splice(index, 1);
}

function addDefaultParam() {
  draft.value.defaultParams.push({ slotId: "", value: "" });
}
function removeDefaultParam(index: number) {
  draft.value.defaultParams.splice(index, 1);
}

// Description and inline repetition are single field groups rather than arrays, so
// "added"/"removed" is tracked as its own flag instead of splicing a list (`hasDescription`/
// `hasInlineRepetition`, from item-draft.ts). Both start active whenever the source item
// already carries values for them. Dynamic stats, like Stats below, are a plain repeatable
// list instead, no separate group toggle.

// Built separately from `useEditorDraft`'s own draft below rather than read off it: these
// flags need a value before that call exists, and `onRebuild` keeps them in sync afterward.
const initialDraft = buildDraft(props.source ?? props.duplicateFrom);
const descriptionActive = ref(hasDescription(initialDraft));
const repetitionActive = ref(hasInlineRepetition(initialDraft));

// Existing items: live edits. New items: draft until Save.
const isNew = computed(() => !props.source);

const { draft, error, dirty, displayId } = useEditorDraft<
  Item,
  ItemDraft,
  Item
>({
  source: () => props.source,
  isNew,
  buildDraft: (source) => buildDraft(source ?? props.duplicateFrom),
  toEntity: (local) => toItem(local, draftContext(local)),
  diffLabel,
  hasContent: (d) => Boolean(d.name || d.stats.length),
  emit: (item, label) => emit("update:item", { item, label }),
  displayId: {
    sourceId: () => props.source?.id,
    computeId,
  },
  onRebuild: (d) => {
    descriptionActive.value = hasDescription(d);
    repetitionActive.value = hasInlineRepetition(d);
  },
  draftNoun: "item",
});

/** The settings of the bonuses a replacement seed can land on. */
const replacementGroups = computed(() =>
  settingGroups(replacementItem(draft.value)?.bonuses ?? [], props.db),
);

/** The stats a carried value can land on: the replacement's dynamic stats. */
const carriedStatOptions = computed(() => {
  const declared = new Set(
    (replacementItem(draft.value)?.dynamicStats ?? []).map((c) => c.stat),
  );
  return statPickerOptions.filter((option) => declared.has(option.value));
});

/** Shown while the replacement takes something, or the draft still carries a stale seed. */
const showsCarried = computed(
  () =>
    Boolean(draft.value.replacedBy) &&
    (carriedStatOptions.value.length > 0 ||
      replacementGroups.value.length > 0 ||
      draft.value.replacedByValues.length > 0),
);

// Draft undo/redo (new-item history) replaces `draft.value` wholesale, bypassing the
// add/remove handlers below, so resurface the group automatically whenever its fields come
// back populated so a redo of "add" doesn't leave the fields hidden behind a stale flag.
// Never flips a flag to false itself; only the explicit remove handlers do that.
watch(
  () => [draft.value.shortDescription, draft.value.longDescription],
  () => {
    if (hasDescription(draft.value)) descriptionActive.value = true;
  },
);
watch(
  () => [
    draft.value.repetitionMin,
    draft.value.repetitionMax,
    draft.value.repetitionDefault,
    draft.value.repetitionPriority,
  ],
  () => {
    if (hasInlineRepetition(draft.value)) repetitionActive.value = true;
  },
);

function addDescription() {
  descriptionActive.value = true;
}
function removeDescription() {
  draft.value.shortDescription = "";
  draft.value.longDescription = "";
  descriptionActive.value = false;
}

function addInlineRepetition() {
  repetitionActive.value = true;
}
function removeInlineRepetition() {
  draft.value.repetitionMin = null;
  draft.value.repetitionMax = null;
  draft.value.repetitionDefault = null;
  draft.value.repetitionPriority = null;
  draft.value.repetitionLabel = "";
  repetitionActive.value = false;
}

function attachBonus(id: string) {
  if (draft.value.bonuses.includes(id)) return;
  draft.value.bonuses = [...draft.value.bonuses, id];
}

function detachBonus(id: string) {
  draft.value.bonuses = draft.value.bonuses.filter(
    (bonusId: string) => bonusId !== id,
  );
}

/** Reorders `draft.bonuses`. `to` is a pre-removal gap index, matching the drop list. */
function moveBonus(from: number, to: number) {
  const ids = draft.value.bonuses;
  if (from < 0 || from >= ids.length) return;
  const insertAt = reorderIndex(from, Math.max(0, Math.min(ids.length, to)));
  if (insertAt === from) return;
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(insertAt, 0, moved);
  draft.value.bonuses = next;
}

// --- which field groups this item is offered ---------------------------------------------
// A filter's `fields` says which field groups its items are authored with. `FIELD_GROUPS`
// lives in item-draft.ts; the reactive gating stays here.

/** Fields some filter claims; a field outside this set is offered everywhere. */
const gatedFields = computed(() => {
  const gated = new Set<string>();
  for (const fields of Object.values(props.db.filterFields))
    for (const field of fields) gated.add(field);
  return gated;
});

const claimedFields = computed(
  () => new Set<string>(props.db.filterFields[draft.value.filter.trim()] ?? []),
);

/** Read off the draft, not `props.source`, so a value typed a moment ago counts too. */
function carriesField(field: string): boolean {
  const local = draft.value;
  switch (field) {
    case "tags":
      return local.tags.length > 0;
    case "gameIds":
      return local.gameIds.length > 0;
    case "shortDescription":
    case "longDescription":
      return descriptionActive.value;
    case "allowedClass":
      return local.allowedClass.length > 0;
    case "inlineRepetition":
      return repetitionActive.value;
    case "insigniaShape":
      return local.insigniaShape !== "";
    case "preferredVariant":
      return local.preferredVariant !== "";
    case "insigniaSlots":
      return local.insigniaSlots.length > 0;
    case "insigniaRecipe":
      return local.insigniaRecipe.length > 0;
    case "dynamicStats":
      return local.dynamicStats.length > 0;
    case "bonuses":
      return local.bonuses.length > 0;
    case "defaultParams":
      return local.defaultParams.length > 0;
    case "publishes":
      return local.publishes.length > 0;
    case "hideFromPicker":
      return local.hideFromPicker;
    case "replacedBy":
      return local.replacedBy !== "";
    default:
      return false;
  }
}

/** `carriesField` keeps a mis-authored filter declaration from hiding existing data. */
function showsGroup(group: FieldGroup): boolean {
  if (showAllFields.value) return true;
  const fields: readonly string[] = FIELD_GROUPS[group];
  if (!fields.some((field) => gatedFields.value.has(field))) return true;
  return fields.some(
    (field) => claimedFields.value.has(field) || carriesField(field),
  );
}
</script>

<template>
  <div>
    <DraftFormBar
      noun="item"
      :title="draft.name || 'New item'"
      :status="status"
      :dirty="dirty"
      :is-new="isNew"
      :has-source="Boolean(source)"
      can-duplicate
      :error="error"
      duplicate-testid="duplicate-item"
      :extra-actions="barActions"
      @save="save"
      @revert="$emit('revert')"
      @duplicate="$emit('duplicate')"
      @delete="$emit('delete')"
    >
      <template #before-actions>
        <BaseCheckbox
          v-model="showAllFields"
          inline
          data-testid="show-all-fields"
        >
          Show all fields
        </BaseCheckbox>
      </template>
    </DraftFormBar>

    <FormSection>Identification</FormSection>
    <FormGrid class="mb-2">
      <FormField label="Name" class="min-w-60 flex-1">
        <OcrTextField
          v-model="draft.name"
          :rows="1"
          class="w-full"
          type="input"
          single-line
          data-testid="item-name-input"
        />
      </FormField>
      <IdField :id="displayId" label="Id" :existing="Boolean(source)" />
      <FormField label="Category">
        <CreatableComboBox
          v-model="draft.filter"
          :options="filterOptions"
          testid="item-filter-input"
          show-empty-option
          show-value
        />
        <BaseLink
          v-if="draft.filter.trim()"
          data-testid="edit-filter-link"
          @click="$emit('open-filter', draft.filter.trim())"
          >edit category</BaseLink
        >
      </FormField>
      <FormField label="Quality">
        <ComboBox
          class="w-36"
          data-testid="item-quality"
          :options="qualityOptions"
          show-empty-option
          :model-value="draft.quality"
          :tone="qualityColor(draft.quality)"
          @update:model-value="(v) => (draft.quality = v)"
        >
          <template #option="{ option }">
            <span class="text-(--tone)" :style="option.style">{{
              option.label
            }}</span>
          </template>
        </ComboBox>
      </FormField>
      <FormField label="Max copies (0 = unlimited)">
        <BaseInput
          v-model.number="draft.maxCopies"
          :placeholder="maxCopiesHint"
          class="w-full"
          data-testid="item-max-copies"
          type="number"
          min="0"
        />
      </FormField>
    </FormGrid>

    <FormGrid v-if="showsGroup('tags')" class="mb-2" data-testid="group-tags">
      <FormField label="Tags" class="min-w-80 flex-1">
        <TokenInput
          v-model="draft.tags"
          :options="tagOptions"
          show-value
          placeholder="Add a tag…"
          data-testid="item-tags-input"
        >
          <template #option="{ option }">
            <OptionRow :option="option" />
          </template>
        </TokenInput>
        <p
          v-if="unlabeledTags.length"
          class="text-muted"
          data-testid="unlabeled-tags"
        >
          No label yet:
          <template v-for="(tag, index) in unlabeledTags" :key="tag">
            <BaseLink
              data-testid="label-tag-link"
              @click="$emit('open-tag', tag)"
              >{{ tag }}</BaseLink
            >{{ index < unlabeledTags.length - 1 ? ", " : "" }}
          </template>
        </p>
      </FormField>
    </FormGrid>

    <FormGrid
      v-if="showsGroup('gameIds')"
      class="mb-2"
      data-testid="group-game-ids"
    >
      <FormField label="Internal game IDs" class="min-w-80 flex-1">
        <TokenInput
          v-model="draft.gameIds"
          :placeholder="
            viewport.isPhone.value
              ? 'Add an ID...'
              : 'Add an ID, or paste a screenshot...'
          "
          :from-image="gameIdFrom"
          data-testid="item-gameids-input"
        />
      </FormField>
    </FormGrid>

    <template v-if="showsGroup('description')">
      <FormSection data-testid="group-description"
        >Description

        <IconButton
          v-if="descriptionActive"
          title="Remove description"
          data-testid="remove-item-description"
          @click="removeDescription"
          ><Trash
        /></IconButton>
      </FormSection>
      <div class="flex items-center gap-1.5 mb-2">
        <IconButton
          v-if="!descriptionActive"
          title="Add description"
          data-testid="add-item-description"
          @click="addDescription"
          ><Plus
        /></IconButton>

        <div
          v-if="descriptionActive"
          data-testid="item-description-fields"
          class="flex-1"
        >
          <FormGrid class="mb-2">
            <FormField
              label="Short description, shown in the stat summary"
              class="w-full flex-1"
            >
              <OcrTextField
                v-model="draft.shortDescription"
                :rows="2"
                single-line
                class="flex-1 w-full"
                data-testid="item-short-description-input"
              />
            </FormField>
          </FormGrid>

          <FormGrid class="mb-2">
            <FormField
              label="Long description, shown in the hover card"
              class="min-w-80 flex-1"
            >
              <OcrTextField
                v-model="draft.longDescription"
                :rows="5"
                data-testid="item-long-description-input"
              />
            </FormField>
          </FormGrid>
        </div>
      </div>
    </template>

    <template v-if="showsGroup('allowedClass')">
      <FormSection data-testid="group-allowed-class"
        >Class restrictions</FormSection
      >
      <div class="mb-1.5 flex flow-wrap gap-x-3 gap-y-0.5">
        <BaseCheckbox
          v-for="cls in classes"
          :key="cls.value"
          v-model="draft.allowedClass"
          :value="cls.value"
        >
          {{ cls.label }}
        </BaseCheckbox>
      </div>
    </template>

    <template v-if="showsGroup('inlineRepetition')">
      <FormSection data-testid="group-inline-repetition"
        >Inline repetition</FormSection
      >
      <FormSectionDescription
        >For boons, leveling attribute scores, and other point assignment
        slots.</FormSectionDescription
      >
      <div class="flex flex-col items-start gap-1.5 mb-2">
        <IconButton
          v-if="!repetitionActive"
          title="Add inline repetition"
          data-testid="add-inline-repetition"
          @click="addInlineRepetition"
          ><Plus
        /></IconButton>
        <IconButton
          v-else
          title="Remove inline repetition"
          data-testid="remove-inline-repetition"
          @click="removeInlineRepetition"
          ><Trash
        /></IconButton>
        <FormGrid
          v-if="repetitionActive"
          class="w-full"
          data-testid="inline-repetition-fields"
        >
          <FormField label="Min">
            <BaseInput
              v-model.number="draft.repetitionMin"
              class="w-full"
              type="number"
            />
          </FormField>
          <FormField label="Max">
            <BaseInput
              v-model.number="draft.repetitionMax"
              class="w-full"
              type="number"
            />
          </FormField>
          <FormField label="Default">
            <BaseInput
              v-model.number="draft.repetitionDefault"
              class="w-full"
              type="number"
            />
          </FormField>
          <FormField label="Priority">
            <BaseInput
              v-model.number="draft.repetitionPriority"
              class="w-full"
              type="number"
            />
          </FormField>
          <FormField label="Label (optional)">
            <BaseInput
              v-model="draft.repetitionLabel"
              class="w-40"
              type="text"
              data-testid="inline-repetition-label-input"
            />
          </FormField>
        </FormGrid>
      </div>
    </template>

    <template v-if="showsGroup('insignia')">
      <FormSection data-testid="group-insignia">Insignia</FormSection>
      <div
        class="mb-1.5 flex items-center gap-x-4 gap-y-1.5 max-md:flex-col max-md:items-stretch md:flex-wrap"
      >
        <FormField label="Insignia shape">
          <ComboBox
            class="md:w-44"
            data-testid="item-insignia-shape"
            :options="recipeOptions"
            :model-value="draft.insigniaShape"
            @update:model-value="(v) => (draft.insigniaShape = v)"
          />
        </FormField>
        <FormField label="Preferred version">
          <ComboBox
            class="md:w-80"
            data-testid="item-preferred-variant"
            :options="preferredVariantOptions"
            :model-value="draft.preferredVariant"
            @update:model-value="(v) => (draft.preferredVariant = v)"
          />
        </FormField>
      </div>
    </template>

    <template v-if="showsGroup('insigniaSlots')">
      <FormSection data-testid="group-insignia-slots"
        >Insignia slots</FormSection
      >

      <RepeatableRows
        :rows="draft.insigniaSlots"
        row-class="insignia-slot-row mb-1"
        labeled-fields
        add-label="Add insignia slot"
        remove-label="Remove insignia slot"
        add-testid="item-add-insignia-slot"
        @add="addInsigniaSlot"
        @remove="removeInsigniaSlot"
      >
        <template #lead="{ row, index }">
          <FormField :label="`Slot ${index + 1} shape`">
            <ComboBox
              class="w-full md:w-44"
              :data-testid="`item-insignia-slot-${index}`"
              :options="slotShapeOptions"
              :model-value="row.shape"
              phone-screen
              :screen-label="`Slot ${index + 1} shape`"
              @update:model-value="(v) => (row.shape = v)"
            />
          </FormField>
        </template>
        <template #row="{ row, index }">
          <FormField
            v-if="!row.shape || row.preferred"
            label="Prefers"
            class="w-full md:w-auto"
          >
            <ComboBox
              class="w-full md:w-44"
              phone-screen
              screen-label="Prefers"
              :data-testid="`item-insignia-slot-preferred-${index}`"
              :options="preferredOptions"
              :model-value="row.preferred"
              @update:model-value="(v) => (row.preferred = v)"
            />
          </FormField>
          <span v-if="row.shape && row.preferred" class="text-danger">
            A fixed slot cannot grant a preferred bonus.
          </span>
        </template>
      </RepeatableRows>
    </template>

    <template v-if="showsGroup('insigniaRecipe')">
      <FormSection data-testid="group-insignia-recipe"
        >Insignia bonus</FormSection
      >
      <RepeatableRows
        :rows="draft.insigniaRecipe"
        row-class="insignia-recipe-row mb-1 flex items-center gap-1.5"
        add-label="Add recipe shape"
        remove-label="Remove recipe shape"
        add-testid="item-add-recipe-shape"
        @add="addRecipeShape"
        @remove="removeRecipeShape"
      >
        <template #row="{ row: shape, index }">
          <FormField :label="`Recipe shape ${index + 1}`">
            <ComboBox
              class="w-44"
              :data-testid="`item-insignia-recipe-${index}`"
              :options="recipeOptions"
              :model-value="shape"
              @update:model-value="(v) => (draft.insigniaRecipe[index] = v)"
            />
          </FormField>
        </template>
        <template #empty>
          <span class="text-muted">
            Insignia shapes that define this bonus.
          </span>
        </template>
      </RepeatableRows>
    </template>

    <FormSection>Stats</FormSection>
    <StatRowList :rows="draft.stats" @add="addStat" @remove="removeStat" />

    <template v-if="showsGroup('dynamicStats')">
      <FormSection data-testid="group-dynamic-stats">Dynamic stats</FormSection>
      <FormSectionDescription
        >Stats whose value is typed per build.</FormSectionDescription
      >
      <DynamicStatRowList
        :rows="draft.dynamicStats"
        @add="addDynamicStat"
        @remove="removeDynamicStat"
      />
    </template>

    <template v-if="showsGroup('bonuses')">
      <ItemBonuses
        :attached-bonus-ids="draft.bonuses"
        :item-name="draft.name"
        :item-id="source?.id"
        :db="db"
        :all-bonus-ids="allBonusIds"
        :bonus-options="bonusOptions"
        :allocatable-ids="props.allocatableBonusIds"
        @save-bonus="$emit('save-bonus', $event)"
        @delete-bonus="$emit('delete-bonus', $event)"
        @update-bonus="$emit('update-bonus', $event)"
        @detach-bonus="detachBonus"
        @attach-bonus="attachBonus"
        @move-bonus="({ from, to }) => moveBonus(from, to)"
        @open-item="$emit('open-item', $event)"
      />
    </template>

    <template v-if="showsGroup('defaultParams')">
      <FormSection data-testid="group-default-params"
        >Default build parameters</FormSection
      >
      <FormSectionDescription>
        Applied once when this item is picked.
      </FormSectionDescription>
      <RepeatableRows
        :rows="draft.defaultParams"
        row-class="default-param-row mb-1"
        add-label="Add default build parameter"
        remove-label="Remove default build parameter"
        @add="addDefaultParam"
        @remove="removeDefaultParam"
      >
        <template #lead="{ row }">
          <ComboBox
            class="w-full md:w-52"
            :model-value="row.slotId"
            :options="defaultParamSlotOptions"
            placeholder="- pick a build parameter -"
            phone-screen
            screen-label="Build parameter"
            @update:model-value="(v) => (row.slotId = v)"
          />
        </template>
        <template #row="{ row }">
          <BuildParamInput
            v-if="slotForDefaultParam(row.slotId)"
            v-model="row.value"
            :slot-def="slotForDefaultParam(row.slotId)!"
            phone-screen
            >{{ slotForDefaultParam(row.slotId)?.label }}</BuildParamInput
          >
        </template>
      </RepeatableRows>
    </template>

    <template v-if="showsGroup('publishes')">
      <FormSection data-testid="group-publishes"
        >Published build parameters</FormSection
      >
      <FormSectionDescription>
        Applied while this item is equipped.
      </FormSectionDescription>
      <RepeatableRows
        :rows="draft.publishes"
        row-class="publishes-row mb-1"
        add-label="Add published value"
        remove-label="Remove published value"
        @add="addPublishes"
        @remove="removePublishes"
      >
        <template #lead="{ row, index }">
          <BaseInput
            v-model="row.path"
            class="w-full md:w-52"
            type="text"
            placeholder="Context path, e.g. class"
            aria-label="Context path"
            :data-testid="`publishes-path-${index}`"
          />
        </template>
        <template #row="{ row, index }">
          <BaseInput
            v-model="row.value"
            class="w-full md:w-52"
            aria-label="Value"
            type="text"
            placeholder="Value"
            :data-testid="`publishes-value-${index}`"
          />
        </template>
      </RepeatableRows>
    </template>

    <template v-if="showsGroup('retirement')">
      <FormSection data-testid="group-retirement">Retirement</FormSection>
      <FormSectionDescription>
        A retired item leaves the pickers; builds still holding it keep working
        and are offered its replacement.
      </FormSectionDescription>
      <div
        class="mb-1.5 flex items-center gap-x-4 gap-y-1.5 max-md:flex-col max-md:items-stretch md:flex-wrap"
      >
        <BaseCheckbox
          v-model="draft.hideFromPicker"
          data-testid="item-hide-from-picker"
        >
          Retire item
        </BaseCheckbox>
        <div class="flex flex-1 items-center gap-1.5 md:min-w-80">
          <span class="whitespace-nowrap text-muted">Replaced by</span>
          <ComboBox
            class="min-w-0 flex-1"
            data-testid="item-replaced-by"
            :options="replacementOptions"
            :model-value="draft.replacedBy"
            @update:model-value="(v) => (draft.replacedBy = v)"
          />
        </div>
        <BaseCheckbox
          v-model="draft.replacedByAuto"
          :disabled="!draft.replacedBy"
          data-testid="item-replaced-by-auto"
        >
          Apply automatically
        </BaseCheckbox>
      </div>
      <FormSectionDescription v-if="draft.replacedBy && draft.replacedByAuto">
        Builds move onto the replacement without being asked, so keep this for a
        rename or another swap that changes no stats.
      </FormSectionDescription>

      <!-- What a build accepting the update starts on, nested under the replacement. -->
      <div
        v-if="showsCarried"
        class="mb-1.5 border-l-1 border-line pl-3 md:ml-1"
        data-testid="item-carried"
      >
        <FormSectionDescription>
          Carried into the replacement when a build moves onto it, unless the
          build already sets it.
        </FormSectionDescription>
        <template
          v-if="carriedStatOptions.length || draft.replacedByValues.length"
        >
          <FormSection sub>Dynamic stats</FormSection>
          <div
            v-if="draft.replacedByValues.length"
            class="grid max-w-md grid-cols-[minmax(0,3fr)_minmax(0,2fr)_auto] items-center gap-x-1.5 gap-y-1"
          >
            <span class="text-muted">Stat</span>
            <span class="text-muted">Value</span>
            <span />
            <template
              v-for="(row, index) in draft.replacedByValues"
              :key="index"
            >
              <ComboBox
                class="combo--stat w-full"
                :model-value="row.stat"
                :options="carriedStatOptions"
                placeholder="- pick a stat -"
                phone-screen
                screen-label="Carried stat"
                data-testid="item-carried-stat"
                @update:model-value="(v) => (row.stat = v)"
              />
              <StatValueInput
                v-model="row.value"
                :stat-key="row.stat"
                class="w-full"
                step="any"
                data-testid="item-carried-stat-value"
              />
              <IconButton
                title="Remove carried stat"
                @click="removeReplacedByValue(index)"
                ><Trash
              /></IconButton>
            </template>
          </div>
          <ListAddRow
            title="Add carried stat"
            testid="item-add-carried-value"
            :empty="!draft.replacedByValues.length"
            @add="addReplacedByValue"
          >
            <template #empty>No carried stats.</template>
          </ListAddRow>
        </template>
        <template v-if="replacementGroups.length">
          <BonusValuesFields
            v-model:values="draft.replacedByBonusValues"
            :groups="replacementGroups"
            keepable
            testid-prefix="item-replaced-by"
          />
        </template>
      </div>
    </template>
  </div>
</template>
