import test from 'node:test';
import assert from 'node:assert/strict';

import {
  normalizeSearchArgs,
  buildIntelligentSearchStrategy,
  buildRelaxedStrategy,
  tokenizeQuery,
  decodeAbstract,
  applyClientFilters,
  buildPaperAuthorStats,
  intelligentRanking,
  isoDateMonthsAgo,
  sanitizeFilterValue,
  calculateRecencyScore,
  calculateCitationScore,
  extractPdfLink,
  applyOpenAlexAuth,
} from '../build/tools/paperSearch.js';

function strategyFor(overrides = {}) {
  return buildIntelligentSearchStrategy(normalizeSearchArgs({ query: 'transformer reasoning', ...overrides }));
}

test('normalizeSearchArgs: 默认值、大小写归一与 num_results 钳制', () => {
  const defaults = normalizeSearchArgs({ query: '  transformer  ' });
  assert.equal(defaults.query, 'transformer');
  assert.equal(defaults.researchFocus, 'cutting_edge');
  assert.equal(defaults.academicLevel, 'high_quality');
  assert.equal(defaults.timeScope, 'recent');
  assert.equal(defaults.fieldSpecificity, 'focused');
  assert.equal(defaults.citationThreshold, 'well_recognized');
  assert.equal(defaults.includePreprints, true);
  assert.equal(defaults.authorReputation, 'all');
  assert.equal(defaults.numResults, 15);

  assert.equal(normalizeSearchArgs({ query: 'x', num_results: 999 }).numResults, 30);
  assert.equal(normalizeSearchArgs({ query: 'x', num_results: 0 }).numResults, 15);
  assert.equal(normalizeSearchArgs({ query: 'x', num_results: -3 }).numResults, 15);
  assert.equal(normalizeSearchArgs({ query: 'x', research_focus: 'SURVEY' }).researchFocus, 'survey');
  assert.equal(normalizeSearchArgs({ query: 'x', research_focus: 'unknown' }).researchFocus, 'cutting_edge');
  assert.deepEqual(normalizeSearchArgs({ query: 'x', exclude_keywords: 'Survey, review;tutorial' }).excludeKeywords, [
    'survey',
    'review',
    'tutorial',
  ]);
});

test('策略: 修复 include_preprints=false（不再生成非法的 type:journal-article）', () => {
  const withPreprints = strategyFor();
  assert.ok(!withPreprints.filters.some((f) => f.includes('journal-article')));

  const withoutPreprints = strategyFor({ include_preprints: false });
  assert.ok(withoutPreprints.filters.includes('type:!preprint'));
});

test('策略: 修复 is_in_doaj（top_tier 使用 is_core + 来源类型）', () => {
  const topTier = strategyFor({ academic_level: 'top_tier' });
  assert.ok(!topTier.filters.some((f) => f.includes('is_in_doaj')));
  assert.ok(topTier.filters.includes('primary_location.source.is_core:true'));
  assert.ok(topTier.filters.includes('primary_location.source.type:journal|conference'));

  const highQuality = strategyFor({ academic_level: 'high_quality' });
  assert.ok(highQuality.filters.includes('primary_location.source.is_core:true'));
});

test('策略: cited_by_count 过滤键只出现一次且取最大门槛', () => {
  for (const overrides of [
    {},
    { academic_level: 'top_tier', citation_threshold: 'highly_cited' },
    { research_focus: 'foundational' },
    { research_focus: 'foundational', time_scope: 'latest' },
  ]) {
    const strategy = strategyFor(overrides);
    const citationFilters = strategy.filters.filter((f) => f.startsWith('cited_by_count:'));
    assert.equal(citationFilters.length, 1, `filters=${strategy.filters.join(',')}`);
  }

  const combined = strategyFor({ academic_level: 'top_tier', citation_threshold: 'highly_cited' });
  assert.ok(combined.filters.includes('cited_by_count:>50'));

  // foundational + 最近 2 年：门槛降档为 20，避免必然空结果
  const foundationalRecent = strategyFor({ research_focus: 'foundational', time_scope: 'recent' });
  assert.ok(foundationalRecent.filters.includes('cited_by_count:>20'));
  assert.equal(foundationalRecent.sort, 'cited_by_count:desc');

  const foundationalAllTime = strategyFor({ research_focus: 'foundational', time_scope: 'comprehensive' });
  assert.ok(foundationalAllTime.filters.includes('cited_by_count:>100'));
});

