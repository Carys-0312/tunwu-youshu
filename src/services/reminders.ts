import type { InventoryRow, Reminder } from '@/types/models';
import { addReminder, loadReminders, readMeta, writeMeta } from '@/db/repo';
import { addDays, daysFromToday, describeDays, todayISO } from '@/utils/date';

export interface ReminderSettings {
  enabled: boolean;
  /** 在这些「距到期天数」当天提醒 */
  leadDays: number[];
  /** 免打扰 22:00–08:00 */
  quiet: boolean;
}

const SETTINGS_KEY = 'remind_settings';
const LEAD_CHOICES = [30, 7, 3, 1];

const DEFAULTS: ReminderSettings = { enabled: true, leadDays: [7, 3, 1], quiet: true };

function makeId(): string {
  return `rem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export async function loadReminderSettings(): Promise<ReminderSettings> {
  const raw = await readMeta(SETTINGS_KEY);
  if (!raw) return { ...DEFAULTS, leadDays: [...DEFAULTS.leadDays] };

  try {
    const parsed = JSON.parse(raw) as Partial<ReminderSettings>;
    const leadDays = Array.isArray(parsed.leadDays)
      ? parsed.leadDays.map(Number).filter((day) => LEAD_CHOICES.includes(day))
      : [...DEFAULTS.leadDays];
    return {
      enabled: parsed.enabled ?? DEFAULTS.enabled,
      leadDays,
      quiet: parsed.quiet ?? DEFAULTS.quiet,
    };
  } catch {
    return { ...DEFAULTS, leadDays: [...DEFAULTS.leadDays] };
  }
}

export async function saveReminderSettings(settings: ReminderSettings): Promise<void> {
  await writeMeta(SETTINGS_KEY, JSON.stringify(settings));
}

function inQuietHours(now = new Date()): boolean {
  const hour = now.getHours();
  return hour >= 22 || hour < 8;
}

/** H5 需要用户手势里申请权限；App 里 Android 13+ 要单独申请 POST_NOTIFICATIONS */
export async function requestNotificationPermission(): Promise<boolean> {
  // #ifdef APP-PLUS
  const plus = (globalThis as any).plus;
  if (plus?.os?.name === 'Android' && plus?.android?.requestPermissions) {
    return new Promise<boolean>((resolve) => {
      const settle = (event?: { granted?: string[] }): void => {
        const grantedList = event?.granted ?? [];
        resolve(grantedList.includes('android.permission.POST_NOTIFICATIONS') || notificationPermissionState() === 'granted');
      };
      try {
        plus.android.requestPermissions(
          ['android.permission.POST_NOTIFICATIONS'],
          (event: { granted?: string[] }) => settle(event),
          () => settle(),
        );
      } catch {
        settle();
      }
    });
  }
  // iOS 和低版本 Android 交给系统处理，不在 App 里拦
  return true;
  // #endif

  // #ifdef H5
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  try {
    return (await Notification.requestPermission()) === 'granted';
  } catch {
    return false;
  }
  // #endif

  return false;
}

export function notificationPermissionState(): 'granted' | 'denied' | 'default' | 'unsupported' {
  // #ifdef H5
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
  // #endif
  // #ifdef APP-PLUS
  // iOS 能直接查到通知授权状态；Android 的 notificationAuthorized 会返回 config error，改用系统通知开关
  try {
    const setting = (uni as any).getAppAuthorizeSetting?.();
    const state = setting?.notificationAuthorized;
    if (state === 'authorized') return 'granted';
    if (state === 'denied') return 'denied';
    if (state === 'not determined') return 'default';
  } catch {
    // 忽略，继续用下面的 Android 判断
  }
  try {
    const plus = (globalThis as any).plus;
    if (plus?.android?.runtimeMainActivity) {
      const manager = plus.android.runtimeMainActivity().getSystemService('notification');
      if (manager) {
        plus.android.importClass(manager);
        if (typeof manager.areNotificationsEnabled === 'function') {
          return manager.areNotificationsEnabled() ? 'granted' : 'denied';
        }
      }
    }
  } catch {
    // 查询失败时按已授权处理，用户点「立即检查」还能自己发现
  }
  return 'granted';
  // #endif
  // App 端由系统管理，页面不展示申请入口
  return 'granted';
}

const PERM_ASKED_KEY = 'remind_perm_asked';

/**
 * Android 13+ 第一次进库存页时申请一次通知权限（只问一次），
 * 否则本地提醒排了也弹不出来。H5 由「我的」页的按钮负责。
 */
export async function ensureReminderPermissionOnce(): Promise<void> {
  // #ifdef APP-PLUS
  if (notificationPermissionState() === 'granted') return;

  try {
    if (uni.getStorageSync(PERM_ASKED_KEY) === '1') return;
    uni.setStorageSync(PERM_ASKED_KEY, '1');
  } catch {
    return;
  }

  const settings = await loadReminderSettings();
  if (!settings.enabled) return;
  await requestNotificationPermission();
  // #endif
}

function sendNotification(title: string, body: string): boolean {  // #ifdef APP-PLUS
  const plus = (globalThis as any).plus;
  if (plus?.push?.createMessage) {
    plus.push.createMessage(body, 'tunwu-expiry', { title, cover: false });
    return true;
  }
  return false;
  // #endif

  // #ifdef H5
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, tag: 'tunwu-expiry' });
      return true;
    } catch {
      return false;
    }
  }
  return false;
  // #endif

  return false;
}

/* ---------- App 端本地定时通知 ----------
 * 纯 JS 本地消息（plus.push.createMessage + delay）只在 App 进程存活时有效：
 * 放后台能按时弹，被系统杀掉后这条定时消息可能收不到。所以打开 App 时
 * 的即时检查（runReminderCheck）仍然保留，两边用同一份排期记录去重。
 */

const PLAN_KEY = 'remind_schedule_v1';
/** 往后排几天 */
const PLAN_HORIZON_DAYS = 7;
/** 每天上午 9 点弹 */
const PLAN_FIRE_HOUR = 9;
/** 滚动 7 天内最多 2 条，和打开 App 时的检查共用这个上限 */
const PLAN_WEEKLY_CAP = 2;

interface ScheduledDay {
  /** 计划弹出时间戳 */
  at: number;
  /** 这条通知覆盖的物品 id，用于和即时检查去重 */
  ids: string[];
}

type ScheduleMap = Record<string, ScheduledDay>;

function loadPlans(): ScheduleMap {
  try {
    const raw = uni.getStorageSync(PLAN_KEY);
    if (!raw) return {};
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as ScheduleMap;
  } catch {
    return {};
  }
}

function savePlans(plans: ScheduleMap): void {
  try {
    uni.setStorageSync(PLAN_KEY, JSON.stringify(plans));
  } catch {
    // 本机存储不可用时放弃排期，打开 App 时还会检查
  }
}

function dayStartISO(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

/** 某一天应该提醒的物品 */
function dueItemIds(rows: InventoryRow[], day: string, leadDays: number[]): string[] {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row.item.id || !row.expiryDate) continue;
    const left = daysFromToday(row.expiryDate, day);
    if (left < 0) continue;
    if (left === 0 || leadDays.includes(left)) ids.add(row.item.id);
  }
  return [...ids];
}

/** 以 day 结尾的滚动 7 天里已经排了几条（排期 + 已发出的周报） */
function weeklyCount(plans: ScheduleMap, reminders: Reminder[], day: string): number {
  const start = addDays(-6, dayStartISO(day));
  let count = 0;
  for (const key of Object.keys(plans)) {
    if (key >= start && key <= day) count += 1;
  }
  for (const item of reminders) {
    if (item.type === 'weekly' && item.status === 'sent' && item.fire_at >= start && item.fire_at <= day) {
      count += 1;
    }
  }
  return count;
}

function createScheduledMessage(delaySeconds: number): boolean {
  // #ifdef APP-PLUS
  const plus = (globalThis as any).plus;
  if (!plus?.push?.createMessage) return false;
  try {
    plus.push.createMessage('有物品快到保质期了，打开囤物有数看看', 'tunwu-expiry', {
      title: '囤物有数 · 临期提醒',
      delay: Math.max(1, Math.round(delaySeconds)),
      cover: false,
    });
    return true;
  } catch (err) {
    console.warn('[reminder] 定时通知创建失败', err);
    return false;
  }
  // #endif
  return false;
}

export interface ReminderScheduleResult {
  /** 本次新排上的日期 */
  scheduled: string[];
  reason: 'ok' | 'off' | 'unsupported' | 'no-permission';
}

let scheduling: Promise<ReminderScheduleResult> | null = null;

/**
 * 给未来几天排好 App 本地通知：每天 9:00，只排有物品到提醒天数的那天，
 * 滚动 7 天最多 2 条。H5 上直接返回 unsupported。
 * 同一时刻只跑一次，避免 App 启动和回到前台同时调用排重。
 */
export function scheduleLocalReminders(
  rows: InventoryRow[],
  now = new Date(),
): Promise<ReminderScheduleResult> {
  if (!scheduling) {
    scheduling = runSchedule(rows, now).finally(() => {
      scheduling = null;
    });
  }
  return scheduling;
}

async function runSchedule(rows: InventoryRow[], now: Date): Promise<ReminderScheduleResult> {
  // #ifndef APP-PLUS
  return { scheduled: [], reason: 'unsupported' };
  // #endif

  const plus = (globalThis as any).plus;
  if (!plus?.push?.createMessage) return { scheduled: [], reason: 'unsupported' };

  const plans = loadPlans();
  // 只留最近几天，排期记录不会越攒越多
  const keepFrom = addDays(-3);
  for (const day of Object.keys(plans)) {
    if (day < keepFrom) delete plans[day];
  }

  const settings = await loadReminderSettings();
  if (!settings.enabled || !settings.leadDays.length) {
    // 交给系统的延迟消息没有可靠的取消接口，至少把通知栏里的清掉
    try {
      plus.push.clear?.();
    } catch {
      // 清不掉也没关系
    }
    savePlans(plans);
    return { scheduled: [], reason: 'off' };
  }
  // 没拿到通知权限就不排，否则排了也弹不出来
  if (notificationPermissionState() !== 'granted') {
    savePlans(plans);
    return { scheduled: [], reason: 'no-permission' };
  }

  const reminders = await loadReminders();
  const scheduled: string[] = [];

  for (let offset = 1; offset <= PLAN_HORIZON_DAYS; offset += 1) {
    const day = addDays(offset);
    if (plans[day]) continue;

    const ids = dueItemIds(rows, day, settings.leadDays);
    if (!ids.length) continue;
    if (weeklyCount(plans, reminders, day) >= PLAN_WEEKLY_CAP) continue;

    const at = dayStartISO(day);
    at.setHours(PLAN_FIRE_HOUR, 0, 0, 0);
    const delay = Math.round((at.getTime() - now.getTime()) / 1000);
    if (delay <= 0) continue;

    if (!createScheduledMessage(delay)) break;
    plans[day] = { at: at.getTime(), ids };
    scheduled.push(day);
    savePlans(plans);
  }

  savePlans(plans);
  return { scheduled, reason: 'ok' };
}

export type ReminderSkipReason =
  | ''
  | 'off'
  | 'quiet'
  | 'empty'
  | 'already'
  | 'scheduled'
  | 'weekly-cap'
  | 'no-permission';

export interface ReminderRunResult {
  /** 今天该提醒的物品 */
  due: InventoryRow[];
  sent: boolean;
  reason: ReminderSkipReason;
}

/**
 * 打开库存页时调用：只在这几个提前天数当天发，同一物品当天只发一次，
 * 每周最多 2 条（22:00–08:00 静默）。force 用于「立即检查」按钮。
 */
export async function runReminderCheck(rows: InventoryRow[], force = false): Promise<ReminderRunResult> {
  const settings = await loadReminderSettings();
  if (!settings.enabled) return { due: [], sent: false, reason: 'off' };

  const due = rows.filter((row) => {
    if (row.daysLeft === null || row.daysLeft < 0) return false;
    return row.daysLeft === 0 || settings.leadDays.includes(row.daysLeft);
  });
  if (!due.length) return { due, sent: false, reason: 'empty' };
  if (!force && settings.quiet && inQuietHours()) return { due, sent: false, reason: 'quiet' };

  const reminders = await loadReminders();
  const today = todayISO();
  // 今天已经排过 App 本地定时通知的物品不再发一次，避免同一天弹两条
  const plans = loadPlans();
  const scheduledIds = new Set(plans[today]?.ids ?? []);
  const pending = due.filter((row) => !scheduledIds.has(row.item.id));
  if (!pending.length) return { due, sent: false, reason: 'scheduled' };

  const unsent = pending.filter(
    (row) =>
      !reminders.some(
        (item) =>
          item.type === 'expiry' &&
          item.target_id === row.item.id &&
          item.fire_at === today &&
          item.status === 'sent',
      ),
  );
  if (!unsent.length) return { due, sent: false, reason: 'already' };

  if (!force && weeklyCount(plans, reminders, today) >= PLAN_WEEKLY_CAP) {
    return { due: unsent, sent: false, reason: 'weekly-cap' };
  }

  // 自动检查时不主动弹授权框，只发已经拿到权限的；「立即检查」才主动申请
  const granted = force ? await requestNotificationPermission() : notificationPermissionState() === 'granted';
  if (!granted) return { due: unsent, sent: false, reason: 'no-permission' };

  const names = unsent
    .slice(0, 3)
    .map((row) => `${row.item.name}（${describeDays(row.daysLeft as number)}）`)
    .join('、');
  const body = unsent.length > 3 ? `${names} 等 ${unsent.length} 件快到期` : `${names} 快到期`;
  const sent = sendNotification('囤物有数 · 临期提醒', body);
  if (!sent) return { due: unsent, sent: false, reason: 'no-permission' };

  const rowsToWrite: Reminder[] = unsent.map((row) => ({
    id: makeId(),
    type: 'expiry',
    target_id: row.item.id,
    fire_at: today,
    channel: 'local',
    status: 'sent',
  }));
  rowsToWrite.push({
    id: makeId(),
    type: 'weekly',
    target_id: 'expiry-digest',
    fire_at: today,
    channel: 'local',
    status: 'sent',
  });
  for (const row of rowsToWrite) await addReminder(row);

  return { due: unsent, sent, reason: '' };
}
