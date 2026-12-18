<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { kButton, kList, kListInput } from 'konsta/vue'
import BottomSheet from '@/components/common/BottomSheet.vue'
import { isValidHostOrIp, isValidPort } from '@/utils/format'

const props = withDefaults(
  defineProps<{
    opened: boolean
    defaultPort?: number
  }>(),
  {
    defaultPort: 4433,
  },
)

const emit = defineEmits<{
  close: []
  submit: [payload: { ip: string; port: number; name?: string }]
}>()

const ip = ref('')
const portStr = ref(String(props.defaultPort))
const alias = ref('')
const submitted = ref(false)

watch(
  () => props.opened,
  (isOpen) => {
    if (isOpen) {
      submitted.value = false
      portStr.value = String(props.defaultPort)
    }
  },
)

const ipError = computed(() => {
  if (!submitted.value && !ip.value) return ''
  return isValidHostOrIp(ip.value) ? '' : '请输入有效的局域网 IP 或主机名'
})

const portError = computed(() => {
  const num = Number(portStr.value)
  if (!submitted.value && !portStr.value) return ''
  return isValidPort(num) ? '' : '端口范围为 1 ~ 65535'
})

function onIpInput(e: Event) {
  ip.value = (e.target as HTMLInputElement).value
}

function onPortInput(e: Event) {
  portStr.value = (e.target as HTMLInputElement).value
}

function onAliasInput(e: Event) {
  alias.value = (e.target as HTMLInputElement).value
}

function handleSubmit() {
  submitted.value = true
  const port = Number(portStr.value)
  if (!isValidHostOrIp(ip.value) || !isValidPort(port)) return

  emit('submit', {
    ip: ip.value.trim(),
    port,
    name: alias.value.trim() || undefined,
  })
  ip.value = ''
  alias.value = ''
  emit('close')
}
</script>

<template>
  <BottomSheet
    :opened="opened"
    title="手动直连设备"
    subtitle="当 AP 隔离或跨网段禁用组播时，可通过 IP 直连"
    @close="emit('close')"
  >
    <k-list strong inset margin="my-3">
      <k-list-input
        label="目标 IP / 主机名"
        type="text"
        placeholder="例如 192.168.1.100"
        clear-button
        :value="ip"
        :error="ipError"
        @input="onIpInput"
        @clear="ip = ''"
      />
      <k-list-input
        label="QUIC 端口"
        type="number"
        inputmode="numeric"
        placeholder="4433"
        :value="portStr"
        :error="portError"
        @input="onPortInput"
      />
      <k-list-input
        label="设备备注名称（选填）"
        type="text"
        placeholder="例如 办公室台式机"
        clear-button
        :value="alias"
        @input="onAliasInput"
        @clear="alias = ''"
      />
    </k-list>

    <div class="px-4 pb-5 pt-1 flex items-center space-x-3">
      <k-button outline rounded class="flex-1" @click="emit('close')">
        取消
      </k-button>
      <k-button rounded class="flex-1" @click="handleSubmit">
        立即连接
      </k-button>
    </div>
  </BottomSheet>
</template>

