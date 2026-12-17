import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { OPENALEX_CONFIG, logDebug } from '../config.js';

// ---------------------------------------------------------------------------
// 类型定义
// ---------------------------------------------------------------------------

export type PaperSearchArgs = {
  query: string;
  research_focus?: string;
  academic_level?: string;
  time_scope?: string;
  field_specificity?: string;
  citation_threshold?: string;
  include_preprints?: boolean;
  author_reputation?: string;
  num_results?: number;
  exclude_keywords?: string;
};

const RESEARCH_FOCUS = ['cutting_edge', 'foundational', 'survey', 'empirical', 'methodological'] as const;
const ACADEMIC_LEVEL = ['top_tier', 'high_quality', 'mainstream', 'all'] as const;
const TIME_SCOPE = ['latest', 'recent', 'established', 'comprehensive'] as const;
const FIELD_SPECIFICITY = ['narrow', 'focused', 'broad'] as const;
const CITATION_THRESHOLD = ['highly_cited', 'well_recognized', 'emerging', 'all'] as const;
const AUTHOR_REPUTATION = ['renowned', 'established', 'all'] as const;

export type ResearchFocus = (typeof RESEARCH_FOCUS)[number];
export type AcademicLevel = (typeof ACADEMIC_LEVEL)[number];
export type TimeScope = (typeof TIME_SCOPE)[number];
export type FieldSpecificity = (typeof FIELD_SPECIFICITY)[number];
export type CitationThreshold = (typeof CITATION_THRESHOLD)[number];
export type AuthorReputation = (typeof AUTHOR_REPUTATION)[number];

export type NormalizedSearchArgs = {
  query: string;
  researchFocus: ResearchFocus;
  academicLevel: AcademicLevel;
  timeScope: TimeScope;
  fieldSpecificity: FieldSpecificity;
  citationThreshold: CitationThreshold;
  includePreprints: boolean;
  authorReputation: AuthorReputation;
  numResults: number;
  excludeKeywords: string[];
};

export type MatchMode = 'exact' | 'related' | 'broad';

export type SearchStrategy = {
  primaryQuery: string;
  /** OpenAlex filter 表达式片段列表 */
  filters: string[];
  /** OpenAlex sort 表达式（undefined 表示按相关度） */
  sort?: string;
  /** 标题/摘要中不得出现的词（小写） */
  excludeTerms: string[];
  /** 标题/摘要中至少出现其一 */
  includeTerms: string[];
  /** 标题中至少出现其一（用于 survey 等） */
  titleMustMatchAny: string[];
  matchMode: MatchMode;
  /** 客户端相关性门槛（0 表示不设门槛） */
  minRelevanceRatio: number;
  /** 作者声誉门槛：作者最高 h-index 需达到该值（0 表示不设门槛） */
  minAuthorHIndex: number;
  authorReputation: AuthorReputation;
  description: string;
  /** 是否为放宽后的兜底策略 */
  relaxed: boolean;
};

export type PaperAuthorStats = {
  maxH: number;
  meanTopH: number;
  matchedAuthors: number;
};

export type AuthorStat = {
  hIndex: number;
  worksCount: number;
};

export type ScoreBreakdown = {
  relevance: number;
  recency: number;
  citations: number;
  quality: number;
  authority: number;
};

export type ScoredPaper = Record<string, any> & {
  intelligentScore: number;
  scoreBreakdown: ScoreBreakdown;
};

export type SearchMeta = {
  candidateCount: number;
  totalAvailable: number;
  filteredCount: number;
  relaxed: boolean;
  authorStatsUsed: boolean;
};

export const RANKING_WEIGHTS: ScoreBreakdown = {
  relevance: 0.3,
  recency: 0.2,
  citations: 0.2,
  quality: 0.15,
  authority: 0.15,
};

const REQUEST_TIMEOUT_MS = OPENALEX_CONFIG.TIMEOUT;

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

function pickEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (allowed as readonly string[]).includes(normalized) ? (normalized as T) : fallback;
}

