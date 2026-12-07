"""Import the filtered День Свободен catalogue into data/beer-catalog.json.

Dependencies: python -m pip install beautifulsoup4 lxml requests
Use a new --cache directory to fetch a new snapshot.
"""
from argparse import ArgumentParser
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
from pathlib import Path
import re
from threading import Lock, local
from time import monotonic, sleep
from urllib.parse import parse_qsl, urlencode, urljoin, urlsplit

from bs4 import BeautifulSoup
import requests


HOST = 'https://densvoboden.ru'
LIST = '/product-filter/v-bankakh-i-butylkakh-13/'
CRITERIA = [
    ('criteria[availability]', 1),
    ('criteria[price][fromValue]', 0),
    ('criteria[price][toValue]', 100000),
    *((f'criteria[reverseStyleHidden][{index}]', value)
      for index, value in enumerate([53, 101, 102, 104, 177, 272, 287, 311, 316])),
]
SOURCE = urljoin(HOST, LIST) + '?' + urlencode(CRITERIA)
PRODUCT_LINKS = '.beerCatalog-item__titlemain a[href^="/products/"]'
TRANSLATION = re.compile(r'(?<!\b[бж])\s*/\s*(?=(?:["«]\s*)?(?:\d+[- .]*)?[А-ЯЁа-яё])', re.I)
VOLUME = re.compile(
    r'(?<![\d.,])(\d+(?:[.,]\d+)?)\s*'
    r'(мл\b|ml\b|л\b|l\b|(?=(?:бан|бут|пэт|ж/б)\b))', re.I
)
ORIGINAL_NAMES = {
    'Plan B S. I. VII (Woodford Edition) /S. I. VII Вудфорд Эдишн 0,33 бут.':
        'Plan B S. I. VII (Woodford Edition)',
    'St. Bernardus Prior 8 Dubbel / Prior 8 Dubbel / Приор двойной эль0,33 бут.':
        'St. Bernardus Prior 8 Dubbel',
}


def clean(text):
    return ' '.join(text.split())


def element_text(element):
    return clean(element.get_text(' ', strip=True)) if element else ''


def number(text):
    try:
        return float(text.replace(',', '.'))
    except (AttributeError, ValueError):
        return None


def original_name(title):
    if title in ORIGINAL_NAMES:
        return ORIGINAL_NAMES[title]
    name = TRANSLATION.split(title, maxsplit=1)[0].strip()
    name = VOLUME.split(name, maxsplit=1)[0].strip(' -–,')
    return re.sub(r'\s+(?:в (?:подарочном )?тубусе|ИМПОРТ)$', '', name, flags=re.I)


def parse_detail(document, path, countries, country_options):
    title = element_text(document.select_one('.productCard__title'))
    assert title, f'Product title missing: {path}'
    name = original_name(title)
    assert name, f'Original name missing: {path}'
    table = {element_text(label): element_text(label.find_next_sibling())
             for label in document.select('.productCardBody__body-characteristicsName')}
    summary = document.select('.productCard__characteristicsBody p')
    brewery = next((element_text(line.select_one('span')) for line in summary
                    if element_text(line).startswith('Пивоварня')), '')
    styles = [element_text(style).split(' / ', 1)[0]
              for style in document.select('.productCardBody__body-styleTitle h4')]
    if not styles:
        styles = [element_text(line).removeprefix('Стиль - ').split(' / ', 1)[0] for line in summary
                  if element_text(line).startswith('Стиль - ')]
    volume = VOLUME.search(TRANSLATION.split(title, maxsplit=1)[0]) or VOLUME.search(title)
    liters = None
    if volume:
        liters = number(volume[1])
        if volume[2].lower() in ('мл', 'ml'):
            liters /= 1000
    origin = table.get('Страна\\Регион', '')
    country = country_options.get(origin.casefold())
    if not country and len(countries) == 1:
        country = next(iter(countries))
    image = document.select_one('.productCard__img img[src*="/media/"]')
    beer = {
        'name': name,
        'sourceUrl': urljoin(HOST, path),
        'brewery': brewery,
        'type': {'Темное': 'Тёмное', 'Зеленое': 'Зелёное'}.get(table.get('Цвет'), table.get('Цвет')),
        'style': next(iter(styles), None),
        'styles': styles if len(styles) > 1 else None,
        'filtered': table.get('Фильтрация'),
        'country': country or origin,
        'region': origin if country and origin.casefold() != country.casefold() else None,
        'volume': liters,
        'alcohol': number(table.get('Крепость')),
        'package': table.get('Тип Фасовки'),
        'density': number(table.get('Плотность')),
        'ibu': number(table.get('Горечь')),
        'bitterness': table.get('СубъективнаяГоречь'),
        'pasteurization': table.get('Пастеризация'),
        'imageUrl': urljoin(HOST, image['src']) if image else None,
    }
    return {key: value for key, value in beer.items() if value not in (None, '')}


