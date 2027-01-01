import { randomUUID } from 'node:crypto';
import { composeAnswer } from './answer.js';
import { findProblem } from './checks.js';
import { keepsWaiting } from './confirmation.js';
import { carsByPrice } from './filters.js';
import { MalformedResponse } from './llm.js';
import { buildMessages, describeState } from './prompt.js';
import { runTool, toolDefinitions } from './tools.js';

const MAX_TOOL_CALLS_PER_STEP = 5;
const MAX_BAD_ANSWERS = 2;
const MAX_ANSWER_CHARS = 4000;

// Один хід агента: від повідомлення користувача до відповіді. Модель вирішує, що викликати.
// Код виконує виклики, рахує кроки, перевіряє фінальний текст і додає до нього факти.
export async function runAgent({ llm, cars, trace, turn, history, maxSteps, deadline }) {
  const messages = buildMessages(describeState(turn), history, turn.userText);
  const toolCalls = [];
  let badAnswers = 0;
  let problem;

  const callTool = async (name, args) => {
    const startedAt = Date.now();
    const save = (outcome) => trace.tool({ name, args, durationMs: Date.now() - startedAt, ...outcome });
    try {
      const result = await runTool(name, args, turn, cars);
      await save({ result });
      toolCalls.push({ name, result });
      return result;
    } catch (err) {
      await save({ error: err.message }); // збій бази чи помилка в коді: хід впаде, але в трейсі видно, на чому
      throw err;
    }
  };

  // Згоду вже перевірив код, вирішувати моделі нічого. Тому заявка з'явиться, навіть якщо провайдер недоступний.
  if (turn.confirmed) {
    await callTool('create_viewing_request', JSON.stringify({ car_id: turn.pending.car.id, phone: turn.pending.phone }));
    return composeAnswer(turn);
  }

  // «Та, що десь за 15к»: яке це авто, код уже знайшов, тож відкриває його сам. Модель шукала б заново з новою межею ціни.
  for (const { id } of carsByPrice(turn.userText, turn.lastCars)) {
    const call = { id: `price_${id}`, type: 'function', function: { name: 'get_car', arguments: JSON.stringify({ id }) } };
    const result = await callTool(call.function.name, call.function.arguments);
    messages.push({ role: 'assistant', content: null, tool_calls: [call] }, { role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
  }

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

    problem = findProblem(reply.text, { turn, toolCalls, firstTry: badAnswers === 0 });
    if (!problem) return composeAnswer(turn, reply.text);

    await trace.guard(problem.code, { text: reply.text, message: problem.message });
    badAnswers += 1;
    // Порожню відповідь теж показуємо моделі: на незмінений запит вона відповіла б так само. Порожній content приймають не всі сервіси.
    messages.push({ role: 'assistant', content: reply.text || '(порожня відповідь)' }, { role: 'user', content: `[Перевірка системи] ${problem.message}` });
  }

  // Модель не впоралася. Віддаємо те, що вже зібрали інструменти, або чесне пояснення.
  await trace.guard('gave_up', { badAnswers, maxSteps });
  if (turn.list || turn.details.length || turn.summaries.length) return composeAnswer(turn);
  // Про заявку, яка ще чекає, код перепитує сам. Але не після «ні, передумав».
  if (problem?.code === 'booking_without_tool' && turn.pending && keepsWaiting(turn.userText)) turn.booking = { status: 'confirm', car: turn.pending.car, phone: turn.pending.phone };
  return composeAnswer(turn, problem?.fallback);
}

async function askModel({ llm, trace, messages, deadline, toolChoice }) {
  try {
    const { message } = await llm.chat({
      messages,
      tools: toolDefinitions,
      toolChoice,
      deadline,
      onAttempt: (attempt) => trace.llm({ model: llm.model, input: { messages, tools: toolDefinitions, tool_choice: toolChoice }, ...attempt }),
    });
    const all = readCalls(message.tool_calls);
    const calls = all.slice(0, MAX_TOOL_CALLS_PER_STEP);
    if (all.length > calls.length) await trace.guard('too_many_tool_calls', { ignored: all.length - calls.length });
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

const string = (value) => (typeof value === 'string' ? value : '');

function readText(content) {
  const text = Array.isArray(content) ? content.map((part) => string(part?.text)).join('') : string(content);
  return text.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim().slice(0, MAX_ANSWER_CHARS).toWellFormed();
}

// Повертаємо провайдеру його ж виклики, але без зламаного JSON: деякі сервіси відповідають на нього 400.
function readCalls(raw) {
  const calls = Array.isArray(raw) ? raw.filter((c) => c && typeof c === 'object') : [];
  return calls.map((c) => {
    // gpt-oss інколи зліплює ім'я з розміткою: «search_cars<|channel|>json», «functions.search_cars».
    const name = string(c.function?.name).match(/^(?:functions\W)?(\w+)/)?.[1] ?? 'unknown';
    const args = typeof c.function?.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function?.arguments ?? {});
    const id = string(c.id) || randomUUID();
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
