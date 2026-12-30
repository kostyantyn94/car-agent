const tokens = (n) => (Number.isInteger(n) ? n : null);

// Кожен крок пишемо одразу й окремо від транзакції ходу: якщо хід впаде, трейс покаже де.
export function createTrace(pool, conversationId, requestId) {
  const save = async (step) => {
    try {
      await pool.query(
        `INSERT INTO trace_steps
           (conversation_id, request_id, type, name, input, output, prompt_tokens, completion_tokens, duration_ms, error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          conversationId, requestId, step.type, step.name,
          step.input === undefined ? null : JSON.stringify(step.input),
          step.output === undefined ? null : JSON.stringify(step.output),
          tokens(step.usage?.prompt_tokens), tokens(step.usage?.completion_tokens),
          step.durationMs ?? 0, step.error ?? null,
        ],
      );
    } catch (err) {
      console.error('trace:', err.message); // трейс не повинен ламати відповідь користувачу
    }
  };

  return {
    llm: ({ model, messages, toolChoice, message, usage, durationMs, error }) =>
      save({ type: 'llm', name: model, input: { messages, tool_choice: toolChoice }, output: message, usage, durationMs, error }),
    tool: ({ name, args, result, durationMs }) =>
      save({ type: 'tool', name, input: args, output: result, durationMs, error: result.error && `${result.error.code}: ${result.error.message}` }),
    // Втручання коду: відповідь моделі не пройшла перевірку або вичерпано ліміт кроків.
    guard: (name, output) => save({ type: 'guard', name, output, error: name }),
  };
}

export async function readTrace(pool, conversationId) {
  const { rows } = await pool.query('SELECT * FROM trace_steps WHERE conversation_id = $1 ORDER BY id', [conversationId]);
  return rows.map((r) => ({
    id: r.id,
    request_id: r.request_id,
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
