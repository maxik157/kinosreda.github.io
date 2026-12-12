// Public trailer files from the corresponding Film.ru title pages, keyed by Kinopoisk ID.
const filmRuTrailers = {
    339: '1615977/Raiders-of-the-Lost-Ark-Trailer.mp4',
    409: '1615896/The-Shining-Trailer.mp4',
    461: '1615371/The-Conversation-trailer-rus.mp4',
    500: '1612169/Dog-Day-Afternoon-Trailer.mp4',
    522: '1621498/Lock-Stock-Two-Smoking-Barrels-Trailer.mp4',
    533: '1614131/The-Untouchables-Trailer.mp4',
    3984: '1618779/Donnie-Brasco-Trailer.mp4',
    4541: '1620840/THE-TRUMAN-SHOW-Trailer.mp4',
    4606: '1619766/FACE-OFF-trailer.mp4',
    5908: '1611214/King-Kong-Trailer.mp4',
    5932: '1621779/Scary-Movie-Trailer.mp4',
    8126: '1614410/Crocodile-Dundee-Trailer.mp4',
    89514: '1623746/Ratatouille-Trailer.mp4',
    195434: '1624824/No-Country-for-Old-Men-Trailer.mp4',
    258687: '1703315/Interstellar-TRAILER-rus.mp4',
    259251: '1611918/gruz-200.mp4',
    260526: '1623808/Epic-Movie-Trailer.mp4',
    262771: '1627155/99-Francs-Trailer.mp4',
    281869: '1627097/Sex-And-The-City.mp4',
    484791: '50974990/method.mp4',
    570402: '18624735/Avatar%EF%BC%9A_Fire_and_Ash_%EF%BD%9C_Official_Trailer.mp4',
    739642: '3074966/Everest-Trailer-rus.mp4',
    1378893: '50762861/Bugonia-Trailer.mp4',
    464475: '50497185/uKNgeS1A5Ik9jWws.mp4',
    4922904: '50263389/Saltburn___Official_Trailer.mp4',
    5096161: '50478612/BlackBerry-trailer-rus.mp4',
    5437094: '50742419/One_Battle_After_Another___Official_Trailer.mp4',
    5452841: '51080620/Backrooms-Trailer-rus-final.mp4',
    6636327: '51182446/sisu-2-trailer-1.mp4',
    7605770: '51051955/sirat-trailer-rus.mp4',
    9996729: '51232044/kombucha-season-1-trailer-1.mp4',
    10355286: '51162182/Obsession-Trailer-rus.mp4'
};

export function trailerUrlsFor(info) {
    const saved = String(info?.trailerUrl || '').trim();
    const path = Object.hasOwn(filmRuTrailers, info?.externalId) ? filmRuTrailers[info.externalId] : '';
    return [...new Set([/^https:\/\//i.test(saved) ? saved : '', path ? `https://www.film.ru/sites/default/files/trailers/${path}` : ''].filter(Boolean))];
}
