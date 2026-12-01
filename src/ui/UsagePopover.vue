<template>
  <div class="usage-overlay" @click="$emit('close')" @wheel.prevent @touchmove.prevent>
    <div ref="panel" class="usage-popover" role="dialog" aria-label="Tokens 用量" :style="position" @click.stop @wheel.stop @touchmove.stop>
      <UsageDetails :message="message" @close="$emit('close')" />
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import UsageDetails from './UsageDetails.vue'
import type { AssistantMessage } from '../services/chat/types.js'
const props = defineProps<{ message: AssistantMessage; anchor: { left: number; top: number; width: number; height: number } }>()
const emit = defineEmits<{ close: [] }>()
const viewport = { width: window.innerWidth, height: window.innerHeight }
const panel = ref<HTMLDivElement | null>(null)
const panelHeight = ref(Math.min(400, viewport.height - 24))
const position = computed(() => {
  const width = Math.min(360, viewport.width - 24), height = panelHeight.value, anchor = props.anchor
  const above = anchor.top - height - 8, below = anchor.top + anchor.height + 8
  const top = above >= 12 ? above : below + height <= viewport.height - 12 ? below : Math.max(12, Math.min(viewport.height - height - 12, above))
  const left = Math.max(12, Math.min(viewport.width - width - 12, anchor.left + anchor.width / 2 - width / 2))
  return { left: `${left}px`, top: `${top}px`, width: `${width}px`, maxHeight: `${viewport.height - 24}px` }
})
async function measure() { await nextTick(); if (panel.value) {panelHeight.value = panel.value.getBoundingClientRect().height} }
const close = () => emit('close')
const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close() } }
onMounted(() => { void measure(); window.addEventListener('resize', close); document.addEventListener('keydown', keydown) })
watch(() => props.message, measure)
onUnmounted(() => { window.removeEventListener('resize', close); document.removeEventListener('keydown', keydown) })
</script>
<style scoped>
.usage-overlay{position:fixed;inset:0;z-index:40;background:transparent}.usage-popover{position:fixed;overflow-y:auto;overscroll-behavior:contain;border-radius:14px;background:var(--bg);box-shadow:0 8px 36px #0003}
</style>
