<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import { CATEGORIES, displayCategory } from '@/constants/categories';
import { RecognizeError, recognizeImages, type RecognizedItem } from '@/services/recognize';
import { persistImage } from '@/services/item-image';
import { useInventoryStore } from '@/stores/inventory';
import { describeDays, todayISO } from '@/utils/date';
import { recommendedLeadDays, shelfLifeDays } from '@/utils/reminder-policy';

const store = useInventoryStore();

/** [0] 正面，[1] 背面/日期特写；第二张可选。role 要随图一起传给服务端，模型才知道第二张是特写 */
type ShotRole = 'front' | 'back';

interface Shot {
  path: string;
  role: ShotRole;
}

const shots = ref<Shot[]>([]);
const recognizing = ref(false);
const recognized = ref(false);
const saving = ref(false);
const confidence = ref<RecognizedItem['confidence'] | null>(null);
/** 模型对日期来源的一句话说明，显示在核对提示下面 */
const dateNote = ref('');
/** P0 分类提示：模型原始分类、是否属于内置分类、选择理由 */
const categoryGuess = ref<string | null>(null);
const categoryKnown = ref(true);
const categoryReason = ref('');
/** 点过保存但日期没填全时，把缺的字段标出来 */
const missingProduction = ref(false);
const missingExpiry = ref(false);

/** 识别没成功时的页内提示；不用弹窗，也不在识别过程中显示 */
interface RecognitionProblem {
  title: string;
  body: string;
}
const problem = ref<RecognitionProblem | null>(null);

/**
 * 每次发起识别递增。只有最后一次请求能改页面状态，
 * 否则选第二张照片时，第一张的失败/旧结果会晚一步回来，盖掉新结果。
 */
let runId = 0;

/** App 端压过的图片路径，重试时不用再压一次 */
const preparedImages = new Map<string, string>();

/** 拍照/选图时尽量压到长边 1600px：手机上原图动辄好几 MB，上传慢，模型也更慢 */
const MAX_IMAGE_SIDE = 1600;

const form = reactive({
  name: '',
  categoryIndex: Math.max(0, CATEGORIES.indexOf('食品')),
  quantity: '1',
  unit: '件',
  production_date: '',
  expiry_date: '',
  storage_text: '',
  calories: '',
  threshold: '1',
  isShared: false,
});

/** 最终入库的保质期（到期日），由识别结果带入或用户直接选择 */
const effectiveExpiry = computed(() => form.expiry_date);

/** 根据这份食物自身的保质期，提示会默认提前几天提醒 */
const autoReminderText = computed(() => {
  const shelfLife = shelfLifeDays(form.production_date || null, form.expiry_date || null);
  const lead = recommendedLeadDays(shelfLife);
  if (shelfLife === null || lead === null) return '';
  return `按 ${shelfLife} 天保质期，默认到期前 ${lead} 天提醒；到期当天也会提醒`;
});

const dateUncertain = computed(
  () => !!confidence.value && confidence.value.dates < 0.8 && !!effectiveExpiry.value,
);

/** 当前库存里已经有的分类，用来提示「保存后会新增一类」 */
const inventoryCategories = computed(
  () => new Set(store.items.map((row) => displayCategory(row.item))),
);
const selectedCategory = computed(() => CATEGORIES[form.categoryIndex] ?? '其他');

interface CategoryHint {
  tone: 'warn' | 'info';
  text: string;
}

/**
 * P0：不自动建分类，只把模型的判断讲清楚。
 * 模型给了内置分类之外的分类时，暂存「其他」并提醒用户确认；
 * 选中的是内置分类、但库存里还没有时，提示保存后会新增这一类。
 */
const categoryHint = computed<CategoryHint | null>(() => {
  const selected = selectedCategory.value;
  if (!categoryKnown.value && categoryGuess.value && selected === '其他') {
    let text = `没认出是现有分类，模型建议「${categoryGuess.value}」，暂时放在「其他」。`;
    if (categoryReason.value) text += `模型理由：${categoryReason.value}。`;
    text += '保存前可以手动改分类。';
    return { tone: 'warn', text };
  }
  if (
    selected !== '其他' &&
    store.items.length > 0 &&
    !inventoryCategories.value.has(selected)
  ) {
    return {
      tone: 'info',
      text: `库存里还没有「${selected}」分类，保存后会自动新增这一类。`,
    };
  }
  return null;
});

