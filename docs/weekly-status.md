# Current Product Status

Tez Tagam has a customer website, a restaurant board, and a courier account flow. The Node.js/Express server validates orders and stores customers, restaurants, dishes, orders, items, couriers, and status history in PostgreSQL. Customers can register and view their ID and order history; couriers can claim ready orders and update delivery status.

The catalogue includes twelve example restaurants in Almaty and 58 menu items. Menu data is a project seed and does not update automatically from restaurant listings.

The project is prepared for Vercel deployment with a hosted PostgreSQL connection, but has not yet been published. The restaurant board now requires staff sign-in and filters orders by the assigned restaurant; payments, live dispatch, and restaurant integrations are not connected.


## Обновление на 08.12.2026

**Реализовано в коде:** серверная проверка ролей и переходов статусов; вход администратора и сотрудников ресторанов с блокировкой после 5 ошибок; ограничение заказов по владельцу/ресторану; базовая CRUD-админка; журналирование CRUD каталога; локализованные поля каталога и API `lang`; параметризованный поиск; удаление пароля курьера из HTML; документация и сценарий демо.

**Требует проверки окружения:** полный прогон PostgreSQL, реальный сценарий заказа с четырьмя ролями, Vercel deployment и ручная проверка всех переводов носителем казахского языка.
