/**
 * 后台静默同步：登录后自动把本机快照推到服务器，换设备登录时自动把服务器数据拉回来。
 * 原则是「不打扰」：失败只记日志，数据始终以本机为准；冲突按最后写入者覆盖处理。
 * 普通用户在「我的」页看不到同步入口（入口藏在「关于」连点 5 次里），所以这里兜底。
 */

import type { TableName } from '@/types/models';
import { TABLES } from '@/db/schema';
import { readAllTables, replaceAllTables } from '@/db/repo';
import { getSession } from './auth';
import { fetchSyncStatus, pushSnapshot, pullSnapshot } from './sync';

export interface AutoSyncHooks {
  /** 等本地库准备好再算指纹，由 App 启动时注入 */
  ensureReady?: () => Promise<void>;
  /** 从服务器恢复完数据后刷新页面状态，由 App 启动时注入 */
  onApplied?: () => Promise<void> | void;
}

interface SyncState {
  revision: number;
  /** 上次同步成功时的本地内容指纹，用来判断本机有没有新改动 */
  checksum: string;
}

const STATE_PREFIX = 'auto_sync_state:';
const TICK_MS = 15_000;
const REMOTE_COOLDOWN_MS = 60_000;
const RETRY_COOLDOWN_MS = 60_000;

let hooks: AutoSyncHooks = {};
let running = false;
let timer: ReturnType<typeof setInterval> | null = null;
let lastRemoteCheck = 0;
let retryAfter = 0;

export function configureAutoSync(next: AutoSyncHooks): void {
  hooks = { ...hooks, ...next };
}

function stateKey(userId: string): string {
  return `${STATE_PREFIX}${userId}`;
}

function loadState(userId: string): SyncState | null {
  try {
    const raw = uni.getStorageSync(stateKey(userId));
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const revision = Number(parsed?.revision);
    if (!Number.isFinite(revision) || typeof parsed?.checksum !== 'string') return null;
    return { revision, checksum: parsed.checksum };
  } catch {
    return null;
  }
}

function saveState(userId: string, state: SyncState): void {
  try {
    uni.setStorageSync(stateKey(userId), JSON.stringify(state));
  } catch (err) {
    console.warn('[auto-sync] 保存同步状态失败', err);
  }
}

/** 内容指纹：行顺序无关，任何一张表发生变化都会变 */
async function localChecksum(): Promise<string> {
  const data = await readAllTables();
  const parts: string[] = [];
  for (const table of TABLES) {
    const rows = (data[table as TableName] ?? []) as Record<string, unknown>[];
    const encoded = rows.map((row) => JSON.stringify(row)).sort();
    parts.push(`${table}:${encoded.join('\n')}`);
  }
  const input = parts.join('|');
  let h1 = 5381;
  let h2 = 52711;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = (h1 * 33) ^ code;
    h2 = (h2 * 31) ^ code;
  }
  return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}-${input.length}`;
}

async function pullAndApply(): Promise<number> {
  const snapshot = await pullSnapshot();
  await replaceAllTables(snapshot.data);
  await hooks.onApplied?.();
  return snapshot.revision;
}

/** 手动同步（调试面板）成功后调用，免得后台又重复推一遍 */
export async function rememberSync(revision: number): Promise<void> {
  const session = getSession();
  if (!session) return;
  try {
    saveState(session.user.id, { revision, checksum: await localChecksum() });
  } catch (err) {
    console.warn('[auto-sync] 记录同步状态失败', err);
  }
}

/**
 * 跑一次同步：
 * - 本机没改过、服务器也没有更新 → 直接返回（不发请求）
 * - 这台设备第一次同步这个账号：服务器有数据就先拉下来，没有就把本机推上去
 * - 本机改过 → 推送；没改过但服务器 revision 更新 → 拉取
 */
export async function runAutoSync(options: { checkRemote?: boolean } = {}): Promise<void> {
  const session = getSession();
  if (!session) return;
  if (running || Date.now() < retryAfter) return;

  running = true;
  try {
    await hooks.ensureReady?.();
    const userId = session.user.id;
    const checksum = await localChecksum();
    const state = loadState(userId);
    const dirty = !state || state.checksum !== checksum;

    const checkRemote = Boolean(options.checkRemote)
      && Date.now() - lastRemoteCheck > REMOTE_COOLDOWN_MS;
    if (!dirty && !checkRemote) return;
    if (checkRemote) lastRemoteCheck = Date.now();

    const status = await fetchSyncStatus();
    const serverHasData = status.revision > 0 && Number(status.counts?.item ?? 0) > 0;

    if (!state && serverHasData) {
      // 新设备第一次登录这个账号：先拿服务器的数据，别用本机的演示数据覆盖
      const revision = await pullAndApply();
      saveState(userId, { revision, checksum: await localChecksum() });
      return;
    }

    if (!dirty) {
      if (status.revision > (state as SyncState).revision && serverHasData) {
        const revision = await pullAndApply();
        saveState(userId, { revision, checksum: await localChecksum() });
      }
      return;
    }

    // 本机有新改动：以本机为准推送
    const result = await pushSnapshot();
    saveState(userId, { revision: result.revision, checksum });
  } catch (err) {
    // 离线、服务端拒绝覆盖等情况都不打扰用户，过一会儿再试
    retryAfter = Date.now() + RETRY_COOLDOWN_MS;
    console.warn('[auto-sync] 本次同步跳过', err);
  } finally {
    running = false;
  }
}

/** 启动后台定时检查（只读本地指纹，有变化才发请求） */
export function startAutoSync(): void {
  if (timer) return;
  timer = setInterval(() => {
    void runAutoSync();
  }, TICK_MS);
}
