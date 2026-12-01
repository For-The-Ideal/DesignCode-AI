<template>
  <section class="step-panel" :class="{ 'step-panel--collapsed': !open }">
    <!-- 折叠头：一眼看到整体进展与总耗时 -->
    <button class="sp-head" type="button" @click="toggle">
      <i class="fas sp-head-icon" :class="headIcon"></i>
      <span class="sp-title">执行流水线</span>
      <span class="sp-summary">
        {{ doneCount }}/{{ displaySteps.length }} 步<template v-if="totalMs > 0"> · {{ fmtDuration(totalMs) }}</template>
      </span>
      <span v-if="live" class="sp-live"><i class="fas fa-circle"></i>实时</span>
      <i class="fas sp-chevron" :class="open ? 'fa-chevron-up' : 'fa-chevron-down'"></i>
    </button>

    <!-- 步骤时间轴 -->
    <ol v-if="open" class="sp-list">
      <li
        v-for="(s, i) in displaySteps"
        :key="s.step"
        class="sp-item"
        :class="`sp-item--${s.status || 'pending'}`"
      >
        <span class="sp-dot"><i class="fas" :class="statusIcon(s.status)"></i></span>
        <div class="sp-main">
          <div class="sp-row">
            <span class="sp-idx">{{ String(i + 1).padStart(2, '0') }}</span>
            <span class="sp-label">{{ labelOf(s) }}</span>
            <!-- 多页任务：标明这条属于哪一页。同名的「视觉分析 / 代码生成」
                 各有好几条，靠这个徽章区分；失败时直接能看出卡在第几页 -->
            <span
              v-if="s.page"
              class="sp-page"
              :title="`第 ${s.page.index}/${s.page.total} 页${s.page.name ? ' · ' + s.page.name : ''}`"
            >
              <span class="sp-page-no">第 {{ s.page.index }}/{{ s.page.total }} 页</span>
              <span v-if="s.page.name" class="sp-page-name">{{ s.page.name }}</span>
            </span>
            <span v-if="s.status === 'running'" class="sp-badge sp-badge--run">执行中</span>
            <span v-else-if="s.status === 'error'" class="sp-badge sp-badge--err">失败</span>
            <span v-else-if="s.status === 'skipped'" class="sp-badge sp-badge--skip">跳过</span>
            <span class="sp-dur">{{ durationOf(s) }}</span>
          </div>
          <!-- 执行中：后端实时推送的动作（第几页 / 走了哪条路径），不是预置文案
               结束：换成结果摘要（字符数 / 降级原因 / 质检结论） -->
          <p v-if="s.status === 'running'" class="sp-detail sp-activity">
            <i class="fas fa-spinner fa-spin"></i>
            <span>{{ s.activity || '正在处理…' }}</span>
          </p>
          <p v-else-if="s.detail" class="sp-detail" :class="{ 'sp-detail--err': s.status === 'error' }">{{ s.detail }}</p>
          <p v-else-if="s.status === 'pending'" class="sp-detail sp-detail--muted">等待执行</p>
        </div>
      </li>
      <li v-if="!displaySteps.length" class="sp-empty">
        <i class="fas fa-hourglass-start"></i>
        <span>等待后端下发执行步骤…</span>
      </li>
    </ol>
  </section>
</template>

<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue'

/**
 * StepPanel — 后端执行流水线可视化（Harness 面板的当前形态）
 *
 * 数据来源两条路径，同一个渲染结构：
 *   1. 实时：用户级 SSE `task_step` 事件 → userStore.patchTaskStep（按 step 名 upsert）
 *   2. 回放：GET /api/v1/task/:id 返回的 task_steps 快照 → userStore.setTaskSteps
 * 每条 TaskStep 由后端保证 step 名唯一，因此重复推送/刷新页面都不会重复渲染。
 */
const props = defineProps({
  steps: { type: Array, default: () => [] },
  live: { type: Boolean, default: false },   // 任务是否在跑（决定自动展开与"实时"标记）
  progress: { type: Number, default: 0 },    // 总进度 0-100
})

