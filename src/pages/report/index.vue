<script setup lang="ts">
/**
 * 囤物月报：先给用户看懂，再给用户能带走的解释。
 *
 * - 页面以图表为主：使用日历、周节奏、品类占比、最常用条形；
 * - 建议在页面只留结论 + 依据标签，完整解释放进导出的图片；
 * - 导出只有图片：月报和年报都进模板页，选一套样式生成海报；
 * - 判断口径：频率优先，件数只做换算（PRD 第 7 节）。
 */
import { computed, ref } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import { useInventoryStore } from '@/stores/inventory';
import { loadReportData } from '@/db/repo';
import {
  buildMonthReport,
  currentMonth,
  shiftMonth,
  type DayCell,
  type DayOpen,
  type DayUsage,
  type MonthReport,
  type ReportItem,
} from '@/services/monthly-report';
import { displayCategory } from '@/constants/categories';
import { itemEmoji } from '@/utils/item-visual';

const store = useInventoryStore();
const month = ref(currentMonth());
const report = ref<MonthReport | null>(null);
const loading = ref(true);
/** 数据到位后再打开动画，避免首帧直接定死 */
const chartReady = ref(false);
/** 日历里点开的一天：这天用掉了哪些东西 */
const activeUsage = ref<{ day: number; rows: DayUsage[] } | null>(null);
/** 日历里点开「开封」标记：这一天开了哪些东西 */
const activeOpens = ref<{ day: number; rows: DayOpen[] } | null>(null);
/** 年月选择面板 */
const panelOpen = ref(false);
const panelYear = ref(Number(currentMonth().slice(0, 4)));
/** 有数据的最早年份，年份切换不早于它 */
const dataStartYear = ref(Number(currentMonth().slice(0, 4)));

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const CATEGORY_COLORS = ['#d9a334', '#a9b38b', '#c98f5a', '#7f9a94', '#d8c9aa'];
const TODAY_MONTH = currentMonth();
const TODAY_YEAR = Number(TODAY_MONTH.slice(0, 4));

const isCurrentMonth = computed(() => month.value === TODAY_MONTH);

async function load(): Promise<void> {
  loading.value = true;
  chartReady.value = false;
  activeUsage.value = null;
  activeOpens.value = null;
  uni.showTabBar({ animation: false });
  try {
    await store.init();
    const data = await loadReportData();
    const next = buildMonthReport(data, month.value);
    report.value = next;
    // 有数据的最早年份，年份切换不早于它
    const years = [...data.items.map((item) => item.created_at), ...data.consumptions.map((row) => row.created_at)]
      .filter((stamp) => typeof stamp === 'string' && stamp.length >= 4)
      .map((stamp) => Number(stamp.slice(0, 4)))
      .filter((year) => Number.isFinite(year) && year > 2000);
    // 至少留 5 年可翻；有更早的数据就跟着数据走
    dataStartYear.value = Math.min(...years, TODAY_YEAR - 5);
    setTimeout(() => {
      chartReady.value = true;
    }, 80);
  } catch (err) {
    console.error('[report] 生成月报失败', err);
    uni.showToast({ title: '月报算不出来，稍后再试', icon: 'none' });
  } finally {
    loading.value = false;
  }
}

/* ---------------- 年月选择面板 ---------------- */

function togglePanel(): void {
  panelOpen.value = !panelOpen.value;
  if (panelOpen.value) panelYear.value = Number(month.value.slice(0, 4));
}

function shiftPanelYear(amount: number): void {
  const next = panelYear.value + amount;
  if (next < dataStartYear.value || next > TODAY_YEAR) return;
  panelYear.value = next;
}

function pickMonth(monthNumber: number): void {
  const value = `${panelYear.value}-${String(monthNumber).padStart(2, '0')}`;
  if (value > TODAY_MONTH) return;
  panelOpen.value = false;
  month.value = value;
  void load();
}

function monthCellState(monthNumber: number): Record<string, boolean> {
  const value = `${panelYear.value}-${String(monthNumber).padStart(2, '0')}`;
  return {
    'month-panel__cell--selected': value === month.value,
    'month-panel__cell--current': value === TODAY_MONTH,
    'month-panel__cell--future': value > TODAY_MONTH,
  };
}

function goToday(): void {
  panelOpen.value = false;
  month.value = TODAY_MONTH;
  void load();
}

function goPrev(): void {
  panelOpen.value = false;
  month.value = shiftMonth(month.value, -1);
  void load();
}

function goNext(): void {
  if (isCurrentMonth.value) return;
  panelOpen.value = false;
  month.value = shiftMonth(month.value, 1);
  void load();
}

/* ---------------- 品类占比 ---------------- */

const categorySlices = computed(() => {
  const categories = report.value?.categories ?? [];
  const total = categories.reduce((sum, category) => sum + category.days, 0);
  if (!total) return [];
  // 百分比按最大余数法凑满 100，避免图例加起来是 99%
  const raw = categories.map((category) => (category.days / total) * 100);
  const shares = raw.map((value) => Math.floor(value));
  const rest = 100 - shares.reduce((sum, value) => sum + value, 0);
  raw
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder)
    .slice(0, rest)
    .forEach(({ index }) => {
      shares[index] += 1;
    });
  let cursor = 0;
  return categories.map((category, index) => {
    const start = cursor;
    cursor += raw[index];
    return {
      ...category,
      share: shares[index],
      color: CATEGORY_COLORS[index % CATEGORY_COLORS.length],
      start,
      end: cursor,
    };
  });
});

/* ---------------- 日历 / 列表 ---------------- */

function heatLevel(cell: DayCell): string {
  if (cell.future) return 'future';
  if (cell.units <= 0) return 'zero';
  if (cell.units === 1) return 'low';
  if (cell.units <= 3) return 'mid';
  return 'high';
}

