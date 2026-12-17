import { existsSync } from 'node:fs';
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { basename, dirname, isAbsolute, join, parse as parsePath, resolve as resolvePath, sep } from 'node:path';
import os from 'node:os';
import puppeteer from 'puppeteer-core';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { DOWNLOAD_CONFIG, logDebug } from '../config.js';
import { fetchSciHubPdfViaBrowser, normalizeDoi } from './scihub.js';

const PDF_SIGNATURE = '%PDF';
const BROWSER_WARMUP_DELAY_MS = DOWNLOAD_CONFIG.WARMUP_DELAY_MS;
const PDF_DOWNLOAD_TIMEOUT_MS = DOWNLOAD_CONFIG.TIMEOUT_MS;
const PDF_MIN_SIZE_BYTES = DOWNLOAD_CONFIG.MIN_SIZE_BYTES;

type PaperPdfDownloadArgs = {
  url: string;
  local_path: string;
  file_name: string;
  overwrite?: boolean;
  doi?: string;
};

type DownloadResult = {
  savedPath: string;
  size: number;
  finalUrl: string;
  contentType: string;
  contentDisposition: string;
  validation: string;
  browserPath: string;
  referer: string;
  fileNameAdjusted: boolean;
  renamedFrom?: string;
  retriedWithDownloadParam: boolean;
  attemptedUrl: string;
  downloadMethod: 'fetch' | 'browser-navigation';
};

type BrowserFetchResult = {
  status: number;
  finalUrl: string;
  contentType: string;
  contentDisposition: string;
  bytes: number;
  base64: string;
};

// ---------------------------------------------------------------------------
// 参数校验与路径处理
// ---------------------------------------------------------------------------

function validateRequiredString(value: string, fieldName: string) {
  if (!value) {
    throw new Error(`${fieldName} 不能为空`);
  }
}

export function validateHttpUrl(urlValue: string, fieldName: string): URL {
  validateRequiredString(urlValue, fieldName);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlValue);
  } catch {
    throw new Error(`${fieldName} 不是合法 URL`);
  }

  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    throw new Error(`${fieldName} 仅支持 http 或 https 协议`);
  }

  return parsedUrl;
}

export function normalizeFileName(fileName: string): string {
  if (basename(fileName) !== fileName) {
    throw new Error('file_name 只能是文件名，不能包含路径分隔符');
  }

  if (fileName === '.' || fileName === '..') {
    throw new Error('file_name 非法');
  }

  return fileName.toLowerCase().endsWith('.pdf') ? fileName : `${fileName}.pdf`;
}

