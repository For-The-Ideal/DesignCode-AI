import { nextTick, onBeforeUnmount, unref, watch } from 'vue'

// 键前缀：sessionStorage 里还有别的业务数据，加前缀避免撞名
const PREFIX = 'scroll:'
// 内容异步渲染时高度可能还不够，scrollTop 会被 clamp；最多重试这么多帧（约 200ms）
const MAX_RESTORE_FRAMES = 12

const hasStorage = typeof window !== 'undefined' && !!window.sessionStorage

function readTop(key) {
  if (!hasStorage) return 0
  try {
    const v = Number(window.sessionStorage.getItem(PREFIX + key))
    return v > 0 ? v : 0
  } catch {
    return 0
  }
}

function writeTop(key, top) {
  if (!hasStorage) return
  try {
    // 回到顶部就没有记忆的意义，顺手把键清掉，避免旧偏移量残留
    if (top > 0) window.sessionStorage.setItem(PREFIX + key, String(Math.round(top)))
    else window.sessionStorage.removeItem(PREFIX + key)
  } catch {}
}

// 滚动容器既可能是元素，也可能是 window（整页滚动，如任务列表页）：统一读写口径
const isPage = (el) => el === window
const scrollable = (el) => (isPage(el)
  ? document.documentElement.scrollHeight > window.innerHeight
  : el.scrollHeight > el.clientHeight)
const posOf = (el) => (isPage(el) ? window.scrollY : el.scrollTop)
const setPos = (el, top) => {
  if (isPage(el)) window.scrollTo(0, top)
  else el.scrollTop = top
}

/**
 * 滚动容器位置记忆：按 key 把 scrollTop 存进 sessionStorage，容器重挂载后回填。
 *
 * 不用 Nuxt 的 scrollBehavior：它只管 window，元素级滚动容器（详情页 .detail-main、
 * 侧栏 .app-sidebar）它碰不到；而整页滚动的页面（任务列表页）又必须自己存值，
 * 因为 scrollBehavior 只负责「取」不负责「存」。
 * key 交给调用方给：详情页开了 definePageMeta({ key: false }) 复用实例，
 * 同一个容器要承载不同任务的位置，必须按任务分键才不会串。
 *
 * @param {() => string} getKey 返回当前键；空值表示当前不记忆
 * @param {import('vue').Ref<HTMLElement|null>|Window} target 滚动容器（元素或 window）
 */
export const useScrollMemory = (getKey, target) => {
  let lastKey = ''
  let frame = 0
  let token = 0 // restore 竞态令牌：连续切换时只认最新一次

  const keyOf = () => (typeof getKey === 'function' ? getKey() : unref(getKey)) || ''

  // 不可滚时位置恒为 0（侧栏收起、内容还没撑开），这时的写入会把记忆覆盖成 0
  function save() {
    const el = unref(target)
    if (!el || !lastKey || !scrollable(el)) return
    writeTop(lastKey, posOf(el))
  }

  // scroll 每帧最多写一次：sessionStorage 是同步 API，逐条写会拖慢滚动
  function scheduleSave() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      save()
    })
  }

  async function restore() {
    const key = lastKey
    if (!key) return
    const top = readTop(key)
    if (!top) return
    const mine = ++token
    await nextTick()
    const apply = (left) => {
      // 期间又换了任务或组件已卸载：放弃旧请求，别把位置拽回去
      if (mine !== token) return
      const el = unref(target)
      if (!el || !scrollable(el)) return
      setPos(el, top)
      // 内容还没撑到目标高度时会被浏览器 clamp，下一帧再试
      if (posOf(el) < top - 1 && left > 0) requestAnimationFrame(() => apply(left - 1))
    }
    requestAnimationFrame(() => apply(MAX_RESTORE_FRAMES))
  }

  // 模板 ref 到手才绑监听（首帧还是 null）
  watch(() => unref(target), (el, old) => {
    old?.removeEventListener('scroll', scheduleSave)
    el?.addEventListener('scroll', scheduleSave, { passive: true })
  }, { immediate: true, flush: 'post' })

  // 换 key 只切键，不在这一刻读 scrollTop：任务切换时 DOM 还是旧内容，
  // 读到的偏移属于旧任务，写进新键会串；旧位置在滚动时已按帧落过盘
  watch(keyOf, (key) => {
    if (key) lastKey = key
  }, { immediate: true })

  // 路由切走后 route.params 已清空，keyOf() 拿不到旧键，靠 lastKey 兜底
  onBeforeUnmount(() => {
    if (frame) cancelAnimationFrame(frame)
    save()
    unref(target)?.removeEventListener('scroll', scheduleSave)
    token++ // 让还在重试的 restore 停手
  })

  return { save, restore }
}