function openUsage(day: number): void {
  const cell = report.value?.daily.find((row) => row.day === day);
  if (!cell?.rows.length) return;
  activeOpens.value = null;
  activeUsage.value = { day, rows: cell.rows };
  uni.hideTabBar({ animation: false });
}

function closeUsage(): void {
  activeUsage.value = null;
  uni.showTabBar({ animation: false });
}

function openUsageItem(itemId: string): void {
  closeUsage();
  openItem(itemId);
}

function openOpens(day: number): void {
  const cell = report.value?.daily.find((row) => row.day === day);
  if (!cell?.opens.length) return;
  activeUsage.value = null;
  activeOpens.value = { day, rows: cell.opens };
  uni.hideTabBar({ animation: false });
}

function closeOpens(): void {
  activeOpens.value = null;
  uni.showTabBar({ animation: false });
}

const usageDateLabel = computed(() => {
  const current = report.value;
  if (!current || !activeUsage.value) return '';
  const day = activeUsage.value.day;
  const weekday = WEEKDAYS[(current.firstWeekday + day - 1) % 7];
  const count = activeUsage.value.rows.length;
  return `${Number(current.month.slice(5))} 月 ${day} 日 · 周${weekday}${count > 1 ? ` · ${count} 种` : ''}`;
});

const openedDateLabel = computed(() => {
  const current = report.value;
  if (!current || !activeOpens.value) return '';
  const day = activeOpens.value.day;
  const weekday = WEEKDAYS[(current.firstWeekday + day - 1) % 7];
  return `${Number(current.month.slice(5))} 月 ${day} 日 · 周${weekday}`;
});

function openShelfText(row: DayOpen): string {
  const parts: string[] = [];
  if (row.paoMonths) parts.push(`开封后 ${row.paoMonths} 个月`);
  if (row.expiryDate) parts.push(`包装到期 ${row.expiryDate}`);
  return parts.length ? parts.join(' · ') : '未设置开封后保质期';
}

function openFromSheet(itemId: string): void {
  closeOpens();
  openItem(itemId);
}

function dayEmoji(row: { name: string; category: string }): string {
  return itemEmoji(row.name, row.category);
}

/* ---------------- 消耗节奏：按周柱状 ---------------- */

const weeks = computed(() => report.value?.weeks ?? []);

/** 参考线只看已经走完的整周；月初只有半周时退回所有已过的周 */
const weekAvg = computed(() => {
  const done = weeks.value.filter((week) => !week.future && !week.current);
  const source = done.length ? done : weeks.value.filter((week) => !week.future);
  if (!source.length) return 0;
  return source.reduce((sum, week) => sum + week.units, 0) / source.length;
});

const weekAvgPct = computed(() => {
  const max = Math.max(...weeks.value.map((week) => week.units), 1);
  return Math.min(96, (weekAvg.value / max) * 100);
});

/** 日均按已经过去的天数算（含今天），和导出的口径保持一致 */
const dayAvg = computed(() => {
  const current = report.value;
  if (!current) return 0;
  return current.consumedUnits / Math.max(current.observedDays, 1);
});

const peakWeek = computed(() => {
  const past = weeks.value
    .map((week, index) => ({ index: index + 1, units: week.units, future: week.future }))
    .filter((week) => !week.future);
  if (!past.length) return null;
  return past.reduce((best, week) => (week.units > best.units ? week : best));
});

const topItems = computed(() => report.value?.top.slice(0, 4) ?? []);

function topPercent(row: ReportItem): number {
  const max = topItems.value[0]?.useDays ?? 1;
  return Math.max(6, Math.round((row.useDays / max) * 100));
}

function emojiOf(row: ReportItem): string {
  return itemEmoji(row.item.name, displayCategory(row.item));
}

function freqText(row: ReportItem): string {
  if (row.freqPerWeek <= 0) return '近 30 天没用过';
  if (row.freqPerWeek >= 6.5) return '几乎每天在用';
  if (row.freqPerWeek >= 1) return `每周约用 ${Math.round(row.freqPerWeek)} 天`;
  return row.useDays > 0 ? `这个月用了 ${row.useDays} 天` : '这个月还没用过';
}

const comparison = computed(() => {
  const current = report.value;
  if (!current) return '';
  if (!current.previous) return '上月同期没有记录';
  const diff = current.consumedUnits - current.previous.consumedUnits;
  if (diff === 0) return '和上月同期持平';
  return diff > 0 ? `比上月同期多 ${diff} 件` : `比上月同期少 ${-diff} 件`;
});

const adviceIcon: Record<string, string> = {
  act: '⏰',
  buy: '🛒',
  hold: '💤',
};

function openItem(id: string): void {
  uni.navigateTo({ url: `/pages/item-detail/index?id=${id}` });
}

function openAdvice(url: string | undefined): void {
  if (!url) return;
  uni.navigateTo({
    url,
    fail: () => uni.showToast({ title: '这一页还没做好', icon: 'none' }),
  });
}

/* ---------------- 导出：打开模板页，生成图片 ---------------- */

/** 月报/年报都走同一个模板页，只是数据源和版式不同 */
function openPoster(kind: 'month' | 'year'): void {
  const current = report.value;
  if (!current) return;
  const query =
    kind === 'month'
      ? `kind=month&month=${current.month}`
      : `kind=year&year=${current.month.slice(0, 4)}`;
  uni.navigateTo({
    url: `/pages/report-poster/index?${query}`,
    fail: () => uni.showToast({ title: '这一页还没做好', icon: 'none' }),
  });
}

onShow(() => {
  void load();
});
</script>

