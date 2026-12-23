import type { SearchQuery } from './types';

// Словарь исходящего описания, а не распознавание намерения человека.
// Неизвестные надписи с фото (включая подписи и серийные номера) наружу не идут.
const categories = new Set(
  (
    'насос фильтр клапан датчик блок модуль двигатель мотор кран компрессор редуктор клемма ' +
    'аккумулятор батарейка адаптер переходник кабель провод разъем штекер зарядка зарядное устройство ' +
    'питания плата контроллер реле выключатель розетка удлинитель патрон лампа лампочка светильник светодиод ' +
    'лента фонарь инструмент дрель шуруповерт отвертка перфоратор ключ набор пила диск сверло крепление ' +
    'держатель кронштейн подставка крепеж подшипник деталь запчасть шланг трубка болт винт гайка ' +
    'смартфон телефон планшет ноутбук компьютер клавиатура мышь монитор наушники гарнитура колонка ' +
    'чехол стекло экран дисплей проектор принтер картридж роутер маршрутизатор модем телевизор часы ' +
    'камера видеокамера фотоаппарат объектив видеокарта процессор память накопитель флешка карта пульт ' +
    'пылесос робот вентилятор обогреватель чайник блендер кофеварка кофемашина холодильник миксер ' +
    'машина плита печь фен бритва щетка увлажнитель весы стиральная посудомоечная микроволновая ' +
    'сковорода кастрюля нож посуда кружка термос бутылка стакан тарелка контейнер крышка банка ' +
    'стол стул полка кресло шкаф диван кровать зеркало органайзер коврик подушка одеяло полотенце ' +
    'книга игрушка конструктор кукла фигурка игра пазл мяч велосипед самокат тренажер гантель ' +
    'автозапчасть шина колесо фара колодки свеча зажигания масло машина автомобиль ' +
    'куртка футболка рубашка платье брюки джинсы кроссовки обувь ботинки сумка рюкзак кошелек очки ' +
    'браслет кольцо серьги крем шампунь гель духи косметика мыло средство порошок ' +
    'продукт напиток пиво вода сок кофе чай шоколад конфеты протеин батончик корм ' +
    'квадратные круглые овальные прямоугольные спортивные ремешок ремешком браслетом ' +
    'смарт-часы смарт корпус корпусе в темном светлом черном серебристом тканевым текстильным нейлоновым ' +
    'зеленым синим красным коричневым белым серым черным кожаным металлическим силиконовым ' +
    'циркуляционный погружной воздушный водяной автомобильный настольная настольный электрический ' +
    'электронный беспроводная беспроводной спортивный протеиновое безалкогольное умная умные умный ' +
    'игровая игровой беспроводные светодиодная ручной портативный для с и из'
  ).split(' '),
);

const brands = new Set(
  (
    'grundfos wilo bosch makita dewalt metabo philips sony samsung apple xiaomi redmi huawei honor oppo realme nokia asus acer hp lenovo dell lg logitech jbl canon nikon panasonic dyson ' +
    'tefal braun miele indesit beko haier electrolux makita kitfort redmond polaris delonghi ' +
    'intel amd nvidia gigabyte msi kingston sandisk kingston tp-link d-link keenetic anker ugreen baseus ' +
    'lego nike adidas puma reebok newbalance asics casio garmin hansa siemens яндекс зубр ресанта интерскол'
  ).split(' '),
);
const variants = new Set(
  (
    'черный белый синий зеленый красный серый желтый розовый голубой оранжевый ' +
    'фиолетовый коричневый бежевый серебристый золотой прозрачный матовый глянцевый ' +
    'пластик металл сталь дерево стекло кожа силикон хлопок ткань текстиль нейлон тканевый текстильный нейлоновый ремешок корпус mini pro max ultra plus lite se gen usb usb-c type-c hdmi bluetooth ssd ddr4 ddr5 wifi'
  ).split(' '),
);

