<template>
  <view class="message" :class="message.role">
    <view class="message-avatar" v-if="message.role === 'assistant'"><image src="/static/deepchat.svg" /></view>
    <view class="message-body">
      <template v-if="message.role === 'user'">
        <text class="user-text" selectable>{{ message.content }}</text>
        <view v-for="file in message.files" :key="file.id" class="attachment" @click="openFile(file)" @longpress="copyPath(file)">
          <text>📎 {{ file.name }}</text>
          <text class="muted small">{{ formatSize(file.size) }} · {{ file.sourceDeviceName }}{{ file.sourceDeviceId !== deviceId ? ' · 原文件位于其他设备' : '' }}</text>
          <text class="file-path" selectable>{{ file.originalPath }}</text>
        </view>
      </template>
      <template v-else>
        <view v-if="view?.steps.length" class="thought">
          <view class="thought-title" @click="expanded = !expanded">{{ expanded ? '▾' : '▸' }} {{ areaTitle }}</view>
          <template v-if="expanded">
            <template v-for="(step, index) in view.steps" :key="index">
              <Markdown v-if="step.type === 'thinking'" :content="step.blocks.map(block => block.thinking).join('\n\n')" />
              <Markdown v-else-if="step.type === 'text'" :content="step.markdown" />
              <view v-else class="tool-step">{{ stepText(step) }}</view>
            </template>
          </template>
        </view>
        <Markdown v-if="answer" :content="answer" />
        <text v-if="message.status === 'pending' && !answer" class="muted">正在思考…</text>
        <view v-if="message.error" class="error-box">{{ message.error.localMessage ? translate(message.error.localMessage.key, message.error.localMessage.params) : message.error.message || '连接中断，请重试' }}</view>
        <view v-if="view?.sources.length" class="sources">
          <view v-for="source in view.sources" :key="source.index" class="source" @click="openUrl(source.url)">[{{ source.index }}] {{ source.title }}</view>
        </view>
        <view v-if="message.status === 'stopped'" class="muted small">已停止生成</view>
      </template>
      <view class="message-actions">
        <view class="text-button" @click="copy">复制</view>
        <view v-if="!busy && message.role === 'user'" class="text-button" @click="$emit('edit', message)">编辑</view>
        <view v-if="!busy && message.role === 'assistant'" class="text-button" @click="regenerateReply(sessionId, message.id)">重新生成</view>
        <Speech v-if="!busy && message.role === 'assistant' && view?.answer?.text && settings.apiKey" :api-key="settings.apiKey" :text="view.answer.text" :voice="settings.ttsVoice" />
        <view v-if="!busy && message.role === 'assistant' && canContinueReply(message)" class="text-button" @click="continueReply(sessionId, message.id)">继续生成</view>
        <view v-if="!busy && message.role === 'assistant' && message.error?.kind === 'upload'" class="text-button" @click="retryUpload(sessionId, message.id)">重试附件</view>
        <view v-if="versions && versions.ids.length > 1" class="versions">
          <view class="text-button" @click="switchVersion(-1)">‹</view><text>{{ versions.index + 1 }} / {{ versions.ids.length }}</text><view class="text-button" @click="switchVersion(1)">›</view>
        </view>
      </view>
    </view>
  </view>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'
import Markdown from './Markdown.vue'
import Speech from './Speech.vue'
import { useSettings } from '../services/settings.js'
import { useStore } from './store.js'
import { platform } from '../services/platform/index.js'
import { formatSize } from '../services/attachments.js'
import { buildReplyView, getAreaTitle, type Step } from '../services/chat/view.js'
import { canContinueReply } from '../services/chat/reply.js'
import { regenerateReply, continueReply, retryUpload, selectMessageVersion } from '../services/chat/store.js'
import { translate } from '../i18n/index.js'
import type { Message, FileAttachment } from '../services/chat/types.js'
const props = defineProps<{ message: Message; sessionId: string; busy: boolean; versions?: { ids: readonly string[]; index: number } }>()
defineEmits<{ edit: [message: Message] }>()
const deviceId = platform().deviceId
const settings = useStore(useSettings)
const expanded = ref(false)
const view = computed(() => props.message.role === 'assistant' ? buildReplyView(props.message, props.busy) : null)
const areaTitle = computed(() => view.value ? getAreaTitle(view.value, props.busy, Date.now()) : '')
const answer = computed(() => {
  let text = view.value?.answer?.markdown || ''
  for (const source of view.value?.sources || []) {text = text.replaceAll(`[citation:${source.index}]`, `[${source.index}](${source.url.replaceAll(')', '%29')})`)}
  return text
})
function stepText(step: Step) {
  if (step.type === 'search') {return `搜索：${step.queries.join('、')} · ${step.status}`}
  if (step.type === 'open') {return `阅读：${step.pages.map(page => page.title).join('、')}`}
  if (step.type === 'read_link') {return `阅读链接：${step.links.map(link => link.title).join('、')}`}
  if (step.type === 'find') {return `查找：${step.patterns.map(item => item.pattern).join('、')}`}
  return ''
}
const openUrl = (url: string) => platform().openExternal(url)
const copy = () => platform().copyText(props.message.role === 'user' ? props.message.content : view.value?.answer?.text || '')
const copyPath = (file: FileAttachment) => platform().copyText(file.originalPath)
async function openFile(file: FileAttachment) {
  if (file.sourceDeviceId !== deviceId) { uni.showToast({ title: '原文件位于其他设备', icon: 'none' }); return }
  try { await platform().files.open(file.id) }
  catch { uni.showToast({ title: '原文件已移动、删除或不可用', icon: 'none' }) }
}
function switchVersion(offset: number) {
  if (!props.versions || props.busy) {return}
  const id = props.versions.ids[props.versions.index + offset]
  if (id) {selectMessageVersion(props.sessionId, id)}
}
</script>
