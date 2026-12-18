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
nasiya-ask-amount =
    💳 <b>Рассрочка</b>

    Я посчитаю предложения нескольких компаний рассрочки — вы выберете самое удобное.

    💰 Напишите цену товара в сумах.
    Например: 5 000 000 или 5 млн
nasiya-amount-invalid = ⚠️ Напишите цену цифрами, например: 5 000 000
nasiya-ask-down =
    💵 Будет первоначальный взнос?
btn-nasiya-has-down = 💵 Есть первоначальный взнос
nasiya-ask-down-sum =
    💵 Напишите сумму первоначального взноса в сумах.
    Например: 1 000 000
btn-nasiya-no-down = ➡️ Без первоначального взноса
nasiya-down-invalid = ⚠️ Напишите сумму цифрами, например: 1 000 000. Без взноса — 0.
nasiya-down-max = ⚠️ Первоначальный взнос должен быть меньше цены товара ({ $amount } сум).
nasiya-line-amount = 💰 Цена: <b>{ $amount } сум</b>
nasiya-line-down = 💵 Первоначальный взнос: <b>{ $down }</b>
nasiya-line-rest = 🧾 В рассрочку: <b>{ $rest } сум</b>
nasiya-down-sum = { $sum } сум
nasiya-down-none = нет
nasiya-offers-title = 💳 <b>Предложения рассрочки</b>
nasiya-company-title = 🏦 <b>{ $company }</b>
nasiya-term-line-total = ▫️ { $months } мес. — <b>{ $monthly } сум</b> в месяц (всего { $total } сум)
nasiya-company-min = ⚠️ В этой компании рассрочка от { $min } сум
nasiya-company-max = ⚠️ В этой компании рассрочка не больше { $max } сум
nasiya-company-down = ⚠️ Первоначальный взнос — не меньше { $min } сум
nasiya-offers-pick = 👆 Нажмите «✅ Подтвердить» под понравившейся компанией — заявка уйдёт в эту компанию, с вами свяжутся и согласуют срок.
btn-nasiya-confirm = ✅ Подтвердить
nasiya-offers-skipped = Не подошли:
nasiya-offers-none = 😔 С такой ценой и взносом подходящих предложений нет. Попробуйте изменить взнос или цену.
btn-nasiya-change-down = 💵 Изменить первоначальный взнос
btn-nasiya-change-amount = ✏️ Изменить цену
nasiya-company-gone = Эта компания сейчас не принимает заявки — выберите другую.
nasiya-terms-subtitle = 📋 <b>Условия:</b>
nasiya-terms-list = 📅 <b>Сроки:</b>
nasiya-schedule-row = { $n }-й мес. — { $sum } сум
nasiya-sent = ✅ Ваша заявка на рассрочку <b>#{ $id }</b> отправлена в «{ $company }»! Скоро с вами свяжутся.
nasiya-cancelled = ❌ Заявка на рассрочку отменена.
nasiya-send-error = Не удалось отправить заявку. Админ уведомлён, попробуйте позже.
my-nasiya-title = 💳 Заявки на рассрочку
my-nasiya-line = 🏦 { $company } · { $months } мес. · { $monthly } сум в месяц
my-nasiya-line-terms = 🏦 { $company } · { $months } мес.
btn-cancel-nasiya = ❌ Отменить рассрочку #{ $id }
nasiya-channel-order =
    💳 <b>Заказ в рассрочку #{ $id }</b> · { $company }

    💰 Цена: { $amount } сум
    💵 Первоначальный взнос: { $down }
    🧾 В рассрочку: { $rest } сум
    📅 Срок: { $months } мес. (наценка { $percent }%)
    🗓 Ежемесячно: { $monthly } сум
    🧮 Всего: { $total } сум

    📊 График платежей:
    { $schedule }

    📞 { $phone }
    👤 { $client } · ID: <code>{ $userId }</code>
nasiya-channel-term = ▫️ { $months } мес. (наценка { $percent }%) — { $monthly } сум в месяц, всего { $total } сум
nasiya-channel-order-terms =
    💳 <b>Заказ в рассрочку #{ $id }</b> · { $company }

    💰 Цена: { $amount } сум
    💵 Первоначальный взнос: { $down }
    🧾 В рассрочку: { $rest } сум

    📅 Сроки (согласовать с клиентом):
    { $terms }

    📞 { $phone }
    👤 { $client } · ID: <code>{ $userId }</code>
