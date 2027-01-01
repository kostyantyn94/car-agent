// Зводить різні написання марки й моделі до одного ключа.
// Працює однаково для оголошень під час завантаження і для аргументів моделі під час пошуку.

const BRANDS = {
  bmw: { label: 'BMW', aliases: ['бмв', 'беха', 'бєха', 'бэха', 'бумер'] },
  audi: { label: 'Audi', aliases: ['ауді', 'ауди'] },
  toyota: { label: 'Toyota', aliases: ['тойота'] },
  skoda: { label: 'Skoda', aliases: ['шкода'] },
  volkswagen: { label: 'Volkswagen', aliases: ['vw', 'фольксваген', 'фолькс', 'фольц'] },
  'mercedes-benz': { label: 'Mercedes-Benz', aliases: ['mercedes', 'mercedes benz', 'мерседес', 'мерседес-бенц', 'мерс'] },
  honda: { label: 'Honda', aliases: ['хонда'] },
  mazda: { label: 'Mazda', aliases: ['мазда'] },
  hyundai: { label: 'Hyundai', aliases: ['хюндай', 'хьюндай', 'хендай', 'хундай', 'гюндай'] },
  kia: { label: 'Kia', aliases: ['кіа', 'киа'] },
  renault: { label: 'Renault', aliases: ['рено'] },
  nissan: { label: 'Nissan', aliases: ['ніссан', 'нісан', 'ниссан'] },
  tesla: { label: 'Tesla', aliases: ['тесла'] },
  ford: { label: 'Ford', aliases: ['форд'] },
  subaru: { label: 'Subaru', aliases: ['субару'] },
  // Цих марок у cars.json немає, але про них питають.
  porsche: { label: 'Porsche', aliases: ['порше'] },
  opel: { label: 'Opel', aliases: ['опель'] },
  peugeot: { label: 'Peugeot', aliases: ['пежо'] },
  mitsubishi: { label: 'Mitsubishi', aliases: ['міцубісі', 'мітсубісі', 'митсубиси'] },
  lexus: { label: 'Lexus', aliases: ['лексус'] },
  volvo: { label: 'Volvo', aliases: ['вольво'] },
};

// «Шкоду», «Октавії», «Тойотою», «мерсів»: порівнюємо без закінчення, яке змінюється за відмінками.
const stem = (word) => (/^[а-яіїєґ]{4,}$/.test(word) ? word.replace(/(ою|єю|ей|ом|ем|ів|ов|[аеєиіїйоуыюяь])$/, '') : word);

const MODELS = new Map(Object.entries({
  октавія: 'octavia', октавия: 'octavia', суперб: 'superb', камрі: 'camry', камри: 'camry',
  королла: 'corolla', корола: 'corolla', 'рав 4': 'rav4', 'рав-4': 'rav4', рав4: 'rav4', 'rav 4': 'rav4', 'rav-4': 'rav4', пассат: 'passat', пасат: 'passat',
  гольф: 'golf', тігуан: 'tiguan', тигуан: 'tiguan', туссан: 'tucson', тусан: 'tucson', туксон: 'tucson',
  спортейдж: 'sportage', спортаж: 'sportage', меган: 'megane', ліф: 'leaf', лиф: 'leaf',
  фокус: 'focus', форестер: 'forester', 'модель 3': 'model 3', model3: 'model 3', cx5: 'cx-5', crv: 'cr-v', црв: 'cr-v',
}).map(([alias, model]) => [stem(alias), model]));

