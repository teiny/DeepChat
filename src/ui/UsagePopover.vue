<template>
  <view class="usage-overlay" @click="$emit('close')" @wheel.prevent @touchmove.prevent>
    <view id="usage-popover-panel" class="usage-popover" role="dialog" aria-label="Tokens 用量" :style="position" @click.stop @wheel.stop @touchmove.stop>
      <UsageDetails :message="message" @close="$emit('close')" />
    </view>
  </view>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import UsageDetails from './UsageDetails.vue'
import type { AssistantMessage } from '../services/chat/types.js'
const props = defineProps<{ message: AssistantMessage; anchor: { left: number; top: number; width: number; height: number } }>()
const emit = defineEmits<{ close: [] }>()
const viewport = uni.getSystemInfoSync()
const panelHeight = ref(Math.min(400, viewport.windowHeight - 24))
const position = computed(() => {
  const width = Math.min(360, viewport.windowWidth - 24)
  const height = panelHeight.value, anchor = props.anchor
  const above = anchor.top - height - 8, below = anchor.top + anchor.height + 8
  const top = above >= 12 ? above : below + height <= viewport.windowHeight - 12 ? below : Math.max(12, Math.min(viewport.windowHeight - height - 12, above))
  const left = Math.max(12, Math.min(viewport.windowWidth - width - 12, anchor.left + anchor.width / 2 - width / 2))
  return { left: `${left}px`, top: `${top}px`, width: `${width}px`, maxHeight: `${viewport.windowHeight - 24}px` }
})
async function measure() {
  await nextTick()
  uni.createSelectorQuery().select('#usage-popover-panel').boundingClientRect(rect => {
    if (rect && !Array.isArray(rect) && rect.height) { panelHeight.value = rect.height }
  }).exec()
}
const close = () => emit('close')
// #ifdef H5
const onKeydown = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close() } }
// #endif
onMounted(() => {
  void measure()
  uni.onWindowResize(close)
  // #ifdef H5
  document.addEventListener('keydown', onKeydown)
  // #endif
})
watch(() => props.message, measure)
onUnmounted(() => {
  uni.offWindowResize(close)
  // #ifdef H5
  document.removeEventListener('keydown', onKeydown)
  // #endif
})
</script>
<style scoped>
.usage-overlay{position:fixed;inset:0;z-index:40;background:transparent}.usage-popover{position:fixed;overflow-y:auto;overscroll-behavior:contain;border-radius:14px;background:var(--bg);box-shadow:0 8px 36px #0003}
</style>
