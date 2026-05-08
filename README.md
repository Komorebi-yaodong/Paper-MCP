# PaperMCP 智能学术论文检索系统

> 原项目：[Paper-MCP](https://github.com/guangxiangdebizi/Paper-MCP)
>
> 当前发布包：`@komorebi-yaodong/paper-mcp-server`
>
> 本仓库在原项目基础上做了可发布化与工具增强，重点新增了浏览器驱动的论文 PDF 下载能力。

欢迎使用 **PaperMCP**。这是一个基于 **Model Context Protocol (MCP)** 的学术论文检索服务器，面向研究员、学生和 AI 助手工作流，提供：

- 基于 **OpenAlex API** 的智能论文检索
- 面向 MCP 客户端的标准工具调用接口
- 通过本机浏览器驱动实现的论文 PDF 下载能力

---

## 🌟 相对原项目的主要更新

本项目相对原始仓库，当前版本重点增加了以下内容：

1. **发布为可直接安装的 npm 包**

   - 包名：`@komorebi-yaodong/paper-mcp-server`
   - 可直接通过 `npx` / 全局安装方式接入 MCP 客户端
2. **新增 `paper_pdf_download` MCP 工具**

   - 支持将论文 PDF 下载到本地绝对路径
   - 输入参数统一为：`url`、`local_path`、`file_name`

---

## ✨ 功能特性

### 1. 智能论文检索 `paper_search`

支持围绕“研究问题”而不是只围绕简单关键词进行论文检索，并提供多维度筛选参数：

- **自然语言查询**：直接输入研究主题或问题
- **研究重点**：前沿研究 / 基础理论 / 综述 / 实证 / 方法论
- **学术质量控制**：顶级 / 高质量 / 主流 / 全部
- **时间范围控制**：最新 6 个月 / 最近 2 年 / 近 5 年 / 全时期
- **领域专一性**：精确匹配 / 相关领域 / 跨学科
- **引用门槛**：高被引 / 良好认可 / 新兴 / 全部
- **预印本控制**：可控制是否包含 arXiv 等预印本
- **排除关键词**：过滤 survey/review/tutorial 等不需要的文章

### 2. 浏览器驱动 PDF 下载 `paper_pdf_download`

适合从论文站点直接保存 PDF 到本地磁盘，特点包括：

- **真实浏览器会话下载**：通过 `puppeteer-core` 驱动本机浏览器
- **更强兼容性**：支持浏览器预热、Cookie 继承、Referer 注入
- **自动重试策略**：首次失败时，会在适用场景下自动补加 `download=true` 重试
- **自动补全文件名**：若 `file_name` 未以 `.pdf` 结尾，会自动补全
- **自动创建目录**：若目标目录不存在，会自动创建
- **结果校验**：校验 PDF 文件头与最小文件大小，减少下载到 HTML 错页的风险

### 3. MCP 客户端集成

可接入支持 MCP 的客户端或代理层，例如：

- Claude Desktop / Claude Code
- 其他支持 stdio / SSE 的 MCP 客户端
- 本地开发时可通过 `supergateway` 暴露为 SSE

---

## 🚦 运行要求

开始前请确认以下环境：

1. **Node.js >= 18**
2. **pnpm**（源码安装/开发时必须使用）
3. **OpenAlex 联系邮箱**
   - 建议通过环境变量 `OPENALEX_EMAIL` 配置
   - OpenAlex 官方建议附带邮箱用于联系与速率管理
4. **本机浏览器（用于 `paper_pdf_download`）**
   - 已安装 **Microsoft Edge** 或 **Google Chrome**
   - **当前自动探测逻辑主要面向 Windows 环境**
   - Windows 下默认尝试以下路径：
     - `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`
     - `C:\Program Files\Microsoft\Edge\Application\msedge.exe`
     - `C:\Program Files\Google\Chrome\Application\chrome.exe`
     - `C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`

---

## 📦 安装方式

### 方式 1：直接在 MCP 客户端中通过 `npx` 使用（推荐）

适合大多数最终用户，无需手动 clone 仓库。

```json
{
  "mcpServers": {
    "PaperMcp": {
      "name": "论文MCP",
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@komorebi-yaodong/paper-mcp-server"
      ],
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
```

安装后可直接运行：

```bash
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

SSE 地址通常为：

```text
http://localhost:3100/sse
```

---

## 📝 MCP 客户端配置示例

### Claude / 通用 stdio 配置

```json
{
  "mcpServers": {
    "paper-search-server": {
      "type": "stdio",
      "command": "npx",
      "args": [
        "-y",
        "@komorebi-yaodong/paper-mcp-server"
      ],
      "env": {
        "OPENALEX_EMAIL": "your_email@example.com"
      },
      "autoApprove": [
        "paper_search",
        "paper_pdf_download"
      ]
    }
  }
}
```

### 通过 SSE 接入

先本地启动：

```bash
npx supergateway --stdio "node build/index.js" --port 3100
```

然后客户端侧配置：

```json
{
  "mcpServers": {
    "paper-search-server": {
      "url": "http://localhost:3100/sse",
      "type": "sse",
      "disabled": false,
      "autoApprove": [
        "paper_search",
        "paper_pdf_download"
      ]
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
| `research_focus`     | string  | 否   | 研究重点：`cutting_edge`、`foundational`、`survey`、`empirical`、`methodological` |
| `academic_level`     | string  | 否   | 学术水平：`top_tier`、`high_quality`、`mainstream`、`all`                           |
| `time_scope`         | string  | 否   | 时间范围：`latest`、`recent`、`established`、`comprehensive`                        |
| `field_specificity`  | string  | 否   | 领域专一性：`narrow`、`focused`、`broad`                                              |
| `citation_threshold` | string  | 否   | 引用门槛：`highly_cited`、`well_recognized`、`emerging`、`all`                      |
| `include_preprints`  | boolean | 否   | 是否包含预印本，默认包含                                                                    |
| `author_reputation`  | string  | 否   | 作者声誉：`renowned`、`established`、`all`                                            |
| `num_results`        | number  | 否   | 返回数量，默认 15，最多 30                                                                  |
| `exclude_keywords`   | string  | 否   | 排除关键词，逗号分隔，例如 `survey,review,tutorial`                                       |

### 默认策略

若不显式传参，工具默认倾向于：

- `research_focus = cutting_edge`
- `academic_level = high_quality`
- `time_scope = recent`
- `field_specificity = focused`
- `citation_threshold = well_recognized`
- `include_preprints = true`
- `num_results = 15`

---

## `paper_pdf_download`

通过真实浏览器会话将远程论文 PDF 保存到本地目录。

### 输入参数

| 参数           | 类型   | 必填 | 说明                                                             | 示例                                           |
| -------------- | ------ | ---- | ---------------------------------------------------------------- | ---------------------------------------------- |
| `url`        | string | 是   | 待下载 PDF 的远程 URL，仅支持 `http/https`                     | `https://dl.acm.org/doi/pdf/10.1145/3718735` |
| `local_path` | string | 是   | 本地绝对目录路径                                                 | `D:\Download`                                |
| `file_name`  | string | 是   | 输出文件名，不允许包含路径分隔符；若未以 `.pdf` 结尾会自动补全 | `acm-3718735.pdf`                            |

### 行为说明

- 最终输出路径由 `local_path + file_name` 组合得到
- `local_path` 必须是**本地绝对路径**
- 若目录不存在会自动创建
- 若 `file_name` 没有 `.pdf` 后缀，会自动补全
- 当前实现会自动探测本机 Edge / Chrome 路径
- 下载前会先进行浏览器预热，并尝试继承 Cookie 与 Referer
- 若首次页面内下载失败，部分场景下会自动补加 `download=true` 后重试
- 成功后会校验响应是否为有效 PDF，而不是错误页面或 HTML 跳转页

### 适用说明

该工具特别适合：

- ACM 等需要较真实浏览器上下文的网站
- 存在 Cloudflare / 防爬策略的网站
- 需要由 AI 助手把论文直接保存到本机磁盘的场景

---

## 💡 使用示例

### 示例 1：检索最近两年的高质量论文

可向支持 MCP 的AI客户端提问：

> 请帮我搜索最近两年关于 transformer reasoning 的高质量论文，优先前沿研究，返回 10 篇。

### 示例 2：排除综述类论文

> 请搜索 diffusion model watermarking 方向的论文，排除 survey, review, tutorial，偏方法论研究。

### 示例 3：下载 ACM 论文 PDF

> 使用 `paper_pdf_download` 将 `https://dl.acm.org/doi/pdf/10.1145/3718735` 保存到 `E:\TMP`，文件名为 `acm-3718735`。

### 示例 4：检索 + 下载联动

> 先搜索关于 LLM agent security 的近期论文，再帮我下载其中可访问的 PDF 到本地目录。

---

## 🛠️ 开发脚本

本项目使用 **pnpm** 作为包管理器。

```bash
pnpm install
pnpm run build
pnpm run watch
pnpm run dev
pnpm run inspector
```

### 可用脚本说明

| 脚本                   | 说明                                                    |
| ---------------------- | ------------------------------------------------------- |
| `pnpm run build`     | 编译 TypeScript，并为 `build/index.js` 设置可执行权限 |
| `pnpm run watch`     | TypeScript 监听编译                                     |
| `pnpm run dev`       | 运行构建后的 MCP 服务                                   |
| `pnpm run inspector` | 使用 MCP Inspector 调试服务                             |
| `pnpm run start`     | 启动构建后的服务                                        |

---

## 📈 数据来源

本项目使用 **OpenAlex API**，可提供：

- 海量跨学科论文元数据
- 作者、机构、期刊/会议等详细信息
- 引用数据与开放获取状态
- 多维主题与学科分类信息

OpenAlex 官方网站：[https://openalex.org/](https://openalex.org/)

---

## 📄 License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.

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
