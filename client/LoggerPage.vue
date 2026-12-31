<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { Search, VideoPause, VideoPlay } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/es/components/message/style/css'
import LogViewer from '@auto-mas/plugin-sdk/web/LogViewer.vue'
import { act, errorMessage, query, type Page } from '@auto-mas/plugin-sdk/web/api'

type Level = 'debug' | 'info' | 'warn' | 'error'
const levelColors: Record<Level, number> = { debug: 90, info: 94, warn: 93, error: 91 }
type Entry = { id: number; time: string; level: Level; source: string; text: string; ansiText?: string }
type LogBatch = { entries: Entry[]; cursor: number; reset?: boolean; instance: string; canRestart: boolean }

const props = defineProps<{ page: Page; refresh: number }>()
const search = ref('')
const appliedSearch = ref('')
const entries = shallowRef<Entry[]>([])
const error = ref('')
const loading = ref(false)
const paused = ref(false)
const follow = ref(true)
const maxVisibleEntries = 1000
const canRestart = ref(false)
const restarting = ref(false)
let instance: string | undefined
let cursor: number | undefined
let pending: AbortController | undefined
let refreshQueued = false

// The log viewer reads `MM-DD HH:mm:ss.SSS LEVEL [source]` to colour, count and filter entries.
function formatTime(value: string) {
  const time = new Date(value)
  if (!Number.isFinite(time.getTime())) return value
  const pad = (part: number, width = 2) => String(part).padStart(width, '0')
  return `${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}:${pad(time.getSeconds())}.${pad(time.getMilliseconds(), 3)}`
}

// The viewer leaves rows that carry script colours alone, so only those rows colour their own prefix.
function line(entry: Entry) {
  const time = formatTime(entry.time)
  const level = entry.level.toUpperCase()
  if (!entry.ansiText) return `${time} ${level} [${entry.source}] ${entry.text}`
  return `\x1b[90m${time}\x1b[0m \x1b[${levelColors[entry.level]}m${level}\x1b[0m \x1b[90m[${entry.source}]\x1b[0m ${entry.ansiText}\x1b[0m`
}

const lines = computed(() => entries.value.map(line))

function stopRequest() {
  pending?.abort()
  pending = undefined
  refreshQueued = false
  loading.value = false
}

async function readEntries() {
  if (pending) {
    refreshQueued = true
    return
  }
  const request = new AbortController()
  pending = request
  const after = cursor
  loading.value = true
  try {
    const batch = await query('logger.entries', {
      search: appliedSearch.value || undefined,
      after, instance,
    }, request.signal) as LogBatch
    if (request.signal.aborted) return
    if (instance !== batch.instance) restarting.value = false
    instance = batch.instance
    canRestart.value = batch.canRestart
    cursor = batch.cursor
    if (after === undefined || batch.reset) entries.value = batch.entries.slice(-maxVisibleEntries)
    else if (batch.entries.length) entries.value = [...entries.value, ...batch.entries].slice(-maxVisibleEntries)
    error.value = ''
  } catch (cause) {
    if (!request.signal.aborted) error.value = errorMessage(cause)
  } finally {
    if (pending === request) {
      pending = undefined
      loading.value = false
      if (refreshQueued) {
        refreshQueued = false
        if (!paused.value) void readEntries()
      }
    }
  }
}

async function restartRuntime() {
  if (!canRestart.value || restarting.value) return
  try {
    await ElMessageBox.confirm('后端服务会短暂断开。使用密码登录的浏览器可能需要重新登录。', '重启 Runtime', {
      confirmButtonText: '确认重启', cancelButtonText: '取消', type: 'warning',
    })
  } catch { return }
  restarting.value = true
  try {
    await act('logger.restart', { confirmed: true })
    paused.value = false
    ElMessage.info('正在重启 Runtime')
  } catch (cause) {
    restarting.value = false
    ElMessage.error(errorMessage(cause))
  }
}

function togglePause() {
  paused.value = !paused.value
  if (paused.value) stopRequest()
  else void readEntries()
}

watch(search, (value, _, onCleanup) => {
  const timer = window.setTimeout(() => { appliedSearch.value = value.trim() }, 250)
  onCleanup(() => window.clearTimeout(timer))
})

