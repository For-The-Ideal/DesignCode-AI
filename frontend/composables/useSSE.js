import { ref, reactive } from 'vue'
import { sseApi } from '~/api/sse'
import { ElMessage } from 'element-plus'

/**
 * useSSE — 代码生成 SSE 客户端 composable（模块级单例）
 *
 * status 值	含义	页面可做的事
  'idle'	空闲	显示"连接 SSE"按钮
  'connecting'	连接中	显示加载态
  'streaming'	SSE响应中 ✅	显示流式进度
  'done'	SSE响应完成 ✅	显示完成提示
  'error'	单次连接失败（会自动重试）	显示"重连中..."
  'maxRetries'	最大次数失败 ✅	显示"连接失败，请手动重试"

 */

// ═══ 模块级共享状态 ═══
const status = ref('idle')
const error = ref('')
const retry = ref(0)

const sseData = reactive({
  templateCode: '',
  previewCode: '',
  id: null,        // 对齐 auth.go 模板接口 { template_code, preview_code, id }
  quality: null,   // 确定性质量检查报告 { passed,total,status,issues }
  progress: 0,     // SSE progress 事件跟踪
  currentStep: '', // 当前步骤名称
})

let abortController = null
let reader = null
let active = false
const maxRetries = 3
const retryDelay = 1500
const maxRetryDelay = 30000
const timeout = 120000

// ═══ 用户级 SSE 连接状态（独立于 task 级） ═══
let userAbortController = null
let userReader = null
let userActive = false
let userRetryCount = 0
const userMaxRetries = 5
const userRetryDelay = 3000

