import { brandKey, isKnownBrand } from './normalize.js';

// Чи погодився користувач на заявку. Це вирішує код, а не модель: навіть якщо текст оголошення
// вмовить модель створити заявку, без згоди в повідомленні користувача її не буде.
// Правило навмисно суворе: якщо є сумнів, перепитуємо, а не створюємо.

const STRONG = new Set(['підтверджую', 'підтверджуємо', 'подтверждаю', 'confirm']);
const WEAK = new Set([
  'так', 'да', 'ага', 'угу', 'ок', 'окей', 'добре', 'гаразд', 'звичайно', 'звісно', 'вірно', 'правильно',
  'згоден', 'згодна', 'давай', 'давайте', 'записуй', 'записуйте', 'оформлюй', 'оформлюйте', 'оформляй',
  'оформляйте', 'створюй', 'створюйте', 'хорошо', 'верно', 'конечно', 'yes', 'yep', 'ok', 'okay', 'sure', '+', '👍',
]);
const REFUSAL = new Set([
  'ні', 'нет', 'no', 'стоп', 'скасуй', 'скасуйте', 'скасувати', 'відміна', 'відміни', 'отмена',
  'передумав', 'передумала', 'передумал',
]);
const BLOCKING = /^(не|not|якщо|если|інш.*)$/;
const DOUBT = /^(але|но|чи|як|яка|який|яке|які|скільки|коли|де|чому|що|хто|сколько|какой|какая|какие|когда|где|почему)$/;
const ORDINALS = [/^перш/, /^друг/, /^трет/, /^четверт/, /^п['’]?ят(ий|а|у|е|ого|ому|ої|ій|ою)$/];

const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}'’]+|\+(?!\d)|👍/gu) ?? [];

// Користувач назвав інше авто або інший телефон, ніж у заявці, що чекає підтвердження.
function mentionsOther(text, tokens, { car, phone, position }) {
  const digits = text.replace(/\D/g, '');
  if (digits.length >= 9 && !digits.includes(phone.slice(-9))) return true;
  if (tokens.map(brandKey).some((brand) => isKnownBrand(brand) && brand !== car.brand_key)) return true;
  const positions = tokens.map((w) => ORDINALS.findIndex((re) => re.test(w)) + 1).filter(Boolean);
  return positions.length > 0 && !positions.includes(position);
}

// pending: { car, phone, position, justAsked }.
// justAsked: про підтвердження питали в попередній відповіді. «Так» зараховуємо лише тоді,
// бо пізніше воно може стосуватися іншого запитання.
export function isConfirmation(text, pending) {
  const tokens = words(text);
  if (tokens.some((w) => REFUSAL.has(w) || BLOCKING.test(w)) || mentionsOther(text, tokens, pending)) return false;
  if (tokens.some((w) => STRONG.has(w))) return true;
  return pending.justAsked && !text.includes('?') && tokens.some((w) => WEAK.has(w)) && !tokens.some((w) => DOUBT.test(w));
}

export function isRefusal(text) {
  const tokens = words(text);
  if (tokens[0] === 'не') return /^(треба|потрібно|хочу|підтверджую|надо|нужно|подтверждаю)$/.test(tokens[1] ?? '');
  return REFUSAL.has(tokens[0]) || tokens.some((w) => /^(скасу|передума|відмін|отмен)/.test(w));
}
