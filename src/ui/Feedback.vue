<template>
  <div v-if="notice" class="toast" role="status">{{ notice }}</div>
  <div v-if="dialog" class="feedback-mask" @click.self="dialog.finish(null)">
    <section class="feedback-dialog" :class="{ 'action-menu': dialog.choices }" role="dialog" aria-modal="true" :aria-label="dialog.title">
      <h2>{{ dialog.title }}</h2>
      <template v-if="dialog.choices">
        <button v-for="(choice, index) in dialog.choices" :key="choice" type="button" @click="dialog.finish(String(index))">{{ choice }}</button>
        <button type="button" class="dialog-cancel" @click="dialog.finish(null)">取消</button>
      </template>
      <form v-else @submit.prevent="dialog.finish(dialog.editable ? text : 'confirm')">
        <input v-if="dialog.editable" ref="editor" v-model="text" class="field" aria-label="聊天标题" placeholder="聊天标题" />
        <p v-else>{{ dialog.content }}</p>
        <div class="dialog-actions"><button type="button" class="dialog-cancel" @click="dialog.finish(null)">取消</button><button type="submit" class="dialog-confirm" :class="{ 'confirm-danger': dialog.danger }">{{ dialog.confirmText || '确定' }}</button></div>
      </form>
    </section>
  </div>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { clearFeedback, useFeedback } from '../services/feedback.js'
import { useStore } from './store.js'
const feedback = useStore(useFeedback)
const dialog = computed(() => feedback.value.dialog), notice = computed(() => feedback.value.notice)
const text = ref(''), editor = ref<HTMLInputElement | null>(null)
watch(dialog, async value => {
  text.value = value?.content || ''
  await nextTick()
  editor.value?.focus()
})
const escape = (event: KeyboardEvent) => {
  if (event.key === 'Escape' && dialog.value) { event.preventDefault(); dialog.value.finish(null) }
}
onMounted(() => document.addEventListener('keydown', escape))
onUnmounted(() => { document.removeEventListener('keydown', escape); clearFeedback() })
</script>
<style scoped>
.toast{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);max-width:85vw;padding:12px 20px;border-radius:10px;background:#252833dd;color:#fff;font-size:13px;z-index:100;pointer-events:none;text-align:center}
.feedback-mask{position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;padding:24px;background:#1116}.feedback-dialog{width:380px;max-width:100%;padding:22px;border:1px solid var(--border);border-radius:16px;background:var(--bg);box-shadow:0 12px 60px #0003}.feedback-dialog h2{margin:0 0 16px;font-size:17px;font-weight:600}.feedback-dialog p{margin:0;font-size:13px;line-height:1.8;white-space:pre-wrap}.dialog-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:24px}.dialog-confirm{background:#4d6bfe;color:#fff}.dialog-confirm.confirm-danger{background:#d9363e}.action-menu{width:300px}.action-menu>button{display:block;width:100%;margin-top:6px;padding:8px 14px;text-align:left}.action-menu>.dialog-cancel{margin-top:16px;text-align:center}
</style>
