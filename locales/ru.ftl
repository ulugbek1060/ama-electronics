# Русский

lang-choose = 🌐 Tilni tanlang · Тилни танланг · Выберите язык

## Общее
main-title =
    👋 Добро пожаловать в <b>Ama Electronics</b>!

    Нужен смартфон, ноутбук, планшет, наушники или другая техника? Не нужно обходить магазины.

    <b>Как это работает:</b>
    1️⃣ Напишите, что вам нужно
    2️⃣ Заказ получат десятки продавцов
    3️⃣ Продавцы сами напишут вам с ценой и предложением

    ✅ Бесплатно  ·  ⚡ Быстро  ·  🤝 Напрямую с продавцом

    Чтобы начать, нажмите <b>🏷 Price (цена)</b> внизу 👇
btn-order = 🏷 Price (цена)
btn-my = 📋 Мои заказы
btn-settings = ⚙️ Настройки
btn-back = ⬅️ Назад
btn-home = 🏠 Главное меню
btn-cancel = ❌ Отмена
not-understood = Не понял 🙂 Для главного меню нажмите /start.
rate-limited = Чуть медленнее 🙂
error-generic = Произошла ошибка. Попробуйте ещё раз.

## Телефон
phone-ask = 📱 Поделитесь номером Telegram — по нему с вами свяжутся продавцы. Нажмите кнопку ниже 👇
btn-send-phone = 📱 Поделиться номером
phone-saved = ✅ Номер сохранён
phone-own-only = Пожалуйста, отправьте свой номер кнопкой ниже 👇

## Заказ
choose-cat = 📂 Какой раздел нужен?
ask-product =
    <b>{ $category }</b>

    ✏️ Какой товар нужен? Напишите название.
    Например: iPhone 13 Pro 256GB, MacBook Air M2
product-invalid = Название товара — от 2 до 200 символов.
confirm =
    Проверьте заказ:

    📂 Раздел: { $category }
    🔎 Товар: <b>{ $product }</b>
    📞 Телефон: { $phone }
btn-confirm = ✅ Подтвердить
btn-change-product = ✏️ Изменить
order-sent = ✅ Ваш заказ <b>#{ $id }</b> принят! В ближайшее время с вами свяжутся наши продавцы.
order-taken-client = 🤝 По заказу <b>#{ $id }</b> нашёлся продавец: { $seller }. Он сейчас с вами свяжется.
btn-write-seller = ✉️ Написать продавцу
order-limit = Сегодня вы уже оставили { $limit } заказов. Попробуйте завтра.
order-duplicate = Такой заказ уже отправлялся за последние 24 часа. Дождитесь ответа продавцов.
order-banned = ⛔ Вы заблокированы.
order-no-group = Этот раздел пока не работает. Выберите другой или попробуйте позже.
order-bad-word = В тексте есть запрещённое слово: «{ $word }». Пожалуйста, измените.
order-group-error = Не удалось отправить заказ. Админ уведомлён, попробуйте позже.

## Мои заказы
my-empty = У вас пока нет заказов.
my-title = 📋 Мои заказы
status-new = ⏳ Ждёт продавца
status-taken = 🤝 Принят
status-cancelled = ❌ Отменён
btn-cancel-order = ❌ Отменить #{ $id }
order-cancelled = Заказ отменён
order-not-found = Заказ не найден

## Настройки
settings-title =
    ⚙️ <b>Настройки</b>

    🌐 Язык: Русский
    📱 Телефон: { $phone }
not-set = —
btn-change-lang = 🌐 Сменить язык
btn-change-phone = 📱 Сменить номер

## Группа продавцов
group-order =
    🆕 <b>Заказ #{ $id }</b>

    📂 { $category }
    🔎 <b>{ $product }</b>
    📞 { $phone }
    👤 { $client } · ID: <code>{ $userId }</code>