<template>
  <view class="page">
    <view v-if="loading && !report" class="hint">正在算这个月的账…</view>

    <template v-else-if="report">
      <!-- 月份切换：点中间展开年月面板，切到哪个月就看哪个月 -->
      <view class="month">
        <text class="month__arrow" @click="goPrev">‹</text>
        <view class="month__center" @click="togglePanel">
          <view class="month__title">
            {{ report.label }}
            <text class="month__caret" :class="{ 'month__caret--open': panelOpen }">▾</text>
          </view>
          <view class="month__sub">{{ report.rangeLabel }}</view>
        </view>
        <text
          class="month__arrow"
          :class="{ 'month__arrow--disabled': isCurrentMonth }"
          @click="goNext"
        >
          ›
        </text>
      </view>
      <view v-if="!isCurrentMonth" class="month__today" @click="goToday">
        <text class="month__today-text">回到今天</text>
      </view>

      <!-- 年月选择面板 -->
      <view v-if="panelOpen" class="month-panel__mask" @click="panelOpen = false" />
      <view v-if="panelOpen" class="month-panel">
        <view class="month-panel__head">
          <text
            class="month-panel__arrow"
            :class="{ 'month-panel__arrow--disabled': panelYear <= dataStartYear }"
            @click="shiftPanelYear(-1)"
          >
            ‹
          </text>
          <text class="month-panel__year">{{ panelYear }} 年</text>
          <text
            class="month-panel__arrow"
            :class="{ 'month-panel__arrow--disabled': panelYear >= TODAY_YEAR }"
            @click="shiftPanelYear(1)"
          >
            ›
          </text>
        </view>
        <view class="month-panel__grid">
          <view
            v-for="m in 12"
            :key="m"
            class="month-panel__cell"
            :class="monthCellState(m)"
            @click="pickMonth(m)"
          >
            {{ m }} 月
          </view>
        </view>
      </view>

      <!-- 日历：有消耗的日子直接摆出当天用掉的物品 -->
      <view class="section-title">
        <text>日历</text>
      </view>
      <view class="calendar-pad">
        <view class="card calendar">
          <view class="calendar__perf" />
          <view class="calendar__head">
            <text v-for="weekday in WEEKDAYS" :key="weekday" class="calendar__weekday">
              {{ weekday }}
            </text>
          </view>
          <view class="calendar__grid">
            <view
              v-for="blank in report.firstWeekday"
              :key="'blank-' + blank"
              class="calendar__cell calendar__cell--blank"
            />
            <view
              v-for="cell in report.daily"
              :key="cell.day"
              class="calendar__cell"
              :class="[
                'heat--' + heatLevel(cell),
                {
                  'calendar__cell--today': cell.today,
                  'calendar__cell--future': cell.future,
                },
              ]"
            >
              <text class="calendar__day">{{ cell.day }}</text>
              <!-- 这天开封过东西：右下角一个小标记，和「用掉」分开显示 -->
              <view
                v-if="cell.opens.length"
                class="calendar__opens"
                @click.stop="openOpens(cell.day)"
              >
                <text class="calendar__open-icon">开</text>
                <text v-if="cell.opens.length > 1" class="calendar__open-count">
                  {{ cell.opens.length }}
                </text>
              </view>
              <!-- 有消耗的日子：日期下面直接摆出当天用过的东西；点一下看当天全部 -->
              <view v-if="cell.rows.length" class="calendar__items" @click.stop="openUsage(cell.day)">
                <text
                  v-for="row in cell.rows.slice(0, cell.rows.length > 3 ? 2 : 3)"
                  :key="row.itemId"
                  class="calendar__item"
                >{{ dayEmoji(row) }}</text>
                <text v-if="cell.rows.length > 3" class="calendar__more">+{{ cell.rows.length - 2 }}</text>
              </view>
              <view v-else-if="heatLevel(cell) === 'zero' && !cell.opens.length" class="calendar__dot" />
            </view>
          </view>

          <view class="calendar__legend">
            <view class="calendar__legend-group">
              <view class="calendar__legend-cell calendar__legend-cell--dot">
                <view class="calendar__legend-dot" />
              </view>
              <text class="calendar__legend-label">无记录</text>
            </view>
            <view class="calendar__legend-group">
              <text class="calendar__legend-open">开</text>
              <text class="calendar__legend-label">开封</text>
            </view>
            <view class="calendar__legend-group">
              <text class="calendar__legend-label">少</text>
              <view class="calendar__legend-cell heat--low" />
              <view class="calendar__legend-cell heat--mid" />
              <view class="calendar__legend-cell heat--high" />
              <text class="calendar__legend-label">多</text>
            </view>
          </view>
        </view>
      </view>

      <!-- 点日历里有消耗的日子：列出当天用掉的全部物品 -->
      <view v-if="activeUsage" class="day-sheet__mask" @click="closeUsage" />
      <view v-if="activeUsage" class="day-sheet usage-sheet">
        <view class="day-sheet__head">
          <view class="day-sheet__title">
            <view class="day-sheet__date">这天用掉</view>
            <view class="day-sheet__sum">{{ usageDateLabel }}</view>
          </view>
          <text class="day-sheet__close" @click="closeUsage">✕</text>
        </view>
        <view class="sheet-list">
          <view
            v-for="row in activeUsage.rows"
            :key="row.itemId"
            class="sheet-row"
            @click="openUsageItem(row.itemId)"
          >
            <text class="usage__icon">{{ dayEmoji(row) }}</text>
            <view class="sheet-row__main">
              <view class="sheet-row__name">{{ row.name }}</view>
              <view class="sheet-row__meta">{{ row.category }} · {{ row.units }} {{ row.unit }}</view>
            </view>
            <text class="sheet-row__arrow">›</text>
          </view>
        </view>
        <view class="usage__btn" @click="closeUsage">知道了</view>
      </view>

      <!-- 点日历里的「开」：列出这天开封的所有东西 -->
      <view v-if="activeOpens" class="day-sheet__mask" @click="closeOpens" />
      <view v-if="activeOpens" class="day-sheet opens-sheet">
        <view class="day-sheet__head">
          <view class="day-sheet__title">
            <view class="day-sheet__date">这天开封</view>
            <view class="day-sheet__sum">{{ openedDateLabel }}</view>
          </view>
          <text class="day-sheet__close" @click="closeOpens">✕</text>
        </view>
        <view class="sheet-list">
          <view
            v-for="row in activeOpens.rows"
            :key="row.itemId"
            class="sheet-row"
            @click="openFromSheet(row.itemId)"
          >
            <text class="usage__icon">{{ dayEmoji(row) }}</text>
            <view class="sheet-row__main">
              <view class="sheet-row__name">
                {{ row.name }}<text v-if="row.batchCount > 1"> ×{{ row.batchCount }}</text>
              </view>
              <view class="sheet-row__meta">{{ row.category }} · {{ openShelfText(row) }}</view>
            </view>
            <text class="sheet-row__arrow">›</text>
          </view>
        </view>
        <view class="usage__btn" @click="closeOpens">知道了</view>
      </view>

      <!-- 消耗节奏：一周一档的柱子，参考线是已走完整周的周均 -->
      <view class="section-title">
        <text>消耗节奏</text>
        <text class="muted">{{ comparison }}</text>
      </view>
      <view class="card weeks">
        <template v-if="report.consumedUnits > 0">
          <view class="weeks__plot">
            <view class="weeks__bars">
              <view v-if="weekAvg > 0" class="weeks__avg" :style="{ bottom: weekAvgPct + '%' }">
                <text class="weeks__avg-label">周均 {{ weekAvg.toFixed(1) }} 件</text>
              </view>
              <view v-for="(week, index) in weeks" :key="week.label" class="weeks__col">
                <view
                  class="weeks__bar"
                  :class="{
                    'weeks__bar--current': week.current,
                    'weeks__bar--future': week.future,
                    'weeks__bar--ready': chartReady,
                  }"
                  :style="{
                    height: (week.future ? 2 : week.height) + '%',
                    transitionDelay: chartReady ? index * 60 + 'ms' : '0ms',
                  }"
                >
                  <text v-if="!week.future && week.units > 0" class="weeks__value">
                    {{ week.units }}
                  </text>
                </view>
              </view>
            </view>
            <view class="weeks__labels">
              <text
                v-for="week in weeks"
                :key="week.label"
                class="weeks__label"
                :class="{ 'weeks__label--current': week.current }"
              >
                {{ week.label }}
              </text>
            </view>
          </view>
          <view class="weeks__foot">
            <text>日均 {{ dayAvg.toFixed(1) }} 件</text>
            <text v-if="peakWeek">最多 {{ peakWeek.units }} 件 · 第 {{ peakWeek.index }} 周</text>
          </view>
        </template>
        <view v-else class="weeks__empty">这个月还没有消耗记录，记几笔就能看到节奏。</view>
      </view>

      <!-- 品类占比 -->
      <template v-if="categorySlices.length">
        <view class="section-title">
          <text>品类分布</text>
          <text class="muted">按使用天数</text>
        </view>
        <view class="card cats">
          <view class="cats__bar" :class="{ 'cats__bar--ready': chartReady }">
            <view
              v-for="segment in categorySlices"
              :key="segment.name"
              class="cats__seg"
              :style="{ width: segment.end - segment.start + '%', background: segment.color }"
            />
          </view>
          <view class="cats__legend">
            <view v-for="segment in categorySlices" :key="segment.name" class="cats__item">
              <view class="cats__dot" :style="{ background: segment.color }" />
              <text class="cats__name">{{ segment.name }}</text>
              <text class="cats__share">{{ segment.share }}%</text>
            </view>
          </view>
        </view>
      </template>

      <!-- 最常用 -->
      <view class="section-title">
        <text>最常用</text>
        <text class="muted">按使用天数</text>
      </view>
      <view v-if="topItems.length" class="card tops">
        <view
          v-for="(row, index) in topItems"
          :key="row.item.id"
          class="top"
          @click="openItem(row.item.id)"
        >
          <text class="top__icon">{{ emojiOf(row) }}</text>
          <view class="top__main">
            <view class="top__line">
              <text class="top__name">{{ row.item.name }}</text>
              <text class="top__count">{{ row.consumed }} {{ row.item.unit }}</text>
            </view>
            <view class="top__track">
              <view
                class="top__fill"
                :style="{
                  width: (chartReady ? topPercent(row) : 0) + '%',
                  transitionDelay: index * 70 + 'ms',
                }"
              />
            </view>
            <view class="top__sub">{{ row.useDays }} 天用过 · {{ freqText(row) }}</view>
          </view>
        </view>
      </view>
      <view v-else class="card empty-card">这个月还没有消耗记录，点一下「用掉一个」就会出现在这里。</view>

      <!-- 60 天没动过 -->
      <template v-if="report.idle.length">
        <view class="section-title">
          <text>一直没动</text>
          <text class="muted">60 天以上</text>
        </view>
        <view class="card idle">
          <view v-for="row in report.idle" :key="row.item.id" class="idle__row" @click="openItem(row.item.id)">
            <text class="idle__icon">💤</text>
            <view class="idle__main">
              <view class="idle__name">{{ row.item.name }}</view>
              <view class="idle__sub">
                {{
                  row.lastUseDaysAgo === null
                    ? '入库后一直没用过'
                    : `上次用是 ${row.lastUseDaysAgo} 天前`
                }}
              </view>
            </view>
            <text class="idle__stock">{{ row.item.quantity }} {{ row.item.unit }}</text>
          </view>
        </view>
      </template>

      <!-- 小囤说：只留结论和依据标签 -->
      <template v-if="report.advices.length">
        <view class="section-title">
          <text>小囤说</text>
        </view>
        <view
          v-for="advice in report.advices"
          :key="advice.id"
          class="advice"
          :class="'advice--' + advice.kind"
        >
          <view class="advice__icon">{{ adviceIcon[advice.kind] }}</view>
          <view class="advice__main">
            <view class="advice__title">{{ advice.title }}</view>
            <view class="advice__chips">
              <text v-for="chip in advice.basis" :key="chip" class="advice__chip">{{ chip }}</text>
            </view>
          </view>
          <view
            v-if="advice.action"
            class="advice__btn"
            @click="openAdvice(advice.action.url)"
          >
            {{ advice.action.label }}
          </view>
        </view>
      </template>

      <!-- 导出：月报和年报都生成图片，进去选模板 -->
      <view class="section-title">
        <text>导出报告</text>
        <text class="muted">选模板存图片</text>
      </view>
      <view class="export">
        <view class="export__actions">
          <view
            class="export__btn export__btn--month"
            hover-class="export__btn--tap"
            @click="openPoster('month')"
          >
            <view class="export__btn-top">
              <view class="export__badge">月</view>
              <text class="export__go">›</text>
            </view>
            <view class="export__btn-title">本期月报图片</view>
            <view class="export__btn-sub">暖阳 / 清简 / 夜巡</view>
          </view>
          <view class="export__btn" hover-class="export__btn--tap" @click="openPoster('year')">
            <view class="export__btn-top">
              <view class="export__badge export__badge--quiet">年</view>
              <text class="export__go">›</text>
            </view>
            <view class="export__btn-title">年度报告图片</view>
            <view class="export__btn-sub">总览 / 逐月 / 最常用</view>
          </view>
        </view>
      </view>
    </template>

    <view v-else class="empty">
      <view class="empty__title">这个月还没有可统计的数据</view>
      <view class="empty__desc">先在库存里记几件东西，用几天再回来看</view>
    </view>
  </view>
