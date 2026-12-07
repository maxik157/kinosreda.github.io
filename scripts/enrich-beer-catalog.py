"""Enrich a fresh День Свободен snapshot with Pintas and Alco.Moscow."""
from argparse import ArgumentParser
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
from importlib import import_module
import json
from pathlib import Path
import re
import unicodedata
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree

source = import_module('import-beer-catalog')

PINTAS = 'https://pintas.ru/katalog/pivo/'
ALCO = 'https://www.alco.moscow/Beer'
REQUIRED = ('name', 'type', 'style', 'filtered', 'country', 'alcohol', 'volume', 'imageUrl')
PACKAGES = {'Банка', 'Бутылка'}
REGIONS = {
    'Россия': ('Москва', 'Санкт-Петербург', 'Кузнецово', 'Нижний Новгород', 'Заречный, Пензенская обл.',
               'Ярославль', 'Солнечногорск', 'Александров', 'Краснодар', 'Мытищи', 'Киров', 'Самара',
               'Моршанск', 'Пушкинские горы', 'Жуковский', 'Курск', 'Наро-Фоминск', 'Оренбург',
               'Ростов-на-Дону', 'Северская ст.', 'Тольятти', 'Великий Новгород', 'Нижний Тагил',
               'Тихорецк', 'Томск'),
    'Беларусь': ('Минск',),
    'Италия': ('Рим',),
    'Германия': ('Шлезвиг-Гольштейн', 'Тюрингия', 'Бавария', 'Гессен', 'Мекленбург', 'Баден-Вюртемберг'),
    'Бельгия': ('Намюр', 'Западная Фландрия', 'Восточная Фландрия', 'Фламандский Брабант',
                'Люксембург / Вилер-деван-Орваль', 'Антверпен'),
    'Великобритания': ('Шотландия', 'Большой Лондон', 'Стаффордшир', 'Оксфордшир'),
    'Австрия': ('Верхняя Австрия',),
    'Чехия': ('Краловеградецкий край',),
    'Китай': ('Шаньдун',),
    'Франция': ('Земли Луары',),
}
COUNTRIES = set(REGIONS) | {
    'Австралия', 'Армения', 'Босния и Герцеговина', 'Вьетнам', 'Греция', 'Грузия',
    'Дания', 'Израиль', 'Индонезия', 'Ирландия', 'Испания', 'Казахстан', 'Канада', 'Латвия', 'Литва',
    'Мексика', 'Нидерланды', 'Норвегия', 'ОАЭ', 'Польша', 'Румыния', 'Сербия', 'Словакия', 'Словения',
    'США', 'Таиланд', 'Тайвань', 'Турция', 'Украина', 'Финляндия', 'Хорватия', 'Швейцария', 'Швеция',
    'Эстония', 'Южная Корея', 'Южная Осетия', 'Япония',
}
COUNTRY_LABELS = {label.casefold(): label for label in COUNTRIES}
COUNTRY_LABELS.update({'тайланд': 'Таиланд', 'корея': 'Южная Корея', 'вьет нам': 'Вьетнам',
                       'голландия': 'Нидерланды', 'соединенное королевство': 'Великобритания'})
# These names represent several production sites, including licensed versions.
MULTINATIONAL = {'ab inbev', 'inbev', 'heineken', 'carlsberg', 'asahi', 'molson coors',
                 'budweiser', 'hoegaarden', 'efes', 'baltika', 'brau union'}
