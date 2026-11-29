# Push-уведомления «Мой Зикр Pro»

GitHub Pages не запускает фоновые задачи. Эта Edge Function рассчитывает локальное время Фаджра и Магриба для каждого устройства и отправляет Web Push, даже когда сайт закрыт.

## 1. Подготовить Supabase

1. Открой SQL Editor в проекте `npuzokbkpkabsccxazkq`.
2. Выполни содержимое `supabase/schema.sql`.
3. Установи Supabase CLI и войди в аккаунт:
   ```sh
   npm install -g supabase
   supabase login
   supabase link --project-ref npuzokbkpkabsccxazkq
   ```
4. Создай VAPID-пару на своём компьютере:
   ```sh
   npx web-push generate-vapid-keys
   ```
   Не публикуй приватный ключ и не добавляй его в GitHub.
5. Добавь секреты (значения подставь из своей VAPID-пары):
   ```sh
   supabase secrets set VAPID_PUBLIC_KEY="ТВОЙ_PUBLIC_KEY"
   supabase secrets set VAPID_PRIVATE_KEY="ТВОЙ_PRIVATE_KEY"
   supabase secrets set VAPID_SUBJECT="mailto:ТВОЙ_EMAIL"
   supabase secrets set PUSH_CRON_SECRET="ДЛИННЫЙ_СЛУЧАЙНЫЙ_СЕКРЕТ"
   ```
6. Разверни функцию:
   ```sh
   supabase functions deploy push --no-verify-jwt
   ```

## 2. Запуск каждую минуту

Создай Scheduled Trigger / Cron в Supabase, который каждую минуту делает POST на:

`https://npuzokbkpkabsccxazkq.supabase.co/functions/v1/push`

Заголовки:
- `Content-Type: application/json`
- `x-cron-secret:` значение `PUSH_CRON_SECRET`

Тело:
```json
{"action":"dispatch"}
```

Проверить функцию вручную можно таким же POST-запросом. Не добавляй service_role key в браузер или репозиторий.

## 3. Клиент

В приложении пользователь нажимает «Включить автоматические уведомления» — браузер запросит разрешение на уведомления и геолокацию. Для каждого устройства создаётся отдельная подписка. На iPhone/iPad требуется iOS/iPadOS 16.4+ и установка приложения через Safari → Поделиться → На экран «Домой».

## Важные ограничения

- Устройство должно хотя бы один раз разрешить уведомления и передать координаты.
- На iPhone/iPad Web Push работает для установленного на экран «Домой» веб-приложения.
- Если телефон выключен или нет сети, мгновенная доставка невозможна; push может прийти позже, пока подписка действительна.
- Расчёт времени молитв через AlAdhan; результат желательно сверять с расписанием местной мечети.
- Координаты используются для расчёта молитв и хранятся в таблице подписок. Таблица закрыта RLS и доступна только Edge Function через service role.