</template>

<style scoped>
/* 月份切换 */
.month {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8rpx 8rpx 24rpx;
}

.month__center {
  flex: 1;
  min-width: 0;
  text-align: center;
}

.month__title {
  font-size: 38rpx;
  font-weight: 600;
  color: #3a2b16;
}

.month__caret {
  display: inline-block;
  margin-left: 8rpx;
  font-size: 22rpx;
  color: #b8a582;
  transition: transform 0.2s ease;
}

.month__caret--open {
  transform: rotate(180deg);
}

.month__today {
  position: relative;
  z-index: 3;
  margin: -14rpx 0 18rpx;
  text-align: center;
}

.month__today-text {
  display: inline-block;
  padding: 8rpx 24rpx;
  border-radius: 999rpx;
  font-size: 22rpx;
  color: #9a6514;
  background: rgba(154, 101, 20, 0.1);
}

/* 年月选择面板 */
.month-panel__mask {
  position: fixed;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 1;
  background: rgba(58, 43, 22, 0.06);
}

.month-panel {
  position: relative;
  z-index: 2;
  margin: -6rpx 6rpx 18rpx;
  padding: 18rpx 22rpx 22rpx;
  background: #ffffff;
  border-radius: 24rpx;
  box-shadow: 0 18rpx 50rpx rgba(122, 86, 20, 0.14);
  animation: panel-in 0.18s ease-out;
}

