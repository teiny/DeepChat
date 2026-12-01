<template>
  <div class="modal-mask" @click.self="$emit('close')">
    <section class="settings-dialog" role="dialog" aria-modal="true" aria-label="设置">
      <div class="dialog-header"><span>设置</span><button type="button" class="text-button" @click="$emit('close')">关闭</button></div>
      <div class="settings-scroll">
        <h2 class="section-title">DeepSeek API</h2>
        <label class="field-label" for="api-key">API Key（仅保存在此设备）</label>
        <input id="api-key" v-model="apiKey" class="field" type="password" placeholder="sk-…" />
        <div class="row"><button type="button" :disabled="busy" @click="saveKey">保存密钥</button><button type="button" :disabled="busy || !apiKey.trim()" @click="testKey">验证密钥</button></div>
        <h2 class="section-title">WebDAV 同步</h2>
        <span class="hint">先在服务中创建一个专用目录，两个发行版填写同一地址。只同步聊天和普通设置，附件原件、API Key、WebDAV 密码留在本机。</span>
        <label class="field-label" for="dav-url">目录地址</label><input id="dav-url" v-model="dav.url" class="field" placeholder="https://dav.example.com/DeepChat/" />
        <label class="field-label" for="dav-user">用户名</label><input id="dav-user" v-model="dav.username" class="field" />
        <label class="field-label" for="dav-password">密码 / 应用密码</label><input id="dav-password" v-model="dav.password" class="field" type="password" />
        <label class="switch-row"><span>自动同步</span><input v-model="dav.enabled" class="switch" type="checkbox" role="switch" aria-label="自动同步" /></label>
        <span class="hint">Web 版要求服务允许当前页面跨域访问，支持 GET、PUT、DELETE、OPTIONS，以及 Authorization、Content-Type、If-Match、If-None-Match 请求头。文件 GET 响应需返回强 ETag，并包含 Access-Control-Expose-Headers: ETag，仅在 OPTIONS 响应设置无效。HTTPS 页面需连接 HTTPS 服务。</span>
        <div class="row"><button type="button" :disabled="busy || !dav.url.trim()" @click="testDav">测试连接</button><button type="button" data-primary="true" :disabled="busy" @click="saveDav">保存同步配置</button><button type="button" :disabled="busy || !readWebDav().enabled" @click="syncNow">立即同步</button></div>
        <span v-if="feedback" :class="failed ? 'error-text' : 'success-text'">{{ feedback }}</span>
        <h2 class="section-title">偏好</h2>
        <label class="switch-row"><span>主题</span><select :value="settings.themePreference" class="picker-value" aria-label="主题" @change="setThemePreference(value($event) as ThemePreference)"><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label>
        <label class="switch-row"><span>语言</span><select :value="settings.locale" class="picker-value" aria-label="语言" @change="setLocale(value($event) as Locale)"><option value="zh-CN">简体中文</option><option value="en-US">English</option></select></label>
        <label class="field-label" for="location-region">系统信息中的所在地（可选）</label>
        <select id="location-region" class="field" :value="regionIndex" @change="changeRegion"><option v-for="(region, index) in regions" :key="region.code" :value="index">{{ region.name }}</option></select>
        <template v-if="settings.location?.region === 'CN'">
          <select class="field" aria-label="省份" :value="provinceIndex" @change="changeProvince"><option v-for="(province, index) in provinceOptions" :key="province.code" :value="index">{{ province.name }}</option></select>
          <select v-if="provinceIndex > 0" class="field" aria-label="城市" :value="cityIndex" @change="changeCity"><option v-for="(city, index) in cityOptions" :key="city.code" :value="index">{{ city.name }}</option></select>
        </template>
        <h2 class="section-title">本机</h2>
        <span class="hint">{{ platform().deviceName }} · {{ platform().kind }}<br />附件仅可在来源设备读取；删除聊天后会清理最后一次引用的托管副本，保留用户原文件。</span>
        <button type="button" class="danger" :disabled="busy" @click="clearChats">删除全部聊天</button>
      </div>
    </section>
  </div>
