<script setup lang="ts">
/**
 * 报告图片：把月报/年报里的关键数字填进固定模板，导出成一张图。
 *
 * 月报版：标题、月份、统计范围、导出时间、下月临期、下月补货、下月建议。
 * 年报版：全年总览、逐月节奏、最常用、品类分布。
 * 全部在本机用 canvas 画，不上传；App 存相册，H5 直接下载。
 *
 * 画布按 750 宽的稿子画，月报 750 × 1000，年报 750 × 1500；
 * 导出时 destWidth/destHeight 放大一倍（约 3MP / 4.5MP，JPEG）。
 */
import { computed, getCurrentInstance, nextTick, ref } from 'vue';
import { onLoad, onReady } from '@dcloudio/uni-app';
import { useInventoryStore } from '@/stores/inventory';
import { loadReportData } from '@/db/repo';
import {
  buildMonthReport,
  currentMonth,
  type AdviceKind,
  type MonthReport,
} from '@/services/monthly-report';
import { buildYearReport, type YearReport } from '@/services/yearly-report';

type PosterKind = 'month' | 'year';

type TemplateId = 'warm' | 'minimal' | 'night';

interface PosterTheme {
  id: TemplateId;
  name: string;
  desc: string;
  swatch: string;
  bg1: string;
  bg2: string;
  card: string;
  text: string;
  sub: string;
  accent: string;
  line: string;
  chipBg: string;
  chipText: string;
  bar: string;
  style: 'filled' | 'outline' | 'dark';
}

interface PosterAdvice {
  kind: AdviceKind;
  title: string;
}

interface PosterData {
  title: string;
  monthLabel: string;
  range: string;
  exportedAt: string;
  expiringItems: number;
  expiringUnits: number;
  restockItems: number;
  advices: PosterAdvice[];
  historical: boolean;
}

interface YearPosterData {
  title: string;
  yearLabel: string;
  range: string;
  exportedAt: string;
  consumedUnits: number;
  boughtUnits: number;
  activeDays: number;
  observedDays: number;
  newItems: number;
  busiestMonth: number | null;
  busiestUnits: number;
  previousText: string;
  months: { month: number; units: number }[];
  top: { name: string; useDays: number; consumed: number; unit: string }[];
  categories: { name: string; share: number; days: number }[];
}

const DESIGN_WIDTH = 750;
const MONTH_HEIGHT = 1000;
const YEAR_HEIGHT = 1500;
const EXPORT_WIDTH = 1500;

/** 品类条的颜色：三套模板下都能看清 */
const CATEGORY_COLORS = ['#d9a334', '#a9b38b', '#c98f5a', '#7f9a94', '#b8a582'];

const THEMES: Record<TemplateId, PosterTheme> = {
  warm: {
    id: 'warm',
    name: '暖阳',
    desc: '奶油底 · 日常',
    swatch: 'linear-gradient(135deg, #fff9eb 0%, #f2c96a 100%)',
    bg1: '#fff9eb',
    bg2: '#f5e8cd',
    card: '#fffdf7',
    text: '#3a2b16',
    sub: '#7a633f',
    accent: '#9a6514',
    line: '#eadcbe',
    chipBg: '#fdf2dc',
    chipText: '#9a6514',
    bar: '#e8c987',
    style: 'filled',
  },
  minimal: {
    id: 'minimal',
    name: '清简',
    desc: '白绿 · 干净',
    swatch: 'linear-gradient(135deg, #ffffff 0%, #cfe0d5 100%)',
    bg1: '#f7faf7',
    bg2: '#eaf2ec',
    card: '#ffffff',
    text: '#1f2a24',
    sub: '#68786d',
    accent: '#2f6b4f',
    line: '#dce7e0',
    chipBg: '#edf5f0',
    chipText: '#2f6b4f',
    bar: '#a9c8b6',
    style: 'outline',
  },
  night: {
    id: 'night',
    name: '夜巡',
    desc: '深色 · 夜里看',
    swatch: 'linear-gradient(135deg, #1c1710 0%, #f2c96a 100%)',
    bg1: '#1c1710',
    bg2: '#2a2115',
    card: '#2b2418',
    text: '#fdf6e6',
    sub: '#c9b692',
    accent: '#f2c96a',
    line: '#4a3c25',
    chipBg: '#3a2f1d',
    chipText: '#f2c96a',
    bar: '#5a4726',
    style: 'dark',
  },
};

const TEMPLATES: PosterTheme[] = [THEMES.warm, THEMES.minimal, THEMES.night];

const KIND_LABEL: Record<AdviceKind, string> = {
  act: '临期',
  buy: '补货',
  hold: '缓买',
};