NAME_ALIASES = [
    ('Budweiser Budvar', 'Budweiser Budvar Original Czech Lager', 'Budweiser Budvar Original', 'Budweiser Budvar Svetly Lezak'),
    ('Budweiser Budvar Dark', 'Budweiser Budvar Tmavý Ležák', 'Budweiser Budvar Dark Lager'),
    ('Guinness Draught', 'Guinness Draught Stout', 'Guinness Draught With Nitrogen Capsule'),
    ('Augustiner Lagerbier Hell', 'Augustiner-Bräu München Lagerbier Hell', 'Augustiner Augustiner-Bräu Lagerbier Hell'),
    ('Augustiner Edelstoff', 'Augustiner-Bräu München Edelstoff'),
    ('Abbaye De Leffe Blond', 'Leffe Blond', 'Leffe Blonde', 'Abbaye de Leffe Blonde'),
    ('Abbaye De Leffe Brune', 'Leffe Brune'),
    ('Van Honsebrouck Kasteel Rouge 7', 'Van Honsebrouck Kasteel Rouge', 'Kasteel Rouge'),
    ('Van Honsebrouck Kasteel Tropical', 'Kasteel Tropical'),
    ('Lefebvre Blanche de Bruxelles', 'Blanche de Bruxelles'),
    ('Omer Vander Ghinste Kriek Max', 'Kriek Max'),
    ('Delirium Tremens', 'Huyghe Delirium Tremens'),
    ('Delirium Red', 'Huyghe Delirium Red'),
    ('Delirium Nocturnum', 'Huyghe Delirium Nocturnum'),
    ('Paulaner Hefe Weissbier', 'Paulaner Weissbier', 'Paulaner Hefe-Weissbier Naturtrüb'),
    ('Bosteels Tripel Karmelit', 'Bosteels Tripel Karmeliet', 'Tripel Karmeliet'),
    ('Spaten Munchen', 'Spaten München Hell', 'Spaten Munchen Hell'),
    ('Hoegaarden Witblanche', 'Hoegaarden Blanche', 'Hoegaarden Wit Blanche'),
    ('Corsendonk Agnus Tripel', 'Corsendonk Agnus Tripe'),
    ('Weihenstephaner Original Helles', 'Weihenstephan Original Helles'),
    ('La Corne Blond', 'La Corne Blonde'),
    ('Chapeau Abricot Lambic', 'Chapeau Apricot Lambic'),
    ('Wychwood King Goblin', 'Wychwood Кing Goblin'),
    ('Hacker-Pschorr Munich Gold', 'Hacker Pschorr Munchner Gold'),
    ('Velkopopovicky Kozel Premium', 'Velkopopovicky Kozel Premium Lager'),
    ('Bomb Triporteur Full Moon 12', 'Triporteur Full Moon 12'),
    ('Bomb Triporteur From Hell', 'Triporteur From Hell'),
    ('Warsteiner Premium Verum', 'Warsteiner Premium Beer'),
    ('Berliner Kindl Jubiläums Pilsener', 'Berliner Kindl Jubilaums Pilsener Premium'),
    ('Schneider Hopfenweisse TAP 5', 'Schneider Weisse TAP 5'),
    ('St. Bernardus Pater 6', 'St. Bernardus Pater 6 Dubbe'),
    ("O’Hara’s Irish Craft Lager", "O'Hara's Irish Lager"),
    ('Van Steenberge Gulden Draak 9000', 'Van Steenberge Gulden Draak 9000 Quadrupel'),
    ('Engel Kellerbier', 'Engel Kellerbier Hell'),
    ('Engel Hefeweizen', 'Engel Hefeweizen Hell'),
    ('Grolsch Premium Lager', 'Grolsch Premium Pilsner'),
    ('Bockor Omer Traditional Blond', 'Omer Traditional Blond'),
]


def normalized(text):
    text = unicodedata.normalize('NFKD', str(text or '').lower()).replace('ß', 'ss')
    text = re.sub(r"[’'ʼ]", '', text)
    return ' '.join(re.sub(r'[^\w]+|_', ' ', ''.join(c for c in text if not unicodedata.combining(c))).split())


NAME_KEYS = {normalized(alias): normalized(group[0]) for group in NAME_ALIASES for alias in group}


def country_for(value):
    key = value.strip().casefold()
    for country, places in REGIONS.items():
        if any(key == place.casefold() or key.startswith(place.casefold() + ' /')
               or key.startswith(place.casefold() + '/') for place in places):
            return country
    return COUNTRY_LABELS.get(key)


def normalize_origin(beer):
    original = beer.pop('country', '')
    country = country_for(original)
    if original and original != country:
        beer.setdefault('region', original)
    if country:
        beer['country'] = country
    return beer


def fill_brewery_countries(beers):
    known = defaultdict(Counter)
    for beer in beers:
        brewery = normalized(beer.get('brewery'))
        if brewery and beer.get('country'):
            known[brewery][beer['country']] += 1
    for beer in beers:
        brewery = normalized(beer.get('brewery'))
        if (not beer.get('country') and brewery and len(known[brewery]) == 1
                and next(iter(known[brewery].values())) >= 2
                and not any(brand in brewery for brand in MULTINATIONAL)):
            beer['country'] = next(iter(known[brewery]))
            beer['countryEvidence'] = 'Каталог пивоварни'


def remove_blank(row):
    return {key: value for key, value in row.items() if value not in ('', None, [])}


def text(element):
    return source.element_text(element)


def definition_list(soup, selector):
    result = {}
    for term in soup.select(selector):
        value = term.find_next_sibling('dd')
        if not value:
            continue
        for markup in [*term.select('button'), *value.select('button, [role="note"]')]:
            markup.decompose()
        result[text(term).rstrip(':')] = text(value)
    return result