const recognizingHint = computed(() =>
  shots.value.length > 1 ? '正在用两张照片识别…' : '正在识别包装信息…',
);

/** 买前查重：名称相同或互相包含的现有物品 */
const duplicate = computed(() => {
  const q = form.name.trim().toLowerCase();
  if (q.length < 2) return null;
  return (
    store.items.find((row) => {
      const existing = row.item.name.trim().toLowerCase();
      if (existing.length < 2) return false;
      return existing === q || existing.includes(q) || q.includes(existing);
    }) ?? null
  );
});

onLoad(async () => {
  try {
    await store.init();
  } catch (err) {
    console.error(err);
    uni.showToast({ title: '本地数据初始化失败', icon: 'none' });
  }
});

function toast(title: string): void {
  uni.showToast({ title, icon: 'none' });
}

/** slot 0 = 正面，slot 1 = 背面/日期；重拍时沿用原来的角色 */
function choose(slot: number, role: ShotRole, source: 'camera' | 'album'): void {
  uni.chooseImage({
    count: 1,
    sizeType: ['compressed'],
    sourceType: [source],
    success: async (res) => {
      const path = Array.isArray(res.tempFilePaths) ? res.tempFilePaths[0] : '';
      if (!path) return;
      const next = shots.value.slice();
      next[slot] = { path, role };
      shots.value = next.filter((shot) => !!shot);
      problem.value = null;
      // 已有识别结果时保留表单，只在上面显示「正在识别…」，避免整页闪一下
      await runRecognize();
    },
    fail: (err) => {
      const msg = String(err?.errMsg ?? '');
      if (!msg.includes('cancel')) toast('打开相机失败');
    },
  });
}

function removeImage(index: number): void {
  shots.value = shots.value.filter((_, i) => i !== index);
  problem.value = null;
  if (!shots.value.length) {
    // 没有照片了，正在路上的识别结果也作废，回到最初的拍照入口
    runId += 1;
    recognizing.value = false;
    recognized.value = false;
    confidence.value = null;
    resetCategorySuggestion();
    missingProduction.value = false;
    missingExpiry.value = false;
    return;
  }
  void runRecognize();
}

/** 图片交给识别服务前先压一下；只影响上传，库存里保存的还是原图 */
function compressForUpload(path: string): Promise<string> {
  // #ifdef APP-PLUS
  return new Promise((resolve) => {
    uni.getImageInfo({
      src: path,
      success: (info) => {
        const longest = Math.max(info.width, info.height) || 1;
        const scale = longest > MAX_IMAGE_SIDE ? MAX_IMAGE_SIDE / longest : 1;
        const options: any = { src: path, quality: 86 };
        if (scale < 1) {
          options.compressedWidth = Math.round(info.width * scale);
          options.compressedHeight = Math.round(info.height * scale);
        }
        uni.compressImage({
          ...options,
          success: (res: any) => resolve(res.tempFilePath || path),
          fail: () => resolve(path),
        });
      },
      fail: () => resolve(path),
    });
  });
  // #endif
  // #ifdef H5
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      try {
        const longest = Math.max(image.naturalWidth, image.naturalHeight);
        if (!longest || longest <= MAX_IMAGE_SIDE) {
          resolve(path);
          return;
        }
        const scale = MAX_IMAGE_SIDE / longest;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(path);
          return;
        }
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => resolve(blob ? URL.createObjectURL(blob) : path), 'image/jpeg', 0.86);
      } catch {
        resolve(path);
      }
    };
    image.onerror = () => resolve(path);
    image.src = path;
  });
  // #endif
  // #ifndef APP-PLUS
  // #ifndef H5
  return Promise.resolve(path);
  // #endif
  // #endif
}

async function prepareImage(path: string): Promise<string> {
  const cached = preparedImages.get(path);
  if (cached) return cached;
  const prepared = await compressForUpload(path);
  preparedImages.set(path, prepared);
  return prepared;
}

