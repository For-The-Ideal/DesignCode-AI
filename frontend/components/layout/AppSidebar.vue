<template>
  <aside ref="rootRef" class="app-sidebar" :class="{ collapsed: !sidebarOpen }">
    <!-- 头部：品牌名 + 展开/收起 -->
    <div class="sidebar-head">
      <span v-show="sidebarOpen" class="sidebar-brand">{{ brand }}</span>
      <button
        class="toggle-btn"
        @click="toggleSidebar"
        :title="sidebarOpen ? '收起菜单' : '展开菜单'"
      >
        <i :class="sidebarOpen ? 'fas fa-chevron-left' : 'fas fa-chevron-right'"></i>
      </button>
    </div>

    <!-- 导航菜单（收起时仅图标） -->
    <nav class="sidebar-nav">
      <a
        v-for="item in navItems"
        :key="item.label"
        href="#"
        class="nav-item"
        :class="{ active: item.active, soon: item.soon }"
        @click.prevent="onNavClick(item)"
      >
        <i :class="item.icon" class="nav-icon"></i>
        <span v-show="sidebarOpen" class="nav-label">{{ item.label }}</span>
      </a>
    </nav>

    <div v-show="sidebarOpen">
        <!-- 分割线 -->
        <div class="sidebar-divider"></div>
        <!-- 内容插槽 -->
        <slot  />
    </div>
   
  </aside>
</template>

<script setup>
import { onMounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useScrollMemory } from '~/composables/useScrollMemory'

const props = defineProps({
  brand: { type: String, default: '' },
  navItems: { type: Array, default: () => [] },
  modelValue: { type: Boolean, default: true },
  expandedWidth: { type: String, default: '300px' },
  // 传入即启用滚动位置记忆，值作为 sessionStorage 的键（不传 = 保持原行为）
  scrollKey: { type: String, default: '' },
})

const emit = defineEmits(['update:modelValue', 'navClick'])

const sidebarOpen = ref(props.modelValue)

// 侧栏是唯一滚动容器（内部不再单独约束），离开/重进页面后按 scrollKey 回填
const rootRef = ref(null)
const scrollMemory = useScrollMemory(() => props.scrollKey, rootRef)
onMounted(() => scrollMemory.restore())
watch(() => props.scrollKey, (key) => { if (key) scrollMemory.restore() })

watch(() => props.modelValue, (val) => {
  sidebarOpen.value = val
})

// 收起时内容区 v-show 隐藏，scrollHeight 塌陷导致 scrollTop 被浏览器复位；展开后还原
watch(sidebarOpen, (open) => { if (open) scrollMemory.restore() })

// 插槽内容常常是异步拉来的（如任务列表）：挂载时高度不够会恢复失败，
// 数据到位后由页面再调一次
defineExpose({ restoreScroll: () => scrollMemory.restore() })

const toggleSidebar = () => {
  sidebarOpen.value = !sidebarOpen.value
  emit('update:modelValue', sidebarOpen.value)
}

// 待上线入口（item.soon）：只提示不跳转，也不进页面自己的登录/路由流程
const onNavClick = (item) => {
  if (item.soon) {
    ElMessage.warning(`${item.label}还在开发中，敬请期待`)
    return
  }
  emit('navClick', item)
}
</script>

<style scoped>
.app-sidebar {
  width: v-bind('props.expandedWidth');
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  /* 只保留最外层一道滚动，内部不再单独约束 */
  overflow-y: auto;
  padding: 16px 12px;
  background: rgba(10, 10, 15, 0.95);
  border-right: 1px solid rgba(0, 255, 255, 0.06);
  transition: width 0.3s ease;
  position: relative;
}
.app-sidebar.collapsed {
  width: 56px;
  padding: 16px 8px;
}

/* 头部 */
.sidebar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
  flex-shrink: 0;
}
.collapsed .sidebar-head {
  justify-content: center;
}
.sidebar-brand {
  font-size: 14px;
  font-weight: 700;
  color: rgba(255, 255, 255, 0.6);
  letter-spacing: 0.5px;
}

/* 折叠按钮 */
.toggle-btn {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  border: 1px solid rgba(0, 255, 255, 0.2);
  background: rgba(0, 255, 255, 0.06);
  color: #00cfff;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  transition: all 0.2s;
  flex-shrink: 0;
}
.toggle-btn:hover {
  background: rgba(0, 255, 255, 0.14);
  border-color: #00ffff;
}

/* 导航 */
.sidebar-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 14px;
  font-weight: 500;
  color: rgba(255, 255, 255, 0.4);
  text-decoration: none;
  transition: all 0.2s;
  white-space: nowrap;
}
.collapsed .nav-item {
  justify-content: center;
  padding: 10px 0;
}
.nav-item:hover {
  color: rgba(255, 255, 255, 0.7);
  background: rgba(255, 255, 255, 0.04);
}
.nav-item.active {
  color: #e2e8f0;
  background: rgba(0, 255, 255, 0.06);
}
/* 待上线入口：不在 active 态时也保持可点（点击弹提示），仅弱化一档 */
.nav-item.soon:not(.active) {
  opacity: 0.55;
}
.nav-icon {
  width: 20px;
  text-align: center;
  flex-shrink: 0;
}
.nav-item.active .nav-icon { color: #00ffff; }
.nav-item:not(.active) .nav-icon { color: rgba(255, 255, 255, 0.35); }
.nav-label {
  overflow: hidden;
}

.sidebar-divider {
  height: 1px;
  background: rgba(0, 255, 255, 0.08);
  margin: 12px 0;
  flex-shrink: 0;
}
</style>
