import { setTimeout as sleep } from 'node:timers/promises';
import { ApiError } from './errors.js';
import { parseJson } from './json.js';

// Модель відповіла, але відповідь непридатна. Це не збій провайдера: агент обробляє її сам.
export class MalformedResponse extends Error {}

const MAX_RETRY_DELAY_MS = 10_000;

// Клієнт OpenAI-сумісного API на fetch. SDK не взяли свідомо: він має власні повтори й
// таймаути, а нам треба, щоб кожна спроба була видна в трейсі й укладалася в спільний ліміт.
export function createLlm({ baseUrl, apiKey, model, timeoutMs, maxAttempts, retryBaseMs }) {
  async function attempt(body, timeLeft) {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      // Сигнал діє і під час читання тіла, а не лише до заголовків.
      signal: AbortSignal.timeout(Math.min(timeoutMs, timeLeft)),
    });
    const raw = await res.text();
    if (!res.ok) {
      // Так Groq повідомляє, що модель зіпсувала виклик інструмента: винна модель, а не сервіс.
      if (res.status === 400 && raw.includes('tool_use_failed')) throw new MalformedResponse('tool_use_failed');
      throw Object.assign(new Error(`HTTP ${res.status}: ${raw.slice(0, 300)}`), {
        httpStatus: res.status,
        retryAfterMs: parseRetryAfter(res.headers.get('retry-after')),
      });
    }
    let data;
    try {
      data = parseJson(raw);
    } catch {
      throw new MalformedResponse(`не JSON: ${raw.slice(0, 200)}`);
    }
    const message = data?.choices?.[0]?.message;
    if (!message || typeof message !== 'object') throw new MalformedResponse('немає choices[0].message');
    return { message, usage: data.usage ?? null };
  }

  return {
    model,
    // onAttempt отримує результат кожної спроби, зокрема невдалої.
    async chat({ messages, tools, toolChoice = 'auto', deadline, onAttempt = async () => {} }) {
      if (!apiKey || !model) {
        throw new ApiError(503, 'llm_not_configured', 'Не задано LLM_API_KEY або LLM_MODEL');
      }
      // Лише обов'язкові параметри: temperature чи max_tokens підтримують не всі сумісні моделі.
      const body = { model, messages, tools, tool_choice: toolChoice };

      for (let n = 1; ; n += 1) {
        const startedAt = Date.now();
        if (startedAt >= deadline) throw toApiError({ name: 'TimeoutError' });
        try {
          const result = await attempt(body, deadline - startedAt);
          await onAttempt({ ...result, durationMs: Date.now() - startedAt });
          return result;
        } catch (err) {
          await onAttempt({ error: describe(err), durationMs: Date.now() - startedAt });
          if (err instanceof MalformedResponse) throw err;

          const retryable = !err.httpStatus || err.httpStatus === 408 || err.httpStatus === 429 || err.httpStatus >= 500;
          const backoff = retryBaseMs * 2 ** (n - 1) * (0.5 + Math.random());
          const delay = err.retryAfterMs ?? backoff;
          if (!retryable || n >= maxAttempts || delay > MAX_RETRY_DELAY_MS || Date.now() + delay >= deadline) {
            throw toApiError(err);
          }
          await sleep(delay);
        }
      }
    },
  };
}

function parseRetryAfter(value) {
  if (!value) return undefined;
  const ms = /^\d+(\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

const describe = (err) => (err.name === 'TimeoutError' ? 'timeout' : (err.cause?.code ?? err.message));

function toApiError(err) {
  if (err.name === 'TimeoutError') return new ApiError(504, 'llm_timeout', 'Модель не відповіла вчасно. Спробуйте ще раз.');
  if (err.httpStatus === 429) {
    const retryAfter = Math.ceil((err.retryAfterMs ?? 10_000) / 1000);
    return new ApiError(503, 'llm_rate_limited', 'Провайдер моделі обмежив кількість запитів. Спробуйте пізніше.', { retryAfter });
  }
  if (err.httpStatus && err.httpStatus < 500 && err.httpStatus !== 408) {
    return new ApiError(502, 'llm_request_rejected', `Провайдер моделі відхилив запит (HTTP ${err.httpStatus}).`);
  }
  return new ApiError(503, 'llm_unavailable', 'Провайдер моделі недоступний. Спробуйте пізніше.', { retryAfter: 10 });
}
