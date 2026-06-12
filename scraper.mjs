import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ─────────────────────────────────────────────────────────────────────────────
// Konfigurace
// ─────────────────────────────────────────────────────────────────────────────
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const SEARCH_URL =
  process.env.SREALITY_URL ||
  'https://www.sreality.cz/hledani/prodej/byty,domy?typ-prodejce=bezrealitky';

// Kolik stránek výsledků projít. Přepiš env proměnnou MAX_PAGES (např. 999 = vše).
const MAX_PAGES = Number(process.env.MAX_PAGES || 10);

// Persistentní profil prohlížeče – sem se uloží přihlášení k prémiovému účtu.
const USER_DATA_DIR = path.join(__dirname, '.browser-profile');

const OUTPUT_CSV = path.join(__dirname, 'kontakty.csv');

// Slušné prodlevy, ať to nevypadá jako útok a neohrozí to účet.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (min, max) => min + Math.random() * (max - min);

// ─────────────────────────────────────────────────────────────────────────────
// Pomocné funkce
// ─────────────────────────────────────────────────────────────────────────────
const CMP_RE = /h\.seznam\.cz|\/cmp\/|odvolat-souhlas/i;

async function handleSeznamCmp(page) {
  // Sreality klientsky přesměruje na h.seznam.cz CMP AŽ PO domcontentloaded,
  // takže to musíme zachytit i po dobu 4 s od zavolání funkce.
  for (let attempt = 0; attempt < 4; attempt++) {
    let onCmp = false;
    const start = Date.now();
    while (Date.now() - start < 4000) {
      const currentUrl = page.url();
      if (CMP_RE.test(currentUrl)) {
        onCmp = true;
        break;
      }
      // Vyskočíme jen pokud jsme opravdu na sreality a h1 je vidět – jinak čekáme dál.
      if (currentUrl.includes('sreality.cz') &&
          await page.locator('h1').first().isVisible().catch(() => false)) break;
      await sleep(200);
    }
    if (!onCmp) return;

    console.log(`   ℹ️  CMP detekováno (${page.url()}), klikám "Zpět na službu"...`);

    // <button type="submit" formaction="/cmp/zpet" data-dot="leave"> — přesné atributy z HTML.
    const btn = page.locator('button[formaction="/cmp/zpet"], button[data-dot="leave"]').first();
    try {
      await btn.waitFor({ state: 'visible', timeout: 8000 });
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}),
        btn.click({ timeout: 5000 }),
      ]);
      await sleep(800);
    } catch (e) {
      console.log(`   ⚠️  CMP klik selhal (pokus ${attempt + 1}/4): ${e.message}`);
      await sleep(800);
    }
  }
}

async function acceptCookies(page) {
  // CMP banner se občas objeví v iframe i mimo něj. Zkusíme pár variant, tiše.
  const labels = [/souhlas/i, /přijmout vše/i, /accept all/i, /rozumím/i];
  for (const re of labels) {
    try {
      const btn = page.getByRole('button', { name: re }).first();
      if (await btn.isVisible({ timeout: 1500 })) {
        await btn.click({ timeout: 1500 });
        await sleep(400);
        return;
      }
    } catch {
      /* banner tam není – ok */
    }
  }
}

function pageUrl(base, n) {
  if (n <= 1) return base;
  const u = new URL(base);
  u.searchParams.set('strana', String(n));
  return u.toString();
}

async function collectListingLinks(page) {
  // Detailové URL na sreality mají v cestě "/detail/".
  await page.waitForSelector('a[href*="/detail/"]', { timeout: 20000 }).catch(() => {});
  // Doscrollování – výsledky se dolazují při scrollu.
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 2500);
    await sleep(jitter(400, 800));
  }
  const hrefs = await page.$$eval('a[href*="/detail/"]', (as) =>
    as.map((a) => a.href).filter(Boolean)
  );
  return [...new Set(hrefs)];
}

