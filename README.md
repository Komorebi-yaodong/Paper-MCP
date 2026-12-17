# PaperMCP 智能学术论文检索系统

> 原项目：[Paper-MCP](https://github.com/guangxiangdebizi/Paper-MCP)
>
> 当前发布包：`@komorebi-yaodong/paper-mcp-server`（v0.3.2）
>
> 本仓库在原项目基础上做了可发布化、工具增强与正确性修复，重点新增了浏览器驱动的论文 PDF 下载能力，并重构了检索策略与下载链路。

欢迎使用 **PaperMCP**。这是一个基于 **Model Context Protocol (MCP)** 的学术论文检索服务器，面向研究员、学生和 AI 助手工作流，提供：

- 基于 **OpenAlex API** 的智能论文检索（多维度筛选 + 综合评分 + 输出 PDF 链接）
- 面向 MCP 客户端的标准工具调用接口（stdio）
- 通过本机浏览器驱动实现的论文 PDF 下载能力（自动重试、校验、防覆盖）

---

## 🌟 相对原项目的主要更新

### v0.3.2（本次更新）

- `paper_pdf_download` 成功结果精简：只返回保存路径、文件大小、下载方式、最终 URL（备用来源路径返回保存路径、大小、DOI、来源镜像）；移除校验方式、失败过程、Referer/浏览器/Content-Type 等内部细节，结果中不出现「Sci-Hub 兜底」「兜底下载」等字样
- 合规说明只保留在 README；失败原因截断到 300 字，失败结果不附加任何备用来源说明

### v0.3.1

1. **新增 `OPENALEX_API_KEY` 支持**：通过查询参数 `api_key` 传递（`src/config.ts` 读取环境变量，`applyOpenAlexAuth` 统一追加 `mailto` + `api_key`）。无 key 时按出口 IP 共享每日约 $0.10 的免费预算，高频检索会 429 `Insufficient budget`；配置免费 key 后预算提升 10 倍、每秒上限 30 次。429 错误提示会直接给出该建议。
2. **PDF 链接按版本择优**：`extractPdfLink` 现在综合 OpenAlex `location.version`（`publishedVersion` > `acceptedVersion` > `submittedVersion`）、来源类型（期刊/会议优先）与是否预印本服务器（arXiv/bioRxiv/medRxiv 等降权）打分，存在正式出版版本时不再优先给出 arXiv 链接；输出会标注 `（正式出版版本 · Nature）` 等版本与来源信息，仅预印本时给出「版本提示」。
3. 新增 2 条单元测试（共 25 条）。
4. **`paper_pdf_download` 增加 Sci-Hub 兜底**（默认开启，可用 `PAPER_MCP_SCIHUB_FALLBACK=false` 关闭）：常规浏览器下载失败且能从 `doi` 参数或 `url` 中识别 DOI 时，自动访问 Sci-Hub 镜像（默认 `sci-hub.ee`、`sci-hub.ren` 等），在浏览器页面上下文读取 iframe/embed 中的 PDF 并以 base64 回传、校验 `%PDF` 后落盘。逻辑移植自 `scihub.py`（DOI → 镜像页 → iframe/embed 链接 → PDF）。新增可选参数 `doi`；新增 `tests/scihub.test.mjs`（4 条用例，共 29 条）。仅限个人研究使用，详见「安全说明」。成功结果只返回保存路径、大小、下载方式与最终 URL（备用来源路径返回保存路径、大小、DOI 与来源镜像），不输出校验细节、失败过程或合规说明。

### v0.3.0

1. **升级 MCP SDK**：`@modelcontextprotocol/sdk` 由 `0.6.0` 升级到 `1.32.2`
   - 工具列表改用 SDK 的 `Tool` 类型做编译期校验（`annotations`、`inputSchema` 均有类型约束，移除 `as any`）
   - 服务端初始化响应新增 `instructions`，向客户端说明两个工具及推荐使用流程
   - 与 1.x 客户端/协议版本协商保持兼容（仍为 stdio 传输，低层 `Server` API）
2. 版本号同步至 `0.3.0`（`package.json` / `src/index.ts` / `smithery.yaml` / README）

### v0.2.0

**正确性修复（原实现会直接报错或参数失效）**

1. 修复 `include_preprints=false` 永远无效的问题（`false` 被 falsy 判断吞掉）
2. 修复 `academic_level=top_tier` 生成非法过滤字段 `is_in_doaj` 导致 OpenAlex 返回 400 的问题，改为 `primary_location.source.is_core` + 来源类型
3. 修复 `include_preprints=false` 生成非法值 `type:journal-article|proceedings-article` 的问题，改为 `type:!preprint`
4. 修复多个 `cited_by_count` 过滤键重复追加（后者覆盖前者）的问题，合并为单一最大门槛
5. 修复 `research_focus=survey` 使用 OpenAlex 不支持的 `title.search:(a|b)` 语法的问题，改为客户端标题匹配
6. 修复 `field_specificity`（`matchMode`）完全未生效的问题：`narrow` 现在会追加 `title_and_abstract.search` 并提高相关性门槛
7. 实现原本未使用的 `author_reputation`：批量查询 OpenAlex 作者 h-index 并按门槛过滤

**性能与稳定性**

8. 删除冗余的逐篇 `/works/{id}` 详情请求（列表接口已返回完整对象），检索延迟显著下降
9. 时间范围改用 `from_publication_date`（精确到天），不再把“6 个月”放宽成“整年”
10. 增加 429/5xx 重试、单请求超时、零结果自动放宽兜底、候选不足自动翻页回填
11. 输出补齐开放获取 PDF 链接（`best_oa_location.pdf_url` / `open_access.oa_url` 等），可直接交给 `paper_pdf_download` 形成“检索 → 下载”闭环
12. 输出改用 `topics` 领域、`primary_location.source` 来源（`host_venue`、`concepts` 已废弃）；摘要截断到 600 字

**PDF 下载增强**

13. 二进制改用 base64 回传，避免 `Array.from(Uint8Array)` 把大文件膨胀成数十 MB JSON
14. 默认不再覆盖已有文件：同名自动另存为 `name-1.pdf`，需要覆盖时显式传 `overwrite=true`
15. 下载目录安全校验：拒绝磁盘根目录、系统敏感目录，可选白名单 `PAPER_MCP_ALLOWED_DOWNLOAD_ROOTS`
16. 浏览器探测跨平台化（Windows / macOS / Linux + PATH 搜索），并支持 `PAPER_MCP_BROWSER_PATH` 指定
17. 超时、预热时长可通过环境变量配置；失败时给出可操作的建议

**工程化**

18. 所有日志改为写 stderr（stdio 模式下 stdout 是 JSON-RPC 协议通道，原实现会污染协议流）
19. 移除硬编码的个人邮箱默认值；`OPENALEX_EMAIL` 改为可选
20. 新增 `tests/`（node:test，23 条用例）与 `npm test` / `npm run typecheck`
21. 修复 `build-setup.js` 在 ESM 包中仍使用 `require` 无法运行的问题，并清理无关残留文案

### v0.1.2（历史更新）

1. **发布为可直接安装的 npm 包**：包名 `@komorebi-yaodong/paper-mcp-server`，可通过 `npx` / 全局安装接入 MCP 客户端
2. **新增 `paper_pdf_download` MCP 工具**：把论文 PDF 下载到本地绝对路径，参数为 `url`、`local_path`、`file_name`

---

## ✨ 功能特性

### 1. 智能论文检索 `paper_search`

支持围绕“研究问题”而不是只围绕简单关键词进行论文检索，并提供多维度筛选参数：

- **自然语言查询**：直接输入研究主题或问题
- **研究重点**：前沿研究 / 基础理论 / 综述 / 实证 / 方法论
- **学术水平**：顶级（核心收录期刊/会议）/ 高质量（核心收录）/ 主流 / 全部
- **时间范围**：最新 6 个月 / 最近 2 年 / 近 5 年 / 全时期（精确到天）
- **领域专一性**：精确匹配（标题/摘要）/ 相关领域 / 跨学科
- **引用门槛**：高被引 / 良好认可 / 新兴 / 全部
- **预印本控制**：可排除 arXiv 等预印本
- **作者声誉**：按作者 h-index 过滤（renowned / established / all）
- **排除关键词**：过滤 survey/review/tutorial 等不需要的文章
- **智能评分排序**：相关性 30% · 时效性 20% · 影响力 20% · 质量 15% · 权威性 15%
- **结果自愈**：原始条件零结果时自动放宽兜底；候选不足时自动翻页回填

### 2. 浏览器驱动 PDF 下载 `paper_pdf_download`

适合从论文站点直接保存 PDF 到本地磁盘，特点包括：

- **真实浏览器会话下载**：通过 `puppeteer-core` 驱动本机浏览器（Edge / Chrome / Chromium）
- **更强兼容性**：支持浏览器预热、Cookie 继承、Referer 注入
- **自动重试策略**：首次失败时，在适用场景下自动补加 `download=true` 并改用浏览器导航重试
- **自动补全文件名 / 自动创建目录 / 自动防覆盖**（同名另存为 `name-1.pdf`）
- **结果校验**：状态码、PDF 文件头、Content-Type、HTML 检测与最小体积检查，减少下载到 HTML 错页的风险
- **失败建议**：403 / 404 / 非 PDF / 超时等场景给出下一步操作提示
- **Sci-Hub 兜底**（默认开启）：常规下载失败且能识别 DOI 时，访问 Sci-Hub 镜像取回 PDF（仅限个人研究使用，`PAPER_MCP_SCIHUB_FALLBACK=false` 可关闭）

### 3. MCP 客户端集成

可接入支持 MCP 的客户端或代理层，例如：

- Claude Desktop / Claude Code
- 其他支持 stdio / SSE 的 MCP 客户端
- 本地开发时可通过 `supergateway` 暴露为 SSE

---

## 🚦 运行要求

1. **Node.js >= 18**
2. **OpenAlex 联系邮箱（可选但建议）**
   - 通过环境变量 `OPENALEX_EMAIL` 配置；未配置时仍可正常使用
3. **本机浏览器（仅 `paper_pdf_download` 需要）**
   - Windows：自动探测 Edge / Chrome 常见安装路径
   - macOS：自动探测 `/Applications` 下的 Chrome / Edge / Chromium / Brave
   - Linux：探测常见路径并在 `PATH` 中搜索 `google-chrome` / `chromium` / `microsoft-edge`
   - 也可用 `PAPER_MCP_BROWSER_PATH` 显式指定可执行文件
   - **注意**：Docker / 托管容器内默认没有浏览器，`paper_pdf_download` 不可用（`paper_search` 不受影响）

---

## ⚙️ 环境变量

| 变量                                 | 默认值                                                                           | 说明                                                                                     |
| ------------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `OPENALEX_EMAIL`                   | 空                                                                               | OpenAlex polite pool 联系邮箱（可选，建议配置）                                          |
| `OPENALEX_API_KEY`                 | 空                                                                               | OpenAlex API Key（可选；免费申请，每日预算提升 10 倍，可避免共享 IP 免费额度触发的 429） |
| `OPENALEX_TIMEOUT_MS`              | `30000`                                                                        | 单次 OpenAlex 请求超时（毫秒）                                                           |
| `PAPER_MCP_DOWNLOAD_TIMEOUT_MS`    | `60000`                                                                        | 浏览器导航/下载超时（毫秒）                                                              |
| `PAPER_MCP_WARMUP_MS`              | `4000`                                                                         | 下载前预热页面停留时间（毫秒）                                                           |
| `PAPER_MCP_SCIHUB_FALLBACK`        | `true`                                                                         | 常规下载失败且能识别 DOI 时，是否用 Sci-Hub 镜像兜底；设为 `false` 关闭                |
| `PAPER_MCP_SCIHUB_MIRRORS`         | `https://sci-hub.ee;https://sci-hub.ren;https://sci-hub.ru;https://sci-hub.st` | Sci-Hub 镜像列表（分号分隔），按顺序尝试                                                 |
| `PAPER_MCP_SCIHUB_TIMEOUT_MS`      | `20000`                                                                        | 单个 Sci-Hub 镜像页面加载超时（毫秒）                                                    |
| `PAPER_MCP_BROWSER_PATH`           | 自动探测                                                                         | 指定浏览器可执行文件路径（也兼容 `PUPPETEER_EXECUTABLE_PATH`）                         |
| `PAPER_MCP_ALLOWED_DOWNLOAD_ROOTS` | 空（不限制）                                                                     | 允许写入的根目录白名单，分号分隔的绝对路径，如 `D:\Papers;E:\TMP`                      |
| `PAPER_MCP_DEBUG`                  | `false`                                                                        | 输出调试日志到 stderr                                                                    |
| `PAPER_MCP_QUIET`                  | `false`                                                                        | 静默 info 日志                                                                           |

---

## 📦 安装方式

### 方式 1：直接在 MCP 客户端中通过 `npx` 使用（推荐）

```json
{
  "mcpServers": {
    "PaperMcp": {
      "name": "论文MCP",
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@komorebi-yaodong/paper-mcp-server"],
      "env": {
        "OPENALEX_EMAIL": "your_email@example.com"
      }
    }
  }
}
```

### 方式 2：全局安装包

```bash
npm install -g @komorebi-yaodong/paper-mcp-server
paper-mcp-server
```

### 方式 3：源码安装（开发者）

```bash
git clone https://github.com/Komorebi-yaodong/Paper-MCP.git
cd Paper-MCP
pnpm install
pnpm run build
```

然后在项目根目录创建 `.env` 文件：

```env
OPENALEX_EMAIL=your_email@example.com
```

---

## 🚀 启动方式

### 1. stdio 模式

```bash
node build/index.js
```

### 2. 使用 Supergateway 暴露为 SSE（开发时推荐）

```bash
npx supergateway --stdio "node build/index.js" --port 3100
```

SSE 地址通常为：`http://localhost:3100/sse`

---

## 📝 MCP 客户端配置示例

### Claude / 通用 stdio 配置

```json
{
  "mcpServers": {
    "paper-search-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@komorebi-yaodong/paper-mcp-server"],
      "env": {
        "OPENALEX_EMAIL": "your_email@example.com"
      },
      "autoApprove": ["paper_search", "paper_pdf_download"]
    }
  }
}
```

### 通过 SSE 接入

先本地启动：

```bash
npx supergateway --stdio "node build/index.js" --port 3100
```

客户端配置：

```json
{
  "mcpServers": {
    "paper-search-server": {
      "url": "http://localhost:3100/sse",
      "type": "sse",
      "disabled": false,
      "autoApprove": ["paper_search", "paper_pdf_download"]
    }
  }
}
```

---

## 🧰 可用工具

## `paper_search`

智能学术论文检索工具，面向“研究问题”而不是单一关键词，支持多维度质量与时效性控制。

### 输入参数

| 参数                   | 类型    | 必填 | 说明                                                                                        |
| ---------------------- | ------- | ---- | ------------------------------------------------------------------------------------------- |
| `query`              | string  | 是   | 搜索关键词或研究问题，支持自然语言描述                                                      |
| `research_focus`     | string  | 否   | `cutting_edge`(默认) / `foundational` / `survey` / `empirical` / `methodological` |
| `academic_level`     | string  | 否   | `top_tier` / `high_quality`(默认) / `mainstream` / `all`                            |
| `time_scope`         | string  | 否   | `latest`(6 个月) / `recent`(2 年，默认) / `established`(5 年) / `comprehensive`     |
| `field_specificity`  | string  | 否   | `narrow`(标题/摘要精确匹配) / `focused`(默认) / `broad`                               |
| `citation_threshold` | string  | 否   | `highly_cited`(>50) / `well_recognized`(>10，默认) / `emerging`(>2) / `all`         |
| `include_preprints`  | boolean | 否   | 是否包含预印本，默认 `true`；`false` 时排除 `type=preprint`                           |
| `author_reputation`  | string  | 否   | `renowned`(作者最高 h-index ≥ 25) / `established`(≥ 8) / `all`(默认)                |
| `num_results`        | number  | 否   | 返回数量，默认 15，范围 1–30                                                               |
| `exclude_keywords`   | string  | 否   | 排除关键词，逗号分隔，如 `survey,review,tutorial`                                         |

### 默认策略

不显式传参时：`research_focus=cutting_edge`、`academic_level=high_quality`、`time_scope=recent`、`field_specificity=focused`、`citation_threshold=well_recognized`、`include_preprints=true`、`author_reputation=all`、`num_results=15`。

### 行为说明

- 学术水平使用 OpenAlex 可验证字段：`top_tier` = `primary_location.source.is_core:true` + 来源类型为 journal/conference；`high_quality` = 核心收录来源
- 引用门槛为“学术水平下限”和 `citation_threshold` 的最大值，只生成一个 `cited_by_count` 过滤条件
- 时间范围使用 `from_publication_date` 精确到天
- `survey` 按标题包含 review/survey/tutorial/overview 过滤；`empirical` 要求有全文并排除理论/综述词；`methodological` 要求标题或摘要包含方法类词
- `narrow` 会追加 `title_and_abstract.search` 过滤并提高相关性门槛；`broad` 不要求摘要
- 检索结果先做客户端过滤（关键词、相关性门槛、作者声誉门槛），再按综合评分排序
- 若原始条件零结果，自动放宽为宽松检索（仅保留关键词与摘要/预印本约束）并在结果中提示
- 每条结果包含：综合评分及分项、年份/日期、类型、被引数、发表来源（含 core 标记）、OA 状态、APC、作者、机构、领域、DOI、落地页、**PDF 链接**（标注版本与来源，正式出版版优先于预印本）、摘要（最多 600 字）
- 结果末尾会提示如何把 PDF 链接交给 `paper_pdf_download`

---

## `paper_pdf_download`

通过真实浏览器会话将远程论文 PDF 保存到本地目录。

### 输入参数

| 参数           | 类型    | 必填 | 说明                                                                                                     |
| -------------- | ------- | ---- | -------------------------------------------------------------------------------------------------------- |
| `url`        | string  | 是   | 待下载 PDF 的远程 URL，仅支持 `http/https`                                                             |
| `local_path` | string  | 是   | 本地绝对目录路径，如 `E:\TMP`                                                                          |
| `file_name`  | string  | 是   | 输出文件名，不允许包含路径分隔符；未以 `.pdf` 结尾会自动补全                                           |
| `overwrite`  | boolean | 否   | 目标文件已存在时是否覆盖，默认 `false`（自动另存为 `name-1.pdf`，不修改原文件）                      |
| `doi`        | string  | 否   | 可选 DOI（如 `10.1038/nature14539`）。常规下载失败时用于 Sci-Hub 兜底；不传时尝试从 `url` 中自动识别 |

### 行为说明

- 最终输出路径由 `local_path + file_name` 组合得到；目录不存在会自动创建
- 默认不覆盖已有文件，自动另存为 `name-1.pdf` / `name-2.pdf` …；`overwrite=true` 时才覆盖
- 下载前先访问 Referer 预热，让站点下发 Cookie / 完成 JS 挑战；页面内 `fetch` 自动携带浏览器上下文 Cookie
- 若首次页面内下载失败，自动追加 `download=true` 并改用浏览器导航重试
- 成功后校验：状态码 2xx、PDF 文件头（`%PDF`）或 `Content-Type: application/pdf`、非 HTML、体积 > 10KB
- 先写入 `.downloading` 临时文件再原子重命名，失败自动清理
- 成功结果保持简洁：返回保存路径、大小、下载方式与最终 URL（必要时附带一行文件名修正/防覆盖说明）；不返回 Referer、浏览器路径、Content-Type、校验方式等内部细节
- **Sci-Hub 兜底**（默认开启）：常规浏览器下载失败后，若 `doi` 参数或 `url` 中能识别出 DOI（支持裸 DOI、`doi:` 前缀、`doi.org` 链接、ACM/Springer/Wiley/Science 等出版商 PDF 链接），则依次访问 Sci-Hub 镜像（默认 `sci-hub.ee` → `sci-hub.ren` → `sci-hub.ru` → `sci-hub.st`）：加载论文页 → 读取 iframe/embed 的 PDF 地址 → 在浏览器页面上下文取回 PDF → 校验 `%PDF` 后落盘。成功时标题与常规下载一致（`✅ PDF 下载成功`），字段为保存路径、大小、DOI 与来源镜像；全部镜像失败时按常规失败信息返回，不附加任何备用来源说明
- 实测（2026-12）：`sci-hub.ee` / `sci-hub.ren` 可直接返回论文页；`sci-hub.ru` / `sci-hub.st` 有人机验证。Sci-Hub 对近年新论文覆盖有限，镜像也可能临时触发验证页，失败后稍后重试即可

### 安全说明

- 仅支持 `http/https`；`file_name` 不能包含路径分隔符
- 拒绝写入磁盘根目录与系统敏感目录（Windows：`C:\Windows`、`Program Files`、`ProgramData`、启动目录；macOS/Linux：`/etc`、`/usr`、`/bin`、`/System`、`/Library` 等）
- 可通过 `PAPER_MCP_ALLOWED_DOWNLOAD_ROOTS` 进一步限制允许写入的根目录
- 该工具会真实访问远程 URL 并写入本地磁盘，请只在可信的 MCP 会话中使用
- **Sci-Hub 合规提示**：Sci-Hub 提供的是未经版权方授权的论文副本。本项目的 Sci-Hub 兜底默认开启，仅面向个人研究用途；使用者需自行确认所在机构与地区的合规要求，并承担使用责任。如不允许使用，请设置 `PAPER_MCP_SCIHUB_FALLBACK=false` 关闭（或删除该功能后再对外分发）。

### 适用说明

- ACM 等需要较真实浏览器上下文的网站
- 存在 Cloudflare / 反爬策略的网站
- 需要由 AI 助手把论文直接保存到本机磁盘的场景

---

## 💡 使用示例

> 请帮我搜索最近两年关于 transformer reasoning 的高质量论文，优先前沿研究，返回 10 篇。

> 请搜索 diffusion model watermarking 方向的论文，排除 survey, review, tutorial，偏方法论研究。

> 请搜索大模型智能体安全方向的论文，只要知名学者（renowned）的成果，不要预印本。

> 使用 `paper_pdf_download` 将 `https://dl.acm.org/doi/pdf/10.1145/3718735` 保存到 `E:\TMP`，文件名为 `acm-3718735`。

> 先搜索关于 LLM agent security 的近期论文，再帮我把其中第一篇的 PDF 下载到本地目录。

---

## 🛠️ 开发脚本

本项目使用 **pnpm** 作为包管理器（npm 亦可）。

```bash
pnpm install
pnpm run build
pnpm run watch
pnpm run dev
pnpm run inspector
pnpm test
pnpm run typecheck
```

| 脚本                | 说明                                                    |
| ------------------- | ------------------------------------------------------- |
| `build`           | 编译 TypeScript，并为 `build/index.js` 设置可执行权限 |
| `watch`           | TypeScript 监听编译                                     |
| `dev` / `start` | 运行构建后的 MCP 服务                                   |
| `inspector`       | 使用 MCP Inspector 调试服务                             |
| `test`            | 运行 `tests/` 下的 node:test 单元测试（需先 build）   |
| `typecheck`       | 仅做 TypeScript 类型检查（不产出文件）                  |
| `setup`           | 清理 build 目录并重新构建                               |

---

## 📈 数据来源

本项目使用 **OpenAlex API**（[https://openalex.org/](https://openalex.org/)），提供海量跨学科论文元数据、作者/机构/期刊信息、引用数据、开放获取状态与主题分类。

---

## 📄 License

MIT License. See the [LICENSE](LICENSE) file for details.

---

## 👨‍💻 作者信息

### Original Author

- Name: Xingyu_Chen
- Email: guangxiangdebizi@gmail.com
- GitHub: [guangxiangdebizi](https://github.com/guangxiangdebizi)

### Maintained / Updated By

- Name: Komorebi
- Email: komorebi.zyd@gmail.com
- GitHub: [Komorebi-yaodong](https://github.com/Komorebi-yaodong)

---

## 🙏 Acknowledgments

Thanks to the [OpenAlex](https://openalex.org/) team for providing a free and open scholarly catalog for the research community.