const open = ref(true)
const now = ref(Date.now())
let timer = null

// 旧任务的 task_steps 没有 label（只有 step 英文名），这里做一层展示兜底
const LABEL_FALLBACK = {
  PrepareImages: '图片准备',
  VisionAnalyzeSkill: '视觉分析 / DSL 生成',
  FlutterGenerateSkill: '代码生成',
  Vue3GenerateSkill: '代码生成',
  ReactGenerateSkill: '代码生成',
  GenerateSkill: '代码生成',
  CodeToHtmlSkill: 'HTML 预览转换',
  SaveResult: '结果入库',
  Done: '执行完成',
}
const labelOf = (s) => s.label || LABEL_FALLBACK[(s.step || '').split(' ')[0]] || s.step

// 排队中（worker 尚未启动）时后端还没下发 task_steps，用本地计划占位，
// 让用户一进详情页就知道一共要跑几步；真实数据一到就无缝替换。
const PENDING_PLAN = [
  { step: 'PrepareImages', label: '图片准备' },
  { step: 'VisionAnalyzeSkill', label: '视觉分析 / DSL 生成' },
  { step: 'GenerateSkill', label: '代码生成' },
  { step: 'CodeToHtmlSkill', label: 'HTML 预览转换' },
  { step: 'SaveResult', label: '结果入库' },
  { step: 'Done', label: '执行完成' },
]

// 多页任务的 step 名带 " 1/3" 后缀（后端按页展开子步骤），这里解析出所属页面：
// 新任务直接读 page_index / page_name；升级前入库的旧任务没有这两个字段，
// 从 step 名后缀兜底。解析不到页信息的就是全局步骤（图片准备 / 结果入库）。
const PAGE_SUFFIX = / (\d+)\/(\d+)$/
// 每页重复执行的阶段（多页时这些步骤一定带 " N/M" 后缀）
const PER_PAGE_BASES = new Set([
  'VisionAnalyzeSkill',
  'FlutterGenerateSkill',
  'Vue3GenerateSkill',
  'ReactGenerateSkill',
  'GenerateSkill',
  'CodeToHtmlSkill',
])
function pageMeta (s) {
  if (s.page_index) return { index: s.page_index, total: 0, name: s.page_name || '' }
  const m = PAGE_SUFFIX.exec(s.step || '')
  return m ? { index: Number(m[1]), total: Number(m[2]), name: '' } : null
}
const displaySteps = computed(() => {
  const raw = props.steps.length
    ? props.steps
    : (props.live ? PENDING_PLAN.map(s => ({ ...s, status: 'pending' })) : [])
  if (!raw.length) return raw

  // 存量任务兼容：升级前预置的是无后缀步骤，多页执行推送的是带 " 1/3" 后缀的版本。
  // 后端按 step 名精确 upsert，两条各存一份，无后缀那条永远停在 pending 上——
  // 界面上就会出现两个「视觉分析」，一个完成一个等待。这里把这类僵尸行摘掉。
  // 只对 pending 生效：万一后台真的推了无后缀的同名步骤（单/多页策略调整），
  // 一旦它开始执行（running/done/error）就会重新显示出来。
  const multiPage = raw.some(s => PAGE_SUFFIX.test(s.step || ''))
  const list = multiPage
    ? raw.filter(s => s.status !== 'pending' || !PER_PAGE_BASES.has(s.step || ''))
    : raw

  const metas = list.map(pageMeta)
  // 总页数：step 名后缀里的 M 最可靠；只有页码的新任务取最大页码
  const total = metas.reduce((max, p) => (p ? Math.max(max, p.total || p.index) : max), 0)
  return list.map((s, i) => (metas[i] ? { ...s, page: { ...metas[i], total: metas[i].total || total } } : s))
})

const toggle = () => { open.value = !open.value }

// 进入生成态自动展开；完成后保留用户当前选择，不强制收起
watch(() => props.live, (v) => { if (v) open.value = true }, { immediate: true })

