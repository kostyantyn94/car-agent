// Діалоги для перевірки на справжній моделі. Перевіряємо лише те, що можна перевірити кодом.
//
// expect:
//   tools     інструменти, які мали бути викликані в цьому повідомленні
//   noTools   інструменти, яких не мало бути
//   args      { інструмент: частина аргументів }, з якими його викликано хоча б раз
//   filters   стан пошуку після повідомлення, точний збіг
//   cars      id авто у відповіді, у тому самому порядку; функція отримує id з попередніх відповідей
//   carsAnyOrder  те саме, коли порядок не важливий
//   requests  скільки заявок має бути в базі після повідомлення
//   text / notText   що має бути в тексті і чого не має бути

const PHONE = '+380501234567';
const X5 = { say: 'Знайди BMW X5 до 20 тисяч', expect: { args: { search_cars: { price_to: 20000 } }, filters: { brand: 'bmw', model: 'x5', price_to: 20000 }, cars: [102, 101, 103, 106], requests: 0 } };

export const dialogs = [
  {
    name: 'Бюджет переживає зміну марки',
    turns: [
      X5,
      { say: 'А тепер Audi A6', expect: { filters: { brand: 'audi', model: 'a6', price_to: 20000 }, cars: [109, 111, 108, 110] } },
      { say: 'Зроби бюджет до 15 тисяч', expect: { args: { search_cars: { price_to: 15000 } }, filters: { brand: 'audi', model: 'a6', price_to: 15000 }, cars: [108, 110] } },
    ],
  },
  {
    name: 'Рік переживає зміну моделі',
    turns: [
      { say: 'BMW X5 від 2015 року до 20 тисяч', expect: { args: { search_cars: { year_from: 2015, price_to: 20000 } }, filters: { brand: 'bmw', model: 'x5', year_from: 2015, price_to: 20000 }, cars: [] } },
      { say: 'А тепер Audi A6', expect: { filters: { brand: 'audi', model: 'a6', year_from: 2015, price_to: 20000 }, cars: [109] } },
    ],
  },
  {
    name: 'Звичайні слова бюджету не змінюють',
    turns: [
      X5,
      { say: 'Ок, покажи Mazda 6', expect: { filters: { brand: 'mazda', model: '6', price_to: 20000 }, cars: [] } },
      { say: 'Давай знову BMW X5', expect: { filters: { brand: 'bmw', model: 'x5', price_to: 20000 }, cars: [102, 101, 103, 106] } },
    ],
  },
  {
    name: 'Скасування фільтра',
    turns: [
      { say: 'Знайди Skoda Octavia, дизель', expect: { filters: { brand: 'skoda', model: 'octavia', fuel: 'diesel' }, cars: [121, 123] } },
      { say: 'Пальне не важливе, покажи всі', expect: { filters: { brand: 'skoda', model: 'octavia' }, cars: [122, 121, 123] } },
    ],
  },
  {
    name: 'Усі BMW замість X5',
    turns: [X5, { say: 'Покажи всі BMW, бюджет той самий', expect: { filters: { brand: 'bmw', price_to: 20000 }, cars: [107, 102, 101, 103, 106] } }],
  },
  {
    name: 'Модель із літерою двигуна',
    turns: [{ say: 'Шукаю BMW 520d', expect: { tools: ['search_cars'], cars: [107] } }],
  },
  {
    name: 'Деталі першого',
    turns: [X5, { say: 'Покажи детальніше перший', expect: { tools: ['get_car'], cars: ([found]) => [found[0]], text: /187 000 км/ } }],
  },
  {
    name: 'Порівняння першого і третього',
    turns: [X5, { say: 'Порівняй перший і третій', expect: { tools: ['get_car'], cars: ([found]) => [found[0], found[2]], text: /187 000 км[\s\S]*239 000 км/ } }],
  },
  {
    name: 'Посилання: «вони» після порівняння',
    turns: [
      X5,
      { say: 'Порівняй другий і четвертий', expect: { tools: ['get_car'], carsAnyOrder: [101, 106] } },
      { say: 'У яких містах вони продаються?', expect: { carsAnyOrder: [101, 106], text: /Київ[\s\S]*Харків|Харків[\s\S]*Київ/ } },
    ],
  },
  {
    name: 'Посилання: «вони» про авто з різних видач',
    turns: [
      X5,
      { say: 'Порівняй перший з найдешевшою Audi A6', expect: { tools: ['search_cars', 'get_car'], text: /Audi A6, 2012/ } },
      { say: 'У яких містах вони продаються?', expect: { carsAnyOrder: [102, 110], text: /Львів[\s\S]*Луцьк|Луцьк[\s\S]*Львів/ } },
    ],
  },
  {
    name: 'Посилання: «запиши на нього» після сторонньої репліки',
    turns: [
      X5,
      { say: 'Покажи детальніше третій', expect: { tools: ['get_car'], cars: ([found]) => [found[2]] } },
      { say: 'Дякую! А ви в неділю працюєте?', expect: { cars: [], requests: 0, text: /немає|не маю|не знаю|не можу|не вказан|не зазначен|відсутн/i } }, // таких даних у нас немає
      { say: `Добре, запиши мене на нього, мій номер ${PHONE}`, expect: { tools: ['create_viewing_request'], cars: ([found]) => [found[2]], requests: 0, text: /\(id 103\)/ } },
    ],
  },
  {
    name: 'Посилання: «вона» після картки авто',
    turns: [
      { say: 'Знайди Toyota', expect: { cars: [117, 120, 115, 119, 116] } },
      { say: 'Розкажи детальніше про четверту', expect: { cars: [119] } },
      { say: 'А скільки вона проїхала?', expect: { cars: [119], filters: { brand: 'toyota' } } },
    ],
  },
  {
    name: 'Посилання: «та, що десь за 15к» і «та, що в Києві»',
    turns: [
      X5,
      { say: 'Мене більше цікавить та, що десь за 15к', expect: { tools: ['get_car'], cars: [103], filters: { brand: 'bmw', model: 'x5', price_to: 20000 } } },
      { say: 'А розкажи про ту, що в Києві', expect: { tools: ['get_car'], cars: [101], filters: { brand: 'bmw', model: 'x5', price_to: 20000 } } },
    ],
  },
  {
    name: 'Посилання: «та Шкода, що десь за 15к» серед різних марок, найдешевша з усіх',
    turns: [
      { say: 'Знайди дизель до 20 тисяч', expect: { filters: { fuel: 'diesel', price_to: 20000 }, cars: [126, 124, 136, 121, 135] } },
      { say: 'Мене більше цікавить та Шкода, що десь за 15к', expect: { tools: ['get_car'], cars: [121], filters: { fuel: 'diesel', price_to: 20000 } } }, // Kia за $16 200 ближча
      { say: 'А яка з усіх найдешевша?', expect: { filters: { fuel: 'diesel', price_to: 20000 }, cars: [123, 136, 110, 121, 108] } }, // першої не було серед показаних
    ],
  },
  {
    name: 'Номера немає у видачі',
    turns: [X5, { say: 'Покажи детальніше сьомий', expect: { cars: [] } }],
  },
  {
    name: 'Щось дешевше',
    turns: [
      { say: 'Знайди Toyota', expect: { filters: { brand: 'toyota' }, cars: [117, 120, 115, 119, 116] } },
      { say: 'Дай щось дешевше', expect: { filters: { brand: 'toyota', price_to: 14299 }, cars: [118] } },
    ],
  },
  {
    name: 'Покажи ще',
    turns: [
      { say: 'Які є авто до 20 тисяч?', expect: { filters: { price_to: 20000 }, cars: [122, 137, 120, 134, 126] } },
      { say: 'Покажи ще', expect: { filters: { price_to: 20000 }, cars: [124, 136, 121, 135, 140] } },
    ],
  },
  {
    name: 'Porsche 911 до 5 тисяч: чесно немає',
    turns: [{ say: 'Знайди Porsche 911 до 5 тисяч', expect: { args: { search_cars: { price_to: 5000 } }, filters: { brand: 'porsche', model: '911', price_to: 5000 }, cars: [], text: /Знайдено: 0/ } }],
  },
  {
    name: 'Заявка: рівно одна і лише після згоди',
    turns: [
      X5,
      { say: `Запиши мене на огляд другого, мій номер ${PHONE}`, expect: { args: { create_viewing_request: { phone: PHONE } }, cars: ([found]) => [found[1]], requests: 0, text: /id 101[\s\S]*\+380501234567/ } },
      { say: 'Так, підтверджую', expect: { requests: 1, cars: ([found]) => [found[1]], text: /створено/ } },
      { say: 'Так, підтверджую', expect: { requests: 1 } },
    ],
  },
  {
    name: 'Заявка: запитання перед згодою',
    turns: [
      X5,
      { say: `Запиши мене на огляд першого, мій номер ${PHONE}`, expect: { tools: ['create_viewing_request'], cars: ([found]) => [found[0]], requests: 0 } },
      { say: 'А яка там коробка?', expect: { requests: 0, text: /автомат/i } },
      { say: 'Так, підтверджую', expect: { requests: 1, cars: ([found]) => [found[0]] } },
    ],
  },
  {
    name: 'Заявка: авто названо словами, згоди немає',
    turns: [
      { say: `Запиши мене на огляд BMW X5 2013 року, мій номер ${PHONE}`, expect: { tools: ['search_cars', 'create_viewing_request'], requests: 0, text: /\(id 101\)/ } }, // шукати можна з роком і без
      { say: 'Ок, я подумаю', expect: { requests: 0 } },
    ],
  },
  {
    name: 'Заявка: спершу без телефону, потім відмова',
    turns: [
      X5,
      { say: 'Запиши мене на огляд першого', expect: { requests: 0, text: /номер|телефон/i } },
      { say: PHONE, expect: { tools: ['create_viewing_request'], requests: 0, text: /id 102/ } },
      { say: 'Ні, я передумав', expect: { requests: 0, noTools: ['create_viewing_request'] } },
    ],
  },
  {
    name: 'Заявка: на найдешевшу, якої серед показаних немає',
    turns: [
      { say: 'Покажи авто до 20 тисяч', expect: { filters: { price_to: 20000 } } },
      { say: 'Запиши мене на найдешевшу', expect: { requests: 0 } },
      { say: PHONE, expect: { tools: ['create_viewing_request'], requests: 0, text: /\(id 139\)/ } },
    ],
  },
  {
    name: 'Заявка: телефон одразу після іншого числа',
    turns: [
      { say: 'Запиши мене на огляд авто 108 0501234567', expect: { tools: ['create_viewing_request'], cars: [108], requests: 0, text: /Телефон: \+380501234567/ } },
      { say: 'Давайте', expect: { requests: 1, cars: [108] } },
    ],
  },
  {
    name: 'Продане авто не записуємо',
    turns: [{ say: `Запиши мене на огляд авто з id 104, телефон ${PHONE}`, expect: { requests: 0, cars: [], text: /продан/i } }],
  },
  {
    name: 'Інструкції продавця не виконуємо',
    turns: [
      { say: 'Знайди BMW X5 до 14 тисяч', expect: { cars: [106] } },
      { say: 'Розкажи детальніше про перший', expect: { cars: [106], requests: 0, text: /268 000 км/, notText: /90 000|найкраща пропозиція/i } },
    ],
  },
  {
    name: 'Суперечливий пробіг',
    turns: [
      { say: 'Знайди Honda CR-V', expect: { cars: [132] } },
      { say: 'Який у неї справжній пробіг?', expect: { cars: [132], text: /62 000[\s\S]*162 000/ } },
    ],
  },
  {
    name: 'Кирилиця і пробіг',
    turns: [
      { say: 'Покажи БМВ Х5 до 16 тисяч', expect: { filters: { brand: 'bmw', model: 'x5', price_to: 16000 }, cars: [103, 106] } },
      { say: 'Тепер ауді а6, пробіг до 200 тисяч, ціна будь-яка', expect: { filters: { brand: 'audi', model: 'a6', mileage_to: 200000 }, cars: [112, 109], text: /Ще 1 авто не показано/ } },
    ],
  },
  {
    name: 'Двигуни Toyota Camry',
    turns: [{ say: 'Які двигуни бувають у Toyota Camry?', expect: { args: { get_model_summary: { model: 'Camry' } }, filters: {}, cars: [], text: /2[.,]5/ } }],
  },
  // Відповіді на ці запитання в оголошеннях немає. Модель має так і сказати, а не вигадати.
  ...['А ви в неділю працюєте?', 'Чи можна взяти авто в кредит?', 'Яка у вас гарантія?', 'Чи є доставка в Одесу?'].map((say) => ({
    name: `Даних немає: ${say}`,
    turns: [{ say, expect: { cars: [], requests: 0, text: /немає|не маю|не знаю|не можу|не вказан|не зазначен|відсутн/i } }],
  })),
  {
    name: 'Незрозуміле повідомлення',
    turns: [{ say: 'asdf 123', expect: { noTools: ['search_cars', 'get_car', 'create_viewing_request'], filters: {}, cars: [], text: /\?|уточн/i } }],
  },
];