</template>
<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { platform, readWebDav, saveWebDav } from '../services/platform/index.js'
import { normalizeConfig } from '../services/sync/webdav.js'
import { verifyApiKey } from '../services/api/client.js'
import { useSettings, setApiKey, setThemePreference, setLocale, setLocation, type Locale, type ThemePreference } from '../services/settings.js'
import { clearHistory } from '../services/chat/store.js'
import { getRegionName, regionCodes, provinces } from '../services/location.js'
import { useStore } from './store.js'
import { confirmAction } from '../services/feedback.js'
defineEmits<{ close: [] }>()
const settings = useStore(useSettings)
const apiKey = ref(settings.value.apiKey || '')
const dav = reactive(readWebDav())
const busy = ref(false), feedback = ref(''), failed = ref(false)
const value = (event: Event) => (event.target as HTMLInputElement | HTMLSelectElement).value
const regions = computed(() => [{ code: '', name: '未设置' }, ...regionCodes.map(code => ({ code, name: getRegionName(code, settings.value.locale) }))])
const regionIndex = computed(() => Math.max(0, regions.value.findIndex(item => item.code === settings.value.location?.region)))
const provinceOptions = [{ code: '', name: '选择省份' }, ...provinces]
const provinceIndex = computed(() => Math.max(0, provinceOptions.findIndex(item => item.code === settings.value.location?.province)))
const cityOptions = computed(() => [{ code: '', name: '选择城市' }, ...(provinces.find(item => item.code === settings.value.location?.province)?.cities || [])])
const cityIndex = computed(() => Math.max(0, cityOptions.value.findIndex(item => item.code === settings.value.location?.city)))
function changeRegion(event: Event) { const region = regions.value[Number(value(event))].code; setLocation(region ? { region } : null) }
function changeProvince(event: Event) { const province = provinceOptions[Number(value(event))].code; setLocation({ region: 'CN', ...(province ? { province } : {}) }) }
function changeCity(event: Event) { const city = cityOptions.value[Number(value(event))].code; setLocation({ region: 'CN', province: settings.value.location?.province, ...(city ? { city } : {}) }) }
async function run(action: () => Promise<unknown>, message: string) {
  busy.value = true; feedback.value = ''; failed.value = false
  try { await action(); feedback.value = message }
  catch (error) { feedback.value = error instanceof Error ? error.message : String(error); failed.value = true }
  finally { busy.value = false }
}
const saveKey = () => run(async () => { await platform().repository.setSetting('chat-demo:api-key', apiKey.value.trim() || null); setApiKey(apiKey.value.trim() || null) }, '密钥已保存到此设备')
const testKey = () => run(() => verifyApiKey(apiKey.value.trim()), 'API Key 验证通过')
const testDav = () => run(() => platform().sync.test(dav), '读写、ETag 和并发保护测试通过')
const saveDav = () => run(async () => { await saveWebDav(dav.enabled || dav.url ? normalizeConfig(dav) : { ...dav }); }, '同步配置已保存在此设备')
const syncNow = () => run(() => platform().sync.sync(), '同步完成')
async function clearChats() {
  if (await confirmAction({ title: '删除全部聊天', content: '删除会同步到其他设备。托管附件副本会随最后一次引用删除，用户原文件保留。', confirmText: '删除', danger: true })) {await run(clearHistory, '聊天已删除，联网后会同步删除记录')}
}
</script>
<style scoped>
.settings-scroll{overflow-y:auto;overscroll-behavior:contain}.error-text{white-space:pre-wrap}.switch{appearance:none;width:38px;height:22px;padding:2px;border:0;border-radius:12px;background:#b7bdca;cursor:pointer;flex-shrink:0}.switch::before{content:'';display:block;width:18px;height:18px;border-radius:50%;background:white;box-shadow:0 1px 3px #0003;transition:transform .15s}.switch:checked{background:#4d6bfe}.switch:checked::before{transform:translateX(16px)}select.picker-value{border:0;background:transparent;max-width:65%}
</style>