class CatalogReader:
    def __init__(self, cache):
        self.cache = cache
        self.session = local()
        self.lock = Lock()
        self.next_slot = 0
        self.cache.mkdir(parents=True, exist_ok=True)

    def download(self, url, filename):
        path = self.cache / filename
        if not path.exists():
            if not hasattr(self.session, 'http'):
                self.session.http = requests.Session()
                self.session.http.headers['User-Agent'] = 'KinosredaCatalog/1.0 (+https://xn--80ahcljthqi.xn--p1ai/)'
            for attempt in range(5):
                try:
                    with self.lock:
                        sleep(max(0, self.next_slot - monotonic()))
                        self.next_slot = monotonic() + 0.2
                    with self.session.http.get(url, timeout=25) as response:
                        if response.status_code in (429, 503):
                            retry_after = response.headers.get('Retry-After', '')
                            pause = min(int(retry_after), 120) if retry_after.isdigit() else 15
                            with self.lock:
                                self.next_slot = max(self.next_slot, monotonic() + pause)
                        response.raise_for_status()
                        path.write_bytes(response.content)
                    break
                except requests.RequestException:
                    if attempt == 4:
                        raise
                    sleep(2 ** attempt)
        return path

    def html(self, url, filename):
        return BeautifulSoup(self.download(url, filename).read_bytes(), 'lxml')

    def listings(self, first, pool):
        pagination = first.select_one('.pagination.menu')
        number_links = [link for link in pagination.select('a[href]') if element_text(link).isdigit()]
        pages = max(int(element_text(link)) for link in number_links)
        next_url = urljoin(HOST, pagination.select_one('a.next')['href'])
        base_params = [(key, value) for key, value in parse_qsl(urlsplit(next_url).query, keep_blank_values=True)
                       if key != 'page']

        def read_page(page):
            if page == 1:
                document = first
            else:
                url = re.sub(r'([?&]page=)2\b', rf'\g<1>{page}', next_url)
                document = self.html(url, f'page-{page}.html')
                assert element_text(document.select_one('.pagination .item.active')) == str(page), url
            links = [anchor['href'] for anchor in document.select(PRODUCT_LINKS)]
            assert links, f'Empty catalogue page: {page}'
            return links

        rows = [path for paths in pool.map(read_page, range(1, pages + 1)) for path in paths]
        paths = list(dict.fromkeys(rows))
        print(f'Pages: {pages}, products: {len(paths)}', flush=True)
        return paths, base_params, pages

    def countries(self, options, base_params, pool):
        saved = self.cache / 'countries.json'
        if saved.exists():
            return json.loads(saved.read_text(encoding='utf-8'))

        def read_country(item):
            index, country = item
            rows = set()
            params = base_params + [('criteria[country][]', country)]
            page = 1
            while True:
                url = urljoin(HOST, LIST) + '?' + urlencode(params + [('page', page)])
                document = self.html(url, f'country-{index}-{page}.html')
                checked = [item['value'] for item in document.select('#criteria_country option[selected]')]
                assert checked == [country], url
                if page > 1:
                    assert element_text(document.select_one('.pagination .item.active')) == str(page), url
                rows.update(anchor['href'] for anchor in document.select(PRODUCT_LINKS))
                if not document.select_one('.pagination a.next'):
                    return country, sorted(rows)
                page += 1

        rows = dict(pool.map(read_country, enumerate(options)))
        saved.write_text(json.dumps(rows, ensure_ascii=False), encoding='utf-8')
        return rows


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--output', type=Path, default=Path('data/beer-catalog.json'))
    args = parser.parse_args()
    reader = CatalogReader(args.cache)
    first = reader.html(SOURCE, 'page-1.html')
    options = {option['value'].casefold(): option['value'] for option in first.select('#criteria_country option[value]')}
    with ThreadPoolExecutor(max_workers=6) as pool:
        paths, base_params, pages = reader.listings(first, pool)
        countries_by_path = defaultdict(set)
        for country, links in reader.countries(options.values(), base_params, pool).items():
            for path in links:
                countries_by_path[path].add(country)

        def read_product(path):
            slug = path.rsplit('/', 1)[1]
            assert re.fullmatch(r'[a-zA-Z0-9_-]+', slug), path
            document = reader.html(urljoin(HOST, path), slug + '.html')
            return parse_detail(document, path, countries_by_path[path], options)

        beers = sorted(pool.map(read_product, paths), key=lambda beer: (beer['name'].casefold(), beer['sourceUrl']))
    output = {
        'source': SOURCE,
        'importedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'pages': pages,
        'count': len(beers),
        'beers': beers,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix('.tmp')
    temporary.write_text(json.dumps(output, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    temporary.replace(args.output)
    print(f"Wrote {len(beers)} products to {args.output}")


if __name__ == '__main__':
    main()
