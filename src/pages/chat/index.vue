<template>
  <div class="shell" :class="{ dark, 'sidebar-open': sidebarOpen, 'sidebar-collapsed': settings.siderCollapsed }" @dragover="dragOver" @drop="dropFiles">
    <template v-if="initialized">
      <div v-if="sidebarOpen" class="sidebar-backdrop" @click="sidebarOpen = false" />
      <div class="sidebar">
        <div v-if="batchMode" class="batch-header"><span>选择会话</span><button type="button" class="sidebar-icon" role="button" aria-label="退出批量管理" :disabled="bulkBusy" @click="exitBatch">×</button></div>
        <template v-else>
          <div class="brand"><img alt="" :src="staticUrl('deepchat.svg')" /><span>DeepChat</span><div class="brand-actions"><ActionButton icon="find" label="搜索会话" :active="searchOpen" @click="toggleSearch" /><ActionButton icon="sidebar" label="收起侧栏" @click="toggleSidebar" /></div></div>
          <button type="button" class="new-chat" @click="startChat"><img alt="" :src="staticUrl('icons/new-chat.svg')" /><span>开启新对话</span></button>
          <input v-if="searchOpen" class="session-search" ref="searchElement" :value="filter" @input="filter = inputValue($event)" @keydown.esc="toggleSearch" placeholder="搜索聊天标题" />
        </template>
        <div class="session-list-heading">
          <template v-if="batchMode"><button type="button" class="select-all" role="checkbox" :aria-checked="allSelected" :disabled="bulkBusy || !chat.sessions.length" @click="toggleAll"><div class="selection-circle" :class="{ checked: allSelected }">{{ allSelected ? '✓' : '' }}</div><span>全选</span></button><span class="selected-count">已选 {{ selectedIds.size }} 项</span></template>
          <template v-else><span>最近会话</span><button type="button" class="batch-entry" :disabled="!chat.sessions.length" @click="enterBatch">批量管理</button></template>
        </div>
        <div class="session-list">
          <div v-for="group in sessionGroups" :key="group.key" class="session-group">
            <span v-if="batchMode" class="session-group-label">{{ group.label }}</span>
            <div v-for="item in group.sessions" :key="item.id" class="session-item" :class="{ active: !batchMode && chat.activeId === item.id, 'batch-item': batchMode, selected: batchMode && selectedIds.has(item.id) }" @click="openChat(item.id)">
              <button type="button" v-if="batchMode" class="session-check" role="checkbox" :aria-label="`选择会话：${item.title || '未命名会话'}`" :aria-checked="selectedIds.has(item.id)" :disabled="bulkBusy" @click.stop="toggleSelection(item.id)"><div class="selection-circle" :class="{ checked: selectedIds.has(item.id) }">{{ selectedIds.has(item.id) ? '✓' : '' }}</div></button>
              <div class="session-content"><div class="session-title"><span>{{ item.title || '未命名会话' }}</span></div>
              <div v-if="!batchMode" class="session-meta"><span class="session-date">{{ item.pinned ? '置顶 · ' : '' }}{{ dateLabel(item.updatedAt) }}</span><button type="button" class="session-menu" role="button" aria-label="会话操作" title="会话操作" tabindex="0" @click.stop="sessionMenu(item.id)" @keydown.enter.stop.prevent="sessionMenu(item.id)">···</button></div></div>
            </div>
          </div>
          <span v-if="!filteredSessions.length" class="empty-list">{{ chat.sessions.length ? '没有匹配的会话' : '对话会自动保存到此设备' }}</span>
        </div>
        <div v-if="batchMode" class="batch-footer"><button type="button" class="batch-pin" role="button" :aria-label="pinLabel" :disabled="!selectedIds.size || bulkBusy" @click="batchPin"><img alt="" :src="staticUrl('icons/pin.svg')" /><span>{{ pinLabel }}</span></button><button type="button" role="button" aria-label="删除所选会话" :disabled="!selectedIds.size || bulkBusy" class="batch-delete" @click="batchDelete"><img alt="" :src="staticUrl('icons/trash.svg')" /><span>{{ bulkBusy ? '处理中…' : '删除' }}</span></button></div>
        <div v-else class="sidebar-footer">
          <div class="sync-line" @click="syncNow"><span class="status-dot" :class="sync.phase" /><span>{{ syncText }}</span><span v-if="sync.pending && sync.phase !== 'syncing'"> · 待同步</span></div>
          <span v-if="sync.phase === 'error'" class="sync-error" @click="settingsOpen = true">{{ sync.error }}</span>
          <div class="text-button settings-button" @click="settingsOpen = true">⚙ 设置</div>
        </div>
      </div>
      <div class="main">
        <div class="topbar"><button type="button" class="sidebar-icon menu-toggle" role="button" aria-label="展开侧栏" @click="toggleSidebar"><img alt="" :src="staticUrl('icons/sidebar.svg')" /></button><span>{{ session?.title || '新对话' }}</span><div class="text-button mobile-only" @click="settingsOpen = true">设置</div></div>
        <div ref="messagesElement" class="messages" @scroll="onScroll">
          <div v-if="!session" class="welcome"><img alt="" :src="staticUrl('deepchat.svg')" /><span class="welcome-title">有什么可以帮你？</span><span class="muted">对话保存在本机，可通过你的 WebDAV 服务同步</span><button type="button" v-if="!settings.apiKey" @click="settingsOpen = true">配置 DeepSeek API Key</button></div>
          <div v-else class="message-column">
            <div v-if="chat.sessionLoadErrors[session.id] || chat.sessionSaveErrors[session.id]" class="error-box" @click="retrySaveSessions">本地读取或保存失败，点击重试。当前内容仍保留在内存中。</div>
            <MessageView v-for="message in visibleMessages" :key="message.id" :message="message" :session-id="session.id" :busy="streaming" :usage-active="usageTarget?.messageId === message.id" :versions="versions.get(message.id)" @edit="beginEdit" @usage="showUsage" />
          </div>
          <div v-if="chat.activeId && !session" class="error-box">{{ chat.sessionLoadErrors[chat.activeId] ? '会话加载失败，请重新选择' : '正在加载会话…' }}</div>
          <div v-if="session" id="message-end" class="message-end" />
        </div>
        <div class="composer-wrap">
          <div class="composer">
            <div class="draft-files" v-if="draft.attachments.length">
              <div v-for="file in draft.attachments" :key="file.id" class="draft-file"><span>{{ file.file.name }}</span><span class="muted small" @click="retryDraftAttachment(chat.activeId, file.id, settings.apiKey || '')">{{ uploadLabel(file.id) }}</span><div class="text-button" @click="removeDraftAttachment(chat.activeId, file.id)">×</div></div>
            </div>
            <textarea class="prompt" :value="draft.text" @input="setDraftText(chat.activeId, inputValue($event))" :disabled="chat.clearingHistory" :placeholder="settings.apiKey ? '给 DeepChat 发送消息' : '请先在设置中配置 API Key'" @keydown="keydown" />
            <div class="composer-actions">
              <div class="composer-tools"><div class="toggle" :class="{ selected: settings.thinking }" @click="setThinking(!settings.thinking)"><img alt="" :src="staticUrl('icons/thinking.svg')" />深度思考</div><div class="toggle" :class="{ selected: settings.search }" @click="setSearch(!settings.search)"><img alt="" :src="staticUrl('icons/search.svg')" />智能搜索</div></div>
              <div class="composer-send-actions">
              <button type="button" class="attach-button" role="button" aria-label="添加附件" :aria-disabled="settings.model === 'deepseek-v4-pro'" :disabled="settings.model === 'deepseek-v4-pro'" :title="settings.model === 'deepseek-v4-pro' ? ATTACHMENT_MODEL_HINT : '添加附件'" @click="chooseFiles"><img alt="" :src="staticUrl('icons/attach.svg')" /></button>
              <div v-if="modelMenuOpen" class="model-menu-mask" @click="modelMenuOpen = false" />
              <div class="send-control" @keydown.esc.stop="modelMenuOpen = false">
                <button type="button" v-if="streaming" class="send-button" @click="stopReply(chat.activeId!)">■ 停止</button><button type="button" v-else class="send-button" data-primary="true" :disabled="!canSend" aria-label="发送消息" @click="send">{{ modelLabels[modelIndex] }} ↑</button>
                <button type="button" class="model-selector model-trigger" tabindex="0" aria-label="切换模型" aria-haspopup="menu" :aria-expanded="modelMenuOpen" @click.stop="modelMenuOpen = !modelMenuOpen" @keydown.enter.prevent="modelMenuOpen = !modelMenuOpen" @keydown.space.prevent="modelMenuOpen = !modelMenuOpen">▾</button>
                <div v-if="modelMenuOpen" class="model-menu" role="menu" aria-label="回答模式">
                  <button type="button" v-for="(label, index) in modelLabels" :key="label" class="model-option" :class="{ selected: index === modelIndex }" :aria-disabled="index === 1 && strongDisabled" :disabled="index === 1 && strongDisabled" :title="index === 1 && strongDisabled ? '当前草稿或会话含附件，请使用快速模式' : label" tabindex="0" role="menuitemradio" :aria-checked="index === modelIndex" @click="selectModel(index)" @keydown.enter.prevent="selectModel(index)" @keydown.space.prevent="selectModel(index)"><span>{{ label }}</span><span aria-hidden="true">{{ index === modelIndex ? '✓' : '' }}</span></button>
                  <span v-if="strongDisabled" class="model-option-reason">当前草稿或会话含附件</span>
                </div>
              </div>
              </div>
            </div>
          </div>
          <span class="composer-hint">{{ modelConflict ? '当前草稿或会话含附件，请切换到快速模式后发送。' : settings.model === 'deepseek-v4-pro' ? ATTACHMENT_MODEL_HINT : '内容由 AI 生成，请仔细甄别。附件原件不会同步。' }}</span>
        </div>
      </div>
      <Settings v-if="settingsOpen" @close="settingsOpen = false" />
      <UsagePopover v-if="usageMessage && usageTarget" :message="usageMessage" :anchor="usageTarget.anchor" @close="closeUsage" />
      <div v-if="editing" class="modal-mask"><div class="edit-dialog"><span class="section-title">编辑消息并创建新分支</span><textarea class="edit-text" :value="editText" @input="editText = inputValue($event)" /><div class="row"><button type="button" @click="editing = null">取消</button><button type="button" data-primary="true" @click="submitEdit">保存并发送</button></div></div></div>
    </template>
    <Feedback />
    <div v-if="!initialized" class="startup"><img alt="" :src="staticUrl('deepchat.svg')" /><span>{{ startupError || '正在加载本地数据…' }}</span><button type="button" v-if="startupError" @click="boot">重试</button></div>
  </div>
