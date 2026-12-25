<script setup lang="ts">
import { ref } from 'vue'
import { Eye, EyeOff, RefreshCw } from 'lucide-vue-next'

const props = withDefaults(
  defineProps<{ modelValue: string; placeholder?: string; allowGenerate?: boolean; mono?: boolean }>(),
  { placeholder: '', allowGenerate: false, mono: false },
)
const emit = defineEmits<{ (e: 'update:modelValue', value: string): void }>()

const visible = ref(false)

function generate() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+'
  const arr = new Uint32Array(20)
  crypto.getRandomValues(arr)
  let out = ''
  for (let i = 0; i < arr.length; i++) out += chars[arr[i] % chars.length]
  emit('update:modelValue', out)
  visible.value = true
}
</script>

<template>
  <div class="relative">
    <input
      :value="props.modelValue"
      :type="visible ? 'text' : 'password'"
      class="input pr-[76px]"
      :class="mono ? 'mono' : ''"
      :placeholder="placeholder"
      autocomplete="new-password"
      spellcheck="false"
      @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
    />
    <div class="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
      <button
        v-if="allowGenerate"
        type="button"
        class="btn btn-ghost btn-icon btn-sm"
        title="生成高强度随机密码"
        @click="generate"
      >
        <RefreshCw :size="13" />
      </button>
      <button type="button" class="btn btn-ghost btn-icon btn-sm" :title="visible ? '隐藏' : '显示'" @click="visible = !visible">
        <EyeOff v-if="visible" :size="14" />
        <Eye v-else :size="14" />
      </button>
    </div>
  </div>
</template>
