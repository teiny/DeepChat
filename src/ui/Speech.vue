<template>
  <view class="speech-control" :payload="payload" :change:payload="audio.configure">
    <!-- #ifdef H5 -->
    <view v-if="mode === 'input'" class="voice-input" role="button" :title="label" :aria-label="label" @click="audio.toggle"><image v-if="inputIdle" src="/static/icons/microphone.svg" /><text v-else>{{ label }}</text></view>
    <view v-else class="speech-action" :class="{ active: readIcon !== 'volume' }" role="button" tabindex="0" :title="label" :aria-label="label" @click="audio.toggle" @keydown.enter.prevent="audio.toggle" @keydown.space.prevent="audio.toggle"><image :class="{ spinning: readIcon === 'loading' }" :src="`/static/icons/${readIcon}.svg`" /></view>
    <!-- #endif -->
    <!-- #ifdef APP-PLUS -->
    <view v-if="mode === 'input'" class="voice-input" role="button" :title="label" :aria-label="label" @click="nativeToggle"><image v-if="inputIdle" src="/static/icons/microphone.svg" /><text v-else>{{ label }}</text></view>
    <view v-else class="speech-action" :class="{ active: readIcon !== 'volume' }" role="button" tabindex="0" :title="label" :aria-label="label" @click="audio.toggle"><image :class="{ spinning: readIcon === 'loading' }" :src="`/static/icons/${readIcon}.svg`" /></view>
    <!-- #endif -->
  </view>