// running 步骤的耗时要"走着"，每 500ms 刷新一次本地时钟
const hasRunning = computed(() => displaySteps.value.some(s => s.status === 'running'))
watch(hasRunning, (running) => {
  if (running && !timer) {
    now.value = Date.now()
    timer = setInterval(() => { now.value = Date.now() }, 500)
  } else if (!running && timer) {
    clearInterval(timer)
    timer = null
  }
}, { immediate: true })

onBeforeUnmount(() => { if (timer) clearInterval(timer) })

const doneCount = computed(() => displaySteps.value.filter(s => s.status === 'done').length)

const failed = computed(() => displaySteps.value.some(s => s.status === 'error'))

const headIcon = computed(() => {
  if (failed.value) return 'fa-circle-xmark'
  if (props.live) return 'fa-diagram-project'
  if (displaySteps.value.length && doneCount.value === displaySteps.value.length) return 'fa-circle-check'
  return 'fa-diagram-project'
})

const statusIcon = (status) => ({
  done: 'fa-check',
  running: '',          // running 用 CSS 转圈的点，不依赖图标旋转
  error: 'fa-xmark',
  skipped: 'fa-minus',
  pending: '',
}[status] ?? '')

// running 步骤按本地时钟算已耗时，其余用后端结算的 duration_ms
function durationOf (s) {
  if (s.status === 'running' && s.started_at) {
    const start = new Date(s.started_at).getTime()
    if (Number.isFinite(start)) return fmtDuration(now.value - start)
  }
  return s.duration_ms ? fmtDuration(s.duration_ms) : ''
}

const totalMs = computed(() => displaySteps.value.reduce((sum, s) => {
  if (s.status === 'running' && s.started_at) {
    const start = new Date(s.started_at).getTime()
    if (Number.isFinite(start)) return sum + Math.max(0, now.value - start)
  }
  return sum + (s.duration_ms || 0)
}, 0))

function fmtDuration (ms) {
  if (!ms || ms < 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  const m = Math.floor(sec / 60)
  return `${m}m ${Math.round(sec % 60)}s`
}
</script>

<style scoped>
.step-panel {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid rgba(255, 255, 255, 0.04);
  background: rgba(0, 0, 0, 0.18);
}

/* ═══ 折叠头 ═══ */
.sp-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px 14px;
  background: transparent;
  border: 0;
  color: inherit;
  cursor: pointer;
  text-align: left;
  transition: background 0.15s;
}
.sp-head:hover { background: rgba(255, 255, 255, 0.02); }
.sp-head-icon { font-size: 12px; color: #22d3ee; opacity: 0.85; }
.sp-title {
  font-size: 12px;
  font-weight: 600;
  color: rgba(255, 255, 255, 0.78);
  letter-spacing: 0.02em;
}
.sp-summary {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.32);
  font-variant-numeric: tabular-nums;
}
.sp-live {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 20px;
  background: rgba(34, 211, 238, 0.1);
  border: 1px solid rgba(34, 211, 238, 0.24);
  font-size: 10px;
  color: #22d3ee;
}
.sp-live i { font-size: 5px; animation: spPulse 1.6s ease-in-out infinite; }
@keyframes spPulse { 0%, 100% { opacity: 1 } 50% { opacity: 0.25 } }
.sp-chevron { margin-left: auto; font-size: 10px; color: rgba(255, 255, 255, 0.25); }

/* ═══ 步骤列表 ═══ */
.sp-list {
  margin: 0;
  padding: 2px 14px 12px 14px;
  list-style: none;
  max-height: min(260px, 38vh);
  overflow-y: auto;
}
.sp-list::-webkit-scrollbar { width: 4px; }
.sp-list::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.08); border-radius: 2px; }

.sp-item {
  position: relative;
  display: flex;
  gap: 12px;
  padding: 7px 0 7px 2px;
}
/* 时间轴竖线：最后一项不画 */
.sp-item:not(:last-child)::before {
  content: '';
  position: absolute;
  left: 9px;
  top: 26px;
  bottom: -7px;
  width: 1px;
  background: rgba(255, 255, 255, 0.06);
}
.sp-item--done:not(:last-child)::before { background: rgba(34, 211, 238, 0.22); }

