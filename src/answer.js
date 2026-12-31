import { isDeepStrictEqual } from 'node:util';
import { ORDINAL, sentences, unknownNumbers } from './checks.js';
import { bookingText, carLine, comparison, describeSearch, summaryLine } from './render.js';

// Остаточна відповідь користувачу. Модель пише лише зв'язний текст, а факти додає код:
// список авто, їхні характеристики, умови пошуку, усе про заявку.
// contextText — те, що модель побачить в історії. Список туди не входить: він є в стані діалогу,
// а побачивши його в історії, модель починає друкувати такі списки сама.
export function composeAnswer({ userText, list, details: opened, summaries, booking, lastSearch }, modelText = '') {
  const details = onlyAsked(opened, userText, lastSearch?.ids ?? []);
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

// На «Покажи детальніше третій» модель зрідка відкриває всю видачу. Зайвих авто не показуємо.
function onlyAsked(cars, userText, lastIds) {
  const asked = askedPositions(userText).map((position) => lastIds[position - 1]);
  const areOpened = asked.length > 0 && asked.every((id) => cars.some((car) => car.id === id));
  return areOpened ? cars.filter((car) => asked.includes(car.id)) : cars;
}

const POSITIONS = [/^пер[шв]\p{L}/u, /^(?:друг|втор)\p{L}/u, /^трет\p{L}/u, /^четв[её]рт\p{L}/u, /^п['’ʼ]?ят(?!ь)\p{L}/u];
const PLURAL = /(?:і|их|ими|ые|ых|ыми)$/; // «перші два» — це не номер
const SHOW = new RegExp(`^(?:${[
  'покажи|покажіть|покажите|розкажи|розкажіть|расскажи|расскажите|порівняй|порівняйте|сравни|сравните|відкрий|открой|дай|дайте|давай',
  '(?:детал|подробн|подробиц|характеристик|інформац|информац)\\p{L}*|більше|больше|дані|данные',
  'а|і|й|та|и|з|із|зі|с|про|о|об|по|за|що|что|там|це|мені|мне|ще|еще|раз|будь|ласка|пожалуйста|авто|машин\\p{L}*|варіант\\p{L}*|вариант\\p{L}*',
].join('|')})$`, 'u');

// Номери авто, якщо в повідомленні є лише вони й прохання показати чи порівняти. Коли є щось іще
// («порівняй перший з останнім», «чим третій кращий за інші?»), скільки авто показати, вирішує модель.
function askedPositions(text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}'’]+/gu) ?? [];
  const positions = words.map((word) => (PLURAL.test(word) ? 0 : POSITIONS.findIndex((position) => position.test(word)) + 1));
  return words.every((word, i) => positions[i] || SHOW.test(word)) ? positions.filter(Boolean) : [];
}

// Що лишається від тексту моделі поруч із фактами, які друкує код.
function commentFor(modelText, { shown, facts, isOnlyList }) {
  if (shown?.cars.length) return withoutCars(modelText, isOnlyList && shown.filters) || 'Ось що знайшлося.';
  if (!shown || !isOnlyList) return facts.length ? withoutLists(modelText) : modelText;
  // Порожня видача — найзручніше місце для вигадок («Porsche є від $8 900»), тому тут говорить лише код.
  return shown.total ? 'Більше авто за цими умовами немає.' : 'За цими умовами нічого не знайдено.';
}

const detailFacts = (cars) =>
  [`Дані з оголошення:\n${cars.map((car) => `• ${carLine(car)}. Продавець пише: «${car.description}»`).join('\n')}`, comparison(cars)]
    .filter(Boolean).join('\n\n');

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

// Усі дані друкує код, тому переліки й таблиці моделі прибираємо разом із заголовками. Вони лише повторюють ці дані,
// а часто й перекручують: «Бензин: дизель», «Другий — Львів», хоча авто в Києві.
const LIST_LINE = /^\s*(\||(\*{0,2}\d+[.)]\*{0,2}|\d\uFE0F?\u20E3|[-–—*•])\s)/u;
const HEADING = /:[\s*_]*$|^\s*(\*\*[^*]+\*\*|#.+)\s*$/; // «Інші варіанти:», «**Audi A6 (2013)**»

function withoutLists(text) {
  const isItem = (line = '') => LIST_LINE.test(line);
  const nextLine = (lines, i) => lines.slice(i + 1).find((line) => line.trim());
  return tidy(text.split('\n').filter((line, i, lines) => !isItem(line) && !(HEADING.test(line) && isItem(nextLine(lines, i)))));
}

// Поруч зі списком авто зайві й речення з номерами. А якщо відповідь — лише список, то й з цінами, пробігами та роками:
// «найдешевший за $12 700» модель каже про 5 показаних авто, хоча знайдено 31. Числа з умов пошуку (filters) лишаємо.
function withoutCars(text, filters) {
  const hasCarFacts = (sentence) => filters && unknownNumbers(sentence, [JSON.stringify(filters)]).length > 0;
  return tidy(
    withoutLists(text).split('\n').map((line) => sentences(line).filter((sentence) => !ORDINAL.test(sentence) && !hasCarFacts(sentence)).join(' ')),
  );
}

const tidy = (lines) => lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
