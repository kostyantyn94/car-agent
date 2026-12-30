import { randomUUID } from 'node:crypto';
import { MalformedResponse } from './llm.js';
import { buildMessages } from './prompt.js';
import { bookingText, carList, missingWarnings, withoutModelList } from './render.js';
import { runTool, toolDefinitions } from './tools.js';

const MAX_TOOL_CALLS_PER_STEP = 5;
const MAX_BAD_ANSWERS = 2;

const FALLBACK = 'Не вдалося сформувати відповідь. Спробуйте, будь ласка, сформулювати запит інакше.';
const NOT_BOOKED = 'Заявку поки не створено. Щоб оформити її, напишіть «Підтверджую».';

const CLAIMS_BOOKING = /(заявк\S*\s+(?:\S+\s+){0,3}(створен|оформлен|прийнят)|(створ|оформ)ил[аи]?\s+(?:\S+\s+){0,2}заявк|(вас|тебе)\s+записан)/i;
const NEGATED = /(не|ще не|поки не)\s+(створен|оформлен|прийнят|записан)/i;
// Модель написала виклик інструмента текстом замість того, щоб його зробити.
const PSEUDO_CALL = /<\/?tool_call>|<function=|"?(name|function)"?\s*:\s*"(search_cars|get_car|get_model_summary|create_viewing_request)"/;

const cleanText = (content) => {
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => p?.text ?? '').join('') : '';
  return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
};

// Повертаємо провайдеру його ж виклики, але без зламаного JSON: деякі сервіси відповідають на нього 400.
function normalizeCalls(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c) => c && typeof c === 'object')
    .map((c) => {
      let args = c.function?.arguments ?? '{}';
      if (typeof args !== 'string') args = JSON.stringify(args);
      let echo = args;
      try {
        JSON.parse(args || '{}');
      } catch {
        echo = '{}';
      }
      const name = String(c.function?.name || 'unknown');
      const id = c.id || `call_${randomUUID()}`;
      return { name, args, id, echo: { ...c, id, type: 'function', function: { ...c.function, name, arguments: echo || '{}' } } };
    });
}

// Один хід агента: від повідомлення користувача до відповіді.
// Модель вирішує, що викликати; код виконує, обмежує кількість кроків і формує остаточний текст.
export async function runAgent({ llm, cars, trace, turn, history, userText, maxSteps, deadline }) {
  const messages = buildMessages(turn, history, userText);
  let badAnswers = 0;
  let nudged = false;

  for (let step = 1; step <= maxSteps; step += 1) {
    const isLast = step === maxSteps;
    let message;
    try {
      ({ message } = await llm.chat({
        messages,
        tools: toolDefinitions,
        toolChoice: isLast ? 'none' : 'auto', // на останньому кроці вимагаємо відповідь, а не новий виклик
        deadline,
        onAttempt: (a) => trace.llm({ model: llm.model, messages, ...a }),
      }));
    } catch (err) {
      if (!(err instanceof MalformedResponse)) throw err;
      if (++badAnswers >= MAX_BAD_ANSWERS) return fallback(turn);
      continue;
    }

    const calls = normalizeCalls(message.tool_calls);
    if (calls.length) {
      if (isLast) break;
      messages.push({ ...message, role: 'assistant', content: message.content ?? null, tool_calls: calls.map((c) => c.echo) });
      for (const [i, call] of calls.entries()) {
        const startedAt = Date.now();
        const result =
          i < MAX_TOOL_CALLS_PER_STEP
            ? await runTool(call.name, call.args, turn, { cars })
            : { error: { code: 'too_many_calls', message: `Не більше ${MAX_TOOL_CALLS_PER_STEP} викликів за крок.` } };
        await trace.tool({ name: call.name, args: call.args, result, durationMs: Date.now() - startedAt });
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      }
      // Заявка завершує хід: далі текст складає код, модель для цього не потрібна.
      if (turn.booking) return finish(turn, bookingText[turn.booking.status](turn.booking));
      continue;
    }

    const text = cleanText(message.content);
    if (!text || PSEUDO_CALL.test(text)) {
      await trace.guard('unusable_answer', { text });
      if (++badAnswers >= MAX_BAD_ANSWERS) return fallback(turn);
      continue;
    }

    const falseClaim = CLAIMS_BOOKING.test(text) && !NEGATED.test(text) && turn.requests.length === 0;
    if (turn.confirmed || falseClaim) {
      await trace.guard('booking_not_created', { text });
      if (nudged || isLast) return finish(turn, turn.pending ? NOT_BOOKED : FALLBACK);
      nudged = true;
      messages.push(
        { role: 'assistant', content: text },
        {
          role: 'user',
          content: turn.confirmed
            ? `[Перевірка системи] Заявку ще не створено. Виклич create_viewing_request: car_id=${turn.pending.car_id}, phone=${turn.pending.phone}.`
            : '[Перевірка системи] Заявку не створено. Не стверджуй протилежного: виклич create_viewing_request або попроси дані, яких бракує.',
        },
      );
      continue;
    }
    return finish(turn, text);
  }

  await trace.guard('step_limit', { maxSteps });
  return fallback(turn);
}

const fallback = (turn) => finish(turn, turn.view?.cars.length ? '' : FALLBACK);

function finish(turn, text) {
  const cars = turn.view?.cars ?? [];
  if (turn.view?.type === 'search' && cars.length) {
    const intro = withoutModelList(text) || 'Ось що знайшлося:';
    return { text: `${intro}\n\n${carList(cars)}`, contextText: intro, cars };
  }
  if (turn.view?.type === 'details') {
    const body = text || `Дані з оголошень:\n${carList(cars)}`;
    const full = [body, ...missingWarnings(body, cars)].join('\n\n');
    return { text: full, contextText: full, cars };
  }
  return { text, contextText: text, cars };
}
