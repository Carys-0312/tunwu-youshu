<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { onHide, onShow } from '@dcloudio/uni-app';
import Pet3D from '@/components/Pet3D.vue';
import InventoryList from '@/components/InventoryList.vue';
import { useInventoryStore } from '@/stores/inventory';
import { usePersonaStore } from '@/stores/persona';
import { DISPLAY_CATEGORIES, displayCategory } from '@/constants/categories';
import { ensureReminderPermissionOnce, runReminderCheck, scheduleLocalReminders } from '@/services/reminders';
import { describeDays } from '@/utils/date';
import { categoryEmoji } from '@/utils/item-visual';

const store = useInventoryStore();
const persona = usePersonaStore();
/** tab 页切走时 3D 要停，留着转既费电又没用 */
const pageVisible = ref(true);

const weightText = computed(() => store.weight.toFixed(1));
/** 按每天 2000 kcal 折算够吃几天，给热量一个直观参照 */
const daysOfFood = computed(() => Math.floor(store.stockCalories / 2000));

/** 入库后体重涨了多少，飘一下再消失；用掉/过期回落不提示，免得叨叨 */
const weightDelta = ref(0);
let deltaTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => store.weight,
  (next, prev) => {
    const diff = next - prev;
    if (!(diff >= 0.05)) return;
    weightDelta.value = Math.round(diff * 10) / 10;
    if (deltaTimer) clearTimeout(deltaTimer);
    deltaTimer = setTimeout(() => {
      weightDelta.value = 0;
    }, 2200);
  },
);

const petStatus = computed(() => {
  if (store.stockCalories > 0) {
    return `库存 ${store.stockCalories} kcal · 约够吃 ${daysOfFood.value} 天`;
  }
  if (!store.items.length) return '库房是空的，它还饿着';
  return '现有物品都没填热量，暂时不算进体重';
});
const lowStockItems = computed(() => store.items.filter((row) => row.isLowStock));

/** 库存浏览就在这一页：搜索时直接出物品，平时只出种类目录 */
const keyword = ref('');
const searching = computed(() => !!keyword.value.trim());

const shownItems = computed(() => {
  const q = keyword.value.trim().toLowerCase();
  if (!q) return [];
  return store.items.filter((row) => {
    const haystack = `${row.item.name} ${row.item.category} ${displayCategory(row.item)} ${row.item.storage_text ?? ''}`.toLowerCase();
    return haystack.includes(q);
  });
});

interface CategoryGroup {
  name: string;
  /** 这个种类下有几件（几种）物品 */
  types: number;
  /** 总件数，按各自单位粗略相加 */
  units: number;
  /** 最近的一个到期天数，没有日期的为 null */
  nearest: number | null;
  lowCount: number;
}

const categoryGroups = computed<CategoryGroup[]>(() => {
  const map = new Map<string, typeof store.items>();
  for (const row of store.items) {
    const key = displayCategory(row.item);
    const bucket = map.get(key);
    if (bucket) bucket.push(row);
    else map.set(key, [row]);
  }

  const rank = (name: string) => {
    const index = (DISPLAY_CATEGORIES as readonly string[]).indexOf(name);
    return index < 0 ? DISPLAY_CATEGORIES.length : index;
  };

  return [...map.entries()]
    .map(([name, rows]) => {
      const days = rows
        .map((row) => row.daysLeft)
        .filter((value): value is number => value !== null)
        .sort((a, b) => a - b);
      return {
        name,
        types: rows.length,
        units: rows.reduce((sum, row) => sum + row.item.quantity, 0),
        nearest: days.length ? days[0] : null,
        lowCount: rows.filter((row) => row.isLowStock).length,
      };
    })
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
});

function nearestClass(days: number): string {
  if (days < 0) return 'tag--danger';
  if (days <= 7) return 'tag--warn';
  return 'tag--plain';
}

function openCategory(name: string): void {
  uni.navigateTo({ url: `/pages/category/index?name=${encodeURIComponent(name)}` });
}

/** 库存偏低的物品单独一页，点进去还能继续点物品看详情 */
function openLowStock(): void {
  uni.navigateTo({ url: '/pages/low-stock/index' });
}

