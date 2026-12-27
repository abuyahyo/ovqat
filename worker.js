// Cloudflare Worker — Gemini API proxy.

const MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
];

const ALLOWED_ORIGIN = 'https://abuyahyo.github.io';
const MAX_BODY_BYTES = 256 * 1024;
const MAX_TEXT_CHARS = 50_000;
const MAX_INLINE_DATA_CHARS = 100_000;

const corsHeaders = {
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
  Vary: 'Origin',
};

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', ...extraHeaders },
  });
}

class BodyTooLargeError extends Error {}

async function readBoundedBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validatePayload(body) {
  if (!isPlainObject(body)) return 'Request body must be a JSON object';
  const topLevelKeys = Object.keys(body);
  if (topLevelKeys.some((key) => key !== 'contents' && key !== 'generationConfig')) {
    return 'Request contains unsupported fields';
  }
  if (!Array.isArray(body.contents) || body.contents.length < 1 || body.contents.length > 10) {
    return 'contents must be a non-empty array';
  }
  if (!isPlainObject(body.generationConfig)) return 'generationConfig must be an object';

  let textChars = 0;
  let inlineDataChars = 0;
  for (const content of body.contents) {
    if (!isPlainObject(content) || Object.keys(content).some((key) => key !== 'role' && key !== 'parts')) {
      return 'Invalid contents item';
    }
    if (content.role !== undefined && !['user', 'model'].includes(content.role)) {
      return 'Invalid contents role';
    }
    if (!Array.isArray(content.parts) || content.parts.length < 1 || content.parts.length > 20) {
      return 'Each contents item must have a parts array';
    }
    for (const part of content.parts) {
      if (!isPlainObject(part)) return 'Invalid contents part';
      const partKeys = Object.keys(part);
      if (partKeys.some((key) => key !== 'text' && key !== 'inlineData')) {
        return 'Unsupported contents part';
      }
      if (part.text !== undefined) {
        if (typeof part.text !== 'string') return 'Text parts must be strings';
        textChars += part.text.length;
      }
      if (part.inlineData !== undefined) {
        if (!isPlainObject(part.inlineData)
          || typeof part.inlineData.mimeType !== 'string'
          || typeof part.inlineData.data !== 'string'
          || Object.keys(part.inlineData).some((key) => key !== 'mimeType' && key !== 'data')) {
          return 'Invalid inline image data';
        }
        if (!/^image\/[a-z0-9.+-]+$/i.test(part.inlineData.mimeType)) {
          return 'Only image inline data is supported';
        }
        inlineDataChars += part.inlineData.data.length;
      }
      if (part.text === undefined && part.inlineData === undefined) {
        return 'Each contents part must contain text or inlineData';
      }
    }
  }
  if (textChars > MAX_TEXT_CHARS) return 'Prompt text is too large';
  if (inlineDataChars > MAX_INLINE_DATA_CHARS) return 'Inline image data is too large';

  const generationConfig = body.generationConfig;
  const allowedConfigKeys = new Set([
    'temperature', 'maxOutputTokens', 'responseMimeType', 'thinkingConfig',
  ]);
  if (Object.keys(generationConfig).some((key) => !allowedConfigKeys.has(key))) {
    return 'generationConfig contains unsupported fields';
  }
  if (generationConfig.temperature !== undefined
    && (typeof generationConfig.temperature !== 'number'
      || !Number.isFinite(generationConfig.temperature)
      || generationConfig.temperature < 0
      || generationConfig.temperature > 2)) {
    return 'Invalid temperature';
  }
  if (generationConfig.maxOutputTokens !== undefined
    && (!Number.isInteger(generationConfig.maxOutputTokens)
      || generationConfig.maxOutputTokens < 1
      || generationConfig.maxOutputTokens > 8192)) {
    return 'Invalid maxOutputTokens';
  }
  if (generationConfig.responseMimeType !== undefined
    && (typeof generationConfig.responseMimeType !== 'string'
      || generationConfig.responseMimeType.length > 100)) {
    return 'Invalid responseMimeType';
  }
  if (generationConfig.thinkingConfig !== undefined) {
    const thinkingConfig = generationConfig.thinkingConfig;
    if (!isPlainObject(thinkingConfig)
      || Object.keys(thinkingConfig).some((key) => key !== 'thinkingBudget')
      || (thinkingConfig.thinkingBudget !== undefined
        && (!Number.isInteger(thinkingConfig.thinkingBudget)
          || thinkingConfig.thinkingBudget < 0
          || thinkingConfig.thinkingBudget > 32768))) {
      return 'Invalid thinkingConfig';
    }
  }
  return null;
}

