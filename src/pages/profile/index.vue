<script setup lang="ts">
import { computed, ref } from 'vue';
import { onShow } from '@dcloudio/uni-app';
import { useInventoryStore } from '@/stores/inventory';
import { usePersonaStore } from '@/stores/persona';
import { personalityLabel } from '@/constants/personality';
import { applyBackup, exportBackup, parseBackup, readBackupText, type BackupFile } from '@/services/backup';
import {
  loadReminderSettings,
  notificationPermissionState,
  requestNotificationPermission,
  runReminderCheck,
  saveReminderSettings,
  scheduleLocalReminders,
  type ReminderSettings,
} from '@/services/reminders';
import {
  applySnapshot,
  fetchSyncStatus,
  pullSnapshot,
  pushSnapshot,
  type SyncStatus,
} from '@/services/sync';
import { fetchMe, getSession, logout, type AuthSession } from '@/services/auth';
import { rememberSync, runAutoSync } from '@/services/auto-sync';

const store = useInventoryStore();
const persona = usePersonaStore();
const engine = ref('IndexedDB');
const busy = ref('');
const settings = ref<ReminderSettings | null>(null);
const perm = ref(notificationPermissionState());
const LEAD_CHOICES = [30, 7, 3, 1];
const syncInfo = ref<SyncStatus | null>(null);
const syncBusy = ref('');
const syncError = ref('');
const session = ref<AuthSession | null>(getSession());
const loggedIn = computed(() => !!session.value);

// 「数据与同步」默认不显示给用户，连点「关于」5 次才打开，方便自己调试
const syncDebug = ref(false);
const versionTaps = ref(0);
let versionTapTimer: ReturnType<typeof setTimeout> | null = null;

const syncSummary = computed(() => {
  if (!loggedIn.value) return '登录后可同步';
  if (!syncInfo.value) return syncError.value ? '连不上服务' : '—';
  const counts = syncInfo.value.counts;
  return `物品 ${counts.item ?? 0} · 批次 ${counts.batch ?? 0} · 流水 ${counts.consumption ?? 0}`;
});

/** 调试用：确认打出来的包里到底有没有本地推送能力 */
const pushDebug = computed(() => {
  // #ifdef APP-PLUS
  const plus = (globalThis as any).plus;
  if (!plus?.push?.createMessage) return '不可用（打包没带 Push 模块）';
  return perm.value === 'granted' ? '可用 · 通知已开' : '可用 · 通知未开';
  // #endif
  // #ifdef H5
  return perm.value === 'granted' ? '浏览器通知已开' : '浏览器通知未开';
  // #endif
  return '未知';
});

try {
  const info = uni.getSystemInfoSync();
  engine.value = info.uniPlatform === 'web' ? 'IndexedDB' : 'SQLite';
} catch {
  // 取不到平台信息时按 H5 处理
}

const isH5 = computed(() => engine.value === 'IndexedDB');

const personaSummary = computed(
  () => `${persona.name} · ${personalityLabel(persona.personality)}`,
);

const pendingCount = computed(
  () => store.shopping.filter((s) => s.status === 'pending').length,
);

function openPersonaSettings(): void {
  uni.navigateTo({ url: '/pages/pet-settings/index' });
}

onShow(async () => {
  session.value = getSession();
  // 先等本地库就绪，再读提醒设置，否则冷启动时会读不到
  try {
    await store.init();
  } catch (err) {
    console.error(err);
  }
  persona.load().catch(() => {
    // 读不到就用默认设定，不影响「我的」页其他功能
  });
  try {
    settings.value = await loadReminderSettings();
  } catch (err) {
    console.error(err);
  }
  perm.value = notificationPermissionState();
  if (syncDebug.value) void loadSyncStatus();
  void refreshSession();
  // 进「我的」顺便让后台对一次账（有冷却，不会每次都请求）
  void runAutoSync({ checkRemote: true });
});