const store = useInventoryStore();
const instance = getCurrentInstance();
const kind = ref<PosterKind>('month');
const month = ref(currentMonth());
const year = ref(Number(currentMonth().slice(0, 4)));
const monthReport = ref<MonthReport | null>(null);
const yearReport = ref<YearReport | null>(null);
const loading = ref(true);
const error = ref('');
const templateId = ref<TemplateId>('warm');
const previewWidth = ref(343);
/** 画布生成出来的图片：预览和保存都用这一份，所见即所得 */
const previewUrl = ref('');
const saving = ref(false);
/** 导出时间在进页面时定住，切换模板重画不会变 */
const exportedAt = ref(formatExportTime(new Date()));
/** 画布按顺序重画，快速切模板时不会把上一张的指令混进来 */
let drawQueue: Promise<void> = Promise.resolve();

const designHeight = computed(() => (kind.value === 'year' ? YEAR_HEIGHT : MONTH_HEIGHT));

const monthPosterData = computed<PosterData | null>(() => {
  const current = monthReport.value;
  if (!current) return null;
  const source = current.nextMonth.items.length ? current.nextMonth.items : current.advices;
  return {
    title: '囤物月报',
    monthLabel: current.label,
    range: current.rangeLabel,
    exportedAt: exportedAt.value,
    expiringItems: current.nextMonth.expiringItems,
    expiringUnits: current.nextMonth.expiringUnits,
    restockItems: current.nextMonth.restockItems,
    advices: source.slice(0, 3).map((advice) => ({ kind: advice.kind, title: advice.title })),
    historical: !current.isCurrent,
  };
});

const yearPosterData = computed<YearPosterData | null>(() => {
  const current = yearReport.value;
  if (!current) return null;
  const diff = current.previous ? current.consumedUnits - current.previous.consumedUnits : 0;
  return {
    title: '囤物年报',
    yearLabel: current.label,
    range: current.rangeLabel,
    exportedAt: exportedAt.value,
    consumedUnits: current.consumedUnits,
    boughtUnits: current.boughtUnits,
    activeDays: current.activeDays,
    observedDays: current.observedDays,
    newItems: current.newItems,
    busiestMonth: current.busiestMonth?.month ?? null,
    busiestUnits: current.busiestMonth?.units ?? 0,
    previousText: current.previous
      ? diff === 0
        ? '和去年持平'
        : diff > 0
          ? `比去年多 ${diff} 件`
          : `比去年少 ${-diff} 件`
      : '去年还没有记录',
    months: Array.from({ length: 12 }, (_, index) => {
      const row = current.months.find((monthRow) => monthRow.month === index + 1);
      return { month: index + 1, units: row?.units ?? 0 };
    }),
    top: current.top.slice(0, 3).map((row) => ({
      name: row.item.name,
      useDays: row.useDays,
      consumed: row.consumed,
      unit: row.item.unit,
    })),
    categories: current.categories.map((row) => ({
      name: row.name,
      share: row.share,
      days: row.days,
    })),
  };
});

const posterLabel = computed(() => {
  if (kind.value === 'year') return `${year.value} 年`;
  return monthReport.value?.label ?? month.value;
});

const previewStyle = computed(
  () =>
    `width: ${previewWidth.value}px; height: ${(previewWidth.value * designHeight.value) / DESIGN_WIDTH}px;`,
);

const canvasStyle = computed(
  () => `width: ${DESIGN_WIDTH}px; height: ${designHeight.value}px;`,
);

onLoad((query) => {
  kind.value = query?.kind === 'year' ? 'year' : 'month';
  const monthValue = typeof query?.month === 'string' ? query.month : '';
  if (/^\d{4}-\d{2}$/.test(monthValue)) month.value = monthValue;
  const yearValue = typeof query?.year === 'string' ? query.year : '';
  if (/^\d{4}$/.test(yearValue)) year.value = Number(yearValue);
});

onReady(() => {
  void load();
});

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    await store.init();
    const data = await loadReportData();
    if (kind.value === 'year') {
      yearReport.value = buildYearReport(data, year.value);
    } else {
      monthReport.value = buildMonthReport(data, month.value);
    }
    previewWidth.value = Math.min(uni.getSystemInfoSync().windowWidth - 32, 375);
    // 先让 canvas 进 DOM，再画
    loading.value = false;
    await nextTick();
    await new Promise<void>((resolve) => setTimeout(resolve, 60));
    await scheduleDraw();
  } catch (err) {
    console.error('[report-poster] 生成图片失败', err);
    error.value = kind.value === 'year' ? '年报图片没生成出来，返回再试一次' : '月报图片没生成出来，返回再试一次';
    loading.value = false;
  }
}

function scheduleDraw(): Promise<void> {
  const run = drawQueue.then(() => drawPoster());
  drawQueue = run.catch(() => undefined);
  return run;
}