async function runRecognize(): Promise<void> {
  // 拍完第一张马上开始识别；用户这时补第二张，会再发起一次，
  // 旧请求的序号对不上就直接丢弃，不会再把「识别失败」弹到新的识别上面。
  const snapshot = shots.value.map((shot) => ({ ...shot }));
  if (!snapshot.length) return;

  const id = ++runId;
  recognizing.value = true;
  problem.value = null;
  try {
    const paths = await Promise.all(snapshot.map((shot) => prepareImage(shot.path)));
    if (id !== runId) return;
    const items = await recognizeImages(paths, snapshot.map((shot) => shot.role));
    if (id !== runId) return;

    if (!items.length) {
      // 照片里没有可识别的包装是正常结果，不当作异常弹窗
      recognized.value = true;
      showProblem(
        '没认出包装',
        form.name.trim()
          ? '这张照片没帮上忙，下面还是上一次识别的内容。'
          : '可以离近一点、避开反光再拍一张；也可以直接手动填写。',
      );
      return;
    }

    applyRecognition(items[0]);
    recognized.value = true;
    if (items.length > 1) toast(`识别到 ${items.length} 件，先录入第一件`);
  } catch (err) {
    if (id !== runId) return;
    console.warn('[capture] 识别失败', err);
    showRecognitionError(err);
    recognized.value = true;
  } finally {
    if (id === runId) recognizing.value = false;
  }
}

function showProblem(title: string, body: string): void {
  problem.value = { title, body };
}

function showRecognitionError(err: unknown): void {
  const message = err instanceof RecognizeError ? err.message : '识别没成功，稍后再试';
  const title =
    err instanceof RecognizeError && err.kind === 'timeout' ? '这次等太久了' : '这次没识别成功';
  const kept = form.name.trim()
    ? '下面还是上一次识别的内容，可以直接改。'
    : '照片已经保留，可以再试一次，也可以手动填写。';
  showProblem(title, `${message}。${kept}`);
}

function dismissProblem(): void {
  problem.value = null;
}

function retryRecognition(): void {
  if (recognizing.value) return;
  void runRecognize();
}

function resetCategorySuggestion(): void {
  categoryGuess.value = null;
  categoryKnown.value = true;
  categoryReason.value = '';
}

function applyRecognition(item: RecognizedItem): void {
  form.name = item.name;
  const idx = CATEGORIES.indexOf(item.category as (typeof CATEGORIES)[number]);
  form.categoryIndex = idx >= 0 ? idx : CATEGORIES.length - 1;
  form.quantity = String(item.quantity);
  form.unit = item.unit;
  form.production_date = item.production_date ?? '';
  form.expiry_date = item.expiry_date ?? '';
  form.storage_text = item.storage_text ?? '';
  form.calories = item.calories === null || item.calories === undefined ? '' : String(item.calories);
  dateNote.value = item.date_note ?? '';
  confidence.value = item.confidence;
  categoryGuess.value = item.category_guess?.trim() || item.category || null;
  // 旧版服务端没有 category_known，按「模型选了内置分类」处理，不误报
  categoryKnown.value = item.category_known !== false;
  categoryReason.value = item.category_reason?.trim() ?? '';
  missingProduction.value = false;
  missingExpiry.value = false;
}

function startManual(): void {
  runId += 1;
  recognizing.value = false;
  problem.value = null;
  recognized.value = true;
  confidence.value = null;
  shots.value = [];
  dateNote.value = '';
  resetCategorySuggestion();
  missingProduction.value = false;
  missingExpiry.value = false;
}

function onCategoryChange(e: any): void {
  form.categoryIndex = Number(e.detail.value);
}

function onDateChange(field: 'production_date' | 'expiry_date', e: any): void {
  form[field] = String(e.detail.value);
  if (field === 'production_date') missingProduction.value = false;
  else missingExpiry.value = false;
}

function onSharedChange(e: any): void {
  form.isShared = Boolean(e.detail.value);
}