function tapVersion(): void {
  versionTaps.value += 1;
  if (versionTapTimer) clearTimeout(versionTapTimer);
  versionTapTimer = setTimeout(() => {
    versionTaps.value = 0;
  }, 1500);
  if (versionTaps.value < 5) return;

  if (versionTapTimer) clearTimeout(versionTapTimer);
  versionTapTimer = null;
  versionTaps.value = 0;
  syncDebug.value = !syncDebug.value;
  if (syncDebug.value) void loadSyncStatus();
  uni.showToast({
    title: syncDebug.value ? '同步面板已打开' : '同步面板已关闭',
    icon: 'none',
  });
}

/** 拉一次最新账号资料，别的设备改过头像 / 昵称时这里也能跟上 */
async function refreshSession(): Promise<void> {
  if (!loggedIn.value) return;
  try {
    await fetchMe();
  } catch {
    // 离线时继续用本机缓存的账号信息
    return;
  }
  session.value = getSession();
}

async function loadSyncStatus(): Promise<void> {
  if (!loggedIn.value) {
    syncInfo.value = null;
    syncError.value = '';
    return;
  }
  try {
    syncInfo.value = await fetchSyncStatus();
    syncError.value = '';
  } catch (err) {
    syncInfo.value = null;
    session.value = getSession();
    syncError.value = err instanceof Error ? err.message : '连不上同步服务';
  }
}

function openLogin(mode: 'login' | 'register' = 'login'): void {
  uni.navigateTo({ url: `/pages/login/index?mode=${mode}` });
}

function openAccount(): void {
  if (!loggedIn.value) {
    openLogin('login');
    return;
  }
  uni.navigateTo({ url: '/pages/account/index' });
}

function doLogout(): void {
  uni.showModal({
    title: '退出登录',
    content: '退出后本机数据仍然保留，但不会再把数据同步到这个账号。',
    confirmText: '退出',
    success: (res) => {
      if (!res.confirm) return;
      logout();
      session.value = null;
      syncInfo.value = null;
      syncError.value = '';
      uni.showToast({ title: '已退出登录', icon: 'none' });
    },
  });
}

function formatSyncTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function askConfirm(title: string, content: string, confirmText: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    uni.showModal({
      title,
      content,
      confirmText,
      confirmColor: '#b8433a',
      success: (res) => resolve(Boolean(res.confirm)),
      fail: () => resolve(false),
    });
  });
}

async function pushToServer(force = false): Promise<void> {
  if (!loggedIn.value) {
    openLogin('login');
    return;
  }
  if (syncBusy.value) return;
  syncBusy.value = 'push';
  try {
    await store.init();
    const result = await pushSnapshot(force);
    syncInfo.value = result;
    syncError.value = '';
    void rememberSync(result.revision);
    const total = Object.values(result.counts).reduce((sum, count) => sum + Number(count), 0);
    uni.showToast({ title: `已同步 ${total} 行`, icon: 'none' });
  } catch (err) {
    const message = err instanceof Error ? err.message : '同步失败';
    if (!force && message.includes('force=true')) {
      syncBusy.value = '';
      const ok = await askConfirm('覆盖服务器数据？', '服务器上已经有数据，这次推送会整份替换。', '覆盖');
      if (ok) await pushToServer(true);
      return;
    }
    syncError.value = message;
    if (!getSession()) {
      session.value = null;
      syncInfo.value = null;
    }
    uni.showModal({ title: '同步失败', content: message, showCancel: false });
  } finally {
    syncBusy.value = '';
  }
}

async function restoreFromServer(): Promise<void> {
  if (!loggedIn.value) {
    openLogin('login');
    return;
  }
  if (syncBusy.value) return;
  syncBusy.value = 'pull';
  try {
    await store.init();
    const snapshot = await pullSnapshot();
    const itemCount = snapshot.data.item?.length ?? 0;
    const batchCount = snapshot.data.batch?.length ?? 0;
    const shoppingCount = snapshot.data.shopping_item?.length ?? 0;
    const ok = await askConfirm(
      '用服务器数据覆盖本机？',
      `快照时间：${snapshot.syncedAt ? formatSyncTime(snapshot.syncedAt) : '未知'}\n`
        + `物品 ${itemCount} 种 · 批次 ${batchCount} 个 · 待购 ${shoppingCount} 条\n\n`
        + '本机现有数据会被替换，建议先导出备份。',
      '覆盖',
    );
    if (!ok) return;

    await applySnapshot(snapshot);
    await store.refresh();
    // 管家设定也存在 schema_meta 里，恢复后要重新读一遍
    await persona.load(true);
    void rememberSync(snapshot.revision);
    uni.showToast({ title: '已从服务器恢复', icon: 'success' });
    await loadSyncStatus();
  } catch (err) {
    const message = err instanceof Error ? err.message : '恢复失败';
    if (!getSession()) {
      session.value = null;
      syncInfo.value = null;
    }
    uni.showModal({ title: '恢复失败', content: message, showCancel: false });
  } finally {
    syncBusy.value = '';
  }
}

