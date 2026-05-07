import { existsSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import puppeteer from "puppeteer-core";

const PDF_DOWNLOAD_TIMEOUT_MS = 60000;
const PDF_MIN_SIZE_BYTES = 10 * 1024;
const PDF_SIGNATURE = "%PDF";
const BROWSER_WARMUP_DELAY_MS = 4000;

type PaperPdfDownloadArgs = {
  url: string;
  local_path: string;
  file_name: string;
};

type DownloadResult = {
  savedPath: string;
  size: number;
  finalUrl: string;
  contentType: string;
  validation: string;
  browserPath: string;
  referer: string;
  fileNameAdjusted: boolean;
  retriedWithDownloadParam: boolean;
  attemptedUrl: string;
  downloadMethod: "fetch" | "browser-navigation";
};

type BrowserFetchResult = {
  status: number;
  finalUrl: string;
  contentType: string;
  bytes: number;
  data: number[];
};

export const paperPdfDownload = {
  name: "paper_pdf_download",
  description: "使用真实浏览器会话下载论文 PDF 到指定本地目录并按给定文件名保存，适配 ACM 等带 Cloudflare/反爬策略的站点",
  parameters: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "待下载的 PDF URL，只支持 http/https"
      },
      local_path: {
        type: "string",
        description: "保存 PDF 的本地绝对目录路径，例如 E:\\TMP"
      },
      file_name: {
        type: "string",
        description: "保存文件名，例如 paper.pdf；如果未以 .pdf 结尾，服务端会自动补全"
      }
    },
    required: ["url", "local_path", "file_name"]
  },
  async run(args: PaperPdfDownloadArgs) {
    try {
      const pdfUrl = validateHttpUrl(String(args.url ?? "").trim(), "url");
      const localPath = String(args.local_path ?? "").trim();
      const rawFileName = String(args.file_name ?? "").trim();

      validateRequiredString(localPath, "local_path");
      validateRequiredString(rawFileName, "file_name");

      if (!isAbsolute(localPath)) {
        throw new Error("local_path 必须是本地绝对路径");
      }

      const normalizedFileName = normalizeFileName(rawFileName);
      const finalOutputPath = join(localPath, normalizedFileName);
      const browserPath = pickBrowserPath();
      const referer = buildReferer(pdfUrl);
      const result = await downloadPdfUsingBrowser({
        pdfUrl,
        referer,
        finalOutputPath,
        browserPath,
        fileNameAdjusted: normalizedFileName !== rawFileName
      });

      const fileNameAdjustedNote = result.fileNameAdjusted
        ? `\n- 文件名修正: 传入 file_name 未以 .pdf 结尾，已自动保存为 ${normalizedFileName}`
        : "";
      const retryNote = result.retriedWithDownloadParam
        ? `\n- 自动重试: 首次 fetch 失败后已追加 download=true，并通过浏览器导航重试成功\n- 重试请求 URL: ${result.attemptedUrl}`
        : `\n- 请求 URL: ${result.attemptedUrl}`;
      const downloadMethodNote = result.downloadMethod === "browser-navigation"
        ? "浏览器导航"
        : "页面内 fetch";

      return {
        content: [{
          type: "text",
          text:
            "✅ PDF 下载成功\n\n" +
            `- 保存路径: ${result.savedPath}\n` +
            `- 文件大小: ${result.size} 字节 (${formatBytes(result.size)})\n` +
            `- 最终 URL: ${result.finalUrl}\n` +
            `- Referer: ${result.referer}\n` +
            `- 浏览器: ${result.browserPath}\n` +
            `- 下载方式: ${downloadMethodNote}\n` +
            `- Content-Type: ${result.contentType || "unknown"}\n` +
            `- 校验方式: ${result.validation}${retryNote}${fileNameAdjustedNote}`
        }]
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知错误";
      return {
        content: [{
          type: "text",
          text:
            "❌ PDF 下载失败\n\n" +
            `- 原因: ${message}\n` +
            `- 请求 URL: ${String(args.url ?? "")}\n` +
            `- 本地目录: ${String(args.local_path ?? "")}\n` +
            `- 文件名称: ${String(args.file_name ?? "")}`
        }]
      };
    }
  }
};

function validateRequiredString(value: string, fieldName: string) {
  if (!value) {
    throw new Error(`${fieldName} 不能为空`);
  }
}