</template>
<script setup lang="ts">
import { staticUrl } from '../../ui/assets.js'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { initializePlatform, platform, readWebDav } from '../../services/platform/index.js'
import { useChatStore, initChat, bindChatPersistence, newChat, selectSession, sendMessage, stopReply, renameSession, removeSession, removeSessions, pinSessions, editMessage, retrySaveSessions } from '../../services/chat/store.js'
import { useSettings, bindSettingsSync, setThinking, setSearch, setModel, setSiderCollapsed } from '../../services/settings.js'
import { groupSessions } from '../../services/chat/sessionGroups.js'
import { CHAT_MODELS } from '../../services/api/types.js'
import { ATTACHMENT_MODEL_HINT, conflictsWithAttachments, hasContextAttachments } from '../../services/chat/modelPolicy.js'
import { useDrafts, getDraft, addDraftFiles, setDraftText, removeDraftAttachment, retryDraftAttachment, prepareDraftMessage } from '../../services/chat/drafts.js'
import { useUploads } from '../../services/attachments.js'
import { getVisibleMessages, buildMessageVersions } from '../../services/chat/branches.js'
import { translate } from '../../i18n/index.js'
import { useStore } from '../../ui/store.js'
import Settings from '../../ui/Settings.vue'
import MessageView from '../../ui/Message.vue'
import UsagePopover from '../../ui/UsagePopover.vue'
import Feedback from '../../ui/Feedback.vue'
import { toast, confirmAction, askText, chooseAction } from '../../services/feedback.js'
import ActionButton from '../../ui/ActionButton.vue'
import type { Message } from '../../services/chat/types.js'
import type { SyncStatus } from '../../services/sync/webdav.js'
const chat = useStore(useChatStore), settings = useStore(useSettings), drafts = useStore(useDrafts), uploads = useStore(useUploads)
const modelLabels = ['快速', '强力']
const modelIndex = computed(() => CHAT_MODELS.indexOf(settings.value.model))
const modelMenuOpen = ref(false)
const usageTarget = ref<{ messageId: string; sessionId: string; anchor: { left: number; top: number; width: number; height: number } } | null>(null)
const usageMessage = computed(() => {
  const target = usageTarget.value
  const message = target ? chat.value.sessionCache[target.sessionId]?.messages.find(message => message.id === target.messageId) : undefined
  return message?.role === 'assistant' ? message : null
})
let usageRequest = 0
function closeUsage() { usageRequest++; usageTarget.value = null }
async function showUsage(messageId: string) {
  if (usageTarget.value?.messageId === messageId) { closeUsage(); return }
  const sessionId = chat.value.activeId, ticket = ++usageRequest
  if (!sessionId) { return }
  await nextTick()
  const rect = document.getElementById(`usage-trigger-${messageId}`)?.getBoundingClientRect()
  const anchor = rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
  if (ticket !== usageRequest || chat.value.activeId !== sessionId) { return }
  if (!anchor) { toast('无法打开用量，请重试'); return }
  usageTarget.value = { sessionId, messageId, anchor }
}
const initialized = ref(false), startupError = ref(''), settingsOpen = ref(false), sidebarOpen = ref(false), filter = ref('')
const searchOpen = ref(false), batchMode = ref(false), bulkBusy = ref(false)
const selectedIds = ref(new Set<string>()), pinRetry = ref<boolean | null>(null)
const sync = ref<SyncStatus>({ phase: 'disabled', lastSuccess: null, error: '', pending: false })
const systemDark = ref(false)
const dark = computed(() => settings.value.themePreference === 'dark' || settings.value.themePreference === 'system' && systemDark.value)
const session = computed(() => chat.value.activeId ? chat.value.sessionCache[chat.value.activeId] : undefined)
const visibleMessages = computed(() => session.value ? getVisibleMessages(session.value) : [])
const versions = computed(() => session.value ? buildMessageVersions(session.value, new Map()) : new Map())
const draft = computed(() => { void drafts.value; return getDraft(chat.value.activeId) })
const strongDisabled = computed(() => draft.value.attachments.length > 0 || hasContextAttachments(visibleMessages.value))
const modelConflict = computed(() => conflictsWithAttachments(settings.value.model, visibleMessages.value, draft.value.attachments.length))
const streaming = computed(() => !!chat.value.activeId && !!chat.value.streaming[chat.value.activeId])
const canSend = computed(() => !!settings.value.apiKey && !chat.value.clearingHistory && !modelConflict.value && !!prepareDraftMessage(draft.value, uploads.value.tasks))
const filteredSessions = computed(() => chat.value.sessions.filter(item => item.title.toLowerCase().includes(filter.value.toLowerCase())))
const sessionGroups = computed(() => batchMode.value ? groupSessions(filteredSessions.value, Date.now()) : [{ key: 'all', label: '', sessions: filteredSessions.value }])
const allSelected = computed(() => chat.value.sessions.length > 0 && selectedIds.value.size === chat.value.sessions.length)
const shouldPin = computed(() => pinRetry.value ?? (selectedIds.value.size === 0 || !chat.value.sessions.filter(item => selectedIds.value.has(item.id)).every(item => item.pinned)))
const pinLabel = computed(() => `${pinRetry.value === null ? '' : '重试'}${shouldPin.value ? '置顶' : '取消置顶'}`)
const syncText = computed(() => ({ disabled: 'WebDAV 未开启', syncing: '正在同步…', error: '同步失败', idle: sync.value.lastSuccess ? `已同步 ${new Date(sync.value.lastSuccess).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '等待同步' })[sync.value.phase])
const inputValue = (event: Event) => (event.target as HTMLInputElement | HTMLTextAreaElement).value
function selectModel(index: number) {
  const model = CHAT_MODELS[index]
  if (model === 'deepseek-v4-pro' && strongDisabled.value) { toast('当前草稿或会话含附件，请使用快速模式'); return }
  if (model) { setModel(model) }
  modelMenuOpen.value = false
}
const editing = ref<Message | null>(null), editText = ref('')
const cleanup: (() => void)[] = []
let pasteListener: ((event: ClipboardEvent) => void) | undefined
async function boot() {
  for (const unsubscribe of cleanup.splice(0)) { unsubscribe() }
  startupError.value = ''
  try {
    const runtime = await initializePlatform()
    cleanup.push(bindSettingsSync(), bindChatPersistence())
    // API Key 属于本机配置，同步刷新普通偏好时不覆盖它。
    useSettings.setState({ apiKey: runtime.settings.get('chat-demo:api-key') })
    cleanup.push(runtime.sync.subscribe(() => { sync.value = { ...runtime.sync.status } }))
    await initChat()
    if (useChatStore.getState().initError) {throw new Error('无法读取本地聊天，请检查存储空间和权限')}
    initialized.value = true
    runtime.sync.schedule(0)
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => { systemDark.value = media.matches }
    update(); media.addEventListener('change', update); cleanup.push(() => media.removeEventListener('change', update))
    pasteListener = event => {
      const files = Array.from(event.clipboardData?.files || [])
      if (files.length && !settingsOpen.value) { event.preventDefault(); addFiles(files) }
    }
    document.addEventListener('paste', pasteListener)
  } catch (error) { startupError.value = error instanceof Error ? error.message : String(error) }
}
onMounted(boot)
onUnmounted(() => {
  clearTimeout(scrollTimer)
  for (const unsubscribe of cleanup) {unsubscribe()}
  if (pasteListener) {document.removeEventListener('paste', pasteListener)}
  if (initialized.value) { platform().emit('out', true); platform().sync.stop() }
})
const messagesElement = ref<HTMLDivElement | null>(null), searchElement = ref<HTMLInputElement | null>(null), followBottom = ref(true)
function scrollToBottom() { void nextTick(() => { if (messagesElement.value) {messagesElement.value.scrollTop = messagesElement.value.scrollHeight} }) }
let scrollTimer: ReturnType<typeof setTimeout> | undefined
const onScroll = (event: Event) => { const element = event.currentTarget as HTMLElement; followBottom.value = element.scrollHeight - element.scrollTop - element.clientHeight < 160 }
watch(() => visibleMessages.value, () => {
  if (usageTarget.value && !visibleMessages.value.some(message => message.id === usageTarget.value?.messageId)) { closeUsage() }
  if (!followBottom.value) {return}
  clearTimeout(scrollTimer)
  scrollTimer = setTimeout(() => { scrollToBottom() }, 80)
}, { deep: true })
watch(() => chat.value.activeId, () => { closeUsage(); followBottom.value = true; void nextTick(() => { scrollToBottom() }) })
const dateLabel = (time: number) => new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric' })
function startChat() { newChat(); sidebarOpen.value = false }
function openChat(id: string) { if (batchMode.value) { toggleSelection(id); return }; selectSession(id); sidebarOpen.value = false }
function toggleSidebar() {
  if (window.innerWidth <= 760) { sidebarOpen.value = !sidebarOpen.value }
  else { setSiderCollapsed(!settings.value.siderCollapsed) }
}
async function toggleSearch() { searchOpen.value = !searchOpen.value; if (!searchOpen.value) { filter.value = '' } else { await nextTick(); searchElement.value?.focus() } }
function enterBatch() { batchMode.value = true; searchOpen.value = false; filter.value = ''; selectedIds.value = new Set(); pinRetry.value = null }
function exitBatch() { if (!bulkBusy.value) { batchMode.value = false; selectedIds.value = new Set(); pinRetry.value = null } }
function toggleSelection(id: string) {
  if (bulkBusy.value) { return }
  const next = new Set(selectedIds.value)
  if (next.has(id)) { next.delete(id) } else { next.add(id) }
  selectedIds.value = next; pinRetry.value = null
}
function toggleAll() {
  if (bulkBusy.value) { return }
  selectedIds.value = allSelected.value ? new Set() : new Set(chat.value.sessions.map(item => item.id)); pinRetry.value = null
}
watch(() => chat.value.sessions, sessions => {
  const available = new Set(sessions.map(item => item.id))
  selectedIds.value = new Set([...selectedIds.value].filter(id => available.has(id)))
})
async function batchPin() {
  if (!selectedIds.value.size || bulkBusy.value) { return }
  bulkBusy.value = true
  const pinned = shouldPin.value
  try {
    const result = await pinSessions([...selectedIds.value], pinned)
    selectedIds.value = new Set(result.failed)
    if (result.failed.length) { pinRetry.value = pinned; toast(`${result.failed.length} 个会话保存失败，请重试`) }
    else { bulkBusy.value = false; exitBatch(); toast(pinned ? '已置顶' : '已取消置顶') }
  } finally { bulkBusy.value = false }
}
async function batchDelete() {
  if (!selectedIds.value.size || bulkBusy.value) { return }
  const ids = [...selectedIds.value]
  bulkBusy.value = true
  try {
    const confirmed = await confirmAction({ title: `删除 ${ids.length} 个会话？`, content: '删除会同步到其他设备，并清理最后一次引用的托管附件副本。用户的原始文件会保留。', confirmText: '删除', danger: true })
    if (!confirmed) { return }
    const result = await removeSessions(ids)
    selectedIds.value = new Set(result.failed); pinRetry.value = null
    if (result.failed.length) { toast(`已删除 ${result.succeeded.length} 项，${result.failed.length} 项失败，请重试`) }
    else { bulkBusy.value = false; exitBatch(); toast(`已删除 ${result.succeeded.length} 个会话`) }
  } finally { bulkBusy.value = false }
}
async function sessionMenu(id: string) {
  try {
    const action = await chooseAction(['重命名', '删除聊天'])
    if (action === null) {return}
    if (action === 0) {
      const title = chat.value.sessions.find(item => item.id === id)?.title || ''
      const updatedTitle = await askText('重命名聊天', title)
      if (updatedTitle !== null) {renameSession(id, updatedTitle)}
    } else {
      const confirmed = await confirmAction({ title: '删除聊天', content: '删除会同步到其他设备，并清理最后一次引用的托管附件副本。', confirmText: '删除', danger: true })
      if (confirmed && !await removeSession(id)) {toast('删除失败，请重试')}
    }
  } catch { /* 用户取消操作菜单 */ }
}
function send() { if (canSend.value && !streaming.value) { followBottom.value = true; sendMessage(chat.value.activeId) } }
function keydown(event: KeyboardEvent) { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send() } }
async function syncNow() {
  if (!readWebDav().enabled) { settingsOpen.value = true; return }
  try { await platform().sync.sync() } catch (error) { toast(String(error)) }
}
function uploadLabel(id: string) {
  const task = uploads.value.tasks[id]
  return task?.status === 'done' ? '已上传' : task?.status === 'error' ? `${translate(task.error.key, task.error.params)} · 点击重试` : '正在保存和上传…'
}
function addFiles(files: File[]) {
  if (settings.value.model === 'deepseek-v4-pro') {
    toast(ATTACHMENT_MODEL_HINT)
    return
  }
  if (!settings.value.apiKey) {
    settingsOpen.value = true
    return
  }
  const error = addDraftFiles(chat.value.activeId, files, settings.value.apiKey)
  if (error) {
    toast(translate(error.key, error.params))
  }
}
async function chooseFiles() {
  if (settings.value.model === 'deepseek-v4-pro') { toast(ATTACHMENT_MODEL_HINT); return }
  if (!settings.value.apiKey) { settingsOpen.value = true; return }
  const input = document.createElement('input')
  input.type = 'file'; input.multiple = true
  input.onchange = () => addFiles(Array.from(input.files || []))
  input.click()
}
function dragOver(event: DragEvent) { if (event.dataTransfer?.types.includes('Files')) {event.preventDefault()} }
function dropFiles(event: DragEvent) {
  if (event.dataTransfer?.files.length) { event.preventDefault(); addFiles(Array.from(event.dataTransfer.files)) }
}
function beginEdit(message: Message) { if (message.role === 'user') { editing.value = message; editText.value = message.content } }
function submitEdit() {
  if (chat.value.activeId && editing.value && editMessage(chat.value.activeId, editing.value.id, editText.value)) {editing.value = null}
}
</script>
<style scoped>
.brand{gap:6px;font-size:20px;padding:0 2px 18px}.brand>img{width:30px;height:30px;flex-shrink:0}.brand-actions{display:flex;gap:2px;margin-left:auto}.new-chat{display:flex;align-items:center;justify-content:center;gap:7px;height:42px;padding:0 10px;border:1px solid var(--border);border-radius:24px;background:var(--bg);color:var(--ink);font-size:14px;box-shadow:0 1px 3px #00000008}.new-chat img{width:18px;height:18px}.new-chat:hover{border-color:#b7c5f9}.session-search{margin:14px 0 0;flex-shrink:0}
.sidebar-icon{display:flex;align-items:center;justify-content:center;width:28px;height:28px;min-width:28px;margin:0;padding:5px;background:transparent;border-radius:7px;color:var(--muted);font-size:21px;line-height:18px}.sidebar-icon img{width:18px;height:18px}.sidebar-icon:hover{background:var(--field)}.menu-toggle{display:none}
.session-list-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:38px;margin-top:14px;padding:0 8px;color:var(--muted);font-size:11px;flex-shrink:0}.batch-entry{margin:0;padding:3px 0;background:transparent;color:var(--muted);font-size:11px;line-height:20px}.batch-entry:hover{color:#4d6bfe}.session-content{min-width:0;flex:1}
.batch-header{display:flex;align-items:center;justify-content:space-between;min-height:32px;padding:0 2px;color:var(--ink);font-size:14px}.select-all{display:flex;align-items:center;gap:8px;margin:0;padding:4px 0;background:transparent;color:var(--muted);font-size:11px;line-height:20px}.selected-count{white-space:nowrap}.selection-circle{display:flex;align-items:center;justify-content:center;width:16px;height:16px;border:1px solid #cdd1da;border-radius:50%;color:white;font-size:11px;line-height:14px;flex-shrink:0}.selection-circle.checked{border-color:#4d6bfe;background:#4d6bfe}.session-check{display:flex;align-items:center;justify-content:center;width:24px;min-width:24px;height:28px;margin:0;padding:4px;background:transparent}.session-item.batch-item{display:flex;align-items:center;gap:5px;padding:3px 5px;min-height:34px}.session-item.selected{background:var(--field)}.session-group-label{display:block;padding:15px 8px 4px;color:var(--muted);font-size:11px}.batch-footer{display:flex;flex-shrink:0;gap:0;border-top:1px solid var(--border);padding-top:10px;margin-top:8px}.batch-footer button{display:flex;align-items:center;justify-content:center;gap:6px;flex:1;min-width:0;margin:0;padding:3px;background:transparent;color:var(--muted);font-size:12px;line-height:28px}.batch-footer button+button{border-left:1px solid var(--border);border-radius:0}.batch-footer img{width:16px;height:16px}.batch-footer button:hover{color:#4d6bfe}.batch-footer .batch-delete:hover{color:#d9363e}
.session-list{overflow-y:auto;overscroll-behavior:contain}.session-item{display:block;padding:10px 8px 8px;cursor:pointer}.session-title{display:block;width:100%;padding:0;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.session-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:20px;margin-top:4px}.session-menu{min-width:24px;height:20px;margin:0;padding:0 4px;border-radius:5px;background:transparent;color:var(--muted);font-size:16px;line-height:20px}.session-menu:hover{background:var(--border)}
.composer{padding:12px 14px 10px;border-radius:24px;background:var(--bg);box-shadow:0 2px 8px #00000008}.composer:focus-within{border-color:#c1ceff}
.prompt{height:58px;min-height:58px;font-size:15px}.composer-actions{align-items:flex-end;gap:8px}.composer-tools{flex:1;min-width:0;gap:8px}
.toggle{display:flex;align-items:center;gap:4px;min-height:32px;padding:5px 10px;border-radius:18px;border-color:#dfe4ee;font-size:11px;color:var(--muted)}.toggle img{width:14px;height:14px}.toggle.selected{border-color:#b9c9ff;background:#edf3ff;color:#4d6bfe}
.composer-send-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}.attach-button{display:flex;align-items:center;justify-content:center;width:28px;height:32px;margin:0;padding:5px;background:transparent;border-radius:8px}.attach-button img{width:18px;height:18px}.attach-button:hover{background:var(--field)}
.model-option-reason{display:block;max-width:150px;padding:4px 10px;color:var(--muted);font-size:10px;line-height:1.6}.model-option[disabled]{cursor:not-allowed}
.send-control{position:relative;display:flex;align-items:stretch;flex-shrink:0;margin-left:auto;background:#4d6bfe;border-radius:20px}
.send-control .send-button{margin:0;min-width:72px;padding:0 12px;border-radius:20px 0 0 20px;background:transparent;color:#fff;font-size:12px}
.model-menu-mask{position:fixed;inset:0;z-index:17}
.model-trigger{position:relative;z-index:18;display:flex;align-items:center;justify-content:center;min-width:28px;height:32px;margin:0;padding:0 8px;background:transparent;border-left:1px solid #ffffff40;border-radius:0 20px 20px 0;color:#fff;cursor:pointer}
.model-menu{position:absolute;right:0;bottom:calc(100% + 8px);z-index:18;min-width:124px;padding:5px;background:var(--bg);color:var(--ink);border:1px solid var(--border);border-radius:12px;box-shadow:0 5px 24px #0002}
.model-option{display:flex;align-items:center;justify-content:space-between;gap:24px;width:100%;margin:0;padding:0 12px;border-radius:7px;background:transparent;color:var(--ink);font-size:13px;line-height:36px;text-align:left;white-space:nowrap}
.model-option:hover,.model-option.selected{background:var(--field)}
.dark .toggle.selected{background:#2c385a;border-color:#475681;color:#bbcbff}
@media(min-width:761px){.sidebar-collapsed .sidebar{display:none}.sidebar-collapsed .menu-toggle{display:flex}}
@media(max-width:760px){.menu-toggle{display:flex}.composer{padding:10px 12px}.prompt{font-size:14px}.composer-tools{gap:5px}.toggle{padding:4px 6px;font-size:10px}.toggle img{width:13px;height:13px}.composer-send-actions{gap:4px}}
</style>
