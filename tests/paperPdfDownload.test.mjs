import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse as parsePath } from 'node:path';

import {
  normalizeFileName,
  buildReferer,
  buildRetryUrlWithDownloadParam,
  resolveOutputPath,
  assertAllowedDirectory,
  isSensitivePath,
  validatePdfResponse,
  parseContentDispositionFileName,
  formatBytes,
  detectHtmlContent,
} from '../build/tools/paperPdfDownload.js';

test('normalizeFileName: 补全 .pdf、拒绝路径分隔符与非法名', () => {
  assert.equal(normalizeFileName('paper'), 'paper.pdf');
  assert.equal(normalizeFileName('paper.pdf'), 'paper.pdf');
  assert.equal(normalizeFileName('Paper.PDF'), 'Paper.PDF');
  assert.equal(normalizeFileName('a.b'), 'a.b.pdf');
  assert.throws(() => normalizeFileName('dir/paper.pdf'), /不能包含路径分隔符/);
  assert.throws(() => normalizeFileName('..'), /非法/);
  assert.throws(() => normalizeFileName('.'), /非法/);
});

test('buildReferer: ACM /doi/pdf/ 映射到 /doi/，其他站点回退到 origin', () => {
  assert.equal(buildReferer(new URL('https://dl.acm.org/doi/pdf/10.1145/3718735')), 'https://dl.acm.org/doi/10.1145/3718735');
  assert.equal(buildReferer(new URL('https://arxiv.org/pdf/1706.03762')), 'https://arxiv.org/');
  assert.equal(buildReferer(new URL('https://example.org/some/path/file.pdf?x=1')), 'https://example.org/');
});

test('buildRetryUrlWithDownloadParam: 追加 download=true，已有 download 参数则返回 null', () => {
  const retry = buildRetryUrlWithDownloadParam(new URL('https://dl.acm.org/doi/pdf/10.1145/3718735'));
  assert.equal(retry.searchParams.get('download'), 'true');
  assert.equal(buildRetryUrlWithDownloadParam(new URL('https://example.org/a.pdf?download=1')), null);
});

test('resolveOutputPath: 默认不覆盖已有文件，自动另存为 name-1.pdf', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-mcp-test-'));
  try {
    writeFileSync(join(dir, 'paper.pdf'), 'existing');
    writeFileSync(join(dir, 'paper-1.pdf'), 'existing');

    const auto = await resolveOutputPath(dir, 'paper.pdf', false);
    assert.equal(auto.outputPath, join(dir, 'paper-2.pdf'));
    assert.equal(auto.renamedFrom, join(dir, 'paper.pdf'));

    const fresh = await resolveOutputPath(dir, 'new.pdf', false);
    assert.equal(fresh.outputPath, join(dir, 'new.pdf'));
    assert.equal(fresh.renamedFrom, undefined);

    const overwrite = await resolveOutputPath(dir, 'paper.pdf', true);
    assert.equal(overwrite.outputPath, join(dir, 'paper.pdf'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isSensitivePath / assertAllowedDirectory: 拦截系统目录与磁盘根目录', () => {
  if (process.platform === 'win32') {
    assert.equal(isSensitivePath('C:\\Windows\\System32\\x'), true);
    assert.equal(isSensitivePath('C:\\Program Files\\App\\x'), true);
    assert.equal(isSensitivePath(join(tmpdir(), 'paper-mcp-downloads')), false);
  } else {
    assert.equal(isSensitivePath('/etc/passwd'), true);
    assert.equal(isSensitivePath('/tmp/downloads'), false);
  }

  const root = parsePath(tmpdir()).root;
  assert.throws(() => assertAllowedDirectory(root), /不能是磁盘根目录/);

  // 普通用户目录应通过
  assert.doesNotThrow(() => assertAllowedDirectory(join(tmpdir(), 'paper-mcp-downloads')));

  if (process.platform === 'win32') {
    assert.throws(() => assertAllowedDirectory('C:\\Windows\\System32'), /敏感目录/);
  } else {
    assert.throws(() => assertAllowedDirectory('/etc'), /敏感目录/);
  }
});

test('validatePdfResponse: 校验状态码、空文件、HTML、PDF 魔数与最小体积', () => {
  const validPdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(12000, 0x20)]);
  assert.doesNotThrow(() => validatePdfResponse(validPdf, '', 200));
  assert.doesNotThrow(() => validatePdfResponse(Buffer.concat([Buffer.from('binary'), Buffer.alloc(12000)]), 'application/pdf', 200));

  assert.throws(() => validatePdfResponse(Buffer.alloc(0), 'application/pdf', 200), /空文件/);
  assert.throws(() => validatePdfResponse(validPdf, '', 403), /403/);

  const html = Buffer.concat([Buffer.from('<!DOCTYPE html><html><body>Just a moment...</body></html>'), Buffer.alloc(12000, 0x20)]);
  assert.equal(detectHtmlContent(html), true);
  assert.throws(() => validatePdfResponse(html, 'text/html', 200), /不是有效 PDF/);

  const tooSmall = Buffer.from('%PDF-1.4 tiny');
  assert.throws(() => validatePdfResponse(tooSmall, 'application/pdf', 200), /过小/);
});

test('parseContentDispositionFileName / formatBytes', () => {
  assert.equal(parseContentDispositionFileName('attachment; filename="paper.pdf"'), 'paper.pdf');
  assert.equal(
    parseContentDispositionFileName("attachment; filename*=UTF-8''%E8%AE%BA%E6%96%87.pdf"),
    '论文.pdf'
  );
  assert.equal(parseContentDispositionFileName(''), undefined);
  assert.equal(parseContentDispositionFileName('inline'), undefined);

  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.50 KB');
  assert.equal(formatBytes(15 * 1024 * 1024), '15.00 MB');
});
