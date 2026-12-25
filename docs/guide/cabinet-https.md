# Публичный адрес сайта и VK Hosting

[Все разделы](index.md)

Сайт и API можно открыть на одном адресе [Tailscale Funnel](#сайт-и-вход-через-vk-id-на-funnel). Файлы мини-приложения остаются на VK Hosting. [Настройки кабинета в Docker](cabinet.md#кабинет-владельца-в-docker)

## HTTPS для мобильного мини-приложения

| Что настраиваете | Какой адрес использовать |
| --- | --- |
| Сайт и вход VK ID | `WEB_ORIGIN` и [адрес возврата](cabinet.md#кабинет-владельца-в-docker) |
| Старт приложения в VK | Назначенная VK Hosting точка входа `index.html` для выбранного режима |
| Разрешённые источники запросов к API | `WEB_MINI_ORIGIN` и при необходимости `WEB_MINI_DEV_ORIGIN`, каждый без пути и завершающего слеша |
| API для клиента на VK Hosting | `VITE_CABINET_API_ORIGIN` при сборке мини-приложения |

Обновление контейнера `cabinet` меняет сайт и API. Уже опубликованные файлы VK Hosting и их адреса при этом сохраняются. Для отдельного выпуска в VK используйте `MINI_APPS_ACCESS_TOKEN` из локального корневого `.env`. Подписанный запуск проверяется ключом `VK_MINI_APP_SECRET`. Оба ключа остаются вне клиентской сборки.

В VK на компьютере и телефоне интерфейс загружается с VK Hosting. Его запросы к API идут через Tailscale Funnel. На iPhone достаточно приложения VK. Для обычного сайта адрес входа через VK ID задаётся отдельно в `WEB_ORIGIN`. [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel)

На сервере поместите официальные `tailscale` и `tailscaled` в `~/.local/lib/awesome-cabinet-api/`. Следующие команды запускают службу от имени пользователя, привязывают устройство к аккаунту и открывают путь `/api` на порту кабинета.

```sh
install -d -m 700 ~/.local/state/awesome-cabinet-api
install -Dm644 ops/systemd/awesome-cabinet-api-https.service ~/.config/systemd/user/awesome-cabinet-api-https.service
systemctl --user daemon-reload
systemctl --user enable --now awesome-cabinet-api-https.service
cabinet_tailscale() {
  "$HOME/.local/lib/awesome-cabinet-api/tailscale" --socket="$XDG_RUNTIME_DIR/awesome-cabinet-api/tailscaled.sock" "$@"
}
cabinet_tailscale up --hostname=penek-cabinet-api --accept-dns=false --accept-routes=false
cabinet_tailscale funnel --bg --set-path=/api http://127.0.0.1:5173/api
cabinet_tailscale funnel status
```

При первой настройке подтвердите устройство и включение Funnel в аккаунте Tailscale. Для запуска до входа пользователя в систему включите для него linger в systemd. Публичный запрос к `/api/access` без сессии должен вернуть HTTP 401 с JSON. [Команды Funnel](https://tailscale.com/docs/reference/tailscale-cli/funnel)

Для выпуска VK Mini Apps задайте `VITE_CABINET_API_ORIGIN` равным публичному HTTPS-адресу Funnel без пути и выполните `npm run web:build`. Опубликуйте содержимое `web/dist` с точкой входа `index.html` для `web`, `mvk` и `mobile` в основном режиме и в режиме разработки. Если совместная загрузка вернула ошибку 22 без созданной версии, выпустите их отдельно. Сначала задайте `MINI_APPS_ENVIRONMENT=dev` и обновите адрес разработки, затем `MINI_APPS_ENVIRONMENT=production` и обновите основной адрес. В сведениях VK Hosting о каждом размещении проверьте назначенный адрес. Перенесите основной адрес без пути в `WEB_MINI_ORIGIN`, отдельный адрес разработки — в `WEB_MINI_DEV_ORIGIN`, затем пересоздайте сервис `cabinet`. В разделе «Размещение» сверьте назначения для ПК, мобильного браузера, Android и iOS, включая режим тестовой группы, если он включён. С каждого выданного адреса проверьте доступ к API. [Размещение Mini Apps](https://github.com/VKCOM/vk-miniapps-deploy)

Если при отдельной загрузке VK возвращает 22 (`failed to create hosting task`) или 15 (`invalid file`), сначала проверьте, появилась ли новая версия. Если номер не выдан и в панели новой версии нет, можно передать готовый ZIP через `bundleFile` в `vk-hosting-config.json`. В корне архива должны лежать `index.html` и каталог `assets/`. При [выпуске 230](../reviews/230-owner-chat-controls.md#выпуск-по-отдельному-поручению-владельца) прошёл архив с обычными файлами без отдельных записей каталогов. Перед повторной загрузкой сверьте содержимое архива с текущей сборкой.

Образ Docker обновляет сайт. VK загружает статические файлы выпуска, назначенного для соответствующей платформы. При проверке сопоставьте его `index.html` и файлы `assets/` с мобильной сборкой. Затем проверьте запрос к API с адреса этого выпуска. Сервер проверяет подпись параметров входа с помощью `VK_MINI_APP_SECRET`. Для загрузки файлов официальный инструмент размещения использует сохранённое разрешение VK Deploy или переменную окружения `MINI_APPS_ACCESS_TOKEN`. В рабочей установке `VK_MINI_APP_ID`, `VK_MINI_APP_SECRET` и `MINI_APPS_ACCESS_TOKEN` сохранены в корневом `.env` проекта с правами `0600`. Для повторного выпуска передайте процессу VK Deploy значение `MINI_APPS_ACCESS_TOKEN` из этого файла. [VK Mini Apps Deploy](https://github.com/VKCOM/vk-miniapps-deploy)

## Сайт и вход через VK ID на Funnel

Если на узле уже настроен [Funnel для API](#https-для-мобильного-мини-приложения), добавьте сайт к существующему адресу. Повторная регистрация устройства и публикация Mini Apps не нужны. Сначала сохраните вывод `funnel status`, прежний адрес сайта и доверенный адрес возврата VK ID. Убедитесь, что корневой путь свободен и локальный порт принадлежит только кабинету. Для установки со стандартным портом выполните следующие команды.

```sh
cabinet_tailscale() {
  "$HOME/.local/lib/awesome-cabinet-api/tailscale" --socket="$XDG_RUNTIME_DIR/awesome-cabinet-api/tailscaled.sock" "$@"
}
cabinet_tailscale funnel status
cabinet_tailscale funnel --bg --set-path=/ http://127.0.0.1:5173
cabinet_tailscale funnel status
```

1. Сверьте маршруты `/` и `/api`. Проверьте с нового адреса главную страницу, ресурсы `/assets/` и страницу `/auth/return`. Без сессии `GET /api/access` должен вернуть 401. Открытие страницы входа ещё не подтверждает настройку VK ID.
2. В [кабинете VK ID](https://id.vk.ru/about/business/go) выберите Web-приложение с номером из `VK_ID_CLIENT_ID`. В базовом домене укажите имя узла из `funnel status` без протокола. В доверенных Redirect URL укажите его полный HTTPS-адрес с путём `/auth/return`. Если возможно, до проверки сохраните также прежние значения.
3. Когда VK ID принимает новый адрес возврата, задайте в корневом `.env` значение `WEB_ORIGIN` с `https://`, без пути и завершающего слеша. В действующем проекте Compose примените изменение только к `cabinet` с прежним образом и томом сессий. Сохраните `WEB_MINI_ORIGIN` и `WEB_MINI_DEV_ORIGIN`. На новом домене нужно заново войти в браузере.
4. Проверьте `/healthz` и `/readyz`, открытие сайта в чистом браузере и переход к VK ID. Сверьте адрес возврата и доступ к API с обоих размещений VK Hosting. После переключения с Tuna остановите прежнюю службу командой `systemctl --user disable --now awesome-cabinet-https.service`. Служба `awesome-cabinet-api-https.service` обслуживает и сайт, и API.

Для возврата восстановите прежние настройки Web-приложения и HTTPS-туннель, затем верните `WEB_ORIGIN` и примените его только к `cabinet`. Чтобы снять с Funnel только добавленный маршрут сайта, выполните `cabinet_tailscale funnel --bg --set-path=/ http://127.0.0.1:5173 off`. Проверьте сохранение маршрута `/api` и ответ 401 без сессии. Общий сброс Funnel прервёт работу Mini Apps. [Управление маршрутами Funnel](https://tailscale.com/docs/reference/tailscale-cli/funnel)

## Постоянный HTTPS через Tuna

Этот вариант позволяет сохранить отдельный адрес сайта для возврата к прежней конфигурации.

Поместите официальный клиент Tuna в `~/.local/lib/awesome-cabinet/tuna` и выполните `~/.local/lib/awesome-cabinet/tuna login` от имени пользователя службы. В разделе «Домены» аккаунта скопируйте полное имя с меткой «Бесплатный». В файле `~/.config/awesome-personal/cabinet-tunnel.env` укажите это имя после `CABINET_TUNNEL_DOMAIN=`. Если кабинет слушает другой порт хоста, укажите в том же файле `CABINET_PORT`. [Установка клиента](https://tuna.am/docs/guides/install/) · [Постоянный поддомен и первый вход из браузера](https://tuna.am/docs/tunnels/http/)

```sh
install -Dm644 ops/systemd/awesome-cabinet-https.service ~/.config/systemd/user/awesome-cabinet-https.service
systemctl --user daemon-reload
systemctl --user enable awesome-cabinet-https.service
systemctl --user restart awesome-cabinet-https.service
```

Служба передаёт запросы на локальный порт кабинета с выключенным инспектором. Откройте публичный сайт и проверьте загрузку интерфейса. При первом посещении на бесплатном тарифе Tuna показывает свою страницу перехода. Укажите HTTPS-адрес в `WEB_ORIGIN` и пересоздайте только `cabinet`. В настройках VK ID добавьте выданное имя как базовый домен и HTTPS-адрес с путём `/auth/return` как доверенный адрес возврата. [Настройки входа](cabinet.md#локальный-кабинет-владельца)

Для входа из VK откройте `https://vk.com/app<ID>` или `https://m.vk.com/app<ID>`, подставив числовой `VK_MINI_APP_ID`. В настройках мини-приложения включите запуск по ссылке. Для веб-версии VK используйте `index.html` на VK Hosting. Первое посещение сайта на Tuna может требовать подтверждения до инициализации VK Bridge. [Запуск мини-приложения](https://github.com/VKCOM/vk-mini-apps-course-frontend) · [HTTP-туннели Tuna](https://tuna.am/docs/tunnels/http/)
