// Зводить різні написання марки й моделі до одного ключа.
// Працює однаково для оголошень під час завантаження і для аргументів моделі під час пошуку.

const BRANDS = {
  bmw: { label: 'BMW', aliases: ['бмв'] },
  audi: { label: 'Audi', aliases: ['ауді', 'ауди'] },
  toyota: { label: 'Toyota', aliases: ['тойота'] },
  skoda: { label: 'Skoda', aliases: ['шкода'] },
  volkswagen: { label: 'Volkswagen', aliases: ['vw', 'фольксваген'] },
  'mercedes-benz': { label: 'Mercedes-Benz', aliases: ['mercedes', 'mercedes benz', 'мерседес', 'мерседес-бенц'] },
  honda: { label: 'Honda', aliases: ['хонда'] },
  mazda: { label: 'Mazda', aliases: ['мазда'] },
  hyundai: { label: 'Hyundai', aliases: ['хюндай', 'хендай', 'хундай', 'гюндай'] },
  kia: { label: 'Kia', aliases: ['кіа', 'киа'] },
  renault: { label: 'Renault', aliases: ['рено'] },
  nissan: { label: 'Nissan', aliases: ['ніссан', 'нісан', 'ниссан'] },
  tesla: { label: 'Tesla', aliases: ['тесла'] },
  ford: { label: 'Ford', aliases: ['форд'] },
  subaru: { label: 'Subaru', aliases: ['субару'] },
};

const MODELS = {
  октавія: 'octavia', октавия: 'octavia', суперб: 'superb', камрі: 'camry', камри: 'camry',
  королла: 'corolla', корола: 'corolla', 'рав 4': 'rav4', рав4: 'rav4', пассат: 'passat', пасат: 'passat',
  гольф: 'golf', тігуан: 'tiguan', тигуан: 'tiguan', туссан: 'tucson', туксон: 'tucson',
  спортейдж: 'sportage', спортаж: 'sportage', меган: 'megane', ліф: 'leaf', лиф: 'leaf',
  фокус: 'focus', форестер: 'forester', 'модель 3': 'model 3',
};

// Кириличні літери, які виглядають як латинські: «Х5» і «X5» для людини однакові.
const LOOKALIKES = { а: 'a', в: 'b', е: 'e', і: 'i', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x' };

const stripDiacritics = (s) =>
  s.normalize('NFD').replace(/([a-z])[\u0300-\u036f]+/gi, '$1').normalize('NFC');

const clean = (s) => stripDiacritics(String(s)).toLowerCase().trim().replace(/\s+/g, ' ');

const brandByAlias = new Map(
  Object.entries(BRANDS).flatMap(([key, { aliases }]) => [[key, key], ...aliases.map((a) => [a, key])]),
);

export function brandKey(input) {
  const value = clean(input);
  return brandByAlias.get(value) ?? value;
}

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export const isKnownBrand = (key) => Object.hasOwn(BRANDS, key);
export const brandLabel = (key) => BRANDS[key]?.label ?? capitalize(key);

// Назва моделі для стану фільтрів: «CR-V» → «cr-v», «Х5» → «x5».
export function modelName(input) {
  const value = clean(input)
    .replace(/[()]/g, ' ')
    .replace(/[-\s]*(class|klasse|клас|класс)$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (MODELS[value]) return MODELS[value];
  // Літери замінюємо лише в коротких кодах моделі (Х5, А6, С 200), а не у звичайних словах.
  return value
    .split(/([\s-])/)
    .map((token) => (/\d/.test(token) || token.length <= 2 ? [...token].map((c) => LOOKALIKES[c] ?? c).join('') : token))
    .join('');
}

// Ключ для порівняння: дефіс і пробіл рівнозначні.
export const modelKey = (input) => modelName(input).replace(/[-\s]+/g, ' ').trim();

// Назва для показу: «x5» → «X5», «cr-v» → «CR-V», «a6 allroad» → «A6 Allroad».
export const displayModel = (name) =>
  name
    .split(/([\s-])/)
    .map((token) => (/\d/.test(token) || token.length <= 2 ? token.toUpperCase() : capitalize(token)))
    .join('');

// Власне написання продавця лишаємо, якщо воно латиницею і не суцільно малими літерами.
export const modelLabel = (raw) =>
  /[а-яіїєґ]/i.test(raw) || raw === raw.toLowerCase() ? displayModel(modelName(raw)) : raw;

export function normalizePhone(input) {
  const raw = String(input ?? '').trim();
  if (!/^\+?[\d\s().-]+$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, '');
  if (/^0\d{9}$/.test(digits)) return `+38${digits}`;
  if (/^380\d{9}$/.test(digits)) return `+${digits}`;
  if (raw.startsWith('+') && !digits.startsWith('380') && /^[1-9]\d{9,14}$/.test(digits)) return `+${digits}`;
  return null;
}
