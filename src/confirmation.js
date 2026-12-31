import { brandKey, modelKey, PHONE_LIKE, normalizePhone } from './normalize.js';

// Чи погодився користувач на заявку. Це вирішує код, а не модель: навіть якщо текст оголошення
// вмовить модель створити заявку, без згоди в повідомленні користувача її не буде.
//
// Згода — це повідомлення, у якому немає нічого зайвого: лише слова згоди, слова-зв'язки й дані
// самої заявки. «Ок, я подумаю», «Так, покажи ще», «Підтверджую, але 103» згодою не є: перепитаємо.
// Зайве запитання коштує одного повідомлення, а заявка без згоди порушує головне правило продукту.

const EXPLICIT = /^(підтверджую|підтверджуємо|подтверждаю|подтверждаем|confirm)$/;
const SHORT =
  /^(так|да|ага|угу|ок|окей|добре|гаразд|звичайно|звісно|вірно|правильно|згоден|згодна|згода|погоджуюсь|погоджуюся|давай|давайте|хорошо|верно|ладно|конечно|yes|ok|okay|sure|\+|👍)$/;
// «Запиши» і «створи» самі згодою не є: так починається прохання, а його клієнт може надіслати двічі.
const FILLER =
  /^(усе|все|всё|це|это|я|мене|меня|мій|мой|на|за|будь|ласка|пожалуйста|дякую|спасибо|відмінно|отлично|чекаю|дзвінок|дзвінка|запиши|запишіть|записуй|записуйте|оформи|оформіть|оформлюй|оформлюйте|створи|створіть|створюй|створюйте|заявк[аиу]|запис|огляд|номер|телефон|авто|машин[аиу]|рік|року)$/;

const wordsOf = (text) => text.toLowerCase().match(/[\p{L}\p{N}'’]+|\+|👍/gu) ?? [];

// «Так», «давайте», «ок, покажи»: повідомлення починається зі згоди, але не обов'язково на заявку.
export const startsWithYes = (text) => SHORT.test(wordsOf(text)[0] ?? '');

// justAsked: про підтвердження питали в попередній відповіді. Коротке «так» зараховуємо лише тоді,
// бо пізніше воно може стосуватися іншого запитання.
export function isConfirmation(text, { car, phone, justAsked }) {
  if (text.includes('?')) return false;
  const withoutPhone = text.replace(PHONE_LIKE, (number) => (normalizePhone(number) === phone ? '' : number));
  const words = wordsOf(withoutPhone);

  const ofCar = new Set([car.brand_key, ...car.brand_key.split('-'), ...modelKey(car.model).split(' '), String(car.year), String(car.id)]);
  const isExpected = (w) => EXPLICIT.test(w) || SHORT.test(w) || FILLER.test(w) || ofCar.has(brandKey(w)) || ofCar.has(modelKey(w));
  return words.every(isExpected) && words.some((w) => EXPLICIT.test(w) || (justAsked && SHORT.test(w)));
}
