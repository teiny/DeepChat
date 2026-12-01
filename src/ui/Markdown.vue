<template>
  <view class="markdown" :content="content" :change:content="renderer.update" />
</template>
<script lang="ts">
import { defineComponent } from 'vue'
import { platform } from '../services/platform/index.js'
// oxlint-disable-next-line import/no-default-export -- Vue 单文件组件入口。
export default defineComponent({
  props: { content: { type: String, default: '' } },
  methods: {
    openLink(url: string) { platform().openExternal(url) },
    copyCode(text: string) { platform().copyText(text) },
  },
})
</script>
<script module="renderer" lang="renderjs">
import MarkdownIt from 'markdown-it'
import DOMPurify from 'dompurify'
import katex from 'katex'
import Prism from 'prismjs'
import 'prismjs/components/prism-typescript'
import 'prismjs/components/prism-python'
import 'prismjs/components/prism-json'

const md = new MarkdownIt({ html: false, linkify: true, breaks: true, highlight(code, lang) {
  return Prism.languages[lang] ? Prism.highlight(code, Prism.languages[lang], lang) : ''
} })
md.inline.ruler.before('escape', 'math', (state, silent) => {
  const rest = state.src.slice(state.pos)
  const open = rest.startsWith('\\(') ? '\\(' : rest.startsWith('$$') ? '$$' : rest.startsWith('$') ? '$' : rest.startsWith('\\[') ? '\\[' : ''
  if (!open) return false
  const close = open === '\\(' ? '\\)' : open === '\\[' ? '\\]' : open
  const end = state.src.indexOf(close, state.pos + open.length)
  if (end < 0) return false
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
  : fence(tokens, index, options, env, renderer)
let diagramRenderer
export default {
  data() { return { sequence: 0 } },
  methods: {
    async update(content) {
      const sequence = ++this.sequence
      this.$el.innerHTML = DOMPurify.sanitize(md.render(content || ''), { ADD_TAGS: ['math', 'semantics', 'annotation'], ADD_ATTR: ['xmlns'] })
      this.$el.onclick = event => {
        const anchor = event.target.closest('a')
        if (anchor) { event.preventDefault(); this.$ownerInstance.callMethod('openLink', anchor.getAttribute('href')) }
      }
      this.$el.querySelectorAll('pre:not(.mermaid)').forEach(pre => {
        const button = document.createElement('button')
        button.textContent = '复制'
        button.className = 'copy-code'
        button.onclick = () => this.$ownerInstance.callMethod('copyCode', pre.querySelector('code')?.textContent || '')
        pre.appendChild(button)
      })
      const diagrams = this.$el.querySelectorAll('.mermaid')
      if (diagrams.length) {
        try {
          diagramRenderer ||= (await import('mermaid')).default
          if (sequence !== this.sequence) return
          diagramRenderer.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, maxTextSize: 50000 })
          await diagramRenderer.run({ nodes: diagrams })
        } catch { /* 不完整的流式图表保留原始代码，下次增量重试 */ }
      }
    },
  },
}
</script>
<style>
@import 'katex/dist/katex.min.css';
@import 'prismjs/themes/prism-tomorrow.css';
</style>
