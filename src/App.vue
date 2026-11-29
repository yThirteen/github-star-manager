<template>
  <router-view v-slot="{ Component }">
    <component v-if="Component" :is="Component" />
    <div v-else class="flex items-center justify-center h-screen">
      <p class="text-gray-500">{{ t('app.loading') }}</p>
    </div>
  </router-view>

  <!-- 全局对话框 -->
  <ConfirmDialog
    :visible="confirmVisible ?? false"
    :title="confirmOptions?.title"
    :message="confirmOptions?.message ?? ''"
    :confirm-text="confirmOptions?.confirmText"
    :cancel-text="confirmOptions?.cancelText"
    :confirm-button-class="confirmOptions?.confirmButtonClass"
    :show-checkbox="confirmOptions?.showCheckbox ?? false"
    :checkbox-label="confirmOptions?.checkboxLabel"
    v-model:checkbox-value="confirmCheckboxValue"
    @confirm="handleConfirm"
    @cancel="handleCancel"
    @update:visible="confirmVisible = $event"
  />

  <AlertDialog
    :visible="alertVisible ?? false"
    :title="alertOptions?.title"
    :message="alertOptions?.message ?? ''"
    :icon="alertOptions?.icon"
    :button-text="alertOptions?.buttonText"
    :button-class="alertOptions?.buttonClass"
    @close="handleAlertClose"
    @update:visible="alertVisible = $event"
  />

  <!-- 应用更新对话框 -->
  <UpdateDialog />
</template>

<script setup lang="ts">
import { onErrorCaptured, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { provideDialog } from './composables/useDialog'
import { useSettingsStore } from './stores/settingsStore'
import { useUpdaterStore } from './stores/updaterStore'
import ConfirmDialog from './components/ConfirmDialog.vue'
import AlertDialog from './components/AlertDialog.vue'
import UpdateDialog from './components/UpdateDialog.vue'

const { t } = useI18n()

// 全局错误捕获
onErrorCaptured((err, _instance, info) => {
  console.error('组件错误:', err)
  console.error('错误信息:', info)
  if (typeof window !== 'undefined') {
    const message = err instanceof Error ? `${err.message}\n\n${err.stack ?? ''}` : String(err)
    window.alert(`组件错误: ${message}\n\n详情: ${info}`)
  }
  return false
})

// 全局对话框（提供对话框服务）
const {
  confirmVisible,
  confirmOptions,
  confirmCheckboxValue,
  confirm,
  handleConfirm,
  handleCancel,
  alertVisible,
  alertOptions,
  alert,
  handleAlertClose,
} = provideDialog()

const settings = useSettingsStore()
const updater = useUpdaterStore()

// 启动后延迟检查更新：安装版询问后打开更新对话框，便携版只打开发布页
onMounted(async () => {
  await updater.init()
  if (!settings.autoCheckUpdates || !updater.canCheck) return

  window.setTimeout(async () => {
    // 若用户已在启动检查前手动点了“检查更新”，跳过这次静默检查
    if (updater.phase !== 'idle') return
    const found = await updater.check({ silent: true })
    if (!found) return

    if (updater.channel === 'portable') {
      const confirmed = await confirm({
        title: t('update.title'),
        message: t('update.portablePrompt', { version: updater.availableVersion }),
        confirmText: t('update.openRelease'),
        cancelText: t('update.later'),
      })
      if (confirmed) await updater.openReleasePage()
      return
    }

    const confirmed = await confirm({
      title: t('update.title'),
      message: t('update.foundPrompt', { version: updater.availableVersion }),
      confirmText: t('update.install'),
      cancelText: t('update.later'),
    })
    if (confirmed) updater.openDialog()
  }, 3000)
})

// 将对话框方法暴露到全局，方便在任何地方使用
if (typeof window !== 'undefined') {
  ;(window as any).$confirm = confirm
  ;(window as any).$alert = alert
}
</script>