btn-take = ✅ Принять
group-order-taken = ✅ Принял: { $seller }
group-order-cancelled = ❌ Клиент отменил заказ
btn-write-client = 💬 Написать клиенту
take-ok = ✅ Заказ ваш! Напишите клиенту.
take-already = Этот заказ уже принял другой продавец.
take-cancelled = Этот заказ отменён.
seller-dm =
    🤝 Вы приняли заказ <b>#{ $id }</b>.

    🔎 { $product }
    📞 { $phone }
    👤 { $client }
join-welcome =
    👋 Добро пожаловать в канал <b>{ $title }</b>!

    { $rules }
order-sold-client = 🎉 Заказ <b>#{ $id }</b> завершён. Спасибо за покупку!
btn-order-again = 🛒 Ещё заказ
btn-support = ☎️ Связь
status-sold = 🎉 Завершён
btn-sold = ✅ Продано
btn-release = ↩️ Другому продавцу
group-order-sold = 🎉 Продано
not-your-order = Этот заказ принял другой продавец.
sold-ok = 🎉 Заказ закрыт. Спасибо!
released-ok = ↩️ Заказ снова открыт для других продавцов.
menu-hint = 👇 Пользуйтесь меню внизу
group-order-contacted = 📞 Связались: { $names }
contact-sent = 📩 Данные клиента отправлены вам в личные сообщения
contact-closed = Этот заказ закрыт.
contact-dm =
    💬 Клиент заказа <b>#{ $id }</b>

    🔎 { $product }
    📞 { $phone }
    👤 { $client }
btn-contact-client = 📞 Связаться с клиентом
contact-updated = Кнопка обновлена — нажмите «📞 Связаться с клиентом» ещё раз.
btn-open-client = 👤 Открыть профиль клиента

## Рассрочка (nasiya)
btn-nasiya = 💳 Рассрочка (насия)
nasiya-off = 💳 Рассрочка сейчас недоступна. Попробуйте позже.
nasiya-terms-title = 💳 <b>Рассрочка (насия)</b>
nasiya-terms-footer =
    🧮 Посчитайте для своего товара в «Калькуляторе».
    Если вы согласны с условиями, нажмите «✅ Согласен».
btn-nasiya-agree = ✅ Согласен, продолжить
nasiya-terms-subtitle = 📋 <b>Условия:</b>
nasiya-intro-footer =
    🧮 Посчитайте для своего товара в «Калькуляторе».
    Чтобы оставить заявку, нажмите «📝 Оставить заявку».
btn-nasiya-apply = 📝 Оставить заявку
btn-nasiya-calc = 🧮 Калькулятор
nasiya-calc-ask =
    🧮 <b>Калькулятор рассрочки</b>

    💰 Напишите цену товара в сумах — я посчитаю ежемесячный платёж по каждому сроку.
    Например: 5 000 000 или 5 млн
nasiya-calc-title = 🧮 <b>Калькулятор</b>
nasiya-calc-pick = 📅 Выберите срок, чтобы увидеть график платежей 👇
nasiya-calc-plan =
    🗓 <b>График платежей на { $months } мес.</b>
    📈 Наценка: { $percent }% — { $markup } сум
    🧮 Итого: <b>{ $total } сум</b>
nasiya-calc-row = { $n }-й мес. — { $sum } сум
nasiya-calc-note = ℹ️ Расчёт примерный. Точные условия подтвердит продавец.
btn-nasiya-calc-apply = 📝 Оформить заявку по этому расчёту
nasiya-line-product = 📦 Товар: <b>{ $product }</b>
nasiya-line-amount = 💰 Цена: <b>{ $amount } сум</b>
nasiya-line-down = 💵 Первоначальный взнос: <b>{ $down }</b>
nasiya-line-rest = 🧾 В рассрочку: <b>{ $rest } сум</b>
nasiya-down-sum = { $sum } сум
nasiya-down-none = нет
nasiya-ask-down =
    💵 Будет первоначальный взнос?
    Напишите сумму в сумах (например: 1 000 000) или нажмите «➡️ Без первоначального взноса».