/* 状态点 */
.sp-dot {
  position: relative;
  z-index: 1;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  margin-top: 2px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: #0d1117;
  color: rgba(255, 255, 255, 0.3);
}
.sp-item--done .sp-dot {
  background: rgba(34, 211, 238, 0.14);
  border-color: rgba(34, 211, 238, 0.45);
  color: #22d3ee;
}
.sp-item--running .sp-dot {
  border-color: rgba(34, 211, 238, 0.5);
  background: rgba(34, 211, 238, 0.1);
}
/* running 用呼吸圆点代替图标 */
.sp-item--running .sp-dot::after {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #22d3ee;
  animation: spPulse 1.2s ease-in-out infinite;
}
.sp-item--error .sp-dot {
  background: rgba(255, 90, 108, 0.14);
  border-color: rgba(255, 90, 108, 0.5);
  color: #ff5a6c;
}
.sp-item--pending .sp-dot { opacity: 0.5; }
.sp-item--skipped .sp-dot { opacity: 0.35; }

/* 内容 */
.sp-main { min-width: 0; flex: 1; }
.sp-row { display: flex; align-items: baseline; gap: 8px; }
.sp-idx {
  font-size: 10px;
  color: rgba(255, 255, 255, 0.2);
  font-variant-numeric: tabular-nums;
}
.sp-label {
  min-width: 0;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.72);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sp-item--pending .sp-label { color: rgba(255, 255, 255, 0.3); }
.sp-item--running .sp-label { color: #22d3ee; }
.sp-item--error .sp-label { color: #ff5a6c; }

/* 所属页面徽章（多页任务）：第 1/3 页 · 商品列表 */
.sp-page {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  min-width: 0;
  padding: 0 6px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.04);
  font-size: 9px;
  line-height: 15px;
  color: rgba(255, 255, 255, 0.42);
  white-space: nowrap;
}
.sp-page-no { flex-shrink: 0; font-variant-numeric: tabular-nums; }
.sp-page-name {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sp-page-name::before { content: '·'; margin-right: 4px; opacity: 0.6; }
.sp-item--pending .sp-page { opacity: 0.55; }
.sp-item--running .sp-page {
  border-color: rgba(34, 211, 238, 0.24);
  background: rgba(34, 211, 238, 0.1);
  color: #22d3ee;
}
.sp-item--error .sp-page {
  border-color: rgba(255, 90, 108, 0.32);
  background: rgba(255, 90, 108, 0.12);
  color: #ff5a6c;
}

.sp-badge {
  padding: 0 6px;
  border-radius: 20px;
  font-size: 9px;
  line-height: 15px;
  white-space: nowrap;
}

.sp-badge--run { background: rgba(34, 211, 238, 0.12); color: #22d3ee; }
.sp-badge--err { background: rgba(255, 90, 108, 0.12); color: #ff5a6c; }
.sp-badge--skip { background: rgba(255, 255, 255, 0.06); color: rgba(255, 255, 255, 0.35); }

.sp-dur {
  margin-left: auto;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.28);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sp-detail {
  margin: 2px 0 0 0;
  font-size: 11px;
  line-height: 1.5;
  color: rgba(255, 255, 255, 0.34);
  word-break: break-word;
}
.sp-detail--muted { color: rgba(255, 255, 255, 0.18); }
.sp-detail--err { color: rgba(255, 90, 108, 0.7); }

/* 实时动作：青色 + 旋转图标，文字随后端 task_step 推送刷新 */
.sp-activity {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  color: rgba(34, 211, 238, 0.78);
}
.sp-activity i {
  flex-shrink: 0;
  font-size: 10px;
  line-height: 1.5;
  opacity: 0.85;
}
.sp-activity span { min-width: 0; }

.sp-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 2px;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.22);
}
.sp-empty i { font-size: 11px; }
</style>