async function save(): Promise<void> {
  if (!form.name.trim()) {
    toast('先填一下物品名称');
    return;
  }
  // 生产日期和保质期（到期日）必须都有，否则无法判断临期和提醒
  missingProduction.value = !form.production_date;
  missingExpiry.value = !effectiveExpiry.value;
  if (missingProduction.value || missingExpiry.value) {
    const missing = [missingProduction.value ? '生产日期' : '', missingExpiry.value ? '保质期' : '']
      .filter(Boolean)
      .join('和');
    toast(`请先填写${missing}`);
    return;
  }
  const quantity = Number(form.quantity);
  if (!Number.isFinite(quantity) || quantity < 0) {
    toast('数量要填非负数字');
    return;
  }
  if (form.production_date && effectiveExpiry.value && effectiveExpiry.value < form.production_date) {
    toast('保质期不能早于生产日期');
    return;
  }
  const caloriesText = form.calories.trim();
  const calories = caloriesText ? Number(caloriesText) : NaN;
  if (caloriesText && (!Number.isFinite(calories) || calories < 0)) {
    toast('热量要填非负数字，没有就留空');
    return;
  }
  if (saving.value) return;

  saving.value = true;
  try {
    // 库存只存一张代表图：优先用正面那张；只补拍了日期时退回唯一一张
    const cover = shots.value.find((shot) => shot.role === 'front')?.path ?? shots.value[0]?.path ?? '';
    const image = await persistImage(cover);
    await store.addItem({
      name: form.name.trim(),
      category: CATEGORIES[form.categoryIndex],
      quantity: Math.trunc(quantity),
      unit: form.unit.trim() || '件',
      location_id: null,
      storage_text: form.storage_text.trim() || null,
      calories: caloriesText ? Math.trunc(calories) : null,
      image,
      is_shared: form.isShared,
      threshold: Math.max(0, Math.trunc(Number(form.threshold) || 0)),
      production_date: form.production_date || null,
      expiry_date: effectiveExpiry.value || null,
      pao_months: null,
    });
    uni.showToast({ title: '已存入', icon: 'success' });
    setTimeout(goBack, 600);
  } catch (err) {
    console.error(err);
    toast('保存失败，请重试');
  } finally {
    saving.value = false;
  }
}

function goBack(): void {
  const pages = getCurrentPages();
  if (pages.length > 1) uni.navigateBack();
  else uni.switchTab({ url: '/pages/items/index' });
}
</script>

