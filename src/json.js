// JSON від моделі. PostgreSQL не зберігає символ \u0000 і непарні сурогати,
// тому прибираємо їх на вході: інакше сміття від моделі стало б помилкою 500.
export const cleanString = (s) => s.replaceAll('\u0000', '').toWellFormed();

export const parseJson = (text) => JSON.parse(text, (_key, value) => (typeof value === 'string' ? cleanString(value) : value));
