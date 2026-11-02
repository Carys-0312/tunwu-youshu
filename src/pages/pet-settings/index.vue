<script setup lang="ts">
/**
 * 管家设置：名字 + 性格。
 *
 * 存在本机的 schema_meta 里，会跟着导出备份和服务器同步走；
 * 问答时这份设定会一起发给服务端，由服务端拼进系统提示词。
 */
import { computed, reactive, ref } from 'vue';
import { onHide, onShow } from '@dcloudio/uni-app';
import Pet3D from '@/components/Pet3D.vue';
import { useInventoryStore } from '@/stores/inventory';
import { usePersonaStore } from '@/stores/persona';
import { PERSONALITY_PRESETS } from '@/constants/personality';
import {
  DEFAULT_PERSONA,
  PERSONA_CUSTOM_MAX,
  PERSONA_NAME_MAX,
  type PersonalityId,
} from '@/types/pet';

const store = useInventoryStore();
const persona = usePersonaStore();
const pageVisible = ref(true);

const draft = reactive({
  name: '',
  personality: 'gentle' as PersonalityId,
  custom: '',
});

onShow(async () => {
  pageVisible.value = true;
  try {
    await store.init();
  } catch (err) {
    console.error(err);
  }
  try {
    await persona.load();
  } catch (err) {
    console.error(err);
  }
  draft.name = persona.name;
  draft.personality = persona.personality;
  draft.custom = persona.custom;
});

onHide(() => {
  pageVisible.value = false;
});

const canSave = computed(() => {
  if (!draft.name.trim()) return false;
  if (draft.personality === 'custom' && !draft.custom.trim()) return false;
  return true;
});

function pick(id: PersonalityId): void {
  draft.personality = id;
}

function resetDefault(): void {
  draft.name = DEFAULT_PERSONA.name;
  draft.personality = DEFAULT_PERSONA.personality;
  draft.custom = '';
}

async function save(): Promise<void> {
  if (!canSave.value) {
    uni.showToast({ title: '名字不能空，自定义性格也要写两句', icon: 'none' });
    return;
  }
  try {
    await persona.save({
      name: draft.name,
      personality: draft.personality,
      custom: draft.custom,
    });
    uni.showToast({ title: '已保存', icon: 'success' });
    setTimeout(() => uni.navigateBack(), 350);
  } catch (err) {
    console.error(err);
    uni.showToast({ title: '保存失败，再试一次', icon: 'none' });
  }
}
</script>

<template>
  <view class="page">
    <view class="preview">
      <view class="preview__stage">
        <Pet3D :weight="store.weight" :active="pageVisible" />
      </view>
      <view class="preview__plate">{{ draft.name.trim() || '管家' }}</view>
      <view class="preview__hint">改完保存，管家页和库存页都会换成这个名字</view>
    </view>

    <view class="section-title">
      <text>名字</text>
      <text class="muted">{{ draft.name.length }}/{{ PERSONA_NAME_MAX }}</text>
    </view>
    <view class="card">
      <input
        v-model="draft.name"
        class="name-input"
        :maxlength="PERSONA_NAME_MAX"
        placeholder="给管家起个名字"
        placeholder-class="name-input__ph"
      />
    </view>

    <view class="section-title">
      <text>性格</text>
      <text class="muted">会影响它说话的方式</text>
    </view>
    <view class="card">
      <view
        v-for="preset in PERSONALITY_PRESETS"
        :key="preset.id"
        :class="['persona', draft.personality === preset.id ? 'persona--on' : '']"
        @click="pick(preset.id)"
      >
        <view class="persona__main">
          <view class="persona__label">{{ preset.label }}</view>
          <view class="persona__hint">{{ preset.hint }}</view>
        </view>
        <view class="persona__check">{{ draft.personality === preset.id ? '✓' : '' }}</view>
      </view>

      <view
        :class="['persona', draft.personality === 'custom' ? 'persona--on' : '']"
        @click="pick('custom')"
      >
        <view class="persona__main">
          <view class="persona__label">自定义</view>
          <view class="persona__hint">自己写它是什么脾气</view>
        </view>
        <view class="persona__check">{{ draft.personality === 'custom' ? '✓' : '' }}</view>
      </view>

      <textarea
        v-if="draft.personality === 'custom'"
        v-model="draft.custom"
        class="custom"
        :maxlength="PERSONA_CUSTOM_MAX"
        placeholder="比如：说话像东北室友，爱用歇后语，催我补货的时候别客气"
        placeholder-class="name-input__ph"
      />
    </view>

    <view class="save" :class="{ 'save--off': !canSave }" @click="save">保存</view>
    <view class="reset" @click="resetDefault">恢复默认（小囤 · 温柔体贴）</view>
  </view>
</template>

<style>
.page {
  min-height: 100vh;
  box-sizing: border-box;
  padding: 24rpx 24rpx 60rpx;
  background: #fdf6e6;
}

.preview {
  margin-bottom: 8rpx;
}

.preview__stage {
  height: 380rpx;
  border-radius: 28rpx;
  overflow: hidden;
  background:
    radial-gradient(70% 46% at 50% 24%, rgba(255, 255, 255, 0.92) 0%, rgba(255, 255, 255, 0) 72%),
    linear-gradient(180deg, #faf1dc 0%, #fdf6e6 64%);
}

.preview__plate {
  /* 别压到角色脚上：画布在 stage 里，plate 放外面单独一行 */
  margin: 20rpx auto 0;
  padding: 10rpx 28rpx;
  width: fit-content;
  border-radius: 999rpx;
  background: #ffffff;
  box-shadow: 0 4rpx 20rpx rgba(96, 72, 30, 0.07);
  font-size: 26rpx;
  font-weight: 600;
  color: #3a2b16;
}

.preview__hint {
  margin-top: 16rpx;
  font-size: 22rpx;
  color: #9a8055;
}

.name-input {
  height: 88rpx;
  font-size: 32rpx;
  color: #3a2b16;
}

.name-input__ph {
  color: #b7a37a;
}

.persona {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 24rpx 0;
  border-bottom: 1rpx solid #f0e4ca;
}

.persona:last-child {
  border-bottom: none;
}

.persona__label {
  font-size: 28rpx;
  color: #3a2b16;
}

.persona__hint {
  margin-top: 6rpx;
  font-size: 22rpx;
  color: #9a8055;
}

.persona__check {
  width: 44rpx;
  height: 44rpx;
  margin-left: 16rpx;
  border-radius: 50%;
  border: 2rpx solid #e8dcc1;
  text-align: center;
  line-height: 44rpx;
  font-size: 24rpx;
  color: transparent;
}

.persona--on .persona__check {
  border-color: #9a6514;
  background: #9a6514;
  color: #ffffff;
}

.custom {
  width: 100%;
  height: 180rpx;
  margin-top: 20rpx;
  padding: 20rpx;
  box-sizing: border-box;
  border-radius: 16rpx;
  background: #fdf9ef;
  font-size: 26rpx;
  line-height: 1.6;
  color: #3a2b16;
}

.save {
  margin-top: 40rpx;
  height: 92rpx;
  line-height: 92rpx;
  border-radius: 999rpx;
  background: #3a2b16;
  color: #ffffff;
  text-align: center;
  font-size: 30rpx;
}

.save--off {
  opacity: 0.4;
}

.reset {
  margin-top: 28rpx;
  text-align: center;
  font-size: 24rpx;
  color: #a08a5f;
}
</style>