function normalizeForCompare(targetPath: string): string {
  const resolved = resolvePath(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(child: string, parent: string): boolean {
  const normalizedChild = normalizeForCompare(child);
  const normalizedParent = normalizeForCompare(parent);
  if (normalizedChild === normalizedParent) return true;
  const prefix = normalizedParent.endsWith(sep) ? normalizedParent : `${normalizedParent}${sep}`;
  return normalizedChild.startsWith(prefix);
}

/** 系统敏感目录（拒绝写入） */
export function getSensitiveRoots(): string[] {
  if (process.platform === 'win32') {
    const roots = ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData'];
    const home = os.homedir();
    if (home) {
      roots.push(join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'));
    }
    return roots;
  }
  return ['/etc', '/bin', '/sbin', '/usr', '/boot', '/dev', '/proc', '/sys', '/System', '/Library'];
}

export function isSensitivePath(targetPath: string): boolean {
  return getSensitiveRoots().some((root) => isPathInside(targetPath, root));
}

/**
 * 下载目录安全校验：
 * 1. 不能是磁盘根目录
 * 2. 不能是系统敏感目录
 * 3. 若配置了 PAPER_MCP_ALLOWED_DOWNLOAD_ROOTS，则必须落在白名单根目录内
 */
export function assertAllowedDirectory(localPath: string) {
  const resolved = resolvePath(localPath);

  if (normalizeForCompare(resolved) === normalizeForCompare(parsePath(resolved).root)) {
    throw new Error(`local_path 不能是磁盘根目录: ${resolved}`);
  }

  if (isSensitivePath(resolved)) {
    throw new Error(`拒绝写入系统敏感目录: ${resolved}`);
  }

  const allowedRoots = DOWNLOAD_CONFIG.ALLOWED_ROOTS;
  if (allowedRoots.length > 0) {
    const insideAllowedRoot = allowedRoots.some((root) => isPathInside(resolved, root));
    if (!insideAllowedRoot) {
      throw new Error(
        `local_path 不在允许的下载根目录内（由 PAPER_MCP_ALLOWED_DOWNLOAD_ROOTS 限制）: ${localPath}`
      );
    }
  }
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * 解析最终输出路径。
 * 默认不覆盖已有文件：若同名文件已存在，自动另存为 name-1.pdf / name-2.pdf ...
 * 传入 overwrite=true 时才允许覆盖。
 */
export async function resolveOutputPath(
  dir: string,
  fileName: string,
  overwrite: boolean
): Promise<{ outputPath: string; renamedFrom?: string }> {
  const first = join(dir, fileName);
  if (overwrite || !(await pathExists(first))) {
    return { outputPath: first };
  }

  const parsed = parsePath(fileName);
  const stem = parsed.name;
  const ext = parsed.ext || '.pdf';

  for (let index = 1; index <= 99; index += 1) {
    const candidate = join(dir, `${stem}-${index}${ext}`);
    if (!(await pathExists(candidate))) {
      return { outputPath: candidate, renamedFrom: first };
    }
  }

  throw new Error(`目标目录中已存在同名文件且自动重命名失败（已达 -99 上限）: ${first}`);
}

export function buildReferer(pdfUrl: URL): string {
  if (pdfUrl.pathname.includes('/doi/pdf/')) {
    return `${pdfUrl.origin}${pdfUrl.pathname.replace('/doi/pdf/', '/doi/')}`;
  }

  return `${pdfUrl.origin}/`;
}

export function buildRetryUrlWithDownloadParam(pdfUrl: URL): URL | null {
  if (pdfUrl.searchParams.has('download')) {
    return null;
  }

  const retryUrl = new URL(pdfUrl.toString());
  retryUrl.searchParams.set('download', 'true');
  return retryUrl;
}

// ---------------------------------------------------------------------------
// 浏览器探测（跨平台）
// ---------------------------------------------------------------------------

function browserCandidates(): string[] {
  if (process.platform === 'win32') {
    return [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ];
  }

  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
  }

  return [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/snap/bin/chromium',
  ];
}

function browserBinaryNames(): string[] {
  if (process.platform === 'win32') return ['msedge.exe', 'chrome.exe'];
  if (process.platform === 'darwin') return [];
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
}

function findInPath(binaryName: string): string | null {
  const pathEnv = process.env.PATH ?? '';
  for (const dir of pathEnv.split(process.platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    const candidate = join(dir, binaryName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function pickBrowserPath(): string {
  const configured = DOWNLOAD_CONFIG.BROWSER_PATH;
  if (configured) {
    if (existsSync(configured)) return configured;
    throw new Error(`环境变量指定的浏览器不存在: ${configured}`);
  }

  for (const candidate of browserCandidates()) {
    if (existsSync(candidate)) return candidate;
  }

  for (const binaryName of browserBinaryNames()) {
    const found = findInPath(binaryName);
    if (found) return found;
  }

  throw new Error(
    '未找到可用浏览器（已探测 Edge / Chrome / Chromium 常见路径与 PATH）。请安装浏览器，或通过环境变量 PAPER_MCP_BROWSER_PATH 指定可执行文件路径'
  );
}

// ---------------------------------------------------------------------------
// 下载链路
// ---------------------------------------------------------------------------

async function downloadPdfUsingBrowser(params: {
  pdfUrl: URL;
  referer: string;
  finalOutputPath: string;
  browserPath: string;
  fileNameAdjusted: boolean;
  renamedFrom?: string;
  overwrite: boolean;
}): Promise<DownloadResult> {
  const { pdfUrl, referer, finalOutputPath, browserPath, fileNameAdjusted, renamedFrom, overwrite } = params;
  await mkdir(dirname(finalOutputPath), { recursive: true });

  const tempPath = `${finalOutputPath}.downloading`;
  await rm(tempPath, { force: true }).catch(() => undefined);

  const browser = await puppeteer.launch({
    executablePath: browserPath,
    headless: true,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=IsolateOrigins,site-per-process',
    ],
    defaultViewport: { width: 1400, height: 1000 },
  });

  const context = await browser.createBrowserContext();

  try {
    const page = await context.newPage();
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36'
    );
    await page.setExtraHTTPHeaders({
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'Upgrade-Insecure-Requests': '1',
      Referer: referer,
    });
    page.setDefaultNavigationTimeout(PDF_DOWNLOAD_TIMEOUT_MS);
    page.setDefaultTimeout(PDF_DOWNLOAD_TIMEOUT_MS);

    // 预热：先访问 Referer 页面，让站点下发 Cookie / 完成 JS 挑战
    try {
      await page.goto(referer, { waitUntil: 'domcontentloaded', timeout: PDF_DOWNLOAD_TIMEOUT_MS });
      await delay(BROWSER_WARMUP_DELAY_MS);
    } catch (error) {
      logDebug('预热失败（继续尝试直接下载）:', error instanceof Error ? error.message : String(error));
    }

    // 页面内 fetch 会自动携带该浏览器上下文的 Cookie（credentials: include），无需手动拼 Cookie 头
    const downloadPayload = await fetchPdfWithRetry({ page, pdfUrl, referer });

    await writeFile(tempPath, downloadPayload.buffer);

    if (overwrite) {
      await rm(finalOutputPath, { force: true }).catch(() => undefined);
    }
    await rename(tempPath, finalOutputPath);

    return {
      savedPath: finalOutputPath,
      size: downloadPayload.buffer.length,
      finalUrl: downloadPayload.finalUrl,
      contentType: downloadPayload.contentType,
      contentDisposition: downloadPayload.contentDisposition,
      validation: '状态码 2xx、文件头以 %PDF 开头（或 Content-Type 为 application/pdf）、非 HTML、体积超过阈值',
      browserPath,
      referer,
      fileNameAdjusted,
      renamedFrom,
      retriedWithDownloadParam: downloadPayload.retriedWithDownloadParam,
      attemptedUrl: downloadPayload.attemptedUrl,
      downloadMethod: downloadPayload.downloadMethod,
    };
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

type FetchPdfPayload = {
  buffer: Buffer;
  finalUrl: string;
  contentType: string;
  contentDisposition: string;
  attemptedUrl: string;
  retriedWithDownloadParam: boolean;
  downloadMethod: 'fetch' | 'browser-navigation';
};

async function fetchPdfWithRetry(params: {
  page: puppeteer.Page;
  pdfUrl: URL;
  referer: string;
}): Promise<FetchPdfPayload> {
  const { page, pdfUrl, referer } = params;

  try {
    return await fetchPdfOnce({
      page,
      targetUrl: pdfUrl,
      referer,
      retriedWithDownloadParam: false,
    });
  } catch (firstError) {
    const retryUrl = buildRetryUrlWithDownloadParam(pdfUrl);
    if (!retryUrl) {
      throw firstError;
    }

    try {
      return await fetchPdfByBrowserNavigation({
        page,
        targetUrl: retryUrl,
        retriedWithDownloadParam: true,
      });
    } catch (retryError) {
      throw new Error(
        `首次下载失败（${getErrorMessage(firstError)}）；已自动追加 download=true 重试，但仍失败（${getErrorMessage(retryError)}）`
      );
    }
  }
}

async function fetchPdfOnce(params: {
  page: puppeteer.Page;
  targetUrl: URL;
  referer: string;
  retriedWithDownloadParam: boolean;
}): Promise<FetchPdfPayload> {
  const { page, targetUrl, referer, retriedWithDownloadParam } = params;

  // 注意：通过 base64 回传二进制，避免原实现 Array.from(Uint8Array) 把 10MB+ PDF 变成数十 MB 的 JSON 数组
  const result = (await page.evaluate(
    async ({ targetUrlValue, refererValue }) => {
      const headers: Record<string, string> = {
        Accept: 'application/pdf,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Upgrade-Insecure-Requests': '1',
      };
      if (refererValue) {
        headers.Referer = refererValue;
      }

      const response = await fetch(targetUrlValue, {
        method: 'GET',
        headers,
        credentials: 'include',
      });

      const contentType = response.headers.get('content-type') || '';
      const contentDisposition = response.headers.get('content-disposition') || '';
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
        finalUrl: response.url,
        contentType,
        contentDisposition,
        bytes: bytes.length,
        base64: btoa(binary),
      };
    },
    {
      targetUrlValue: targetUrl.toString(),
      refererValue: referer,
    }
  )) as BrowserFetchResult;

  if (!result) {
    throw new Error('浏览器下载没有返回结果');
  }

  const buffer = Buffer.from(result.base64 || '', 'base64');
  if (result.bytes > 0 && buffer.length !== result.bytes) {
    throw new Error(`下载数据回传不完整（期望 ${result.bytes} 字节，实际 ${buffer.length} 字节）`);
  }

  validatePdfResponse(buffer, result.contentType, result.status);

  return {
    buffer,
    finalUrl: result.finalUrl,
    contentType: result.contentType,
    contentDisposition: result.contentDisposition || '',
    attemptedUrl: targetUrl.toString(),
    retriedWithDownloadParam,
    downloadMethod: 'fetch',
  };
}

async function fetchPdfByBrowserNavigation(params: {
  page: puppeteer.Page;
  targetUrl: URL;
  retriedWithDownloadParam: boolean;
}): Promise<FetchPdfPayload> {
  const { page, targetUrl, retriedWithDownloadParam } = params;

  const response = await page.goto(targetUrl.toString(), {
    waitUntil: 'networkidle0',
    timeout: PDF_DOWNLOAD_TIMEOUT_MS,
  });

  if (!response) {
    throw new Error('浏览器导航后未拿到响应对象');
  }

  const headers = response.headers();
  const buffer = Buffer.from(await response.buffer());
  const contentType = headers['content-type'] || '';
  const contentDisposition = headers['content-disposition'] || '';

  validatePdfResponse(buffer, contentType, response.status());

  return {
    buffer,
    finalUrl: response.url(),
    contentType,
    contentDisposition,
    attemptedUrl: targetUrl.toString(),
    retriedWithDownloadParam,
    downloadMethod: 'browser-navigation',
  };
}

// ---------------------------------------------------------------------------
// 响应校验与格式化
// ---------------------------------------------------------------------------

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function validatePdfResponse(buffer: Buffer, contentType: string, statusCode: number) {
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error(`远程服务器返回 ${statusCode}`);
  }

  if (buffer.length === 0) {
    throw new Error('下载结果为空文件');
  }

  const isPdfByHeader = buffer.subarray(0, PDF_SIGNATURE.length).toString('utf8') === PDF_SIGNATURE;
  const isPdfByContentType = contentType.toLowerCase().includes('application/pdf');
  const looksLikeHtml = detectHtmlContent(buffer);

  if ((!isPdfByHeader && !isPdfByContentType) || (looksLikeHtml && !isPdfByHeader)) {
    const preview = buffer
      .subarray(0, 200)
      .toString('utf8')
      .replace(/\s+/g, ' ')
      .trim();

    throw new Error(
      `响应内容不是有效 PDF（status=${statusCode}；content-type=${contentType || 'unknown'}；preview=${preview || '[empty or binary]'}）`
    );
  }

  if (buffer.length <= PDF_MIN_SIZE_BYTES) {
    throw new Error(`下载结果过小，疑似不是完整 PDF（${buffer.length} 字节）`);
  }
}

export function detectHtmlContent(buffer: Buffer): boolean {
  const snippet = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
  return snippet.startsWith('<!doctype html') || snippet.startsWith('<html') || snippet.includes('<html');
}

export function parseContentDispositionFileName(header: string): string | undefined {
  if (!header) return undefined;

  const extended = /filename\*\s*=\s*[^']*''([^;]+)/i.exec(header);
  if (extended) {
    const raw = extended[1].trim().replace(/^"|"$/g, '');
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain ? plain[1].trim() : undefined;
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  return `${size.toFixed(unitIndex === 0 ? 0 : 2)} ${units[unitIndex]}`;
}

function buildErrorHint(message: string): string {
  if (/\b403\b/.test(message)) {
    return '目标站点返回 403：可能需要机构订阅/登录，或反爬策略升级；可尝试更换浏览器（PAPER_MCP_BROWSER_PATH）后重试。';
  }
  if (/\b404\b/.test(message)) {
    return 'URL 可能已失效，请从论文页面重新获取 PDF 链接。';
  }
  if (/不是有效 PDF/.test(message)) {
    return '目标地址返回的是网页而非 PDF（常见于登录页/验证页/跳转页），请先在浏览器中确认链接可直接访问 PDF。';
  }
  if (/过小/.test(message)) {
    return '下载内容过小，可能被站点拦截或返回了不完整文件。';
  }
  if (/未找到可用浏览器|浏览器不存在/.test(message)) {
    return '请安装 Microsoft Edge / Google Chrome，或通过环境变量 PAPER_MCP_BROWSER_PATH 指定浏览器可执行文件路径。';
  }
  if (/Timeout|超时|timeout/i.test(message)) {
    return '可增大环境变量 PAPER_MCP_DOWNLOAD_TIMEOUT_MS（默认 60000 毫秒）后重试。';
  }
  if (/拒绝写入|不允许|根目录|敏感目录/.test(message)) {
    return '请更换为普通的用户目录（如 D:\\Download），或检查 PAPER_MCP_ALLOWED_DOWNLOAD_ROOTS 配置。';
  }
  return '';
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function run(args: PaperPdfDownloadArgs) {
  const overwrite = args.overwrite === true;
  let outputPath: string | undefined;
  let normalizedFileName: string | undefined;
  let renamedFrom: string | undefined;
  let doiCandidate: string | null = null;

  try {
    const pdfUrl = validateHttpUrl(String(args.url ?? '').trim(), 'url');
    const localPath = String(args.local_path ?? '').trim();
    const rawFileName = String(args.file_name ?? '').trim();

    validateRequiredString(localPath, 'local_path');
    validateRequiredString(rawFileName, 'file_name');

    if (!isAbsolute(localPath)) {
      throw new Error('local_path 必须是本地绝对路径');
    }
    assertAllowedDirectory(localPath);

    normalizedFileName = normalizeFileName(rawFileName);
    const resolved = await resolveOutputPath(localPath, normalizedFileName, overwrite);
    outputPath = resolved.outputPath;
    renamedFrom = resolved.renamedFrom;
    const browserPath = pickBrowserPath();
    const referer = buildReferer(pdfUrl);

    // Sci-Hub 兜底用 DOI：优先使用显式传入的 doi，其次从 URL 中识别
    doiCandidate = normalizeDoi(String(args.doi ?? '')) ?? normalizeDoi(pdfUrl.toString());

    const result = await downloadPdfUsingBrowser({
      pdfUrl,
      referer,
      finalOutputPath: outputPath,
      browserPath,
      fileNameAdjusted: normalizedFileName !== rawFileName,
      renamedFrom,
      overwrite,
    });

    const notes: string[] = [];
    if (result.fileNameAdjusted) {
      notes.push(`- 文件名修正: 传入 file_name 未以 .pdf 结尾，已自动补全为 ${normalizedFileName}`);
    }
    if (result.renamedFrom) {
      notes.push(
        `- 防覆盖: 目标文件已存在，已自动另存为 ${basename(result.savedPath)}（原文件未被修改；如需覆盖请传 overwrite=true）`
      );
    }
    if (result.retriedWithDownloadParam) {
      notes.push(`- 自动重试: 首次页面内 fetch 失败后已追加 download=true，并通过浏览器导航重试成功`);
    }
    const suggestedName = parseContentDispositionFileName(result.contentDisposition);
    if (suggestedName && suggestedName !== basename(result.savedPath)) {
      notes.push(`- 服务端建议文件名: ${suggestedName}（仅作参考，未使用）`);
    }

    const downloadMethodNote = result.downloadMethod === 'browser-navigation' ? '浏览器导航' : '页面内 fetch';
    const noteText = notes.length > 0 ? `\n${notes.join('\n')}` : '';

    return {
      content: [
        {
          type: 'text' as const,
          text:
            '✅ PDF 下载成功\n\n' +
            `- 保存路径: ${result.savedPath}\n` +
            `- 文件大小: ${result.size} 字节 (${formatBytes(result.size)})\n` +
            `- 最终 URL: ${result.finalUrl}\n` +
            `- Referer: ${result.referer}\n` +
            `- 浏览器: ${result.browserPath}\n` +
            `- 下载方式: ${downloadMethodNote}\n` +
            `- Content-Type: ${result.contentType || 'unknown'}\n` +
            `- 校验方式: ${result.validation}${noteText}`,
        },
      ],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误';

    // Sci-Hub 兜底：常规浏览器下载失败且能识别 DOI 时尝试
    if (DOWNLOAD_CONFIG.SCIHUB_FALLBACK && outputPath && normalizedFileName && doiCandidate) {
      try {
        const sci = await fetchSciHubPdfViaBrowser(doiCandidate, { browserPath: pickBrowserPath() });
        const tempPath = `${outputPath}.downloading`;
        await mkdir(dirname(outputPath), { recursive: true });
        await writeFile(tempPath, sci.buffer);
        if (overwrite) {
          await rm(outputPath, { force: true }).catch(() => undefined);
        }
        await rename(tempPath, outputPath);

        const notes: string[] = [];
        if (normalizedFileName !== String(args.file_name ?? '').trim()) {
          notes.push(`- 文件名修正: 传入 file_name 未以 .pdf 结尾，已自动补全为 ${normalizedFileName}`);
        }
        if (renamedFrom) {
          notes.push(
            `- 防覆盖: 目标文件已存在，已自动另存为 ${basename(outputPath)}（原文件未被修改；如需覆盖请传 overwrite=true）`
          );
        }
        notes.push(`- 常规下载失败原因: ${message.slice(0, 200)}`);
        notes.push('- 说明: 已通过 Sci-Hub 镜像获取，仅限个人研究使用');

        return {
          content: [
            {
              type: 'text' as const,
              text:
                '✅ PDF 下载成功（Sci-Hub 兜底）\n\n' +
                `- 保存路径: ${outputPath}\n` +
                `- 文件大小: ${sci.buffer.length} 字节 (${formatBytes(sci.buffer.length)})\n` +
                `- DOI: ${sci.doi}\n` +
                `- Sci-Hub 镜像: ${sci.mirror}\n` +
                `- PDF 地址: ${sci.pdfUrl}\n` +
                `- 校验方式: 文件头 %PDF 且体积超过阈值\n` +
                notes.join('\n'),
            },
          ],
        };
      } catch (sciError) {
        const sciMessage = sciError instanceof Error ? sciError.message : String(sciError);
        const hint = buildErrorHint(message);
        return {
          content: [
            {
              type: 'text' as const,
              text:
                '❌ PDF 下载失败\n\n' +
                `- 原因: ${message}\n` +
                (hint ? `- 建议: ${hint}\n` : '') +
                `- Sci-Hub 兜底: 失败（${sciMessage}）\n` +
                `- 请求 URL: ${String(args.url ?? '')}\n` +
                `- 本地目录: ${String(args.local_path ?? '')}\n` +
                `- 文件名称: ${String(args.file_name ?? '')}`,
            },
          ],
        };
      }
    }

    const hint = buildErrorHint(message);
    return {
      content: [
        {
          type: 'text' as const,
          text:
            '❌ PDF 下载失败\n\n' +
            `- 原因: ${message}\n` +
            (hint ? `- 建议: ${hint}\n` : '') +
            `- 请求 URL: ${String(args.url ?? '')}\n` +
            `- 本地目录: ${String(args.local_path ?? '')}\n` +
            `- 文件名称: ${String(args.file_name ?? '')}`,
        },
      ],
    };
  }
}

// ---------------------------------------------------------------------------
// 导出工具定义
// ---------------------------------------------------------------------------

const downloadParameters = {
  type: 'object',
  properties: {
    url: {
      type: 'string',
      description: '待下载的 PDF URL，只支持 http/https',
    },
    local_path: {
      type: 'string',
      description: '保存 PDF 的本地绝对目录路径，例如 E:\\TMP',
    },
    file_name: {
      type: 'string',
      description: '保存文件名，例如 paper.pdf；如果未以 .pdf 结尾，服务端会自动补全',
    },
    overwrite: {
      type: 'boolean',
      description: '目标文件已存在时是否覆盖，默认 false（自动另存为 name-1.pdf，不修改原文件）',
    },
    doi: {
      type: 'string',
      description:
        '可选 DOI（如 10.1038/nature14539）。常规浏览器下载失败时用于 Sci-Hub 兜底；不传时会尝试从 url 中自动识别',
    },
  },
  required: ['url', 'local_path', 'file_name'],
} satisfies Tool['inputSchema'];

export const paperPdfDownload = {
  name: 'paper_pdf_download',
  description:
    '使用真实浏览器会话（puppeteer-core + 本机 Edge/Chrome）下载论文 PDF 到指定本地绝对目录并按给定文件名保存，适配 ACM 等带 Cloudflare/反爬策略的站点；默认不覆盖已有文件，自动补全 .pdf 后缀并校验 PDF 文件头。常规下载失败且能识别 DOI 时，默认尝试 Sci-Hub 镜像兜底（环境变量 PAPER_MCP_SCIHUB_FALLBACK=false 可关闭，仅限个人研究使用）。',
  parameters: downloadParameters,
  run,
};
