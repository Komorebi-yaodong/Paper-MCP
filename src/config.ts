import * as dotenv from 'dotenv';

// 加载环境变量：
// 1. 本地开发时，从项目根目录的 .env 文件加载
// 2. 在 Smithery 等平台部署时，由平台注入环境变量
dotenv.config();

/**
 * 解析正整数环境变量，非法值回退到默认值。
 */
function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/**
 * 解析分号/换行分隔的路径列表（Windows 路径自带盘符冒号，因此不使用 path.delimiter）。
 */
function parsePathList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(/[;\r\n]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined) return fallback;
  const value = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return fallback;
}

/**
 * 统一日志出口。
 * 注意：MCP stdio 模式下 stdout 是 JSON-RPC 协议通道，任何日志都必须写 stderr，
 * 否则会污染协议流。
 */
export function logInfo(...parts: unknown[]): void {
  if (!DEBUG_CONFIG.QUIET) {
    console.error('[paper-mcp]', ...parts);
  }
}

/** 调试日志：仅在 PAPER_MCP_DEBUG=true 时输出到 stderr */
export function logDebug(...parts: unknown[]): void {
  if (DEBUG_CONFIG.DEBUG) {
    console.error('[paper-mcp:debug]', ...parts);
  }
}

export const DEBUG_CONFIG = {
  /** 设为 true 时输出调试日志 */
  DEBUG: parseBoolean(process.env.PAPER_MCP_DEBUG, false),
  /** 设为 true 时静默所有 info 日志 */
  QUIET: parseBoolean(process.env.PAPER_MCP_QUIET, false),
};

export const OPENALEX_CONFIG = {
  /**
   * OpenAlex API 联系邮箱（用于 polite pool，官方建议配置）。
   * 1. 本地开发：在项目根目录 .env 中设置 OPENALEX_EMAIL=你的邮箱
   * 2. 平台部署：在平台环境变量中配置 OPENALEX_EMAIL
   * 未配置时不传 mailto 参数，功能不受影响。
   */
  EMAIL: (process.env.OPENALEX_EMAIL ?? '').trim(),

  /**
   * OpenAlex API Key（可选）。
   * - 无 key：按出口 IP 共享每日免费预算（约 $0.10/天），高频检索会触发 429 Insufficient budget
   * - 有 key（免费申请）：每日预算提升 10 倍（约 $1/天），每秒上限 30 次
   * 通过查询参数 api_key 传递（官方同时支持 Authorization: Bearer 头）。
   */
  API_KEY: (process.env.OPENALEX_API_KEY ?? '').trim(),

  /** OpenAlex API 服务器地址 */
  API_URL: 'https://api.openalex.org',

  /** 单次 HTTP 请求超时（毫秒） */
  TIMEOUT: parsePositiveInt(process.env.OPENALEX_TIMEOUT_MS, 30000),

  /** 429 / 5xx 失败时的额外重试次数 */
  MAX_RETRIES: 2,
};

export const DOWNLOAD_CONFIG = {
  /** 单次导航/下载超时（毫秒） */
  TIMEOUT_MS: parsePositiveInt(process.env.PAPER_MCP_DOWNLOAD_TIMEOUT_MS, 60000),

  /** 预热页面停留时间（毫秒），用于让站点下发 Cookie / 通过 JS 挑战 */
  WARMUP_DELAY_MS: parsePositiveInt(process.env.PAPER_MCP_WARMUP_MS, 4000),

  /** PDF 最小有效体积（字节），低于该值视为异常响应 */
  MIN_SIZE_BYTES: 10 * 1024,

  /**
   * 浏览器可执行文件路径（可选）。
   * 未设置时自动探测 Edge / Chrome / Chromium。
   */
  BROWSER_PATH: (process.env.PAPER_MCP_BROWSER_PATH ?? process.env.PUPPETEER_EXECUTABLE_PATH ?? '').trim(),

  /**
   * 允许写入的根目录白名单（可选，分号分隔的绝对路径）。
   * 为空表示不限制根目录，但仍会拒绝系统敏感目录。
   */
  ALLOWED_ROOTS: parsePathList(process.env.PAPER_MCP_ALLOWED_DOWNLOAD_ROOTS),

  /**
   * Sci-Hub 兜底下载开关（默认开启，仅限个人研究使用）。
   * 仅当常规浏览器下载失败且能确定 DOI 时，才尝试 Sci-Hub 镜像。
   * 设为 false 可完全关闭。
   */
  SCIHUB_FALLBACK: parseBoolean(process.env.PAPER_MCP_SCIHUB_FALLBACK, true),

  /** Sci-Hub 镜像列表（分号分隔），默认按顺序尝试（2026-12 实测 ee / ren 可直接返回论文页；ru / st 有人机验证） */
  SCIHUB_MIRRORS: (() => {
    const configured = parsePathList(process.env.PAPER_MCP_SCIHUB_MIRRORS);
    return configured.length > 0
      ? configured
      : ['https://sci-hub.ee', 'https://sci-hub.ren', 'https://sci-hub.ru', 'https://sci-hub.st'];
  })(),

  /** Sci-Hub 单镜像请求超时（毫秒） */
  SCIHUB_TIMEOUT_MS: parsePositiveInt(process.env.PAPER_MCP_SCIHUB_TIMEOUT_MS, 20000),
};
