<template>
  <view class="modal-mask" @click.self="$emit('close')">
    <view class="settings-dialog">
      <view class="dialog-header"><text>设置</text><view class="text-button" @click="$emit('close')">关闭</view></view>
      <scroll-view scroll-y class="settings-scroll">
        <view class="section-title">DeepSeek API</view>
        <text class="field-label">API Key（仅保存在此设备）</text>
        <input class="field" :value="apiKey" @input="apiKey = value($event)" password placeholder="sk-…" />
        <view class="row"><button size="mini" :disabled="busy" @click="saveKey">保存密钥</button><button size="mini" :disabled="busy || !apiKey.trim()" @click="testKey">验证密钥</button></view>
        <view class="section-title">WebDAV 同步</view>
        <text class="hint">先在服务中创建一个专用目录，三个发行版填写同一地址。只同步聊天和普通设置，附件原件、API Key、WebDAV 密码留在本机。</text>
        <text class="field-label">目录地址</text><input class="field" :value="dav.url" @input="dav.url = value($event)" placeholder="https://dav.example.com/DeepChat/" />
        <text class="field-label">用户名</text><input class="field" :value="dav.username" @input="dav.username = value($event)" :adjust-position="true" />
        <text class="field-label">密码 / 应用密码</text><input class="field" :value="dav.password" @input="dav.password = value($event)" password />
        <view class="switch-row"><text>自动同步</text><switch :checked="dav.enabled" @change="dav.enabled = checked($event)" color="#4d6bfe" /></view>
        <text class="hint">Web 版要求服务允许当前页面跨域访问，支持 GET、PUT、DELETE、OPTIONS，以及 Authorization、Content-Type、If-Match、If-None-Match 请求头，并暴露 ETag。HTTPS 页面需连接 HTTPS 服务。</text>
        <view class="row"><button size="mini" :disabled="busy || !dav.url.trim()" @click="testDav">测试连接</button><button size="mini" data-primary="true" :disabled="busy" @click="saveDav">保存同步配置</button><button size="mini" :disabled="busy || !readWebDav().enabled" @click="syncNow">立即同步</button></view>
        <text v-if="feedback" :class="failed ? 'error-text' : 'success-text'">{{ feedback }}</text>
        <view class="section-title">偏好</view>
        <view class="switch-row"><text>主题</text><picker :range="['跟随系统', '浅色', '深色']" :value="themeIndex" @change="changeTheme"><view class="picker-value">{{ ['跟随系统', '浅色', '深色'][themeIndex] }} ▾</view></picker></view>
        <view class="switch-row"><text>语言</text><picker :range="['简体中文', 'English']" :value="settings.locale === 'zh-CN' ? 0 : 1" @change="setLocale(value($event) === '0' ? 'zh-CN' : 'en-US')"><view class="picker-value">{{ settings.locale === 'zh-CN' ? '简体中文' : 'English' }} ▾</view></picker></view>
        <view class="switch-row"><text>朗读音色</text><picker :range="['海星 Stella', '潮汐 Tide']" :value="settings.ttsVoice === 'stella' ? 0 : 1" @change="setTtsVoice(value($event) === '0' ? 'stella' : 'tide')"><view class="picker-value">{{ settings.ttsVoice === 'stella' ? '海星' : '潮汐' }} ▾</view></picker></view>
        <text class="field-label">系统信息中的所在地（可选）</text>
        <picker :range="regions" range-key="name" :value="regionIndex" @change="changeRegion"><view class="field">{{ regions[regionIndex]?.name || '未设置' }} ▾</view></picker>
        <template v-if="settings.location?.region === 'CN'">
          <picker :range="provinceOptions" range-key="name" :value="provinceIndex" @change="changeProvince"><view class="field">{{ provinceOptions[provinceIndex]?.name }} ▾</view></picker>
          <picker v-if="provinceIndex > 0" :range="cityOptions" range-key="name" :value="cityIndex" @change="changeCity"><view class="field">{{ cityOptions[cityIndex]?.name }} ▾</view></picker>
        </template>
        <view class="section-title">本机</view>
        <text class="hint">{{ platform().deviceName }} · {{ platform().kind }}<br />附件仅可在来源设备读取；删除聊天后会清理最后一次引用的托管副本，保留用户原文件。</text>
        <button class="danger" size="mini" :disabled="busy" @click="clearChats">删除全部聊天</button>
      </scroll-view>
    </view>
  </view>
</template>
<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { platform, readWebDav, saveWebDav } from '../services/platform/index.js'
import { normalizeConfig } from '../services/sync/webdav.js'
import { verifyApiKey } from '../services/api/client.js'
import { useSettings, setApiKey, setThemePreference, setLocale, setTtsVoice, setLocation, type ThemePreference } from '../services/settings.js'
import { clearHistory } from '../services/chat/store.js'
import { getRegionName, regionCodes, provinces } from '../services/location.js'
import { useStore } from './store.js'
defineEmits<{ close: [] }>()
const settings = useStore(useSettings)
const apiKey = ref(settings.value.apiKey || '')
const dav = reactive(readWebDav())
const busy = ref(false), feedback = ref(''), failed = ref(false)
const value = (event: unknown): string => String((event as { detail: { value: unknown } }).detail.value)
const checked = (event: unknown): boolean => !!(event as { detail: { value: unknown } }).detail.value
const themeIndex = computed(() => ['system', 'light', 'dark'].indexOf(settings.value.themePreference))
function changeTheme(event: unknown) { setThemePreference((['system', 'light', 'dark'] as ThemePreference[])[Number(value(event))]) }
const regions = computed(() => [{ code: '', name: '未设置' }, ...regionCodes.map(code => ({ code, name: getRegionName(code, settings.value.locale) }))])
const regionIndex = computed(() => Math.max(0, regions.value.findIndex(item => item.code === settings.value.location?.region)))
const provinceOptions = [{ code: '', name: '选择省份' }, ...provinces]
const provinceIndex = computed(() => Math.max(0, provinceOptions.findIndex(item => item.code === settings.value.location?.province)))
const cityOptions = computed(() => [{ code: '', name: '选择城市' }, ...(provinces.find(item => item.code === settings.value.location?.province)?.cities || [])])
const cityIndex = computed(() => Math.max(0, cityOptions.value.findIndex(item => item.code === settings.value.location?.city)))
function changeRegion(event: unknown) { const region = regions.value[Number(value(event))].code; setLocation(region ? { region } : null) }
function changeProvince(event: unknown) { const province = provinceOptions[Number(value(event))].code; setLocation({ region: 'CN', ...(province ? { province } : {}) }) }
function changeCity(event: unknown) { const city = cityOptions.value[Number(value(event))].code; setLocation({ region: 'CN', province: settings.value.location?.province, ...(city ? { city } : {}) }) }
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
  const result = await uni.showModal({ title: '删除全部聊天', content: '删除会同步到其他设备。托管附件副本会随最后一次引用删除，用户原文件保留。', confirmText: '删除', confirmColor: '#d9363e' })
  if (result.confirm) {await run(clearHistory, '聊天已删除，联网后会同步删除记录')}
}
</script>
<style scoped>
.error-text{white-space:pre-wrap}
</style>