onShow(async () => {
  pageVisible.value = true;
  try {
    await store.init();
    await persona.load();
    // App 端第一次进来时申请一次通知权限，没有权限排了也弹不出来
    await ensureReminderPermissionOnce();
    // 不在提醒当天、夜间、每周额度用完时，内部会自行跳过
    void runReminderCheck(store.items);
    // 库存有增减时，未来几天的本地通知跟着重排
    void scheduleLocalReminders(store.items);
  } catch (err) {
    console.error(err);
  }
});

onHide(() => {
  pageVisible.value = false;
});

</script>

<template>
  <view class="page page--flush">
    <view class="hero">
      <view class="hero__stage">
        <Pet3D :weight="store.weight" :active="pageVisible" />
      </view>
      <view class="hero__info">
        <view class="hero__name">{{ persona.name }}</view>
        <view class="hero__weight">
          {{ weightText }}<text class="hero__unit">体重</text>
          <text v-if="weightDelta" class="hero__delta">+{{ weightDelta.toFixed(1) }}</text>
        </view>
        <view class="hero__status">{{ petStatus }}</view>
        <view class="hero__meta">没填热量的物品不算进体重</view>
      </view>
    </view>

    <view class="content">
      <view class="section-title">
        <text>分类</text>
        <text class="muted">{{ categoryGroups.length }} 类 · {{ store.items.length }} 种</text>
      </view>

      <view class="search">
        <input
          v-model="keyword"
          class="search__input"
          placeholder="搜名称、种类或储存方式"
          confirm-type="search"
        />
        <text v-if="keyword" class="search__clear" @click="keyword = ''">清空</text>
      </view>

      <!-- 搜索时直接出物品，平时只出分类入口 -->
      <InventoryList v-if="searching" :rows="shownItems" tabbar-offset>
        <template #empty>
          <view class="empty">
            <view class="empty__title">没有搜到「{{ keyword.trim() }}」</view>
            <view class="empty__desc">换个关键词，或者清空搜索看全部分类</view>
          </view>
        </template>
      </InventoryList>

      <template v-else>
        <view v-if="!store.ready && store.loading" class="hint">正在读取本地数据…</view>
        <view v-else-if="!categoryGroups.length" class="empty">
          <view class="empty__title">这里还没有东西</view>
          <view class="empty__desc">
            去「管家」页点右下角 + 拍照入库，或先在「我的」里重置演示数据
          </view>
        </view>

        <view v-else class="cat-grid">
          <!-- 库存偏低单独一张，点进去是清单，再点物品看详情 -->
          <view class="cat-card cat-card--low" @click="openLowStock">
            <view class="cat-card__top">
              <text class="cat-card__icon">🛒</text>
              <text v-if="lowStockItems.length" class="cat-card__flag">该补了</text>
            </view>
            <view class="cat-card__name">库存偏低</view>
            <view class="cat-card__sub">
              {{ lowStockItems.length ? `${lowStockItems.length} 种低于阈值` : '都还够用' }}
            </view>
            <view class="cat-card__foot">查看列表 ›</view>
          </view>

          <view
            v-for="group in categoryGroups"
            :key="group.name"
            class="cat-card"
            @click="openCategory(group.name)"
          >
            <view class="cat-card__top">
              <text class="cat-card__icon">{{ categoryEmoji(group.name) }}</text>
              <text v-if="group.lowCount" class="cat-card__flag cat-card__flag--warn">
                {{ group.lowCount }} 种该补
              </text>
            </view>
            <view class="cat-card__name">{{ group.name }}</view>
            <view class="cat-card__sub">{{ group.types }} 种 · {{ group.units }} 件</view>
            <view class="cat-card__foot">
              <text v-if="group.nearest !== null" :class="['tag', nearestClass(group.nearest)]">
                {{ describeDays(group.nearest) }}
              </text>
              <text v-else class="cat-card__none">无保质期</text>
            </view>
          </view>
        </view>
      </template>
    </view>
  </view>
</template>

<style>
.page--flush {
  padding: 0 0 220rpx;
}

