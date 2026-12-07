"""Add RusBeerShop and Beerkontora products to an existing beer snapshot."""
from argparse import ArgumentParser
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
from importlib import import_module
import json
from pathlib import Path
import re
from urllib.parse import urljoin, urlsplit

catalog = import_module('enrich-beer-catalog')
source = catalog.source
RUS = 'https://rusbeershop.ru/catalog/importnoe_pivo/'
KONTORA = 'https://beerkontora.ru/collection/pivo'
COUNTRIES = {'англия': 'Великобритания', 'уэльс': 'Великобритания',
             'чешская республика': 'Чехия', 'соединённое королевство': 'Великобритания',
             'юар': 'ЮАР', 'южно-африканская республика': 'ЮАР'}
STYLES = {
    'Лагер': 'Lager', 'Эль': 'Ale', 'Стаут': 'Stout', 'Портер': 'Porter', 'Пилснер': 'Pilsner',
    'Ламбик': 'Lambic', 'Дюббель': 'Dubbel', 'Трипель': 'Tripel', 'Витбир': 'Witbier', 'ИПА': 'IPA',
    'Келлербир': 'Kellerbier', 'Дункель': 'Dunkel', 'Доппельбок': 'Doppelbock', 'Хефевайцен': 'Hefeweizen',
    'Немецкий Лагер': 'German Lager', 'Чешский Лагер': 'Czech Lager', 'Темный Лагер': 'Dark Lager',
    'Немецкий Эль': 'German Ale', 'Кельш': 'Kölsch', 'Дортмундер': 'Dortmunder Export',
}
VOLUME_SUFFIX = re.compile(r'\s*[,(]?\s*(\d+(?:[.,]\d+)?)\s*(мл|ml|л\.?|l\b)?\)?'
                           r'\s*(?:[-–]\s*)?(?:стекло|бутылка|банка|ж\s*/\s*б)?\s*$', re.I)


def text(node):
    return source.element_text(node)


def country(label):
    return COUNTRIES.get(label.casefold()) or catalog.country_for(label)


def package(label):
    if re.search(r'банка\b|ж\s*/\s*б|\bcan\b', label, re.I):
        return 'Банка'
    if re.search(r'бутылк[аеуи]\b|\bстекло\b|\bбут\.|\bbottle\b', label, re.I):
        return 'Бутылка'
    return None


def title_parts(heading):
    without_prefix = re.sub(r'^(?:Безалкогольный\s+)?(?:Пиво|Пивной напиток)\s+', '', heading, flags=re.I)
    title = without_prefix
    versions = re.split(r'\s+/\s+', without_prefix, maxsplit=1)
    if len(versions) == 2:
        left, right = versions
        if re.search(r'[А-ЯЁа-яё]{2}', left) and re.match(r'^[«"“\d .-]*[A-Za-z]', right):
            title = right
        elif re.search(r'[A-Za-z]{2}', left) and re.match(r'^[«"“\d .-]*[А-ЯЁа-яё]', right):
            title = left
    title = re.sub(r'\s*\(\d+\s*шт\.?\)\s*$', '', title, flags=re.I)
    title = re.sub(r',\s*бугельная пробка\s*$', '', title, flags=re.I)
    ending = VOLUME_SUFFIX.search(title)
    liters = None
    if ending and (ending[2] or re.search(r'[.,]', ending[1])):
        quantity = catalog.extract_number(ending[1])
        if ending[2] and ending[2].lower() in ('ml', 'мл'):
            quantity /= 1000
        if 0.15 <= quantity <= 5:
            liters = quantity
            title = title[:ending.start()]
    title = re.sub(r'\s+(?:[-–]\s*)?(?:стекло|бутылка|банка|ж\s*/\s*б)\s*$', '', title, flags=re.I)
    return source.clean(title.strip(' ,;«»"')), liters


def photo(soup, url):
    image = soup.select_one('meta[property="og:image"][content]')
    return urljoin(url, image['content']) if image else None


def filtration(label):
    labels = set(re.findall(r'\b(нефильтрованн\w*|фильтрованн\w*)', label, re.I))
    values = {'Нефильтрованное' if word.lower().startswith('не') else 'Фильтрованное' for word in labels}
    return next(iter(values)) if len(values) == 1 else None


def rus_type(label):
    match = re.search(r'\b(светлое|темное|тёмное|янтарное|красное|коричневое|ч[её]рное)\b', label, re.I)
    return catalog.color(match[1].capitalize()) if match else None


