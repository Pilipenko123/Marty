# Подключить Qwen к SEGA-CHAT

Инструкция для владельца SEGA-CHAT. Интеграция использует **официальный API Alibaba Cloud Model Studio**, а не веб-сайт `chat.qwen.ai`. Все запросы с текстом диалога отправляются Alibaba Cloud; это не сквозное шифрование SEGA-CHAT.

> **Не считайте API бесплатным только потому, что веб-чат бесплатен.** Перед первым сообщением проверьте в Model Studio для выбранных модели и региона: бесплатная квота доступна, остаток больше нуля, и включён режим **Free Quota Only**. Если у выбранной модели/региона нет бесплатной квоты, не отправляйте запрос. После квоты платный pay-as-you-go может начаться автоматически, если ограничение провайдера не включено.

## 1. Подготовить Model Studio

1. Войдите в Alibaba Cloud Model Studio и выберите workspace и регион.
2. На странице бесплатных квот проверьте, что выбранной Qwen-модели действительно выделена квота и она ещё не исчерпана/не просрочена. Бесплатные квоты зависят от модели и региона и не гарантированы каждому аккаунту.
3. Для **каждой** модели, которую собираетесь выбирать в SEGA-CHAT, включите у провайдера **Free Quota Only** (остановка вызовов после исчерпания бесплатной квоты). Это настройка Alibaba Cloud, не переключатель SEGA-CHAT. Если провайдер не показывает её или квоты нет — остановитесь и не настраивайте отправку.
4. Создайте API key именно в том регионе, где включили модель/квоту. Регион ключа обязан совпадать с endpoint.

Ссылки провайдера:

- [Создание API key](https://help.aliyun.com/en/model-studio/get-api-key)
- [OpenAI-совместимые вызовы Qwen и региональные endpoints](https://help.aliyun.com/en/model-studio/compatibility-of-openai-with-dashscope)
- [Регионы и endpoints](https://help.aliyun.com/en/model-studio/regions)
- [Квоты и управление расходами](https://help.aliyun.com/en/model-studio/bill-query-and-cost-management)

## 2. Добавить серверные настройки

На VPS откройте серверный файл окружения редактором (не отправляйте ключ в чат, не вставляйте его в код и не коммитьте `.env`):

```bash
sudoedit /opt/sega-chat/.env
```

Добавьте, подставив свой ключ и **endpoint того же региона**, что и ключ:

```dotenv
DASHSCOPE_API_KEY=ВСТАВЬТЕ_СЕКРЕТНЫЙ_КЛЮЧ
QWEN_API_BASE_URL=https://dashscope-intl.aliyuncs.com
QWEN_FREE_QUOTA_ONLY=1
```

Примеры `QWEN_API_BASE_URL`:

- Singapore: `https://dashscope-intl.aliyuncs.com` (значение по умолчанию)
- China (Beijing): `https://dashscope.aliyuncs.com`
- US (Virginia): `https://dashscope-us.aliyuncs.com`
- Для workspace-specific endpoint используйте API Host из консоли, например `https://<workspace-id>.ap-southeast-1.maas.aliyuncs.com`.

Укажите только origin/host, без `/compatible-mode/v1`. Для workspace endpoint региональный суффикс должен соответствовать ключу. Не меняйте `QWEN_FREE_QUOTA_ONLY=1`, пока не включили и не проверили одноимённую защиту на стороне Model Studio.

`QWEN_FREE_QUOTA_ONLY=1` — дополнительная блокировка в SEGA-CHAT: без неё сервер не отправит chat completion. Этот флаг **не включает** настройку Alibaba Cloud за вас и сам по себе не гарантирует бесплатность.

## 3. Обновить программу на VPS

Сначала текущая версия `pkg3-160` должна быть влита в `main`. Затем, на VPS, от root запустите штатный установщик-обновление:

```bash
curl -fsSL https://raw.githubusercontent.com/Pilipenko123/Marty/main/sega-chat/cloud-vps/setup.sh \
  -o /tmp/sega-setup.sh && sudo bash /tmp/sega-setup.sh
```

Установщик получает код из `main`, сохраняет существующий `/opt/sega-chat/.env` и данные в `/opt/sega-chat/data`, затем перезапускает службу. Если переменные Qwen уже внесены, повторно добавлять их не нужно. Если добавляете после обновления, сохраните `.env`, затем выполните:

```bash
sudo systemctl restart sega-chat
sudo systemctl --no-pager --full status sega-chat
```

При проблеме посмотрите журнал службы:

```bash
sudo journalctl -u sega-chat -n 80 --no-pager
```

## 4. Проверить в мессенджере

1. Войдите в SEGA-CHAT учётной записью администратора.
2. Откройте меню **«+» → «Чат с Qwen»**.
3. Выберите модель из списка. Если список не загрузился, проверьте endpoint, регион ключа и права workspace.
4. Перед отправкой каждого сообщения подтвердите запрос галочкой.

Если в консоли Alibaba Cloud нет доступной квоты, **не отправляйте сообщения** и не включайте API для этой модели. При выключенном `QWEN_FREE_QUOTA_ONLY` SEGA-CHAT заблокирует отправку независимо от наличия ключа. Все обращения к модели выполняются только после отдельного подтверждения в интерфейсе.

## Если что-то не работает

- **«API не настроен»** — проверьте наличие `DASHSCOPE_API_KEY` в `/opt/sega-chat/.env` и перезапустите `sega-chat`.
- **Ошибка авторизации/401** — обычно API key создан в другом регионе, чем `QWEN_API_BASE_URL`, или ключ отозван.
- **Модели не видны** — проверьте endpoint/регион и доступ выбранного workspace к Qwen; список можно перезагрузить кнопкой.
- **Отправка заблокирована настройкой** — проверьте `QWEN_FREE_QUOTA_ONLY=1` на сервере, но включайте его только после настройки Free Quota Only в консоли провайдера.
- **Квота закончилась/ошибка квоты** — не повторяйте запрос, пока не проверите остаток/срок квоты и Free Quota Only в Model Studio.

SEGA-CHAT не отправляет автоматические повторы платных запросов. Реальные вызовы Qwen API не выполняются тестами разработки.
