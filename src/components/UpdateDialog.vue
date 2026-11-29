<template>
  <Teleport to="body">
    <Transition name="fade">
      <div
        v-if="updater.dialogVisible"
        class="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[70]"
      >
        <Transition name="scale">
          <div
            v-if="updater.dialogVisible"
            class="bg-white dark:bg-gray-800 rounded-lg shadow-xl max-w-md w-full mx-4 overflow-hidden"
          >
            <!-- 标题 -->
            <div class="px-6 py-4 border-b border-gray-200 dark:border-gray-700">
              <h3 class="text-lg font-semibold text-gray-900 dark:text-gray-100">
                {{ t('update.title') }}
              </h3>
            </div>

            <!-- 内容 -->
            <div class="px-6 py-4 space-y-3">
              <template v-if="updater.phase === 'available'">
                <p class="text-sm text-gray-700 dark:text-gray-300">
                  {{ t('update.available', { version: updater.availableVersion }) }}
                </p>
                <p v-if="releaseDateText" class="text-xs text-gray-500 dark:text-gray-400">
                  {{ t('update.released', { date: releaseDateText }) }}
                </p>
                <p
                  v-if="updater.channel === 'portable'"
                  class="text-sm text-amber-600 dark:text-amber-400"
                >
                  {{ t('update.portableHint') }}
                </p>
              </template>

              <template v-else-if="updater.phase === 'downloading'">
                <div class="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2.5 overflow-hidden">
                  <div
                    class="bg-blue-600 h-2.5 rounded-full transition-all"
                    :style="{ width: `${updater.progressPercent}%` }"
                  ></div>
                </div>
                <p class="text-sm text-gray-700 dark:text-gray-300">
                  {{ t('update.downloading', { percent: updater.progressPercent }) }}
                </p>
              </template>

              <p
                v-else-if="updater.phase === 'installing'"
                class="text-sm text-gray-700 dark:text-gray-300"
              >
                {{ t('update.installing') }}
              </p>

              <p
                v-else-if="updater.phase === 'latest'"
                class="text-sm text-gray-700 dark:text-gray-300"
              >
                {{ t('update.upToDate') }}
              </p>

              <p
                v-else-if="updater.phase === 'error'"
                class="text-sm text-red-600 dark:text-red-400 whitespace-pre-line"
              >
                {{ t(`update.error.${updater.errorCode || 'generic'}`, { message: updater.errorDetail }) }}
              </p>
            </div>

            <!-- 按钮 -->
            <div
              class="px-6 py-4 bg-gray-50 dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 flex gap-3 justify-end"
            >
              <template v-if="updater.phase === 'available'">
                <button
                  class="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                  @click="updater.closeDialog()"
                >
                  {{ t('update.later') }}
                </button>
                <button
                  v-if="updater.channel === 'portable'"
                  class="px-4 py-2 rounded-lg text-white bg-blue-600 hover:bg-blue-700 transition-colors"
                  @click="updater.openReleasePage()"
                >
                  {{ t('update.openRelease') }}
                </button>
                <button
                  v-else
                  class="px-4 py-2 rounded-lg text-white bg-blue-600 hover:bg-blue-700 transition-colors"
                  @click="updater.install()"
                >
                  {{ t('update.install') }}
                </button>
              </template>

              <template v-else-if="updater.phase === 'error'">
                <button
                  class="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                  @click="updater.closeDialog()"
                >
                  {{ t('common.close') }}
                </button>
                <button
                  class="px-4 py-2 rounded-lg text-white bg-blue-600 hover:bg-blue-700 transition-colors"
                  @click="retry"
                >
                  {{ t('update.retry') }}
                </button>
              </template>

              <button
                v-else-if="updater.phase === 'latest'"
                class="px-4 py-2 rounded-lg text-white bg-blue-600 hover:bg-blue-700 transition-colors"
                @click="updater.closeDialog()"
              >
                {{ t('common.close') }}
              </button>
            </div>
          </div>
        </Transition>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useUpdaterStore } from '@/stores/updaterStore'

const { t } = useI18n()
const updater = useUpdaterStore()

const releaseDateText = computed(() => {
  if (!updater.releaseDate) return ''
  const date = new Date(updater.releaseDate)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()
})

function retry() {
  updater.check({ silent: false })
}
</script>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.scale-enter-active,
.scale-leave-active {
  transition: all 0.2s;
}

.scale-enter-from,
.scale-leave-to {
  opacity: 0;
  transform: scale(0.95);
}
</style>