export function parseCsv(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  return String(value)
    .split(/[,，;；\n]+/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 生成 N 个月前的 ISO 日期（YYYY-MM-DD） */
export function isoDateMonthsAgo(months: number, now: Date = new Date()): string {
  const date = new Date(now.getTime());
  date.setMonth(date.getMonth() - months);
  return date.toISOString().slice(0, 10);
}

/** 清理用于 OpenAlex filter 值的查询串（避免逗号/竖线等破坏 filter 语法） */
export function sanitizeFilterValue(value: string): string {
  return value
    .replace(/[,|:!()"'\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 取 OpenAlex ID 的短形式（W123 / A456） */
export function shortOpenAlexId(id: unknown): string | null {
  if (typeof id !== 'string' || !id) return null;
  const short = id.split('/').pop();
  return short ? short : null;
}

/**
 * 为 OpenAlex 请求 URL 追加鉴权参数：
 * - mailto：polite pool 联系邮箱（可选）
 * - api_key：OpenAlex API Key（可选，官方也支持 Authorization: Bearer 头）
 */
export function applyOpenAlexAuth(url: URL, apiKey: string, email: string): URL {
  if (email) url.searchParams.set('mailto', email);
  if (apiKey) url.searchParams.set('api_key', apiKey);
  return url;
}

/** 论文唯一键 */
function paperKey(paper: any): string {
  return String(paper?.id ?? paper?.doi ?? paper?.display_name ?? '');
}

// ---------------------------------------------------------------------------
// 参数归一化
// ---------------------------------------------------------------------------

export function normalizeSearchArgs(args: PaperSearchArgs): NormalizedSearchArgs {
  const rawNum = Number(args.num_results);
  const numResults = Number.isFinite(rawNum) && rawNum > 0 ? clamp(Math.floor(rawNum), 1, 30) : 15;

  return {
    query: String(args.query ?? '').trim(),
    researchFocus: pickEnum(args.research_focus, RESEARCH_FOCUS, 'cutting_edge'),
    academicLevel: pickEnum(args.academic_level, ACADEMIC_LEVEL, 'high_quality'),
    timeScope: pickEnum(args.time_scope, TIME_SCOPE, 'recent'),
    fieldSpecificity: pickEnum(args.field_specificity, FIELD_SPECIFICITY, 'focused'),
    citationThreshold: pickEnum(args.citation_threshold, CITATION_THRESHOLD, 'well_recognized'),
    includePreprints: args.include_preprints !== false,
    authorReputation: pickEnum(args.author_reputation, AUTHOR_REPUTATION, 'all'),
    numResults,
    excludeKeywords: parseCsv(args.exclude_keywords),
  };
}

// ---------------------------------------------------------------------------
// 策略构建
// ---------------------------------------------------------------------------

const TIME_MONTHS: Record<TimeScope, number | null> = {
  latest: 6,
  recent: 24,
  established: 60,
  comprehensive: null,
};

const TIME_LABELS: Record<TimeScope, string> = {
  latest: '最新 6 个月',
  recent: '最近 2 年',
  established: '近 5 年',
  comprehensive: '不限时间',
};

const CITATION_BASE: Record<CitationThreshold, number> = {
  highly_cited: 50,
  well_recognized: 10,
  emerging: 2,
  all: 0,
};

const CITATION_LABELS: Record<CitationThreshold, string> = {
  highly_cited: '高被引(>50)',
  well_recognized: '良好认可(>10)',
  emerging: '新兴(>2)',
  all: '不限引用',
};

const ACADEMIC_FLOOR: Record<AcademicLevel, number> = {
  top_tier: 10,
  high_quality: 5,
  mainstream: 1,
  all: 0,
};

const AUTHOR_H_THRESHOLD: Record<AuthorReputation, number> = {
  renowned: 25,
  established: 8,
  all: 0,
};

export function buildIntelligentSearchStrategy(norm: NormalizedSearchArgs): SearchStrategy {
  const filters: string[] = [];
  const excludeTerms: string[] = [];
  const includeTerms: string[] = [];
  const titleMustMatchAny: string[] = [];
  const descParts: string[] = [];
  let sort: string | undefined;

  // 1) 时间范围：使用 from_publication_date 精确到天（原实现只到年份，会把 6 个月放宽到 12 个月）
  const months = TIME_MONTHS[norm.timeScope];
  if (months !== null) {
    filters.push(`from_publication_date:${isoDateMonthsAgo(months)}`);
  }
  descParts.push(TIME_LABELS[norm.timeScope]);

  // 2) 学术水平：OpenAlex 没有“顶级期刊”字段，使用 is_core + 来源类型作为可验证代理
  switch (norm.academicLevel) {
    case 'top_tier':
      filters.push('primary_location.source.is_core:true', 'primary_location.source.type:journal|conference');
      descParts.push('核心收录期刊/会议(core)');
      break;
    case 'high_quality':
      filters.push('primary_location.source.is_core:true');
      descParts.push('核心收录来源(core)');
      break;
    case 'mainstream':
      descParts.push('主流及以上');
      break;
    case 'all':
      descParts.push('不限学术水平');
      break;
  }

  // 3) 引用门槛：学术水平下限与 citation_threshold 取最大值，只生成一个 cited_by_count 过滤键
  //    （OpenAlex 对重复 filter key 后者覆盖前者，原实现会拼出多个 cited_by_count 造成语义漂移）
  let minCitations = Math.max(CITATION_BASE[norm.citationThreshold], ACADEMIC_FLOOR[norm.academicLevel]);

  // 4) 研究重点
  switch (norm.researchFocus) {
    case 'cutting_edge':
      sort = 'publication_date:desc';
      descParts.push('前沿研究');
      break;
    case 'foundational': {
      sort = 'cited_by_count:desc';
      // 基础理论通常需要较高引用；若同时限制在最近 2 年，100 引用几乎必然为空，自动降档
      const floor = norm.timeScope === 'latest' || norm.timeScope === 'recent' ? 20 : 100;
      minCitations = Math.max(minCitations, floor);
      descParts.push(`基础理论(引用>${floor})`);
      break;
    }
    case 'survey':
      // OpenAlex 的 title.search 不支持正则/括号 OR，改为客户端标题匹配，稳定可靠
      titleMustMatchAny.push('review', 'survey', 'tutorial', 'overview');
      sort = 'cited_by_count:desc';
      descParts.push('综述文献(标题含 review/survey/tutorial/overview)');
      break;
    case 'empirical':
      filters.push('has_fulltext:true');
      excludeTerms.push('theoretical', 'conceptual', 'review');
      descParts.push('实证研究(有全文，排除理论/综述词)');
      break;
    case 'methodological':
      includeTerms.push('method', 'approach', 'algorithm', 'framework', 'model');
      descParts.push('方法论(标题/摘要含 method/approach/algorithm/framework/model)');
      break;
  }

  // 5) 领域专一性：narrow 追加 title_and_abstract.search 过滤；focused/broad 用不同相关性门槛
  let matchMode: MatchMode = 'related';
  let minRelevanceRatio = 0.2;
  switch (norm.fieldSpecificity) {
    case 'narrow': {
      matchMode = 'exact';
      minRelevanceRatio = 0.6;
      const safeQuery = sanitizeFilterValue(norm.query);
      if (safeQuery) {
        filters.push(`title_and_abstract.search:${safeQuery}`);
      }
      descParts.push('精确匹配(标题/摘要检索)');
      break;
    }
    case 'focused':
      matchMode = 'related';
      minRelevanceRatio = 0.2;
      descParts.push('相关领域');
      break;
    case 'broad':
      matchMode = 'broad';
      minRelevanceRatio = 0;
      descParts.push('跨学科');
      break;
  }

  // 6) 预印本控制：OpenAlex 中预印本 type=preprint，使用否定过滤（原实现 type:journal-article 为非法值，会 400）
  if (!norm.includePreprints) {
    filters.push('type:!preprint');
    descParts.push('排除预印本');
  }

  // 7) 引用过滤（合并后的单一门槛）
  if (minCitations > 0) {
    filters.push(`cited_by_count:>${minCitations}`);
  }
  descParts.push(CITATION_LABELS[norm.citationThreshold]);

  // 8) 排除关键词（客户端）
  for (const term of norm.excludeKeywords) {
    if (!excludeTerms.includes(term)) excludeTerms.push(term);
  }
  if (norm.excludeKeywords.length > 0) {
    descParts.push(`排除关键词: ${norm.excludeKeywords.join('/')}`);
  }

  // 9) 作者声誉门槛（客户端，需批量查询作者 h-index）
  const minAuthorHIndex = AUTHOR_H_THRESHOLD[norm.authorReputation];
  if (minAuthorHIndex > 0) {
    descParts.push(`作者声誉: ${norm.authorReputation}(最高 h-index ≥ ${minAuthorHIndex})`);
  }

  // 10) 摘要约束：broad 模式放宽，其余要求有摘要
  if (norm.fieldSpecificity !== 'broad') {
    filters.push('has_abstract:true');
  }

  return {
    primaryQuery: norm.query,
    filters,
    sort,
    excludeTerms,
    includeTerms,
    titleMustMatchAny,
    matchMode,
    minRelevanceRatio,
    minAuthorHIndex,
    authorReputation: norm.authorReputation,
    description: descParts.join('，'),
    relaxed: false,
  };
}

/** 零结果时的兜底策略：仅保留关键词、摘要与预印本约束 */
export function buildRelaxedStrategy(strategy: SearchStrategy): SearchStrategy {
  const keptFilters = strategy.filters.filter(
    (filter) => filter === 'has_abstract:true' || filter === 'type:!preprint'
  );

  return {
    ...strategy,
    filters: keptFilters,
    sort: undefined,
    includeTerms: [],
    titleMustMatchAny: [],
    matchMode: 'broad',
    minRelevanceRatio: 0,
    minAuthorHIndex: 0,
    authorReputation: 'all',
    relaxed: true,
    description: `${strategy.description}；原始条件无结果，已自动放宽为宽松检索（仅保留关键词匹配${keptFilters.length ? '与基础约束' : ''}）`,
  };
}

// ---------------------------------------------------------------------------
// 文本处理与打分辅助
// ---------------------------------------------------------------------------

/** 解码 OpenAlex 倒排索引摘要；无摘要返回空字符串（不再返回占位符污染打分） */
export function decodeAbstract(invertedIndex: Record<string, number[]> | null | undefined): string {
  if (!invertedIndex) return '';

  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) {
      pairs.push([position, word]);
    }
  }

  pairs.sort((a, b) => a[0] - b[0]);
  return pairs.map((pair) => pair[1]).join(' ');
}

/** 清理 HTML 标签与实体 */
export function cleanHtml(text: string | null | undefined): string {
  if (!text) return '';
  return String(text)
    .replace(/<[^>]+>/g, '')
    .replace(/&[^;]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'in', 'on', 'for', 'to', 'and', 'or', 'with', 'by', 'from', 'at', 'as', 'is', 'are', 'be', 'how', 'what', 'why', 'using', 'based', 'via',
]);

/**
 * 查询分词：
 * - 拉丁文按空白与标点切分，去除停用词
 * - 中文整段无空格时补充二元组（bigram），避免整句只算一个 token 导致相关性恒为 0
 */
export function tokenizeQuery(query: string): string[] {
  const tokens = new Set<string>();
  const rawTokens = query
    .toLowerCase()
    .split(/[\s,;，、。.!?！？:：()（）"'“”‘’[\]【】<>《》/\\|]+/u)
    .filter(Boolean);

  for (const token of rawTokens) {
    if (token.length <= 1) continue;
    if (!/[\u4e00-\u9fff]/.test(token) && STOP_WORDS.has(token)) continue;
    tokens.add(token);

    if (/[\u4e00-\u9fff]/.test(token)) {
      const chars = Array.from(token);
      for (let i = 0; i < chars.length - 1; i += 1) {
        tokens.add(chars[i] + chars[i + 1]);
      }
    }
  }

  return [...tokens];
}

/** 命中 token 比例（0-1） */
export function computeTokenMatchRatio(tokens: string[], text: string): number {
  if (tokens.length === 0) return 0;
  const haystack = text.toLowerCase();
  let matched = 0;
  for (const token of tokens) {
    if (haystack.includes(token)) matched += 1;
  }
  return matched / tokens.length;
}

function getPublicationTime(paper: any): number | null {
  if (typeof paper?.publication_date === 'string') {
    const time = Date.parse(paper.publication_date);
    if (!Number.isNaN(time)) return time;
  }
  if (paper?.publication_year) {
    const time = Date.parse(`${paper.publication_year}-07-01`);
    if (!Number.isNaN(time)) return time;
  }
  return null;
}

/** 相关性评分（0-1）：标题命中占 70%，摘要命中占 30% */
export function calculateRelevanceScore(paper: any, queryOrTokens: string | string[]): number {
  const tokens = Array.isArray(queryOrTokens) ? queryOrTokens : tokenizeQuery(queryOrTokens);
  if (tokens.length === 0) return 0;

  const title = cleanHtml(paper?.display_name || paper?.title || '').toLowerCase();
  const abstract = decodeAbstract(paper?.abstract_inverted_index).toLowerCase();

  const titleRatio = computeTokenMatchRatio(tokens, title);
  const abstractRatio = computeTokenMatchRatio(tokens, abstract);

  return Math.min(titleRatio * 0.7 + abstractRatio * 0.3, 1);
}

/** 时效性评分（0-1）：按发表时间距今天数折算 */
export function calculateRecencyScore(paper: any, now: number = Date.now()): number {
  const publishedAt = getPublicationTime(paper);
  if (publishedAt === null) return 0.2;

  const months = (now - publishedAt) / (1000 * 60 * 60 * 24 * 30.44);
  if (months <= 12) return 1;
  if (months <= 24) return 0.85;
  if (months <= 36) return 0.7;
  if (months <= 60) return 0.5;
  return 0.3;
}

/** 引用影响力评分（0-1）：按年均引用数折算 */
export function calculateCitationScore(paper: any, now: number = Date.now()): number {
  const citations = Number(paper?.cited_by_count ?? 0);
  const publishedAt = getPublicationTime(paper);
  const years = publishedAt === null ? 1 : Math.max((now - publishedAt) / (1000 * 60 * 60 * 24 * 365.25), 1);
  const avgPerYear = citations / years;

  if (avgPerYear >= 20) return 1;
  if (avgPerYear >= 10) return 0.8;
  if (avgPerYear >= 5) return 0.6;
  if (avgPerYear >= 2) return 0.4;
  if (avgPerYear >= 1) return 0.2;
  return 0.1;
}

/** 学术质量评分（0-1）：基于来源类型、是否核心收录、归一化引用分位与摘要完整度 */
export function calculateQualityScore(paper: any): number {
  let score = 0.3;

  const source = paper?.primary_location?.source;
  if (source?.is_core) score += 0.25;
  if (source?.type === 'journal' || source?.type === 'conference') score += 0.15;
  if (paper?.type && paper.type !== 'preprint') score += 0.1;

  const percentile = paper?.citation_normalized_percentile;
  if (percentile?.is_in_top_10_percent) score += 0.15;
  else if (typeof percentile?.value === 'number' && percentile.value >= 0.5) score += 0.05;

  const abstractLength = decodeAbstract(paper?.abstract_inverted_index).length;
  if (abstractLength > 100) score += 0.05;
  if (abstractLength > 200) score += 0.05;

  return Math.min(score, 1);
}

/** 作者权威性评分（0-1）：作者数、机构合作度，以及可选的作者 h-index 统计 */
export function calculateAuthorityScore(paper: any, authorStats?: PaperAuthorStats): number {
  const authorships = Array.isArray(paper?.authorships) ? paper.authorships : [];
  if (authorships.length === 0) return 0.15;

  let score = 0.15;

  const authorCount = authorships.length;
  if (authorCount >= 2 && authorCount <= 8) score += 0.25;

  const institutions = new Set<string>();
  for (const authorship of authorships) {
    for (const institution of authorship?.institutions ?? []) {
      if (institution?.display_name) institutions.add(institution.display_name);
    }
  }
  if (institutions.size > 1) score += 0.2;
  if (institutions.size > 3) score += 0.2;

  if (authorStats && authorStats.matchedAuthors > 0) {
    if (authorStats.meanTopH >= 40) score += 0.3;
    else if (authorStats.meanTopH >= 20) score += 0.2;
    else if (authorStats.meanTopH >= 10) score += 0.1;
  }

  return Math.min(score, 1);
}

// ---------------------------------------------------------------------------
// 作者统计（h-index）批量查询
// ---------------------------------------------------------------------------

/** 从候选论文中收集作者 ID 并批量查询 h-index（每批最多 50 个，失败自动忽略） */
export async function fetchAuthorStats(
  papers: any[],
  email: string,
  apiUrl: string
): Promise<Map<string, AuthorStat>> {
  const ids = new Set<string>();
  for (const paper of papers) {
    for (const authorship of paper?.authorships ?? []) {
      const shortId = shortOpenAlexId(authorship?.author?.id);
      if (shortId) ids.add(shortId);
    }
  }

  const idList = [...ids].slice(0, 400);
  const stats = new Map<string, AuthorStat>();
  const chunkSize = 50;

  for (let i = 0; i < idList.length; i += chunkSize) {
    const chunk = idList.slice(i, i + chunkSize);
    const url = new URL(`${apiUrl}/authors`);
    url.searchParams.set('filter', `openalex_id:${chunk.join('|')}`);
    url.searchParams.set('per-page', String(chunk.length));
    url.searchParams.set('select', 'id,display_name,works_count,summary_stats');
    applyOpenAlexAuth(url, OPENALEX_CONFIG.API_KEY, email);

    try {
      const data = await fetchJsonWithRetry(url.toString());
      for (const author of data?.results ?? []) {
        const shortId = shortOpenAlexId(author?.id);
        if (!shortId) continue;
        stats.set(shortId, {
          hIndex: Number(author?.summary_stats?.h_index ?? 0),
          worksCount: Number(author?.works_count ?? 0),
        });
      }
    } catch (error) {
      logDebug('作者统计查询失败（已忽略）:', error instanceof Error ? error.message : String(error));
    }

    if (i + chunkSize < idList.length) await sleep(150);
  }

  return stats;
}

/** 为每篇论文计算作者 h-index 统计（前 3 位作者均值 + 最高值） */
export function buildPaperAuthorStats(
  papers: any[],
  authorStats: Map<string, AuthorStat>
): Map<string, PaperAuthorStats> {
  const result = new Map<string, PaperAuthorStats>();

  for (const paper of papers) {
    const hIndexes: number[] = [];
    for (const authorship of paper?.authorships ?? []) {
      const shortId = shortOpenAlexId(authorship?.author?.id);
      if (!shortId) continue;
      const stat = authorStats.get(shortId);
      if (stat) hIndexes.push(stat.hIndex);
    }

    if (hIndexes.length === 0) {
      result.set(paperKey(paper), { maxH: 0, meanTopH: 0, matchedAuthors: 0 });
      continue;
    }

    const sorted = [...hIndexes].sort((a, b) => b - a);
    const top = sorted.slice(0, 3);
    result.set(paperKey(paper), {
      maxH: sorted[0],
      meanTopH: top.reduce((sum, value) => sum + value, 0) / top.length,
      matchedAuthors: hIndexes.length,
    });
  }

  return result;
}

// ---------------------------------------------------------------------------
// 客户端过滤与排序
// ---------------------------------------------------------------------------

export function applyClientFilters(
  papers: any[],
  strategy: SearchStrategy,
  authorStatsByPaper?: Map<string, PaperAuthorStats>
): any[] {
  const queryTokens = tokenizeQuery(strategy.primaryQuery);

  return papers.filter((paper) => {
    if (!paper || typeof paper !== 'object') return false;

    const title = cleanHtml(paper.display_name || paper.title || '');
    const abstract = decodeAbstract(paper.abstract_inverted_index);
    const text = `${title} ${abstract}`.toLowerCase();

    // 排除关键词
    if (strategy.excludeTerms.length > 0 && strategy.excludeTerms.some((term) => term && text.includes(term))) {
      return false;
    }

    // 包含关键词（至少其一）
    if (strategy.includeTerms.length > 0 && !strategy.includeTerms.some((term) => text.includes(term))) {
      return false;
    }

    // 标题必须命中其一（综述等）
    if (strategy.titleMustMatchAny.length > 0) {
      const titleLower = title.toLowerCase();
      if (!strategy.titleMustMatchAny.some((term) => titleLower.includes(term))) return false;
    }

    // 基础质量：需有摘要与作者
    if (!paper.abstract_inverted_index || !Array.isArray(paper.authorships) || paper.authorships.length === 0) {
      return false;
    }

    // 相关性门槛（实现 field_specificity）
    if (strategy.minRelevanceRatio > 0 && queryTokens.length > 0) {
      const ratio = computeTokenMatchRatio(queryTokens, text);
      if (ratio < strategy.minRelevanceRatio) return false;
    }

    // 作者声誉门槛
    if (strategy.minAuthorHIndex > 0) {
      const stats = authorStatsByPaper?.get(paperKey(paper));
      if (!stats || stats.maxH < strategy.minAuthorHIndex) return false;
    }

    return true;
  });
}

export function intelligentRanking(
  papers: any[],
  strategy: SearchStrategy,
  authorStatsByPaper?: Map<string, PaperAuthorStats>
): ScoredPaper[] {
  const queryTokens = tokenizeQuery(strategy.primaryQuery);

  return papers
    .map((paper) => {
      const breakdown: ScoreBreakdown = {
        relevance: calculateRelevanceScore(paper, queryTokens),
        recency: calculateRecencyScore(paper),
        citations: calculateCitationScore(paper),
        quality: calculateQualityScore(paper),
        authority: calculateAuthorityScore(paper, authorStatsByPaper?.get(paperKey(paper))),
      };

      const intelligentScore =
        breakdown.relevance * RANKING_WEIGHTS.relevance +
        breakdown.recency * RANKING_WEIGHTS.recency +
        breakdown.citations * RANKING_WEIGHTS.citations +
        breakdown.quality * RANKING_WEIGHTS.quality +
        breakdown.authority * RANKING_WEIGHTS.authority;

      return { ...paper, intelligentScore, scoreBreakdown: breakdown } as ScoredPaper;
    })
    .sort((a, b) => b.intelligentScore - a.intelligentScore);
}

// ---------------------------------------------------------------------------
// OpenAlex API 访问
// ---------------------------------------------------------------------------

async function fetchJsonWithRetry(url: string, maxAttempts: number = OPENALEX_CONFIG.MAX_RETRIES + 1): Promise<any> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          Accept: 'application/json',
          'User-Agent': `paper-mcp-server (${OPENALEX_CONFIG.EMAIL || 'no-email'})`,
        },
      });

      if (response.ok) {
        return await response.json();
      }

      const body = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      const error = new Error(`OpenAlex API ${response.status}${body ? `: ${body}` : ''}`);

      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === maxAttempts) throw error;
      lastError = error;
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      const isNetworkError = error instanceof TypeError;
      const isRetryableStatus = /OpenAlex API (429|5\d\d)/.test(message);

      if (attempt === maxAttempts || !(isTimeout || isNetworkError || isRetryableStatus)) {
        throw error;
      }
    }

    await sleep(attempt * 1000);
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

