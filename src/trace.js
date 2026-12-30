const int32 = (n) => (Number.isInteger(n) && Math.abs(n) < 2 ** 31 ? n : null);
const json = (value) => (value === undefined ? null : JSON.stringify(value));

// Кожен крок пишемо одразу й окремо від транзакції ходу: якщо хід впаде, трейс покаже де.
// messageId — id майбутньої відповіді асистента: за ним знаходимо всі кроки, які до неї привели.
export function createTrace(pool, conversationId, messageId) {
  const save = async ({ type, name, input, output, usage, durationMs, error }) => {
    try {
      await pool.query(
        `INSERT INTO trace_steps
           (conversation_id, message_id, type, name, input, output, prompt_tokens, completion_tokens, duration_ms, error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          conversationId, messageId, type, name, json(input), json(output),
          int32(usage?.prompt_tokens), int32(usage?.completion_tokens), durationMs ?? 0, error ?? null,
        ],
      );
    } catch (err) {
      console.error('trace:', err.message); // трейс не повинен ламати відповідь користувачу
    }
  };

  return {
    llm: ({ model, ...step }) => save({ type: 'llm', name: model, ...step }),
    tool: ({ name, args, result, durationMs, error }) =>
      save({ type: 'tool', name, input: args, output: result, durationMs, error: error ?? (result?.error && `${result.error.code}: ${result.error.message}`) }),
    // Втручання коду: відповідь моделі не пройшла перевірку або вичерпано ліміт.
    guard: (name, output) => save({ type: 'guard', name, output, error: name }),
  };
}

export async function readTrace(pool, conversationId) {
  const { rows } = await pool.query('SELECT * FROM trace_steps WHERE conversation_id = $1 ORDER BY id', [conversationId]);
  return rows.map((r) => ({
    id: r.id,
    message_id: r.message_id,
    type: r.type,
    ...(r.type === 'llm' ? { model: r.name } : { name: r.name }),
    input: r.input,
    output: r.output,
    tokens: r.type === 'llm' ? { prompt: r.prompt_tokens, completion: r.completion_tokens } : null,
    duration_ms: r.duration_ms,
    error: r.error,
    created_at: r.created_at,
  }));
}