async function persist(next: ReminderSettings): Promise<void> {
  settings.value = next;
  try {
    await saveReminderSettings(next);
    // 开关或提前天数变了，App 端未来几天的本地通知跟着重排
    void scheduleLocalReminders(store.items);
  } catch (err) {
    console.error(err);
    uni.showToast({ title: '保存失败', icon: 'none' });
  }
}

function toggleEnabled(e: any): void {
  if (!settings.value) return;
  void persist({ ...settings.value, enabled: Boolean(e.detail.value) });
}

function toggleQuiet(e: any): void {
  if (!settings.value) return;
  void persist({ ...settings.value, quiet: Boolean(e.detail.value) });
}

function toggleLead(day: number): void {
  if (!settings.value) return;
  const has = settings.value.leadDays.includes(day);
  const leadDays = has
    ? settings.value.leadDays.filter((value) => value !== day)
    : [...settings.value.leadDays, day].sort((a, b) => b - a);
  void persist({ ...settings.value, leadDays });
}

async function allowNotify(): Promise<void> {
  const ok = await requestNotificationPermission();
  perm.value = notificationPermissionState();
  if (ok) {
    // 拿到权限后立刻把未来几天的提醒排上
    void scheduleLocalReminders(store.items);
    uni.showToast({ title: '已允许通知', icon: 'none' });
    return;
  }
  // #ifdef APP-PLUS
  uni.showModal({
    title: '通知没有打开',
    content: '去系统设置里允许「囤物有数」发送通知，临期提醒才能弹出来。',
    confirmText: '去设置',
    success: (res) => {
      if (res.confirm && typeof (uni as any).openAppAuthorizeSetting === 'function') {
        (uni as any).openAppAuthorizeSetting();
      }
    },
  });
  // #endif
  // #ifndef APP-PLUS
  uni.showToast({ title: '没有拿到通知权限', icon: 'none' });
  // #endif
}

async function checkNow(): Promise<void> {
  try {
    await store.init();
    const result = await runReminderCheck(store.items, true);
    const message = result.sent
      ? `已提醒 ${result.due.length} 件：${result.due.map((row) => row.item.name).join('、')}`
      : result.reason === 'empty'
        ? '今天没有到提醒天数的物品'
        : result.reason === 'already'
          ? '今天已经提醒过了'
          : result.reason === 'scheduled'
            ? '今天已经排好系统通知，到点会弹出来'
            : result.reason === 'off'
              ? '临期提醒开关是关的'
              : result.reason === 'no-permission'
                ? '系统没有给通知权限，先在下面允许通知'
                : '暂时没有可发的内容';
    uni.showModal({ title: '提醒检查', content: message, showCancel: false, confirmText: '知道了' });
  } catch (err) {
    console.error(err);
    uni.showToast({ title: '检查失败', icon: 'none' });
  }
}

function resetDemo(): void {
  uni.showModal({
    title: '重置演示数据',
    content: '会清空本机现有数据，并恢复成初始假数据。确定继续吗？',
    confirmText: '重置',
    confirmColor: '#b8433a',
    success: async (res) => {
      if (!res.confirm) return;
      try {
        await store.resetDemoData();
        uni.showToast({ title: '已恢复演示数据', icon: 'none' });
      } catch (err) {
        console.error(err);
        uni.showToast({ title: '重置失败', icon: 'none' });
      }
    },
  });
}

function countsLine(counts: Record<string, number>): string {
  return `物品 ${counts.item ?? 0} 种 · 批次 ${counts.batch ?? 0} 个 · 待购 ${counts.shopping_item ?? 0} 条`;
}