type WorksPage = { results: any[]; total: number };

async function fetchWorksPage(
  strategy: SearchStrategy,
  options: { perPage: number; page: number; email: string; apiUrl: string }
): Promise<WorksPage> {
  const url = new URL(`${options.apiUrl}/works`);
  url.searchParams.set('search', strategy.primaryQuery);
  url.searchParams.set('per-page', String(options.perPage));
  url.searchParams.set('page', String(options.page));
  if (strategy.sort) url.searchParams.set('sort', strategy.sort);
  if (strategy.filters.length > 0) url.searchParams.set('filter', strategy.filters.join(','));
  applyOpenAlexAuth(url, OPENALEX_CONFIG.API_KEY, options.email);

  const data = await fetchJsonWithRetry(url.toString());
  return {
    results: Array.isArray(data?.results) ? data.results : [],
    total: Number(data?.meta?.count ?? 0),
  };
}

/**
 * 召回候选论文。OpenAlex 的 /works 列表已返回完整对象（含摘要倒排索引、作者、机构、OA 链接），
 * 无需像原实现那样逐篇再请求 /works/{id}（N 次串行请求 + 300ms 间隔）。
 * 若 narrow 模式的 title_and_abstract.search 过滤导致 400，自动剔除该过滤重试一次。
 */