function validateHttpUrl(urlValue: string, fieldName: string): URL {
  validateRequiredString(urlValue, fieldName);

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlValue);
  } catch {
    throw new Error(`${fieldName} 不是合法 URL`);
  }

  if (!["http:", "https:"].includes(parsedUrl.protocol)) {
    throw new Error(`${fieldName} 仅支持 http 或 https 协议`);
  }

  return parsedUrl;
}

function normalizeFileName(fileName: string): string {
  if (basename(fileName) !== fileName) {
    throw new Error("file_name 只能是文件名，不能包含路径分隔符");
  }

  if (fileName === "." || fileName === "..") {
    throw new Error("file_name 非法");
  }

  return fileName.toLowerCase().endsWith(".pdf") ? fileName : `${fileName}.pdf`;
}

function buildReferer(pdfUrl: URL): string {
  if (pdfUrl.pathname.includes("/doi/pdf/")) {
    return `${pdfUrl.origin}${pdfUrl.pathname.replace("/doi/pdf/", "/doi/")}`;
  }

  return `${pdfUrl.origin}/`;
}


function buildRetryUrlWithDownloadParam(pdfUrl: URL): URL | null {
  if (pdfUrl.searchParams.has("download")) {
    return null;
  }

  const retryUrl = new URL(pdfUrl.toString());
  retryUrl.searchParams.set("download", "true");
  return retryUrl;
}

function pickBrowserPath(): string {
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error("未找到可用浏览器，请安装 Microsoft Edge 或 Google Chrome");
}