watch(appliedSearch, () => {
  stopRequest()
  cursor = undefined
  entries.value = []
  error.value = ''
  void readEntries()
}, { immediate: true })

watch(() => props.refresh, () => { if (!paused.value) void readEntries() })
onScopeDispose(stopRequest)
</script>

<template>
  <div class="logger-page">
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon>
      <el-button type="danger" plain size="small" @click="readEntries">重试</el-button>
    </el-alert>

    <section class="logger-console" aria-label="日志输出">
      <header class="logger-console-header">
        <el-input v-model="search" :prefix-icon="Search" clearable aria-label="搜索日志" placeholder="搜索记录来源或消息" />
        <span class="logger-count">{{ entries.length }} 条</span>
        <span class="logger-live" :class="{ 'logger-paused': paused }" role="status">{{ paused ? '已暂停' : '实时更新' }}</span>
        <div class="logger-controls">
          <el-button :icon="paused ? VideoPlay : VideoPause" @click="togglePause">{{ paused ? '继续刷新' : '暂停刷新' }}</el-button>
          <el-button v-if="canRestart" class="logger-restart" :loading="restarting" @click="restartRuntime">重启 Runtime</el-button>
        </div>
      </header>

      <div class="logger-output" role="region" aria-label="日志内容" :aria-busy="loading && !entries.length">
        <LogViewer v-if="lines.length" :lines="lines" v-model:auto-scroll="follow" line-numbers label="系统日志内容" name="系统日志" />
        <p v-else-if="loading" class="logger-empty">正在读取日志…</p>
        <p v-else-if="!error" class="logger-empty">{{ appliedSearch ? '没有符合筛选条件的日志。' : '暂无日志。' }}</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.logger-page { display: grid; gap: 12px; min-width: 0; }
.logger-console { min-width: 0; overflow: hidden; border: 1px solid var(--mas-console-border); border-radius: 13px; background: var(--mas-console); color: var(--mas-console-text); }
.logger-console-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--mas-console-border);
  background: var(--mas-console-chrome);
}
.logger-console-header .el-input {
  --el-input-bg-color: var(--mas-console);
  --el-input-border-color: var(--mas-console-border);
  --el-input-hover-border-color: var(--mas-console-muted);
  --el-input-focus-border-color: var(--mas-console-accent);
  --el-input-text-color: var(--mas-console-text);
  --el-input-placeholder-color: var(--mas-console-muted);
  --el-input-icon-color: var(--mas-console-muted);
  --el-input-clear-hover-color: var(--mas-console-text);
  flex: 1 1 230px;
  min-width: 0;
  max-width: 380px;
}
.logger-controls { display: flex; flex-wrap: wrap; gap: 8px; margin-inline-start: auto; }
.logger-controls .el-button {
  --el-button-bg-color: transparent;
  --el-button-text-color: var(--mas-console-text);
  --el-button-border-color: var(--mas-console-border);
  --el-button-hover-bg-color: color-mix(in srgb, var(--mas-console-accent) 18%, transparent);
  --el-button-hover-text-color: var(--mas-console-text);
  --el-button-hover-border-color: var(--mas-console-accent);
  --el-button-active-bg-color: var(--el-button-hover-bg-color);
  --el-button-active-text-color: var(--mas-console-text);
  --el-button-active-border-color: var(--mas-console-accent);
  margin: 0;
}
.logger-controls .logger-restart { --el-button-text-color: var(--el-color-warning); --el-button-hover-text-color: var(--el-color-warning); }
.logger-count, .logger-live { color: var(--mas-console-muted); font-size: 12px; }
.logger-live { display: flex; align-items: center; gap: 8px; }
.logger-live::before { width: 7px; height: 7px; border-radius: 50%; background: var(--mas-console-success); content: ''; }
.logger-paused::before { background: var(--mas-console-muted); }
.logger-output { min-height: 260px; --log-view-height: max(260px, calc(100dvh - 142px)); }
.logger-empty { padding: 23px 16px; color: var(--mas-console-muted); font-size: 13px; }

@media (max-width: 480px) {
  .logger-console-header { padding-inline: 12px; }
  .logger-console-header .el-input { flex-basis: 100%; max-width: none; }
}
</style>