/* 首屏：熊占满，体重信息压在下方，滚动后才是统计卡片 */
.hero {
  position: relative;
  height: calc(100vh - var(--window-top, 0px) - var(--window-bottom, 0px));
  min-height: 980rpx;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background:
    radial-gradient(70% 46% at 50% 24%, rgba(255, 255, 255, 0.92) 0%, rgba(255, 255, 255, 0) 72%),
    radial-gradient(120% 70% at 50% 102%, #f2dfae 0%, rgba(242, 223, 174, 0) 62%),
    linear-gradient(180deg, #faf1dc 0%, #fdf6e6 64%);
}

.hero__stage {
  position: relative;
  flex: 1;
  min-height: 480rpx;
}

.hero__info {
  padding: 0 48rpx 52rpx;
}

.hero__name {
  margin-bottom: 12rpx;
  font-size: 26rpx;
  font-weight: 600;
  letter-spacing: 0.12em;
  color: #7a633f;
}

.hero__weight {
  display: flex;
  align-items: baseline;
  font-size: 92rpx;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.02em;
  color: #3a2b16;
}

.hero__delta {
  margin-left: 16rpx;
  font-size: 30rpx;
  font-weight: 600;
  color: #b8433a;
  animation: weight-pop 2.2s ease-out;
}

@keyframes weight-pop {
  0% {
    opacity: 0;
    transform: translateY(12rpx);
  }
  15% {
    opacity: 1;
    transform: translateY(0);
  }
  70% {
    opacity: 1;
    transform: translateY(-8rpx);
  }
  100% {
    opacity: 0;
    transform: translateY(-22rpx);
  }
}

.hero__unit {
  margin-left: 14rpx;
  font-size: 26rpx;
  font-weight: 500;
  color: #7a633f;
}

.hero__status {
  margin-top: 14rpx;
  font-size: 26rpx;
  color: #7a633f;
}

.hero__meta {
  margin-top: 8rpx;
  font-size: 22rpx;
  color: #9a8055;
}


/* 分类区做成一张压在首屏下沿的「纸」，和 3D 区分开 */
.content {
  position: relative;
  margin-top: -28rpx;
  padding: 40rpx 24rpx 24rpx;
  border-radius: 40rpx 40rpx 0 0;
  background: #fdf6e6;
  box-shadow: 0 -16rpx 40rpx rgba(122, 99, 63, 0.1);
}

.search {
  display: flex;
  align-items: center;
  background: #ffffff;
  border-radius: 999rpx;
  padding: 0 28rpx;
  margin-bottom: 20rpx;
}

.search__input {
  flex: 1;
  height: 76rpx;
  font-size: 26rpx;
}

.search__clear {
  margin-left: 16rpx;
  font-size: 24rpx;
  color: #826b47;
}

/* 分类卡片：两列，第一张是库存偏低 */
.cat-grid {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
}

.cat-card {
  width: calc(50% - 10rpx);
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-height: 220rpx;
  padding: 26rpx 26rpx 22rpx;
  margin-bottom: 20rpx;
  background: #ffffff;
  border-radius: 24rpx;
  box-shadow: 0 2rpx 12rpx rgba(96, 72, 30, 0.05);
}

.cat-card--low {
  background: linear-gradient(160deg, #fdf0d0 0%, #f9e3b4 100%);
  box-shadow: inset 0 0 0 1rpx rgba(193, 135, 30, 0.3);
}

.cat-card__top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  min-height: 48rpx;
}

.cat-card__icon {
  font-size: 40rpx;
  line-height: 1.2;
}

.cat-card__flag {
  padding: 4rpx 12rpx;
  font-size: 20rpx;
  color: #c25a50;
  background: rgba(194, 90, 80, 0.12);
  border-radius: 999rpx;
}

.cat-card__flag--warn {
  color: #8f5a08;
  background: rgba(193, 135, 30, 0.16);
}

.cat-card__name {
  margin-top: 16rpx;
  font-size: 32rpx;
  font-weight: 600;
  color: #3a2b16;
}

.cat-card__sub {
  margin-top: 8rpx;
  font-size: 23rpx;
  color: #826b47;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cat-card__foot {
  display: flex;
  align-items: center;
  margin-top: auto;
  padding-top: 18rpx;
  font-size: 22rpx;
  color: #9a8055;
}

.cat-card__none {
  font-size: 22rpx;
  color: #c2ae85;
}

</style>