async function drawPoster(): Promise<void> {
  const theme = THEMES[templateId.value];
  const height = designHeight.value;
  if (kind.value === 'year') {
    const data = yearPosterData.value;
    if (!data) return;
    await nextTick();
    const ctx = uni.createCanvasContext('poster', instance?.proxy as never);
    ctx.clearRect(0, 0, DESIGN_WIDTH, height);
    drawYearTemplate(ctx as never, data, theme);
    await commitDraw(ctx);
    previewUrl.value = await capture(EXPORT_WIDTH, height * 2);
    return;
  }

  const data = monthPosterData.value;
  if (!data) return;
  await nextTick();
  const ctx = uni.createCanvasContext('poster', instance?.proxy as never);
  ctx.clearRect(0, 0, DESIGN_WIDTH, height);
  drawTemplate(ctx as never, data, theme);
  await commitDraw(ctx);
  previewUrl.value = await capture(EXPORT_WIDTH, height * 2);
}

/** 等 canvas 画完：个别端 draw 回调不触发，兜底放行 */
async function commitDraw(ctx: UniNamespace.CanvasContext): Promise<void> {
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    ctx.draw(false, finish);
    // 个别端 draw 回调不触发，兜底放行
    setTimeout(finish, 600);
  });

  // 画完立刻导出一份给预览：普通 <image> 缩放，不依赖 canvas 的 CSS transform，
  // App 端原生 canvas 不支持 transform 时也不会只看到左上角。
  await new Promise<void>((resolve) => setTimeout(resolve, 60));
}

function capture(destWidth: number, destHeight: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    uni.canvasToTempFilePath(
      {
        canvasId: 'poster',
        x: 0,
        y: 0,
        width: DESIGN_WIDTH,
        height: designHeight.value,
        destWidth,
        destHeight,
        fileType: 'jpg',
        quality: 0.92,
        success: (res) => resolve(res.tempFilePath),
        fail: reject,
      },
      instance?.proxy as never,
    );
  });
}

function selectTemplate(id: TemplateId): void {
  if (templateId.value === id) return;
  templateId.value = id;
  void scheduleDraw();
}

function savePoster(): void {
  if (saving.value) return;
  saving.value = true;
  uni.showLoading({ title: '生成中…', mask: true });
  void (async () => {
    try {
      // 队列跑完时 previewUrl 已经是最新模板导出的图
      await scheduleDraw();
      const filePath =
        previewUrl.value || (await capture(EXPORT_WIDTH, designHeight.value * 2));

      uni.hideLoading();
      // #ifdef H5
      saveOnH5(filePath);
      // #endif
      // #ifndef H5
      await saveOnApp(filePath);
      // #endif
    } catch (err) {
      console.error('[report-poster] 导出失败', err);
      uni.hideLoading();
      uni.showToast({ title: '图片生成失败，再试一次', icon: 'none' });
    } finally {
      saving.value = false;
    }
  })();
}

// #ifdef H5
function saveOnH5(url: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download =
    kind.value === 'year' ? `囤物年报-${year.value}.jpg` : `囤物月报-${month.value}.jpg`;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    document.body.removeChild(link);
    if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  }, 3000);
  uni.showToast({ title: '图片已保存', icon: 'success' });
}
// #endif

// #ifndef H5
function saveOnApp(filePath: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    uni.saveImageToPhotosAlbum({
      filePath,
      success: () => {
        uni.showToast({ title: '已保存到相册', icon: 'success' });
        resolve();
      },
      fail: () => {
        // 相册权限被拒时，退回到预览：长按图片也能存
        uni.previewImage({
          urls: [filePath],
          success: () => resolve(),
          fail: (err) => reject(err),
        });
      },
    });
  });
}
// #endif

/* ---------------- 画布：所有坐标按 750 × 1000 设计稿 ---------------- */

function drawTemplate(ctx: UniNamespace.CanvasContext, data: PosterData, theme: PosterTheme): void {
  drawBackground(ctx, theme, MONTH_HEIGHT);
  drawHeader(ctx, data, theme);
  drawStats(ctx, data, theme);
  drawAdvices(ctx, data, theme);
  drawFooter(ctx, theme, MONTH_HEIGHT);
}

function drawYearTemplate(
  ctx: UniNamespace.CanvasContext,
  data: YearPosterData,
  theme: PosterTheme,
): void {
  drawBackground(ctx, theme, YEAR_HEIGHT);
  drawHeader(
    ctx,
    {
      title: data.title,
      monthLabel: data.yearLabel,
      range: data.range,
      exportedAt: data.exportedAt,
    },
    theme,
  );
  drawYearStats(ctx, data, theme);
  drawYearMonths(ctx, data, theme);
  drawYearTop(ctx, data, theme);
  drawYearCategories(ctx, data, theme);
  drawFooter(ctx, theme, YEAR_HEIGHT);
}

