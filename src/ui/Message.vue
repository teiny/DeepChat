<template>
  <div class="message" :class="message.role">
    <div class="message-avatar" v-if="message.role === 'assistant'"><img alt="" :src="staticUrl('deepchat.svg')" /></div>
    <div class="message-body">
      <template v-if="message.role === 'user'">
        <div class="user-bubble">
        <span class="user-text">{{ message.content }}</span>
        <div v-for="file in message.files" :key="file.id" class="attachment" @click="openFile(file)" @contextmenu.prevent="copyPath(file)">
          <span>📎 {{ file.name }}</span>
          <span class="muted small">{{ formatSize(file.size) }} · {{ file.sourceDeviceName }}{{ file.sourceDeviceId !== deviceId ? ' · 原文件位于其他设备' : '' }}</span>
          <span class="file-path">{{ file.originalPath }}</span>
        </div>
        </div>
      </template>
      <template v-else>
        <div v-if="view?.steps.length" class="thought">
          <div class="thought-title" @click="expanded = !expanded">{{ expanded ? '▾' : '▸' }} {{ areaTitle }}</div>
          <template v-if="expanded">
            <template v-for="(step, index) in view.steps" :key="index">
              <Markdown v-if="step.type === 'thinking'" :content="step.blocks.map(block => block.thinking).join('\n\n')" />
              <Markdown v-else-if="step.type === 'text'" :content="step.markdown" />
              <div v-else class="tool-step">{{ stepText(step) }}</div>
            </template>
          </template>
        </div>
        <Markdown v-if="answer" :content="answer" />
        <span v-if="message.status === 'pending' && !answer" class="muted">正在思考…</span>
        <div v-if="message.error" class="error-box">{{ message.error.localMessage ? translate(message.error.localMessage.key, message.error.localMessage.params) : message.error.message || '连接中断，请重试' }}</div>
        <SourceList v-if="view?.sources.length" :sources="view.sources" />
        <div v-if="message.status === 'stopped'" class="muted small">已停止生成</div>
      </template>
      <div class="message-actions">
        <ActionButton icon="copy" label="复制" @click="copy" />
        <ActionButton v-if="!busy && message.role === 'user'" icon="edit" label="编辑" @click="$emit('edit', message)" />
        <ActionButton v-if="!busy && message.role === 'assistant'" icon="regenerate" label="重新生成" @click="regenerateReply(sessionId, message.id)" />
        <ActionButton v-if="!busy && message.role === 'assistant' && canContinueReply(message)" icon="continue" label="继续生成" @click="continueReply(sessionId, message.id)" />
        <ActionButton v-if="!busy && message.role === 'assistant' && message.error?.kind === 'upload'" icon="regenerate" label="重试附件" @click="retryUpload(sessionId, message.id)" />
        <ActionButton v-if="message.role === 'assistant'" :id="`usage-trigger-${message.id}`" class="usage-toggle" icon="usage" label="用量" :active="usageActive" @click="$emit('usage', message.id)" />
        <div v-if="versions && versions.ids.length > 1" class="versions">
          <div class="text-button" @click="switchVersion(-1)">‹</div><span>{{ versions.index + 1 }} / {{ versions.ids.length }}</span><div class="text-button" @click="switchVersion(1)">›</div>
        </div>
      </div>
    </div>
  </div>
</template>
<script setup lang="ts">
import { staticUrl } from './assets.js'
import { computed, ref } from 'vue'
import Markdown from './Markdown.vue'
import ActionButton from './ActionButton.vue'
import SourceList from './SourceList.vue'
import { toast } from '../services/feedback.js'
import { platform } from '../services/platform/index.js'
import { formatSize } from '../services/attachments.js'
import { buildReplyView, getAreaTitle, type Step } from '../services/chat/view.js'
import { canContinueReply } from '../services/chat/reply.js'
import { regenerateReply, continueReply, retryUpload, selectMessageVersion } from '../services/chat/store.js'
import { translate } from '../i18n/index.js'
import type { Message, FileAttachment } from '../services/chat/types.js'
const props = defineProps<{ message: Message; sessionId: string; busy: boolean; usageActive?: boolean; versions?: { ids: readonly string[]; index: number } }>()
defineEmits<{ edit: [message: Message]; usage: [messageId: string] }>()
const deviceId = platform().deviceId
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
const copy = () => platform().copyText(props.message.role === 'user' ? props.message.content : view.value?.answer?.text || '')
const copyPath = (file: FileAttachment) => platform().copyText(file.originalPath)
async function openFile(file: FileAttachment) {
  if (file.sourceDeviceId !== deviceId) { toast('原文件位于其他设备'); return }
  try { await platform().files.open(file.id) }
  catch { toast('原文件已移动、删除或不可用') }
}
function switchVersion(offset: number) {
  if (!props.versions || props.busy) {return}
  const id = props.versions.ids[props.versions.index + offset]
  if (id) {selectMessageVersion(props.sessionId, id)}
}
</script>
<style scoped>
.message-actions{gap:4px;margin-top:8px}.user-bubble{background:var(--field);border-radius:20px 20px 4px 20px;padding:14px 20px}
.message.user .message-actions{justify-content:flex-end;margin-top:5px}.message.user .versions{margin-left:6px}
@media(max-width:760px){.user-bubble{padding:12px 15px}.message-actions{gap:3px}}
</style>