async function collectCandidates(
  strategy: SearchStrategy,
  options: { perPage: number; pages: number; email: string; apiUrl: string }
): Promise<{ papers: any[]; total: number; pagesFetched: number }> {
  const papers: any[] = [];
  let total = 0;
  let pagesFetched = 0;

  for (let page = 1; page <= options.pages; page += 1) {
    let pageData: WorksPage;
    try {
      pageData = await fetchWorksPage(strategy, { ...options, page });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const narrowFilterIndex = strategy.filters.findIndex((filter) => filter.startsWith('title_and_abstract.search:'));
      if (/OpenAlex API 400/.test(message) && narrowFilterIndex >= 0) {
        logDebug('title_and_abstract.search 过滤被拒绝，移除后重试');
        strategy.filters.splice(narrowFilterIndex, 1);
        pageData = await fetchWorksPage(strategy, { ...options, page });
      } else {
        throw error;
      }
    }

    pagesFetched += 1;
    total = pageData.total;
    papers.push(...pageData.results);

    if (pageData.results.length < options.perPage) break;
    if (papers.length >= total) break;
  }

  return { papers, total, pagesFetched };
}

// ---------------------------------------------------------------------------
// 结果格式化
// ---------------------------------------------------------------------------

function extractTopics(paper: any): string[] {
  const topics = Array.isArray(paper?.topics) ? paper.topics : [];
  const fromTopics = topics
    .filter((topic: any) => topic && typeof topic.score === 'number')
    .sort((a: any, b: any) => b.score - a.score)
    .slice(0, 3)
    .map((topic: any) => topic.display_name)
    .filter(Boolean);

  if (fromTopics.length > 0) return fromTopics;

  // 兼容旧字段 concepts（已废弃，仅作兜底）
  const concepts = Array.isArray(paper?.concepts) ? paper.concepts : [];
  return concepts
    .filter((concept: any) => concept?.level <= 2 && concept?.score > 0.3)
    .sort((a: any, b: any) => b.score - a.score)
    .slice(0, 3)
    .map((concept: any) => concept.display_name)
    .filter(Boolean);
}