function drawBackground(
  ctx: UniNamespace.CanvasContext,
  theme: PosterTheme,
  height: number,
): void {
  try {
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, theme.bg1);
    gradient.addColorStop(1, theme.bg2);
    ctx.setFillStyle(gradient);
  } catch {
    ctx.setFillStyle(theme.bg1);
  }
  ctx.fillRect(0, 0, DESIGN_WIDTH, height);

  if (theme.id === 'minimal') {
    // 清简：左边一条竖线就够了，不加圆
    ctx.setFillStyle(theme.accent);
    ctx.fillRect(40, 118, 5, 70);
    return;
  }

  ctx.setFillStyle(theme.style === 'dark' ? 'rgba(242, 201, 106, 0.08)' : 'rgba(242, 201, 106, 0.20)');
  ctx.beginPath();
  ctx.arc(650, 56, 190, 0, Math.PI * 2);
  ctx.fill();

  ctx.setFillStyle(theme.style === 'dark' ? 'rgba(154, 101, 20, 0.18)' : 'rgba(154, 101, 20, 0.06)');
  ctx.beginPath();
  ctx.arc(30, height - 34, 170, 0, Math.PI * 2);
  ctx.fill();
}

interface PosterHead {
  title: string;
  monthLabel: string;
  range: string;
  exportedAt: string;
}

function drawHeader(ctx: UniNamespace.CanvasContext, data: PosterHead, theme: PosterTheme): void {
  ctx.setTextAlign('left');
  ctx.setTextBaseline('top');

  // 品牌
  ctx.setFillStyle(theme.accent);
  ctx.beginPath();
  ctx.arc(62, 64, 5, 0, Math.PI * 2);
  ctx.fill();
  setFont(ctx, 20);
  ctx.setFillStyle(theme.sub);
  ctx.fillText('囤物有数', 78, 54);

  // 标题
  setFont(ctx, 50, true);
  ctx.setFillStyle(theme.text);
  ctx.fillText(data.title, 56, 112);

  // 月份
  setFont(ctx, 26);
  ctx.setFillStyle(theme.accent);
  ctx.fillText(data.monthLabel, 56, 178);

  // 统计范围
  setFont(ctx, 19);
  ctx.setFillStyle(theme.sub);
  ctx.fillText(`统计范围：${data.range}`, 56, 228);

  // 导出时间
  setFont(ctx, 17);
  ctx.setFillStyle(theme.sub);
  ctx.fillText(`导出时间：${data.exportedAt}`, 56, 260);

  ctx.setStrokeStyle(theme.line);
  ctx.setLineWidth(1);
  ctx.beginPath();
  ctx.moveTo(56, 300);
  ctx.lineTo(694, 300);
  ctx.stroke();
}

function drawStats(ctx: UniNamespace.CanvasContext, data: PosterData, theme: PosterTheme): void {
  const y = 332;
  drawStatCard(
    ctx,
    56,
    y,
    '下月临期',
    data.expiringItems,
    '种',
    data.historical ? '历史月份无快照' : `共 ${data.expiringUnits} 件`,
    theme,
  );
  drawStatCard(
    ctx,
    394,
    y,
    '下月补货',
    data.restockItems,
    '种',
    data.historical ? '历史月份无快照' : '按使用频率估算',
    theme,
  );
}

function drawStatCard(
  ctx: UniNamespace.CanvasContext,
  x: number,
  y: number,
  label: string,
  value: number,
  unit: string,
  sub: string,
  theme: PosterTheme,
): void {
  fillRoundRect(ctx, x, y, 300, 190, 24, theme.card);
  if (theme.style === 'outline') {
    strokeRoundRect(ctx, x + 0.5, y + 0.5, 299, 189, 24, theme.line);
  } else {
    fillRoundRect(ctx, x + 28, y + 24, 64, 6, 3, theme.accent);
  }

  setFont(ctx, 20);
  ctx.setFillStyle(theme.sub);
  ctx.fillText(label, x + 28, y + 44);

  const known = value >= 0;
  const valueText = known ? String(value) : '暂无';
  const valueSize = known ? 64 : 40;
  setFont(ctx, valueSize, true);
  ctx.setFillStyle(known ? theme.accent : theme.sub);
  ctx.fillText(valueText, x + 28, y + 76);
  if (known) {
    const valueWidth = measure(ctx, valueText, valueSize);
    setFont(ctx, 20);
    ctx.setFillStyle(theme.sub);
    ctx.fillText(unit, x + 28 + valueWidth + 8, y + 116);
  }

  setFont(ctx, 17);
  ctx.setFillStyle(theme.sub);
  ctx.fillText(sub, x + 28, y + 150);
}

