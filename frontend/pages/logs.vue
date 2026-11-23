<template>
  <div class="logs-page">
    <AppSidebar
      v-model="sidebarOpen"
      brand="访问日志"
      expandedWidth="225px"
      :navItems="navItems"
      @navClick="handleNavClick"
    >
      <div class="sidebar-note">
        <i class="fa-solid fa-circle-info"></i>
        <p>首页访问由前端插件自动上报，按日期筛选查看 PV / UV。</p>
      </div>
    </AppSidebar>

    <main class="logs-main">
      <!-- ═══ 页面头 ═══ -->
      <div class="page-top">
        <div class="top-left">
          <h2 class="page-title">访问日志</h2>
          <span v-if="!forbidden" class="count-tag">共 {{ total }} 条记录</span>
        </div>
        <div class="top-right">
          <div class="preset-group">
            <button
              v-for="p in presets"
              :key="p.days"
              class="preset-btn"
              :class="{ active: activePreset === p.days }"
              @click="applyPreset(p.days)"
            >
              {{ p.label }}
            </button>
          </div>
          <el-date-picker
            v-model="dateRange"
            type="daterange"
            value-format="YYYY-MM-DD"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            popper-class="logs-date-popper"
            :clearable="false"
            @change="handleRangeChange"
          />
          <el-button :icon="Refresh" round :loading="loading" @click="fetchAll">
            刷新
          </el-button>
        </div>
      </div>

      <!-- ═══ 无权限 ═══ -->
      <div v-if="forbidden" class="panel forbidden">
        <i class="fa-solid fa-lock"></i>
        <p class="forbidden-title">{{ forbiddenTitle }}</p>
        <p class="forbidden-tip">{{ forbiddenTip }}</p>
      </div>

      <template v-else>
        <!-- ═══ 统计卡片 ═══ -->
        <div class="stat-cards">
          <div class="stat-card">
            <span class="stat-label">今日访问</span>
            <span class="stat-value">{{ stats.today_pv }}</span>
            <span class="stat-sub">PV · 今天</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">今日访客</span>
            <span class="stat-value">{{ stats.today_uv }}</span>
            <span class="stat-sub">UV · 今天</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">累计访问</span>
            <span class="stat-value">{{ stats.total_pv }}</span>
            <span class="stat-sub">PV · 全部时间</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">累计访客</span>
            <span class="stat-value">{{ stats.total_uv }}</span>
            <span class="stat-sub">UV · 全部时间</span>
          </div>
        </div>

        <!-- ═══ 趋势 + 热门页面 ═══ -->
        <div class="mid-grid">
          <section class="panel trend-panel">
            <div class="panel-head">
              <h3>访问趋势</h3>
              <span class="panel-sub">
                {{ rangeLabel }} · PV {{ stats.pv }} / UV {{ stats.uv }}
              </span>
            </div>
            <div v-if="stats.daily.length" class="trend-chart">
              <div
                v-for="point in stats.daily"
                :key="point.date"
                class="trend-col"
                :title="`${point.date}  PV ${point.pv} / UV ${point.uv}`"
              >
                <div class="trend-bar-wrap">
                  <div class="trend-bar" :style="{ height: barHeight(point.pv) }"></div>
                </div>
                <span class="trend-date">{{ shortDate(point.date) }}</span>
              </div>
            </div>
            <div v-else class="empty-tip">暂无数据</div>
          </section>

          <section class="panel top-panel">
            <div class="panel-head">
              <h3>热门页面</h3>
              <span class="panel-sub">Top 5</span>
            </div>
            <ul v-if="stats.top_paths.length" class="top-list">
              <li v-for="(item, i) in stats.top_paths" :key="item.path">
                <span class="top-rank">{{ i + 1 }}</span>
                <span class="top-path" :title="item.path">{{ item.path }}</span>
                <span class="top-count">{{ item.count }}</span>
              </li>
            </ul>
            <div v-else class="empty-tip">暂无数据</div>
          </section>
        </div>

        <!-- ═══ 访问明细 ═══ -->
        <section class="panel table-panel">
          <div class="panel-head">
            <h3>访问明细</h3>
            <span class="panel-sub">按访问时间倒序</span>
          </div>
          <el-table
            v-loading="loading"
            :data="rows"
            class="logs-table"
            style="width: 100%"
            empty-text="暂无访问记录"
          >
            <el-table-column label="访问时间" width="170">
              <template #default="{ row }">
                <span class="mono">{{ formatTime(row.created_at) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="页面" min-width="200" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="path-text">{{ row.path }}</span>
              </template>
            </el-table-column>
            <el-table-column label="IP" width="140">
              <template #default="{ row }">
                <span class="mono">{{ row.ip || '-' }}</span>
              </template>
            </el-table-column>
            <el-table-column label="设备" width="100">
              <template #default="{ row }">
                <span class="device-tag" :class="`device-${row.device}`">
                  {{ deviceLabel(row.device) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="来源" min-width="160" show-overflow-tooltip>
              <template #default="{ row }">
                {{ refererText(row.referer) }}
              </template>
            </el-table-column>
          </el-table>

          <div class="pager">
            <el-pagination
              background
              layout="total, prev, pager, next"
              :total="total"
              :page-size="pageSize"
              v-model:current-page="page"
              @current-change="fetchList"
            />
          </div>
        </section>
      </template>
    </main>
  </div>
</template>

<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Refresh } from '@element-plus/icons-vue'
import AppSidebar from '~/components/layout/AppSidebar.vue'
import { useMenuListStore } from '~/stores/menuList'
import { useUserStore } from '~/stores/user'
import { visitApi } from '~/api/visit'

const route = useRoute()
const router = useRouter()
const sidebarOpen = ref(true)

// ═══ 导航 ═══
const menuStore = useMenuListStore()
const userStore = useUserStore()
const navItems = computed(() => menuStore.navItemsWithActive(route.path, userStore.isAdmin))
const handleNavClick = (item) => {
  if (item.active) return
  router.push(item.to)
}

// ═══ 日期筛选（默认最近 7 天，含今天）═══
const formatDate = (date) => {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}
const daysAgo = (n) => {
  const d = new Date()
  d.setDate(d.getDate() - n)
  return formatDate(d)
}

const presets = [
  { label: '今天', days: 0 },
  { label: '近 7 天', days: 6 },
  { label: '近 30 天', days: 29 },
]
const activePreset = ref(6)
const dateRange = ref([daysAgo(6), formatDate(new Date())])

const rangeLabel = computed(() => {
  const [start, end] = dateRange.value || []
  if (!start || !end) return ''
  return start === end ? start : `${start} ~ ${end}`
})

// ═══ 数据 ═══
const stats = ref({
  total_pv: 0,
  total_uv: 0,
  pv: 0,
  uv: 0,
  today_pv: 0,
  today_uv: 0,
  daily: [],
  top_paths: [],
})
const rows = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = 20
const loading = ref(false)
const forbidden = ref(false)
const forbiddenTitle = ref('')
const forbiddenTip = ref('')

const buildRangeParams = () => {
  const [start, end] = dateRange.value || []
  return { start, end }
}

const fetchList = async () => {
  loading.value = true
  try {
    const res = await visitApi.getList({ ...buildRangeParams(), page: page.value, page_size: pageSize })
    handleAuthError(res)
    if (res?.code === 200 && res.data) {
      rows.value = res.data.list || []
      total.value = res.data.total || 0
    }
  } finally {
    loading.value = false
  }
}

const fetchAll = async () => {
  if (!userStore.isLogin) {
    forbidden.value = true
    forbiddenTitle.value = '请先登录管理员账号'
    forbiddenTip.value = '登录后刷新本页即可查看访问统计'
    return
  }
  loading.value = true
  try {
    const [statsRes, listRes] = await Promise.all([
      visitApi.getStats(buildRangeParams()),
      visitApi.getList({ ...buildRangeParams(), page: page.value, page_size: pageSize }),
    ])
    if (handleAuthError(statsRes) || handleAuthError(listRes)) return

    if (statsRes?.code === 200 && statsRes.data) stats.value = statsRes.data
    if (listRes?.code === 200 && listRes.data) {
      rows.value = listRes.data.list || []
      total.value = listRes.data.total || 0
    }
  } finally {
    loading.value = false
  }
}

// 401 / 403 统一转为无权限提示，避免控制台反复报错
const handleAuthError = (res) => {
  if (res?.code === 401) {
    forbidden.value = true
    forbiddenTitle.value = '请先登录管理员账号'
    forbiddenTip.value = '登录后刷新本页即可查看访问统计'
    return true
  }
  if (res?.code === 403) {
    forbidden.value = true
    forbiddenTitle.value = '当前账号没有管理员权限'
    forbiddenTip.value = '请在 frontend_api 配置文件的 server.admin_emails 中加入当前登录邮箱，并重启后端服务'
    return true
  }
  return false
}

// ═══ 筛选交互 ═══
const applyPreset = (days) => {
  activePreset.value = days
  dateRange.value = [daysAgo(days), formatDate(new Date())]
  page.value = 1
  fetchAll()
}

const handleRangeChange = () => {
  activePreset.value = -1
  page.value = 1
  fetchAll()
}

// ═══ 展示工具 ═══
const maxDailyPV = computed(() => Math.max(1, ...stats.value.daily.map((p) => p.pv)))
const barHeight = (pv) => {
  if (!pv) return '2px'
  return `${Math.max(6, Math.round((pv / maxDailyPV.value) * 100))}%`
}
const shortDate = (date) => (date ? date.slice(5) : '')

const formatTime = (value) => {
  if (!value) return '-'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

const deviceLabel = (device) =>
  ({ desktop: '桌面', mobile: '手机', bot: '爬虫', unknown: '未知' }[device] || '未知')

const refererText = (value) => {
  if (!value) return '直接访问'
  try {
    return new URL(value).host || value
  } catch {
    return value
  }
}

onMounted(fetchAll)
</script>

<style scoped>
/* ═══ 页面布局 ═══ */
.logs-page {
  display: flex;
  height: calc(100vh - 65px);
  background: #0a0a0f;
}

.logs-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 24px 28px;
  min-height: 0;
  overflow-y: auto;
  animation: fadeIn 0.35s ease-out;
}

@keyframes fadeIn {
  from { opacity: 0; transform: translateY(6px); }
  to   { opacity: 1; transform: translateY(0); }
}

/* ═══ 侧栏提示 ═══ */
.sidebar-note {
  display: flex;
  gap: 8px;
  margin-top: 4px;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(0, 255, 255, 0.04);
  border: 1px solid rgba(0, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.4);
  font-size: 12px;
  line-height: 1.6;
}
.sidebar-note i {
  color: #22d3ee;
  margin-top: 2px;
}
.sidebar-note p { margin: 0; }

/* ═══ 页面头 ═══ */
.page-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.top-left { display: flex; align-items: center; gap: 12px; }
.top-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.page-title {
  font-size: 22px;
  font-weight: 700;
  color: #e2e8f0;
  margin: 0;
  letter-spacing: -0.3px;
}
.count-tag { font-size: 11px; opacity: 0.7; color: #94a3b8; }

/* 快捷日期按钮 */
.preset-group {
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.08);
}
.preset-btn {
  padding: 5px 12px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: #94a3b8;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.preset-btn:hover { color: #e2e8f0; background: rgba(255, 255, 255, 0.05); }
.preset-btn.active {
  color: #0a0a0f;
  background: #22d3ee;
  font-weight: 700;
}

/* 日期选择器 */
.logs-page :deep(.el-date-editor) {
  --el-input-bg-color: rgba(255, 255, 255, 0.04);
  --el-input-border-color: rgba(255, 255, 255, 0.1);
  --el-input-text-color: #e2e8f0;
  --el-input-hover-border-color: rgba(34, 211, 238, 0.4);
  --el-input-focus-border-color: #22d3ee;
  --el-fill-color-blank: transparent;
  width: 260px;
  height: 34px;
}
.logs-page :deep(.el-range-input) { color: #e2e8f0; }
.logs-page :deep(.el-range-separator) { color: #64748b; }

/* ═══ 无权限 ═══ */
.forbidden {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 80px 24px;
  text-align: center;
}
.forbidden i { font-size: 32px; color: #facc15; opacity: 0.8; }
.forbidden-title { margin: 8px 0 0; font-size: 16px; font-weight: 700; color: #e2e8f0; }
.forbidden-tip { margin: 0; font-size: 13px; color: #94a3b8; line-height: 1.7; }

/* ═══ 面板 ═══ */
.panel {
  background: rgba(15, 22, 32, 0.6);
  border: 1px solid rgba(0, 255, 255, 0.08);
  border-radius: 16px;
  padding: 18px 20px;
}
.panel-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.panel-head h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: #e2e8f0;
}
.panel-sub { font-size: 12px; color: #64748b; }
.empty-tip {
  padding: 28px 0;
  text-align: center;
  font-size: 13px;
  color: #64748b;
}

/* ═══ 统计卡片 ═══ */
.stat-cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  flex-shrink: 0;
}
.stat-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px 18px;
  border-radius: 16px;
  background: linear-gradient(145deg, rgba(15, 22, 32, 0.9), rgba(10, 15, 22, 0.9));
  border: 1px solid rgba(0, 255, 255, 0.1);
  position: relative;
  overflow: hidden;
}
.stat-card::after {
  content: '';
  position: absolute;
  right: -28px;
  top: -28px;
  width: 90px;
  height: 90px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(34, 211, 238, 0.16), transparent 70%);
}
.stat-label { font-size: 12px; color: #94a3b8; }
.stat-value {
  font-size: 30px;
  font-weight: 800;
  color: #22d3ee;
  line-height: 1.1;
  letter-spacing: -0.5px;
}
.stat-sub { font-size: 11px; color: #64748b; }

/* ═══ 趋势 + 热门页面 ═══ */
.mid-grid {
  display: grid;
  grid-template-columns: minmax(0, 2fr) minmax(0, 1fr);
  gap: 14px;
}
.trend-chart {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  height: 160px;
  padding-top: 6px;
  overflow-x: auto;
}
.trend-col {
  flex: 1 0 20px;
  min-width: 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  height: 100%;
}
.trend-bar-wrap {
  flex: 1;
  width: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}
.trend-bar {
  width: 60%;
  max-width: 22px;
  min-height: 2px;
  border-radius: 4px 4px 2px 2px;
  background: linear-gradient(180deg, #22d3ee, rgba(34, 211, 238, 0.25));
  transition: height 0.25s ease;
}
.trend-col:hover .trend-bar {
  background: linear-gradient(180deg, #67e8f9, rgba(34, 211, 238, 0.4));
}
.trend-date {
  font-size: 10px;
  color: #64748b;
  white-space: nowrap;
}

.top-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.top-list li {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}
.top-rank {
  width: 20px;
  height: 20px;
  border-radius: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  color: #22d3ee;
  background: rgba(34, 211, 238, 0.1);
  flex-shrink: 0;
}
.top-path {
  flex: 1;
  color: #cbd5e1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.top-count { color: #94a3b8; font-size: 12px; }

/* ═══ 明细表 ═══ */
.table-panel { padding-bottom: 12px; }
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: #94a3b8;
}
.path-text { color: #e2e8f0; font-size: 13px; }
.device-tag {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 11px;
  line-height: 1.6;
}
.device-desktop { color: #22d3ee; background: rgba(34, 211, 238, 0.1); }
.device-mobile  { color: #a78bfa; background: rgba(167, 139, 250, 0.12); }
.device-bot     { color: #facc15; background: rgba(250, 204, 21, 0.1); }
.device-unknown { color: #94a3b8; background: rgba(148, 163, 184, 0.1); }

/* Element Plus 表格深色定制 */
.logs-table {
  --el-table-bg-color: transparent;
  --el-table-tr-bg-color: transparent;
  --el-table-header-bg-color: rgba(255, 255, 255, 0.03);
  --el-table-header-text-color: #94a3b8;
  --el-table-text-color: #cbd5e1;
  --el-table-border-color: rgba(255, 255, 255, 0.06);
  --el-table-row-hover-bg-color: rgba(34, 211, 238, 0.06);
}
.logs-table :deep(.el-table__inner-wrapper::before) { display: none; }

.pager {
  display: flex;
  justify-content: flex-end;
  padding: 14px 0 4px;
}
.logs-page :deep(.el-pagination) {
  --el-pagination-bg-color: transparent;
  --el-pagination-button-bg-color: rgba(255, 255, 255, 0.04);
  --el-pagination-text-color: #94a3b8;
  --el-pagination-button-color: #94a3b8;
  --el-pagination-hover-color: #22d3ee;
}

/* ═══ 响应式 ═══ */
@media (max-width: 1200px) {
  .stat-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mid-grid { grid-template-columns: 1fr; }
}
@media (max-width: 1100px) {
  .logs-main { padding: 16px; }
}
</style>

<style>
/* ═══ 非 scoped：覆盖 teleported 日期面板 ═══ */
.logs-date-popper.el-picker__popper {
  background: #0f1a1f !important;
  border: 1px solid rgba(0, 255, 255, 0.2) !important;
  border-radius: 12px !important;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.7) !important;
}
.logs-date-popper .el-picker-panel {
  background: transparent !important;
  color: #94a3b8 !important;
}
.logs-date-popper .el-date-range-picker__header,
.logs-date-popper .el-date-picker__header-label {
  color: #e2e8f0 !important;
}
.logs-date-popper .el-date-table th {
  color: #64748b !important;
  border-bottom-color: rgba(255, 255, 255, 0.06) !important;
}
.logs-date-popper .el-date-table td .el-date-table-cell__text { color: #cbd5e1; }
.logs-date-popper .el-date-table td.available:hover .el-date-table-cell__text { color: #22d3ee; }
.logs-date-popper .el-date-table td.in-range .el-date-table-cell {
  background: rgba(34, 211, 238, 0.08) !important;
}
.logs-date-popper .el-date-table td.start-date .el-date-table-cell__text,
.logs-date-popper .el-date-table td.end-date .el-date-table-cell__text {
  background: #22d3ee !important;
  color: #0a0a0f !important;
}
.logs-date-popper .el-date-table td.today .el-date-table-cell__text { color: #22d3ee; }
.logs-date-popper .el-picker-panel__icon-btn { color: #94a3b8; }
.logs-date-popper .el-picker-panel__footer {
  background: transparent;
  border-top-color: rgba(255, 255, 255, 0.06);
}
</style>