export function useSSE () {

  // ═══ 日志 ═══
  const log = (msg, ...args) => {
    const ts = new Date().toLocaleTimeString()
    console.log(`[SSE ${ts}] ${msg}`, ...args)
  }

  // ═══ SSE 帧解析 ═══
  const parseSSEChunk = (chunk) => {
    const lines = chunk.split('\n')
    let eventType = 'message'
    let dataLines = []

    for (const line of lines) {
      if (line.startsWith('event: ')) {
        eventType = line.slice(7).trim()
      } else if (line.startsWith('data: ')) {
        dataLines.push(line.slice(6))
      } else if (line === '') {
        if (dataLines.length > 0) {
          const payload = dataLines.join('\n')
          log(`<- event:${eventType}`, payload.length > 80 ? payload.slice(0, 80) + '...' : payload)
          handleEvent(eventType, payload)
        }
        eventType = 'message'
        dataLines = []
      }
    }
  }

  // ═══ 事件分发 ═══
  function handleEvent (type, data) {
    switch (type) {
      case 'connected':
        status.value = 'streaming'
        log('SSE 连接已确认，等待 Broker 推送...')
        break
      case 'message':
        sseData.templateCode += data + '\n'
        log('收到 message 片段(' + data.length + '):', data.slice(0, 50))
        break
      case 'preview':
        sseData.previewCode = data
        log('预览 HTML 已更新')
        break
      case 'progress':
        try {
          const p = JSON.parse(data)
          sseData.progress = p.progress
          sseData.currentStep = p.step || ''
        } catch { log('progress 解析失败', data) }
        break
      case 'quality':
        try {
          sseData.quality = JSON.parse(data)
          log('质量检查数据已接收', sseData.quality)
        } catch { log('质量检查解析失败', data) }
        break
      case 'done':
        log('SSE 流传输完成，共接收', sseData.templateCode.length, '个字符')
        try {
          const doneData = JSON.parse(data)
          sseData.id = doneData.id || null
        } catch { /* data 非 JSON 时忽略 */ }
        status.value = 'idle'
        break
      case 'error':
        log('服务端错误', data)
        break
    }
  }

  // ═══ 建立 SSE 长连接（按 taskID 订阅） ═══
  const connect = async (taskId) => {
    if (status.value === 'connecting' || status.value === 'streaming') {
      log('已有活跃连接，跳过:', status.value)
      return
    }

    log('========== 建立 SSE 连接（订阅 Broker）==========')

    active = true
    status.value = 'connecting'
    error.value = ''
    retry.value = 0
    Object.assign(sseData, { templateCode: '', previewCode: '', id: null, quality: null, progress: 0, currentStep: '' })
    abortController = new AbortController()

    const timeoutId = setTimeout(() => {
      log('连接超时，中止')
      abortController.abort()
    }, timeout)

    try {
      const response = await sseApi.connect(taskId, abortController.signal)
      clearTimeout(timeoutId)

      if (!response.ok) {
        log('HTTP 错误:', response.status, response.statusText)
        throw new Error(`SSE 连接失败: HTTP ${response.status}`)
      }

      log('HTTP 连接成功, content-type:', response.headers.get('content-type'))

      retry.value = 0
      reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          log('流读取完成')
          break
        }

        const text = decoder.decode(value, { stream: true })
        buffer += text

        const parts = buffer.split('\n\n')
        buffer = parts.pop()

        for (const part of parts) {
          if (part.trim()) {
            parseSSEChunk(part + '\n\n')
          }
        }
      }

      if (buffer.trim()) {
        parseSSEChunk(buffer)
      }

      status.value = 'done'
      log('========== SSE 连接结束（流自然关闭）==========')
    } catch (err) {
      clearTimeout(timeoutId)

      if (err?.name === 'AbortError') {
        log('连接被中止')
        status.value = 'idle'
        return
      }

      log('========== SSE 连接异常 ==========', err)
      error.value = err?.message || 'SSE 连接异常'
      status.value = 'error'

      if (active && retry.value < maxRetries) {
        retry.value++
        const delay = Math.min(retryDelay * Math.pow(2, retry.value - 1), maxRetryDelay)
        ElMessage.error(`SSE 自动重连 ${retry.value}/${maxRetries}，等待 ${delay}ms...`)
        await new Promise(r => setTimeout(r, delay))
        if (active) {
          connect()
        }
      } else if (retry.value >= maxRetries) {
        ElMessage.error('已达最大重连次数，放弃连接')
        error.value += ' — 已达最大重连次数'
        status.value = 'maxRetries'
      }
    }
  }

  // SSE 连接是否可用（空闲 / 流式传输中 / 已完成）
  function isAvailable () {
    return status.value === 'idle' || status.value === 'streaming' || status.value === 'done'
  }

  // 正在连接中，或正在流式传输中
  function isAlive () {
    return status.value === 'connecting' || status.value === 'streaming'
  }

  const disconnect = () => {
    log('主动断开')
    active = false
    if (reader) {
      reader.cancel().catch(() => {})
      reader = null
    }
    if (abortController) {
      abortController.abort()
      abortController = null
    }
    status.value = 'idle'
    error.value = ''
  }

  // ═══ 用户级 SSE 连接（长期保活，推送任务状态变更） ═══

  const connectUser = async (onStatusEvent, onProgressEvent, onStepEvent) => {
    if (userActive) {
      console.log('[UserSSE] 已有活跃连接，跳过')
      return
    }

    console.log('[UserSSE] 开始连接 /api/sse/user ...')
    userActive = true
    userRetryCount = 0
    userAbortController = new AbortController()

    const doConnect = async () => {
      try {
        const response = await fetch('/api/sse/user', {
          method: 'GET',
          headers: { 'Accept': 'text/event-stream' },
          signal: userAbortController.signal,
        })

        console.log('[UserSSE] 连接成功, status:', response.status)

        if (!response.ok) {
          throw new Error(`SSE 连接失败: HTTP ${response.status}`)
        }

        userRetryCount = 0
        userReader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''

        while (true) {
          const { done, value } = await userReader.read()
          if (done) {
            console.log('[UserSSE] 流关闭')
            break
          }

          const text = decoder.decode(value, { stream: true })
          buffer += text

          const parts = buffer.split('\n\n')
          buffer = parts.pop()

          for (const part of parts) {
            if (!part.trim()) continue
            const lines = part.trim().split('\n')
            let eventType = ''
            let data = ''
            for (const line of lines) {
              if (line.startsWith('event: ')) eventType = line.slice(7).trim()
              else if (line.startsWith('data: ')) data = line.slice(6).trim()
            }
            // 打印所有收到的事件（用于调试）
            if (eventType === 'heartbeat') {
              console.log('[UserSSE] ← heartbeat')
            } else {
              console.log(`[UserSSE] ← event:${eventType} data:${data}`)
            }
            if (eventType === 'task_status' && data) {
              try { onStatusEvent(JSON.parse(data)) } catch { /* ignore */ }
            }
            if (eventType === 'task_progress' && data && onProgressEvent) {
              try { onProgressEvent(JSON.parse(data)) } catch { /* ignore */ }
            }
            // task_step：执行流水线单步快照 { task_id, step: TaskStep }
            if (eventType === 'task_step' && data && onStepEvent) {
              try { onStepEvent(JSON.parse(data)) } catch { /* ignore */ }
            }
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') {
          console.log('[UserSSE] 连接已断开')
          return
        }
        console.error('[UserSSE] 连接异常:', err.message)

        if (userActive && userRetryCount < userMaxRetries) {
          userRetryCount++
          console.log(`[UserSSE] 重连 ${userRetryCount}/${userMaxRetries}...`)
          await new Promise(r => setTimeout(r, userRetryDelay))
          if (userActive) doConnect()
        } else if (userRetryCount >= userMaxRetries) {
          console.error('[UserSSE] 已达最大重连次数，放弃')
        }
      }
    }

    doConnect()
  }

  const disconnectUser = () => {
    userActive = false
    userRetryCount = userMaxRetries // 阻止重连
    if (userReader) {
      userReader.cancel().catch(() => {})
      userReader = null
    }
    if (userAbortController) {
      userAbortController.abort()
      userAbortController = null
    }
  }

  return { status, error, retry, sseData, connect, disconnect, isAvailable, isAlive, connectUser, disconnectUser }
}