test('策略: 时间范围使用 from_publication_date 精确到天', () => {
  assert.equal(isoDateMonthsAgo(6, new Date('2026-12-16T00:00:00Z')), '2026-06-16');

  const latest = strategyFor({ time_scope: 'latest' });
  const dateFilter = latest.filters.find((f) => f.startsWith('from_publication_date:'));
  assert.match(dateFilter, /^from_publication_date:\d{4}-\d{2}-\d{2}$/);

  const comprehensive = strategyFor({ time_scope: 'comprehensive' });
  assert.ok(!comprehensive.filters.some((f) => f.startsWith('from_publication_date:')));
});

test('策略: survey 改为客户端标题匹配（不再生成可疑的 title.search 正则）', () => {
  const survey = strategyFor({ research_focus: 'survey' });
  assert.ok(!survey.filters.some((f) => f.startsWith('title.search:')));
  assert.deepEqual(survey.titleMustMatchAny, ['review', 'survey', 'tutorial', 'overview']);
});

test('策略: field_specificity 真正生效', () => {
  const narrow = strategyFor({ field_specificity: 'narrow' });
  assert.equal(narrow.matchMode, 'exact');
  assert.equal(narrow.minRelevanceRatio, 0.6);
  assert.ok(narrow.filters.some((f) => f.startsWith('title_and_abstract.search:')));

  const focused = strategyFor({ field_specificity: 'focused' });
  assert.equal(focused.matchMode, 'related');
  assert.ok(!focused.filters.some((f) => f.startsWith('title_and_abstract.search:')));

  const broad = strategyFor({ field_specificity: 'broad' });
  assert.equal(broad.matchMode, 'broad');
  assert.equal(broad.minRelevanceRatio, 0);
  assert.ok(!broad.filters.includes('has_abstract:true'));
});

test('策略: author_reputation 门槛映射', () => {
  assert.equal(strategyFor({ author_reputation: 'renowned' }).minAuthorHIndex, 25);
  assert.equal(strategyFor({ author_reputation: 'established' }).minAuthorHIndex, 8);
  assert.equal(strategyFor({ author_reputation: 'all' }).minAuthorHIndex, 0);
});

test('策略: 放宽兜底仅保留基础约束', () => {
  const strict = strategyFor({ include_preprints: false, field_specificity: 'narrow', citation_threshold: 'highly_cited' });
  const relaxed = buildRelaxedStrategy(strict);
  assert.equal(relaxed.relaxed, true);
  assert.deepEqual([...relaxed.filters].sort(), ['has_abstract:true', 'type:!preprint']);
  assert.equal(relaxed.sort, undefined);
  assert.equal(relaxed.minRelevanceRatio, 0);
  assert.equal(relaxed.minAuthorHIndex, 0);
  assert.deepEqual(relaxed.includeTerms, []);
  assert.deepEqual(relaxed.titleMustMatchAny, []);
});

test('sanitizeFilterValue 清理 filter 特殊字符', () => {
  assert.equal(sanitizeFilterValue('a,b|c:d!(e)"f"'), 'a b c d e f');
});

test('tokenizeQuery: 英文去停用词，中文补充二元组', () => {
  assert.deepEqual(tokenizeQuery('the transformer of reasoning'), ['transformer', 'reasoning']);
  const chinese = tokenizeQuery('论文检索');
  assert.ok(chinese.includes('论文检索'));
  assert.ok(chinese.includes('论文'));
  assert.ok(chinese.includes('文检'));
  assert.ok(chinese.includes('检索'));
});

test('decodeAbstract 按位置还原摘要，无摘要返回空串', () => {
  assert.equal(decodeAbstract({ world: [1], hello: [0] }), 'hello world');
  assert.equal(decodeAbstract(null), '');
  assert.equal(decodeAbstract(undefined), '');
});

