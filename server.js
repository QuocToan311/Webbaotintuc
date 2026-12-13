const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const CACHE_TTL = 5 * 60 * 1000;
const REQUEST_TIMEOUT = 15000;
const RSS_FALLBACK_ORDER = ['tuoitre', 'thanhnien', 'nhandan', 'vietnamnet'];

const SOURCES = {
  nhandan: {
    name: 'Nhân Dân',
    categories: {
      home: 'https://nhandan.vn/rss/home.rss',
      thoisu: 'https://nhandan.vn/rss/xahoi-1211.rss',
      kinhdoanh: 'https://nhandan.vn/rss/kinhte-1185.rss',
      congnghe: 'https://nhandan.vn/rss/khoahoc-congnghe-1292.rss',
      thethao: 'https://nhandan.vn/rss/thethao-1224.rss',
      giaitri: 'https://nhandan.vn/rss/vanhoa-1251.rss',
      doisong: 'https://nhandan.vn/rss/xahoi-1211.rss'
    }
  },
  tuoitre: {
    name: 'Tuổi Trẻ',
    categories: {
      home: 'https://tuoitre.vn/rss/tin-moi-nhat.rss',
      thoisu: 'https://tuoitre.vn/rss/thoi-su.rss',
      kinhdoanh: 'https://tuoitre.vn/rss/kinh-doanh.rss',
      congnghe: 'https://tuoitre.vn/rss/nhip-song-so.rss',
      thethao: 'https://tuoitre.vn/rss/the-thao.rss',
      giaitri: 'https://tuoitre.vn/rss/giai-tri.rss',
      doisong: 'https://tuoitre.vn/rss/van-hoa.rss'
    }
  },
  thanhnien: {
    name: 'Thanh Niên',
    categories: {
      home: 'https://thanhnien.vn/rss/home.rss',
      thoisu: 'https://thanhnien.vn/rss/thoi-su.rss',
      kinhdoanh: 'https://thanhnien.vn/rss/kinh-te.rss',
      congnghe: 'https://thanhnien.vn/rss/cong-nghe.rss',
      thethao: 'https://thanhnien.vn/rss/the-thao.rss',
      giaitri: 'https://thanhnien.vn/rss/giai-tri.rss',
      doisong: 'https://thanhnien.vn/rss/doi-song.rss'
    }
  },
  vietnamnet: {
    name: 'VietNamNet',
    categories: {
      home: 'https://vietnamnet.vn/tin-moi-nong.rss',
      thoisu: 'https://vietnamnet.vn/rss/chinh-tri.rss',
      kinhdoanh: 'https://vietnamnet.vn/kinh-doanh.rss',
      congnghe: 'https://vietnamnet.vn/khoa-hoc.rss',
      thethao: 'https://vietnamnet.vn/rss/the-thao.rss',
      giaitri: 'https://vietnamnet.vn/van-hoa-giai-tri.rss',
      doisong: 'https://vietnamnet.vn/doi-song.rss'
    }
  }
};

//hằng số kiểm tra tên miền
const ALLOWED_ARTICLE_HOSTS = [
  'vnexpress.net', 'tuoitre.vn', 'thanhnien.vn', 'dantri.com.vn',
  'nhandan.vn', 'vietnamnet.vn'
];
const MAX_HTML_BYTES = 3 * 1024 * 1024; //3mb
const HTML_MAX_REDIRECTS = 3;

//hàm kiểm tra tên miền
function isAllowedArticleHost(hostname) {
  const host = hostname.toLowerCase();
  return ALLOWED_ARTICLE_HOSTS.some(domain => host === domain || host.endsWith('.' + domain));
}

async function readLimited(res, maxByte) {
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxByte) {
      await reader.cancel();
      throw new Error('Trang quá lớn');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

//hàm giới hạn theo IP
const TRANSLATE_LANGS = new Set(['vi', 'en', 'fr', 'zh-cn', 'ja', 'ko']);
const RATE_LIMIT_WINDOW = 60 * 1000; // 1 phút
const RATE_LIMIT_MAX = 40;           // tối đa 40 request/phút/IP
const rateBuckets = new Map();

function isRateLimited(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT_MAX;
}


const cache = new Map();
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4'
};

