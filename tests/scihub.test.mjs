import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeDoi, extractPdfUrlFromSciHubHtml, fetchSciHubPdf } from '../build/tools/scihub.js';

test('normalizeDoi: 裸 DOI、doi: 前缀、doi.org 与出版商链接', () => {
  assert.equal(normalizeDoi('10.1038/nature14539'), '10.1038/nature14539');
  assert.equal(normalizeDoi('doi:10.1038/nature14539'), '10.1038/nature14539');
  assert.equal(normalizeDoi('https://doi.org/10.1038/nature14539'), '10.1038/nature14539');
  assert.equal(normalizeDoi('https://dl.acm.org/doi/pdf/10.1145/3849702?download=true'), '10.1145/3849702');
  assert.equal(normalizeDoi('https://dl.acm.org/doi/pdf/10.1145/3548606.3560644'), '10.1145/3548606.3560644');
  assert.equal(normalizeDoi('https://link.springer.com/content/pdf/10.1007/s10462-026-11741-0.pdf'), '10.1007/s10462-026-11741-0');
  assert.equal(normalizeDoi('https://onlinelibrary.wiley.com/doi/pdfdirect/10.1002/anie.8919170'), '10.1002/anie.8919170');
  assert.equal(normalizeDoi('https://www.science.org/doi/pdf/10.1126/sciadv.aeg1456?download=true'), '10.1126/sciadv.aeg1456');
  assert.equal(normalizeDoi('https://www.nature.com/articles/s41586-026-10810-2.pdf'), null);
  assert.equal(normalizeDoi(''), null);
  assert.equal(normalizeDoi(null), null);
});

test('extractPdfUrlFromSciHubHtml: iframe / embed / 相对地址 / 无链接', () => {
  assert.equal(
    extractPdfUrlFromSciHubHtml('<iframe src="//sci-hub.st/downloads/10.1038/nature14539/paper.pdf"></iframe>', 'https://sci-hub.st/10.1038/nature14539'),
    'https://sci-hub.st/downloads/10.1038/nature14539/paper.pdf'
  );
  assert.equal(
    extractPdfUrlFromSciHubHtml('<iframe id="pdf" src="/downloads/x.pdf"></iframe>', 'https://sci-hub.st/10.1038/nature14539'),
    'https://sci-hub.st/downloads/x.pdf'
  );
  assert.equal(
    extractPdfUrlFromSciHubHtml('<embed type="application/pdf" src="https://sci-hub.ru/downloads/y.pdf">', 'https://sci-hub.ru/10.1038/nature14539'),
    'https://sci-hub.ru/downloads/y.pdf'
  );
  assert.equal(
    extractPdfUrlFromSciHubHtml('<a href="https://example.org/paper.pdf">pdf</a>', 'https://sci-hub.st/10.1038/nature14539'),
    'https://example.org/paper.pdf'
  );
  assert.equal(extractPdfUrlFromSciHubHtml('<html><body>no pdf here</body></html>', 'https://sci-hub.st/x'), null);
});

const PDF_BYTES = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(12000, 0x20)]);

function makeFetch(calls) {
  return async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.includes('sci-hub.se/')) {
      return new Response('bad gateway', { status: 502 });
    }
    if (target.includes('sci-hub.st/10.1038/nature14539')) {
      return new Response('<html><body><iframe src="//sci-hub.st/downloads/paper.pdf"></iframe></body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    }
    if (target.includes('sci-hub.st/downloads/paper.pdf')) {
      return new Response(new Uint8Array(PDF_BYTES), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    }
    return new Response('not found', { status: 404 });
  };
}

test('fetchSciHubPdf: 跳过失败镜像，解析 iframe 并返回 PDF', async () => {
  const calls = [];
  const result = await fetchSciHubPdf('10.1038/nature14539', {
    mirrors: ['https://sci-hub.se', 'https://sci-hub.st'],
    timeoutMs: 5000,
    fetchImpl: makeFetch(calls),
  });

  assert.equal(result.mirror, 'https://sci-hub.st');
  assert.equal(result.doi, '10.1038/nature14539');
  assert.equal(result.pdfUrl, 'https://sci-hub.st/downloads/paper.pdf');
  assert.equal(result.buffer.subarray(0, 4).toString('latin1'), '%PDF');
  assert.equal(result.buffer.length, PDF_BYTES.length);
  assert.equal(calls.length, 3);
});

test('fetchSciHubPdf: 验证码页跳过，全部失败时报错', async () => {
  const captchaFetch = async () => new Response('<html><body>Please solve the captcha</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  });

  await assert.rejects(
    () => fetchSciHubPdf('10.1038/nature14539', { mirrors: ['https://sci-hub.st'], timeoutMs: 5000, fetchImpl: captchaFetch }),
    /Sci-Hub 所有镜像均失败.*验证码/
  );

  const notFoundFetch = async () => new Response('missing', { status: 404 });
  await assert.rejects(
    () => fetchSciHubPdf('10.1038/nature14539', { mirrors: ['https://sci-hub.st'], timeoutMs: 5000, fetchImpl: notFoundFetch }),
    /所有镜像均失败.*HTTP 404/
  );

  await assert.rejects(() => fetchSciHubPdf('not-a-doi', { fetchImpl: captchaFetch }), /无法从输入中识别 DOI/);
});
