<script setup lang="ts">
/**
 * 管家问答主体：角色 + 对话 + 输入框。
 *
 * 「管家」tab 和 /pages/assistant 深链页共用这一份，页面只负责传 active 和预置问题。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useInventoryStore } from '@/stores/inventory';
import { usePersonaStore } from '@/stores/persona';
import { loadWeeklyStats, type WeeklyStats } from '@/db/repo';
import { askAssistant, type ChatTurn } from '@/services/assistant';
import Pet3D from '@/components/Pet3D.vue';
import type { PetMood } from '@/types/pet';

interface Bubble {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  state?: 'pending' | 'error';
  /** 这条回答对应的提问，重试时用 */
  question?: string;
}

const props = withDefaults(
  defineProps<{
    /** 页面可见时才转 3D，tab 切走、页面返回时传 false */
    active: boolean;
    /** 深链带过来的问题，初始化完自动问 */
    preset?: string;
  }>(),
  { preset: '' },
);

const SUGGESTIONS = ['还剩多少牛奶？', '什么快过期了？', '这周先吃什么？', '有什么该补货了？'];

const store = useInventoryStore();
const persona = usePersonaStore();
const weekly = ref<WeeklyStats>({ consumed: 0, added: 0 });
const input = ref('');
const sending = ref(false);
const bubbles = ref<Bubble[]>([]);
const scrollInto = ref('');
const mood = ref<PetMood>('idle');
const inputFocused = ref(false);
const tapLine = ref('');
let moodTimer: ReturnType<typeof setTimeout> | null = null;
let tapTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;

const TAP_LINES = ['嗯？', '我在呢', '怎么啦', '戳我干嘛'];

/** 鼠标在页面上时角色自己会跟着看；输入框聚焦时改成低头看键盘 */
const gaze = computed(() => (inputFocused.value ? { x: 0, y: 0.9 } : null));

function onPetTap(): void {
  if (tapTimer) clearTimeout(tapTimer);
  tapLine.value = TAP_LINES[Math.floor(Math.random() * TAP_LINES.length)];
  tapTimer = setTimeout(() => {
    tapLine.value = '';
    tapTimer = null;
  }, 1800);
}

/** 回答说完、出错后过几秒回到待机，别一直点头或一直抖 */
function setMood(next: PetMood, backToIdleAfter = 0): void {
  if (moodTimer) {
    clearTimeout(moodTimer);
    moodTimer = null;
  }
  mood.value = next;
  if (backToIdleAfter > 0) {
    moodTimer = setTimeout(() => {
      mood.value = 'idle';
      moodTimer = null;
    }, backToIdleAfter);
  }
}

const hint = computed(() => {
  if (mood.value === 'thinking') return '正在翻库存…';
  if (tapLine.value) return tapLine.value;
  if (mood.value === 'error') return '没答上来，再问一次试试';
  if (mood.value === 'speaking') return '找到了';
  return bubbles.value.length ? '在呢' : '我守着你的库存';
});

onMounted(async () => {
  try {
    await store.init();
    await persona.load();
    weekly.value = await loadWeeklyStats();
  } catch (err) {
    console.error(err);
  }
  syncTitle();
  if (props.preset) send(props.preset);
});

// 设置页改完名字回来，标题跟着换
watch(
  () => persona.name,
  () => syncTitle(),
);

function syncTitle(): void {
  uni.setNavigationBarTitle({ title: persona.name });
}

onUnmounted(() => {
  if (moodTimer) clearTimeout(moodTimer);
  if (tapTimer) clearTimeout(tapTimer);
  moodTimer = null;
  tapTimer = null;
});

function scrollToBottom(): void {
  void nextTick(() => {
    scrollInto.value = bubbles.value[bubbles.value.length - 1]?.id ?? '';
  });
}

/** 发给模型的上下文：只取这次提问之前的成功对话，刚问的这句由 question 单独传 */
function historyBefore(replyId: string, question: string): ChatTurn[] {
  const index = bubbles.value.findIndex((bubble) => bubble.id === replyId);
  const turns = bubbles.value
    .slice(0, index < 0 ? bubbles.value.length : index)
    .filter((bubble) => bubble.state === undefined)
    .map<ChatTurn>((bubble) => ({ role: bubble.role, text: bubble.text }));
  // 当前问题已经作为 prompt 发出去了，历史里再带一遍会重复
  const last = turns[turns.length - 1];
  if (last && last.role === 'user' && last.text === question) turns.pop();
  return turns.slice(-16);
}

async function askInto(question: string, replyId: string): Promise<void> {
  sending.value = true;
  setMood('thinking');
  try {
    const answer = await askAssistant(
      question,
      historyBefore(replyId, question),
      store.items,
      weekly.value,
      persona.toPersona(),
    );
    patch(replyId, { text: answer, state: undefined });
    setMood('speaking', 2400);
  } catch (err) {
    patch(replyId, {
      text: err instanceof Error ? err.message : `${persona.name}出错了，稍后再问`,
      state: 'error',
    });
    setMood('error', 2800);
  } finally {
    sending.value = false;
    scrollToBottom();
  }
}

