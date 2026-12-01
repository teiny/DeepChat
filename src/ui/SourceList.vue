<template>
  <div v-if="sources.length" class="source-section">
    <button type="button" class="sources-summary" role="button" tabindex="0" :aria-label="`查看 ${sources.length} 个网页来源`" :aria-expanded="expanded" @click="expanded = !expanded" @keydown.enter.prevent="expanded = !expanded">
      <div class="source-icons"><div v-for="source in preview" :key="source.url" class="source-icon"><img alt="" v-if="icon(source)" :src="icon(source)" @error="fail(source)" /><span v-else>{{ initial(source) }}</span></div></div><span>{{ sources.length }} 个网页</span>
    </button>
    <div v-if="expanded" class="sources-panel">
      <div class="sources-header"><span>网页来源</span><div class="text-button" @click="expanded = false">收起</div></div>
      <div class="sources-scroll" :style="{ height: Math.min(sources.length, 5) * 64 + 'px' }">
        <button type="button" v-for="source in sources" :key="source.url" class="source-row" role="button" tabindex="0" :title="source.url" :aria-label="`打开来源：${source.title}`" @click="open(source.url)" @keydown.enter.prevent="open(source.url)">
          <div class="source-icon"><img alt="" v-if="icon(source)" :src="icon(source)" @error="fail(source)" /><span v-else>{{ initial(source) }}</span></div><div class="source-info"><span class="source-title">{{ source.title }}</span><span class="source-site">{{ source.siteName || getSiteName(source.url) }}</span></div><span class="source-number">{{ source.index }}</span>
        </button>
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'
import { getSiteName, type Source } from '../services/chat/view.js'
import { platform } from '../services/platform/index.js'
import { isWebUrl } from '../utils/url.js'
const props = defineProps<{ sources: Source[] }>()
const expanded = ref(false), failedIcons = ref(new Set<string>())
const preview = computed(() => Array.from(new Map(props.sources.map(source => [getSiteName(source.url), source])).values()).slice(0, 3))
const icon = (source: Source) => source.siteIcon && isWebUrl(source.siteIcon) && !failedIcons.value.has(source.url) ? source.siteIcon : ''
const initial = (source: Source) => (source.siteName || getSiteName(source.url)).slice(0, 1).toUpperCase()
const fail = (source: Source) => { failedIcons.value = new Set(failedIcons.value).add(source.url) }
const open = (url: string) => platform().openExternal(url)
</script>
<style scoped>
.sources-scroll{overflow-y:auto;overscroll-behavior:contain}
.source-section{margin-top:14px}.sources-summary{display:inline-flex;align-items:center;min-height:34px;margin:0;padding:5px 11px;border:1px solid var(--border);border-radius:18px;box-shadow:0 1px 4px #0001;background:var(--bg);color:var(--ink);font-size:12px;line-height:20px}
.sources-summary:hover{background:var(--field)}.source-icons{display:flex;align-items:center;margin-right:8px;padding-left:3px}
.source-icon{display:flex;align-items:center;justify-content:center;width:22px;height:22px;flex-shrink:0;overflow:hidden;border:2px solid var(--bg);border-radius:50%;background:var(--field);color:#5573d9;font-size:11px;font-weight:600}
.source-icon img{width:100%;height:100%}.source-icons .source-icon{width:19px;height:19px;margin-left:-3px}
.sources-panel{width:100%;max-width:520px;margin-top:10px;padding:10px;border:1px solid var(--border);border-radius:14px;background:var(--bg)}
.sources-header{display:flex;justify-content:space-between;align-items:center;padding:4px 6px 10px;color:var(--ink);font-size:13px;font-weight:600}.sources-header .text-button{font-size:11px;font-weight:400;color:var(--muted)}
.source-row{display:flex;align-items:center;gap:10px;width:100%;height:64px;margin:0;padding:8px;border-radius:8px;background:transparent;color:var(--ink);text-align:left;line-height:20px}.source-row:hover{background:var(--field)}
.source-info{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}.source-title{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}.source-site,.source-number{color:var(--muted);font-size:10px}
</style>
