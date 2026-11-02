/** 统一使用本地日期，格式 YYYY-MM-DD，避免时区造成的跨天偏差。 */
export function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function todayISO(): string {
  return formatDate(new Date());
}

/** 本地时间戳，用于 created_at：YYYY-MM-DD HH:mm:ss */
export function nowStamp(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${formatDate(d)} ${hh}:${mm}:${ss}`;
}

export function addDays(days: number, base: Date = new Date()): string {
  const d = new Date(base.getTime());
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return formatDate(d);
}

/** 在 YYYY-MM-DD 上加月份，月末自动收敛（如 1-31 + 1 月 = 2-28/29） */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return formatDate(date);
}

function toUTC(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** 目标日期减今天，负数表示已过去 */
export function daysFromToday(iso: string, today: string = todayISO()): number {
  return Math.round((toUTC(iso) - toUTC(today)) / 86_400_000);
}

/** 5 → 「5 天后」，-2 → 「已过期 2 天」，0 → 「今天到期」 */
export function describeDays(days: number): string {
  if (days === 0) return '今天到期';
  if (days < 0) return `已过期 ${Math.abs(days)} 天`;
  return `${days} 天后`;
}
