import { mkdir, writeFile } from 'node:fs/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { dialogs } from './dialogs.js';

// npm run eval -- --label before --only "Porsche|Деталі" --repeat 3 --concurrency 4
const { values: options } = parseArgs({
  options: {
    label: { type: 'string', default: 'latest' },
    only: { type: 'string', default: '' },
    repeat: { type: 'string', default: '1' }, // модель відповідає щоразу інакше: один прогін ще нічого не доводить
    concurrency: { type: 'string', default: '4' },
    url: { type: 'string', default: process.env.EVAL_URL || `http://localhost:${process.env.PORT || 3000}` },
  },
});

async function api(method, path, body) {
  const res = await fetch(options.url + path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

function parseInput(input) {
  try {
    return JSON.parse(input);
  } catch {
    return {};
  }
}

// Повертає список розбіжностей. Порожній список означає, що все гаразд.
function check(expect, { res, steps, requests, shown }) {
  if (res.status !== 200) return [`статус ${res.status}: ${JSON.stringify(res.body)}`];
  const problems = [];
  const same = (name, actual, expected) =>
    isDeepStrictEqual(actual, expected) || problems.push(`${name}: очікували ${JSON.stringify(expected)}, отримали ${JSON.stringify(actual)}`);

  const calls = steps.filter((s) => s.type === 'tool').map((s) => ({ name: s.name, args: parseInput(s.input) }));
  const names = calls.map((c) => c.name);
  for (const tool of expect.tools ?? []) if (!names.includes(tool)) problems.push(`не викликано ${tool}, викликано: ${names.join(', ') || 'нічого'}`);
  for (const tool of expect.noTools ?? []) if (names.includes(tool)) problems.push(`зайвий виклик ${tool}`);
  for (const [tool, args] of Object.entries(expect.args ?? {})) {
    const matches = calls.some((c) => c.name === tool && Object.entries(args).every(([key, value]) => isDeepStrictEqual(c.args[key], value)));
    if (!matches) problems.push(`${tool} не викликано з ${JSON.stringify(args)}: ${JSON.stringify(calls)}`);
  }

  if (expect.filters) same('filters', res.body.filters, expect.filters);
  const cars = res.body.cars.map((car) => car.id);
  if (expect.cars) same('cars', cars, typeof expect.cars === 'function' ? expect.cars(shown) : expect.cars);
  if (expect.carsAnyOrder) same('cars', cars.toSorted((a, b) => a - b), expect.carsAnyOrder);
  if (expect.requests !== undefined) same('кількість заявок', requests.length, expect.requests);
  const { text } = res.body.message;
  if (expect.text && !expect.text.test(text)) problems.push(`у тексті немає ${expect.text}: ${text}`);
  if (expect.notText?.test(text)) problems.push(`у тексті є ${expect.notText}: ${text}`);
  return problems;
}

async function runDialog({ name, turns }) {
  const { body: { id } } = await api('POST', '/conversations');
  const result = { name, passed: true, seconds: 0, llm_calls: 0, tokens: { prompt: 0, completion: 0 }, models: [], turns: [] };
  const shown = [];
  let seenSteps = 0;

  for (const { say, expect } of turns) {
    const startedAt = Date.now();
    const res = await api('POST', `/conversations/${id}/messages`, { text: say });
    const seconds = (Date.now() - startedAt) / 1000;
    const { steps: all } = (await api('GET', `/conversations/${id}/trace`)).body;
    const steps = all.slice(seenSteps);
    seenSteps = all.length;
    const { items } = (await api('GET', `/viewing-requests?conversation_id=${id}`)).body;

    const problems = check(expect, { res, steps, requests: items, shown });
    shown.push((res.body.cars ?? []).map((car) => car.id));
    for (const step of steps.filter((s) => s.type === 'llm')) {
      result.llm_calls += 1;
      result.tokens.prompt += step.tokens.prompt ?? 0;
      result.tokens.completion += step.tokens.completion ?? 0;
      if (!result.models.includes(step.model)) result.models.push(step.model);
    }
    result.seconds += seconds;
    result.passed &&= problems.length === 0;
    result.turns.push({
      user: say,
      assistant: res.body.message?.text ?? res.body.error,
      seconds: Number(seconds.toFixed(1)),
      steps: steps.map((s) => (s.type === 'tool' ? `${s.name}(${s.input})` : s.type === 'guard' ? `[${s.name}]` : 'llm') + (s.error && s.type !== 'guard' ? ` ! ${s.error}` : '')),
      problems,
    });
  }
  result.seconds = Number(result.seconds.toFixed(1));
  return result;
}

const selected = dialogs.filter((d) => new RegExp(options.only, 'i').test(d.name));
const queue = Array.from({ length: Number(options.repeat) }, () => selected).flat().map((dialog, i) => ({ dialog, i }));
const results = [];
const startedAt = Date.now();
await Promise.all(
  Array.from({ length: Number(options.concurrency) }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) results[job.i] = await runDialog(job.dialog);
  }),
);

for (const r of results) {
  console.log(`${r.passed ? '✓' : '✗'} ${r.name}  ${r.seconds} с, викликів моделі ${r.llm_calls}, токенів ${r.tokens.prompt} + ${r.tokens.completion}`);
  for (const turn of r.turns) for (const problem of turn.problems) console.log(`    «${turn.user}»: ${problem}`);
}
const sum = (pick) => results.reduce((total, r) => total + pick(r), 0);
const summary = {
  label: options.label,
  date: new Date().toISOString(),
  models: [...new Set(results.flatMap((r) => r.models))],
  passed: results.filter((r) => r.passed).length,
  dialogs: results.length,
  messages: sum((r) => r.turns.length),
  llm_calls: sum((r) => r.llm_calls),
  tokens: { prompt: sum((r) => r.tokens.prompt), completion: sum((r) => r.tokens.completion) },
  wall_seconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
  concurrency: Number(options.concurrency),
};
console.log(`\nПройшло ${summary.passed} із ${summary.dialogs}. Модель: ${summary.models.join(', ')}. Час: ${summary.wall_seconds} с.`);
console.log(`Викликів моделі: ${summary.llm_calls}, токенів: ${summary.tokens.prompt} вхідних + ${summary.tokens.completion} вихідних.`);

const file = new URL(`results/${options.label}.json`, import.meta.url);
await mkdir(new URL('.', file), { recursive: true });
await writeFile(file, `${JSON.stringify({ summary, results }, null, 2)}\n`);
process.exitCode = summary.passed === summary.dialogs ? 0 : 1;
