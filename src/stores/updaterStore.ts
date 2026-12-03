/**
 * 应用更新状态管理
 *
 * - installed（Windows NSIS 安装版）：检查 → 下载 → 静默安装 → 应用自动重启
 * - portable（Windows 便携版）：只提示并打开发布页，绝不执行安装
 * - unsupported / web：不显示更新入口
 */
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getVersion } from '@tauri-apps/api/app'
import { check as checkForUpdates, type DownloadEvent, type Update } from '@tauri-apps/plugin-updater'

export type UpdateChannel = 'installed' | 'portable' | 'unsupported' | 'web'
export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'latest'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'error'
export type UpdateErrorCode = '' | 'network' | 'generic'

export const RELEASES_URL =
  'https://github.com/yThirteen/github-star-manager/releases/latest'

// tauri-plugin-updater 的 check.timeout 单位是毫秒
const CHECK_TIMEOUT_MS = 15_000
const NETWORK_ERROR_PATTERN =
  /network|connect|timed out|timeout|dns|econn|enotfound|socket|offline|error sending request|failed to fetch/i

export const useUpdaterStore = defineStore('updater', () => {
  const channel = ref<UpdateChannel>('web')
  const phase = ref<UpdatePhase>('idle')
  const currentVersion = ref('')
  const availableVersion = ref('')
  const releaseDate = ref('')
  const downloaded = ref(0)
  const total = ref(0)
  const errorCode = ref<UpdateErrorCode>('')
  const errorDetail = ref('')
  const dialogVisible = ref(false)

  // 当前挂起的更新对象：只能通过 check() 的返回值获得
  let pending: Update | null = null

  const progressPercent = computed(() => {
    if (total.value <= 0) return 0
    return Math.min(100, Math.round((downloaded.value / total.value) * 100))
  })

  const canCheck = computed(
    () => channel.value === 'installed' || channel.value === 'portable',
  )

  function setError(error: unknown, silent: boolean) {
    const message = error instanceof Error ? error.message : String(error)
    errorCode.value = NETWORK_ERROR_PATTERN.test(message) ? 'network' : 'generic'
    errorDetail.value = message
    phase.value = 'error'
    if (!silent) dialogVisible.value = true
  }

  async function init() {
    if (!isTauri()) {
      channel.value = 'web'
      currentVersion.value = __APP_VERSION__
      return
    }

    try {
      currentVersion.value = await getVersion()
    } catch {
      currentVersion.value = __APP_VERSION__
    }

    try {
      const result = await invoke<string>('get_update_channel')
      channel.value =
        result === 'installed' || result === 'portable' || result === 'unsupported'
          ? result
          : 'unsupported'
    } catch {
      channel.value = 'unsupported'
    }
  }

  /**
   * 检查更新。
   * @param silent 静默检查：失败或已最新时不主动弹窗（启动检查用）
   * @returns 是否发现可用更新
   */
  async function check({ silent = false }: { silent?: boolean } = {}): Promise<boolean> {
    if (!canCheck.value) return false
    // 已有检查/下载/安装在进行时直接忽略，避免并发请求互相覆盖 pending
    if (phase.value === 'checking' || phase.value === 'downloading' || phase.value === 'installing') {
      return false
    }

    phase.value = 'checking'
    errorCode.value = ''
    errorDetail.value = ''
    availableVersion.value = ''
    releaseDate.value = ''

    try {
      pending = await checkForUpdates({ timeout: CHECK_TIMEOUT_MS })
      if (!pending) {
        pending = null
        phase.value = 'latest'
        if (!silent) dialogVisible.value = true
        return false
      }

      availableVersion.value = pending.version
      releaseDate.value = pending.date ?? ''
      phase.value = 'available'
      if (!silent) dialogVisible.value = true
      return true
    } catch (error) {
      pending = null
      setError(error, silent)
      return false
    }
  }

  /**
   * 下载并安装（仅安装版调用）。安装阶段应用会被关闭，不会返回。
   */
  async function install() {
    // 兜底：只有 NSIS 安装版才允许执行安装，便携版/未知渠道一律不下载不安装
    if (channel.value !== 'installed') return
    if (!pending) return

    phase.value = 'downloading'
    downloaded.value = 0
    total.value = 0
    errorCode.value = ''
    errorDetail.value = ''

    try {
      await pending.downloadAndInstall((event: DownloadEvent) => {
        if (event.event === 'Started') {
          total.value = event.data.contentLength ?? 0
        } else if (event.event === 'Progress') {
          downloaded.value += event.data.chunkLength
        } else if (event.event === 'Finished') {
          phase.value = 'installing'
        }
      })
    } catch (error) {
      setError(error, false)
    }
  }

  async function openReleasePage() {
    if (!isTauri()) {
      window.open(RELEASES_URL, '_blank', 'noopener')
      return
    }
    try {
      await invoke('open_url', { url: RELEASES_URL })
    } catch {
      window.open(RELEASES_URL, '_blank', 'noopener')
    }
  }

  function openDialog() {
    if (phase.value === 'available' || phase.value === 'latest' || phase.value === 'error') {
      dialogVisible.value = true
    }
  }

  function closeDialog() {
    if (phase.value === 'downloading' || phase.value === 'installing') return
    dialogVisible.value = false
  }

  return {
    channel,
    phase,
    currentVersion,
    availableVersion,
    releaseDate,
    downloaded,
    total,
    errorCode,
    errorDetail,
    dialogVisible,
    progressPercent,
    canCheck,
    init,
    check,
    install,
    openReleasePage,
    openDialog,
    closeDialog,
  }
})