function drawAdvices(ctx: UniNamespace.CanvasContext, data: PosterData, theme: PosterTheme): void {
  fillRoundRect(ctx, 40, 566, 6, 30, 3, theme.accent);
  setFont(ctx, 28, true);
  ctx.setFillStyle(theme.text);
  ctx.fillText('下月建议', 56, 562);

  if (data.historical) {
    setFont(ctx, 16);
    ctx.setFillStyle(theme.sub);
    ctx.fillText('历史月份按当月使用节奏给建议', 56, 598);
  }

  const startY = data.historical ? 632 : 618;
  if (!data.advices.length) {
    setFont(ctx, 21);
    ctx.setFillStyle(theme.sub);
    ctx.fillText('这个月没有需要特别处理的事，保持记录就好。', 56, startY + 8);
    return;
  }

  data.advices.forEach((advice, index) => {
    const rowY = startY + index * 88;
    const label = KIND_LABEL[advice.kind] ?? '建议';
    fillRoundRect(ctx, 56, rowY, 74, 34, 17, theme.chipBg);
    setFont(ctx, 17);
    ctx.setFillStyle(theme.chipText);
    ctx.setTextAlign('center');
    ctx.fillText(label, 56 + 37, rowY + 8);
    ctx.setTextAlign('left');

    setFont(ctx, 21);
    ctx.setFillStyle(theme.text);
    drawWrappedText(ctx, advice.title, 148, rowY - 2, 540, 30, 2, 21);

    if (index < data.advices.length - 1) {
      ctx.setStrokeStyle(theme.line);
      ctx.setLineWidth(1);
      ctx.beginPath();
      ctx.moveTo(56, rowY + 72);
      ctx.lineTo(694, rowY + 72);
      ctx.stroke();
    }
  });
}

function drawFooter(ctx: UniNamespace.CanvasContext, theme: PosterTheme, height: number): void {
  ctx.setTextAlign('left');
  ctx.setTextBaseline('top');
  const dividerY = height - 100;
  ctx.setStrokeStyle(theme.line);
  ctx.setLineWidth(1);
  ctx.beginPath();
  ctx.moveTo(56, dividerY);
  ctx.lineTo(694, dividerY);
  ctx.stroke();

  setFont(ctx, 18);
  ctx.setFillStyle(theme.sub);
  ctx.fillText('—— 囤物有数 · 小囤', 56, dividerY + 22);

  setFont(ctx, 16);
  ctx.setFillStyle(theme.sub);
  ctx.fillText('数据只存在你手机上', 56, dividerY + 54);

  fillRoundRect(ctx, 662, dividerY + 24, 32, 32, 10, theme.chipBg);
  ctx.setFillStyle(theme.accent);
  ctx.beginPath();
  ctx.arc(678, dividerY + 40, 6, 0, Math.PI * 2);
  ctx.fill();
}

function drawSectionTitle(
  ctx: UniNamespace.CanvasContext,
  title: string,
  y: number,
  theme: PosterTheme,
): void {
  ctx.setTextAlign('left');
  ctx.setTextBaseline('top');
  fillRoundRect(ctx, 40, y + 4, 6, 30, 3, theme.accent);
  setFont(ctx, 28, true);
  ctx.setFillStyle(theme.text);
  ctx.fillText(title, 56, y);
}

/* ---------------- 年报：全年总览 ---------------- */

function drawYearStats(
  ctx: UniNamespace.CanvasContext,
  data: YearPosterData,
  theme: PosterTheme,
): void {
  drawSectionTitle(ctx, '全年总览', 328, theme);

  drawCompactStatCard(ctx, 56, 372, '用掉', data.consumedUnits, '件', data.previousText, theme);
  drawCompactStatCard(
    ctx,
    394,
    372,
    '买进',
    data.boughtUnits,
    '件',
    `新增 ${data.newItems} 种物品`,
    theme,
  );
  drawCompactStatCard(
    ctx,
    56,
    536,
    '在用天数',
    data.activeDays,
    '天',
    `统计 ${data.observedDays} 天`,
    theme,
  );
  drawCompactStatCard(
    ctx,
    394,
    536,
    '最忙月份',
    data.busiestMonth ?? -1,
    '月',
    data.busiestMonth ? `${data.busiestUnits} 件` : '这一年还没有记录',
    theme,
    data.busiestMonth !== null,
  );
}

