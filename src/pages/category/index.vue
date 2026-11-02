<script setup lang="ts">
import { computed, ref } from 'vue';
import { onLoad, onShow } from '@dcloudio/uni-app';
import InventoryList from '@/components/InventoryList.vue';
import { useInventoryStore } from '@/stores/inventory';
import { displayCategory } from '@/constants/categories';

const store = useInventoryStore();
const category = ref('');

const rows = computed(() =>
  store.items.filter((row) => displayCategory(row.item) === category.value),
);

onLoad((query) => {
  category.value = String((query as Record<string, unknown>)?.name ?? '');
  if (category.value) uni.setNavigationBarTitle({ title: category.value });
});

onShow(() => {
  store.init().catch(() => {
    // App.vue 已统一提示，这里只避免未处理的 rejection
  });
});
</script>

<template>
  <view class="page">
    <InventoryList :rows="rows" :show-category="false">
      <template #empty>
        <view class="empty">
          <view class="empty__title">这个种类还没有物品</view>
          <view class="empty__desc">去「管家」页点右下角 + 拍照入库，入库时选好存放种类</view>
        </view>
      </template>
    </InventoryList>
  </view>
</template>