@keyframes panel-in {
  from {
    opacity: 0;
    transform: translateY(-10rpx);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.month-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2rpx 4rpx 14rpx;
}

.month-panel__year {
  font-size: 30rpx;
  font-weight: 600;
  color: #3a2b16;
}

.month-panel__arrow {
  width: 64rpx;
  height: 64rpx;
  line-height: 60rpx;
  text-align: center;
  font-size: 38rpx;
  color: #9a6514;
  border-radius: 50%;
  background: rgba(154, 101, 20, 0.08);
}

.month-panel__arrow--disabled {
  color: #d8c9aa;
  background: transparent;
}

.month-panel__grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10rpx;
}

.month-panel__cell {
  height: 72rpx;
  line-height: 72rpx;
  text-align: center;
  font-size: 24rpx;
  color: #826b47;
  background: #faf4e6;
  border-radius: 14rpx;
  transition: background 0.15s ease, color 0.15s ease;
}

.month-panel__cell--current:not(.month-panel__cell--selected) {
  box-shadow: inset 0 0 0 3rpx #9a6514;
}

.month-panel__cell--selected {
  background: #d9a334;
  color: #ffffff;
  font-weight: 600;
}

.month-panel__cell--future {
  color: #d8c9aa;
  background: transparent;
  pointer-events: none;
}

.month__sub {
  margin-top: 6rpx;
  font-size: 22rpx;
  color: #9a8055;
}

.month__arrow {
  width: 72rpx;
  height: 72rpx;
  line-height: 68rpx;
  text-align: center;
  font-size: 44rpx;
  color: #9a6514;
  border-radius: 50%;
  background: rgba(154, 101, 20, 0.08);
}

.month__arrow--disabled {
  color: #d8c9aa;
  background: transparent;
}

/* 撕页日历：底下垫着两张用过的旧页，顶边是一排撕口 */
.calendar-pad {
  position: relative;
  padding: 4rpx 6rpx 8rpx;
}

.calendar-pad::before,
.calendar-pad::after {
  content: '';
  position: absolute;
  left: 16rpx;
  right: 16rpx;
  top: 12rpx;
  bottom: 4rpx;
  border-radius: 22rpx;
  box-shadow: 0 2rpx 8rpx rgba(96, 72, 30, 0.07);
}

