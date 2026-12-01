<template><div ref="root" class="markdown" @click="click" /></template>
<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import katex from 'katex'
import Prism from 'prismjs'
import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-json'
import { platform } from '../services/platform/index.js'

const props = defineProps<{ content: string }>()
const root = ref<HTMLDivElement | null>(null)
const md = new MarkdownIt({ html: false, linkify: true, breaks: true, highlight(code, lang) {
  return Prism.languages[lang] ? Prism.highlight(code, Prism.languages[lang], lang) : ''
} })
md.inline.ruler.before('escape', 'math', (state, silent) => {
  const rest = state.src.slice(state.pos)
  const open = rest.startsWith('\\(') ? '\\(' : rest.startsWith('$$') ? '$$' : rest.startsWith('$') ? '$' : rest.startsWith('\\[') ? '\\[' : ''
  if (!open) {return false}
  const close = open === '\\(' ? '\\)' : open === '\\[' ? '\\]' : open
  const end = state.src.indexOf(close, state.pos + open.length)
  if (end < 0) {return false}
  if (!silent) {
    const token = state.push('math_inline', '', 0)
    token.content = state.src.slice(state.pos + open.length, end)
    token.meta = { display: open === '$$' || open === '\\[' }
  }
  state.pos = end + close.length
  return true
})
md.renderer.rules.math_inline = (tokens, index) => katex.renderToString(tokens[index].content, { displayMode: tokens[index].meta.display, throwOnError: false, trust: false, strict: 'ignore' })
const fence = md.renderer.rules.fence
md.renderer.rules.fence = (tokens, index, options, env, renderer) => tokens[index].info.trim() === 'mermaid'
  ? `<pre class="mermaid">${md.utils.escapeHtml(tokens[index].content)}</pre>`
  : fence?.(tokens, index, options, env, renderer) || ''
let diagramRenderer: (typeof import('mermaid'))['default'] | undefined
let sequence = 0
async function render() {
  const element = root.value, ticket = ++sequence
  if (!element) {return}
  element.innerHTML = DOMPurify.sanitize(md.render(props.content || ''), { ADD_TAGS: ['math', 'semantics', 'annotation'], ADD_ATTR: ['xmlns'] })
  element.querySelectorAll('pre:not(.mermaid)').forEach(pre => {
    const button = document.createElement('button')
    button.type = 'button'; button.textContent = '复制'; button.className = 'copy-code'
    pre.appendChild(button)
  })
  const diagrams = element.querySelectorAll<HTMLElement>('.mermaid')
  if (diagrams.length) {
    try {
      // Mermaid 的节点提示依赖 selection.transition，显式加载以保留 D3 扩展。
      await import('d3-transition')
      diagramRenderer ||= (await import('mermaid')).default
      if (ticket !== sequence || !element.isConnected) {return}
      diagramRenderer.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, maxTextSize: 50000 })
      await diagramRenderer.run({ nodes: diagrams })
    } catch { /* 不完整的流式图表保留原始代码，下次增量重试 */ }
  }
}
function click(event: MouseEvent) {
  if (!(event.target instanceof Element)) {return}
  const copy = event.target.closest('.copy-code')
  if (copy) { void platform().copyText(copy.closest('pre')?.querySelector('code')?.textContent || ''); return }
  const anchor = event.target.closest('a')
  if (anchor) { event.preventDefault(); platform().openExternal(anchor.getAttribute('href') || '') }
}
onMounted(render)
watch(() => props.content, render, { flush: 'post' })
onUnmounted(() => { sequence++ })
</script>
<style>
@import 'katex/dist/katex.min.css';
@import 'prismjs/themes/prism-tomorrow.css';
</style>
