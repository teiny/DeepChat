<template>
  <button class="message-action" :class="{ active }" size="mini" role="button" tabindex="0" :title="label" :aria-label="label" @click="$emit('click')" @keydown.enter.prevent="$emit('click')" @keydown.space.prevent="$emit('click')"><image :src="`/static/icons/${icon}.svg`" /></button>
</template>
<script setup lang="ts">
defineProps<{ icon: string; label: string; active?: boolean }>()
defineEmits<{ click: [] }>()
</script>
<style scoped>
.message-action{display:flex;align-items:center;justify-content:center;width:28px;height:28px;min-width:28px;margin:0;padding:5px;background:transparent;border-radius:7px;line-height:18px;color:var(--muted)}
.message-action image{display:block;width:18px;height:18px}.message-action:hover,.message-action.active{background:var(--field)}
.message-action:focus-visible{outline:2px solid #8ca2ff;outline-offset:1px}
</style>