def read_rus(soup, url):
    product = soup.select_one('.top_info')
    if not product or not soup.h1:
        return {}
    heading = text(soup.h1)
    name, title_volume = title_parts(heading)
    fields = {text(label).rstrip(':'): text(label.find_next_sibling('span'))
              for label in product.select('.block_title')}
    brewery = product.select_one('.brand_picture img[alt]')
    description = next((text(tab) for tab in soup.select('.tab-pane') if text(tab).startswith('Описание')), '')
    style = text(product.select_one('.style')).split(' / ', 1)[0]
    color = rus_type(fields.get('Сорт', ''))
    if not color:
        color = rus_type(re.sub(r'\b(светлый|темный|тёмный|янтарный|красный|коричневый|черный|чёрный)\b',
                               lambda m: m[1][:-2] + 'ое', description[:190], flags=re.I))
    return catalog.remove_blank({
        'name': name, 'sourceUrl': url, 'style': style, 'country': country(fields.get('Страна', '')),
        'brewery': brewery['alt'] if brewery else None, 'type': color,
        'package': package(heading) or package(description),
        'volume': catalog.volume(fields.get('Объем')) or title_volume,
        'alcohol': catalog.extract_number(fields.get('Крепость')), 'ibu': catalog.extract_number(fields.get('IBU')),
        'density': catalog.extract_number(fields.get('Плотность')), 'filtered': filtration(fields.get('Сорт', '')),
        'imageUrl': photo(soup, url),
    })


def read_kontora(soup, url):
    heading_node = soup.select_one('h1.product__title')
    if not heading_node:
        return {}
    heading = text(heading_node)
    name, title_volume = title_parts(heading)
    fields = {text(label).rstrip(':'): text(label.find_next_sibling())
              for label in soup.select('.product__property-name')}
    style = fields.get('Стиль')
    return catalog.remove_blank({
        'name': name, 'sourceUrl': url, 'style': STYLES.get(style, style), 'country': country(fields.get('Страна', '')),
        'brand': fields.get('Бренд'), 'type': catalog.color(fields.get('Цвет пива', '')),
        'package': package(fields.get('Упаковка', '') or heading),
        'volume': catalog.volume(fields.get('Объем')) or title_volume,
        'alcohol': catalog.extract_number(fields.get('Крепость, %')), 'filtered': filtration(fields.get('Фильтрация', '')),
        'fermentation': fields.get('Тип брожения'), 'imageUrl': photo(soup, url),
    })


def read_shop(reader, start, param, path_pattern, parse):
    with ThreadPoolExecutor(max_workers=6) as pool:
        first = reader.html(start, 'page-1.html')
        pages = max((int(n[1]) for a in first.select('a[href]') if
                     (n := re.search(rf'[?&]{param}=(\d+)', a['href']))), default=1)

        def read_page(page):
            soup = first if page == 1 else reader.html(f'{start}?{param}={page}', f'page-{page}.html')
            urls = {a['href'] for a in soup.select('a[href]') if re.fullmatch(path_pattern, a['href'])}
            if not urls:
                raise ValueError(f'Empty catalogue page: {start}, page {page}')
            return urls

        paths = sorted(set().union(*pool.map(read_page, range(1, pages + 1))))

        def read_product(path):
            url = urljoin(start, path)
            filename = sha256(path.encode()).hexdigest()[:20] + '.html'
            try:
                return parse(reader.html(url, filename), url)
            except source.requests.HTTPError as error:
                if error.response.status_code in (404, 410):
                    return {}
                raise

        rows = [row for row in pool.map(read_product, paths) if row.get('name')]
    print(urlsplit(start).hostname, len(paths), 'products,', len(rows), 'parsed', flush=True)
    return rows


def links(row):
    return {row['sourceUrl'], *row.get('sourceUrls', [])}


def unique_values(values):
    seen = {}
    for value in values:
        seen.setdefault(json.dumps(value, sort_keys=True, ensure_ascii=False), value)
    return list(seen.values())