function shouldRetry(status, body) {
  return (
    status === 429 ||
    status === 404 ||
    status >= 500 ||
    /quota|limit:\s*0|not\s*found|unavailable|overloaded|high\s*demand/i.test(body)
  );
}

function upstreamFailure(status) {
  const clientStatus = status >= 400 && status < 500 && status !== 429 ? 502 : 503;
  return jsonResponse(
    { error: { message: 'Gemini service is temporarily unavailable' } },
    clientStatus,
  );
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (origin && origin !== ALLOWED_ORIGIN) {
      return jsonResponse({ error: { message: 'Origin not allowed' } }, 403);
    }

    const url = new URL(request.url);
    if (url.pathname !== '/') {
      return jsonResponse({ error: { message: 'Not found' } }, 404);
    }
    const streamValues = url.searchParams.getAll('stream');
    if (url.searchParams.size > 1 || (streamValues.length === 1 && streamValues[0] !== '1')) {
      return jsonResponse({ error: { message: 'Unsupported request options' } }, 400);
    }
    const stream = streamValues.length === 1;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (request.method !== 'POST') {
      return jsonResponse({ error: { message: 'Method not allowed' } }, 405);
    }

    const clientIp = request.headers.get('CF-Connecting-IP');
    if (!clientIp || clientIp.length > 128) {
      return jsonResponse({ error: { message: 'Request cannot be safely identified' } }, 503);
    }
    if (!env.OVQAT_RATE_LIMIT || typeof env.OVQAT_RATE_LIMIT.limit !== 'function') {
      return jsonResponse({ error: { message: 'Rate limiting is not configured' } }, 503);
    }
    try {
      const rateLimit = await env.OVQAT_RATE_LIMIT.limit({ key: clientIp });
      if (!rateLimit || rateLimit.success !== true) {
        return jsonResponse(
          { error: { message: 'Too many requests; please try again later' } },
          429,
          { 'Retry-After': '60' },
        );
      }
    } catch {
      return jsonResponse({ error: { message: 'Rate limiting is unavailable' } }, 503);
    }

    if (!env.GEMINI_API_KEY) {
      return jsonResponse({ error: { message: 'Server is not configured' } }, 503);
    }

    const declaredLength = request.headers.get('Content-Length');
    if (declaredLength !== null) {
      const length = Number(declaredLength);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY_BYTES) {
        return jsonResponse({ error: { message: 'Request body is too large' } }, 413);
      }
    }

    let body;
    try {
      const rawBody = await readBoundedBody(request);
      body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return jsonResponse({ error: { message: 'Request body is too large' } }, 413);
      }
      return jsonResponse({ error: { message: 'Invalid JSON body' } }, 400);
    }

    const validationError = validatePayload(body);
    if (validationError) {
      return jsonResponse({ error: { message: validationError } }, 400);
    }

    for (const model of MODELS) {
      try {
        const action = stream ? 'streamGenerateContent?alt=sse' : 'generateContent';
        const upstreamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${action}`;
        const upstream = await fetch(upstreamUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': env.GEMINI_API_KEY,
          },
          body: JSON.stringify(body),
        });

        if (upstream.ok) {
          if (stream) {
            return new Response(upstream.body, {
              status: 200,
              headers: {
                ...corsHeaders,
                'Content-Type': 'text/event-stream; charset=utf-8',
                'Cache-Control': 'no-cache, no-transform',
                'X-Accel-Buffering': 'no',
              },
            });
          }
          const text = await upstream.text();
          return new Response(text, {
            status: 200,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }

        const errorText = await upstream.text();
        if (shouldRetry(upstream.status, errorText)) continue;
        return upstreamFailure(upstream.status);
      } catch {
        // Do not expose upstream exception text, which may contain request or secret data.
      }
    }

    return jsonResponse(
      { error: { message: 'Gemini service is temporarily unavailable' } },
      503,
    );
  },
};
