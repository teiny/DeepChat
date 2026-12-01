<template>
  <view class="shell" :class="{ dark, 'sidebar-open': sidebarOpen }" @dragover.prevent @drop.prevent="dropFiles">
    <template v-if="initialized">
      <view v-if="sidebarOpen" class="sidebar-backdrop" @click="sidebarOpen = false" />
      <view class="sidebar">
        <view class="brand"><image src="/static/deepchat.svg" /><text>DeepChat</text><view class="mobile-only text-button" @click="sidebarOpen = false">×</view></view>
        <button class="new-chat" @click="startChat">＋ 新对话</button>
        <input class="session-search" :value="filter" @input="filter = inputValue($event)" placeholder="搜索聊天标题" />
        <scroll-view scroll-y class="session-list">
          <view v-for="item in filteredSessions" :key="item.id" class="session-item" :class="{ active: chat.activeId === item.id }">
            <view class="session-title" @click="openChat(item.id)"><text>{{ item.title || '未命名会话' }}</text><text class="session-date">{{ dateLabel(item.updatedAt) }}</text></view>
            <view class="session-menu text-button" @click="sessionMenu(item.id)">···</view>
          </view>
          <text v-if="!chat.sessions.length" class="empty-list">对话会自动保存到此设备</text>
        </scroll-view>
        <view class="sidebar-footer">
          <view class="sync-line" @click="syncNow"><text class="status-dot" :class="sync.phase" /><text>{{ syncText }}</text><text v-if="sync.pending && sync.phase !== 'syncing'"> · 待同步</text></view>
          <text v-if="sync.phase === 'error'" class="sync-error" @click="settingsOpen = true">{{ sync.error }}</text>
          <view class="text-button settings-button" @click="settingsOpen = true">⚙ 设置</view>
        </view>
      </view>
      <view class="main">
        <view class="topbar"><view class="text-button menu-toggle" @click="sidebarOpen = !sidebarOpen">☰</view><text>{{ session?.title || '新对话' }}</text><view class="text-button mobile-only" @click="settingsOpen = true">设置</view></view>
        <scroll-view class="messages" scroll-y :scroll-top="scrollTop" :scroll-with-animation="false" @scroll="onScroll">
          <view v-if="!session" class="welcome"><image src="/static/deepchat.svg" /><text class="welcome-title">有什么可以帮你？</text><text class="muted">对话保存在本机，可通过你的 WebDAV 服务同步</text><button v-if="!settings.apiKey" size="mini" @click="settingsOpen = true">配置 DeepSeek API Key</button></view>
          <view v-else class="message-column">
            <view v-if="chat.sessionLoadErrors[session.id] || chat.sessionSaveErrors[session.id]" class="error-box" @click="retrySaveSessions">本地读取或保存失败，点击重试。当前内容仍保留在内存中。</view>
            <MessageView v-for="message in visibleMessages" :key="message.id" :message="message" :session-id="session.id" :busy="streaming" :versions="versions.get(message.id)" @edit="beginEdit" />
          </view>
          <view v-if="chat.activeId && !session" class="error-box">{{ chat.sessionLoadErrors[chat.activeId] ? '会话加载失败，请重新选择' : '正在加载会话…' }}</view>
          <view id="message-end" class="message-end" />
        </scroll-view>
        <view class="composer-wrap">
          <view class="composer">
            <view class="draft-files" v-if="draft.attachments.length">
              <view v-for="file in draft.attachments" :key="file.id" class="draft-file"><text>{{ file.file.name }}</text><text class="muted small" @click="retryDraftAttachment(chat.activeId, file.id, settings.apiKey || '')">{{ uploadLabel(file.id) }}</text><view class="text-button" @click="removeDraftAttachment(chat.activeId, file.id)">×</view></view>
            </view>
            <textarea class="prompt" :value="draft.text" @input="setDraftText(chat.activeId, inputValue($event))" :maxlength="-1" :disabled="chat.clearingHistory" :placeholder="settings.apiKey ? '给 DeepChat 发送消息' : '请先在设置中配置 API Key'" confirm-type="send" @confirm="send" @keydown="keydown" />
            <view class="composer-actions">
              <view class="composer-tools"><view class="text-button attach-button" @click="chooseFiles">＋ 附件</view><Speech v-if="settings.apiKey" mode="input" :api-key="settings.apiKey" @text="recognized" /><view class="toggle" :class="{ selected: settings.thinking }" @click="setThinking(!settings.thinking)">深度思考</view><view class="toggle" :class="{ selected: settings.search }" @click="setSearch(!settings.search)">联网搜索</view></view>
              <button v-if="streaming" class="send-button" size="mini" @click="stopReply(chat.activeId!)">■ 停止</button><button v-else class="send-button" data-primary="true" size="mini" :disabled="!canSend" @click="send">发送 ↑</button>
            </view>
          </view>
          <text class="composer-hint">内容由 AI 生成，请仔细甄别。附件原件不会同步。</text>
        </view>
      </view>
      <Settings v-if="settingsOpen" @close="settingsOpen = false" />
      <view v-if="editing" class="modal-mask"><view class="edit-dialog"><text class="section-title">编辑消息并创建新分支</text><textarea class="edit-text" :value="editText" @input="editText = inputValue($event)" :maxlength="-1" /><view class="row"><button size="mini" @click="editing = null">取消</button><button size="mini" data-primary="true" @click="submitEdit">保存并发送</button></view></view></view>
    </template>
    <view v-else class="startup"><image src="/static/deepchat.svg" /><text>{{ startupError || '正在加载本地数据…' }}</text><button v-if="startupError" size="mini" @click="boot">重试</button></view>
  </view>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { initializePlatform, platform, readWebDav } from '../../services/platform/index.js'
