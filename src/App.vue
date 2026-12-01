<script setup lang="ts">
import { onHide, onShow } from '@dcloudio/uni-app'
import { platform } from './services/platform/index.js'
onShow(() => { try { platform().emit('enter'); platform().sync.schedule(0) } catch { /* 页面负责初始化与错误展示 */ } })
onHide(() => { try { platform().emit('out', false) } catch { /* 尚未完成初始化 */ } })
</script>
<style>
@import './ui/app.css';
</style>