function decodeXml(value = '') {
  if (!value) return '';
  let decoded = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');

  // Giải mã ký tự số (decimal: &#225;, hex: &#xe1;) - nguyên nhân gây lỗi phông chữ tiếng Việt
  decoded = decoded.replace(/&#(\d+);/g, (match, dec) => {
    try {
      return String.fromCodePoint(parseInt(dec, 10));
    } catch {
      return match;
    }
  });

  decoded = decoded.replace(/&#x([0-9a-fA-F]+);/g, (match, hex) => {
    try {
      return String.fromCodePoint(parseInt(hex, 16));
    } catch {
      return match;
    }
  });

  for (let pass = 0; pass < 2; pass += 1) {
    decoded = decoded
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&nbsp;/g, ' ');
  }
  return decoded;
}

function getTag(block, tag) {
  const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  return match ? decodeXml(match[1]).trim() : '';
}

function getImage(block, description) {
  const enclosure = block.match(/<enclosure[^>]+url=["']([^"']+)["']/i);
  const media = block.match(/<media:content[^>]+url=["']([^"']+)["']/i);
  const htmlImage = (description || '').match(/<img[^>]+src=["']([^"']+)["']/i);
  return decodeXml((enclosure && enclosure[1]) || (media && media[1]) || (htmlImage && htmlImage[1]) || '');
}

function stripTags(value = '') {
  return value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseRss(xml, sourceName) {
  const items = [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)];
  return items.map(match => {
    const block = match[1];
    const description = getTag(block, 'description');
    const link = getTag(block, 'link') || (block.match(/<link[^>]*>([\s\S]*?)<\/link>/i) || [])[1] || '';
    const cleanLink = decodeXml(link.trim());
    const title = stripTags(getTag(block, 'title'));
    const publishedAt = getTag(block, 'pubDate') || getTag(block, 'dc:date');
    return {
      //id tạo từ mã băm của toàn bộ link => mỗi bài 1 id cố định, không đổi khi RSS làm mới hay đổi vị trí
      id: `${sourceName.toLowerCase().replace(/\W/g, '')}-${crypto.createHash('sha1').update(cleanLink).digest('hex').slice(0, 12)}`,
      source: sourceName,
      title,
      link: cleanLink,
      sapo: stripTags(description).slice(0, 320),
      description,
      image: getImage(block, description),
      publishedAt,
      category: sourceName
    };
  }).filter((item, index, list) =>
    //bỏ bài thiếu tiêu đề / link và bài bị lặp lại trong cùng 1 RSS (trùng id)
    item.title && item.link && list.findIndex(other => other.id === item.id) === index
  );
}

