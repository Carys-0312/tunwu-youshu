<script setup lang="ts">
/**
 * 「管家」tab：整页就是问答。
 * 库存列表在「库存」tab，这一页只留角色、对话和左下角的拍照加号。
 */
import { ref } from 'vue';
import { onHide, onShow } from '@dcloudio/uni-app';
import AssistantCompanion from '@/components/AssistantCompanion.vue';

const active = ref(true);

onShow(() => {
  active.value = true;
});

onHide(() => {
  active.value = false;
});
</script>

<template>
  <AssistantCompanion :active="active" />
</template>
