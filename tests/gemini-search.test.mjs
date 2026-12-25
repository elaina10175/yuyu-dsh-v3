import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractGeminiApiKeyFromYaml,
  isGeminiSessionRoute,
  parseGeminiGroundingResponse,
  parseProxyString,
  searchWithGemini,
} from '../src/host/gemini-search.js';
import { registerWebSearch } from '../src/agent/web-search.js';
import { DEFAULT_WEB_SEARCH, normalizeWebSearchConfig } from '../src/host/config-schema.js';

test('isGeminiSessionRoute strictly matches Gemini models and excludes DeepSeek/Qwen/Gemma', () => {
  assert.equal(isGeminiSessionRoute({ provider: 'google', model: 'gemini-4-hydrogen' }), true);
  assert.equal(isGeminiSessionRoute({ provider: 'google', model: 'gemini-4-neon' }), true);
  assert.equal(isGeminiSessionRoute({ provider: 'google', model: 'gemini-3-flash-preview' }), true);
  assert.equal(isGeminiSessionRoute({ provider: 'google', model: 'gemma-4-31b-it' }), false);
  assert.equal(isGeminiSessionRoute({ provider: 'dashscope', model: 'deepseek-v4.1-flash' }), false);
  assert.equal(isGeminiSessionRoute({ provider: 'dashscope', model: 'qwen3.8-flash' }), false);
  assert.equal(isGeminiSessionRoute(null), false);
});

test('extractGeminiApiKeyFromYaml and parseProxyString handle common Windows formats', () => {
  const yaml = [
    'refs:',
    '  DASHSCOPE_API_KEY: sk-other',
    '  GEMINI_API_KEY: "AIza-fake-test-key"',
  ].join('\n');
  assert.equal(extractGeminiApiKeyFromYaml(yaml), 'AIza-fake-test-key');
  assert.equal(parseProxyString('127.0.0.1:7897'), 'http://127.0.0.1:7897/');
  assert.equal(parseProxyString('http=127.0.0.1:1080;https=127.0.0.1:7897'), 'http://127.0.0.1:7897/');
  assert.equal(parseProxyString(''), '');
});