export type PdfLinkInfo = {
  url: string;
  /** 是否为 PDF 直链（false 表示 OpenAlex 给的开放获取落地页） */
  isPdf: boolean;
  /** OpenAlex location.version：publishedVersion / acceptedVersion / submittedVersion / unknown */
  version: string;
  versionLabel: string;
  sourceName?: string;
  /** 是否来自预印本服务器（arXiv / bioRxiv / medRxiv 等） */
  isPreprint: boolean;
};

const PDF_VERSION_RANK: Record<string, number> = {
  publishedVersion: 3,
  acceptedVersion: 2,
  submittedVersion: 1,
};

const PDF_VERSION_LABELS: Record<string, string> = {
  publishedVersion: '正式出版版本',
  acceptedVersion: '接收稿（accepted manuscript）',
  submittedVersion: '预印本/投稿版（submitted version）',
  unknown: '版本未标注',
};

const PREPRINT_SOURCE_PATTERN = /arxiv|biorxiv|medrxiv|chemrxiv|techrxiv|ssrn|research\s*square|preprints?\.org|osf/i;

function describePdfSource(location: any): { name?: string; isPreprint: boolean; isPublisher: boolean } {
  const source = location?.source;
  const name = typeof source?.display_name === 'string' ? source.display_name : undefined;
  const type = typeof source?.type === 'string' ? source.type : '';
  const isPreprint = !!name && PREPRINT_SOURCE_PATTERN.test(name);
  const isPublisher = type === 'journal' || type === 'conference' || type === 'book series' || type === 'ebook platform';
  return { name, isPreprint, isPublisher };
}