def extract_number(value):
    match = re.search(r'\d+(?:[.,]\d+)?', value or '')
    return source.number(match[0]) if match else None


def volume(value):
    liters = extract_number(value)
    return liters / 1000 if liters is not None and re.search(r'мл|\bml', value, re.I) else liters


def color(value):
    return source.clean(value.split(',')[0]).replace('Темное', 'Тёмное').replace('Полутемное', 'Полутёмное')


def read_pintas(soup, url):
    title = text(soup.h1)
    spec = definition_list(soup, '.detail-feature-list dt')
    package = spec.get('Емкость')
    original = re.split(r'\s*/\s*(?=[A-Za-z\d"«])', title, maxsplit=1)
    if len(original) != 2:
        return {}
    name = re.split(r',?\s*\(\s*\d+[.,]\d+|,\s*(?:бут|ж/б)\b|\s+(?:светлое|темное|тёмное),',
                    original[1], maxsplit=1, flags=re.I)[0]
    name = re.sub(r'\s*["“”«»]\s*', ' ', name).strip(' ,.;')
    styles = [re.sub(r'\s*\([^)]*\)', '', style).strip() for style in spec.get('Тип Пива', '').split(',')]
    styles = [style for style in styles if style and style not in ('Non-alcoholic', 'Смешанный тип', 'Trappist')]
    photo = soup.select_one('img[itemprop="image"][data-zoom-image][src*="/upload/"]')
    title_volume = re.search(r'\(\s*(\d+(?:[.,]\d+)?\s*(?:мл|л)\b)', title, re.I)
    title_liters = volume(title_volume[1]) if title_volume else None
    published_liters = volume(spec.get('Объём'))
    return remove_blank({
        'name': source.clean(name), 'sourceUrl': url, 'brewery': spec.get('Производитель'),
        'brand': spec.get('Бренд'), 'country': country_for(spec.get('Страна', '')),
        'package': package, 'volume': title_liters or published_liters,
        'sourceVolume': published_liters if title_liters and published_liters != title_liters else None,
        'alcohol': extract_number(spec.get('Градус')), 'type': color(spec.get('Цвет Пива', '')),
        'style': styles[-1] if styles else None, 'styles': styles if len(styles) > 1 else None,
        'filtered': spec.get('Фильтрация'), 'density': extract_number(spec.get('Плотность')),
        'pasteurization': spec.get('Термообработка'), 'fermentation': spec.get('Ферментация'),
        'imageUrl': urljoin(url, photo['src']) if photo else None,
    })


ALCO_STYLES = [
    (r'\b(?:neipa|new england ipa)\b', 'New England IPA'), (r'\b(?:ipa|india pale ale|ипа)\b', 'IPA'),
    (r'\b(?:pils(?:ener|ner)?|пил(?:ь)?знер|пилснер)\b', 'Pilsner'),
    (r'\b(?:tripel|трипел[ья]?)\b', 'Tripel'), (r'\b(?:dubbel|дюббел?[ья]?)\b', 'Dubbel'),
    (r'\b(?:kriek|крик)\b', 'Kriek'), (r'\b(?:lambic|ламбик)\b', 'Lambic'),
    (r'\b(?:porter|портер)\b', 'Porter'), (r'\b(?:stout|стаут)\b', 'Stout'),
    (r'\b(?:hefeweissbier|hefeweizen|weissbier|weizen|вайсбир)\b', 'Weizen'),
    (r'\b(?:witbier|витбир)\b', 'Witbier'), (r'\b(?:helles|хеллес)\b', 'Helles'),
    (r'\b(?:dunkel|дункель)\b', 'Dunkel'), (r'\b(?:bock|доппельбок)\b', 'Bock'),
    (r'\b(?:saison|сэзон)\b', 'Saison'), (r'\b(?:lager|лагер[ьая]?)\b', 'Lager'),
    (r'\b(?:ale|эл[ья])\b', 'Ale'),
]