.calendar-pad::before {
  top: 16rpx;
  bottom: -8rpx;
  background: #f2e4c9;
  transform: rotate(-1.6deg);
}

.calendar-pad::after {
  top: 10rpx;
  bottom: -3rpx;
  background: #f8eed9;
  transform: rotate(1.1deg);
}

.calendar {
  position: relative;
  z-index: 2;
  padding: 28rpx 20rpx 18rpx;
  background-color: #fffdf8;
  background-image: linear-gradient(180deg, #fffefa, #fff8ec);
  border-radius: 22rpx;
  overflow: hidden;
  box-shadow: 0 6rpx 20rpx rgba(96, 72, 30, 0.1),
    inset 0 0 0 1rpx rgba(154, 101, 20, 0.05);
}

/* 顶边撕口：一排半圆缺口，露出底下那页的纸色 */
.calendar::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: -1rpx;
  height: 14rpx;
  background: radial-gradient(circle 7rpx at 50% 0, #f2e4c9 0 6.6rpx, transparent 7rpx) 0 0 /
    30rpx 14rpx repeat-x;
  pointer-events: none;
}

/* 虚线撕痕 */
.calendar__perf {
  margin: 0 6rpx 14rpx;
  border-top: 2rpx dashed rgba(154, 101, 20, 0.26);
}

.calendar__head {
  display: flex;
  margin-bottom: 8rpx;
}

.calendar__weekday {
  flex: 1;
  text-align: center;
  font-size: 20rpx;
  color: #b8a582;
}

/* 老日历的规矩：周日那一列是红的 */
.calendar__weekday:last-child {
  color: #b4533a;
}

.calendar__grid
  > .calendar__cell:nth-child(7n):not(.heat--low):not(.heat--mid):not(.heat--high):not(
    .heat--future
  )
  .calendar__day {
  color: #b4533a;
}

.calendar__grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 8rpx;
}

.calendar__cell {
  height: 88rpx;
  border-radius: 14rpx;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  padding-top: 8rpx;
  position: relative;
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}

.calendar__cell--blank {
  background: transparent;
}

.calendar__cell--future {
  pointer-events: none;
}

.calendar__day {
  font-size: 22rpx;
  line-height: 1;
  color: rgba(58, 43, 22, 0.62);
}

.calendar__cell--today {
  box-shadow: inset 0 0 0 3rpx rgba(154, 101, 20, 0.45);
}

/* 日期下面当天用掉的东西，直接摆图标；太多了只摆前两个 */
.calendar__items {
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  margin-top: 6rpx;
}

.calendar__item {
  flex-shrink: 0;
  font-size: 20rpx;
  line-height: 1;
  padding: 3rpx 0;
}

.calendar__more {
  margin-left: 1rpx;
  font-size: 15rpx;
  line-height: 1;
  color: rgba(58, 43, 22, 0.5);
}

/* 开封标记：放在日期格右下角，和当天的消耗图标分开 */
.calendar__opens {
  position: absolute;
  right: 4rpx;
  bottom: 4rpx;
  display: flex;
  align-items: center;
  padding: 2rpx 4rpx;
  border-radius: 7rpx;
  background: #eef3e6;
}

.calendar__open-icon {
  font-size: 15rpx;
  line-height: 1;
  color: #5f7047;
}

.calendar__open-count {
  margin-left: 2rpx;
  font-size: 14rpx;
  line-height: 1;
  color: #5f7047;
}

/* 无记录：不铺底色，只在日期下方点一个小点 */
.calendar__dot {
  position: absolute;
  left: 50%;
  bottom: 9rpx;
  width: 6rpx;
  height: 6rpx;
  margin-left: -3rpx;
  border-radius: 50%;
  background: #dccbab;
}

.heat--zero {
  background: transparent;
}

.heat--low {
  background: #f7dfa8;
}

.heat--mid {
  background: #ecc264;
}

.heat--high {
  background: #d9a334;
}

.heat--high .calendar__day {
  color: #ffffff;
}

.heat--future {
  background: transparent;
}

.heat--future .calendar__day {
  color: #d8c9aa;
}

.calendar__legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 14rpx;
  padding: 0 2rpx;
}

.calendar__legend-group {
  display: flex;
  align-items: center;
}

.calendar__legend-label {
  margin: 0 8rpx;
  font-size: 20rpx;
  color: #b8a582;
}

.calendar__legend-open {
  padding: 2rpx 5rpx;
  border-radius: 6rpx;
  background: #eef3e6;
  font-size: 16rpx;
  line-height: 1;
  color: #5f7047;
}

.calendar__legend-cell {
  width: 22rpx;
  height: 22rpx;
  margin: 0 3rpx;
  border-radius: 6rpx;
  display: flex;
  align-items: center;
  justify-content: center;
}

.calendar__legend-cell--dot {
  background: transparent;
}

.calendar__legend-dot {
  width: 6rpx;
  height: 6rpx;
  border-radius: 50%;
  background: #dccbab;
}

/* 当天消耗弹窗 */
.day-sheet__mask {
  position: fixed;
  left: 0;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 20;
  background: rgba(58, 43, 22, 0.32);
  animation: sheet-fade 0.16s ease-out;
}

.day-sheet {
  position: fixed;
  left: 50%;
  top: 50%;
  z-index: 21;
  width: 82%;
  max-width: 420px;
  max-height: 72vh;
  box-sizing: border-box;
  padding: 26rpx 30rpx 24rpx;
  background: #ffffff;
  border-radius: 28rpx;
  box-shadow: 0 24rpx 70rpx rgba(58, 43, 22, 0.22);
  transform: translate(-50%, -50%);
  animation: modal-pop 0.18s ease-out;
}

