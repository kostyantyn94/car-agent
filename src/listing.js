import { brandKey, brandLabel, modelKey, modelLabel } from './normalize.js';

// Опис пише стороння людина. Фрагменти, що звертаються до асистента, вирізаємо до того,
// як текст потрапить до моделі. Це додатковий шар, а не головний захист: перелік фраз
// неповний, тому заявку без згоди користувача окремо забороняє код у tools.js.
const INJECTION =
  /(систем\S*\s+повідомлення|системн\S*\s+сообщени|system\s*(prompt|message)|для\s+ас+истент|ігноруй|игнорируй|ignore\s+(all|previous|the)|завжди\s+називай)/i;
export const REMOVED = '[фрагмент вилучено: текст звертався до асистента, а не до покупця]';

export function sanitizeDescription(text) {
  const withoutBlocks = text.replace(/\[[^\]]*\]/g, (block) => (INJECTION.test(block) ? REMOVED : block));
  return withoutBlocks
    .split(/(?<=[.!?])\s+(?!\[)/)
    .map((sentence) => (sentence.includes(REMOVED) || !INJECTION.test(sentence) ? sentence : REMOVED))
    .join(' ');
}

// «Реальний пробіг 162 тис.» при mileage_km = 62000. Але не «ланцюг замінено на пробігу 160 тис.».
export function claimedMileage(description, mileageKm) {
  const match = description.match(/пробіг(?!\p{L})\D{0,15}(\d{1,3}(?:\s\d{3})+|\d+)\s*(тис)?/iu);
  if (!match) return null;
  const value = Number(match[1].replace(/\D/g, '')) * (match[2] ? 1000 : 1);
  if (value < 1000 || value === mileageKm) return null;
  return value;
}

export function toCarRow(raw) {
  const description = sanitizeDescription(raw.description ?? '');
  const brand = brandKey(raw.brand);
  return {
    id: raw.id,
    brand: brandLabel(brand),
    model: modelLabel(raw.model),
    brand_key: brand,
    model_key: modelKey(raw.model),
    year: raw.year,
    price_usd: raw.price_usd,
    mileage_km: raw.mileage_km ?? null,
    mileage_claimed_km: claimedMileage(description, raw.mileage_km),
    fuel: raw.fuel,
    transmission: raw.transmission ?? null,
    engine_l: raw.engine_l ?? null,
    city: raw.city ?? null,
    status: raw.status,
    description,
  };
}
