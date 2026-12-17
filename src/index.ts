#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

import { paperPdfDownload } from "./tools/paperPdfDownload.js";
import { paperSearch } from "./tools/paperSearch.js";

const SERVER_NAME = "PaperMCP";
const SERVER_VERSION = "0.3.2";

const SERVER_INSTRUCTIONS = [
  "PaperMCP 提供两个工具：",
  "1) paper_search：基于 OpenAlex 的学术论文检索，支持研究重点/学术水平/时间/引用/领域/作者声誉等多维筛选，返回结果包含 DOI 与 📄 PDF 链接。",
  "2) paper_pdf_download：用本机浏览器（Edge/Chrome）下载论文 PDF 到本地绝对目录，适配 ACM/Cloudflare 等站点，默认不覆盖已有文件。",
  "推荐流程：先用 paper_search 检索，再把结果中的 📄 PDF 链接作为 url 传给 paper_pdf_download；local_path 必须是本地绝对路径。",
].join("\n");

const server = new Server(
  {
    name: SERVER_NAME,
    version: SERVER_VERSION,
  },
  {
    capabilities: {
      tools: {},
    },
    instructions: SERVER_INSTRUCTIONS,
  }
);

// ---------------------------------------------------------------------------
// 参数类型转换辅助（避免 `false` / `0` 被 falsy 判断吞掉）
// ---------------------------------------------------------------------------

function readString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text.length > 0 ? text : undefined;
}

function readBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "y", "on"].includes(normalized)) return true;
    if (["false", "0", "no", "n", "off"].includes(normalized)) return false;
  }
  return undefined;
}

function readNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function errorResult(message: string) {
  return {
    content: [{ type: "text" as const, text: message }],
    isError: true,
  };
}

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const tools: Tool[] = [
    {
      name: paperSearch.name,
      description: paperSearch.description,
      inputSchema: paperSearch.parameters,
      annotations: {
        title: "学术论文检索（OpenAlex）",
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
    {
      name: paperPdfDownload.name,
      description: paperPdfDownload.description,
      inputSchema: paperPdfDownload.parameters,
      annotations: {
        title: "论文 PDF 下载（浏览器驱动）",
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      },
    },
  ];

  return { tools };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const args = request.params.arguments ?? {};

  switch (request.params.name) {
    case "paper_search": {
      const query = readString(args.query) ?? "";

      return await paperSearch.run({
        query,
        research_focus: readString(args.research_focus),
        academic_level: readString(args.academic_level),
        time_scope: readString(args.time_scope),
        field_specificity: readString(args.field_specificity),
        citation_threshold: readString(args.citation_threshold),
        // 注意：这里必须用 readBoolean，原实现用 `cond ? Boolean(v) : undefined` 会导致 false 被吞掉，
        // 从而永远无法排除预印本。
        include_preprints: readBoolean(args.include_preprints),
        author_reputation: readString(args.author_reputation),
        num_results: readNumber(args.num_results),
        exclude_keywords: readString(args.exclude_keywords),
      });
    }

    case "paper_pdf_download": {
      return await paperPdfDownload.run({
        url: readString(args.url) ?? "",
        local_path: readString(args.local_path) ?? "",
        file_name: readString(args.file_name) ?? "",
        overwrite: readBoolean(args.overwrite),
        doi: readString(args.doi),
      });
    }

    default:
      return errorResult(`Unknown tool: ${request.params.name}`);
  }
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
