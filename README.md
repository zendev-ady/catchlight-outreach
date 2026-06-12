# catchlight-outreach scraper

Playwright scraper pro stahování kontaktů (email, telefon) z inzerátů na Sreality.cz — pouze prodej bez realitky (`typ-prodejce=bezrealitky`). Výsledky ukládá do `kontakty.csv`.

## Požadavky

- Node.js 18+
- `npm install` (nainstaluje Playwright)
- Prémiový účet na Sreality.cz (bez něj nejsou vidět kontakty)

## První spuštění — přihlášení

```
npm run login
```

Otevře se okno prohlížeče. Přihlas se ručně ke svému prémiovému účtu na Sreality, pak stiskni **Enter** v terminálu. Session se uloží do `.browser-profile/` a použije se při každém dalším spuštění.

## Spuštění scraperu

```
npm run scrape
```

Projde výsledky hledání (výchozí: 10 stránek), otevře každý inzerát a stáhne email + telefon. Průběžně zapisuje do `kontakty.csv` — při přerušení (`Ctrl+C`) jsou data zachována.

### Volitelné parametry přes proměnné prostředí

| Proměnná | Výchozí | Popis |
|---|---|---|
| `MAX_PAGES` | `10` | Počet stránek výsledků (nastav `999` pro vše) |
| `SREALITY_URL` | prodej bytů+domů bez RK | Vlastní URL hledání ze Sreality |

**Příklad — 50 stránek:**
```
MAX_PAGES=50 npm run scrape
```

**Příklad — vlastní hledání:**
```
SREALITY_URL="https://www.sreality.cz/hledani/prodej/byty?typ-prodejce=bezrealitky&lokalita=Praha" npm run scrape
```

## Resume — navazování na předchozí běh

Pokud `kontakty.csv` existuje, scraper automaticky přeskočí již zpracované URL a duplicitní emaily. Stačí znovu spustit `npm run scrape`.

## Poznámky

### CMP stránka (odvolání souhlasu)

Sreality někdy přesměruje na stránku **h.seznam.cz/html/odvolat-souhlas.html** — dialog Seznamu pro odvolání souhlasu s cookies. Scraper se snaží automaticky kliknout na **„Zpět na službu"**, ale **toto tlačítko momentálně nefunguje spolehlivě** a je potřeba ho někdy překliknout ručně v okně prohlížeče.

Pokud scraper „zasekne" na inzerátu déle než obvykle, zkontroluj okno prohlížeče — možná čeká na tuto CMP stránku. Klikni na **„Zpět na službu"** a scraper pokračuje sám.

### CSV zamčený Excelem

Pokud máš `kontakty.csv` otevřený v Excelu, scraper na zápis počká (až 20 s) a zkusí to znovu — v konzoli uvidíš `⏳ CSV zamčen (Excel?), čekám…`. Zavři Excel a scraper pokračuje.

### Výstupní soubor

`kontakty.csv` — sloupcová hlavička:

```
email, telefon, obchod, typ, podtyp, nazev, cena, lokalita, popis, url
```

Soubor je uložen s BOM (UTF-8) pro správné otevření v Excelu.
