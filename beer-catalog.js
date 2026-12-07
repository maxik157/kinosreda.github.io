(() => {
  const url = 'https://realtime.xn--80ahcljthqi.xn--p1ai/beer-catalog.json';
  let catalogRequest;
  let nextListId = 0;

  const normalize = (text) => String(text ?? '').normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '').replace(/ß/g, 'ss').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  function load() {
    catalogRequest ??= fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error('Beer catalog unavailable');
        return response.json();
      })
      .then(({ beers }) => beers.map((beer) => {
        const names = [beer.name, ...(beer.aliases || [])].map(normalize);
        return { beer, names };
      }))
      .catch((error) => {
        catalogRequest = undefined;
        throw error;
      });
    return catalogRequest;
  }

  function search(catalog, query) {
    const words = query.split(' ');
    const score = (name) => {
      if (name === query) return 4;
      if (name.startsWith(query)) return 3;
      if (name.includes(query)) return 2;
      const parts = name.split(' ');
      return words.every((word) => parts.some((part) => part.startsWith(word))) ? 1 : 0;
    };
    return catalog.map((entry) => ({ entry, rank: Math.max(...entry.names.map(score)) }))
      .filter(({ rank }) => rank)
      .sort((a, b) => b.rank - a.rank || a.entry.beer.name.length - b.entry.beer.name.length
        || a.entry.beer.name.localeCompare(b.entry.beer.name))
      .slice(0, 8).map(({ entry }) => entry.beer);
  }

  function bind(input, { choose, change, noMatch, signal }) {
    const list = document.createElement('span');
    list.className = 'beer-catalog-options';
    list.id = `beer-catalog-options-${++nextListId}`;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Пиво из каталога');
    input.insertAdjacentElement('afterend', list);
    input.setAttribute('role', 'combobox');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id);

    let matches = [];
    let active = -1;
    let request = 0;

    function close() {
      ++request;
      matches = [];
      active = -1;
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }

    function select(beer) {
      close();
      input.value = beer.name;
      choose(beer);
    }

    async function suggest() {
      close();
      const query = normalize(input.value);
      if (query.length < 2) return;
      const current = request;
      try {
        const catalog = await load();
        if (current !== request || signal?.aborted || document.activeElement !== input) return;
        matches = search(catalog, query);
        if (!matches.length) {
          noMatch();
          return;
        }
        matches.forEach((beer, index) => {
          const option = document.createElement('span');
          option.setAttribute('role', 'option');
          option.setAttribute('aria-selected', 'false');
          option.id = `${list.id}-${index}`;
          option.textContent = beer.name;
          const detail = document.createElement('small');
          detail.textContent = [
            beer.volume && `${String(beer.volume).replace('.', ',')} л`,
            beer.alcohol != null && `${String(beer.alcohol).replace('.', ',')}%`,
            beer.style,
            beer.country
          ].filter(Boolean).join(' · ');
          option.append(detail);
          option.addEventListener('mousedown', (event) => event.preventDefault());
          option.addEventListener('click', (event) => {
            event.preventDefault();
            select(beer);
          });
          list.append(option);
        });
        list.hidden = false;
        input.setAttribute('aria-expanded', 'true');
      } catch {
        if (current === request && !signal?.aborted) noMatch();
      }
    }

    input.addEventListener('input', (event) => {
      change();
      if (!event.isComposing) void suggest();
    }, { signal });
    input.addEventListener('focus', suggest, { signal });
    input.addEventListener('blur', close, { signal });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing || !matches.length) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      } else if (event.key === 'Enter' && active >= 0) {
        event.preventDefault();
        select(matches[active]);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        active = (active < 0 ? (step > 0 ? 0 : matches.length - 1)
          : (active + step + matches.length) % matches.length);
        [...list.children].forEach((option, index) => option.setAttribute('aria-selected', String(active === index)));
        const option = list.children[active];
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
      }
    }, { signal });
    signal?.addEventListener('abort', close, { once: true });
    close();
  }

  window.BeerCatalog = { bind };
})();