nasiya-ask-down-min =
    💵 Первоначальный взнос — не меньше <b>{ $min } сум</b> ({ $percent }%).
    Напишите сумму в сумах или нажмите кнопку ниже.
btn-nasiya-no-down = ➡️ Без первоначального взноса
btn-nasiya-min-down = 💵 { $min } сум (минимум)
btn-nasiya-change-down = 💵 Изменить первоначальный взнос
nasiya-down-invalid = ⚠️ Напишите сумму цифрами, например: 1 000 000. Без взноса — 0.
nasiya-down-min = ⚠️ Первоначальный взнос должен быть не меньше { $min } сум.
nasiya-down-max = ⚠️ Первоначальный взнос должен быть меньше цены товара ({ $amount } сум).
nasiya-min-down-note = 💵 Первоначальный взнос — не меньше { $percent }% от цены.
nasiya-ask-product =
    💳 <b>Рассрочка</b>

    📦 Какой товар хотите взять в рассрочку? Напишите название.
    Например: iPhone 15 Pro 256GB
nasiya-ask-amount =
    📦 Товар: <b>{ $product }</b>

    💰 Напишите цену товара в сумах.
    Например: 5 000 000
nasiya-amount-invalid = ⚠️ Напишите цену цифрами, например: 5 000 000
nasiya-amount-min = ⚠️ Рассрочка — от { $min } сум. Напишите другую сумму.
nasiya-amount-max = ⚠️ Максимальная сумма рассрочки — { $max } сум. Напишите другую сумму.
nasiya-choose-term =
    { $head }

    📅 На сколько месяцев? Выберите срок:

    { $table }
nasiya-term-line = ▫️ { $months } мес. — <b>{ $monthly } сум</b> в месяц
btn-nasiya-term = 📅 { $months } мес.
btn-nasiya-change-amount = ✏️ Изменить цену
nasiya-summary =
    💳 <b>Расчёт рассрочки</b>

    📦 Товар: <b>{ $product }</b>
    💰 Цена: { $amount } сум
    💵 Первоначальный взнос: { $down }
    🧾 В рассрочку: { $rest } сум
    📅 Срок: { $months } мес.
    📈 Наценка: { $percent }% — { $markup } сум
    🧮 Итого: <b>{ $total } сум</b>
    🗓 Ежемесячно: <b>{ $monthly } сум</b> × { $months } мес.
    📞 Телефон: { $phone }

    После подтверждения заявка уйдёт продавцам.
btn-nasiya-change-term = 📅 Изменить срок
nasiya-plan-changed = Условия срока изменились — проверьте расчёт ещё раз.
nasiya-sent = ✅ Ваша заявка на рассрочку <b>#{ $id }</b> принята! Скоро продавцы свяжутся с вами.
nasiya-cancelled = ❌ Заявка на рассрочку отменена.
nasiya-send-error = Не удалось отправить заявку. Админ уведомлён, попробуйте позже.
nasiya-duplicate = Эта заявка уже отправлена за последние 24 часа. Дождитесь ответа продавцов.
my-nasiya-title = 💳 Заявки на рассрочку
my-nasiya-line = { $months } мес. · { $monthly } сум в месяц
btn-cancel-nasiya = ❌ Отменить рассрочку #{ $id }
nasiya-channel-order =
    💳 <b>Рассрочка #{ $id }</b>

    📦 <b>{ $product }</b>
    💰 Цена: { $amount } сум
    💵 Первоначальный взнос: { $down }
    📅 Срок: { $months } мес. (наценка { $percent }%)
    💵 Итого: { $total } сум
    🗓 Ежемесячно: { $monthly } сум
    📞 { $phone }
    👤 { $client } · ID: <code>{ $userId }</code>
nasiya-channel-cancelled = ❌ Клиент отменил заявку на рассрочку
