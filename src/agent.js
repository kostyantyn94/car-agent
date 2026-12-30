import { randomUUID } from 'node:crypto';
import { composeAnswer, unknownAmounts } from './answer.js';
import { MalformedResponse } from './llm.js';
import { buildMessages, describeState } from './prompt.js';
import { runTool, toolDefinitions } from './tools.js';

const MAX_TOOL_CALLS_PER_STEP = 5;
const MAX_BAD_ANSWERS = 2;

const FALLBACK = 'Не вдалося сформувати відповідь. Спробуйте, будь ласка, сформулювати запит інакше.';

// Один хід агента: від повідомлення користувача до відповіді. Модель вирішує, що викликати.
// Код виконує виклики, рахує кроки, перевіряє фінальний текст і додає до нього факти.
export async function runAgent({ llm, cars, trace, turn, history, userText, maxSteps, deadline }) {
  const messages = buildMessages(describeState(turn), history, userText);
  const toolResults = [];
  let badAnswers = 0;
  let fallback = FALLBACK;

  const callTool = async (name, args) => {
    const startedAt = Date.now();
    const result = await runTool(name, args, turn, cars);
    await trace.tool({ name, args, result, durationMs: Date.now() - startedAt });
    toolResults.push(JSON.stringify(result));
    return result;
  };

  for (let step = 1; step <= maxSteps && badAnswers < MAX_BAD_ANSWERS; step += 1) {
    const isLastStep = step === maxSteps;
    const reply = await askModel({
      llm, trace, messages, deadline,
      toolChoice: isLastStep ? 'none' : 'auto', // на останньому кроці потрібна відповідь, а не новий виклик
    });

    if (reply.calls.length && !isLastStep) {
      messages.push(reply.message);
      for (const call of reply.calls) {
        const result = await callTool(call.name, call.args);
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
      }
      // Усе про заявку каже код, тому ще один виклик моделі не потрібен.
      if (turn.booking) return composeAnswer(turn);
      continue;
    }

    // Користувач погодився, а модель не викликала інструмент. Згоду перевірив код, тож він і завершує справу.
    if (turn.confirmed) {
      await trace.guard('confirmed_but_not_called', { text: reply.text });
      await callTool('create_viewing_request', JSON.stringify({ phone: turn.pending.phone }));
      return composeAnswer(turn);
    }

    const problem = findProblem(reply.text, { turn, userText, toolResults });
    if (!problem) return composeAnswer(turn, reply.text);

    await trace.guard(problem.code, { text: reply.text, message: problem.message });
    badAnswers += 1;
    fallback = problem.fallback;
    if (reply.text) {
      messages.push({ role: 'assistant', content: reply.text }, { role: 'user', content: `[Перевірка системи] ${problem.message}` });
    }
  }

  // Модель не впоралася. Віддаємо те, що вже зібрали інструменти, або чесне пояснення.
  await trace.guard('gave_up', { badAnswers, maxSteps });
  return composeAnswer(turn, turn.view ? '' : fallback);
}

async function askModel({ llm, trace, messages, deadline, toolChoice }) {
  try {
    const { message } = await llm.chat({
      messages,
      tools: toolDefinitions,
      toolChoice,
      deadline,
      onAttempt: (attempt) => trace.llm({ model: llm.model, messages, toolChoice, ...attempt }),
    });
    const calls = readCalls(message.tool_calls);
    return {
      calls,
      text: readText(message.content),
      message: { ...message, role: 'assistant', content: message.content ?? null, tool_calls: calls.map((c) => c.echo) },
    };
  } catch (err) {
    if (err instanceof MalformedResponse) return { calls: [], text: '' };
    throw err; // провайдер недоступний: це має побачити клієнт
  }
}

function readText(content) {
  const text = Array.isArray(content) ? content.map((part) => part?.text ?? '').join('') : content;
  return typeof text === 'string' ? text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim() : '';
}

// Повертаємо провайдеру його ж виклики, але без зламаного JSON: деякі сервіси відповідають на нього 400.
function readCalls(raw) {
  const calls = Array.isArray(raw) ? raw.filter((c) => c && typeof c === 'object') : [];
  return calls.slice(0, MAX_TOOL_CALLS_PER_STEP).map((c) => {
    const name = String(c.function?.name || 'unknown');
    const args = typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {});
    const id = String(c.id || randomUUID());
    return { id, name, args, echo: { ...c, id, type: 'function', function: { name, arguments: isJson(args) ? args : '{}' } } };
  });
}

function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const TOOL_CALL_AS_TEXT = /<\/?tool_call>|<function=|"name"\s*:\s*"(search_cars|get_car|get_model_summary|create_viewing_request)"/;
const SEARCH_CLAIM = /знайдено|знайшов|знайшла|знайшлося|знайшлось/i;
const PHONE = /(\+\s?\d|(?<!\d)0)([\s()-]?\d){8,}/;
const BOOKING_CLAIM = /заявк\S*([^.!?\n]{0,40})(створен|оформлен|прийнят)|створи(в|ла) заявк|записа(в|ла|но) вас|вас записан/i;

// «Заявку створено», «Підтвердіть: BMW X5, телефон +380…». Але не «заявку ще не створено».
function talksAboutBooking(text) {
  const claim = BOOKING_CLAIM.exec(text);
  return PHONE.test(text) || (claim !== null && !/\s(не|буде)\s/.test(claim[1] ?? ''));
}

// Перевірка фінального тексту. Повертає, що не так, підказку для моделі й текст на випадок, якщо вона не виправиться.
function findProblem(text, { turn, userText, toolResults }) {
  if (!text || TOOL_CALL_AS_TEXT.test(text)) {
    return { code: 'unusable_answer', message: 'Відповідь порожня або містить виклик інструмента текстом. Дай звичайну відповідь.', fallback: FALLBACK };
  }
  // Про заявку говорить лише код. Модель, яка сама просить підтвердити чи звітує про створення, вводить в оману.
  if (talksAboutBooking(text) && !turn.requests.length) {
    return {
      code: 'booking_without_tool',
      message: 'Заявку не створено. Якщо відомі авто й телефон, виклич create_viewing_request. Якщо ні, попроси те, чого бракує.',
      fallback: 'Заявку ще не створено. Напишіть, яке авто з видачі вас цікавить, і ваш номер телефону.',
    };
  }
  // Числа модель бере зі слів користувача, його фільтрів та інструментів цього ходу.
  // Минулі відповіді не рахуються: по пам'яті модель плутає дані.
  const unknown = unknownAmounts(text, [userText, JSON.stringify(turn.filters), ...toolResults], turn.view?.cars);
  const searchClaim = toolResults.length ? null : text.match(SEARCH_CLAIM)?.[0]; // «не знайдено», хоча пошуку не було
  if (unknown.length || searchClaim) {
    return {
      code: 'unverified_facts',
      message: `Цього немає в результатах інструментів: ${[...unknown, searchClaim].filter(Boolean).join(', ')}. Спершу виклич search_cars або get_car, а потім відповідай.`,
      fallback: 'Не можу підтвердити це даними оголошень. Уточніть, яке авто вас цікавить, і я перевірю.',
    };
  }
  return null;
}