nasiya-channel-cancelled = ❌ Клиент отменил заявку на рассрочку

## Trade In (оценка)
btn-tradein = 🔄 Trade In (оценка)
tradein-off = 🔄 Trade In сейчас недоступен. Попробуйте позже.
tradein-ask-product =
    🔄 <b>Trade In (оценка)</b>

    Оценим ваш старый товар — наши специалисты назовут цену и свяжутся с вами.

    📦 Напишите название товара.
    Например: iPhone 12 Pro 128GB, Samsung Galaxy S21
tradein-product-invalid = ⚠️ Название товара должно быть от { $min } до { $max } символов.
tradein-line-product = 📦 Товар: <b>{ $product }</b>
tradein-ask-condition =
    📝 Опишите состояние товара: царапины/сколы, состояние батареи, есть ли коробка и аксессуары, был ли в ремонте и т.д.
    Например: Идеальное состояние, батарея 87%, есть коробка и зарядка
tradein-condition-invalid = ⚠️ Опишите состояние от { $min } до { $max } символов.
tradein-current = Сейчас: <i>{ $value }</i>
tradein-ask-photos =
    🖼 Отправьте фото товара (необязательно, до { $max } шт.) — с фото оценка точнее.
    Если фото нет — нажмите «⏭ Продолжить без фото».
tradein-photos-got = ✅ Получено фото: { $n }. Можете отправить ещё (до { $max }) или нажмите «✅ Продолжить».
tradein-photos-full = ✅ Получено фото: { $n } — это максимум ({ $max }). Нажмите «✅ Продолжить».
tradein-photos-max = ⚠️ Можно отправить не больше { $max } фото. Нажмите «✅ Продолжить».
tradein-photos-hint = 🖼 Отправьте фото или нажмите кнопку ниже.
btn-tradein-photos-done = ✅ Продолжить ({ $n } фото)
btn-tradein-photos-clear = 🗑 Удалить фото
btn-tradein-skip-photos = ⏭ Продолжить без фото
tradein-photo-early = 📦 Сначала напишите название товара, фото я попрошу позже.
tradein-photo-need-condition = 🖼 Фото сохранено. Теперь опишите состояние товара текстом.
tradein-photo-only = 🖼 Пожалуйста, отправьте фото как обычное изображение (photo), а не файл или видео.
tradein-confirm =
    Проверьте заявку:

    📦 Товар: <b>{ $product }</b>
    📝 Состояние: { $condition }
    🖼 Фото: { $photos }
    📞 Телефон: { $phone }
tradein-photos-count = { $n } шт.
tradein-photos-none = нет
btn-tradein-send = ✅ Отправить
btn-tradein-edit-product = ✏️ Изменить название
btn-tradein-edit-condition = 📝 Изменить состояние
btn-tradein-edit-photos = 🖼 Изменить фото
tradein-use-buttons = 👇 Чтобы отправить или изменить заявку, используйте кнопки.
tradein-sent = ✅ Ваша заявка Trade In <b>#{ $id }</b> принята! Наши специалисты оценят товар и свяжутся с вами.
btn-tradein-again = 🔄 Ещё Trade In
tradein-send-error = Не удалось отправить заявку. Админ уведомлён, попробуйте позже.
my-tradein-title = 🔄 Заявки Trade In
tradein-status-new = ⏳ Оценивается
tradein-status-cancelled = ❌ Отменена
tradein-status-failed = ⚠️ Не отправлена
btn-cancel-tradein = ❌ Отменить Trade In #{ $id }
tradein-cancelled = ❌ Заявка Trade In отменена.
tradein-channel =
    🔄 <b>Trade In #{ $id }</b>

    📦 Товар: <b>{ $product }</b>
    📝 Состояние: { $condition }
    🖼 Фото: { $photos }

    📞 { $phone }
    👤 { $client } · ID: <code>{ $userId }</code>
tradein-channel-cancelled = ❌ Клиент отменил заявку Trade In
