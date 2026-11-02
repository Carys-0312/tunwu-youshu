<script setup lang="ts">
/**
 * 问答深链页：从别处带问题跳进来（?q=...），主体和「管家」tab 共用。
 */
import { ref } from 'vue';
import { onHide, onLoad, onShow } from '@dcloudio/uni-app';
import AssistantCompanion from '@/components/AssistantCompanion.vue';

const active = ref(true);
const preset = ref('');

onLoad((query) => {
  preset.value = decodeURIComponent(String((query as Record<string, unknown>)?.q ?? ''));
});

onShow(() => {
  active.value = true;
});

onHide(() => {
  active.value = false;
});
</script>

<template>
  <AssistantCompanion :active="active" :preset="preset" />
</template>