/**
 * 从 OpenAlex work 中挑选最合适的 PDF 链接。
 * 排序依据：版本（正式出版版 > 接收稿 > 投稿版/预印本）优先，其次出版商来源优先，预印本服务器降权。
 * 这样在存在正式出版版本时不会优先给出 arXiv 等预印本链接。
 */
export function extractPdfLink(paper: any): PdfLinkInfo | null {
  const rawLocations: any[] = [];
  if (paper?.primary_location) rawLocations.push(paper.primary_location);
  if (paper?.best_oa_location) rawLocations.push(paper.best_oa_location);
  for (const location of paper?.locations ?? []) rawLocations.push(location);

  const scored: Array<PdfLinkInfo & { score: number }> = [];
  const seen = new Set<string>();

  for (const location of rawLocations) {
    const url = location?.pdf_url;
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);

    const version = typeof location?.version === 'string' && location.version ? location.version : 'unknown';
    const { name, isPreprint, isPublisher } = describePdfSource(location);

    let score = (PDF_VERSION_RANK[version] ?? 0) * 10;
    if (isPreprint) score -= 15;
    if (isPublisher && !isPreprint) score += 5;
    if (location?.is_oa) score += 1;

    scored.push({
      url,
      isPdf: true,
      version,
      versionLabel: PDF_VERSION_LABELS[version] ?? PDF_VERSION_LABELS.unknown,
      sourceName: name,
      isPreprint,
      score,
    });
  }

  // 没有任何 location.pdf_url 时，退回到开放获取落地页
  if (scored.length === 0 && typeof paper?.open_access?.oa_url === 'string' && /^https?:\/\//i.test(paper.open_access.oa_url)) {
    const url = paper.open_access.oa_url;
    scored.push({
      url,
      isPdf: false,
      version: 'unknown',
      versionLabel: '开放获取落地页（未必是 PDF 直链）',
      sourceName: undefined,
      isPreprint: PREPRINT_SOURCE_PATTERN.test(url),
      score: -1,
    });
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);
  const { score: _score, ...best } = scored[0];
  return best;
}

function formatDoi(doi: unknown): string {
  if (typeof doi !== 'string' || !doi.trim()) return 'N/A';
  const trimmed = doi.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://doi.org/${trimmed}`;
}

function formatApc(paper: any): string {
  const value = paper?.apc_paid?.value_usd ?? paper?.apc_list?.value_usd;
  return typeof value === 'number' && value > 0 ? `$${Math.round(value)}` : 'N/A';
}

function formatAvgCitations(paper: any): string {
  const citations = Number(paper?.cited_by_count ?? 0);
  const publishedAt = getPublicationTime(paper);
  const years = publishedAt === null ? 1 : Math.max((Date.now() - publishedAt) / (1000 * 60 * 60 * 24 * 365.25), 1);
  return (citations / years).toFixed(1);
}