function drawCompactStatCard(
  ctx: UniNamespace.CanvasContext,
  x: number,
  y: number,
  label: string,
  value: number,
  unit: string,
  sub: string,
  theme: PosterTheme,
  known = true,
): void {
  fillRoundRect(ctx, x, y, 300, 148, 22, theme.card);
  if (theme.style === 'outline') {
    strokeRoundRect(ctx, x + 0.5, y + 0.5, 299, 147, 22, theme.line);
  } else {
    fillRoundRect(ctx, x + 28, y + 22, 52, 5, 2.5, theme.accent);
  }

  ctx.setTextAlign('left');
  ctx.setTextBaseline('top');
  setFont(ctx, 19);
  ctx.setFillStyle(theme.sub);
  ctx.fillText(label, x + 28, y + 34);

  const valueText = known ? String(value) : '暂无';
  setFont(ctx, known ? 54 : 36, true);
  ctx.setFillStyle(known ? theme.accent : theme.sub);
  ctx.fillText(valueText, x + 28, y + 62);
  if (known) {
    const valueWidth = measure(ctx, valueText, 54);
    setFont(ctx, 19);
    ctx.setFillStyle(theme.sub);
    ctx.fillText(unit, x + 28 + valueWidth + 7, y + 94);
  }

  setFont(ctx, 17);
  ctx.setFillStyle(theme.sub);
  ctx.fillText(sub, x + 28, y + 112);
}

/* ---------------- 年报：逐月节奏 ---------------- */

function drawYearMonths(
  ctx: UniNamespace.CanvasContext,
  data: YearPosterData,
  theme: PosterTheme,
): void {
  drawSectionTitle(ctx, '逐月节奏', 724, theme);

  const plotLeft = 56;
  const plotWidth = 638;
  const baseline = 884;
  const plotHeight = 118;
  const max = Math.max(...data.months.map((row) => row.units), 1);
  const slot = plotWidth / 12;

  ctx.setStrokeStyle(theme.line);
  ctx.setLineWidth(1);
  ctx.beginPath();
  ctx.moveTo(plotLeft, baseline);
  ctx.lineTo(plotLeft + plotWidth, baseline);
  ctx.stroke();

  data.months.forEach((row, index) => {
    const center = plotLeft + slot * index + slot / 2;
    const barWidth = Math.min(28, slot * 0.52);
    const barHeight = row.units > 0 ? Math.max(4, (row.units / max) * plotHeight) : 0;
    if (barHeight > 0) {
      const isBusiest = row.month === data.busiestMonth;
      fillRoundRect(
        ctx,
        center - barWidth / 2,
        baseline - barHeight,
        barWidth,
        barHeight,
        Math.min(7, barHeight / 2),
        isBusiest ? theme.accent : theme.bar,
      );
      if (isBusiest) {
        setFont(ctx, 16);
        ctx.setTextAlign('center');
        ctx.setTextBaseline('bottom');
        ctx.setFillStyle(theme.accent);
        ctx.fillText(String(row.units), center, baseline - barHeight - 6);
      }
    }

    setFont(ctx, 18);
    ctx.setTextAlign('center');
    ctx.setTextBaseline('top');
    ctx.setFillStyle(theme.sub);
    ctx.fillText(`${row.month}`, center, baseline + 12);
  });

  setFont(ctx, 18);
  ctx.setTextAlign('left');
  ctx.setTextBaseline('top');
  ctx.setFillStyle(theme.sub);
  ctx.fillText(
    data.busiestMonth
      ? `最忙是 ${data.busiestMonth} 月 · ${data.busiestUnits} 件`
      : '这一年还没有逐月数据',
    plotLeft,
    926,
  );

  ctx.setStrokeStyle(theme.line);
  ctx.setLineWidth(1);
  ctx.beginPath();
  ctx.moveTo(56, 962);
  ctx.lineTo(694, 962);
  ctx.stroke();
}

/* ---------------- 年报：最常用 ---------------- */

function drawYearTop(
  ctx: UniNamespace.CanvasContext,
  data: YearPosterData,
  theme: PosterTheme,
): void {
  drawSectionTitle(ctx, '最常用', 990, theme);

  if (!data.top.length) {
    setFont(ctx, 20);
    ctx.setTextAlign('left');
    ctx.setTextBaseline('top');
    ctx.setFillStyle(theme.sub);
    ctx.fillText('这一年还没有消耗记录，记几笔就能看到排行。', 56, 1042);
    return;
  }

  const startY = 1032;
  const rowHeight = 66;
  data.top.forEach((row, index) => {
    const y = startY + index * rowHeight;
    fillRoundRect(ctx, 56, y + 2, 34, 34, 10, theme.chipBg);
    setFont(ctx, 17, true);
    ctx.setTextAlign('center');
    ctx.setTextBaseline('top');
    ctx.setFillStyle(theme.chipText);
    ctx.fillText(String(index + 1), 73, y + 10);

    setFont(ctx, 24);
    ctx.setTextAlign('left');
    ctx.setFillStyle(theme.text);
    ctx.fillText(row.name, 108, y + 6);

    setFont(ctx, 18);
    ctx.setTextAlign('right');
    ctx.setFillStyle(theme.sub);
    ctx.fillText(`${row.useDays} 天 · ${row.consumed} ${row.unit}`, 694, y + 9);

    if (index < data.top.length - 1) {
      ctx.setStrokeStyle(theme.line);
      ctx.setLineWidth(1);
      ctx.beginPath();
      ctx.moveTo(56, y + 50);
      ctx.lineTo(694, y + 50);
      ctx.stroke();
    }
  });
}