import { useChatStore, initChat, bindChatPersistence, newChat, selectSession, sendMessage, stopReply, renameSession, removeSession, editMessage, retrySaveSessions } from '../../services/chat/store.js'
import { useSettings, bindSettingsSync, setThinking, setSearch } from '../../services/settings.js'
import { useDrafts, getDraft, addDraftFiles, setDraftText, removeDraftAttachment, retryDraftAttachment, prepareDraftMessage } from '../../services/chat/drafts.js'
import { useUploads } from '../../services/attachments.js'
import { getVisibleMessages, buildMessageVersions } from '../../services/chat/branches.js'
import { translate } from '../../i18n/index.js'
import { useStore } from '../../ui/store.js'
import Settings from '../../ui/Settings.vue'
import MessageView from '../../ui/Message.vue'
import Speech from '../../ui/Speech.vue'
import type { Message } from '../../services/chat/types.js'
import type { SyncStatus } from '../../services/sync/webdav.js'
const chat = useStore(useChatStore), settings = useStore(useSettings), drafts = useStore(useDrafts), uploads = useStore(useUploads)
const initialized = ref(false), startupError = ref(''), settingsOpen = ref(false), sidebarOpen = ref(false), filter = ref('')
const sync = ref<SyncStatus>({ phase: 'disabled', lastSuccess: null, error: '', pending: false })
const systemDark = ref(false)
const dark = computed(() => settings.value.themePreference === 'dark' || settings.value.themePreference === 'system' && systemDark.value)
const session = computed(() => chat.value.activeId ? chat.value.sessionCache[chat.value.activeId] : undefined)
const visibleMessages = computed(() => session.value ? getVisibleMessages(session.value) : [])
const versions = computed(() => session.value ? buildMessageVersions(session.value, new Map()) : new Map())
const draft = computed(() => { void drafts.value; return getDraft(chat.value.activeId) })
const streaming = computed(() => !!chat.value.activeId && !!chat.value.streaming[chat.value.activeId])
const canSend = computed(() => !!settings.value.apiKey && !chat.value.clearingHistory && !!prepareDraftMessage(draft.value, uploads.value.tasks))
const filteredSessions = computed(() => chat.value.sessions.filter(item => item.title.toLowerCase().includes(filter.value.toLowerCase())))
const syncText = computed(() => ({ disabled: 'WebDAV 未开启', syncing: '正在同步…', error: '同步失败', idle: sync.value.lastSuccess ? `已同步 ${new Date(sync.value.lastSuccess).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '等待同步' })[sync.value.phase])
const inputValue = (event: unknown) => String((event as { detail: { value: unknown } }).detail.value)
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
    // #ifdef H5
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const update = () => { systemDark.value = media.matches }
    update(); media.addEventListener('change', update); cleanup.push(() => media.removeEventListener('change', update))
    pasteListener = event => {
      const files = Array.from(event.clipboardData?.files || [])
      if (files.length && !settingsOpen.value) { event.preventDefault(); addFiles(files) }
    }
    document.addEventListener('paste', pasteListener)
    // #endif
    // #ifdef APP-PLUS
    systemDark.value = uni.getSystemInfoSync().theme === 'dark'
    // #endif
  } catch (error) { startupError.value = error instanceof Error ? error.message : String(error) }
}
onMounted(boot)
onUnmounted(() => {
  clearTimeout(scrollTimer)
  for (const unsubscribe of cleanup) {unsubscribe()}
  // #ifdef H5
  if (pasteListener) {document.removeEventListener('paste', pasteListener)}
  // #endif
  if (initialized.value) { platform().emit('out', true); platform().sync.stop() }
})
const scrollTop = ref(0), followBottom = ref(true)
let scrollTimer: ReturnType<typeof setTimeout> | undefined
const onScroll = (event: unknown) => { followBottom.value = (event as { detail: { scrollHeight: number } }).detail.scrollHeight - (event as { detail: { scrollTop: number } }).detail.scrollTop < (uni.getSystemInfoSync().windowHeight - 180) + 160 }
watch(() => visibleMessages.value, () => {
  if (!followBottom.value) {return}
  clearTimeout(scrollTimer)
  scrollTimer = setTimeout(() => { scrollTop.value += 100000 }, 80)
}, { deep: true })
watch(() => chat.value.activeId, () => { followBottom.value = true; void nextTick(() => { scrollTop.value += 100000 }) })
const dateLabel = (time: number) => new Date(time).toLocaleDateString([], { month: 'short', day: 'numeric' })
function startChat() { newChat(); sidebarOpen.value = false }
function openChat(id: string) { selectSession(id); sidebarOpen.value = false }
async function sessionMenu(id: string) {
  try {
    const result = await uni.showActionSheet({ itemList: ['重命名', '删除聊天'] })
    if (result.tapIndex === 0) {
      const title = chat.value.sessions.find(item => item.id === id)?.title || ''
      const result = await uni.showModal({ title: '重命名聊天', editable: true, content: title, placeholderText: '聊天标题' })
      if (result.confirm) {renameSession(id, result.content || '')}
    } else {
      const result = await uni.showModal({ title: '删除聊天', content: '删除会同步到其他设备，并清理最后一次引用的托管附件副本。', confirmText: '删除', confirmColor: '#d9363e' })
      if (result.confirm && !await removeSession(id)) {toast('删除失败，请重试')}
    }
  } catch { /* 用户取消操作菜单 */ }
}
function toast(title: string) { uni.showToast({ title, icon: 'none' }) }
function send() { if (canSend.value && !streaming.value) { followBottom.value = true; sendMessage(chat.value.activeId) } }
function recognized(text: string) { setDraftText(chat.value.activeId, [draft.value.text, text].filter(Boolean).join('\n')) }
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
  if (!settings.value.apiKey) {
    settingsOpen.value = true
    // #ifdef APP-PLUS
    void import('../../services/platform/native.js').then(native => native.discardPickedFiles(files))
    // #endif
    return
  }
  const error = addDraftFiles(chat.value.activeId, files, settings.value.apiKey)
  if (error) {
    toast(translate(error.key, error.params))
    // #ifdef APP-PLUS
    void import('../../services/platform/native.js').then(native => native.discardPickedFiles(files))
    // #endif
  }
}
async function chooseFiles() {
  if (!settings.value.apiKey) { settingsOpen.value = true; return }
  // #ifdef H5
  const input = document.createElement('input')
  input.type = 'file'; input.multiple = true
  input.onchange = () => addFiles(Array.from(input.files || []))
  input.click()
  // #endif
  // #ifdef APP-PLUS
  try {
    const action = await uni.showActionSheet({ itemList: ['选择文件', '选择图片 / 拍照'] })
    if (action.tapIndex === 0) { const { chooseAndroidDocument } = await import('../../services/platform/native.js'); addFiles(await chooseAndroidDocument()) }
    else {
      const result = await uni.chooseImage({ count: 9, sizeType: ['original'], sourceType: ['album', 'camera'] })
      const paths = result.tempFilePaths as string[]
      const files = await Promise.all(paths.map(async nativePath => {
        const info = await uni.getImageInfo({ src: nativePath })
        const name = nativePath.split('/').pop() || 'image.jpg'
        const file = await new Promise<PlusIoFile>((resolve, reject) => plus.io.resolveLocalFileSystemURL(nativePath, entry => (entry as unknown as PlusIoFileEntry).file(resolve, reject), reject))
        return { name, nativePath, size: file.size, type: `image/${info.type === 'jpg' ? 'jpeg' : info.type}` } as unknown as File
      }))
      addFiles(files)
    }
  } catch (error) { if (!String(error).includes('cancel')) {toast(String(error))} }
  // #endif
}
function dropFiles(event: DragEvent) {
  // #ifdef H5
  if (event.dataTransfer?.files.length) {addFiles(Array.from(event.dataTransfer.files))}
  // #endif
}
function beginEdit(message: Message) { if (message.role === 'user') { editing.value = message; editText.value = message.content } }
function submitEdit() {
  if (chat.value.activeId && editing.value && editMessage(chat.value.activeId, editing.value.id, editText.value)) {editing.value = null}
}
</script>