</template>
<script lang="ts">
import { computed, defineComponent, onBeforeUnmount, ref } from 'vue'
import { createId } from '../utils/id.js'
import { API_ORIGIN } from '../services/api/client.js'
// #ifdef APP-PLUS
import { ensureNativeDirectory, removeNativeTemporaryFile } from '../services/platform/native.js'
// #endif
// oxlint-disable-next-line import/no-default-export -- Vue 单文件组件入口。
export default defineComponent({
  props: {
    mode: { type: String, default: 'read' }, apiKey: { type: String, required: true },
    text: { type: String, default: '' }, voice: { type: String, default: 'stella' },
  },
  emits: ['text'],
  setup(props, { emit }) {
    const status = ref('idle')
    const payload = computed(() => ({ ...props, origin: API_ORIGIN }))
    const label = computed(() => status.value === 'recording' ? '■ 结束录音' : status.value === 'loading' ? '处理中…' : status.value === 'playing' ? '■ 停止朗读' : props.mode === 'input' ? '语音' : '朗读')
    const readIcon = computed(() => status.value === 'loading' ? 'loading' : status.value === 'playing' ? 'stop' : 'volume')
    const inputIdle = computed(() => status.value === 'idle')
    const setStatus = (value: string) => { status.value = value }
    const recognized = (text: string) => { emit('text', text) }
    const failed = (message: string) => { status.value = 'idle'; uni.showToast({ title: message || '语音处理失败', icon: 'none' }) }
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // #ifdef APP-PLUS
    let recorder: PlusAudioAudioRecorder | undefined
    async function nativeToggle() {
      if (recorder && status.value === 'recording') { recorder.stop(); return }
      if (status.value !== 'idle') { return }
      if (!props.apiKey) { failed('请先配置 API Key'); return }
      try {
        await ensureNativeDirectory()
        recorder = plus.audio.getRecorder()
        if (!recorder) { throw new Error('此设备无法录音') }
        const filename = `_doc/deepseek-attachments/voice-${createId()}.wav`
        status.value = 'recording'
        recorder.record({ filename, format: 'wav', samplerate: '16000' }, async (path: string) => {
          clearTimeout(timer)
          if (!alive) { await removeNativeTemporaryFile(path).catch(() => {}); return }
          status.value = 'loading'
          try {
            const result = await uni.uploadFile({ url: `${API_ORIGIN}/v1/tools/asr`, filePath: path, name: 'file', header: { Authorization: `Bearer ${props.apiKey}` } })
            if (result.statusCode < 200 || result.statusCode >= 300) { throw new Error(`语音识别失败：${result.statusCode}`) }
            const body = JSON.parse(result.data)
            if (typeof body.text !== 'string') { throw new Error('语音识别响应无效') }
            if (alive) { emit('text', body.text) }
          } catch (error) { if (alive) { failed(String(error)) } }
          finally { status.value = 'idle'; await removeNativeTemporaryFile(path).catch(() => {}) }
        }, (error: { message?: string }) => { clearTimeout(timer); failed(error.message || '录音失败') })
        timer = setTimeout(() => recorder?.stop(), 120000)
      } catch (error) { failed(String(error)) }
    }
    // #endif
    onBeforeUnmount(() => {
      alive = false; clearTimeout(timer)
      // #ifdef APP-PLUS
      recorder?.stop()
      // #endif
    })
    return { payload, label, readIcon, inputIdle, setStatus, recognized, failed,
      // #ifdef APP-PLUS
      nativeToggle,
      // #endif
    }
  },
})
</script>
<style scoped>
.speech-action{display:flex;align-items:center;justify-content:center;width:28px;height:28px;padding:5px;border-radius:7px;cursor:pointer}.speech-action image{width:18px;height:18px}.speech-action:hover,.speech-action.active{background:var(--field)}.speech-action:focus-visible{outline:2px solid #8ca2ff;outline-offset:1px}.spinning{animation:speech-spin 1s linear infinite}@keyframes speech-spin{to{transform:rotate(360deg)}}
.voice-input{display:flex;align-items:center;justify-content:center;min-width:28px;height:32px;padding:5px;border-radius:8px;cursor:pointer;font-size:10px;white-space:nowrap}.voice-input image{width:18px;height:18px}.voice-input:hover{background:var(--field)}
</style>
<script module="audio" lang="renderjs">
import { startRecording } from '../services/speech/recorder.ts'
let playing
export default {
  data() { return { options: {}, controller: null, context: null, recording: null, finishTimer: null, disposed: false } },
  beforeUnmount() { this.disposed = true; this.stop() },
  methods: {
    configure(options) { this.options = options },
    status(value) { this.$ownerInstance.callMethod('setStatus', value) },
    stop() {
      clearTimeout(this.finishTimer)
      this.controller?.abort(); this.controller = null
      this.recording?.cancel(); this.recording = null
      if (this.context) { this.context.close().catch(() => {}); this.context = null }
      if (playing === this) playing = null
      this.status('idle')
    },
    async toggle() {
      if (this.recording) {
        try { const audio = await this.recording.stop(); this.recording = null; if (audio) await this.transcribe(audio); else this.stop() }
        catch (error) { this.stop(); this.$ownerInstance.callMethod('failed', error.message || '语音处理失败') }
        return
      }
      if (this.controller) { this.stop(); return }
      if (!this.options.apiKey) { this.$ownerInstance.callMethod('failed', '请先配置 API Key'); return }
      if (playing) playing.stop()
      playing = this
      try {
        if (this.options.mode === 'input') {
          const recording = await startRecording(() => this.toggle())
          if (this.disposed) { recording.cancel(); return }
          this.recording = recording
          this.status('recording')
        } else await this.speak()
      } catch (error) { this.stop(); this.$ownerInstance.callMethod('failed', error.message || '语音处理失败') }
    },
    async transcribe(audio) {
      this.status('loading')
      const form = new FormData(); form.append('file', audio, 'recording.wav')
      this.controller = new AbortController()
      try {
        const response = await fetch(`${this.options.origin}/v1/tools/asr`, { method: 'POST', headers: { Authorization: `Bearer ${this.options.apiKey}` }, body: form, signal: this.controller.signal })
        if (!response.ok) throw new Error(`语音识别失败：${response.status}`)
        const body = await response.json()
        if (typeof body.text !== 'string') throw new Error('语音识别响应无效')
        this.$ownerInstance.callMethod('recognized', body.text)
      } finally { this.stop() }
    },
    async speak() {
      this.controller = new AbortController()
      const controller = this.controller
      const context = new AudioContext({ sampleRate: 24000 })
      this.context = context
      await context.resume()
      this.status('loading')
      const response = await fetch(`${this.options.origin}/v1/tools/tts`, { method: 'POST', headers: { Authorization: `Bearer ${this.options.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ text: this.options.text, voice_id: this.options.voice, format: 'pcm', filter_markdown: true }), signal: controller.signal })
      if (!response.ok || !response.body) throw new Error(`朗读失败：${response.status}`)
      const reader = response.body.getReader()
      controller.signal.addEventListener('abort', () => reader.cancel().catch(() => {}), { once: true })
      let next = context.currentTime + 0.1, rest = new Uint8Array(0)
      for (;;) {
        const { done, value } = await reader.read()
        if (done || controller.signal.aborted) break
        const bytes = new Uint8Array(rest.length + value.length); bytes.set(rest); bytes.set(value, rest.length)
        const count = Math.floor(bytes.length / 2)
        rest = bytes.slice(count * 2)
        if (!count) continue
        const view = new DataView(bytes.buffer), samples = new Float32Array(count)
        for (let index = 0; index < count; index++) samples[index] = view.getInt16(index * 2, true) / 32768
        const buffer = context.createBuffer(1, count, 24000); buffer.copyToChannel(samples, 0)
        const source = context.createBufferSource(); source.buffer = buffer; source.connect(context.destination)
        next = Math.max(next, context.currentTime); source.start(next); next += buffer.duration
        this.status('playing')
      }
      if (!controller.signal.aborted) this.finishTimer = setTimeout(() => this.stop(), Math.max(0, next - context.currentTime) * 1000)
    },
  },
}
</script>
