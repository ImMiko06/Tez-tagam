# Tez Tagam Project Brief

## Goal

Provide a food delivery website where a customer can select menu items, submit a delivery order, and follow its progress. Restaurant staff have a restaurant-scoped order board. Couriers update delivery status, and administrators manage catalog records and accounts.

## Main customer flow

1. Browse restaurants and dishes, or search and filter the menu.
2. Add dishes to a basket and review the amount due.
3. Enter a name, phone number, and delivery address.
4. Sign in, place a cash-on-delivery order and receive an order ID.
5. Track the order in the customer account as the restaurant and courier update progress.

## Restaurant flow

1. Sign in to the restaurant portal and review orders for the assigned restaurant.
2. Start preparing an order and mark it ready for pickup.
3. The assigned courier claims the order, marks it on the way and delivered. The restaurant may cancel only within the allowed status transitions.

## Implemented acceptance criteria

- Menu data and prices are served from the application backend.
- Basket quantity and amount update as items are added or removed.
- The server validates menu item IDs and quantities and calculates the total from its menu data.
- A placed order and its items/status history are stored in PostgreSQL with timestamps.
- Customers can view only their own orders.
- Restaurant staff can read orders for their assigned restaurant and update statuses using server-side transition rules.
- Admins can manage catalog items, restaurants, couriers, and restaurant staff through `/admin.html`.
- Search covers dishes, restaurants, and role-authorized orders.
- Catalog API supports RU/KK/EN fields and fallback to Russian.

## Current scope limits

Restaurant staff, customers, couriers, and admins use signed role tokens. The restaurant workspace is restricted to the staff member’s assigned restaurant. Checkout records cash-on-delivery orders only. It does not process payments, notify real couriers, or integrate with real restaurant inventory. The demo does not include payment processing, push notifications, or real courier dispatch.


## Реализация ролей, локализации и поиска (обновление)

Проект включает роли customer, courier, restaurant и admin. Заказы ресторана ограничены рестораном сотрудника; общие списки заказов доступны только restaurant/admin. Статусы проверяются серверной матрицей переходов. Админ-панель `/admin.html` управляет каталогом, заказами, курьерами и сотрудниками. Каталог поддерживает поля EN/KK и API-параметр `lang`; при отсутствии перевода используется русское значение. Поиск API охватывает блюда, рестораны и авторизованные заказы. Переводы демонстрационные и требуют проверки носителем языка.