/* ---------------- 年报：品类分布 ---------------- */

function drawYearCategories(
  ctx: UniNamespace.CanvasContext,
  data: YearPosterData,
  theme: PosterTheme,
): void {
  drawSectionTitle(ctx, '品类分布', 1228, theme);

  const rows = data.categories.slice(0, 5);
  if (!rows.length) {
    setFont(ctx, 20);
    ctx.setTextAlign('left');
    ctx.setTextBaseline('top');
    ctx.setFillStyle(theme.sub);
    ctx.fillText('还没有可以统计的使用记录。', 56, 1300);
    return;
  }

  const barX = 56;
  const barY = 1266;
  const barWidth = 638;
  const barHeight = 32;
  let cursor = barX;
  rows.forEach((row, index) => {
    const isLast = index === rows.length - 1;
    const width = isLast
      ? barX + barWidth - cursor
      : Math.max(0, (row.share / 100) * barWidth - 3);
    if (width > 0) {
      fillRoundRect(
        ctx,
        cursor,
        barY,
        width,
        barHeight,
        index === 0 || isLast ? 10 : 0,
        CATEGORY_COLORS[index % CATEGORY_COLORS.length],
      );
    }
    cursor += width + 3;
  });

  rows.forEach((row, index) => {
    const column = index % 2;
    const line = Math.floor(index / 2);
    const left = 56 + column * 338;
    const top = 1310 + line * 32;
    fillRoundRect(
      ctx,
      56 + column * 338,
      top + 3,
      14,
      14,
      4,
      CATEGORY_COLORS[index % CATEGORY_COLORS.length],
    );

    setFont(ctx, 18);
    ctx.setTextAlign('left');
    ctx.setTextBaseline('top');
    ctx.setFillStyle(theme.text);
    ctx.fillText(row.name, left + 22, top);

    ctx.setTextAlign('right');
    ctx.setFillStyle(theme.accent);
    ctx.fillText(`${row.share}%`, left + 300, top);
  });
}

/* ---------------- 小工具 ---------------- */

function setFont(ctx: UniNamespace.CanvasContext, size: number, bold = false): void {
  ctx.setFontSize(size);
  try {
    ctx.font = `${bold ? 'bold ' : ''}${size}px sans-serif`;
  } catch {
    // App 端个别基座不支持 font 时，保留 setFontSize 的结果
  }
}

function measure(ctx: UniNamespace.CanvasContext, text: string, size: number): number {
  try {
    if (typeof ctx.measureText === 'function') {
      const metrics = ctx.measureText(text);
      if (metrics && typeof metrics.width === 'number') return metrics.width;
    }
  } catch {
    // 没有 measureText 时用下面的估算
  }
  let width = 0;
  for (const char of Array.from(text)) {
    width += /[一-龥，。！？、；：“”‘’（）《》·—]/.test(char) ? size : size * 0.56;
  }
  return width;
}

