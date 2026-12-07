ПРОЩЕ ВСЕГО: npm install, затем npm run ui — откроется страница http://localhost:3030
с кнопками: вход, промпты, фундамент, товары, запуск, лог и галерея результатов.
Ниже — то же самое через командную строку.

FLOW BATCH — пакетная генерация 3 фото на товар в Google Flow

Один раз:
 1. Установить Node.js (nodejs.org) и Chrome.
 2. В папке: npm install   (потом: npx playwright install chromium не нужно, берётся ваш Chrome)
 3. npm run login          -> войти в Google, открыть Flow, закрыть окно
 4. Положить фундамент:
      foundation/slot1/  фото-образцы для "вещь на вешалке"
      foundation/slot2/  образцы для "вещь на полу с деталями"
      foundation/slot3/  ваши фото для "на мне"
 5. Вписать промпты: prompts/master.txt (общий) и slot1/2/3.txt (по фото)
 6. npm run inspect        -> открыть экран создания картинки в Flow, нажать Enter,
                              прислать inspect.json и inspect.png (подгоню селекторы)

Каждый товар:
 input/<название_товара>/  <- кинуть фото товара (1-5 штук)
 npm run run               -> output/<название_товара>/1-hanger_a.png, ... (все варианты)

Опции: node run.js --item название   |   node run.js --only 2-floor
Уже готовые слоты пропускаются. Ошибка -> скриншот *_error.png в output/<товар>/.