def read_alco(soup, url):
    title = text(soup.h1)
    if not re.match(r'(?:Безалкогольный )?(?:пиво\b|пивной напиток\b)', title, re.I):
        return {}
    spec = definition_list(soup, '.key-params dt, .specs dt')
    photo = soup.select_one('meta[property="og:image"][content]')
    image = photo['content'] if photo else ''
    product_type = spec.get('Тип напитка', '').replace('Темное', 'Тёмное')
    name = re.sub(r'^(?:Безалкогольный )?(?:пиво|пивной напиток)\s*', '', title, flags=re.I)
    name = re.split(r'\s+\d+(?:[.,]\d+)?\s*(?:мл|л)\b', name, maxsplit=1)[0]
    name = re.sub(r'(?:\s+(?:светлое|светлый|т[её]мное|т[её]мный|нефильтрованное|фильтрованное|безалкогольное|вишнёвый))+$', '', name, flags=re.I)
    description = text(soup.select_one('meta[name="description"]'))
    meta = soup.select_one('meta[name="description"][content]')
    if meta:
        description = source.clean(meta['content'])
    lead = ' '.join(description.split('.')[:2])
    evidence = f'{name} {lead}'
    style = next((label for pattern, label in ALCO_STYLES if re.search(pattern, evidence, re.I)), None)
    package_text = f'{title.lower()} {image.lower()}'
    package = None
    if re.search(r'в банке|v-banke|\bbanka\b', package_text):
        package = 'Банка'
    elif re.search(r'в бутылке|бутылочн|butylka|v-butylke|в тубусе', package_text):
        package = 'Бутылка'
    filtration = re.search(r'\b(?:не)?фильтрованн\w+', product_type, re.I)
    shade = re.match(r'светл\w+|т[её]мн\w+|янтарн\w+|красн\w+', product_type, re.I)
    return remove_blank({
        'name': name.strip('«»" '), 'sourceUrl': url, 'brewery': spec.get('Производитель'),
        'country': country_for(spec.get('Страна производства', spec.get('Страна', ''))),
        'package': package, 'volume': volume(spec.get('Объём')), 'alcohol': extract_number(spec.get('Крепость')),
        'type': shade[0] if shade else None, 'style': style, 'filtered': filtration[0] if filtration else None,
        'imageUrl': image,
    })


def read_external(reader, listing, name, pool):
    if name == 'pintas':
        def locations(url):
            filename = urlsplit(url).path.rsplit('/', 1)[-1]
            return [node.text for node in ElementTree.parse(reader.download(url, filename)).getroot()
                    .findall('.//{*}loc')]

        maps = [url for url in locations('https://pintas.ru/sitemap.xml') if 'sitemap_iblock_1.' in url]
        urls = {url for url in listing if url.startswith(PINTAS) and url.endswith('.html')}
        for sitemap in maps:
            urls.update(url for url in locations(sitemap) if url.startswith(PINTAS) and url.endswith('.html'))
        parse = read_pintas

        def filename(url):
            return sha256(urlsplit(url).path.encode()).hexdigest()[:20] + '.html'
    else:
        urls = listing
        parse = read_alco

        def filename(url):
            return urlsplit(url).path.replace('/', '_') + '.html'

    def read(url):
        try:
            document = reader.html(url, filename(url))
        except source.requests.HTTPError as error:
            if error.response.status_code in (404, 410):
                return {}
            raise
        return parse(document, url)

    rows = [beer for beer in pool.map(read, sorted(urls)) if beer]
    print(name, len(urls), 'pages,', len(rows), 'parsed', flush=True)
    return rows


def external_rows(cache):
    with ThreadPoolExecutor(max_workers=5) as pool:
        pintas = source.CatalogReader(cache / 'pintas')
        first = pintas.html(PINTAS, 'listing.html')
        pintas_urls = [urljoin(PINTAS, anchor['href']) for anchor in first.select('a[href]')]
        yield from read_external(pintas, pintas_urls, 'pintas', pool)

        alco = source.CatalogReader(cache / 'alco-moscow')
        first = alco.html(ALCO, 'page-1.html')
        pages = max(int(text(anchor)) for anchor in first.select('a[href^="/Beer/page/"]') if text(anchor).isdigit())
        documents = [first] + list(pool.map(lambda page: alco.html(f'{ALCO}/page/{page}', f'page-{page}.html'),
                                            range(2, pages + 1)))
        alco_urls = {urljoin(ALCO, anchor['href']) for doc in documents for anchor in doc.select('a[href^="/Beer/"]')
                     if re.fullmatch(r'/Beer/(?!page/)[\w-]+/[\w-]+', anchor['href'])}
        yield from read_external(alco, alco_urls, 'alco', pool)


def product_keys(row):
    name = normalized(row['name'])
    keys = {NAME_KEYS.get(name, name)}
    brand = normalized(row.get('brand'))
    if brand and not name.startswith(brand + ' '):
        combined = f'{brand} {name}'
        keys.add(NAME_KEYS.get(combined, combined))
    return keys


