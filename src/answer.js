import { isDeepStrictEqual } from 'node:util';
import { isQuestion, sentences, unknownNumbers } from './checks.js';
import { bestCars } from './filters.js';
import { namesPosition, positionOf, wordsIn } from './normalize.js';
import { bookingText, carLine, carName, comparison, describeSearch, summaryLine } from './render.js';

// Остаточна відповідь користувачу. Модель пише лише зв'язний текст, а факти додає код:
// список авто, їхні характеристики, умови пошуку, усе про заявку.
// contextText — те, що модель побачить в історії. Список туди не входить: він є в стані діалогу,
// а побачивши його в історії, модель починає друкувати такі списки сама.
export function composeAnswer({ userText, list, details: opened, summaries, booking, lastSearch, lastCars, discussed, requests }, modelText = '') {
  const details = onlyAsked(opened, userText, lastSearch?.ids ?? []);
  // Слабка модель часто повторює пошук, перш ніж відкрити авто. Список, який користувач уже бачить, вдруге не показуємо.
  const isRepeated = list && isDeepStrictEqual(list.cars.map((car) => car.id), lastSearch?.ids);
  const shown = list && !(isRepeated && (booking || details.length)) ? list : null;
  const listFacts = shown ? searchFacts(shown) : [];
  const listCars = shown ? shown.cars : [];

  if (booking) {
    const text = bookingText[booking.status](booking);
    const cars = booking.status === 'sold' ? listCars : [...listCars, booking.car];
    return { text: [...listFacts, text].join('\n\n'), contextText: text, cars: unique(cars), discussed: [booking.car] };
  }

  const facts = [...listFacts, ...(details.length ? [detailFacts(details)] : []), ...(summaries.length ? [summaryFacts(summaries)] : [])];
  const ownWords = details.length > 1 ? withoutComparisons(modelText) : modelText;
  // Зайві авто прибрали: у тексті моделі могло бути й про них.
  const comment = details.length < opened.length ? '' : commentFor(ownWords, { shown, facts, isOnlyList: facts.length === listFacts.length });
  const text = [comment, ...facts].filter(Boolean).join('\n\n');
  // «Щоб записати вас на BMW X5 (id 102), напишіть телефон»: відповідь про це авто, хоча інструментів не було.
  const isNamed = (car) => car.status !== 'sold' && new RegExp(`id\\W{0,2}${car.id}(?!\\d)`, 'i').test(text);
  const named = facts.length ? [] : [...lastCars, ...discussed, ...requests.map((request) => request.car)].filter(isNamed);
  const cars = unique([...listCars, ...details, ...named]);
  // «Порівняй перший з найдешевшою Audi»: видача Audi поруч — лише крок до відповіді.
  // «Запиши на найдешевшу» → «Вкажіть телефон»: модель авто не назвала, але йдеться саме про нього.
  const about = [details, cars].find((found) => found.length) ?? bestCars({ userText, lastCars, lastSearch });
  // Після «Порівняй перший з найдешевшою Audi» перший у видачі вже інший. Тому в історії називаємо авто, про які була відповідь.
  const forModel = details.length ? [comment, `Показано докладно: ${details.map(carName).join(' і ')}.`] : [comment || facts.join('\n\n')];
  return {
    text,
    contextText: [...forModel, shown?.advice].filter(Boolean).join(' '),
    cars,
    discussed: about.length || summaries.length ? about : null, // null: відповідь не про авто, «він» — той самий, що й був
  };
}

const unique = (cars) => [...new Map(cars.map((car) => [car.id, car])).values()];

// На «Покажи детальніше третій» модель інколи відкриває всю видачу. Зайвих авто не показуємо, якщо в повідомленні є лише номери
// й прохання показати. В інших випадках вирішує модель: «порівняй з третім» — це ще й авто, про яке говорили раніше.
function onlyAsked(cars, userText, lastIds) {
  const asked = wordsIn(userText).filter((word) => !SHOW.test(word)).map((word) => lastIds[positionOf(word) - 1]); // не номер — undefined
  const areOpened = asked.length > 0 && asked.every((id) => cars.some((car) => car.id === id));
  return areOpened ? cars.filter((car) => asked.includes(car.id)) : cars;
}

const SHOW = new RegExp(`^(?:${[
  '(?:покаж|розкаж|расскаж|відкри|откро|да[йв]|детал|докладн|подроб|поподроб|опис|характеристик|інформац|информац|машин|автомоб|варіант|вариант|оголошен|объявлен)\\p{L}*',
  'авто|більше|больше|дані|данные|а|і|й|та|и|про|о|об|по|за|що|что|там|це|мені|мне|будь|ласка|пожалуйста',
  'можна|можно|тільки|лише|только|тепер|теперь|ок|добре',
].join('|')})$`, 'iu');

// Що лишається від тексту моделі поруч із фактами, які друкує код.
function commentFor(modelText, { shown, facts, isOnlyList }) {
  if (shown?.cars.length) return withoutCars(modelText, isOnlyList && shown.filters) || 'Ось що знайшлося.';
  if (!shown || !isOnlyList) return facts.length ? withoutLists(modelText) : modelText;
  // Порожня видача — найзручніше місце для вигадок («Porsche є від $8 900»), тому тут говорить лише код.
  return shown.total ? 'Більше авто за цими умовами немає.' : 'За цими умовами нічого не знайдено.';
}

const detailFacts = (cars) =>
  [comparison(cars), `Дані з оголошення:\n${cars.map((car) => `• ${carLine(car)}. Продавець пише: «${car.description}»`).join('\n')}`]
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
  return withoutSentences(withoutLists(text), (sentence) => namesPosition(sentence) || hasCarFacts(sentence));
}

// Порівнює лише код. Модель і з готовим порівнянням перед очима інколи каже навпаки: «2013 дешевший за 2011», хоча $17 900 і $13 900.
// «Не можу сказати, який дешевший в обслуговуванні» — не порівняння.
const COMPARES = /(?<!\p{L})(?:най|по)?(?:дешев|дорож(?:ч|е(?!й))|новіш|стар(?:іш|ш)|менш|більш(?!іст)|нижч|вищ)|^\P{L}*(?:висновок|порівняння)\P{L}*$/iu;
const compares = (sentence) => COMPARES.test(sentence) && !/(?<!\p{L})не (?:можу|знаю)/iu.test(sentence) && !isQuestion(sentence);
const withoutComparisons = (text) => withoutSentences(withoutLists(text), compares);

const withoutSentences = (text, isExtra) =>
  tidy(text.split('\n').map((line) => sentences(line).filter((sentence) => !isExtra(sentence)).join(' ')));
const tidy = (lines) => lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