function parseTypeFromUrl(url) {
  // /detail/{obchod}/{typ}/{podtyp}/{lokalita-slug}/{id}
  const m = new URL(url).pathname.match(/\/detail\/([^/]+)\/([^/]+)\/([^/]+)\//);
  return { obchod: m?.[1] || '', typ: m?.[2] || '', podtyp: m?.[3] || '' };
}

async function meta(page, sel) {
  return (await page.locator(sel).first().getAttribute('content').catch(() => null)) || '';
}

async function scrapeDetail(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await handleSeznamCmp(page);
  await acceptCookies(page);

  const { obchod, typ, podtyp } = parseTypeFromUrl(url);

  const h1 = (await page.locator('h1').first().textContent().catch(() => ''))?.trim() || '';
  const ogTitle = await meta(page, 'meta[property="og:title"]');
  const ogDesc = await meta(page, 'meta[property="og:description"]');
  const title = h1 || ogTitle;

  // Cena: první výskyt "… Kč" v textu stránky je obvykle hlavní cena.
  let price = '';
  const bodyText = await page.locator('body').innerText().catch(() => '');
  const pm = bodyText.match(/([\d][\d\s ]{2,})\s*Kč/);
  if (pm) price = pm[1].replace(/[\s ]+/g, ' ').trim() + ' Kč';

  // Lokalita: druhý řádek pod h1 / z popisu (slug v URL jako fallback).
  const locSlug = decodeURIComponent(new URL(url).pathname.split('/').slice(-2, -1)[0] || '')
    .replace(/-/g, ' ');

  // Telefon bývá vidět rovnou.
  const phone = await page
    .locator('a[href^="tel:"]')
    .first()
    .getAttribute('href')
    .catch(() => null);

  // E-mail je schovaný za tlačítkem "Zobrazit e-mail" – klikneme a počkáme na mailto.
  const emailBtn = page.getByRole('button', { name: /Zobrazit e-mail/i }).first();
  if (await emailBtn.isVisible({ timeout: 2500 }).catch(() => false)) {
    await emailBtn.click().catch(() => {});
    await sleep(jitter(500, 1000));
  }

  const email = await page
    .locator('a[href^="mailto:"]')
    .first()
    .getAttribute('href', { timeout: 4000 })
    .catch(() => null);

  return {
    email: email ? email.replace(/^mailto:/, '').trim() : '',
    phone: phone ? phone.replace(/^tel:/, '').replace(/\s+/g, ' ').trim() : '',
    obchod,
    typ,
    podtyp,
    nazev: title,
    cena: price,
    lokalita: locSlug,
    popis: ogDesc.replace(/\s+/g, ' ').trim(),
    url,
  };
}

function csvEscape(v) {
  const s = String(v ?? '');
  return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const CSV_HEADER = [
  'email', 'telefon', 'obchod', 'typ', 'podtyp', 'nazev', 'cena', 'lokalita', 'popis', 'url',
];

function recToCsv(r) {
  return [r.email, r.phone, r.obchod, r.typ, r.podtyp, r.nazev, r.cena, r.lokalita, r.popis, r.url]
    .map(csvEscape)
    .join(',');
}

// Načte už hotové CSV (resume): vrátí množiny viděných URL a emailů + počet řádků.
// email je vždy 1. sloupec a url poslední – ani jeden nikdy neobsahuje čárku,
// takže je vytáhneme spolehlivě i bez plného CSV parseru.
function loadExisting(file) {
  const seenUrls = new Set();
  const seenEmails = new Set();
  let count = 0;
  if (!fs.existsSync(file)) return { seenUrls, seenEmails, count, fresh: true };
  const txt = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  for (const line of txt.split(/\r?\n/).slice(1)) {
    if (!line) continue;
    const email = line.slice(0, line.indexOf(','));
    const url = line.slice(line.lastIndexOf(',') + 1);
    if (email) seenEmails.add(email);
    if (url) seenUrls.add(url);
    count++;
  }
  return { seenUrls, seenEmails, count, fresh: false };
}

async function appendCsvLine(file, line) {
  for (let i = 0; i < 10; i++) {
    try {
      fs.appendFileSync(file, line, 'utf8');
      return;
    } catch (e) {
      if (e.code !== 'EBUSY' && e.code !== 'EACCES') throw e;
      console.log(`   ⏳  CSV zamčen (Excel?), čekám… (pokus ${i + 1}/10)`);
      await sleep(2000);
    }
  }
  throw new Error(`CSV stále zamčen po 10 pokusech: ${file}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Hlavní běh
// ─────────────────────────────────────────────────────────────────────────────
const isLogin = process.argv[2] === 'login';

async function main() {
  const ctx = await chromium.launchPersistentContext(USER_DATA_DIR, {
    headless: false, // potřebujeme vidět okno (login + kontrola)
    viewport: { width: 1366, height: 900 },
    locale: 'cs-CZ',
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const page = ctx.pages()[0] || (await ctx.newPage());

  if (isLogin) {
    await page.goto('https://www.sreality.cz/', { waitUntil: 'domcontentloaded' });
    await acceptCookies(page);
    console.log('\n👉  Přihlas se ručně ke svému prémiovému účtu v otevřeném okně.');
    console.log('    Až budeš přihlášený, stiskni ENTER tady v terminálu...\n');
    await new Promise((resolve) => process.stdin.once('data', resolve));
    console.log('✅  Session uložena do .browser-profile. Spusť: npm run scrape');
    await ctx.close();
    return;
  }

  // ── Scrape ──
  // Resume: navážeme na existující CSV (přeskočíme už hotové inzeráty a emaily).
  const { seenUrls, seenEmails, count, fresh } = loadExisting(OUTPUT_CSV);
  if (fresh) {
    fs.writeFileSync(OUTPUT_CSV, '﻿' + CSV_HEADER.join(',') + '\n', 'utf8'); // BOM + hlavička
  } else {
    console.log(`↻  Navazuji na ${OUTPUT_CSV} – už ${count} řádků, ${seenUrls.size} hotových inzerátů.`);
  }
  let written = count;

  // Ctrl+C: CSV je díky průběžnému zápisu už bezpečně na disku, jen čistě zavřeme prohlížeč.
  process.on('SIGINT', async () => {
    console.log(`\n⏹  Přerušuji. Uloženo průběžně: ${written} řádků v ${OUTPUT_CSV}`);
    try {
      await ctx.close();
    } catch {}
    process.exit(0);
  });

  for (let p = 1; p <= MAX_PAGES; p++) {
    const url = pageUrl(SEARCH_URL, p);
    console.log(`\n📄  Stránka ${p}/${MAX_PAGES}: ${url}`);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await handleSeznamCmp(page);
    await acceptCookies(page);

    const links = await collectListingLinks(page);
    console.log(`   nalezeno ${links.length} inzerátů`);
    if (links.length === 0) {
      console.log('   žádné další inzeráty – konec.');
      break;
    }

    for (let i = 0; i < links.length; i++) {
      const link = links[i];
      if (seenUrls.has(link)) {
        console.log(`   [${i + 1}/${links.length}] už zpracováno, přeskočeno`);
        continue;
      }
      try {
        const rec = await scrapeDetail(page, link);
        seenUrls.add(link);
        const tag = rec.email || rec.phone || '(nic)';
        if (rec.email && seenEmails.has(rec.email)) {
          console.log(`   [${i + 1}/${links.length}] duplicitní email, přeskočeno: ${rec.email}`);
        } else {
          if (rec.email) seenEmails.add(rec.email);
          await appendCsvLine(OUTPUT_CSV, recToCsv(rec) + '\n');
          written++;
          console.log(`   [${i + 1}/${links.length}] ${tag}`);
        }
      } catch (e) {
        console.log(`   [${i + 1}/${links.length}] chyba: ${e.message}`);
      }
      await sleep(jitter(1000, 3000)); // slušná prodleva mezi inzeráty
    }
  }

  console.log(`\n✅  Hotovo. ${written} řádků v CSV (${seenEmails.size} unikátních emailů).`);
  console.log(`   Uloženo průběžně: ${OUTPUT_CSV}`);
  await ctx.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
