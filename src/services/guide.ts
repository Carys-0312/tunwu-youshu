/**
 * 新用户引导：只在本机记一次，不跟随账号同步。
 *
 * 用户用返回手势退出时也算看过，避免每次进「管家」tab 都弹；
 * 想重看从「我的 → 关于 → 新手指南」进入。
 */
const GUIDE_DONE_KEY = 'guide_v1_done';

export function isGuideDone(): boolean {
  try {
    return uni.getStorageSync(GUIDE_DONE_KEY) === '1';
  } catch {
    // 存储不可用时不要反复弹引导
    return true;
  }
}

export function markGuideDone(): void {
  try {
    uni.setStorageSync(GUIDE_DONE_KEY, '1');
  } catch {
    // 忽略：存储失败最多下次再弹一次
  }
}

export function openGuide(): void {
  uni.navigateTo({
    url: '/pages/guide/index',
    fail: () => {
      uni.showToast({ title: '引导页打开失败', icon: 'none' });
    },
  });
}