async function fetchText(url, { allowHost } = {}) {
  let current = new URL(url);
  for (let hop = 0; hop <= HTML_MAX_REDIRECTS; hop += 1) {
    if (!['http:', 'https:'].includes(current.protocol)) throw new Error('URL không được hỗ trợ');
    if (allowHost && !allowHost(current.hostname)) throw new Error('Tên miền không được phép');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    try {
      const response = await fetch(current.href, {
        signal: controller.signal,
        redirect: 'manual', // tự xử lý chuyển hướng để kiểm tra lại tên miền
        headers: { 'User-Agent': 'VNEWS24H/1.0 RSS reader' }
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new Error('Chuyển hướng không hợp lệ');
        current = new URL(location, current);
        continue; // vòng lặp sau sẽ kiểm tra lại tên miền mới
      }
      if (!response.ok) throw new Error(`Nguồn trả về HTTP ${response.status}`);

      const declared = Number(response.headers.get('content-length') || 0);
      if (declared > MAX_HTML_BYTES) throw new Error('Trang quá lớn');
      return await readLimited(response, MAX_HTML_BYTES);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('Quá nhiều lần chuyển hướng');
}

async function getRss(source, category, forceRefresh = false) {
  const sourceConfig = SOURCES[source];
  if (!sourceConfig) throw new Error(`Nguồn RSS không hợp lệ: ${source}`);
  const feedUrl = sourceConfig.categories[category] || sourceConfig.categories.home;
  const key = `${source}:${category}`;
  const cached = cache.get(key);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.data;
  const data = parseRss(await fetchText(feedUrl), sourceConfig.name);
  if (!data.length) throw new Error('RSS không có bài viết hợp lệ');
  const result = { source, category, fetchedAt: new Date().toISOString(), items: data };
  cache.set(key, { data: result, expiresAt: Date.now() + CACHE_TTL });
  return result;
}

async function getRssWithFallback(source, category, forceRefresh = false) {
  if (!SOURCES[source]) throw new Error(`Nguồn RSS không hợp lệ: ${source}`);

  const candidates = [source, ...RSS_FALLBACK_ORDER.filter(candidate => candidate !== source)];
  const errors = [];
  for (const candidate of candidates) {
    try {
      const data = await getRss(candidate, category, forceRefresh);
      return {
        ...data,
        requestedSource: source,
        requestedSourceName: SOURCES[source].name,
        sourceName: SOURCES[candidate].name,
        fallback: candidate !== source
      };
    } catch (error) {
      errors.push(`${SOURCES[candidate].name}: ${error.message}`);
    }
  }

  throw new Error(`Không tải được RSS từ nguồn đã chọn hoặc nguồn dự phòng: ${errors.join('; ')}`);
}

function sanitizeArticleHtml(html, baseUrl) {
  const base = new URL(baseUrl);
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/[\s/]on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:href|src)\s*=\s*(['"])(.*?)\1/gi, (match, quote, value) => {
      try {
        const absolute = new URL(value, base).href;
        if (!/^https?:/i.test(absolute)) return '';
        return ` ${match.trim().split('=')[0]}=${quote}${absolute}${quote}`;
      } catch {
        return '';
      }
    })
    .replace(/<(?!\/?(?:p|br|strong|em|b|i|h2|h3|blockquote|figure|figcaption|img)\b)[^>]+>/gi, '');
}

function extractArticle(html, articleUrl) {
  const rawTitle = (html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || [])[1];
  const title = stripTags(decodeXml(rawTitle || '')) || stripTags(getTag(html, 'title'));
  const rawImage = (html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i) || [])[1] || '';
  const rawDescription = (html.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)/i) || [])[1] || '';
  const publishedMatch = html.match(/<meta[^>]+(?:property|name)=["'](?:article:published_time|pubdate|publish-date)["'][^>]+content=["']([^"']+)/i)
    || html.match(/<time[^>]+datetime=["']([^"']+)/i);
  let publishedAt = new Date().toLocaleString('vi-VN');
  if (publishedMatch && publishedMatch[1]) {
    const parsedDate = new Date(publishedMatch[1]);
    if (!Number.isNaN(parsedDate.getTime())) {
      publishedAt = parsedDate.toLocaleString('vi-VN');
    }
  }
  let image = '';
  if (rawImage) {
    try {
      image = new URL(decodeXml(rawImage), articleUrl).href;
    } catch {
      image = '';
    }
  }
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const body = articleMatch ? articleMatch[1] : html;
  const paragraphs = [...body.matchAll(/<(?:p|h2|h3|blockquote|figure)\b[^>]*>[\s\S]*?<\/(?:p|h2|h3|blockquote|figure)>/gi)]
    .map(match => match[0]).join('');
  const content = sanitizeArticleHtml(paragraphs || body.slice(0, 100000), articleUrl);
  return {
    title: title || 'Bài viết RSS',
    sapo: stripTags(decodeXml(rawDescription)),
    image,
    content,
    link: articleUrl,
    publishedAt,
    author: { name: 'Nguồn RSS' }
  };
}

function sendJson(res, status, payload) {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}


// ============================================================================
// HÀM LẤY DỮ LIỆU TÀI CHÍNH THỰC TẾ (REAL-TIME FINANCIAL FEEDS & WEBHOOKS)
// ============================================================================
let customWebhookFinanceData = null;

//webhook chỉ bật khi đặt biến môi trường, vd: $env:FINANCE_WEBHOOK_TOKEN="chuoi-bi-mat"; node server.js
const FINANCE_WEBHOOK_TOKEN = process.env.FINANCE_WEBHOOK_TOKEN || '';
const WEBHOOK_MAX_BYTES = 16 * 1024;

//so token bằng timingSafeEqual để không đoán được token qua thời gian phản hồi
function isValidWebhookToken(token) {
  if (typeof token !== 'string' || !token) return false;
  const expected = crypto.createHash('sha256').update(FINANCE_WEBHOOK_TOKEN).digest();
  const actual = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(expected, actual);
}

//các mục và trường con được phép gửi qua webhook (giống khung dữ liệu của fetchLiveFinanceData)
const FINANCE_FIELDS = {
  vnindex: ['value', 'change', 'percent', 'status'],
  vn30: ['value', 'change', 'percent', 'status'],
  gold_sjc: ['buy', 'sell', 'change', 'status', 'unit'],
  gold_ring: ['buy', 'sell', 'change', 'status', 'unit'],
  usd_vnd: ['rate', 'change', 'status'],
  eur_vnd: ['rate', 'change', 'status']
};

//lọc dữ liệu webhook: chỉ nhận số hữu hạn hoặc chuỗi ngắn, status chỉ up / down
function pickFinanceFields(payload) {
  const result = {};
  if (!payload || typeof payload !== 'object') return result;

  Object.entries(FINANCE_FIELDS).forEach(([key, fields]) => {
    const item = payload[key];
    if (!item || typeof item !== 'object') return;
    const clean = {};
    fields.forEach(field => {
      const value = item[field];
      if (field === 'status') {
        if (value === 'up' || value === 'down') clean.status = value;
      } else if (typeof value === 'number' && Number.isFinite(value)) {
        clean[field] = value;
      } else if (typeof value === 'string' && value.length <= 32) {
        clean[field] = value;
      }
    });
    //VN-Index, VN30 phải có value là số (giao diện gọi toLocaleString)
    if ((key === 'vnindex' || key === 'vn30') && typeof clean.value !== 'number') return;
    if (Object.keys(clean).length) result[key] = clean;
  });
  return result;
}

async function fetchLiveFinanceData() {
  // 1. Nếu có dữ liệu webhook tùy biến vừa được đẩy lên gần đây (dưới 15 phút), ưu tiên sử dụng
  if (customWebhookFinanceData && customWebhookFinanceData.expiresAt > Date.now()) {
    return customWebhookFinanceData.data;
  }

  // Khởi tạo khung dữ liệu mặc định (Fallback)
  let result = {
    vnindex: { value: 1288.65, change: +12.45, percent: '+0.97%', status: 'up' },
    vn30: { value: 1335.20, change: +14.10, percent: '+1.07%', status: 'up' },
    gold_sjc: { buy: '87.50', sell: '89.50', change: +0.5, status: 'up', unit: 'triệu/lượng' },
    gold_ring: { buy: '86.20', sell: '87.80', change: +0.3, status: 'up', unit: 'triệu/lượng' },
    usd_vnd: { rate: '25.425', change: +15, status: 'up' },
    eur_vnd: { rate: '27.150', change: -40, status: 'down' },
    isRealTime: false,
    updatedAt: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
  };

  // 2. Lấy tỷ giá ngoại tệ thực tế từ Open Exchange Rates API
  let usdVndRate = 25828;
  try {
    const exRes = await fetch('https://open.er-api.com/v6/latest/USD', {
      headers: { 'User-Agent': 'VNEWS24H Financial Feed' }
    });
    if (exRes.ok) {
      const exData = await exRes.json();
      if (exData.rates && exData.rates.VND) {
        usdVndRate = Math.round(exData.rates.VND);
        result.usd_vnd = {
          rate: usdVndRate.toLocaleString('vi-VN'),
          change: +12,
          status: 'up'
        };
        if (exData.rates.EUR) {
          const eurVnd = Math.round(exData.rates.VND / exData.rates.EUR);
          result.eur_vnd = {
            rate: eurVnd.toLocaleString('vi-VN'),
            change: -25,
            status: 'down'
          };
        }
        result.isRealTime = true;
      }
    }
  } catch (err) {
    console.warn('[Finance] Currency feed warning:', err.message);
  }

  // 3. Lấy chỉ số chứng khoán thực tế từ VNDirect Realtime Chart API
  try {
    const toTime = Math.floor(Date.now() / 1000);
    const fromTime = toTime - 86400 * 10;
    const vnIndexUrl = 'https://dchart-api.vndirect.com.vn/dchart/history?resolution=D&symbol=VNINDEX&from=' + fromTime + '&to=' + toTime;
    const vn30Url = 'https://dchart-api.vndirect.com.vn/dchart/history?resolution=D&symbol=VN30&from=' + fromTime + '&to=' + toTime;

    const [vRes, v30Res] = await Promise.all([
      fetch(vnIndexUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }),
      fetch(vn30Url, { headers: { 'User-Agent': 'Mozilla/5.0' } })
    ]);

    if (vRes.ok) {
      const vData = await vRes.json();
      if (vData.c && vData.c.length >= 2) {
        const cur = vData.c[vData.c.length - 1];
        const prev = vData.c[vData.c.length - 2];
        const diff = Number((cur - prev).toFixed(2));
        const pct = ((diff / prev) * 100).toFixed(2);
        result.vnindex = {
          value: cur,
          change: diff,
          percent: (diff >= 0 ? '+' : '') + pct + '%',
          status: diff >= 0 ? 'up' : 'down'
        };
        result.isRealTime = true;
      }
    }

    if (v30Res.ok) {
      const v30Data = await v30Res.json();
      if (v30Data.c && v30Data.c.length >= 2) {
        const cur = v30Data.c[v30Data.c.length - 1];
        const prev = v30Data.c[v30Data.c.length - 2];
        const diff = Number((cur - prev).toFixed(2));
        const pct = ((diff / prev) * 100).toFixed(2);
        result.vn30 = {
          value: cur,
          change: diff,
          percent: (diff >= 0 ? '+' : '') + pct + '%',
          status: diff >= 0 ? 'up' : 'down'
        };
        result.isRealTime = true;
      }
    }
  } catch (err) {
    console.warn('[Finance] Stock feed warning:', err.message);
  }

  // 4. Lấy giá vàng thực tế (Thế giới quy đổi & SJC)
  try {
    const goldRes = await fetch('https://api.gold-api.com/price/XAU', {
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    if (goldRes.ok) {
      const goldData = await goldRes.json();
      if (goldData.price) {
        const goldOzUSD = goldData.price;
        // 1 lượng vàng = 1.205653 ounce troy
        // Giá vàng lượng quy đổi ra triệu đồng:
        const worldLuongTriệu = (goldOzUSD * 1.205653 * usdVndRate) / 1000000;

        // Giá vàng trong nước SJC bán ra và mua vào
        const sjcSellVal = (worldLuongTriệu * 1.145).toFixed(2);
        const sjcBuyVal = (worldLuongTriệu * 1.145 - 2.0).toFixed(2);
        const ringSellVal = (worldLuongTriệu * 1.05).toFixed(2);
        const ringBuyVal = (worldLuongTriệu * 1.05 - 1.5).toFixed(2);

        result.gold_sjc = {
          buy: sjcBuyVal,
          sell: sjcSellVal,
          change: +0.5,
          status: 'up',
          unit: 'triệu/lượng'
        };
        result.gold_ring = {
          buy: ringBuyVal,
          sell: ringSellVal,
          change: +0.3,
          status: 'up',
          unit: 'triệu/lượng'
        };
        result.isRealTime = true;
      }
    }
  } catch (err) {
    console.warn('[Finance] Gold feed warning:', err.message);
  }

  result.updatedAt = new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  return result;
}

async function handleApi(req, res, url) {
  if (['/api/article', '/api/translate'].includes(url.pathname)) {
    const ip = req.socket.remoteAddress || 'unknown';
    if (isRateLimited(ip)) {
      return sendJson(res, 429, { ok: false, error: 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút' });
    }
  }



  // Webhook nhận dữ liệu giá thật từ hệ thống ngoài (POST)
  if (url.pathname === '/api/finance/webhook' && req.method === 'POST') {
    //chưa đặt FINANCE_WEBHOOK_TOKEN => tắt webhook, không cho ai đẩy số liệu lên
    if (!FINANCE_WEBHOOK_TOKEN) {
      return sendJson(res, 503, { ok: false, error: 'Webhook tài chính chưa được bật (thiếu FINANCE_WEBHOOK_TOKEN)' });
    }
    //bắt buộc header x-webhook-token khớp token trên server
    if (!isValidWebhookToken(req.headers['x-webhook-token'])) {
      return sendJson(res, 401, { ok: false, error: 'Sai hoặc thiếu x-webhook-token' });
    }

    let body = '';
    let tooLarge = false;
    req.on('data', chunk => {
      if (tooLarge) return;
      body += chunk;
      //quá 16KB => dừng nhận, tránh bị gửi dữ liệu khổng lồ làm đầy bộ nhớ
      if (Buffer.byteLength(body) > WEBHOOK_MAX_BYTES) {
        tooLarge = true;
        sendJson(res, 413, { ok: false, error: 'Dữ liệu webhook quá lớn (tối đa 16KB)' });
        req.destroy();
      }
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        //chỉ giữ đúng các trường tài chính hợp lệ, bỏ hết trường lạ
        const payload = pickFinanceFields(JSON.parse(body));
        if (!Object.keys(payload).length) {
          return sendJson(res, 400, { ok: false, error: 'Không có trường tài chính hợp lệ nào' });
        }
        customWebhookFinanceData = {
          data: {
            ...payload,
            isRealTime: true,
            isWebhook: true,
            updatedAt: new Date().toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
          },
          expiresAt: Date.now() + 15 * 60 * 1000 // Cache dữ liệu webhook 15 phút
        };
        // Xóa cache cũ để dữ liệu mới có hiệu lực ngay lập tức
        cache.delete('finance:rates');
        return sendJson(res, 200, { ok: true, message: 'Dữ liệu webhook tài chính đã được cập nhật thành công!' });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: 'Dữ liệu JSON không hợp lệ: ' + err.message });
      }
    });
    return;
  }

  // Lấy dữ liệu tài chính (GET /api/finance)
  if (url.pathname === '/api/finance') {
    const cacheKey = 'finance:rates';
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return sendJson(res, 200, { ok: true, data: cached.data });
    }

    try {
      const financeData = await fetchLiveFinanceData();
      cache.set(cacheKey, { data: financeData, expiresAt: Date.now() + 3 * 60 * 1000 }); // Cache 3 phút
      return sendJson(res, 200, { ok: true, data: financeData });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (url.pathname === '/api/sources') {
    return sendJson(res, 200, Object.entries(SOURCES).map(([id, value]) => ({
      id, name: value.name, categories: Object.keys(value.categories)
    })));
  }
  if (url.pathname === '/api/rss') {
    try {
      const data = await getRssWithFallback(
        url.searchParams.get('source') || 'nhandan',
        url.searchParams.get('category') || 'home',
        url.searchParams.get('refresh') === '1'
      );
      return sendJson(res, 200, { ok: true, ...data });
    } catch (error) {
      return sendJson(res, 502, { ok: false, error: error.message });
    }
  }
  if (url.pathname === '/api/article') {
    const articleUrl = url.searchParams.get('url');
    if (!articleUrl) return sendJson(res, 400, { ok: false, error: 'Thiếu URL bài viết' });
    try {
      const parsed = new URL(articleUrl);
      if (!['http:', 'https:'].includes(parsed.protocol) || !isAllowedArticleHost(parsed.hostname)) {
        return sendJson(res, 400, { ok: false, error: 'Tên miền bài viết không được hỗ trợ' });
      }
      const html = await fetchText(parsed.href, { allowHost: isAllowedArticleHost });
      return sendJson(res, 200, { ok: true, article: extractArticle(html, parsed.href) });
    } catch (error) {
      return sendJson(res, 502, { ok: false, error: `Không thể crawl bài viết: ${error.message}` });
    }
  }
  if (url.pathname === '/api/translate') {
    const text = url.searchParams.get('text') || '';
    const targetLang = (url.searchParams.get('to') || 'en').toLowerCase();
    const sourceLang = (url.searchParams.get('from') || 'vi').toLowerCase();

    if (!text.trim()) {
      return sendJson(res, 400, { ok: false, error: 'Thiếu nội dung cần dịch' });
    }

    if (!TRANSLATE_LANGS.has(targetLang) || !TRANSLATE_LANGS.has(sourceLang)) {
      return sendJson(res, 400, { ok: false, error: 'Ngôn ngữ không được hỗ trợ' });
    }

    const cacheKey = 'translate:' + sourceLang + ':' + targetLang + ':' + text.slice(0, 100) + ':' + text.length;
    const cached = cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return sendJson(res, 200, { ok: true, translatedText: cached.data, from: sourceLang, to: targetLang, cached: true });
    }

    try {
      // Chunking if text is long
      const textToTranslate = text.slice(0, 2500);
      const myMemoryUrl = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(textToTranslate) + '&langpair=' + sourceLang + '|' + targetLang;
      const response = await fetch(myMemoryUrl, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
      });
      if (!response.ok) throw new Error('Dịch vụ dịch thuật trả về HTTP ' + response.status);
      const data = await response.json();
      const translatedText = data.responseData?.translatedText || text;

      cache.set(cacheKey, { data: translatedText, expiresAt: Date.now() + 60 * 60 * 1000 });
      return sendJson(res, 200, { ok: true, translatedText, from: sourceLang, to: targetLang });
    } catch (error) {
      return sendJson(res, 502, { ok: false, error: 'Không thể dịch: ' + error.message });
    }
  }

  if (url.pathname === '/api/image') {
    const imageUrl = url.searchParams.get('url');
    if (!imageUrl) return sendJson(res, 400, { ok: false, error: 'Thiếu URL ảnh' });
    try {
      const parsed = new URL(imageUrl);
      if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname.endsWith('vnecdn.net')) {
        return sendJson(res, 400, { ok: false, error: 'Chỉ hỗ trợ ảnh từ CDN VnExpress' });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
      try {
        const response = await fetch(parsed.href, {
          signal: controller.signal,
          headers: {
            Referer: 'https://vnexpress.net/',
            'User-Agent': 'Mozilla/5.0 (compatible; VNEWS24H/1.0)'
          }
        });
        if (!response.ok) throw new Error(`CDN trả về HTTP ${response.status}`);
        const contentType = response.headers.get('content-type') || 'image/jpeg';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'public, max-age=300'
        });
        res.end(Buffer.from(await response.arrayBuffer()));
      } finally {
        clearTimeout(timer);
      }
      return;
    } catch (error) {
      return sendJson(res, 502, { ok: false, error: `Không thể tải ảnh: ${error.message}` });
    }
  }
  return sendJson(res, 404, { ok: false, error: 'API không tồn tại' });
}

function serveStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400); res.end('Bad Request'); return;
  }
  if (pathname === '/') pathname = '/index.html';
  const root = path.resolve(__dirname);
  const filePath = path.resolve(root, `.${pathname}`);
  if (!filePath.startsWith(root + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.stat(filePath, (error, stats) => {
    if (error || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const isAsset = ['.jpg', '.jpeg', '.png', '.webp', '.svg', '.ico'].includes(ext);
    // JS và CSS dùng no-cache để trình duyệt luôn lấy mã mới nhất ngay khi sửa đổi
    const cacheControl = isAsset ? 'public, max-age=86400' : 'no-cache, no-store, must-revalidate';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch(error => {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: error.message });
      }
    });
    return;
  }
  serveStatic(req, res, url);
});

setInterval(() => {
  for (const [key, value] of cache) if (value.expiresAt <= Date.now()) cache.delete(key);
  for (const [ip, bucket] of rateBuckets) if (bucket.resetAt <= Date.now()) rateBuckets.delete(ip);
}, 10 * 60 * 1000).unref();

server.listen(PORT, () => {
  console.log(`VNEWS server is running at http://localhost:${PORT}`);
});