async function exportData(): Promise<void> {
  if (busy.value) return;
  busy.value = 'export';
  try {
    await store.init();
    const result = await exportBackup();
    const summary = countsLine(result.counts);

    if (isH5.value) {
      uni.showToast({ title: `已下载 ${result.fileName}`, icon: 'none' });
      return;
    }

    uni.showModal({
      title: '已导出',
      content: `${result.fileName}\n${summary}\n\n路径：${result.path}\n\n从文件管理器把这个文件复制出去，就是一份完整备份。`,
      showCancel: false,
      confirmText: '知道了',
    });
  } catch (err) {
    console.error(err);
    uni.showModal({
      title: '导出失败',
      content: err instanceof Error ? err.message : '未知错误',
      showCancel: false,
    });
  } finally {
    busy.value = '';
  }
}

async function importData(): Promise<void> {
  if (busy.value) return;
  busy.value = 'import';

  let file: BackupFile;
  try {
    await store.init();
    file = parseBackup(await readBackupText());
  } catch (err) {
    busy.value = '';
    // 用户自己取消选择，不弹错误提示
    if (err instanceof Error && err.message.includes('已取消')) return;

    console.error(err);
    uni.showModal({
      title: '恢复失败',
      content: err instanceof Error ? err.message : '这个备份文件读不了',
      showCancel: false,
    });
    return;
  }

  const when = file.exported_at
    ? new Date(file.exported_at).toLocaleString('zh-CN', { hour12: false })
    : '未知';

  uni.showModal({
    title: '覆盖本机数据？',
    content: `备份时间：${when}\n${countsLine(file.counts)}\n\n恢复会清空并替换这台设备上的全部数据，确定继续吗？`,
    confirmText: '覆盖',
    confirmColor: '#b8433a',
    success: async (res) => {
      if (!res.confirm) {
        busy.value = '';
        return;
      }
      try {
        await applyBackup(file);
        await store.refresh();
        await persona.load(true);
        uni.showToast({ title: '已恢复', icon: 'success' });
      } catch (err) {
        console.error(err);
        uni.showModal({
          title: '恢复失败',
          content: err instanceof Error ? err.message : '写入本机数据库失败',
          showCancel: false,
        });
      } finally {
        busy.value = '';
      }
    },
    fail: () => {
      busy.value = '';
    },
  });
}
</script>

