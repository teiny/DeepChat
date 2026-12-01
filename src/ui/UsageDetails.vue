<template>
  <view class="usage-details">
    <view class="usage-header"><text>Tokens 用量</text><view class="text-button" role="button" tabindex="0" title="关闭用量" aria-label="关闭用量" @click="$emit('close')" @keydown.enter.prevent="$emit('close')">×</view></view>
    <template v-if="summary">
      <text class="usage-note">本回答累计 · 已记录 {{ summary.requests }} 次请求</text>
      <view class="usage-row"><text>输入总量</text><text>{{ number(summary.input) }} tokens</text></view>
      <view class="usage-row usage-subrow"><text>缓存命中</text><text>{{ number(summary.cacheHit) }} tokens</text></view>
      <view class="usage-row usage-subrow"><text>缓存未命中</text><text>{{ number(summary.cacheMiss) }} tokens</text></view>
      <view v-if="summary.cacheCreation" class="usage-row usage-subrow"><text>缓存写入</text><text>{{ number(summary.cacheCreation) }} tokens</text></view>
      <view class="usage-row"><text>输出</text><text>{{ number(summary.output) }} tokens</text></view>
      <view class="usage-row usage-total"><text>合计</text><text>{{ number(summary.total) }} tokens</text></view>
      <view class="usage-context">
        <view class="usage-row"><text>上下文占用率</text><text class="usage-percent">{{ percent }}</text></view>
        <template v-if="summary.context">
          <view class="usage-progress"><view :style="{ width: Math.min(100, summary.context.percent) + '%' }" /></view>
          <text class="usage-note">{{ number(summary.context.tokens) }} / {{ number(summary.context.window) }} tokens</text>
        </template>
        <text class="usage-note">按最近一次请求的输入＋输出估算，累计消耗包含续写。</text>
      </view>
      <text class="usage-note">输出包含思考等 tokens，仅统计接口已返回的用量。</text>
    </template>
    <text v-else class="usage-note">暂无用量数据。接口返回用量后会在这里显示。</text>
  </view>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import { summarizeUsage } from '../services/chat/usage.js'
import type { AssistantMessage } from '../services/chat/types.js'
const props = defineProps<{ message: AssistantMessage }>()
defineEmits<{ close: [] }>()
const summary = computed(() => summarizeUsage(props.message))
const number = (value: number) => value.toLocaleString('en-US')
const percent = computed(() => {
  const value = summary.value?.context?.percent
  return value === undefined ? '暂无数据' : value > 0 && value < 0.01 ? '<0.01%' : `${value.toFixed(2)}%`
})
</script>
<style scoped>
.usage-details{width:100%;margin:0;padding:16px;border:1px solid var(--border);border-radius:14px;background:var(--bg);color:var(--ink);font-size:12px}
.usage-header,.usage-row{display:flex;justify-content:space-between;align-items:center;gap:12px}
.usage-header{margin-bottom:8px;font-size:14px;font-weight:600}.usage-header .text-button{font-size:11px;font-weight:400;color:var(--muted)}
.usage-row{padding:6px 0}.usage-row>text:last-child{white-space:nowrap;font-variant-numeric:tabular-nums}
.usage-subrow{padding-left:12px;color:var(--muted)}.usage-total{margin-top:6px;padding-top:12px;border-top:1px solid var(--border);font-weight:600}
.usage-note{display:block;color:var(--muted);font-size:11px;line-height:1.7;margin:4px 0}
.usage-context{margin:10px 0;padding-top:8px;border-top:1px solid var(--border)}
.usage-progress{height:5px;border-radius:3px;background:var(--border);overflow:hidden;margin:6px 0}.usage-progress>view{height:100%;background:#4d6bfe;border-radius:3px}
</style>
