const BASE = "https://rutracker.org/forum/";

function decodeEntities(value = "") {
  return value
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function textOf(html = "") {
  return decodeEntities(html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ").trim());
}

function parseSize(raw = "") {
  const match = raw.replace(/\s/g, "").replace(",", ".").toLowerCase()
    .match(/([\d.]+)\s*(байт|b|кб|kb|мб|mb|гб|gb|тб|tb)/i);
  if (!match) return 0;
  const value = Number(match[1]);
  const unit = match[2];
  const power = /^(тб|tb)$/i.test(unit) ? 4
    : /^(гб|gb)$/i.test(unit) ? 3
    : /^(мб|mb)$/i.test(unit) ? 2
    : /^(кб|kb)$/i.test(unit) ? 1 : 0;
  return Math.round(value * Math.pow(1024, power));
}

function parseDate(raw = "") {
  const months = { янв:0, фев:1, мар:2, апр:3, май:4, июн:5, июл:6, авг:7, сен:8, окт:9, ноя:10, дек:11 };
  const match = raw.toLowerCase().match(/(\d{1,2})[-\s.]?(янв|фев|мар|апр|май|июн|июл|авг|сен|окт|ноя|дек)[а-я]*[-\s.]?(\d{2,4})/);
  if (match) {
    let year = Number(match[3]);
    if (year < 100) year += year >= 70 ? 1900 : 2000;
    return new Date(year, months[match[2]], Number(match[1]));
  }
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? new Date(0) : date;
}

function parseRows(html) {
  const rows = html.match(/<tr\b[^>]*id=["']trs-tr-\d+["'][^>]*>[\s\S]*?<\/tr>/gi)
    || html.match(/<tr\b[^>]*>[\s\S]*?class=["'][^"']*topictitle[\s\S]*?<\/tr>/gi) || [];
  const results = [];

  for (const row of rows) {
    const topicId = (row.match(/data-topic_id=["'](\d+)["']/i)
      || row.match(/viewtopic\.php\?t=(\d+)/i) || [])[1];
    const titleMatch = row.match(/<a\b[^>]*class=["'][^"']*topictitle[^"']*["'][^>]*>([\s\S]*?)<\/a>/i)
      || row.match(/<a\b[^>]*href=["'][^"']*viewtopic\.php\?t=\d+[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!topicId || !titleMatch) continue;

    const title = textOf(titleMatch[1]);
    const cells = row.match(/<td\b[^>]*>[\s\S]*?<\/td>/gi) || [];
    const cellTexts = cells.map(textOf);
    const sizeCell = cells.find(cell => /data-ts_text=/i.test(cell)) || "";
    const sizeRaw = textOf(sizeCell) || cellTexts.find(value => /\b(?:байт|[KMGT]B|[KMGT]Б)\b/i.test(value)) || "";
    const seeders = row.match(/class=["'][^"']*seedmed[^"']*["'][^>]*>([\d-]+)/i);
    const leechers = row.match(/class=["'][^"']*leechmed[^"']*["'][^>]*>([\d-]+)/i);
    const downloads = row.match(/title=["']Торрент скачан["'][^>]*>[\s\S]*?<b[^>]*>([\d]+)/i);
    const dateText = cellTexts.find(value => /\d{1,2}[-\s.]?(?:янв|фев|мар|апр|май|июн|июл|авг|сен|окт|ноя|дек)/i.test(value)) || "";
    const hashMatch = row.match(/(?:btih:|[?&]h=)([a-f\d]{40})/i);
    const hash = hashMatch ? hashMatch[1].toLowerCase() : "";
    const magnetMatch = row.match(/href=["'](magnet:\?[^"']+)["']/i);
    const link = magnetMatch ? decodeEntities(magnetMatch[1])
      : hash ? "magnet:?xt=urn:btih:" + hash : BASE + "dl.php?t=" + topicId;

    results.push({
      title,
      link,
      seeders: Math.max(0, Number(seeders?.[1] || 0)),
      leechers: Math.max(0, Number(leechers?.[1] || 0)),
      downloads: Number(downloads?.[1] || 0),
      accuracy: "medium",
      hash,
      size: parseSize(sizeRaw),
      date: parseDate(dateText)
    });
  }
  return results;
}

function filterResults(results, exclusions = []) {
  const blocked = exclusions.filter(Boolean).map(value => String(value).toLowerCase());
  const seen = new Set();
  return results.filter(item => {
    const title = item.title.toLowerCase();
    if (blocked.some(word => title.includes(word))) return false;
    const key = item.hash || item.link || title;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function search(query, term) {
  const fetcher = query.fetch || fetch;
  const url = BASE + "tracker.php?" + new URLSearchParams({ nm: term });
  const response = await fetcher(url, { headers: { Accept: "text/html,application/xhtml+xml" } });
  if (!response.ok) throw new Error("RuTracker вернул HTTP " + response.status + ". Проверь доступность сайта и подключение.");

  const html = await response.text();
  if (/login\.php|login_username/i.test(html) && !/id=["']tor-tbl["']/i.test(html)) {
    throw new Error("RuTracker требует вход в аккаунт. Эта версия расширения не поддерживает авторизацию.");
  }
  if (!/id=["']tor-tbl["']/i.test(html) && !/trs-tr-\d+/i.test(html)) {
    throw new Error("RuTracker вернул неизвестную страницу. Возможно, появилась CAPTCHA, блокировка или изменилась разметка.");
  }
  return filterResults(parseRows(html), query.exclusions || []);
}

function titlesOf(query) {
  return [...new Set((query.titles || []).map(title => String(title || "").trim()).filter(Boolean))].slice(0, 3);
}

function episodeTerms(query) {
  const titles = titlesOf(query);
  const episode = Number(query.absoluteEpisodeNumber || query.episode);
  if (!Number.isFinite(episode) || episode <= 0) return titles;
  const padded = String(episode).padStart(2, "0");
  return titles.flatMap(title => [title + " " + padded, title + " - " + padded]);
}

async function searchTerms(query, terms) {
  const collected = [];
  for (const term of [...new Set(terms)].slice(0, 3)) {
    collected.push(...await search(query, term));
  }
  return filterResults(collected, query.exclusions || []);
}

export default new class extends TorrentSource {
  async test() {
    const response = await fetch(BASE + "tracker.php", { headers: { Accept: "text/html" } });
    if (!response.ok) throw new Error("RuTracker недоступен: HTTP " + response.status);
    return true;
  }

  async single(query) {
    return searchTerms(query, episodeTerms(query));
  }

  async batch(query) {
    const titles = titlesOf(query);
    const results = await searchTerms(query, titles);
    return results.map(item => ({ ...item, type: "batch" }));
  }

  async movie(query) {
    return searchTerms(query, titlesOf(query));
  }
};
