import { setTimeout as sleep } from 'node:timers/promises';
import { ApiError } from './errors.js';
import { cleanString, parseJson } from './json.js';

// Модель відповіла, але відповідь непридатна. Це не збій провайдера: агент обробляє її сам.
export class MalformedResponse extends Error {
  constructor(message, { raw = '', usage = null } = {}) {
    super(message);
    this.output = cleanString(raw.slice(0, 2000)); // щоб у трейсі було видно, що саме прийшло
    this.usage = usage;
  }
}

const MAX_RETRY_DELAY_MS = 10_000;

const providerError = (httpStatus, raw, retryAfterMs) =>
  Object.assign(new Error(`HTTP ${httpStatus}: ${cleanString(raw.slice(0, 300))}`), { httpStatus, retryAfterMs });

// Клієнт OpenAI-сумісного API на fetch. SDK не взяли свідомо: він має власні повтори й
// таймаути, а нам треба, щоб кожна спроба була видна в трейсі й укладалася в спільний ліміт.
export function createLlm({ baseUrl, apiKey, model, temperature, timeoutMs, maxAttempts, retryBaseMs }) {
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
      if (res.status === 400 && raw.includes('tool_use_failed')) throw new MalformedResponse('tool_use_failed', { raw });
      const seconds = res.headers.get('retry-after');
      throw providerError(res.status, raw, seconds && Number(seconds) >= 0 ? Number(seconds) * 1000 : undefined);
    }
    let data;
    try {
      data = parseJson(raw);
    } catch {
      throw new MalformedResponse('відповідь не JSON', { raw });
    }
    // OpenRouter повідомляє про збій провайдера і зі статусом 200: {"error": {"code": 429, …}}.
    const choice = data?.choices?.[0];
    const failure = data?.error ?? choice?.error;
    if (failure) throw providerError(failure.code >= 400 && failure.code < 600 ? Number(failure.code) : 502, raw);

    const message = choice?.message;
    if (!message || typeof message !== 'object') throw new MalformedResponse('немає choices[0].message', { raw, usage: data?.usage });
    return { message, usage: data.usage ?? null };
  }

  let withTemperature = temperature !== undefined;

  return {
    model,
    // onAttempt отримує результат кожної спроби, зокрема невдалої.
    async chat({ messages, tools, toolChoice = 'auto', deadline, onAttempt = async () => {} }) {
      if (!apiKey || !model) {
        throw new ApiError(503, 'llm_not_configured', 'Не задано LLM_API_KEY або LLM_MODEL');
      }
      // Решту параметрів підтримують не всі сумісні моделі.
      const body = { model, messages, tools, tool_choice: toolChoice, ...(withTemperature && { temperature }) };

      for (let n = 1; ; n += 1) {
        const startedAt = Date.now();
        if (startedAt >= deadline) throw toApiError({ name: 'TimeoutError' });
        try {
          const { message, usage } = await attempt(body, deadline - startedAt);
          await onAttempt({ output: message, usage, durationMs: Date.now() - startedAt });
          return { message };
        } catch (err) {
          await onAttempt({ output: err.output, usage: err.usage, error: describe(err), durationMs: Date.now() - startedAt });
          if (err instanceof MalformedResponse) throw err;
          // gpt-5 та деякі інші моделі відхиляють temperature. Повторюємо без неї і більше її не надсилаємо.
          if (err.httpStatus === 400 && body.temperature !== undefined && err.message.includes('temperature')) {
            withTemperature = false;
            delete body.temperature;
            continue;
          }

          const retryable = !err.httpStatus || err.httpStatus === 408 || err.httpStatus === 429 || err.httpStatus >= 500;
          const backoff = retryBaseMs * 2 ** (n - 1) * (0.5 + Math.random());
          const delay = err.retryAfterMs ?? backoff;
          if (!retryable || n >= maxAttempts || delay > MAX_RETRY_DELAY_MS || Date.now() + delay >= deadline) {
            throw toApiError(err);
          }
          // За температури 0 модель інколи повторює одну фразу, доки не вийде час, і на такому самому запиті може застрягти знову.
          if (err.name === 'TimeoutError') delete body.temperature;
          await sleep(delay);
        }
      }
    },
  };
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
