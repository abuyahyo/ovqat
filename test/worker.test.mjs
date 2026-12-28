import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../worker.js';

const ALLOWED_ORIGIN = 'https://abuyahyo.github.io';
const env = {
  GEMINI_API_KEY: 'ci-test-key',
  OVQAT_RATE_LIMIT: { limit: async () => ({ success: true }) },
};

function request({ method = 'POST', path = '/', origin = ALLOWED_ORIGIN, ip = '203.0.113.8', body } = {}) {
  const headers = new Headers();
  if (origin) headers.set('Origin', origin);
  if (ip) headers.set('CF-Connecting-IP', ip);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  return new Request(`https://worker.example${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
}

test('preflight returns the configured CORS origin', async () => {
  const response = await worker.fetch(request({ method: 'OPTIONS' }), {});
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), ALLOWED_ORIGIN);
});

test('rejects a foreign origin and unknown path before any upstream work', async () => {
  const foreign = await worker.fetch(request({ origin: 'https://example.invalid' }), {});
  assert.equal(foreign.status, 403);
  const missingPath = await worker.fetch(request({ path: '/other' }), {});
  assert.equal(missingPath.status, 404);
});

test('rejects unsupported methods', async () => {
  const response = await worker.fetch(request({ method: 'GET' }), {});
  assert.equal(response.status, 405);
});

test('fails closed when the request IP or rate-limit binding is missing', async () => {
  const noIp = await worker.fetch(request({ ip: null }), env);
  assert.equal(noIp.status, 503);
  const noBinding = await worker.fetch(request(), { GEMINI_API_KEY: env.GEMINI_API_KEY });
  assert.equal(noBinding.status, 503);
});

test('returns 429 when the rate limiter denies a request', async () => {
  const limitedEnv = {
    ...env,
    OVQAT_RATE_LIMIT: { limit: async () => ({ success: false }) },
  };
  const response = await worker.fetch(request({ body: '{}' }), limitedEnv);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '60');
});

test('rejects malformed JSON and unsupported payload shapes before Gemini fetch', async () => {
  const malformed = await worker.fetch(request({ body: '{' }), env);
  assert.equal(malformed.status, 400);

  const invalidSchema = await worker.fetch(request({ body: JSON.stringify({ contents: [] }) }), env);
  assert.equal(invalidSchema.status, 400);
});