def combined_row(group):
    existing = [row for row in group if row.get('_existing')]
    base = dict(existing[0] if existing else max(group, key=catalog.ranking))
    base['fieldAlternatives'] = {key: list(choices) for key, choices in base.get('fieldAlternatives', {}).items()}
    all_links = set().union(*(links(row) for row in group))
    names = {name for row in group for name in [row['name'], *row.get('aliases', [])]}
    nested = {'_existing', 'aliases', 'sourceUrls', 'packages', 'packageVariants', 'fieldAlternatives'}
    styles = dict.fromkeys(style for row in [base, *group]
                           for style in [row.get('style'), *row.get('styles', [])] if style)
    alternatives = {}
    packages = set()
    variants = []
    for row in group:
        packages.update(value for value in [row.get('package'), *row.get('packages', [])] if value)
        variants.extend(row.get('packageVariants', []))
        if row.get('package') and row.get('imageUrl'):
            variants.append({key: row[key] for key in ('package', 'imageUrl', 'sourceUrl')})
        for key, choices in row.get('fieldAlternatives', {}).items():
            alternatives.setdefault(key, []).extend(choices)
        catalog.add_values(base, {key: value for key, value in row.items() if key not in nested | {'sourceUrl'}} |
                           {'sourceUrl': row['sourceUrl']})
    if not base.get('package') and packages:
        base['package'] = next(iter(sorted(packages)))
    base['aliases'] = sorted(names - {base['name']})
    base['sourceUrls'] = sorted(all_links) if len(all_links) > 1 else None
    base['styles'] = list(styles) if len(styles) > 1 else None
    base['packages'] = sorted(packages) if len(packages) > 1 else None
    base['packageVariants'] = unique_values(variants) if len(packages) > 1 else None
    base['fieldAlternatives'] = {
        key: unique_values([choice for choice in [*choices, *base.get('fieldAlternatives', {}).get(key, [])]
                            if choice['value'] != base.get(key)])
        for key, choices in (alternatives | base.get('fieldAlternatives', {})).items()
    }
    base['fieldAlternatives'] = {key: values for key, values in base['fieldAlternatives'].items() if values} or None
    base.pop('_existing', None)
    return catalog.remove_blank(base)


def matching_keys(row):
    keys = set()
    for name in [row['name'], *row.get('aliases', [])]:
        keys.update(catalog.product_keys(dict(row, name=name)))
    return keys


def merge(existing, additions):
    groups = [[{**row, '_existing': True}] for row in existing]
    indexed = {}
    seen_urls = set().union(*(links(row) for row in existing))

    def index(position, keys):
        for key in keys:
            indexed.setdefault(key, set()).add(position)

    for position, row in enumerate(existing):
        index(position, matching_keys(row))

    for row in sorted(additions, key=catalog.ranking, reverse=True):
        if row['sourceUrl'] in seen_urls:
            continue
        keys = matching_keys(row)
        matches = {position for key in keys for position in indexed.get(key, ())
                   if all(catalog.compatible(candidate, row) for candidate in groups[position])}
        if len(matches) == 1:
            position = next(iter(matches))
        else:
            position = len(groups)
            groups.append([])
        groups[position].append(row)
        seen_urls.add(row['sourceUrl'])
        index(position, keys)
    return [combined_row(group) if len(group) > 1 else {
        key: value for key, value in group[0].items() if key != '_existing'
    } for group in groups]


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--base', type=Path, required=True)
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    options = parser.parse_args()
    previous = json.loads(options.base.read_text(encoding='utf-8'))
    with ThreadPoolExecutor(max_workers=2) as pool:
        rus = pool.submit(read_shop, source.CatalogReader(options.cache / 'rus'), RUS, 'PAGEN_1',
                          r'/catalog/beer-\d+/', read_rus)
        kontora = pool.submit(read_shop, source.CatalogReader(options.cache / 'kontora'), KONTORA, 'page',
                              r'/product/[^/?#]+', read_kontora)
        rows = rus.result() + kontora.result()
    merged = merge(previous['beers'] + previous.get('archive', []), rows)
    beers = sorted((row for row in merged if catalog.ready(row)),
                   key=lambda row: (catalog.normalized(row['name']), row['country'], row['volume'], row['alcohol']))
    archive = [row for row in merged if not catalog.ready(row)]
    output = {
        **previous, 'sources': list(dict.fromkeys([*previous['sources'], RUS, KONTORA])),
        'importedAt': datetime.now(timezone.utc).isoformat(timespec='seconds'),
        'count': len(beers), 'beers': beers, 'archive': archive,
    }
    pending = options.output.with_suffix('.tmp')
    pending.write_text(json.dumps(output, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    pending.replace(options.output)
    print('Active:', len(beers), 'Archived:', len(archive), 'New source pages in active entries:',
          Counter(urlsplit(url).hostname for beer in beers for url in links(beer)
                  if urlsplit(url).hostname in ('rusbeershop.ru', 'beerkontora.ru')))


if __name__ == '__main__':
    main()
