"""Закрытый интерфейс SearXNG. Порт заранее привязан к loopback в launcher.c."""
import logging
import os
import secrets
import sys
import threading

sys.path.insert(0, "/opt/searxng")
os.environ["SEARXNG_SECRET"] = secrets.token_hex(32)
logging.disable(logging.CRITICAL)
threading.stack_size(1024 * 1024)

from searx.webapp import app
from searx.engines import engines
from werkzeug.serving import make_server
from werkzeug.wrappers import Request, Response

# Эти два поисковика перечислены в уведомлении участникам. Обновление
# стандартной конфигурации не должно добавить другого получателя.
if not engines or set(engines) - {"bing", "yandex"}:
    raise SystemExit(1)
slots = threading.BoundedSemaphore(4)
sites = ("site:ozon.ru ", "site:wildberries.ru ", "site:market.yandex.ru ", "site:avito.ru ")
pages = {str(i) for i in range(1, 11)}


def local(environ, start_response):
    request = Request(environ)
    if request.path == "/healthz" and request.method == "GET":
        return Response("OK")(environ, start_response)
    if (
        request.method != "POST"
        or request.path != "/search"
        or request.query_string
        or request.mimetype != "application/x-www-form-urlencoded"
        or not 0 < (request.content_length or 0) <= 8192
    ):
        return Response(status=404)(environ, start_response)
    if not slots.acquire(blocking=False):
        return Response(status=503)(environ, start_response)
    try:
        # Передаём только разрешённые поля. Заголовки прокси и cookies не наследуются.
        form = request.form
        if (set(form) != {"format", "q", "pageno", "language"}
                or form["format"] != "json" or form["language"] != "ru-RU"
                or form["pageno"] not in pages
                or not form["q"].startswith(sites)
                or ":" in form["q"][5:]
                or len(form["q"]) > 290
                or not form["q"].isprintable()):
            return Response(status=400)(environ, start_response)
        clean = Request.from_values(path="/search", method="POST", data=form.to_dict(),
                                    base_url="http://127.0.0.1:8888/")
        clean.environ["REMOTE_ADDR"] = "127.0.0.1"
        return app(clean.environ, start_response)
    finally:
        slots.release()


server = make_server("127.0.0.1", 8888, local, threaded=True, fd=3)
os.close(3)
server.serve_forever()