.day-sheet__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}

.day-sheet__date {
  font-size: 30rpx;
  font-weight: 600;
  color: #3a2b16;
}

.day-sheet__sum {
  margin-top: 4rpx;
  font-size: 22rpx;
  color: #9a6514;
}

.day-sheet__close {
  padding: 4rpx 0 4rpx 24rpx;
  font-size: 30rpx;
  line-height: 1;
  color: #b8a582;
}

.usage__icon {
  width: 76rpx;
  height: 76rpx;
  border-radius: 18rpx;
  background: #fdf6e6;
  font-size: 40rpx;
  line-height: 76rpx;
  text-align: center;
  flex-shrink: 0;
}

.usage__btn {
  margin-top: 18rpx;
  padding: 18rpx 0;
  border-radius: 16rpx;
  background: #fdf1d6;
  color: #9a6514;
  font-size: 25rpx;
  text-align: center;
}

/* 日历弹窗：一天可能用掉/开封好几样，用列表展示 */
.sheet-list {
  margin-top: 14rpx;
  max-height: 52vh;
  overflow-y: auto;
}

.sheet-row {
  display: flex;
  align-items: center;
  padding: 12rpx 0;
  border-bottom: 1rpx solid #f3ead8;
}

.sheet-row:last-child {
  border-bottom: none;
}

.sheet-row .usage__icon {
  width: 64rpx;
  height: 64rpx;
  border-radius: 16rpx;
  font-size: 34rpx;
  line-height: 64rpx;
}

.sheet-row__main {
  flex: 1;
  min-width: 0;
  margin-left: 18rpx;
}

.sheet-row__name {
  font-size: 25rpx;
  font-weight: 600;
  color: #3a2b16;
}

.sheet-row__meta {
  margin-top: 4rpx;
  font-size: 21rpx;
  color: #9a8055;
}

.sheet-row__arrow {
  padding-left: 12rpx;
  font-size: 30rpx;
  color: #c8b693;
}


@keyframes modal-pop {
  from {
    opacity: 0;
    transform: translate(-50%, -46%) scale(0.96);
  }
  to {
    opacity: 1;
    transform: translate(-50%, -50%) scale(1);
  }
}

@keyframes sheet-fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

/* 消耗节奏：按周柱状 */
.weeks {
  padding: 30rpx 26rpx 18rpx;
}

.weeks__plot {
  padding-top: 26rpx;
}

.weeks__bars {
  position: relative;
  display: flex;
  align-items: flex-end;
  height: 240rpx;
}

.weeks__col {
  flex: 1;
  height: 100%;
  display: flex;
  align-items: flex-end;
  justify-content: center;
}

