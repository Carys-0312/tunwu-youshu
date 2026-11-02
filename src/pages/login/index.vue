<script setup lang="ts">
import { ref } from 'vue';
import { onLoad } from '@dcloudio/uni-app';
import { login, register } from '@/services/auth';
import { runAutoSync } from '@/services/auto-sync';

type Mode = 'login' | 'register';

const mode = ref<Mode>('login');
const username = ref('');
const password = ref('');
const confirm = ref('');
const displayName = ref('');
const busy = ref(false);
const error = ref('');

onLoad((query) => {
  if (query?.mode === 'register') mode.value = 'register';
});

function switchMode(next: Mode): void {
  if (busy.value || mode.value === next) return;
  mode.value = next;
  error.value = '';
  confirm.value = '';
}

function goBack(): void {
  const pages = getCurrentPages();
  if (pages.length > 1) uni.navigateBack();
  else uni.switchTab({ url: '/pages/profile/index' });
}

async function submit(): Promise<void> {
  if (busy.value) return;
  error.value = '';

  const name = username.value.trim();
  if (!name) {
    error.value = '请填写用户名';
    return;
  }
  if (!password.value) {
    error.value = '请填写密码';
    return;
  }
  if (mode.value === 'register') {
    if (!/^[A-Za-z0-9_]{3,24}$/.test(name)) {
      error.value = '用户名用 3-24 位字母、数字或下划线';
      return;
    }
    if (password.value.length < 8) {
      error.value = '密码至少 8 位';
      return;
    }
    if (password.value !== confirm.value) {
      error.value = '两次输入的密码不一致';
      return;
    }
  }

  busy.value = true;
  try {
    const session = mode.value === 'register'
      ? await register(name, password.value, displayName.value.trim())
      : await login(name, password.value);
    uni.showToast({
      title: mode.value === 'register' ? '注册成功' : '登录成功',
      icon: 'success',
    });

    // 登录后后台对一次同步：新设备会把服务器数据拉回来，本机有改动则推上去
    void runAutoSync({ checkRemote: true });

    // 只有刚注册的新账号先进「初见小松鼠」；老用户登录直接回主页
    if (mode.value === 'register') {
      setTimeout(() => {
        uni.redirectTo({ url: '/pages/onboarding/index' });
      }, 500);
      return;
    }
    setTimeout(goBack, 500);
  } catch (err) {
    error.value = err instanceof Error ? err.message : '操作失败，请重试';
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <view class="page login-page">
    <view class="hero">
      <view class="hero__logo">囤</view>
      <view class="hero__title">{{ mode === 'login' ? '登录囤物有数' : '创建账号' }}</view>
      <view class="hero__sub">登录后可在多台设备间同步库存；新注册的账号会先认识一下你的小松鼠。</view>
    </view>

    <view class="tabs">
      <view :class="['tab', mode === 'login' ? 'tab--on' : '']" @click="switchMode('login')">登录</view>
      <view :class="['tab', mode === 'register' ? 'tab--on' : '']" @click="switchMode('register')">注册</view>
    </view>

    <view class="card form">
      <view class="field">
        <text class="field__label">用户名</text>
        <input
          v-model="username"
          class="field__input"
          placeholder="3-24 位字母、数字或下划线"
          :maxlength="24"
          autocomplete="username"
        />
      </view>

      <view v-if="mode === 'register'" class="field">
        <text class="field__label">昵称（可选）</text>
        <input v-model="displayName" class="field__input" placeholder="不填就用用户名" :maxlength="24" />
      </view>

      <view class="field">
        <text class="field__label">密码</text>
        <input
          v-model="password"
          class="field__input"
          password
          placeholder="至少 8 位"
          :maxlength="72"
          autocomplete="current-password"
        />
      </view>

      <view v-if="mode === 'register'" class="field">
        <text class="field__label">确认密码</text>
        <input
          v-model="confirm"
          class="field__input"
          password
          placeholder="再输一次"
          :maxlength="72"
          autocomplete="new-password"
        />
      </view>
    </view>

    <view v-if="error" class="error">{{ error }}</view>

    <view :class="['submit', busy ? 'submit--busy' : '']" @click="submit">
      {{ busy ? '请稍候…' : mode === 'login' ? '登录' : '注册' }}
    </view>

    <view class="guest" @click="goBack">先不登录，继续使用本地功能</view>

    <view class="tips">
      账号只用于同步。密码在服务端用 BCrypt 哈希保存，不会明文存储。
    </view>
  </view>
</template>

<style>
.login-page {
  padding-bottom: 80rpx;
}

.hero {
  text-align: center;
  padding: 36rpx 20rpx 28rpx;
}

.hero__logo {
  width: 112rpx;
  height: 112rpx;
  margin: 0 auto 24rpx;
  border-radius: 32rpx;
  background: #9a6514;
  color: #ffffff;
  font-size: 52rpx;
  line-height: 112rpx;
  box-shadow: 0 12rpx 28rpx rgba(154, 101, 20, 0.22);
}

.hero__title {
  font-size: 38rpx;
  font-weight: 600;
  color: #3a2b16;
}

.hero__sub {
  margin-top: 14rpx;
  padding: 0 30rpx;
  color: #826b47;
  font-size: 23rpx;
  line-height: 1.6;
}

.tabs {
  display: flex;
  margin: 8rpx 0 20rpx;
  padding: 8rpx;
  border-radius: 999rpx;
  background: #f3e4c6;
}

.tab {
  flex: 1;
  text-align: center;
  padding: 16rpx 0;
  border-radius: 999rpx;
  color: #7a633f;
  font-size: 27rpx;
}

.tab--on {
  background: #ffffff;
  color: #9a6514;
  font-weight: 600;
  box-shadow: 0 4rpx 14rpx rgba(58, 43, 22, 0.08);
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

.field__label {
  font-size: 24rpx;
  color: #826b47;
}

.field__input {
  margin-top: 10rpx;
  font-size: 30rpx;
  height: 44rpx;
  line-height: 44rpx;
}

.error {
  margin: 20rpx 8rpx 0;
  padding: 16rpx 20rpx;
  border-radius: 16rpx;
  background: #fbe9e4;
  color: #b8433a;
  font-size: 23rpx;
  line-height: 1.5;
}

.submit {
  margin-top: 32rpx;
  padding: 28rpx 0;
  border-radius: 999rpx;
  background: #3a2b16;
  color: #ffffff;
  text-align: center;
  font-size: 30rpx;
  box-shadow: 0 12rpx 28rpx rgba(58, 43, 22, 0.18);
}

.submit--busy {
  opacity: 0.6;
}

.guest {
  margin-top: 28rpx;
  text-align: center;
  color: #7a633f;
  font-size: 24rpx;
  text-decoration: underline;
}

.tips {
  margin-top: 44rpx;
  padding: 0 24rpx;
  text-align: center;
  color: #a08a5f;
  font-size: 21rpx;
  line-height: 1.7;
}
</style>