<template>
  <view class="page capture-page">
    <view class="lead">拍下包装正面，识别名称、分类、日期和储存方法；日期拍不清就补一张日期喷码的特写，只拍日期那一小块也行。</view>

    <view v-if="!shots.length && !recognized" class="shot" @click="choose(0, 'front', 'camera')">
      <view class="shot__plus">＋</view>
      <view class="shot__title">拍摄包装正面</view>
      <view class="shot__desc">品名、净含量、储存方法；背面和日期拍不清可以补一张</view>
      <view class="shot__album" @click.stop="choose(0, 'front', 'album')">从相册选择</view>
    </view>

    <!-- 已拍：缩略图 + 补拍槽位 -->
    <view v-else-if="shots.length" class="shots">
      <view v-for="(shot, i) in shots" :key="`${i}-${shot.path}`" class="shot-card">
        <image class="shot-card__img" :src="shot.path" mode="aspectFill" />
        <view class="shot-card__tag">{{ shot.role === 'front' ? '正面' : '背面 / 日期' }}</view>
        <view class="shot-card__ops">
          <text class="photo__btn" @click="choose(i, shot.role, 'camera')">重拍</text>
          <text class="photo__btn photo__btn--muted" @click="removeImage(i)">删除</text>
        </view>
      </view>

      <view v-if="shots.length < 2" class="shot-card shot-card--add" @click="choose(1, 'back', 'camera')">
        <view class="shot__plus shot__plus--small">＋</view>
        <view class="shot-card__add-title">补拍日期</view>
        <view class="shot-card__add-desc">只拍喷码那一小块也行</view>
        <view class="shot-card__add-album" @click.stop="choose(1, 'back', 'album')">从相册</view>
      </view>
    </view>

    <view v-if="recognizing" class="recognizing" :class="{ 'recognizing--inline': recognized }">
      <view class="recognizing__dot"></view>
      <text>{{ recognizingHint }}</text>
    </view>

    <view v-if="!recognized && !recognizing" class="manual" @click="startManual">跳过拍照，手动填写</view>

    <template v-if="recognized">
      <view v-if="problem && !recognizing" class="problem">
        <view class="problem__title">{{ problem.title }}</view>
        <view class="problem__body">{{ problem.body }}</view>
        <view class="problem__ops">
          <text v-if="shots.length" class="problem__btn" @click="retryRecognition">再试一次</text>
          <text class="problem__btn problem__btn--ghost" @click="dismissProblem">知道了</text>
        </view>
      </view>

      <view v-if="confidence" class="review-badge">AI 识别结果，请核对日期和储存方式</view>
      <view v-if="dateNote" class="date-note">日期判断：{{ dateNote }}</view>

      <view class="card form">
        <view class="field">
          <text class="field__label">名称</text>
          <input v-model="form.name" class="field__input" placeholder="例如：蒙牛纯牛奶 250ml" />
        </view>

        <view v-if="duplicate" class="dup">
          <text class="dup__title">已有同款</text>
          <text class="dup__body">
            {{ duplicate.item.name }} · 剩 {{ duplicate.item.quantity }}{{ duplicate.item.unit }} ·
            {{ duplicate.daysLeft === null ? '无保质期' : describeDays(duplicate.daysLeft) }}
          </text>
        </view>

        <view class="field">
          <text class="field__label">存放种类</text>
          <picker mode="selector" :range="CATEGORIES" :value="form.categoryIndex" @change="onCategoryChange">
            <view class="field__value">{{ CATEGORIES[form.categoryIndex] }}</view>
          </picker>
          <text
            v-if="categoryHint"
            :class="['field__hint', categoryHint.tone === 'warn' ? 'field__hint--warn' : '']"
          >
            {{ categoryHint.text }}
          </text>
        </view>

        <view class="field-row">
          <view class="field field--half">
            <text class="field__label">数量</text>
            <input v-model="form.quantity" class="field__input" type="number" />
          </view>
          <view class="field field--half">
            <text class="field__label">单位</text>
            <input v-model="form.unit" class="field__input" placeholder="件" />
          </view>
        </view>

        <view class="field">
          <text class="field__label">生产日期</text>
          <picker mode="date" :value="form.production_date || todayISO()" @change="onDateChange('production_date', $event)">
            <view
              class="field__value"
              :class="{ 'field__value--empty': !form.production_date, 'field__value--missing': missingProduction }"
            >
              {{ form.production_date || '未填写' }}
            </view>
          </picker>
          <text v-if="missingProduction" class="field__hint field__hint--warn">请选择生产日期</text>
        </view>

        <view class="field">
          <view class="field__label-row">
            <text class="field__label">保质期</text>
            <text v-if="dateUncertain" class="field__warn">建议核对</text>
          </view>
          <picker mode="date" :value="form.expiry_date || todayISO()" @change="onDateChange('expiry_date', $event)">
            <view
              class="field__value"
              :class="{
                'field__value--empty': !form.expiry_date,
                'field__value--warn': dateUncertain,
                'field__value--missing': missingExpiry,
              }"
            >
              {{ form.expiry_date || '选择日期' }}
            </view>
          </picker>
          <text v-if="missingExpiry" class="field__hint field__hint--warn">请选择保质期（到期日）</text>
          <text v-if="autoReminderText" class="field__hint">{{ autoReminderText }}</text>
        </view>

        <view class="field">
          <text class="field__label">储存方法</text>
          <input v-model="form.storage_text" class="field__input" placeholder="如：冷藏 2-6℃、冷冻 -18℃、阴凉干燥处" />
          <text class="field__hint">需要冷冻/速冻的食品，存放种类选「冷冻」，并写清冷冻温度</text>
        </view>

        <view class="field">
          <text class="field__label">每件热量</text>
          <input v-model="form.calories" class="field__input" type="number" placeholder="kcal，没有就留空" />
        </view>

        <view class="field">
          <text class="field__label">低库存提醒</text>
          <input v-model="form.threshold" class="field__input" type="number" placeholder="0 表示不提醒" />
        </view>

        <view class="field field--switch">
          <text class="field__label">公用物品</text>
          <switch :checked="form.isShared" color="#9a6514" @change="onSharedChange" />
        </view>
      </view>

      <view class="conf" v-if="confidence">
        <text>模型自评把握（仅供参考）</text>
        <text class="muted">名称 {{ Math.round(confidence.name * 100) }}% · 分类 {{ Math.round(confidence.category * 100) }}%</text>
        <text class="muted">日期 {{ Math.round(confidence.dates * 100) }}% · 储存 {{ Math.round(confidence.storage * 100) }}%</text>
      </view>

      <view class="footer">
        <view class="footer__btn" :class="{ 'footer__btn--busy': saving }" @click="save">
          {{ saving ? '保存中…' : '存入库存' }}
        </view>
      </view>
    </template>
  </view>
