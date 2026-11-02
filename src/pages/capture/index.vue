<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import { CATEGORIES } from '@/constants/categories';
import { recognizeImages, type RecognizedItem } from '@/services/recognize';
import { persistImage } from '@/services/item-image';
import { useInventoryStore } from '@/stores/inventory';
import { describeDays, todayISO } from '@/utils/date';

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
const shelfLife = ref('');
/** 模型对日期来源的一句话说明，显示在核对提示下面 */
const dateNote = ref('');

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

const dateUncertain = computed(
  () => !!confidence.value && confidence.value.dates < 0.8 && !!form.expiry_date,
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
      recognized.value = false;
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
  if (!shots.value.length) {
    recognized.value = false;
    confidence.value = null;
    return;
  }
  recognized.value = false;
  void runRecognize();
}

async function runRecognize(): Promise<void> {
  if (!shots.value.length) return;
  recognizing.value = true;
  try {
    const items = await recognizeImages(
      shots.value.map((shot) => shot.path),
      shots.value.map((shot) => shot.role),
    );
    applyRecognition(items[0]);
    recognized.value = true;
    if (shots.value.length > 1) toast('已用两张照片重新识别');
    else if (items.length > 1) toast(`识别到 ${items.length} 件，先录入第一件`);
  } catch (err) {
    console.error(err);
    showError(err instanceof Error ? err.message : '识别失败，可以手动填写');
    recognized.value = true;
  } finally {
    recognizing.value = false;
  }
}

/** 服务端返回的提示可能较长，toast 装不下就改用弹窗 */
function showError(message: string): void {
  if (message.length > 16) {
    uni.showModal({ title: '识别失败', content: message, showCancel: false, confirmText: '知道了' });
    return;
  }
  toast(message);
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
  shelfLife.value = item.shelf_life_text ?? '';
  dateNote.value = item.date_note ?? '';
  confidence.value = item.confidence;
}

function startManual(): void {
  recognized.value = true;
  confidence.value = null;
  shots.value = [];
  dateNote.value = '';
}

function onCategoryChange(e: any): void {
  form.categoryIndex = Number(e.detail.value);
}

function onDateChange(field: 'production_date' | 'expiry_date', e: any): void {
  form[field] = String(e.detail.value);
}

function onSharedChange(e: any): void {
  form.isShared = Boolean(e.detail.value);
}

async function save(): Promise<void> {
  if (!form.name.trim()) {
    toast('先填一下物品名称');
    return;
  }
  const quantity = Number(form.quantity);
  if (!Number.isFinite(quantity) || quantity < 0) {
    toast('数量要填非负数字');
    return;
  }
  if (form.production_date && form.expiry_date && form.expiry_date < form.production_date) {
    toast('到期日不能早于生产日期');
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
      expiry_date: form.expiry_date || null,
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

    <view v-if="recognizing" class="recognizing">
      <view class="recognizing__dot"></view>
      <text>正在识别包装信息…</text>
    </view>

    <view v-else-if="!recognized" class="manual" @click="startManual">跳过拍照，手动填写</view>

    <template v-else>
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
            <view class="field__value" :class="{ 'field__value--empty': !form.production_date }">
              {{ form.production_date || '未填写' }}
            </view>
          </picker>
        </view>

        <view class="field">
          <view class="field__label-row">
            <text class="field__label">到期日</text>
            <text v-if="dateUncertain" class="field__warn">建议核对</text>
          </view>
          <picker mode="date" :value="form.expiry_date || todayISO()" @change="onDateChange('expiry_date', $event)">
            <view
              class="field__value"
              :class="{ 'field__value--empty': !form.expiry_date, 'field__value--warn': dateUncertain }"
            >
              {{ form.expiry_date || '未填写' }}
            </view>
          </picker>
        </view>

        <view v-if="shelfLife" class="field field--static">
          <text class="field__label">包装标注</text>
          <text class="muted">保质期 {{ shelfLife }}</text>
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
  width: 96rpx;
  height: 96rpx;
  margin: 0 auto 20rpx;
  border-radius: 50%;
  background: #fdf4e4;
  color: #9a6514;
  font-size: 52rpx;
  line-height: 92rpx;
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
  line-height: 68rpx;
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

.field--static {
  display: flex;
  justify-content: space-between;
  align-items: center;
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