async function downloadPdfUsingBrowser(params: {
  pdfUrl: URL;
  referer: string;
  finalOutputPath: string;
  browserPath: string;
  fileNameAdjusted: boolean;
}): Promise<DownloadResult> {
  const { pdfUrl, referer, finalOutputPath, browserPath, fileNameAdjusted } = params;
  await mkdir(dirname(finalOutputPath), { recursive: true });

  const tempPath = `${finalOutputPath}.downloading`;
  await rm(tempPath, { force: true }).catch(() => undefined);
  await rm(finalOutputPath, { force: true }).catch(() => undefined);
  const browser = await puppeteer.launch({
    executablePath: browserPath,
    headless: true,
    args: [
      "--disable-blink-features=AutomationControlled",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=IsolateOrigins,site-per-process"
    ],
    defaultViewport: { width: 1400, height: 1000 }
  });

  const context = await browser.createBrowserContext();

  try {
    const page = await context.newPage();
    await page.setUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36");
    await page.setExtraHTTPHeaders({
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      "Upgrade-Insecure-Requests": "1",
      Referer: referer
    });
    page.setDefaultNavigationTimeout(PDF_DOWNLOAD_TIMEOUT_MS);
    page.setDefaultTimeout(PDF_DOWNLOAD_TIMEOUT_MS);

    try {
      await page.goto(referer, { waitUntil: "domcontentloaded", timeout: PDF_DOWNLOAD_TIMEOUT_MS });
      await delay(BROWSER_WARMUP_DELAY_MS);
    } catch {
      // warmup 失败时继续尝试直接下载
    }

    const cookies = await context.cookies();
    const cookieHeader = cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
    const downloadPayload = await fetchPdfWithRetry({
      page,
      pdfUrl,
      referer,
      cookieHeader
    });

    await writeFile(tempPath, downloadPayload.buffer);
    await rm(finalOutputPath, { force: true });
    await rename(tempPath, finalOutputPath);

    return {
      savedPath: finalOutputPath,
      size: downloadPayload.buffer.length,
      finalUrl: downloadPayload.finalUrl,
      contentType: downloadPayload.contentType,
      validation: "文件头以 %PDF 开头，且文件大小通过阈值检查",
      browserPath,
      referer,
      fileNameAdjusted,
      retriedWithDownloadParam: downloadPayload.retriedWithDownloadParam,
      attemptedUrl: downloadPayload.attemptedUrl,
      downloadMethod: downloadPayload.downloadMethod
    };
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    await rm(finalOutputPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    await context.close();
    await browser.close();
  }
}

type FetchPdfPayload = {
  buffer: Buffer;
  finalUrl: string;
  contentType: string;
  attemptedUrl: string;
  retriedWithDownloadParam: boolean;
  downloadMethod: "fetch" | "browser-navigation";
};

async function fetchPdfWithRetry(params: {
  page: puppeteer.Page;
  pdfUrl: URL;
  referer: string;
  cookieHeader: string;
}): Promise<FetchPdfPayload> {
  const { page, pdfUrl, referer, cookieHeader } = params;

  try {
    return await fetchPdfOnce({
      page,
      targetUrl: pdfUrl,
      referer,
      cookieHeader,
      retriedWithDownloadParam: false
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
        retriedWithDownloadParam: true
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
  cookieHeader: string;
  retriedWithDownloadParam: boolean;
}): Promise<FetchPdfPayload> {
  const { page, targetUrl, referer, cookieHeader, retriedWithDownloadParam } = params;
  const result = await page.evaluate(
    async ({ targetUrlValue, refererValue, cookieHeaderValue }) => {
      const headers: Record<string, string> = {
        Accept: "application/pdf,text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        "Upgrade-Insecure-Requests": "1"
      };
      if (refererValue) {
        headers.Referer = refererValue;
      }
      if (cookieHeaderValue) {
        headers.Cookie = cookieHeaderValue;
      }

      const response = await fetch(targetUrlValue, {
        method: "GET",
        headers,
        credentials: "include"
      });

      const contentType = response.headers.get("content-type") || "";
      const arrayBuffer = await response.arrayBuffer();
      const data = Array.from(new Uint8Array(arrayBuffer));

      return {
        status: response.status,
        finalUrl: response.url,
        contentType,
        bytes: data.length,
        data
      };
    },
    {
      targetUrlValue: targetUrl.toString(),
      refererValue: referer,
      cookieHeaderValue: cookieHeader
    }
  ) as BrowserFetchResult;

  if (!result) {
    throw new Error("浏览器下载没有返回结果");
  }

  const buffer = Buffer.from(result.data);
  validatePdfResponse(buffer, result.contentType, result.status);

  return {
    buffer,
    finalUrl: result.finalUrl,
    contentType: result.contentType,
    attemptedUrl: targetUrl.toString(),
    retriedWithDownloadParam,
    downloadMethod: "fetch"
  };
}


async function fetchPdfByBrowserNavigation(params: {
  page: puppeteer.Page;
  targetUrl: URL;
  retriedWithDownloadParam: boolean;
}): Promise<FetchPdfPayload> {
  const { page, targetUrl, retriedWithDownloadParam } = params;
  const response = await page.goto(targetUrl.toString(), {
    waitUntil: "networkidle0",
    timeout: PDF_DOWNLOAD_TIMEOUT_MS
  });

  if (!response) {
    throw new Error("浏览器导航后未拿到响应对象");
  }

  const buffer = Buffer.from(await response.buffer());
  const contentType = response.headers()["content-type"] || "";
  validatePdfResponse(buffer, contentType, response.status());

  return {
    buffer,
    finalUrl: response.url(),
    contentType,
    attemptedUrl: targetUrl.toString(),
    retriedWithDownloadParam,
    downloadMethod: "browser-navigation"
  };
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validatePdfResponse(buffer: Buffer, contentType: string, statusCode: number) {
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error(`远程服务器返回 ${statusCode}`);
  }

  if (buffer.length === 0) {
    throw new Error("下载结果为空文件");
  }

  const isPdfByHeader = buffer.subarray(0, PDF_SIGNATURE.length).toString("utf8") === PDF_SIGNATURE;
  const isPdfByContentType = contentType.toLowerCase().includes("application/pdf");
  const looksLikeHtml = detectHtmlContent(buffer);

  if ((!isPdfByHeader && !isPdfByContentType) || (looksLikeHtml && !isPdfByHeader)) {
    const preview = buffer
      .subarray(0, 200)
      .toString("utf8")
      .replace(/\s+/g, " ")
      .trim();

    throw new Error(
      `响应内容不是有效 PDF（status=${statusCode}；content-type=${contentType || "unknown"}；preview=${preview || "[empty or binary]"}）`
    );
  }

  if (buffer.length <= PDF_MIN_SIZE_BYTES) {
    throw new Error(`下载结果过小，疑似不是完整 PDF（${buffer.length} 字节）`);
  }
}

function detectHtmlContent(buffer: Buffer): boolean {
  const snippet = buffer.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  return snippet.startsWith("<!doctype html") || snippet.startsWith("<html") || snippet.includes("<html");
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  return `${size.toFixed(unitIndex === 0 ? 0 : 2)} ${units[unitIndex]}`;
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