export function formatIntelligentResults(
  papers: ScoredPaper[],
  norm: NormalizedSearchArgs,
  strategy: SearchStrategy,
  meta: SearchMeta
): string {
  const lines: string[] = [];

  lines.push('# 🧠 智能学术论文检索结果', '');
  lines.push(`**🔍 查询**: ${norm.query}`);
  lines.push(`**📊 检索策略**: ${strategy.description}`);
  lines.push(
    `**🎯 返回论文**: ${papers.length} 篇（OpenAlex 命中 ${meta.totalAvailable} 条 · 本次召回 ${meta.candidateCount} 条 · 客户端过滤后 ${meta.filteredCount} 条）`
  );
  if (meta.relaxed) {
    lines.push('**⚠️ 提示**: 原始过滤条件下没有可用结果，已自动放宽过滤条件后重新检索。');
  }
  if (meta.authorStatsUsed) {
    lines.push('**👤 作者声誉**: 已按作者 h-index 过滤并计入权威性评分。');
  }
  lines.push(
    `**⭐ 排序方式**: 智能综合评分（相关性 ${RANKING_WEIGHTS.relevance * 100}% · 时效性 ${RANKING_WEIGHTS.recency * 100}% · 影响力 ${RANKING_WEIGHTS.citations * 100}% · 质量 ${RANKING_WEIGHTS.quality * 100}% · 权威性 ${RANKING_WEIGHTS.authority * 100}%）`,
    '',
    '═'.repeat(80),
    ''
  );

  papers.forEach((paper, index) => {
    const title = cleanHtml(paper.display_name || paper.title || '无标题');
    const year = paper.publication_year ?? 'N/A';
    const pubDate = typeof paper.publication_date === 'string' ? paper.publication_date : '';
    const type = paper.type || 'N/A';
    const abstractRaw = decodeAbstract(paper.abstract_inverted_index);
    const abstract = abstractRaw
      ? abstractRaw.length > 600
        ? `${abstractRaw.slice(0, 600)}…`
        : abstractRaw
      : '【无摘要】';
    const score = (paper.intelligentScore * 100).toFixed(1);
    const breakdown = paper.scoreBreakdown;

    const source = paper.primary_location?.source;
    const sourceName = source?.display_name || 'N/A';
    const sourceFlags: string[] = [];
    if (source?.is_core) sourceFlags.push('core');
    if (source?.type) sourceFlags.push(String(source.type));
    const sourceLabel = sourceFlags.length > 0 ? `${sourceName}（${sourceFlags.join(' / ')}）` : sourceName;

    const citedByCount = Number(paper.cited_by_count ?? 0);

    const authors = (paper.authorships ?? [])
      .slice(0, 5)
      .map((authorship: any) => authorship?.author?.display_name || 'Unknown');

    const institutions = [
      ...new Set(
        (paper.authorships ?? []).flatMap((authorship: any) =>
          (authorship?.institutions ?? []).map((institution: any) => institution?.display_name).filter(Boolean)
        )
      ),
    ].slice(0, 3) as string[];

    const topics = extractTopics(paper);
    const doi = formatDoi(paper.doi);
    const landing = paper.primary_location?.landing_page_url || paper.id || 'N/A';
    const oaStatus = paper.open_access?.oa_status || 'unknown';
    const apc = formatApc(paper);
    const pdf = extractPdfLink(paper);

    const badges: string[] = [];
    if (citedByCount > 100) badges.push('🏆高被引');
    if (typeof year === 'number' && year >= new Date().getFullYear() - 1) badges.push('🆕最新');
    if (oaStatus === 'gold' || oaStatus === 'hybrid') badges.push('🔓开放获取');
    if (institutions.length > 2) badges.push('🤝多机构合作');
    if (paper.citation_normalized_percentile?.is_in_top_10_percent) badges.push('📊前10%');
    const badgeText = badges.length > 0 ? ` ${badges.join(' ')}` : '';

    lines.push(`## 🎯 ${index + 1}. ${title}`, '');
    lines.push(
      `**📊 智能评分**: ${score}/100${badgeText}（相关性 ${Math.round(breakdown.relevance * 100)} · 时效性 ${Math.round(breakdown.recency * 100)} · 影响力 ${Math.round(breakdown.citations * 100)} · 质量 ${Math.round(breakdown.quality * 100)} · 权威性 ${Math.round(breakdown.authority * 100)}）`
    );
    lines.push(
      `**📅 发表**: ${year}${pubDate ? ` (${pubDate})` : ''}  **🔖 类型**: ${type}  **📈 被引**: ${citedByCount} 次（年均 ${formatAvgCitations(paper)}）`
    );
    lines.push(`**📖 发表于**: ${sourceLabel}  **🔓 开放获取**: ${oaStatus}  **💰 APC**: ${apc}`);
    lines.push(`**👥 作者**: ${authors.join(', ') || 'N/A'}${authors.length === 5 ? ' 等' : ''}`);
    lines.push(`**🏛️ 机构**: ${institutions.join(', ') || 'N/A'}`);
    lines.push(`**🏷️ 领域**: ${topics.join(', ') || 'N/A'}`);
    lines.push(`**🔗 DOI**: ${doi}`);
    lines.push(`**🌐 链接**: ${landing}`);
    if (pdf) {
      const pdfNotes: string[] = [pdf.versionLabel];
      if (pdf.sourceName) pdfNotes.push(pdf.sourceName);
      if (!pdf.isPdf) pdfNotes.push('落地页，未必是 PDF 直链');
      lines.push(`**📄 PDF**: ${pdf.url}（${pdfNotes.join(' · ')}）`);
      if (pdf.isPreprint) {
        lines.push('**⚠️ 版本提示**: 当前仅有预印本/投稿版链接，正式出版版本可能需通过出版商订阅访问。');
      }
    } else {
      lines.push('**📄 PDF**: 未找到开放获取 PDF 链接（可能需要机构订阅）');
    }
    lines.push('', `**📝 摘要**: ${abstract}`, '', '─'.repeat(80), '');
  });

  lines.push(
    '## 💡 下一步建议',
    '',
    '- 📥 **下载 PDF**：把上方 `📄 PDF` 链接作为 `url`，配合 `paper_pdf_download`（`url` / `local_path` / `file_name`）保存到本地。',
    '- 🔁 **结果偏少**：放宽 `time_scope`（如 `comprehensive`）、降低 `citation_threshold` 或提高 `field_specificity`（`broad`）。',
    '- 🎯 **结果偏泛**：提高 `field_specificity`（`narrow`）或 `academic_level`（`top_tier`），也可用 `exclude_keywords` 排除不需要的类型。',
    ''
  );

  return lines.join('\n');
}

function buildEmptyResultMessage(norm: NormalizedSearchArgs, strategy: SearchStrategy, totalAvailable: number): string {
  return (
    '🔍 未找到符合条件的高质量论文。\n\n' +
    `- 查询: ${norm.query}\n` +
    `- 策略: ${strategy.description}\n` +
    `- OpenAlex 原始命中: ${totalAvailable} 条\n\n` +
    '💡 建议：\n' +
    '1. 放宽时间范围（time_scope=comprehensive）\n' +
    '2. 降低引用门槛（citation_threshold=all）或学术水平（academic_level=all）\n' +
    '3. 扩大领域专一性（field_specificity=broad）\n' +
    '4. 检查关键词是否过于具体，或减少 exclude_keywords\n'
  );
}