def compatible(row, candidate):
    for key in ('country', 'volume'):
        if row.get(key) is not None and candidate.get(key) is not None and row[key] != candidate[key]:
            return False
    lhs, rhs = row.get('alcohol'), candidate.get('alcohol')
    if lhs is not None and rhs is not None and abs(lhs - rhs) > 0.051:
        return False
    if any(row.get(key) is None or candidate.get(key) is None for key in ('volume', 'alcohol')):
        return bool(row.get('country') and row.get('country') == candidate.get('country')
                    and row.get('volume') == candidate.get('volume') and row.get('package') == candidate.get('package'))
    return True


def ranking(row):
    available = sum(row.get(key) not in (None, '') for key in REQUIRED)
    return available, not row.get('countryEvidence'), urlsplit(row['sourceUrl']).hostname == 'densvoboden.ru'


def add_values(primary, other):
    for key, value in other.items():
        if key in ('name', 'sourceUrl', 'package'):
            continue
        if key not in primary:
            primary[key] = value
        elif primary[key] != value and key not in ('countryEvidence', 'styles'):
            choices = primary.setdefault('fieldAlternatives', {}).setdefault(key, [])
            choices.append({'value': value, 'sourceUrl': other['sourceUrl']})


def merge_group(rows):
    sorted_rows = sorted(rows, key=ranking, reverse=True)
    primary = dict(sorted_rows[0])
    if len(rows) == 1:
        return primary
    primary['name'] = next((row['name'] for row in sorted_rows if urlsplit(row['sourceUrl']).hostname == 'densvoboden.ru'),
                           primary['name'])
    primary['aliases'] = sorted({row['name'] for row in rows if row['name'] != primary['name']})
    primary['sourceUrls'] = sorted({row['sourceUrl'] for row in rows})
    styles = dict.fromkeys(style for row in sorted_rows for style in [row.get('style'), *row.get('styles', [])] if style)
    if len(styles) > 1:
        primary['styles'] = list(styles)
    packages = {row['package'] for row in rows if row.get('package')}
    primary['packages'] = sorted(packages) if len(packages) > 1 else []
    if len(packages) > 1:
        primary['packageVariants'] = [
            {key: row[key] for key in ('package', 'imageUrl', 'sourceUrl') if row.get(key)}
            for row in sorted_rows if row.get('package')
        ]
    for other in sorted_rows[1:]:
        add_values(primary, other)
    return remove_blank(primary)


def merge_rows(rows):
    groups = []
    by_key = defaultdict(list)
    for row in sorted(rows, key=ranking, reverse=True):
        keys = product_keys(row)
        matches = {index for key in keys for index in by_key[key]
                   if all(compatible(member, row) for member in groups[index])}
        if len(matches) == 1:
            index = next(iter(matches))
        else:
            index = len(groups)
            groups.append([])
        groups[index].append(row)
        for key in keys:
            if index not in by_key[key]:
                by_key[key].append(index)
    return [merge_group(group) for group in groups]


def ready(beer):
    return (beer.get('package') in PACKAGES and all(beer.get(key) not in (None, '') for key in REQUIRED)
            and 0 <= beer['alcohol'] <= 30 and 0.15 <= beer['volume'] <= 3)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--base', type=Path, required=True, help='Original День Свободен snapshot')
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=Path('data/beer-catalog.json'))
    options = parser.parse_args()
    original = json.loads(options.base.read_text(encoding='utf-8'))
    old = [normalize_origin(beer) for beer in original['beers']]
    external = [beer for beer in external_rows(options.cache) if beer.get('name') and beer.get('package') in PACKAGES
                and beer.get('country') != 'Россия']
    merged = merge_rows([beer for beer in old if beer.get('package') in PACKAGES] + external)
    fill_brewery_countries(merged)
    beers = sorted((beer for beer in merged if ready(beer)), key=lambda beer: (normalized(beer['name']),
                   beer['country'], beer['volume'], beer['alcohol']))
    archive = [beer for beer in merged if not ready(beer) and any(
        urlsplit(url).hostname == 'densvoboden.ru' for url in beer.get('sourceUrls', [beer['sourceUrl']]))]
    archive.extend(beer for beer in old if beer.get('package') not in PACKAGES)
    output = {
        'source': original['source'],
        'sources': [original['source'], PINTAS, ALCO],
        'importedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'pages': original['pages'], 'count': len(beers), 'beers': beers, 'archive': archive,
    }
    pending = options.output.with_suffix('.tmp')
    pending.write_text(json.dumps(output, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    pending.replace(options.output)
    print('Active:', len(beers), 'Archived:', len(archive), 'Merged rows:', sum(len(b.get('sourceUrls', [])) - 1
          for b in beers if b.get('sourceUrls')))
    print('Active countries:', Counter(beer['country'] for beer in beers))


if __name__ == '__main__':
    main()