test('applyClientFilters: 关键词排除/包含、标题匹配、相关性门槛、作者门槛', () => {
  const makePaper = (id, title, abstractWords) => ({
    id,
    display_name: title,
    abstract_inverted_index: abstractWords
      ? Object.fromEntries(abstractWords.map((word, index) => [word, [index]]))
      : undefined,
    authorships: [{ author: { id: 'https://openalex.org/A1', display_name: 'A' }, institutions: [] }],
  });

  const paper = makePaper('W1', 'Transformer Reasoning with Methods', ['transformer', 'reasoning', 'method']);

  // 默认策略（focused, 无 exclude）
  assert.equal(applyClientFilters([paper], strategyFor()).length, 1);

  // 排除词命中
  const excludeStrategy = strategyFor({ exclude_keywords: 'methods' });
  assert.equal(applyClientFilters([paper], excludeStrategy).length, 0);

  // 包含词未命中
  const includeStrategy = strategyFor({ research_focus: 'methodological' });
  assert.equal(applyClientFilters([paper], includeStrategy).length, 1);
  const noMatch = makePaper('W2', 'Transformer Reasoning', ['transformer', 'reasoning']);
  assert.equal(applyClientFilters([noMatch], includeStrategy).length, 0);

  // 综述：标题必须命中
  const surveyStrategy = strategyFor({ research_focus: 'survey' });
  assert.equal(applyClientFilters([paper], surveyStrategy).length, 0);
  assert.equal(applyClientFilters([makePaper('W3', 'A Survey of Transformers', ['transformer'])], surveyStrategy).length, 1);

  // 相关性门槛：narrow 下完全不相关的论文被剔除
  const narrow = strategyFor({ field_specificity: 'narrow' });
  assert.equal(applyClientFilters([paper], narrow).length, 1);
  const irrelevant = makePaper('W4', 'Unrelated Title', ['nothing', 'here', 'at', 'all']);
  assert.equal(applyClientFilters([irrelevant], narrow).length, 0);

  // 缺摘要/缺作者的论文被剔除
  assert.equal(applyClientFilters([makePaper('W5', 'Transformer Reasoning', null)], strategyFor()).length, 0);
  const noAuthors = { ...paper, id: 'W6', authorships: [] };
  assert.equal(applyClientFilters([noAuthors], strategyFor()).length, 0);

  // 作者声誉门槛
  const reputationStrategy = strategyFor({ author_reputation: 'renowned' });
  const stats = new Map([['W1', { maxH: 30, meanTopH: 20, matchedAuthors: 1 }]]);
  assert.equal(applyClientFilters([paper], reputationStrategy, stats).length, 1);
  const lowStats = new Map([['W1', { maxH: 5, meanTopH: 5, matchedAuthors: 1 }]]);
  assert.equal(applyClientFilters([paper], reputationStrategy, lowStats).length, 0);
  assert.equal(applyClientFilters([paper], reputationStrategy).length, 0);
});

test('buildPaperAuthorStats 取前 3 位作者 h-index 均值与最高值', () => {
  const paper = {
    id: 'W1',
    authorships: [
      { author: { id: 'https://openalex.org/A1' } },
      { author: { id: 'https://openalex.org/A2' } },
      { author: { id: 'https://openalex.org/A3' } },
      { author: { id: 'https://openalex.org/A4' } },
      { author: { id: null } },
    ],
  };
  const authorStats = new Map([
    ['A1', { hIndex: 50, worksCount: 200 }],
    ['A2', { hIndex: 30, worksCount: 100 }],
    ['A3', { hIndex: 10, worksCount: 40 }],
    ['A4', { hIndex: 2, worksCount: 5 }],
  ]);

  const result = buildPaperAuthorStats([paper], authorStats).get('W1');
  assert.equal(result.maxH, 50);
  assert.equal(result.meanTopH, 30);
  assert.equal(result.matchedAuthors, 4);
});

test('intelligentRanking 产出 0-1 分数并按综合分降序', () => {
  const now = Date.now();
  const recentYear = new Date(now).getFullYear();
  const makePaper = (id, citations, year, core) => ({
    id,
    display_name: 'Transformer Reasoning',
    abstract_inverted_index: { transformer: [0], reasoning: [1] },
    authorships: [{ author: { id: 'https://openalex.org/A1', display_name: 'A' }, institutions: [{ display_name: 'X' }, { display_name: 'Y' }] }],
    cited_by_count: citations,
    publication_year: year,
    publication_date: `${year}-06-01`,
    type: 'article',
    primary_location: { source: { is_core: core, type: 'journal', display_name: 'Venue' } },
    citation_normalized_percentile: { is_in_top_10_percent: core, value: 0.9 },
  });

  const strategy = strategyFor();
  const ranked = intelligentRanking(
    [makePaper('W-old', 5, recentYear - 10, false), makePaper('W-new', 500, recentYear, true)],
    strategy
  );

  assert.equal(ranked[0].id, 'W-new');
  for (const paper of ranked) {
    assert.ok(paper.intelligentScore >= 0 && paper.intelligentScore <= 1);
    for (const key of ['relevance', 'recency', 'citations', 'quality', 'authority']) {
      assert.ok(paper.scoreBreakdown[key] >= 0 && paper.scoreBreakdown[key] <= 1, `${key} out of range`);
    }
  }
});

test('时效性与引用评分边界', () => {
  const now = Date.parse('2026-12-16T00:00:00Z');
  assert.equal(calculateRecencyScore({ publication_date: '2026-06-01' }, now), 1);
  assert.equal(calculateRecencyScore({ publication_date: '2010-01-01' }, now), 0.3);
  assert.equal(calculateRecencyScore({}, now), 0.2);

  assert.equal(calculateCitationScore({ cited_by_count: 1000, publication_date: '2025-12-16' }, now), 1);
  assert.equal(calculateCitationScore({ cited_by_count: 0, publication_date: '2025-12-16' }, now), 0.1);
});