function drawWrappedText(
  ctx: UniNamespace.CanvasContext,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number,
  size: number,
): void {
  const lines: string[] = [];
  let line = '';
  for (const char of Array.from(text)) {
    const next = line + char;
    if (line && measure(ctx, next, size) > maxWidth) {
      lines.push(line);
      line = char;
      if (lines.length >= maxLines) break;
    } else {
      line = next;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);

  // 还有没排完的字，最后一行补省略号
  if (lines.length >= maxLines && line) {
    let last = lines[maxLines - 1];
    while (last && measure(ctx, `${last}…`, size) > maxWidth) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last}…`;
  }

  lines.forEach((value, index) => ctx.fillText(value, x, y + index * lineHeight));
}

function fillRoundRect(
  ctx: UniNamespace.CanvasContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: string,
): void {
  ctx.setFillStyle(color);
  roundRectPath(ctx, x, y, width, height, radius);
  ctx.fill();
}

function strokeRoundRect(
  ctx: UniNamespace.CanvasContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  color: string,
): void {
  ctx.setStrokeStyle(color);
  ctx.setLineWidth(1);
  roundRectPath(ctx, x, y, width, height, radius);
  ctx.stroke();
}

function roundRectPath(
  ctx: UniNamespace.CanvasContext,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arcTo(x + width, y, x + width, y + r, r);
  ctx.lineTo(x + width, y + height - r);
  ctx.arcTo(x + width, y + height, x + width - r, y + height, r);
  ctx.lineTo(x + r, y + height);
  ctx.arcTo(x, y + height, x, y + height - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function formatExportTime(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
</script>

<template>
  <view class="page">
    <view v-if="loading" class="state">正在整理数据…</view>

    <view v-else-if="error" class="state">
      <view>{{ error }}</view>
      <view class="retry" @click="load">重试</view>
    </view>

    <template v-else>
      <view class="head">
        <view class="head__title">选个模板</view>
        <view class="head__sub">
          {{ kind === 'year' ? '年报' : '月报' }} · {{ posterLabel }} · 数据只在本机生成，不会上传
        </view>
      </view>

      <view class="templates">
        <view
          v-for="theme in TEMPLATES"
          :key="theme.id"
          :class="['template', templateId === theme.id ? 'template--on' : '']"
          @click="selectTemplate(theme.id)"
        >
          <view class="template__swatch" :style="{ background: theme.swatch }"></view>
          <view class="template__name">{{ theme.name }}</view>
          <view class="template__desc">{{ theme.desc }}</view>
        </view>
      </view>

      <view class="preview" :style="previewStyle">
        <!-- canvas 留在预览框下面负责画；用户看到的是它导出的图，缩放不依赖 transform -->
        <view class="poster-box" :style="canvasStyle">
          <canvas canvas-id="poster" id="poster" class="poster" :style="canvasStyle"></canvas>
        </view>
        <image v-if="previewUrl" class="preview__img" :src="previewUrl" mode="scaleToFill"></image>
        <view v-else class="preview__loading">正在生成…</view>
      </view>

      <view class="actions">
        <view class="save" :class="{ 'save--busy': saving }" @click="savePoster">
          {{ saving ? '正在生成…' : '保存图片' }}
        </view>
        <view class="tip">保存失败时会打开预览，长按图片也能存</view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.page {
  min-height: 100vh;
  box-sizing: border-box;
  padding: 28rpx 24rpx calc(40rpx + env(safe-area-inset-bottom));
  background: #fdf6e6;
}

.state {
  padding: 120rpx 24rpx;
  text-align: center;
  font-size: 26rpx;
  line-height: 1.7;
  color: #a08a5f;
}

.retry {
  display: inline-block;
  margin-top: 20rpx;
  padding: 14rpx 40rpx;
  border-radius: 999rpx;
  background: #3a2b16;
  color: #ffffff;
  font-size: 26rpx;
}

.head {
  padding: 0 4rpx 18rpx;
}

.head__title {
  font-size: 32rpx;
  font-weight: 600;
  color: #3a2b16;
}

.head__sub {
  margin-top: 6rpx;
  font-size: 22rpx;
  color: #a08a5f;
}

.templates {
  display: flex;
  gap: 14rpx;
}

.template {
  flex: 1;
  min-width: 0;
  padding: 14rpx;
  box-sizing: border-box;
  background: #fffdf8;
  border: 2rpx solid #f0e3c8;
  border-radius: 20rpx;
  transition: border-color 0.15s ease, background 0.15s ease;
}

.template--on {
  border-color: #9a6514;
  background: #fffaf0;
  box-shadow: 0 6rpx 18rpx rgba(154, 101, 20, 0.12);
}

.template__swatch {
  height: 56rpx;
  border-radius: 12rpx;
}

.template__name {
  margin-top: 10rpx;
  font-size: 24rpx;
  font-weight: 600;
  color: #3a2b16;
}

.template__desc {
  margin-top: 2rpx;
  font-size: 19rpx;
  color: #a08a5f;
}

.preview {
  position: relative;
  margin: 24rpx auto;
  overflow: hidden;
  border-radius: 24rpx;
  background: #fffdf8;
  box-shadow: 0 12rpx 40rpx rgba(96, 72, 30, 0.16);
}

.poster-box {
  position: absolute;
  top: 0;
  left: 0;
  width: 750px;
  height: 1000px;
}

.poster {
  display: block;
  width: 750px;
  height: 1000px;
}

.preview__img {
  position: absolute;
  top: 0;
  left: 0;
  display: block;
  width: 100%;
  height: 100%;
}

.preview__loading {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #fffdf8;
  font-size: 24rpx;
  color: #a08a5f;
}

.actions {
  padding: 8rpx 4rpx 0;
}

.save {
  height: 92rpx;
  line-height: 92rpx;
  border-radius: 999rpx;
  background: #3a2b16;
  color: #ffffff;
  text-align: center;
  font-size: 30rpx;
  box-shadow: 0 12rpx 28rpx rgba(58, 43, 22, 0.2);
}

.save--busy {
  background: #8c7a5e;
}

.tip {
  margin-top: 16rpx;
  text-align: center;
  font-size: 21rpx;
  line-height: 1.6;
  color: #a08a5f;
}
</style>
