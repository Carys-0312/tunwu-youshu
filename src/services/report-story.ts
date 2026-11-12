/**
 * 小囤说：本地先写一份数字已核对的初稿，再请服务端模型润色。
 *
 * 导出时会和逐项明细合并成一份报告，本文件只负责前面这段人话。
 * 模型只改表达、不负责算数，所以报告里的数字始终来自本地。
 * 润色时要求一段对一段地改，回来后逐段核对数字和推算；越界就重试一次，
 * 还不对就退回本地版。断网或模型没配置时，导出的也是这份完整初稿。
 */
import { API_BASE } from './api';
import type { DayCell, MonthReport } from './monthly-report';
import type { YearReport } from './yearly-report';

export type StoryKind = 'month' | 'year';
export type StorySource = 'ai' | 'local';

export interface StoryResult {
  story: string;
  source: StorySource;
  /** 本地兜底时给页面显示的原因 */
  error?: string;
}

function peakDayOf(report: MonthReport): { date: string; units: number } | null {
  let best: DayCell | null = null;
  for (const cell of report.daily) {
    if (cell.future || cell.units <= 0) continue;
    if (!best || cell.units > best.units) best = cell;
  }
  if (!best) return null;
  return {
    date: `${Number(report.month.slice(5))} 月 ${best.day} 日`,
    units: best.units,
  };
}

/* ---------------- 请求服务端 ---------------- */

function postStory(kind: StoryKind, draft: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    uni.request({
      url: `${API_BASE}/api/report/story`,
      method: 'POST',
      data: { kind, draft } as any,
      header: { 'Content-Type': 'application/json', Accept: 'application/json' },
      timeout: 60000,
      success: (res) => {
        let parsed: { story?: string; error?: string } | null = null;
        if (typeof res.data === 'string') {
          try {
            parsed = JSON.parse(res.data) as { story?: string; error?: string };
          } catch {
            parsed = null;
          }
        } else if (res.data && typeof res.data === 'object') {
          parsed = res.data as { story?: string; error?: string };
        }
        const status = res.statusCode ?? 0;

        if (status >= 200 && status < 300) {
          const story = typeof parsed?.story === 'string' ? parsed.story.trim() : '';
          if (!story) {
            reject(new Error('模型没有返回内容'));
            return;
          }
          resolve(story);
          return;
        }
        reject(new Error(parsed?.error || `生成报告失败（${status}）`));
      },
      fail: () => reject(new Error('连不上服务端')),
    });
  });
}

/**
 * 模型常把「大约」「经常」升级成「平均」「几乎天天」。
 * 这类词不涉及数字，直接收回来，比整篇退回本地版更划算。
 */
function soften(polished: string, draft: string): string {
  let text = polished;
  if (!draft.includes('平均')) text = text.replace(/平均/g, '');
  if (!draft.includes('每天') && !draft.includes('天天')) {
    text = text.replace(/几乎天天|几乎每天|天天|每天都|每天/g, '经常');
    text = text.replace(/经常都/g, '经常').replace(/经常经常/g, '经常');
  }
  // 「用了 7 天」不等于「连续 7 天」，把连续性收回来
  if (!draft.includes('连续')) text = text.replace(/连续/g, '累计');
  if (!draft.includes('没断过')) text = text.replace(/没断过/g, '都用上了');
  // 时间跨度也不能凭空补：初稿没写，就不说「这半年」「过到一半」
  if (!draft.includes('半年')) text = text.replace(/这半年|半年/g, '这段时间');
  if (!draft.includes('一半')) text = text.replace(/过到一半|过了大半|过半/g, '走到现在');
  // 「用了 27 包」不等于「一包不剩」
  text = text.replace(/[，,]?\s*(?:一包|一瓶|一件|一盒|一袋)不剩/g, '');
  // 模型可能用 @@@ 分段，展示和导出时统一换回空行
  return paragraphsOf(text).join('\n\n');
}