/** 必须通过 bubbles.value 里的代理改，直接改 push 进去的原始对象不会触发渲染 */
function patch(id: string, next: { text: string; state?: 'pending' | 'error' }): void {
  const index = bubbles.value.findIndex((bubble) => bubble.id === id);
  if (index < 0) return;
  bubbles.value[index].text = next.text;
  bubbles.value[index].state = next.state;
}

function send(preset?: string): void {
  const question = (preset ?? input.value).trim();
  if (!question || sending.value) return;
  input.value = '';
  const user: Bubble = { id: `m${++seq}`, role: 'user', text: question };
  const reply: Bubble = {
    id: `m${++seq}`,
    role: 'assistant',
    text: '正在翻库存…',
    state: 'pending',
    question,
  };
  bubbles.value.push(user, reply);
  scrollToBottom();
  void askInto(question, reply.id);
}

function retry(reply: Bubble): void {
  if (sending.value || !reply.question) return;
  patch(reply.id, { text: '正在翻库存…', state: 'pending' });
  scrollToBottom();
  void askInto(reply.question, reply.id);
}

/** 输入框左边的加号：拍包装入库 */
function openCapture(): void {
  uni.navigateTo({ url: '/pages/capture/index' });
}
</script>

<template>
  <view class="companion">
    <!-- 角色占上半屏，聊天的第一行从它脚边浮上来 -->
    <view :class="['stage', bubbles.length ? 'stage--compact' : '']">
      <Pet3D
        :weight="store.weight"
        :active="props.active"
        :mood="mood"
        :gaze="gaze"
        @tap="onPetTap"
      />
      <view class="stage__plate">
        <view :class="['stage__dot', mood === 'thinking' ? 'stage__dot--busy' : '']"></view>
        <text class="stage__name">{{ persona.name }}</text>
        <text class="stage__hint">{{ hint }}</text>
      </view>
    </view>

    <view class="chat-wrap">
      <scroll-view
        class="chat"
        scroll-y
        :scroll-into-view="scrollInto"
        :scroll-with-animation="true"
      >
        <view class="chat__inner">
          <view v-if="!bubbles.length" class="intro">
            <view class="intro__title">问{{ persona.name }}点什么</view>
            <view class="intro__desc">库存都在你手机上，我只负责查和答。</view>
            <view class="intro__chips">
              <view v-for="item in SUGGESTIONS" :key="item" class="chip" @click="send(item)">
                {{ item }}
              </view>
            </view>
          </view>

          <view
            v-for="bubble in bubbles"
            :id="bubble.id"
            :key="bubble.id"
            :class="['row', bubble.role === 'user' ? 'row--user' : 'row--bot']"
          >
            <view
              :class="[
                'bubble',
                bubble.role === 'user' ? 'bubble--user' : 'bubble--bot',
                bubble.state === 'error' ? 'bubble--error' : '',
              ]"
            >
              <view v-if="bubble.state === 'pending'" class="typing">
                <view class="typing__dot"></view>
                <text>正在翻库存…</text>
              </view>
              <template v-else>
                <text class="bubble__text">{{ bubble.text }}</text>
                <text v-if="bubble.state === 'error'" class="bubble__retry" @click="retry(bubble)">
                  重试
                </text>
              </template>
            </view>
          </view>

          <view class="chat__pad"></view>
        </view>
      </scroll-view>
    </view>

    <view class="composer">
      <input
        v-model="input"
        class="composer__input"
        :placeholder="`问问${persona.name}库存…`"
        confirm-type="send"
        :disabled="sending"
        @focus="inputFocused = true"
        @blur="inputFocused = false"
        @confirm="send()"
      />
      <view
        :class="['composer__send', !input.trim() || sending ? 'composer__send--off' : '']"
        @click="send()"
      >
        发送
      </view>
    </view>

    <!-- 拍照识图：沿用库存页原来的右下角悬浮加号 -->
    <view class="fab" @click="openCapture">+</view>
  </view>
</template>