</template>

<style>
.capture-page {
  /* 给底部固定按钮留出空间 */
  padding-bottom: 260rpx;
}

.lead {
  padding: 4rpx 8rpx 20rpx;
  color: #826b47;
  font-size: 24rpx;
  line-height: 1.6;
}

.shot {
  background: #ffffff;
  border: 2rpx dashed #d6c39c;
  border-radius: 24rpx;
  padding: 72rpx 32rpx;
  text-align: center;
  margin-bottom: 24rpx;
}

.shot__plus {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 96rpx;
  height: 96rpx;
  margin: 0 auto 20rpx;
  border-radius: 50%;
  background: #fdf4e4;
  color: #9a6514;
  font-size: 52rpx;
  line-height: 1;
}

.shot__title {
  font-size: 30rpx;
  font-weight: 600;
}

.shot__desc {
  margin-top: 10rpx;
  font-size: 23rpx;
  color: #a08a5f;
  line-height: 1.6;
}

.shot__album {
  display: inline-block;
  margin-top: 28rpx;
  padding: 12rpx 28rpx;
  border-radius: 999rpx;
  background: #fdf6e6;
  color: #7a633f;
  font-size: 24rpx;
}

.shots {
  display: flex;
  margin-bottom: 24rpx;
}

.shot-card {
  flex: 1;
  position: relative;
  background: #ffffff;
  border-radius: 24rpx;
  overflow: hidden;
}

.shot-card + .shot-card {
  margin-left: 20rpx;
}

.shot-card__img {
  width: 100%;
  height: 300rpx;
  display: block;
}

.shot-card__tag {
  position: absolute;
  left: 16rpx;
  top: 16rpx;
  padding: 4rpx 14rpx;
  border-radius: 999rpx;
  background: rgba(58, 43, 22, 0.7);
  color: #ffffff;
  font-size: 20rpx;
}

.shot-card__ops {
  display: flex;
  justify-content: flex-end;
  padding: 12rpx 20rpx;
}

.photo__btn {
  margin-left: 28rpx;
  font-size: 24rpx;
  color: #9a6514;
}

.photo__btn--muted {
  color: #a08a5f;
}

.shot-card--add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 372rpx;
  border: 2rpx dashed #d6c39c;
  background: #fffdf6;
}

.shot__plus--small {
  width: 72rpx;
  height: 72rpx;
  margin-bottom: 12rpx;
  font-size: 40rpx;
}

.shot-card__add-title {
  font-size: 26rpx;
  color: #9a6514;
}

.shot-card__add-desc {
  margin-top: 6rpx;
  font-size: 21rpx;
  color: #a08a5f;
}

.shot-card__add-album {
  margin-top: 18rpx;
  font-size: 22rpx;
  color: #7a633f;
  text-decoration: underline;
}

.recognizing {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40rpx 0;
  color: #7a633f;
  font-size: 26rpx;
}

/* 已有表单时只占一条窄提示，不把整页顶下去 */
.recognizing--inline {
  justify-content: flex-start;
  padding: 12rpx 8rpx 20rpx;
  font-size: 23rpx;
  color: #a08a5f;
}

.problem {
  margin: 0 0 20rpx;
  padding: 22rpx 24rpx;
  border: 1rpx solid #f0d9b5;
  border-radius: 18rpx;
  background: #fdf6e8;
}

.problem__title {
  font-size: 26rpx;
  font-weight: 600;
  color: #7a5110;
}

.problem__body {
  margin-top: 8rpx;
  font-size: 23rpx;
  line-height: 1.6;
  color: #826b47;
}

.problem__ops {
  display: flex;
  justify-content: flex-end;
  margin-top: 16rpx;
}

.problem__btn {
  margin-left: 32rpx;
  font-size: 24rpx;
  color: #9a6514;
}

.problem__btn--ghost {
  color: #a08a5f;
}

.recognizing__dot {
  width: 16rpx;
  height: 16rpx;
  border-radius: 50%;
  background: #9a6514;
  margin-right: 16rpx;
  animation: pulse 1s infinite ease-in-out;
}

