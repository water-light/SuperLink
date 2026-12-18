<script setup lang="ts">
import { ref, watch } from 'vue'
import { kButton, kList, kListInput, kListItem, kToggle } from 'konsta/vue'
import { Copy } from 'lucide-vue-next'
import type { LocalDeviceInfo } from '@/types/superlink'
import { isValidPort } from '@/utils/format'
import BottomSheet from '@/components/common/BottomSheet.vue'

const props = defineProps<{
  opened: boolean
  localDevice: LocalDeviceInfo
}>()

const emit = defineEmits<{
  close: []
  save: [patch: { name: string; port: number; discoverable: boolean }]
  copyText: [value: string, label: string]
}>()

const name = ref('')
const portStr = ref('4433')
const discoverable = ref(true)
const nameError = ref('')
const portError = ref('')

watch(
  () => props.opened,
  (isOpen) => {
    if (isOpen) {
      name.value = props.localDevice.name
      portStr.value = String(props.localDevice.port)
      discoverable.value = props.localDevice.discoverable
      nameError.value = ''
      portError.value = ''
    }
  },
)

function onNameInput(e: Event) {
  name.value = (e.target as HTMLInputElement).value
  nameError.value = ''
}

function onPortInput(e: Event) {
  portStr.value = (e.target as HTMLInputElement).value
  portError.value = ''
}

function onDiscoverableChange(e: Event) {
  discoverable.value = (e.target as HTMLInputElement).checked
}

function handleSave() {
  const trimmedName = name.value.trim()
  const port = Number(portStr.value)

  if (!trimmedName) {
    nameError.value = '设备名称不能为空'
    return
  }
  if (!isValidPort(port)) {
    portError.value = '端口范围为 1 ~ 65535'
    return
  }

  emit('save', {
    name: trimmedName,
    port,
    discoverable: discoverable.value,
  })
  emit('close')
}
</script>

<template>
  <BottomSheet
    :opened="opened"
    title="本机节点配置"
    subtitle="修改在局域网中广播显示的设备身份"
    @close="emit('close')"
  >
    <k-list strong inset margin="my-3">
      <k-list-input
        label="本机设备名称"
        type="text"
        placeholder="输入设备名称"
        clear-button
        :value="name"
        :error="nameError"
        @input="onNameInput"
        @clear="name = ''"
      />
      <k-list-input
        label="QUIC 监听端口"
        type="number"
        inputmode="numeric"
        placeholder="4433"
        :value="portStr"
        :error="portError"
        @input="onPortInput"
      />
      <k-list-item title="允许被附近设备发现">
        <template #after>
          <k-toggle :checked="discoverable" @change="onDiscoverableChange" />
        </template>
      </k-list-item>
      <k-list-item
        link
        :chevron="false"
        title="本机直连地址"
        :after="`${localDevice.ip}:${localDevice.port}`"
        @click="emit('copyText', `${localDevice.ip}:${localDevice.port}`, '本机地址')"
      >
        <template #media>
          <Copy class="w-4 h-4 text-black/55 dark:text-white/55" />
        </template>
      </k-list-item>
      <k-list-item
        link
        :chevron="false"
        title="安全配对校验码"
        :after="localDevice.fingerprint"
        @click="emit('copyText', localDevice.fingerprint, '校验码')"
      >
        <template #media>
          <Copy class="w-4 h-4 text-black/55 dark:text-white/55" />
        </template>
      </k-list-item>
    </k-list>

    <div class="px-4 pb-5 pt-1 flex items-center space-x-3">
      <k-button outline rounded class="flex-1" @click="emit('close')">
        取消
      </k-button>
      <k-button rounded class="flex-1" @click="handleSave">
        保存设置
      </k-button>
    </div>
  </BottomSheet>
</template>