// Кириличні літери, які виглядають як латинські: «Х5» і «X5» для людини однакові.
const LOOKALIKES = { а: 'a', в: 'b', е: 'e', і: 'i', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x' };

const stripDiacritics = (s) =>
  s.normalize('NFD').replace(/([a-z])[\u0300-\u036f]+/gi, '$1').normalize('NFC');

const clean = (s) => stripDiacritics(String(s)).toLowerCase().trim().replace(/\s+/g, ' ');

const brandByAlias = new Map(
  Object.entries(BRANDS).flatMap(([key, { aliases }]) => [[key, key], ...aliases.map((a) => [stem(a), key])]),
);

export function brandKey(input) {
  const value = clean(input);
  return brandByAlias.get(stem(value)) ?? value;
}

// Дешеві моделі склеюють марку з моделлю: {brand: "BMW X5"} або {brand: "BMW", model: "BMW X5"}.
export function splitName({ brand, model }) {
  const split = (text, given) => {
    const words = text.trim().split(/\s+/);
    for (const n of [2, 1]) { // «Mercedes Benz» — два слова
      const key = brandKey(words.slice(0, n).join(' '));
      if (isKnownBrand(key) || key === given) return { brand: key, rest: words.slice(n).join(' ') };
    }
    return null;
  };
  const inModel = model && split(model, brand && brandKey(brand));
  if (inModel) return { brand: inModel.brand, model: inModel.rest };
  const inBrand = brand && split(brand);
  return inBrand ? { brand: inBrand.brand, model: model || inBrand.rest } : { brand, model };
}

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export const isKnownBrand = (key) => Object.hasOwn(BRANDS, key);
export const brandLabel = (key) => BRANDS[key]?.label ?? capitalize(key);

// Назва моделі для стану фільтрів: «CR-V» → «cr-v», «Х5» → «x5».
export function modelName(input) {
  const value = clean(input)
    .replace(/[()]/g, ' ')
    .replace(/[-\s]*(class|klasse|клас|класс)$/, '')
    .replace(/(\d{3})\s?(d|i|e|cdi|д)$/, '$1') // «520d», «E 220 CDI»: літера означає двигун, а не модель
    .replace(/^(\p{L})(\d{3})$/u, '$1 $2') // «E220», «С200»: у Mercedes літеру пишуть окремо
    .replace(/\s+/g, ' ')
    .trim();
  // Літери замінюємо лише в коротких кодах моделі (Х5, А6, С 200), а не у звичайних словах.
  const latin = value
    .split(/([\s-])/)
    .map((token) => (/\d/.test(token) || token.length <= 2 ? [...token].map((c) => LOOKALIKES[c] ?? c).join('') : token))
    .join('');
  return MODELS.get(stem(value)) ?? MODELS.get(latin) ?? latin;
}

// Ключ для порівняння: дефіс і пробіл рівнозначні.
export const modelKey = (input) => modelName(input).replace(/[-\s]+/g, ' ').trim();

// Чи названо авто в тексті: за моделлю («х5», «х-5», «х 5», «520d»), а якщо її немає, то за маркою («БМВ»).
export function mentions(text, { brand, model }) {
  const key = modelKey(model ?? '');
  const words = text.split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
  if (key) {
    const names = [...words, ...words.slice(1).map((word, i) => words[i] + word)].map((name) => modelKey(name).replaceAll(' ', ''));
    return names.includes(key.replaceAll(' ', '')) || names.includes(key.split(' ')[0]);
  }
  return Boolean(brand) && words.some((word) => brandKey(word) === brandKey(brand));
}

export const namesBrand = (text) => wordsIn(text).some((word) => isKnownBrand(brandKey(word)));

// Назва для показу: «x5» → «X5», «cr-v» → «CR-V», «a6 allroad» → «A6 Allroad».
export const displayModel = (name) =>
  name
    .split(/([\s-])/)
    .map((token) => (/\d/.test(token) || token.length <= 2 ? token.toUpperCase() : capitalize(token)))
    .join('');

// Власне написання продавця лишаємо, якщо воно латиницею і не суцільно малими літерами.
export const modelLabel = (raw) =>
  /[а-яіїєґ]/i.test(raw) || raw === raw.toLowerCase() ? displayModel(modelName(raw)) : raw;

// Номер авто у видачі: «третій», «у третьому», «третью». Лише однина: «перші два» — це не номер.
const UA = 'ий|ій|им|ім|а|я|у|ю|е|є|ь?ої|ь?ою|ь?ого|ь?ому';
const RU = '[ыои]й|[аь]я|[уь]ю|[оь]е|ым|ь?им|ь?[ое]го|ь?[ое]му|ь?[ое]м|ьей';
const ANY = `(?:${UA}|${RU})`;
const POSITIONS = [`пер[шв]${ANY}`, `друг(?:${UA})|втор${ANY}`, `трет${ANY}`, `четв[её]рт${ANY}`, `п['’ʼ]?ят${ANY}`] // «другой» російською — «інший»
  .map((forms) => new RegExp(`^(?:${forms})$`, 'iu'));

export const wordsIn = (text) => text.match(/[\p{L}\p{N}'’-]+/gu) ?? [];
export const positionOf = (word) => POSITIONS.findIndex((forms) => forms.test(word)) + 1; // 0 — не номер
export const namesPosition = (text) => wordsIn(text).some(positionOf);

// Телефон у тексті. В українському номері рахуємо цифри точно, тому сусіднє число до нього не приклеюється:
// «авто 108 0501234567», «0501234567 2013 року». Якщо в номері є пробіли, то код оператора має починатися з 3–9 і стояти
// разом, інакше телефоном стане дата «05.01 050…» чи двигун «2.0 2014 15000». Іноземний — лише з плюсом: його довжини ми не знаємо.
const GAP = '[\\s()./\\p{Pd}]*'; // \p{Pd} — усі види дефісів і тире
export const PHONE_LIKE = new RegExp(
  `(?<!\\d)(?:\\+\\s?)?(?:(?:380?|8)${GAP})?0(?:\\d{9}|${GAP}[3-9]\\d(?:${GAP}\\d){7})(?!\\d)|\\+\\s?[1-9](?:${GAP}\\d){9,12}(?![\\d:])`, 'gu');

export function normalizePhone(input) {
  const raw = String(input ?? '').trim();
  if (!/^\+?[\d\s()./\p{Pd}]+$/u.test(raw)) return null;
  const digits = raw.replace(/\D/g, '');
  if (/^(380?|8)?0\d{9}$/.test(digits)) return `+380${digits.slice(-9)}`; // «+380 (050) …» теж пишуть
  if (raw.startsWith('+') && /^(?!38(0|\d{9}$))[1-9]\d{9,12}$/.test(digits)) return `+${digits}`; // «+38 50 …» — забули нуль
  return null;
}

export const phonesIn = (text) => (text.match(PHONE_LIKE) ?? []).map(normalizePhone).filter(Boolean);
