<script setup lang="ts">
// Picks the layer an entry moves to, in priority order. A layer that already has its own entry
// for this id is marked, since moving there overwrites it; the caller asks before doing so.
// "Keep a copy here" turns the move into a copy.
import { ref } from "vue";
import BaseBadge from "../ui/BaseBadge.vue";
import BaseButton from "../ui/BaseButton.vue";
import BaseCheckbox from "../ui/BaseCheckbox.vue";
import BaseModal from "../ui/BaseModal.vue";

export interface TransferTarget {
  id: string;
  name: string;
  enabled: boolean;
  /** Whether the layer already has its own entry for this id. */
  hasEntry: boolean;
}

defineProps<{
  /** Names the entry, e.g. `item "Sword"`. */
  what: string;
  targets: TransferTarget[];
}>();

const emit = defineEmits<{
  pick: [layerId: string, keepSource: boolean];
  close: [];
}>();

const keepSource = ref(false);
</script>

<template>
  <BaseModal
    :title="`Move ${what} to layer`"
    panel-class="max-h-[80vh] w-[26rem] max-w-[92vw]"
    phone="card"
    data-testid="transfer-entry"
    @close="emit('close')"
  >
    <div class="min-h-0 flex-1 overflow-y-auto px-4 py-3">
      <ul class="flex flex-col gap-1" aria-label="Layers">
        <li v-for="target in targets" :key="target.id">
          <BaseButton
            variant="subtle"
            class="w-full justify-start"
            data-testid="transfer-target"
            :data-layer-id="target.id"
            @click="emit('pick', target.id, keepSource)"
          >
            <span class="min-w-0 flex-1 text-left wrap-anywhere">{{
              target.name
            }}</span>
            <BaseBadge v-if="!target.enabled">off</BaseBadge>
            <span
              v-if="target.hasEntry"
              class="text-xs text-muted"
              data-testid="transfer-target-has-entry"
              >has this entry</span
            >
          </BaseButton>
        </li>
      </ul>
    </div>
    <div
      class="flex flex-none items-center justify-between gap-2 border-t border-line px-4 py-3"
    >
      <BaseCheckbox v-model="keepSource" data-testid="transfer-keep-source"
        >Keep a copy here</BaseCheckbox
      >
      <BaseButton data-testid="transfer-cancel" @click="emit('close')"
        >Cancel</BaseButton
      >
    </div>
  </BaseModal>
</template>