@keyframes pulse {
  0%,
  100% {
    opacity: 0.3;
    transform: scale(0.8);
  }
  50% {
    opacity: 1;
    transform: scale(1.2);
  }
}

.manual {
  text-align: center;
  padding: 16rpx 0 32rpx;
  color: #7a633f;
  font-size: 24rpx;
  text-decoration: underline;
}

.review-badge {
  display: inline-block;
  margin: 0 8rpx 16rpx;
  padding: 8rpx 18rpx;
  border-radius: 999rpx;
  background: #fdf4e4;
  color: #9a6514;
  font-size: 22rpx;
}

/* 模型说明日期是从哪张照片判断出来的，方便核对是哪一张拍错了 */
.date-note {
  margin: 0 8rpx 20rpx;
  padding: 16rpx 20rpx;
  border-radius: 16rpx;
  background: #fdf9ef;
  color: #7a633f;
  font-size: 22rpx;
  line-height: 1.6;
}

.form {
  padding-top: 8rpx;
  padding-bottom: 8rpx;
}

.field {
  padding: 22rpx 0;
  border-bottom: 1rpx solid #f0e4ca;
}

.field:last-child {
  border-bottom: none;
}

.field-row {
  display: flex;
  border-bottom: 1rpx solid #f0e4ca;
}

.field--half {
  flex: 1;
  border-bottom: none;
}

.field--half + .field--half {
  margin-left: 24rpx;
}

.field__derived {
  display: flex;
  flex-direction: column;
  margin-top: 12rpx;
  padding: 14rpx 18rpx;
  border-radius: 12rpx;
  background: #fdf9ef;
}

.field__derived-main {
  font-size: 26rpx;
  color: #3a2b16;
}

.field__derived .field__hint {
  margin-top: 4rpx;
}

.field--switch {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.dup {
  display: flex;
  align-items: baseline;
  margin: 0 0 16rpx;
  padding: 16rpx 20rpx;
  border-radius: 16rpx;
  background: #fcebd4;
}

.dup__title {
  flex-shrink: 0;
  margin-right: 14rpx;
  padding: 2rpx 12rpx;
  border-radius: 999rpx;
  background: #9a6514;
  color: #ffffff;
  font-size: 20rpx;
}

.dup__body {
  flex: 1;
  font-size: 23rpx;
  color: #7a5110;
  line-height: 1.5;
}

.field__label {
  font-size: 24rpx;
  color: #826b47;
}

.field__label-row {
  display: flex;
  align-items: center;
}

.field__warn {
  margin-left: 12rpx;
  padding: 4rpx 12rpx;
  border-radius: 999rpx;
  background: #fcebd4;
  color: #a05205;
  font-size: 20rpx;
}

.field__input {
  margin-top: 10rpx;
  font-size: 30rpx;
  height: 44rpx;
  line-height: 44rpx;
}

.field__hint {
  display: block;
  margin-top: 8rpx;
  font-size: 21rpx;
  line-height: 1.5;
  color: #a08a5f;
}

/* 分类兜底提示：模型建议了新分类但暂存「其他」时，提醒用户核对 */
.field__hint--warn {
  padding: 10rpx 14rpx;
  border-radius: 10rpx;
  background: #fdf0dc;
  color: #a05205;
}

.field__value {
  margin-top: 10rpx;
  font-size: 30rpx;
  color: #3a2b16;
}

.field__value--empty {
  color: #b09b74;
}

.field__value--warn {
  color: #a05205;
}

/* 日期必填拦截：点过保存但没填时标红 */
.field__value--missing {
  color: #b8433a;
  font-weight: 600;
}

.conf {
  display: flex;
  flex-direction: column;
  padding: 16rpx 8rpx;
  font-size: 22rpx;
  color: #a08a5f;
  line-height: 1.8;
}

.footer {
  position: fixed;
  left: 24rpx;
  right: 24rpx;
  bottom: calc(40rpx + env(safe-area-inset-bottom));
}

.footer__btn {
  background: #3a2b16;
  color: #ffffff;
  text-align: center;
  padding: 28rpx 0;
  border-radius: 999rpx;
  font-size: 30rpx;
  box-shadow: 0 12rpx 28rpx rgba(58, 43, 22, 0.18);
}

.footer__btn--busy {
  opacity: 0.6;
}
</style>
