<script setup lang="ts">
import { computed, ref } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import { useInventoryStore } from '@/stores/inventory';
import type { ShoppingItem } from '@/types/models';

const store = useInventoryStore();
const tab = ref<'pending' | 'done'>('pending');

const pending = computed(() => store.shopping.filter((item) => item.status === 'pending'));
const done = computed(() => store.shopping.filter((item) => item.status === 'done'));
const visible = computed(() => (tab.value === 'pending' ? pending.value : done.value));

onShow(() => {
  store.init().catch(() => {});
});

function addShopping(): void {
  uni.showToast({ title: '手动添加将在第 5 步实现', icon: 'none' });
}

async function toggle(item: ShoppingItem): Promise<void> {
  try {
    await store.toggleShopping(item.id, item.status !== 'done');
    uni.showToast({ title: item.status === 'done' ? '已放回待购' : '已买好', icon: 'none' });
  } catch (err) {
    console.error(err);
    uni.showToast({ title: '更新失败', icon: 'none' });
  }
}
</script>

<template>
  <view class="page">
    <view class="tabs">
      <view :class="['tab', tab === 'pending' ? 'tab--active' : '']" @click="tab = 'pending'">
        待购 <text class="tab__count">{{ pending.length }}</text>
      </view>
      <view :class="['tab', tab === 'done' ? 'tab--active' : '']" @click="tab = 'done'">
        已买 <text class="tab__count">{{ done.length }}</text>
      </view>
    </view>

    <view v-if="visible.length" class="card list">
      <view v-for="item in visible" :key="item.id" class="row" @click="toggle(item)">
        <view :class="['check', item.status === 'done' ? 'check--on' : '']">
          <text v-if="item.status === 'done'" class="check__mark">✓</text>
        </view>
        <view class="row__main">
          <view :class="['row__name', item.status === 'done' ? 'row__name--done' : '']">{{ item.name }}</view>
          <view class="row__sub">{{ item.section || '未分类' }} · {{ item.qty }} 件</view>
        </view>
        <view v-if="item.item_id" class="tag tag--brand">来自库存</view>
        <view v-else class="tag tag--plain">手动</view>
      </view>
    </view>

    <view v-else class="empty">
      <view class="empty__title">{{ tab === 'pending' ? '待购清单是空的' : '还没有买好的东西' }}</view>
      <view class="empty__desc">{{ tab === 'pending' ? '低库存会自动进来，也可以手动添加' : '' }}</view>
    </view>

    <view class="footer">
      <view class="footer__btn" @click="addShopping">
        ＋ 添加待购
      </view>
    </view>
  </view>
</template>

<style>
.tabs {
  display: flex;
  background: #ffffff;
  border-radius: 20rpx;
  padding: 8rpx;
  margin-bottom: 24rpx;
}

.tab {
  flex: 1;
  text-align: center;
  padding: 16rpx 0;
  font-size: 26rpx;
  color: #7a633f;
  border-radius: 14rpx;
}

.tab--active {
  background: #3a2b16;
  color: #ffffff;
}

.tab__count {
  margin-left: 6rpx;
  opacity: 0.7;
}

.list {
  padding-top: 8rpx;
  padding-bottom: 8rpx;
}

.row {
  display: flex;
  align-items: center;
  padding: 26rpx 4rpx;
  border-bottom: 1rpx solid #f0e4ca;
}

.row:last-child {
  border-bottom: none;
}

.check {
  width: 40rpx;
  height: 40rpx;
  border: 2rpx solid #d9c9a5;
  border-radius: 50%;
  margin-right: 22rpx;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.check--on {
  background: #9a6514;
  border-color: #9a6514;
}

.check__mark {
  color: #ffffff;
  font-size: 24rpx;
  line-height: 1;
}

.row__main {
  flex: 1;
}

.row__name {
  font-size: 28rpx;
}

.row__name--done {
  color: #9a8055;
  text-decoration: line-through;
}

.row__sub {
  margin-top: 6rpx;
  font-size: 22rpx;
  color: #826b47;
}

.footer {
  position: fixed;
  left: 24rpx;
  right: 24rpx;
  bottom: 130rpx;
}

.footer__btn {
  background: #3a2b16;
  color: #ffffff;
  text-align: center;
  padding: 26rpx 0;
  border-radius: 999rpx;
  font-size: 28rpx;
  box-shadow: 0 12rpx 28rpx rgba(58, 43, 22, 0.18);
}
</style>