function textResult(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function run(args: PaperSearchArgs) {
  try {
    const norm = normalizeSearchArgs(args);
    if (!norm.query) {
      return textResult('❌ 查询内容不能为空，请提供 query 参数（研究问题或关键词）。');
    }

    const email = OPENALEX_CONFIG.EMAIL;
    const apiUrl = OPENALEX_CONFIG.API_URL;

    let strategy = buildIntelligentSearchStrategy(norm);
    logDebug(`检索策略: ${strategy.description}`);

    const perPage = Math.min(Math.max(norm.numResults * 4, 20), 200);

    // 第一阶段：召回候选（列表接口已含完整字段，无需逐篇详情请求）
    let collected = await collectCandidates(strategy, { perPage, pages: 1, email, apiUrl });
    let candidates = collected.papers;
    let totalAvailable = collected.total;

    // 作者声誉需要时，批量查询作者 h-index
    let authorStatsByPaper: Map<string, PaperAuthorStats> | undefined;
    if (strategy.minAuthorHIndex > 0 && candidates.length > 0) {
      const authorStats = await fetchAuthorStats(candidates, email, apiUrl);
      authorStatsByPaper = buildPaperAuthorStats(candidates, authorStats);
    }

    let filtered = applyClientFilters(candidates, strategy, authorStatsByPaper);

    // 候选不足且还有更多命中时，再取第 2 页用于回填
    if (filtered.length < norm.numResults && candidates.length > 0 && candidates.length < totalAvailable) {
      const secondPage = await fetchWorksPage(strategy, { perPage, page: 2, email, apiUrl });
      if (secondPage.results.length > 0) {
        candidates = candidates.concat(secondPage.results);
        if (strategy.minAuthorHIndex > 0) {
          const extraStats = await fetchAuthorStats(secondPage.results, email, apiUrl);
          const extraMap = buildPaperAuthorStats(secondPage.results, extraStats);
          if (!authorStatsByPaper) authorStatsByPaper = new Map();
          for (const [key, value] of extraMap) authorStatsByPaper.set(key, value);
        }
        filtered = applyClientFilters(candidates, strategy, authorStatsByPaper);
      }
    }

    // 零结果时自动放宽一次
    let relaxed = false;
    if (filtered.length === 0) {
      const relaxedStrategy = buildRelaxedStrategy(strategy);
      const relaxedData = await collectCandidates(relaxedStrategy, { perPage, pages: 1, email, apiUrl });
      if (relaxedData.papers.length > 0) {
        strategy = relaxedStrategy;
        relaxed = true;
        candidates = relaxedData.papers;
        totalAvailable = relaxedData.total;
        authorStatsByPaper = undefined;
        filtered = applyClientFilters(candidates, strategy);
      }
    }

    if (filtered.length === 0) {
      return textResult(buildEmptyResultMessage(norm, strategy, totalAvailable));
    }

    const scored = intelligentRanking(filtered, strategy, authorStatsByPaper);
    const top = scored.slice(0, norm.numResults);

    const output = formatIntelligentResults(top, norm, strategy, {
      candidateCount: candidates.length,
      totalAvailable,
      filteredCount: filtered.length,
      relaxed,
      authorStatsUsed: !relaxed && strategy.minAuthorHIndex > 0,
    });

    return textResult(output);
  } catch (error) {
    logDebug('检索错误:', error instanceof Error ? error.stack || error.message : String(error));
    const message = error instanceof Error ? error.message : '未知错误';
    const hint = /OpenAlex API 429/.test(message)
      ? 'OpenAlex 免费预算已用尽（无 API key 时按出口 IP 共享每日额度）。请稍后重试，或配置环境变量 OPENALEX_API_KEY（免费申请，额度提升 10 倍）。'
      : '请尝试简化搜索条件、稍后重试，或检查网络与 OPENALEX_EMAIL / OPENALEX_API_KEY 配置。';
    return textResult(`❌ 检索出现错误: ${message}\n\n💡 ${hint}`);
  }
}

// ---------------------------------------------------------------------------
// 导出工具定义
// ---------------------------------------------------------------------------

const searchParameters = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description: "搜索关键词或研究问题，支持自然语言描述，如 'transformer架构在自然语言处理中的最新进展'",
    },
    research_focus: {
      type: 'string',
      description:
        '研究重点：cutting_edge(前沿研究，默认)、foundational(基础理论)、survey(综述文献)、empirical(实证研究)、methodological(方法论)',
      enum: ['cutting_edge', 'foundational', 'survey', 'empirical', 'methodological'],
    },
    academic_level: {
      type: 'string',
      description: '学术水平：top_tier(顶级期刊/会议)、high_quality(高质量核心收录，默认)、mainstream(主流)、all(所有)',
      enum: ['top_tier', 'high_quality', 'mainstream', 'all'],
    },
    time_scope: {
      type: 'string',
      description: '时间范围：latest(最新6个月)、recent(最近2年，默认)、established(近5年)、comprehensive(所有时间)',
      enum: ['latest', 'recent', 'established', 'comprehensive'],
    },
    field_specificity: {
      type: 'string',
      description: '领域专一性：narrow(标题/摘要精确匹配)、focused(相关领域，默认)、broad(跨学科)',
      enum: ['narrow', 'focused', 'broad'],
    },
    citation_threshold: {
      type: 'string',
      description: '引用门槛：highly_cited(>50)、well_recognized(>10，默认)、emerging(>2)、all(所有)',
      enum: ['highly_cited', 'well_recognized', 'emerging', 'all'],
    },
    include_preprints: {
      type: 'boolean',
      description: '是否包含预印本论文(arXiv等)，默认 true；设为 false 会排除 OpenAlex 中 type=preprint 的记录',
    },
    author_reputation: {
      type: 'string',
      description: '作者声誉：renowned(作者最高 h-index ≥ 25)、established(≥ 8)、all(所有，默认)',
      enum: ['renowned', 'established', 'all'],
    },
    num_results: {
      type: 'number',
      description: '返回论文数量，默认 15，范围 1-30',
    },
    exclude_keywords: {
      type: 'string',
      description: "排除关键词，用逗号分隔，如 'survey,review,tutorial' 可排除标题/摘要含这些词的论文",
    },
  },
  required: ['query'],
} satisfies Tool['inputSchema'];

export const paperSearch = {
  name: 'paper_search',
  description:
    '智能学术论文检索系统（数据源 OpenAlex）：支持自然语言研究问题、多维度学术质量/时间/引用/领域筛选、智能综合评分排序，并输出 DOI、开放获取与 PDF 链接（可直接交给 paper_pdf_download 下载）。',
  parameters: searchParameters,
  run,
};