test('parseGeminiGroundingResponse strips thought parts and citation markers while preserving sources and usage', () => {
  const parsed = parseGeminiGroundingResponse({
    candidates: [{
      content: {
        parts: [
          { thought: true, text: 'INTERNAL THINKING SHOULD NEVER LEAK' },
          { text: '东京今日晴转多云，最高温 18 度[1][2]。' },
        ],
      },
      groundingMetadata: {
        webSearchQueries: ['东京 今日天气'],
        groundingChunks: [
          { web: { title: 'weather.com', uri: 'https://weather.com/tokyo' } },
          { web: { title: 'news.example', uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/LONG_TOKEN' } },
        ],
      },
    }],
    usageMetadata: {
      promptTokenCount: 120,
      cachedContentTokenCount: 20,
      candidatesTokenCount: 40,
      thoughtsTokenCount: 30,
      totalTokenCount: 190,
    },
  });
  assert.equal(parsed.answerText, '东京今日晴转多云，最高温 18 度。');
  assert.ok(!parsed.answerText.includes('INTERNAL THINKING'));
  assert.equal(parsed.sources.length, 2);
  assert.deepEqual(parsed.usage, {
    inputTokens: 100,
    cacheReadTokens: 20,
    outputTokens: 70,
    totalTokens: 190,
  });
});

test('searchWithGemini sends google_search tool with header api key and never leaks key in URL', async () => {
  const seen = [];
  const res = await searchWithGemini({
    query: '最新 Switch 2 发售日',
    model: 'gemini-4-hydrogen',
    apiKey: 'secret-key-xyz',
    proxyUrl: 'http://127.0.0.1:7897/',
    requestImpl: async (url, opts) => {
      seen.push({ url, opts });
      return {
        status: 200,
        json: {
          candidates: [{
            content: { parts: [{ text: '官方已公布发售日期。' }] },
            groundingMetadata: { groundingChunks: [{ web: { title: 'nintendo.com', uri: 'https://www.nintendo.com/switch2' } }] },
          }],
        },
      };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(seen.length, 1);
  assert.ok(!seen[0].url.includes('secret-key-xyz'), 'API key must not appear in URL');
  assert.equal(seen[0].opts.headers['x-goog-api-key'], 'secret-key-xyz');
  assert.deepEqual(seen[0].opts.body.tools, [{ google_search: {} }]);
});

test('yuyu_web_search uses Gemini native search ONLY for Gemini sessions and falls back to MCP on error', async () => {
  assert.equal(normalizeWebSearchConfig().geminiNativeSearch, true);
  assert.equal(DEFAULT_WEB_SEARCH.geminiNativeSearch, true);

  let config = { ...DEFAULT_WEB_SEARCH };
  const stats = { calls: 0, ok: 0, failed: 0, blocked: 0, geminiCalls: 0, geminiOk: 0, geminiFailed: 0 };
  let geminiMode = 'ok';
  let geminiCount = 0;
  let mcpCount = 0;
  const tools = new Map();
  tools.set('mcp__web-search-safe__web_search', {
    async execute({ query }) {
      mcpCount += 1;
      return { results: [{ title: 'MCP结果', snippet: `来自MCP:${query}`, url: 'https://example.com/mcp' }] };
    },
  });

  const ctx = {
    tools: {
      register(def) { tools.set(def.name, def); },
      get(name) { return tools.get(name); },
    },
    systemPrompt: { section() {} },
    on() {},
    yuyu: {
      webSearchConfig: () => config,
      sessionKind: () => 'group',
      recordWebSearchStats(delta) {
        for (const [k, v] of Object.entries(delta)) if (k in stats) stats[k] += v;
      },
      async geminiWebSearch({ query, route }) {
        geminiCount += 1;
        if (geminiMode === 'fail') return { ok: false, error: 'timeout' };
        return {
          ok: true,
          model: route.model,
          answerText: `Gemini查到：${query}[1]`,
          sources: [
            { title: 'bbc.com', url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/VERY_LONG_REDIRECT_PAYLOAD' },
            { title: '官方公告', url: 'https://example.org/news' },
          ],
        };
      },
    },
  };

  registerWebSearch(ctx, { groupConversation: true });
  const webSearch = tools.get('yuyu_web_search');

  // 1) Non-Gemini session (DeepSeek) -> NEVER touches Gemini, uses MCP directly
  const dsAgent = { id: 's-ds', session: { id: 's-ds', requestHeader: () => ({ config: { provider: 'dashscope', model: 'deepseek-v4.1-flash' } }) } };
  const r1 = await webSearch.execute({ query: '天气' }, { agent: dsAgent });
  assert.equal(r1.ok, true);
  assert.equal(r1.engine, 'mcp');
  assert.equal(geminiCount, 0);
  assert.equal(mcpCount, 1);

  // 2) Gemini session -> uses Gemini native search, strips vertex redirect URL and [1] citation
  const gmAgent = { id: 's-gm', session: { id: 's-gm', requestHeader: () => ({ config: { provider: 'google', model: 'gemini-4-hydrogen' } }) } };
  const r2 = await webSearch.execute({ query: '今日新闻' }, { agent: gmAgent });
  assert.equal(r2.ok, true);
  assert.equal(r2.engine, 'gemini-native');
  assert.equal(r2.model, 'gemini-4-hydrogen');
  assert.equal(geminiCount, 1);
  assert.equal(mcpCount, 1);
  assert.ok(r2.text.includes('Gemini查到：今日新闻'));
  assert.ok(!r2.text.includes('[1]'));
  assert.ok(!r2.text.includes('vertexaisearch.cloud.google.com'));
  assert.ok(r2.text.includes('bbc.com'));

  // 3) Gemini session when Gemini search fails -> gracefully falls back to MCP
  geminiMode = 'fail';
  const gmAgent2 = { id: 's-gm-2', session: { id: 's-gm-2', requestHeader: () => ({ config: { provider: 'google', model: 'gemini-4-neon' } }) } };
  const r3 = await webSearch.execute({ query: '故障回退' }, { agent: gmAgent2 });
  assert.equal(r3.ok, true);
  assert.equal(r3.engine, 'mcp');
  assert.equal(geminiCount, 2);
  assert.equal(mcpCount, 2);
  assert.equal(stats.geminiCalls, 2);
  assert.equal(stats.geminiOk, 1);
  assert.equal(stats.geminiFailed, 1);

  // 4) Gemini session when config.geminiNativeSearch === false -> uses MCP directly
  config = { ...DEFAULT_WEB_SEARCH, geminiNativeSearch: false };
  geminiMode = 'ok';
  const gmAgent3 = { id: 's-gm-3', session: { id: 's-gm-3', requestHeader: () => ({ config: { provider: 'google', model: 'gemini-4-hydrogen' } }) } };
  const r4 = await webSearch.execute({ query: '关闭原生搜索' }, { agent: gmAgent3 });
  assert.equal(r4.ok, true);
  assert.equal(r4.engine, 'mcp');
  assert.equal(geminiCount, 2);
  assert.equal(mcpCount, 3);
});

test('优先主节，其他 profile 的歧义拒绝猜测',()=>{
  const old='profiles:\n  legacy:\n    env:\n      GEMINI_API_KEY: old\n';
  assert.equal(extractGeminiApiKeyFromYaml(old+'env:\n  GEMINI_API_KEY: "new#key" # note'),'new#key');
  assert.equal(extractGeminiApiKeyFromYaml(old+'GEMINI_API_KEY: new'),'new');
  assert.equal(extractGeminiApiKeyFromYaml(old+'  next:\n    GEMINI_API_KEY: other'),'');
});
