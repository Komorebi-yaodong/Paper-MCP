/**
 * Sci-Hub 兜底下载模块。
 *
 * 逻辑参考 E:\TMP\scihub.py（gtrias/zaytoun 的 SciHub 库）：
 *   1. 把 DOI 规范化（支持裸 DOI、doi.org 链接、常见出版商 PDF 链接）
 *   2. 按顺序请求镜像页 https://<mirror>/<doi>
 *   3. 从返回 HTML 中解析 iframe / embed 的 src（以及直接的 .pdf 链接）
 *   4. 带 Referer 请求该地址并校验 PDF 文件头与最小体积
 *
 * 注意：Sci-Hub 提供的是未经授权的版权内容，本模块仅作为个人研究用途的
 * 本地可选兜底（默认开启，可用 PAPER_MCP_SCIHUB_FALLBACK=false 关闭）。
 */

import puppeteer from 'puppeteer-core';
import { DOWNLOAD_CONFIG, logDebug } from '../config.js';

export type SciHubResult = {
  buffer: Buffer;
  pdfUrl: string;
  mirror: string;
  doi: string;
};

export type SciHubOptions = {
  mirrors?: string[];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

/** DOI 主体匹配：10.<4-9 位注册号>/<后缀> */
const DOI_PATTERN = /10\.\d{4,9}\/[^\s"'<>]+/i;

function stripTrailingPunctuation(value: string): string {
  let result = value;
  // 去掉成对的右括号之外的句末标点
  while (result.length > 0) {
    const last = result[result.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === ':') {
      result = result.slice(0, -1);
      continue;
    }
    if (last === ')' || last === ']' || last === '}') {
      const open = last === ')' ? '(' : last === ']' ? '[' : '{';
      const openCount = result.split(open).length - 1;
      const closeCount = result.split(last).length - 1;
      if (closeCount > openCount) {
        result = result.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return result;
}

/**
 * 从任意输入（裸 DOI、doi: 前缀、doi.org 链接、出版商 PDF 链接）中提取 DOI。
 * 无法识别时返回 null。
 */
export function normalizeDoi(input: string | null | undefined): string | null {
  if (!input) return null;
  let text = String(input).trim();
  if (!text) return null;

  text = text.replace(/^doi:\s*/i, '');
  try {
    text = decodeURIComponent(text);
  } catch {
    // 保留原始文本
  }

  const match = DOI_PATTERN.exec(text);
  if (!match) return null;

  let doi = match[0].split(/[?#]/)[0];
  doi = stripTrailingPunctuation(doi);
  doi = doi.replace(/\.pdf$/i, '');
  doi = doi.replace(/\/(?:full|abstract|pdf|epdf|pdfdirect|html)$/i, '');
  doi = stripTrailingPunctuation(doi);

  // 去掉尾部可能残留的 ".pdf"（如 10.1007/xxx.pdf）
  doi = doi.replace(/\.pdf$/i, '');

  return doi.length > 0 ? doi : null;
}

function resolveUrl(raw: string, base: string): string | null {
  if (!raw) return null;
  if (raw.startsWith('//')) return `https:${raw}`;
  try {
    return new URL(raw, base).toString();
  } catch {
    return null;
  }
}

/** 从 Sci-Hub 页面 HTML 中解析 PDF 地址（iframe / embed / 直接 .pdf 链接） */
export function extractPdfUrlFromSciHubHtml(html: string, pageUrl: string): string | null {
  if (!html) return null;

  const patterns = [
    /<iframe[^>]+src\s*=\s*["']([^"']+)["']/i,
    /<embed[^>]+src\s*=\s*["']([^"']+)["']/i,
    /<iframe[^>]+src\s*=\s*([^\s>]+)/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) {
      const resolved = resolveUrl(match[1].trim(), pageUrl);
      if (resolved) return resolved;
    }
  }

  const link = /href\s*=\s*["']([^"']+\.pdf[^"']*)["']/i.exec(html);
  if (link?.[1]) {
    return resolveUrl(link[1].trim(), pageUrl);
  }

  return null;
}

function looksLikePdf(buffer: Buffer, contentType: string): boolean {
  if (buffer.length < DOWNLOAD_CONFIG.MIN_SIZE_BYTES) return false;
  const header = buffer.subarray(0, 4).toString('latin1');
  if (header === '%PDF') return true;
  return contentType.toLowerCase().includes('application/pdf') && buffer.length > DOWNLOAD_CONFIG.MIN_SIZE_BYTES;
}

/**
 * 通过 Sci-Hub 镜像获取 DOI 对应的 PDF。
 * 依次尝试各镜像；任一镜像成功即返回，全部失败时抛出包含各镜像原因的 Error。
 */
export async function fetchSciHubPdf(doiInput: string, options: SciHubOptions = {}): Promise<SciHubResult> {
  const doi = normalizeDoi(doiInput);
  if (!doi) {
    throw new Error(`无法从输入中识别 DOI: ${doiInput}`);
  }

  const mirrors = options.mirrors ?? DOWNLOAD_CONFIG.SCIHUB_MIRRORS;
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_CONFIG.SCIHUB_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const errors: string[] = [];

  for (const mirrorRaw of mirrors) {
    const mirror = mirrorRaw.replace(/\/+$/, '');
    const pageUrl = `${mirror}/${encodeURI(doi)}`;

    try {
      const pageRes = await fetchImpl(pageUrl, {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/pdf;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!pageRes.ok) {
        errors.push(`${mirror}: HTTP ${pageRes.status}`);
        continue;
      }

      const pageContentType = pageRes.headers.get('content-type') || '';

      // 少数镜像会直接返回 PDF
      if (pageContentType.toLowerCase().includes('application/pdf')) {
        const directBuffer = Buffer.from(await pageRes.arrayBuffer());
        if (looksLikePdf(directBuffer, pageContentType)) {
          return { buffer: directBuffer, pdfUrl: pageUrl, mirror, doi };
        }
        errors.push(`${mirror}: 直接响应不是有效 PDF`);
        continue;
      }

      const html = await pageRes.text();

      if (/captcha/i.test(html) && !/<iframe|<embed/i.test(html)) {
        errors.push(`${mirror}: 需要验证码`);
        continue;
      }

      const pdfUrl = extractPdfUrlFromSciHubHtml(html, pageUrl);
      if (!pdfUrl) {
        errors.push(`${mirror}: 页面中未找到 PDF 链接（可能未收录或需验证码）`);
        continue;
      }

      const pdfRes = await fetchImpl(pdfUrl, {
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'application/pdf,*/*;q=0.8',
          Referer: pageUrl,
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!pdfRes.ok) {
        errors.push(`${mirror}: PDF 地址返回 HTTP ${pdfRes.status}`);
        continue;
      }

      const pdfContentType = pdfRes.headers.get('content-type') || '';
      const buffer = Buffer.from(await pdfRes.arrayBuffer());
      if (!looksLikePdf(buffer, pdfContentType)) {
        errors.push(`${mirror}: 返回内容不是有效 PDF（content-type=${pdfContentType || 'unknown'}）`);
        continue;
      }

      return { buffer, pdfUrl, mirror, doi };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`${mirror}: ${message}`);
      logDebug(`Sci-Hub 镜像失败 ${mirror}:`, message);
    }
  }

  throw new Error(`Sci-Hub 所有镜像均失败（${errors.join('；')}）`);
}

// ---------------------------------------------------------------------------
// 浏览器版 Sci-Hub 兜底
// ---------------------------------------------------------------------------

export type SciHubBrowserOptions = {
  /** 浏览器可执行文件路径（复用 pickBrowserPath 的结果） */
  browserPath: string;
  mirrors?: string[];
  /** 单个镜像页面加载超时（毫秒） */
  timeoutMs?: number;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 通过真实浏览器访问 Sci-Hub 镜像并取回 PDF。
 *
 * 2026-12 实测：sci-hub.ee / sci-hub.ren 可直接返回论文页，但页面内嵌的 PDF 地址
 * （sci.bban.top）对 Node fetch 与无头浏览器的直接导航都不友好（Node 侧超时、
 * 直接导航会被 PDF 查看器包装）。因此这里在浏览器页面上下文内用 fetch 读取
 * iframe/embed 指向的 PDF（需 --disable-web-security 绕过跨域限制），再以 base64 回传。
 */
export async function fetchSciHubPdfViaBrowser(
  doiInput: string,
  options: SciHubBrowserOptions
): Promise<SciHubResult> {
  const doi = normalizeDoi(doiInput);
  if (!doi) {
    throw new Error(`无法从输入中识别 DOI: ${doiInput}`);
  }

  const mirrors = options.mirrors ?? DOWNLOAD_CONFIG.SCIHUB_MIRRORS;
  const timeoutMs = options.timeoutMs ?? DOWNLOAD_CONFIG.SCIHUB_TIMEOUT_MS;
  const errors: string[] = [];

  const browser = await puppeteer.launch({
    executablePath: options.browserPath,
    headless: true,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=IsolateOrigins,site-per-process',
      '--disable-web-security',
    ],
  });

  try {
    for (const mirrorRaw of mirrors) {
      const mirror = mirrorRaw.replace(/\/+$/, '');
      const pageUrl = `${mirror}/${encodeURI(doi)}`;
      const context = await browser.createBrowserContext();
      const page = await context.newPage();

      try {
        await page.setUserAgent(BROWSER_UA);
        await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

        // 轮询等待页面出现 iframe / embed（Sci-Hub 论文页把 PDF 嵌在其中）
        let pdfSrc: string | null = null;
        for (let attempt = 0; attempt < 8 && !pdfSrc; attempt += 1) {
          await sleep(1000);
          pdfSrc = await page
            .evaluate(() => {
              const el = document.querySelector('iframe, embed');
              const src = el ? el.getAttribute('src') : null;
              return src && /pdf/i.test(src) ? src : null;
            })
            .catch(() => null);
        }

        if (!pdfSrc) {
          errors.push(`${mirror}: 未找到 PDF 嵌入地址（可能未收录或遇到人机验证）`);
          continue;
        }

        const cleanSrc = pdfSrc.replace(/#.*$/, '');
        const payload = (await page.evaluate(async (targetUrl) => {
          try {
            const response = await fetch(targetUrl, { credentials: 'include' });
            const arrayBuffer = await response.arrayBuffer();
            const bytes = new Uint8Array(arrayBuffer);
            let binary = '';
            const chunkSize = 0x8000;
            for (let offset = 0; offset < bytes.length; offset += chunkSize) {
              const chunk = bytes.subarray(offset, offset + chunkSize);
              binary += String.fromCharCode.apply(null, Array.from(chunk));
            }
            return {
              status: response.status,
              contentType: response.headers.get('content-type') || '',
              bytes: bytes.length,
              base64: btoa(binary),
            };
          } catch (error) {
            return { error: String(error) };
          }
        }, cleanSrc)) as
          | { status: number; contentType: string; bytes: number; base64: string }
          | { error: string };

        if ('error' in payload) {
          errors.push(`${mirror}: 读取 PDF 失败（${payload.error}）`);
          continue;
        }

        const buffer = Buffer.from(payload.base64 || '', 'base64');
        const headerOk = buffer.subarray(0, 4).toString('latin1') === '%PDF';
        if (!headerOk || buffer.length < DOWNLOAD_CONFIG.MIN_SIZE_BYTES) {
          errors.push(`${mirror}: 返回内容不是有效 PDF（status=${payload.status}, content-type=${payload.contentType}）`);
          continue;
        }

        return { buffer, pdfUrl: cleanSrc, mirror, doi };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${mirror}: ${message}`);
        logDebug(`Sci-Hub（浏览器）镜像失败 ${mirror}:`, message);
      } finally {
        await context.close().catch(() => undefined);
      }
    }

    throw new Error(`Sci-Hub 所有镜像均失败（${errors.join('；')}）`);
  } finally {
    await browser.close().catch(() => undefined);
  }
}
