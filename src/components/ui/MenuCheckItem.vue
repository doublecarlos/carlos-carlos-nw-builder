<script setup lang="ts">
// An on/off row inside BaseMenu: a real checkbox and its label, padded so the whole row is
// the hit target. CheckMenu lists only these; NavContextMenu mixes them among its commands.
// The menu stays open on a toggle, so the tick changes where it was set.
//
// BaseMenu's roving focus has to list `input[type='checkbox']` for the keyboard to reach it.
import BaseCheckbox from "./BaseCheckbox.vue";

withDefaults(defineProps<{ disabled?: boolean }>(), { disabled: false });

const checked = defineModel<boolean>({ required: true });
</script>

<template>
  <BaseCheckbox
    v-model="checked"
    class="rounded-md px-2 py-1.5 hover:bg-surface-2"
    :class="disabled && 'opacity-60'"
    :disabled="disabled"
  >
    <slot />
  </BaseCheckbox>
</template>
