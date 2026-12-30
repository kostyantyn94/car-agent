import { isDeepStrictEqual } from 'node:util';
import { sentences, unknownNumbers } from './checks.js';
import { bookingText, carLine, describeSearch, summaryLine } from './render.js';

// Остаточна відповідь користувачу. Модель пише лише зв'язний текст, а факти додає код:
// список авто, їхні характеристики, умови пошуку, усе про заявку.
// contextText — те, що модель побачить в історії. Список туди не входить: він є в стані діалогу,
// а побачивши його в історії, модель починає друкувати такі списки сама.
export function composeAnswer({ list, details, summaries, booking, lastSearch }, modelText = '') {
  // Слабка модель часто повторює пошук, перш ніж відкрити авто. Список, який користувач уже бачить, вдруге не показуємо.
  const isRepeated = list && isDeepStrictEqual(list.cars.map((car) => car.id), lastSearch?.ids);
  const shown = list && !(isRepeated && (booking || details.length)) ? list : null;
  const listFacts = shown ? searchFacts(shown) : [];
  const listCars = shown ? shown.cars : [];

  if (booking) {
    const text = bookingText[booking.status](booking);
    const cars = booking.status === 'sold' ? listCars : [...listCars, booking.car];
    return { text: [...listFacts, text].join('\n\n'), contextText: text, cars: unique(cars) };
  }

  const facts = [...listFacts, ...(details.length ? [detailFacts(details)] : []), ...(summaries.length ? [summaryFacts(summaries)] : [])];
  const comment = commentFor(modelText, { shown, facts, isOnlyList: facts.length === listFacts.length });
  return {
    text: [comment, ...facts].filter(Boolean).join('\n\n'),
    contextText: [comment || facts.join('\n\n'), shown?.advice].filter(Boolean).join(' '),
    cars: unique([...listCars, ...details]),
  };
}

const unique = (cars) => [...new Map(cars.map((car) => [car.id, car])).values()];

// Що лишається від тексту моделі поруч із фактами, які друкує код.
function commentFor(modelText, { shown, facts, isOnlyList }) {
  if (shown?.cars.length) return withoutList(modelText, isOnlyList && shown.filters) || 'Ось що знайшлося.';
  if (!shown || !isOnlyList) return withoutTables(modelText, facts);
  // Порожня видача — найзручніше місце для вигадок («Porsche є від $8 900»), тому тут говорить лише код.
  return shown.total ? 'Більше авто за цими умовами немає.' : 'За цими умовами нічого не знайдено.';
}

const detailFacts = (cars) =>
  `Дані з оголошення:\n${cars.map((car) => `• ${carLine(car)}. Продавець пише: «${car.description}»`).join('\n')}`;

const summaryFacts = (summaries) =>
  `Що є в наших оголошеннях:\n${summaries.flatMap(({ name, variants }) => variants.map((v) => `• ${summaryLine(name, v)}`)).join('\n')}`;

function searchFacts({ cars, total, uncertain, filters, sort, first, advice }) {
  const range = cars.length > 1 ? `${first}–${first + cars.length - 1}` : first;
  const shown = cars.length > 0 && cars.length < total ? `, показано ${range}` : '';
  return [
    cars.map((car, i) => `${i + 1}. ${carLine(car)}`).join('\n'),
    `Умови пошуку: ${describeSearch(filters, sort)}. Знайдено: ${total}${shown}.`,
    advice,
    uncertain ? `Ще ${uncertain} авто не показано: пробіг не вказано або він суперечливий.` : '',
  ].filter(Boolean);
}

// Перелік авто від моделі прибираємо: інакше користувач побачить два списки, а номери в них можуть не збігтися.
const LIST_LINE = /^\s*(\||(\*{0,2}\d+[.)]\*{0,2}|\d\uFE0F?\u20E3|[-–—*•])\s)/u;
const HEADING = /:[\s*_]*$/; // «Інші варіанти:» прибираємо разом із переліком
const ORDINAL = /(?<!\p{L})(перш|друг|трет|четверт|п['’]ят)(ий|ій|а|я|у|ю|е|є)(?!\p{L})/iu;

// Таблиця моделі повторює факти, які код друкує нижче.
const withoutTables = (text, facts) => (facts.length ? text.replace(/^[ \t]*\|.*\n?/gm, '').trim() : text);

// filters — якщо відповідь складається лише зі списку. Тоді й речення з цінами, пробігами та роками зайві:
// «найдешевший за $12 700» модель каже про 5 показаних авто, хоча знайдено 31. Числа з умов пошуку лишаємо.
function withoutList(text, filters) {
  const isItem = (line) => LIST_LINE.test(line);
  const hasCarFacts = (sentence) => filters && unknownNumbers(sentence, [JSON.stringify(filters)]).length > 0;
  return text
    .split('\n')
    .filter((line, i, lines) => !isItem(line) && !(HEADING.test(line) && isItem(lines.slice(i + 1).find((l) => l.trim()) ?? '')))
    .map((line) => sentences(line).filter((sentence) => !ORDINAL.test(sentence) && !hasCarFacts(sentence)).join(' '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
