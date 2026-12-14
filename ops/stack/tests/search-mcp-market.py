"""Повтор compare_prices с замещёнными источниками. Запуск только в песочнице по протоколу 185."""
import asyncio
import hashlib
import json
import sys
import time
from importlib.metadata import version

started = time.monotonic()
sys.path.insert(0, '/deps')
if not sys.flags.isolated or version('ru-marketplace-mcp') != '3.0.2':
    raise RuntimeError('Нужны изолированный Python 3.12+ и ru-marketplace-mcp 3.0.2')

from compare_connector import server
from compare_connector.models_output import MarketOffer


def make_offer(card):
    return MarketOffer(
        source=card['source'], product_id=card['sku'], url=card['url'],
        title=card['title'], seller=card['seller'], price_rub=card['price'],
        price_kind='regular', price_with_subscription_rub=card.get('conditionalPrice'),
        in_stock=card['available'],
    )


def identity(item):
    return (
        item.source, item.product_id, item.url, item.title, item.seller,
        item.price_rub, item.in_stock, item.price_with_subscription_rub,
    )


def source_fixture(items):
    async def read(_query, limit):
        return items[:limit]
    return read


async def run():
    print('ready_ms', round((time.monotonic() - started) * 1000), flush=True)
    print('id,sha256,returned_order,preferred,mcp_ms,body_bytes', flush=True)
    for line in sys.stdin:
        row = json.loads(line)
        offers = [make_offer(card) for card in row['offers']]
        stores = list(dict.fromkeys(offer.source for offer in offers))
        assert set(stores) <= {'ozon', 'wildberries', 'yandex_market'}
        server._SEARCH_IMPLS = {
            name: source_fixture([offer for offer in offers if offer.source == name])
            for name in stores
        }
        keys = [identity(offer) for offer in offers]
        before = time.monotonic()
        result = await server.compare_prices(
            query=row['query'], sources=stores, per_source_limit=4, eur_rub_rate=100.0,
        )
        elapsed_ms = round((time.monotonic() - before) * 1000, 2)
        assert result.complete
        order = [keys.index(identity(offer)) for offer in result.offers]
        assert sorted(order) == list(range(len(offers)))
        rank = keys.index(identity(result.cheapest_comparable)) if result.cheapest_comparable else -1
        print(
            row['id'], hashlib.sha256(line.strip().encode()).hexdigest(),
            ' '.join(map(str, order)), rank, elapsed_ms, len(result.model_dump_json().encode()),
            sep=',', flush=True,
        )


asyncio.run(run())