<template>
  <view class="page">
    <view class="section-title">
      <text>账号</text>
    </view>
    <view class="card account" @click="openAccount">
      <template v-if="session">
        <view class="account__row">
          <image
            v-if="session.user.avatar"
            class="account__avatar"
            :src="session.user.avatar"
            mode="aspectFill"
          />
          <view v-else class="account__avatar">
            {{ (session.user.displayName || session.user.username).slice(0, 1) }}
          </view>
          <view class="account__info">
            <view class="account__name">{{ session.user.displayName || session.user.username }}</view>
            <view class="account__sub">@{{ session.user.username }}</view>
          </view>
          <text class="account__arrow">›</text>
        </view>
      </template>
      <template v-else>
        <view class="account__row">
          <view class="account__avatar account__avatar--guest">囤</view>
          <view class="account__info">
            <view class="account__name">当前是访客模式</view>
            <view class="account__sub">本地功能全部可用，登录只用于多设备同步</view>
          </view>
        </view>
        <view class="account__actions">
          <view class="account__btn account__btn--main" @click.stop="openLogin('login')">登录</view>
          <view class="account__btn" @click.stop="openLogin('register')">注册</view>
        </view>
      </template>
    </view>

    <view class="section-title">
      <text>管家</text>
      <text class="muted">名字和性格都能改</text>
    </view>
    <view class="card" @click="openPersonaSettings">
      <view class="action">
        <text>我的管家</text>
        <view class="persona-entry">
          <text class="persona-entry__value">{{ personaSummary }}</text>
          <text class="persona-entry__arrow">›</text>
        </view>
      </view>
      <view class="persona-note">
        换名字、换性格后，问答的语气会跟着变；设定随备份和同步一起走。
      </view>
    </view>

    <view v-if="syncDebug" class="section-title">
      <text>数据与同步</text>
      <text class="muted">
        {{ !loggedIn ? '登录后可用' : syncInfo ? `revision ${syncInfo.revision}` : '未连接' }}
      </text>
    </view>
    <view v-if="syncDebug" class="card">
      <view class="kv">
        <text class="kv__k">本机数据</text>
        <text class="kv__v">物品 {{ store.items.length }} 种 · 待购 {{ pendingCount }} 条</text>
      </view>
      <view class="kv">
        <text class="kv__k">本地推送</text>
        <text class="kv__v">{{ pushDebug }}</text>
      </view>
      <view v-if="!loggedIn" class="sync-login">
        <text class="sync-login__text">访客模式：数据只保存在这台设备上。登录后可同步到服务器，换机时恢复。</text>
        <view class="sync-login__btn" @click="openLogin('login')">去登录</view>
      </view>
      <template v-else>
        <view class="kv">
          <text class="kv__k">最近同步</text>
          <text class="kv__v">
            {{ syncInfo && syncInfo.syncedAt ? formatSyncTime(syncInfo.syncedAt) : '还没同步过' }}
          </text>
        </view>
        <view class="kv">
          <text class="kv__k">服务器数据</text>
          <text class="kv__v">{{ syncSummary }}</text>
        </view>
        <view v-if="syncError" class="sync-error">{{ syncError }}</view>
        <view class="action" @click="pushToServer(false)">
          <text>同步到服务器</text>
          <text class="action__hint">{{ syncBusy === 'push' ? '上传中…' : '推整份快照' }}</text>
        </view>
        <view class="action" @click="restoreFromServer">
          <text>从服务器恢复</text>
          <text class="action__hint">{{ syncBusy === 'pull' ? '读取中…' : '覆盖本机数据' }}</text>
        </view>
      </template>
    </view>

    <view class="section-title">
      <text>提醒</text>
      <text class="muted">免打扰 22:00–08:00</text>
    </view>
    <view v-if="settings" class="card">
      <view class="action">
        <text>临期提醒</text>
        <switch :checked="settings.enabled" color="#9a6514" @change="toggleEnabled" />
      </view>
      <view class="action action--stack">
        <text>提前天数</text>
        <view class="lead-days">
          <text
            v-for="day in LEAD_CHOICES"
            :key="day"
            :class="['lead-day', settings.leadDays.includes(day) ? 'lead-day--on' : '']"
            @click="toggleLead(day)"
          >
            {{ day }} 天
          </text>
        </view>
      </view>
      <view class="action">
        <text>夜间免打扰</text>
        <switch :checked="settings.quiet" color="#9a6514" @change="toggleQuiet" />
      </view>
      <view v-if="perm !== 'granted'" class="action" @click="allowNotify">
        <text>允许系统通知</text>
        <text class="action__hint">
          {{ perm === 'denied' ? (isH5 ? '已被浏览器拒绝' : '去系统设置开启') : perm === 'unsupported' ? '当前环境不支持' : '点这里授权' }}
        </text>
      </view>
      <view class="action" @click="checkNow">
        <text>立即检查</text>
        <text class="action__hint">看看今天该提醒什么</text>
      </view>
    </view>

    <view class="section-title">
      <text>备份与恢复</text>
      <text class="muted">换机前先导出</text>
    </view>
    <view class="card actions">
      <view class="action" @click="exportData">
        <text>导出备份</text>
        <text class="action__hint">{{ busy === 'export' ? '导出中…' : 'JSON 文件' }}</text>
      </view>
      <view class="action" @click="importData">
        <text>恢复备份</text>
        <text class="action__hint">{{ busy === 'import' ? '读取中…' : isH5 ? '选择文件' : '最近一次导出' }}</text>
      </view>
    </view>

    <view class="section-title" @click="tapVersion">
      <text>关于</text>
      <text class="muted">v0.1.0</text>
    </view>
    <view class="card actions">
      <view class="action">
        <text>囤物有数</text>
        <text class="action__hint">本地优先 · 可选账号</text>
      </view>
      <view class="action action--danger" @click="resetDemo">
        <text>重置演示数据</text>
        <text class="action__hint">仅用于演示</text>
      </view>
    </view>

    <view class="footnote">
      不登录也能本地使用；登录后可在多台设备间同步。卸载或换机前，请先导出备份。
    </view>

    <view v-if="loggedIn" class="logout-btn" @click="doLogout">退出登录</view>
  </view>