test('applyOpenAlexAuth 追加 mailto 与 api_key', () => {
  const url1 = applyOpenAlexAuth(new URL('https://api.openalex.org/works?search=x'), 'KEY123', 'a@b.com');
  assert.equal(url1.searchParams.get('api_key'), 'KEY123');
  assert.equal(url1.searchParams.get('mailto'), 'a@b.com');

  const url2 = applyOpenAlexAuth(new URL('https://api.openalex.org/works'), '', 'a@b.com');
  assert.equal(url2.searchParams.get('api_key'), null);
  assert.equal(url2.searchParams.get('mailto'), 'a@b.com');

  const url3 = applyOpenAlexAuth(new URL('https://api.openalex.org/works'), 'KEY123', '');
  assert.equal(url3.searchParams.get('api_key'), 'KEY123');
  assert.equal(url3.searchParams.get('mailto'), null);
});

test('extractPdfLink 优先正式出版版本而非 arXiv 预印本', () => {
  const work = {
    primary_location: {
      is_oa: true,
      version: 'publishedVersion',
      pdf_url: 'https://www.nature.com/articles/s41586-000-00000-0.pdf',
      source: { display_name: 'Nature', type: 'journal' },
    },
    best_oa_location: {
      is_oa: true,
      version: 'submittedVersion',
      pdf_url: 'https://arxiv.org/pdf/2501.00001',
      source: { display_name: 'arXiv', type: 'repository' },
    },
    locations: [
      {
        is_oa: true,
        version: 'submittedVersion',
        pdf_url: 'https://arxiv.org/pdf/2501.00001',
        source: { display_name: 'arXiv', type: 'repository' },
      },
      {
        is_oa: true,
        version: 'publishedVersion',
        pdf_url: 'https://www.nature.com/articles/s41586-000-00000-0.pdf',
        source: { display_name: 'Nature', type: 'journal' },
      },
    ],
    open_access: { oa_url: 'https://www.nature.com/articles/s41586-000-00000-0' },
  };

  const picked = extractPdfLink(work);
  assert.equal(picked.url, 'https://www.nature.com/articles/s41586-000-00000-0.pdf');
  assert.equal(picked.version, 'publishedVersion');
  assert.equal(picked.versionLabel, '正式出版版本');
  assert.equal(picked.isPreprint, false);
  assert.equal(picked.isPdf, true);

  // 仅有预印本时回退到预印本，并带版本标记
  const onlyPreprint = {
    primary_location: {
      is_oa: true,
      version: 'submittedVersion',
      pdf_url: 'https://arxiv.org/pdf/2501.00001',
      source: { display_name: 'arXiv', type: 'repository' },
    },
    locations: [],
    open_access: {},
  };
  const preprintPicked = extractPdfLink(onlyPreprint);
  assert.equal(preprintPicked.url, 'https://arxiv.org/pdf/2501.00001');
  assert.equal(preprintPicked.isPreprint, true);
  assert.equal(preprintPicked.version, 'submittedVersion');

  // 接收稿优先于预印本，但低于正式出版版
  const accepted = {
    primary_location: {
      is_oa: true,
      version: 'acceptedVersion',
      pdf_url: 'https://ora.ox.ac.uk/objects/uuid/files/paper.pdf',
      source: { display_name: 'Oxford University Research Archive', type: 'repository' },
    },
    locations: [
      {
        is_oa: true,
        version: 'submittedVersion',
        pdf_url: 'https://arxiv.org/pdf/2501.00001',
        source: { display_name: 'arXiv', type: 'repository' },
      },
    ],
    open_access: {},
  };
  const acceptedPicked = extractPdfLink(accepted);
  assert.equal(acceptedPicked.url, 'https://ora.ox.ac.uk/objects/uuid/files/paper.pdf');
  assert.equal(acceptedPicked.versionLabel, '接收稿（accepted manuscript）');

  // 没有 pdf_url 时退回开放获取落地页
  const landingOnly = { locations: [], open_access: { oa_url: 'https://doi.org/10.1000/xyz' } };
  const landingPicked = extractPdfLink(landingOnly);
  assert.equal(landingPicked.url, 'https://doi.org/10.1000/xyz');
  assert.equal(landingPicked.isPdf, false);

  assert.equal(extractPdfLink({ locations: [], open_access: {} }), null);
});
