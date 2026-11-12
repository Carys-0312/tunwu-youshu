<script setup lang="ts">
import { ref } from 'vue';
import { markGuideDone } from '@/services/guide';

interface GuideStep {
  icon: string;
  title: string;
  desc: string;
  hint: string;
}

const steps: GuideStep[] = [
  {
    icon: '📷',
    title: '拍一张，就能入库',
    desc: '对着包装正面、背面和日期各拍一张，小囤会帮你认出名称、分类和保质期。',
    hint: '右下角的 + 号就是入口',
  },
  {
    icon: '📦',
    title: '临期、低库存，一眼看到',
    desc: '「库存」里按分类整理，快到期和该补货的物品会自动标出来。',
    hint: '点分类卡片就能看明细',
  },
  {
    icon: '💬',
    title: '拿不准，就直接问小囤',
    desc: '比如“牛奶还有几天过期？”“这个月用了多少抽纸？”，小囤会按你的库存回答。',
    hint: '在「管家」页输入框里问',
  },
  {
    icon: '📊',
    title: '每个月用了多少，回头有数',
    desc: '「月报」记录这个月的消耗、临期和使用占比，也能导出月度 / 年度报告。',
    hint: '底部「月报」tab',
  },
];

const current = ref(0);

function onChange(event: any): void {
  const nextIndex = Number(event?.detail?.current);
  if (Number.isInteger(nextIndex) && nextIndex >= 0 && nextIndex < steps.length) {
    current.value = nextIndex;
  }
}

function next(): void {
  if (current.value >= steps.length - 1) {
    finish();
    return;
  }
  current.value += 1;
}

function finish(): void {
  markGuideDone();

  // 直接打开（比如 H5 深链）时没有页面栈，navigateBack 会静默失败，
  // 这时直接回管家 tab，避免停在引导页退不出去。
  if (getCurrentPages().length > 1) {
    uni.navigateBack();
    return;
  }
  uni.switchTab({ url: '/pages/items/index' });
}
</script>

<template>
  <view class="guide">
    <view class="guide__inner">
      <view class="guide__top">
        <text class="guide__skip" hover-class="guide__skip--hover" @click="finish">跳过</text>
      </view>

      <swiper class="guide__swiper" :current="current" :duration="280" @change="onChange">
        <swiper-item v-for="(step, index) in steps" :key="index">
          <view class="guide__slide">
            <view class="guide__icon">{{ step.icon }}</view>
            <text class="guide__title">{{ step.title }}</text>
            <text class="guide__desc">{{ step.desc }}</text>
            <text class="guide__hint">{{ step.hint }}</text>
          </view>
        </swiper-item>
      </swiper>

      <view class="guide__bottom">
        <view class="guide__dots">
          <view
            v-for="(_, index) in steps"
            :key="index"
            class="guide__dot"
            :class="{ 'guide__dot--active': index === current }"
          />
        </view>
        <view class="guide__btn" hover-class="guide__btn--hover" @click="next">
          {{ current === steps.length - 1 ? '开始使用' : '下一步' }}
        </view>
      </view>
    </view>
  </view>
</template>

<style>
page {
  height: 100%;
  background: #fdf6e6;
}

.guide {
  position: relative;
  height: 100vh;
  overflow: hidden;
  box-sizing: border-box;
  padding: calc(var(--status-bar-height, 0px) + 20rpx) 40rpx
    calc(env(safe-area-inset-bottom) + 28rpx);
  background: radial-gradient(120% 80% at 50% 0%, #fff9eb 0%, #fdf6e6 52%, #f7ecd5 100%);
}

.guide::before,
.guide::after {
  content: '';
  position: absolute;
  border-radius: 50%;
  background: rgba(242, 201, 106, 0.16);
  pointer-events: none;
}

.guide::before {
  width: 520rpx;
  height: 520rpx;
  top: -190rpx;
  right: -190rpx;
}

.guide::after {
  width: 360rpx;
  height: 360rpx;
  bottom: -120rpx;
  left: -150rpx;
  background: rgba(154, 101, 20, 0.07);
}

.guide__inner {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 640px;
  height: 100%;
  margin: 0 auto;
}

.guide__top {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  height: 96rpx;
  flex-shrink: 0;
}

.guide__skip {
  padding: 28rpx 26rpx;
  font-size: 26rpx;
  line-height: 1.5;
  color: #9a8055;
}

.guide__skip--hover {
  opacity: 0.6;
}

.guide__swiper {
  flex: 1;
  min-height: 0;
  width: 100%;
}

.guide__slide {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  padding: 0 8rpx 20rpx;
  box-sizing: border-box;
  text-align: center;
}

.guide__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 240rpx;
  height: 240rpx;
  margin-bottom: 56rpx;
  border-radius: 72rpx;
  background: linear-gradient(160deg, #fffdf6 0%, #f6e5c2 100%);
  box-shadow: 0 24rpx 60rpx rgba(154, 101, 20, 0.14);
  font-size: 112rpx;
  line-height: 1;
}

.guide__title {
  display: block;
  font-size: 44rpx;
  line-height: 1.4;
  font-weight: 700;
  color: #3a2b16;
}

.guide__desc {
  display: block;
  max-width: 560rpx;
  margin-top: 24rpx;
  font-size: 28rpx;
  line-height: 1.75;
  color: #7a633f;
}

.guide__hint {
  display: inline-block;
  margin-top: 30rpx;
  padding: 10rpx 24rpx;
  border-radius: 999rpx;
  background: #fdf4e4;
  font-size: 24rpx;
  line-height: 1.5;
  color: #9a6514;
}

.guide__bottom {
  flex-shrink: 0;
  padding-top: 20rpx;
}

.guide__dots {
  display: flex;
  justify-content: center;
  align-items: center;
  margin-bottom: 32rpx;
}

.guide__dot {
  width: 14rpx;
  height: 14rpx;
  margin: 0 7rpx;
  border-radius: 999rpx;
  background: #e3d3b2;
  transition:
    width 0.2s ease,
    background-color 0.2s ease;
}

.guide__dot--active {
  width: 40rpx;
  background: #9a6514;
}

.guide__btn {
  height: 96rpx;
  border-radius: 999rpx;
  background: #9a6514;
  box-shadow: 0 12rpx 30rpx rgba(154, 101, 20, 0.24);
  color: #ffffff;
  font-size: 30rpx;
  font-weight: 600;
  line-height: 96rpx;
  text-align: center;
}

.guide__btn--hover {
  opacity: 0.9;
}
</style>