</template>

<style>
.account__row {
  display: flex;
  align-items: center;
  padding: 16rpx 0 20rpx;
}

.account__avatar {
  width: 116rpx;
  height: 116rpx;
  margin-right: 28rpx;
  border-radius: 40rpx;
  background: #9a6514;
  color: #ffffff;
  text-align: center;
  line-height: 116rpx;
  font-size: 46rpx;
  overflow: hidden;
}

.account__avatar--guest {
  background: #e8d5ae;
  color: #7a5110;
}

.account__info {
  flex: 1;
  min-width: 0;
}

.account__name {
  font-size: 38rpx;
  font-weight: 600;
  color: #3a2b16;
}

.account__sub {
  margin-top: 8rpx;
  font-size: 24rpx;
  color: #9a8055;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account__arrow {
  margin-left: 12rpx;
  color: #c2ae85;
  font-size: 44rpx;
  line-height: 1;
}

.logout-btn {
  margin-top: 36rpx;
  padding: 30rpx 0;
  border-radius: 24rpx;
  background: #ffffff;
  color: #b8433a;
  text-align: center;
  font-size: 30rpx;
  box-shadow: 0 2rpx 12rpx rgba(96, 72, 30, 0.05);
}

.account__actions {
  display: flex;
  padding-top: 14rpx;
}

.account__btn {
  flex: 1;
  padding: 24rpx 0;
  border-radius: 999rpx;
  background: #fdf6e6;
  color: #7a633f;
  text-align: center;
  font-size: 29rpx;
}

.account__btn + .account__btn {
  margin-left: 20rpx;
}

.account__btn--main {
  background: #3a2b16;
  color: #ffffff;
}

.sync-login {
  padding: 20rpx 0 8rpx;
}

.sync-login__text {
  display: block;
  color: #7a633f;
  font-size: 23rpx;
  line-height: 1.6;
}

.sync-login__btn {
  margin-top: 20rpx;
  padding: 18rpx 0;
  border-radius: 999rpx;
  background: #fdf4e4;
  color: #9a6514;
  text-align: center;
  font-size: 26rpx;
}

.kv {
  display: flex;
  justify-content: space-between;
  padding: 18rpx 0;
  font-size: 26rpx;
  border-bottom: 1rpx solid #f0e4ca;
}

.kv:last-child {
  border-bottom: none;
}

.kv__k {
  color: #826b47;
}

.actions {
  padding-top: 8rpx;
  padding-bottom: 8rpx;
}

.persona-entry {
  display: flex;
  align-items: center;
}

.persona-entry__value {
  font-size: 26rpx;
  color: #9a6514;
}

.persona-entry__arrow {
  margin-left: 10rpx;
  font-size: 34rpx;
  line-height: 1;
  color: #c2ae85;
}

.persona-note {
  padding: 4rpx 0 24rpx;
  font-size: 22rpx;
  line-height: 1.6;
  color: #9a8055;
}

.action {
  display: flex;
  justify-content: space-between;
  padding: 28rpx 0;
  font-size: 28rpx;
  border-bottom: 1rpx solid #f0e4ca;
}

.action:last-child {
  border-bottom: none;
}

.action--danger {
  color: #b8433a;
}

.sync-error {
  margin: 8rpx 0 4rpx;
  padding: 14rpx 18rpx;
  border-radius: 14rpx;
  background: #fbe9e4;
  color: #b8433a;
  font-size: 22rpx;
  line-height: 1.5;
}

.action--stack {
  flex-direction: column;
  align-items: flex-start;
}

.lead-days {
  display: flex;
  margin-top: 16rpx;
}

.lead-day {
  margin-right: 14rpx;
  padding: 8rpx 22rpx;
  border-radius: 999rpx;
  background: #fdf6e6;
  color: #7a633f;
  font-size: 23rpx;
}

.lead-day--on {
  background: #9a6514;
  color: #ffffff;
}

.action__hint {
  font-size: 22rpx;
  color: #9a8055;
}

.footnote {
  margin: 36rpx 12rpx 0;
  font-size: 22rpx;
  line-height: 1.7;
  color: #9a8055;
}
</style>
