<script setup lang="ts">
/**
 * 「管家」tab：整页就是问答。
 * 库存列表在「库存」tab，这一页只留对话、输入框和右下角的拍照加号。
 */
import { onHide, onShow } from '@dcloudio/uni-app';
import AssistantCompanion from '@/components/AssistantCompanion.vue';
import { isGuideDone, markGuideDone, openGuide } from '@/services/guide';

let guideTimer: ReturnType<typeof setTimeout> | null = null;

onShow(() => {
  if (isGuideDone()) return;

  // 先标记已看过：用户用返回手势退出时也不会每次进 tab 都弹，
  // 想重看可以从「我的 → 关于 → 新手指南」进入。
  markGuideDone();
  guideTimer = setTimeout(() => {
    guideTimer = null;
    openGuide();
  }, 350);
});

onHide(() => {
  if (guideTimer) {
    clearTimeout(guideTimer);
    guideTimer = null;
  }
});
</script>

<template>
  <AssistantCompanion />
</template>