/** 一段润色里出现了初稿没有的数字、次数或推算，就说明改写越界了 */
function auditBlock(polished: string, draft: string): string | null {
  const allowed = new Set(draft.match(/\d+(?:\.\d+)?/g) ?? []);
  const seen = polished.match(/\d+(?:\.\d+)?/g) ?? [];
  const extra = seen.find((value) => !allowed.has(value));
  if (extra) return `多出数字 ${extra}`;

  // 「剩 3 包」不能被改写成「用了 3 次」：初稿没写次数，就不允许新增次数
  if (/\d\s*次/.test(polished) && !/\d\s*次/.test(draft)) return '多出次数';

  // 初稿没做过的概括性推算，也不要让模型顺手加进来
  for (const word of ['每周', '平均', '每天', '天天']) {
    if (polished.includes(word) && !draft.includes(word)) return `多出「${word}」`;
  }
  return null;
}

/** 按空行分段；模型用的 @@@ 分隔行先去掉，避免它出现在预览和导出里 */
function paragraphsOf(text: string): string[] {
  return text
    .replace(/^[ \t]*@@@[ \t]*$/gm, '')
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * 逐段核对：模型被要求一段对一段地改写，数字就只能留在原来那一段里。
 * 这样「用掉的比买进多 51 件」不会跑到品类段去形容饮品。
 * 模型没按段输出时，退回整篇核对。
 */
function auditIssue(polished: string, draft: string): string | null {
  if (polished.length < 200) return '内容太短';

  const polishedParagraphs = paragraphsOf(polished);
  const draftParagraphs = paragraphsOf(draft);
  if (polishedParagraphs.length === draftParagraphs.length) {
    for (let i = 0; i < draftParagraphs.length; i += 1) {
      const issue = auditBlock(polishedParagraphs[i], draftParagraphs[i]);
      if (issue) return `第 ${i + 1} 段${issue}`;
    }
    return null;
  }
  return auditBlock(polished, draft);
}

async function polish(kind: StoryKind, draft: string): Promise<StoryResult> {
  try {
    let story = soften(await postStory(kind, draft), draft);
    let issue = auditIssue(story, draft);
    if (issue) {
      // 偶尔只错一处，给模型一次改过的机会；还不对就用本地版
      console.warn(`[report-story] 第 1 版核对未通过：${issue}`);
      story = soften(await postStory(kind, draft), draft);
      issue = auditIssue(story, draft);
      if (issue) {
        console.warn(`[report-story] 第 2 版核对仍未通过：${issue}`);
        return { story: draft, source: 'local', error: '这版数字和记录对不上，先给你稳妥版' };
      }
    }
    return { story, source: 'ai' };
  } catch (err) {
    return {
      story: draft,
      source: 'local',
      error: err instanceof Error ? err.message : '生成失败',
    };
  }
}

export function generateMonthStory(report: MonthReport): Promise<StoryResult> {
  return polish('month', localMonthStory(report));
}

export function generateYearStory(report: YearReport): Promise<StoryResult> {
  return polish('year', localYearStory(report));
}

/* ---------------- 本地兜底：同一套数据，按规则拼成人话 ---------------- */

function compareText(current: number, previous: number, label: string): string {
  const diff = current - previous;
  if (diff === 0) return `和${label}差不多`;
  return diff > 0 ? `比${label}多用了 ${diff} 件` : `比${label}少用了 ${-diff} 件`;
}

export function localMonthStory(report: MonthReport): string {
  const paragraphs: string[] = [];

  const compare = report.previous
    ? compareText(report.consumedUnits, report.previous.consumedUnits, '上月同期')
    : '';
  const discarded =
    report.discardedUnits !== null && report.discardedUnits > 0
      ? `，扔掉 ${report.discardedUnits} 件`
      : '';
  paragraphs.push(
    `${report.label}过到现在，你有 ${report.activeDays} 天用到了囤着的东西，一共用掉 ${
      report.consumedUnits
    } 件、买进 ${report.boughtUnits} 件${discarded}${compare ? `，${compare}` : ''}。`,
  );

  const peak = peakDayOf(report);
  if (peak && peak.units >= 3) {
    paragraphs.push(`用得最集中的是 ${peak.date}，一天用掉 ${peak.units} 件。`);
  }

  const top = report.top.slice(0, 3);
  if (top.length) {
    const names = top.map((row) => `${row.item.name}（${row.useDays} 天）`);
    const almostDaily = top[0].useDays >= report.observedDays * 0.8;
    paragraphs.push(
      `最常出现的是${names.join('、')}${almostDaily ? '，几乎每天都会碰到' : ''}。`,
    );
  }

  if (report.categories.length) {
    const first = report.categories[0];
    const second = report.categories[1];
    paragraphs.push(
      `按品类看，${first.name}占了使用天数的 ${first.share}%${second ? `，${second.name}排第二（${second.share}%）` : ''}。`,
    );
  }

  const advices = report.advices.slice(0, 3);
  if (advices.length) {
    const details = advices.map(
      (advice) => `${advice.title}：${advice.detail.replace(/[。；]+$/, '')}`,
    );
    paragraphs.push(`有几件事可以顺手处理：${details.join('；')}。`);
  }

  const tips: string[] = [];
  if (report.idle.length) {
    tips.push('把一直没动的东西放到顺手的位置，补货前先看一眼「一直没动」清单');
  }
  if ((report.discardedUnits ?? 0) > 0) {
    tips.push('临期的先吃先用，下次买小包装');
  }
  if (report.boughtUnits > report.consumedUnits * 1.5 && report.boughtUnits > 0) {
    tips.push('买进比用掉多不少，下个月补货前先数一遍库存');
  }
  if (!tips.length) {
    tips.push('按现在的节奏继续记录，下个月能看出更清楚的习惯');
  }
  paragraphs.push(`下个月可以试试：${tips.slice(0, 2).join('；')}。`);
  if (report.insufficient) {
    paragraphs.push('这个月记录的天数还少，先当个参考，记得多了结论会更准。');
  }

  return paragraphs.join('\n\n');
}

export function localYearStory(report: YearReport): string {
  const paragraphs: string[] = [];
  const monthsWithUse = report.months.filter((row) => row.units > 0).length;

  const compare = report.previous
    ? compareText(report.consumedUnits, report.previous.consumedUnits, '去年')
    : '';
  paragraphs.push(
    `${report.label}走到现在，你有 ${report.activeDays} 天用到了囤着的东西，一共用掉 ${
      report.consumedUnits
    } 件，买进 ${report.boughtUnits} 件${compare ? `，${compare}` : ''}。`,
  );

  if (report.busiestMonth) {
    paragraphs.push(
      `${report.label}一共有 ${monthsWithUse} 个月动过囤货，其中 ${report.busiestMonth.month} 月最集中，用掉 ${report.busiestMonth.units} 件。`,
    );
  }

  const top = report.top.slice(0, 3);
  if (top.length) {
    paragraphs.push(
      `全年最常出现的是${top
        .map((row) => `${row.item.name}（${row.useDays} 天，${row.consumed} ${row.item.unit}）`)
        .join('、')}。`,
    );
  }

  if (report.categories.length) {
    const first = report.categories[0];
    paragraphs.push(`品类上，${first.name}占了使用天数的 ${first.share}%，是你这一年消耗的主力。`);
  }

  const balance = report.consumedUnits - report.boughtUnits;
  if (balance > 0) {
    paragraphs.push(`整体看，用掉的比买进的多 ${balance} 件，库存是在慢慢变薄的。`);
  } else if (balance < 0) {
    paragraphs.push(`整体看，买进比用掉多 ${-balance} 件，这一年囤得比用得快。`);
  }

  const tips: string[] = [];
  if (report.boughtUnits > report.consumedUnits) {
    tips.push('补货前先看一眼库存和上个月的用量，别一次囤太多');
  }
  tips.push('把最常用的几样放在固定位置，用完再补，不容易重复买');
  paragraphs.push(`下一年可以试试：${tips.join('；')}。`);

  return paragraphs.join('\n\n');
}