// Только публичное обозначение линейки. Произвольный короткий код не подтверждает модель.
const families = [
  /^(?:ups|alpha[12]?) [1-9]\d-\d{2}(?: (?:130|180))?$/iu,
  /^(?:gsr|gsb|gbh|gws|d[dh]f|d[ht]p|df|hp|hr) ?\d{1,4}(?:[- ]\d{1,3})?(?: [a-z]{1,3})?$/iu,
  /^(?:iphone|ipad|macbook|pixel|galaxy|redmi|poco|mi|thinkpad|ideapad|zenbook|airpods|watch|rtx|gtx|rx|ryzen|core i|g|mx|wh-|wf-|ps|v|x|a|s) ?(?:note |pro |[asxz])?\d{1,4}(?:xm\d|[ais]|t|fe|s)?(?: (?:pro|max|ultra|plus|lite|mini|se|ti|super|5g)){0,2}$/iu,
  /^(?:airpods|playstation|switch|macbook|station|станция|яндекс станция|echo|kindle|ipad)(?: (?:pro|max|mini|мини|макс|air|oled|lite|\d{1,2})){0,2}$/iu,
];
export function publicModel(model: string, brand?: string) {
  return (!brand || brands.has(brand)) && families.some((pattern) => pattern.test(model));
}
const units =
  /^(?:\d{1,4}(?:[.,]\d{1,2})? ?(?:в|вт|а|ма|мач|мм|см|м|мл|л|г|кг|гб|тб|гц|дюйм|дюймов|v|w|mah|gb|tb|hz|mm)|\d{1,2}\/\d{2,4}(?:gb|гб)?|usb-[ac]|type-c|hdmi|bluetooth|wifi|ssd)$/iu;
const keys = new Set([
  'category',
  'brand',
  'model',
  'variant',
  'specification',
  'scope',
  'inspect',
]);
const normalized = (s: string) => s.toLowerCase().replaceAll('ё', 'е');
function recognized(text: string, variants: ReadonlySet<string>, limit: number) {
  const words = normalized(text).split(' ');
  return words.length <= limit && words.every((word) => variants.has(word));
}

export function photoProductQuery(
  args: Record<string, unknown>,
  market?: string,
): SearchQuery | undefined {
  if (Object.keys(args).some((k) => !keys.has(k))) return;
  const { category, brand, model, variant, specification, scope } = args;
  if (
    scope !== 'web' &&
    scope !== 'ozon' &&
    scope !== 'wildberries' &&
    scope !== 'yandex_market' &&
    scope !== 'avito'
  )
    return;
  if (market && market !== scope) return;
  if (typeof category !== 'string' || !recognized(category, categories, 7) || category.length < 3)
    return;
  if (brand !== undefined && (typeof brand !== 'string' || !brands.has(normalized(brand)))) return;
  if (model !== undefined && (typeof model !== 'string' || !publicModel(model))) return;
  if (variant !== undefined && (typeof variant !== 'string' || !recognized(variant, variants, 3)))
    return;
  if (
    specification !== undefined &&
    (typeof specification !== 'string' || !units.test(specification))
  )
    return;
  const query = [category, brand, model, variant, specification].filter(Boolean).join(' ');
  if (query.length > 160 || /[\p{C}]/u.test(query)) return;
  return scope !== 'web'
    ? { kind: 'product', marketplace: scope, query }
    : { kind: 'facts', query };
}

export function photoProductGate(verify: () => Promise<boolean>, description?: string) {
  // Хранится в пределах одного обращения. Повтор и резерв сверяют те же поля.
  const issued = new Map<string, SearchQuery>();
  return {
    verify,
    publicFeature(text: string, phrase: string) {
      return text === description && recognized(phrase, categories, 7);
    },
    issue(args: Record<string, unknown>, market?: string) {
      const input = photoProductQuery(args, market);
      if (input) issued.set(input.kind + ' ' + input.query, input);
      return input;
    },
    permits(q: SearchQuery) {
      const known = issued.get(q.kind + ' ' + q.query);
      return (
        !!known &&
        q.marketplace === known.marketplace &&
        Object.keys(q).every(
          (k) =>
            k === 'kind' ||
            k === 'query' ||
            k === 'marketplace' ||
            k === 'budget' ||
            (k === 'allowUsed' && q.kind === 'product'),
        )
      );
    },
  };
}
export type PhotoProductGate = ReturnType<typeof photoProductGate>;