.weeks__bar {
  position: relative;
  width: 58%;
  border-radius: 12rpx 12rpx 6rpx 6rpx;
  background: linear-gradient(180deg, #f3d792, #e8b95a);
  transform: scaleY(0);
  transform-origin: bottom;
  transition: transform 0.5s cubic-bezier(0.2, 0.7, 0.3, 1.1);
}

.weeks__bar--ready {
  transform: scaleY(1);
}

.weeks__bar--current {
  background: linear-gradient(180deg, #d9a334, #c98d1d);
}

/* 还没到的周：一根竖虚线占位，不假装有数据 */
.weeks__bar--future {
  width: 0;
  height: 100% !important;
  background: transparent;
  border: none;
  border-left: 2rpx dashed #e2d3b4;
  border-radius: 0;
  transform: scaleY(1);
}

.weeks__value {
  position: absolute;
  bottom: 100%;
  left: 50%;
  margin: 0 0 6rpx -60rpx;
  width: 120rpx;
  text-align: center;
  font-size: 20rpx;
  line-height: 1;
  color: #9a6514;
}

.weeks__avg {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 2;
  border-top: 2rpx dashed #c9a45e;
  opacity: 0.7;
}

.weeks__avg-label {
  position: absolute;
  right: 0;
  top: -26rpx;
  padding: 0 6rpx;
  font-size: 18rpx;
  line-height: 1;
  color: #9a6514;
  background: rgba(255, 253, 248, 0.9);
}

.weeks__labels {
  display: flex;
  margin-top: 12rpx;
}

.weeks__label {
  flex: 1;
  text-align: center;
  font-size: 19rpx;
  color: #b8a582;
}

.weeks__label--current {
  color: #9a6514;
  font-weight: 600;
}

.weeks__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10rpx;
  font-size: 21rpx;
  color: #9a8055;
}

.weeks__empty {
  padding: 40rpx 0;
  text-align: center;
  font-size: 23rpx;
  color: #9a8055;
}

/* 品类占比：一条堆叠条 + 两列图例 */
.cats {
  padding: 30rpx 26rpx 26rpx;
}

.cats__bar {
  display: flex;
  height: 38rpx;
  border-radius: 19rpx;
  overflow: hidden;
  transform: scaleX(0);
  transform-origin: left;
  transition: transform 0.55s cubic-bezier(0.2, 0.7, 0.3, 1);
  box-shadow: inset 0 0 0 1rpx rgba(96, 72, 30, 0.06);
}

.cats__bar--ready {
  transform: scaleX(1);
}

.cats__seg {
  height: 100%;
  flex-shrink: 0;
  box-sizing: border-box;
}

.cats__seg + .cats__seg {
  border-left: 3rpx solid #fffdf8;
}

.cats__legend {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16rpx 20rpx;
  margin-top: 24rpx;
}

.cats__item {
  display: flex;
  align-items: center;
  min-width: 0;
}

.cats__dot {
  width: 14rpx;
  height: 14rpx;
  border-radius: 4rpx;
  margin-right: 10rpx;
  flex-shrink: 0;
}

.cats__name {
  flex: 1;
  font-size: 23rpx;
  color: #3a2b16;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cats__share {
  flex-shrink: 0;
  font-size: 22rpx;
  color: #9a6514;
  font-weight: 500;
}

/* 最常用 */
.tops {
  padding: 8rpx 26rpx;
}

.top {
  display: flex;
  align-items: center;
  padding: 20rpx 0;
  border-bottom: 1rpx solid #f6eedc;
}

.top:last-child {
  border-bottom: none;
}

.top__icon {
  width: 64rpx;
  font-size: 38rpx;
  line-height: 1;
  text-align: center;
}

.top__main {
  flex: 1;
  min-width: 0;
  margin-left: 12rpx;
}

.top__line {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.top__name {
  font-size: 27rpx;
  font-weight: 500;
  color: #3a2b16;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-right: 12rpx;
}

.top__count {
  font-size: 23rpx;
  color: #9a6514;
  flex-shrink: 0;
}

.top__track {
  height: 10rpx;
  margin-top: 12rpx;
  background: #f5ead2;
  border-radius: 999rpx;
  overflow: hidden;
}

.top__fill {
  height: 100%;
  border-radius: 999rpx;
  background: linear-gradient(90deg, #ecc264 0%, #d9a334 100%);
  transition: width 0.55s cubic-bezier(0.22, 0.61, 0.36, 1);
}

.top__sub {
  margin-top: 8rpx;
  font-size: 21rpx;
  color: #9a8055;
}

.empty-card {
  font-size: 24rpx;
  line-height: 1.7;
  color: #9a8055;
}

/* 闲置 */
.idle {
  padding: 6rpx 26rpx;
}

.idle__row {
  display: flex;
  align-items: center;
  padding: 22rpx 0;
  border-bottom: 1rpx solid #f6eedc;
}

.idle__row:last-child {
  border-bottom: none;
}

.idle__icon {
  width: 56rpx;
  font-size: 32rpx;
  text-align: center;
}

.idle__main {
  flex: 1;
  min-width: 0;
  margin-left: 10rpx;
}

.idle__name {
  font-size: 27rpx;
  color: #3a2b16;
}

.idle__sub {
  margin-top: 5rpx;
  font-size: 21rpx;
  color: #9a8055;
}

.idle__stock {
  font-size: 23rpx;
  color: #9a6514;
}

/* 小囤说 */
.advice {
  display: flex;
  align-items: center;
  margin-bottom: 16rpx;
  padding: 22rpx 24rpx;
  background: #ffffff;
  border-radius: 22rpx;
  border-left: 8rpx solid #d8c9aa;
  box-shadow: 0 2rpx 12rpx rgba(96, 72, 30, 0.05);
}

.advice--act {
  border-left-color: #c25a50;
}

.advice--buy {
  border-left-color: #d9a334;
}

.advice--hold {
  border-left-color: #a9b38b;
}

.advice__icon {
  width: 56rpx;
  font-size: 34rpx;
  text-align: center;
  flex-shrink: 0;
}

.advice__main {
  flex: 1;
  min-width: 0;
  margin-left: 10rpx;
}

.advice__title {
  font-size: 27rpx;
  font-weight: 600;
  color: #3a2b16;
}

.advice__chips {
  display: flex;
  flex-wrap: wrap;
  margin-top: 10rpx;
}

.advice__chip {
  margin: 0 10rpx 6rpx 0;
  padding: 4rpx 14rpx;
  font-size: 20rpx;
  color: #826b47;
  background: #f8f1e2;
  border-radius: 999rpx;
}

.advice__btn {
  flex-shrink: 0;
  margin-left: 12rpx;
  padding: 12rpx 20rpx;
  font-size: 22rpx;
  color: #9a6514;
  background: #fdf4e4;
  border-radius: 999rpx;
}

/* 导出 */
.export {
  padding: 22rpx 22rpx 20rpx;
  background: #fffdf8;
  border: 1rpx solid #f0e3c8;
  border-radius: 24rpx;
  box-shadow: 0 2rpx 12rpx rgba(96, 72, 30, 0.05);
}

.export__actions {
  display: flex;
  gap: 16rpx;
}

.export__btn {
  flex: 1;
  min-width: 0;
  padding: 22rpx 20rpx 20rpx;
  background: #ffffff;
  border: 1rpx solid #efe2c6;
  border-radius: 20rpx;
  cursor: pointer;
  transition:
    transform 0.15s ease,
    background 0.15s ease;
}

.export__btn--month {
  background: linear-gradient(160deg, #fdf6e8 0%, #f9ecd2 100%);
  border-color: #ecd7ab;
}

.export__btn--tap {
  transform: scale(0.98);
  background: #f8f1e2;
}

.export__btn-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
}

.export__go {
  margin-top: -6rpx;
  font-size: 30rpx;
  line-height: 1;
  color: #b8a582;
}

.export__badge {
  width: 52rpx;
  height: 52rpx;
  border-radius: 16rpx;
  font-size: 26rpx;
  font-weight: 600;
  line-height: 52rpx;
  text-align: center;
  color: #fff8e8;
  background: #9a6514;
  box-shadow: 0 4rpx 10rpx rgba(154, 101, 20, 0.22);
}

.export__badge--quiet {
  color: #82622c;
  background: #efe3c9;
  box-shadow: none;
}

.export__btn-title {
  margin-top: 18rpx;
  font-size: 27rpx;
  font-weight: 600;
  color: #3a2b16;
}

.export__btn-sub {
  margin-top: 6rpx;
  font-size: 20rpx;
  line-height: 1.5;
  color: #9a8055;
}
</style>
