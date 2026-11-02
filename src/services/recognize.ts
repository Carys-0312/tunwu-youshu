/**
 * 拍照识别服务：把图片传到服务端 AI 代理（server/，Spring Boot + LangChain4j），
 * 由服务端持有模型 Key。前端不接触 Key。
 */

import { API_BASE } from './api';

export interface RecognitionConfidence {
  name: number;
  category: number;
  dates: number;
  storage: number;
}

export interface RecognizedItem {
  name: string;
  category: string;
  quantity: number;
  unit: string;
  production_date: string | null;
  expiry_date: string | null;
  /** 包装上的保质期原文，如「6个月」，用于展示，不参与计算 */
  shelf_life_text: string | null;
  storage_text: string | null;
  /** 日期是从哪张照片、按什么依据判断的，一句话；没有日期时为 null */
  date_note: string | null;
  /** 每件（每份）热量 kcal；非食品或读不到时为 null */
  calories: number | null;
  /** 模型自评把握，不是概率，只用来提示核对；模型没给时为 null */
  confidence: RecognitionConfidence | null;
}

interface RecognitionResponse {
  items: RecognizedItem[];
  model?: string;
}

function errorMessage(status: number): string {
  if (status === 413) return '图片太大了，换一张或压缩后再试';
  if (status === 503) return '识别服务还没配置模型 Key';
  if (status >= 500) return '识别服务出错了，稍后再试';
  return `识别失败（${status}）`;
}

/** 把 HTTP 响应统一转成业务结果，两个平台的上传实现共用 */
function readResponse(status: number, body: string): RecognitionResponse {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(body);
  } catch {
    // 服务端返回了非 JSON（例如网关错误页），下面按状态码处理
  }

  if (status >= 200 && status < 300) {
    const items = (parsed as RecognitionResponse | null)?.items;
    if (!Array.isArray(items)) {
      throw new Error('识别服务返回格式不对');
    }
    return { items, model: (parsed as RecognitionResponse).model };
  }

  const message = (parsed as { error?: string } | null)?.error;
  throw new Error(message || errorMessage(status));
}

// #ifdef H5
/** H5 用 fetch + FormData，浏览器原生支持多文件同名字段 */
async function uploadH5(paths: string[], roles: string[]): Promise<RecognitionResponse> {
  const form = new FormData();
  form.append('roles', roles.join(','));
  for (const path of paths) {
    const blob = await fetch(path).then((res) => res.blob());
    form.append('image', blob, 'photo.jpg');
  }
  const res = await fetch(`${API_BASE}/api/recognize`, {
    method: 'POST',
    body: form,
    headers: { Accept: 'application/json' },
  });
  return readResponse(res.status, await res.text());
}
// #endif

// #ifndef H5
/** App 端走 uni.uploadFile；多张照片用 files 数组（5+App 支持），roles 走 formData */
function uploadApp(paths: string[], roles: string[]): Promise<RecognitionResponse> {
  return new Promise((resolve, reject) => {
    const common = {
      url: `${API_BASE}/api/recognize`,
      header: { Accept: 'application/json' },
      formData: roles.length ? { roles: roles.join(',') } : undefined,
      success: (res: any) => {
        try {
          resolve(readResponse(res.statusCode ?? 0, typeof res.data === 'string' ? res.data : ''));
        } catch (err) {
          reject(err as Error);
        }
      },
      fail: (err: any) => {
        const msg = String(err?.errMsg ?? '');
        if (msg.includes('cancel')) {
          reject(new Error('已取消上传'));
          return;
        }
        console.error('[recognize] upload failed', err, API_BASE);
        reject(new Error('连不上识别服务，检查电脑和手机是否在同一网络'));
      },
    };

    if (paths.length === 1) {
      uni.uploadFile({ ...common, filePath: paths[0], name: 'image' });
    } else {
      uni.uploadFile({
        ...common,
        files: paths.map((path) => ({ name: 'image', uri: path })),
      });
    }
  });
}
// #endif

function upload(paths: string[], roles: string[]): Promise<RecognitionResponse> {
  // #ifdef H5
  return uploadH5(paths, roles);
  // #endif
  // #ifndef H5
  return uploadApp(paths, roles);
  // #endif
}

/**
 * 识别 1~3 张照片。多张照片视为同一件商品的不同角度，由服务端合并成一条记录。
 *
 * roles 和 paths 一一对应：front（包装正面）、back（背面或日期特写）。
 * 一定要带——第二张往往只有一小块日期喷码，模型没有这个提示会把它当成另一件商品。
 */
export async function recognizeImages(paths: string[], roles: string[] = []): Promise<RecognizedItem[]> {
  const images = paths.filter(Boolean);
  if (!images.length) throw new Error('没有图片');

  const { items } = await upload(images, roles.slice(0, images.length));
  if (!items.length) throw new Error('照片里没找到可识别的包装，可以手动填写');
  return items;
}