<style>
.companion {
  position: relative;
  display: flex;
  flex-direction: column;
  /* H5 的 100vh 含导航栏和 tabBar，减掉才是真正可用的高度，否则输入框会被裁掉 */
  height: calc(100vh - var(--window-top, 0px) - var(--window-bottom, 0px));
  box-sizing: border-box;
  overflow: hidden;
  background:
    radial-gradient(80% 46% at 50% 6%, rgba(255, 255, 255, 0.95) 0%, rgba(255, 255, 255, 0) 76%),
    radial-gradient(120% 52% at 50% 44%, #f6e5bd 0%, rgba(246, 229, 189, 0) 78%),
    linear-gradient(180deg, #faf1dc 0%, #fdf6e6 58%);
}

.stage {
  position: relative;
  flex: 0 0 46%;
  min-height: 0;
  transition: flex-basis 0.35s ease;
}

/* 开始聊之后角色缩一点，给气泡让地方 */
.stage--compact {
  flex-basis: 33%;
}

.stage__plate {
  position: absolute;
  left: 50%;
  bottom: 26rpx;
  display: flex;
  align-items: center;
  padding: 10rpx 24rpx;
  border-radius: 999rpx;
  background: rgba(255, 255, 255, 0.78);
  box-shadow: 0 4rpx 20rpx rgba(96, 72, 30, 0.07);
  transform: translateX(-50%);
  white-space: nowrap;
}

.stage__dot {
  width: 12rpx;
  height: 12rpx;
  margin-right: 12rpx;
  border-radius: 50%;
  background: #9a6514;
}

.stage__dot--busy {
  animation: pulse 1s infinite ease-in-out;
}

.stage__name {
  font-size: 26rpx;
  font-weight: 600;
  color: #3a2b16;
}

.stage__hint {
  margin-left: 14rpx;
  font-size: 23rpx;
  color: #7a633f;
}

.chat-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  margin-top: -44rpx;
  z-index: 2;
  /* 顶部透明，让气泡像是从角色脚边浮出来 */
  background: linear-gradient(
    180deg,
    rgba(253, 246, 230, 0) 0%,
    rgba(253, 246, 230, 0.92) 10%,
    #fdf6e6 24%
  );
}

.chat {
  height: 100%;
}

.chat__inner {
  padding: 40rpx 24rpx 0;
}

.chat__pad {
  /* 给右下角悬浮加号留出位置，最后一条消息不会被挡住 */
  height: 150rpx;
}

.intro {
  padding: 0 8rpx 12rpx;
}

.intro__title {
  font-size: 34rpx;
  font-weight: 600;
  color: #3a2b16;
}

.intro__desc {
  margin-top: 12rpx;
  font-size: 24rpx;
  line-height: 1.7;
  color: #7a633f;
}

.intro__chips {
  display: flex;
  flex-wrap: wrap;
  margin-top: 26rpx;
}

.chip {
  margin: 0 16rpx 16rpx 0;
  padding: 14rpx 24rpx;
  border-radius: 999rpx;
  background: #ffffff;
  color: #9a6514;
  font-size: 24rpx;
  box-shadow: 0 2rpx 12rpx rgba(96, 72, 30, 0.05);
}

.row {
  display: flex;
  margin-bottom: 20rpx;
}

.row--user {
  justify-content: flex-end;
}

.row--bot {
  justify-content: flex-start;
}

.bubble {
  max-width: 78%;
  padding: 20rpx 26rpx;
  border-radius: 24rpx;
  font-size: 27rpx;
  line-height: 1.6;
}

.bubble--user {
  background: #9a6514;
  color: #ffffff;
  border-bottom-right-radius: 8rpx;
}

.bubble--bot {
  background: #ffffff;
  color: #3a2b16;
  border-bottom-left-radius: 8rpx;
  box-shadow: 0 2rpx 12rpx rgba(96, 72, 30, 0.06);
}

.bubble--error {
  background: #fbeae8;
  color: #b8433a;
}

.bubble__text {
  white-space: pre-wrap;
  word-break: break-word;
}

.bubble__retry {
  display: inline-block;
  margin-top: 12rpx;
  color: #b8433a;
  font-size: 24rpx;
  text-decoration: underline;
}

.typing {
  display: flex;
  align-items: center;
  color: #826b47;
  font-size: 26rpx;
}

.typing__dot {
  width: 14rpx;
  height: 14rpx;
  margin-right: 14rpx;
  border-radius: 50%;
  background: #9a6514;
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

.composer {
  display: flex;
  align-items: center;
  padding: 16rpx 24rpx calc(16rpx + env(safe-area-inset-bottom));
  background: #fdf6e6;
}

/* 拍照入库：右下角悬浮加号，和原来库存页的位置一致 */
.fab {
  position: absolute;
  right: 40rpx;
  bottom: calc(150rpx + env(safe-area-inset-bottom));
  width: 104rpx;
  height: 104rpx;
  border-radius: 50%;
  background: #3a2b16;
  color: #ffffff;
  font-size: 56rpx;
  font-weight: 300;
  line-height: 100rpx;
  text-align: center;
  box-shadow: 0 12rpx 28rpx rgba(58, 43, 22, 0.22);
  z-index: 10;
}

.composer__input {
  /* uni-app H5 的 input 自带 width:100%，压一下免得长占位文案挤掉发送按钮 */
  flex: 1 1 0;
  width: auto;
  min-width: 0;
  height: 84rpx;
  padding: 0 28rpx;
  box-sizing: border-box;
  border-radius: 999rpx;
  background: #ffffff;
  font-size: 28rpx;
}

.composer__send {
  margin-left: 16rpx;
  padding: 0 34rpx;
  height: 84rpx;
  line-height: 84rpx;
  border-radius: 999rpx;
  background: #3a2b16;
  color: #ffffff;
  font-size: 28rpx;
}

.composer__send--off {
  opacity: 0.35;
}
</style>
