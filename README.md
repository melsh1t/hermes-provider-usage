# Provider Usage для Hermes Agent

Плагин показывает **балансы и расход за день** на провайдерах [polza.ai](https://polza.ai) и [routerai.ru](https://routerai.ru) прямо в статус-баре Hermes Desktop.

```
polza ₽32.24 · r-ai ₽164.87          ← чип в статус-баре (справа внизу)
```

При наведении — подробности: расход с начала суток по каждому провайдеру и время последнего обновления.

```
polza   ₽32.24  −₽1.50 сегодня
r-ai    ₽164.87
обновлено в 02:03 · 5 мин назад
```

## Как устроен

| Часть | Где живёт | Что делает |
|---|---|---|
| Бэкенд | `~/.hermes/plugins/provider-usage/` (на машине **шлюза**) | раз в 30 сек опрашивает `polza.ai/api/v2/balance` и `routerai.ru/api/v1/credits`, считает расход за день, хранит снимок дня в `data/state.json` |
| UI | `~/.hermes/desktop-plugins/provider-usage/plugin.js` (на машине **десктоп-клиента**) | чип в статус-баре, опрашивает бэкенд раз в минуту через `ctx.rest` |

Ключи API нигде не хранятся в коде — бэкенд берёт их из переменных окружения `HERMES_CUSTOM_POLZA_AI_*_API_KEY` / `HERMES_CUSTOM_ROUTERAI_*_API_KEY` (создаются Hermes при добавлении кастомного провайдера) или читает их из `~/.hermes/.env`.

## Установка

### 1. Бэкенд — на машине, где работает шлюз (VPS)

```bash
# скопировать папку provider-usage/ в ~/.hermes/plugins/
cp -r provider-usage ~/.hermes/plugins/

# включить python-половину (если plugins.enabled уже есть — добавьте в список)
hermes config set plugins.enabled '["provider-usage"]'

# перезапустить шлюз
hermes gateway restart
```

### 2. UI — на машине, где стоит Desktop-клиент

```bash
mkdir -p ~/.hermes/desktop-plugins/provider-usage
cp provider-usage/desktop/plugin.js ~/.hermes/desktop-plugins/provider-usage/plugin.js
```

Затем в клиенте: ⌘K → **Reload desktop plugins**. Чип появится через пару секунд.

Windows: путь `%USERPROFILE%\.hermes\desktop-plugins\provider-usage\plugin.js`.

### 3. Проверка

Если чип показывает `₽ --` — наведите на него: тултип покажет ошибку. Типовые причины:

- шлюз не перезапущен после включения плагина;
- ключей нет в `.env` — проверьте: `grep -i 'POLZA\|ROUTERAI' ~/.hermes/.env`.

## Настройка порогов

В начале `desktop/plugin.js` — с этой границы чип плавно краснеет, у нижней полностью красный с ⚠:

```js
const WARN_FROM = 500 // ₽: с этого значения начинается покраснение
const RED_AT = 100    // ₽: на этом и ниже цвет полностью красный + ⚠
```

Цвет считается через `color-mix(in srgb, var(--ui-text-tertiary), red N%)`, поэтому работает и в светлой, и в тёмной теме. Порог общий для обоих провайдеров (полоска краснеет у каждого своя, по его балансу).

После правки: ⌘K → **Reload desktop plugins** (или просто сохраните файл — обычно подхватывается само).

## Нюансы

- «Расход за сегодня» считается от снимка баланса на начало суток **по времени машины шлюза**. В день установки плагина цифра будет занижена — точность наберётся со следующих суток.
- Пополнение баланса перебазирует снимок: расход дня считается с момента пополнения.
- Файл состояния `data/state.json` можно удалить в любой момент — он пересоздастся.

## Требования

- Hermes Agent ≥ 0.22.5 (desktop-клиент + шлюз)
- API-ключи polza.ai и routerai.ru, добавленные как кастомные провайдеры в Hermes

## Лицензия

MIT. Проект не аффилирован с polza.ai и routerai.ru.
