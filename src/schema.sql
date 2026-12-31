CREATE TABLE IF NOT EXISTS cars (
  id                 integer PRIMARY KEY,
  brand              text NOT NULL,          -- як показуємо: BMW, Volkswagen
  model              text NOT NULL,          -- як показуємо: X5 (F15), A6 Allroad
  brand_key          text NOT NULL,          -- як шукаємо: bmw, volkswagen
  model_key          text NOT NULL,          -- як шукаємо: x5 f15, a6 allroad
  year               integer NOT NULL,
  price_usd          integer NOT NULL,
  mileage_km         integer,                -- NULL: продавець не вказав
  mileage_claimed_km integer,                -- пробіг з опису, якщо він суперечить полю
  fuel               text NOT NULL,
  transmission       text,
  engine_l           numeric(3,1),           -- NULL: електромобіль або не вказано
  city               text,
  status             text NOT NULL,
  description        text NOT NULL           -- опис, придатний для моделі
);
CREATE INDEX IF NOT EXISTS cars_search_idx ON cars (brand_key, price_usd) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS conversations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  filters     jsonb NOT NULL DEFAULT '{}',
  pending     jsonb,                         -- заявка, що чекає підтвердження: {car_id, phone, turn_id}; turn_id — де про неї спитали
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Один рядок = одне успішно оброблене повідомлення користувача.
CREATE TABLE IF NOT EXISTS turns (
  id              bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_text       text NOT NULL,
  idempotency_key text,
  response        jsonb NOT NULL,
  last_search     jsonb,                     -- видача з цієї відповіді: {ids, filters, sort, page}; NULL — її не було
  discussed       integer[],                 -- id авто, про які ця відповідь: далі на них вкажуть «він» і «вони»; NULL — не про авто
  delivered       boolean NOT NULL DEFAULT true, -- false: клієнт розірвав з'єднання до відповіді, тож такий самий текст — повтор
  seen            boolean NOT NULL DEFAULT true, -- чи бачив користувач відповідь: одразу або коли перечитав діалог
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS turns_conversation_idx ON turns (conversation_id, id);

CREATE TABLE IF NOT EXISTS messages (
  seq             bigserial PRIMARY KEY,
  id              uuid NOT NULL UNIQUE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  text            text NOT NULL,             -- що бачить користувач
  context_text    text NOT NULL,             -- що бачить модель в історії (без списку авто)
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages (conversation_id, seq);

CREATE TABLE IF NOT EXISTS trace_steps (
  id                bigserial PRIMARY KEY,
  conversation_id   uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id        uuid NOT NULL,           -- id відповіді асистента, до якої привів крок
  type              text NOT NULL CHECK (type IN ('llm', 'tool', 'guard')),
  name              text NOT NULL,           -- модель, інструмент або перевірка коду
  input             jsonb,
  output            jsonb,
  prompt_tokens     integer,
  completion_tokens integer,
  duration_ms       integer NOT NULL,
  error             text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trace_conversation_idx ON trace_steps (conversation_id, id);

CREATE TABLE IF NOT EXISTS viewing_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  car_id          integer NOT NULL REFERENCES cars(id),
  phone           text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, car_id, phone)    -- остання лінія захисту від дублів
);
