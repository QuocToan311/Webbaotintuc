/* ==========================================================================
   VNEWS 24H - Core Application Logic & Interactions
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  initRssIntegration();
  initClockAndDate();
  initTicker();
  initThemeToggle();
  initBookmarks();
  initAudioPlayer();
  initPollWidget();
  initNewsletter();
  initArticleReader();
  initSearch();
  initCategoryNavigation();
  initWeather();
  initNetworkStatusListener();
  initFinanceWidget();
});

//trạng thái RSS (nguồn, chuyên mục, danh sách tin...) nằm trong store.getState().rss
//AbortController không phải dữ liệu thuần nên giữ ngoài store
let rssRequestController = null;

const rssCategoryMap = {
  'Trang chủ': 'home',
  'Thời sự': 'thoisu',
  'Kinh doanh': 'kinhdoanh',
  'Công nghệ AI': 'congnghe',
  'Thể thao': 'thethao',
  'Văn hóa & Đời sống': 'doisong'
};

let activeSubTagFilter = 'Tất cả';

function initRssIntegration() {
  const sourceSelect = document.getElementById('rss-source-select');
  const refreshBtn = document.getElementById('rss-refresh-btn');
  const loadMoreBtn = document.getElementById('rss-load-more-btn');

  //dropdown hiện đúng nguồn báo đã lưu từ lần trước
  if (sourceSelect) sourceSelect.value = store.getState().rss.source;

  //vẽ lại khi store thay đổi
  let prevRss = store.getState().rss;
  store.subscribe(() => {
    const rss = store.getState().rss;
    //danh sách tin hoặc số tin hiển thị đổi => vẽ lại tin
    //tải lỗi nhưng giữ tin cũ => danh sách không đổi, vẫn phải vẽ lại để xóa skeleton loading
    const failedKeepingOldItems = rss.status === 'error' && prevRss.status === 'loading';
    if (rss.items !== prevRss.items || rss.visibleCount !== prevRss.visibleCount || failedKeepingOldItems) renderRssNews();
    //trạng thái tải đổi => bật / tắt icon xoay của nút làm mới
    if (rss.status !== prevRss.status) renderRssRefreshButton(rss.status);
    prevRss = rss;
  });

  if (sourceSelect) {
    sourceSelect.addEventListener('change', () => {
      store.dispatch(actions.changeRssSource(sourceSelect.value));
      loadRssFeed(true);
    });
  }
  if (refreshBtn) refreshBtn.addEventListener('click', () => loadRssFeed(true));
  if (loadMoreBtn) loadMoreBtn.addEventListener('click', () => {
    store.dispatch(actions.loadMoreRss());
    //đọc lại store sau khi dispatch để báo đúng số tin đang hiện
    const { items, visibleCount } = store.getState().rss;
    showToast(`Đã tải thêm bài viết (Đang hiển thị ${Math.min(visibleCount, items.length)}/${items.length} bài)`);
  });

  //mỗi lần mở trang bỏ qua cache server để lấy tin mới nhất
  loadRssFeed(true);
  //tự làm mới mỗi 5 phút: chạy ngầm, giữ số tin đã 'Xem thêm', không hiện toast
  setInterval(() => loadRssFeed(false, true), 5 * 60 * 1000);
}

async function loadRssFeed(forceRefresh, isBackground = false) {
  //đang có request cũ => hủy để không bị tin cũ đè lên tin mới
  if (rssRequestController) rssRequestController.abort();
  const requestController = new AbortController();
  rssRequestController = requestController;

  //báo cho store biết đang bắt đầu tải
  store.dispatch(actions.requestRss());

  // Hiển thị Skeleton Loading khi người dùng chủ động làm mới hoặc đổi danh mục
  if (forceRefresh) {
    showRssSkeletonLoading();
  }

  try {
    //lấy nguồn và chuyên mục hiện tại từ store
    const { source, category } = store.getState().rss;
    const query = new URLSearchParams({
      source,
      category,
      ...(forceRefresh ? { refresh: '1' } : {})
    });
    let result;
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (requestController.signal.aborted) return;
      try {
        const response = await fetch(`/api/rss?${query}`, {
          signal: requestController.signal,
          cache: forceRefresh ? 'no-store' : 'default'
        });
        result = await response.json();
        if (!response.ok || !result.ok) {
          const error = new Error(result.error || 'Không thể tải RSS');
          error.retryable = response.status >= 500;
          throw error;
        }
        break;
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        if (error.retryable === false || attempt === maxAttempts - 1) throw error;
        await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
      }
    }

    const items = result.items.map(normalizeRssArticle);
    if (result.source !== source) {
      store.dispatch(actions.changeRssSource(result.source));
      const sourceSelect = document.getElementById('rss-source-select');
      if (sourceSelect) sourceSelect.value = result.source;
    }
    //lưu tin vào store => subscribe ở initRssIntegration sẽ tự gọi renderRssNews
    store.dispatch(actions.receiveRss(items, isBackground));

    NEWS_DATA.breakingNews = items.slice(0, 8).map(item => item.title);
    //danh sách phát Báo Nói tự cập nhật theo rss.items (subscribe trong initAudioPlayer)
    if (!isBackground) {
      if (result.fallback) {
        showToast(`Nguồn ${result.requestedSourceName} không khả dụng, đã tự chuyển sang ${result.sourceName}`);
      } else {
        showToast(`Đã cập nhật ${items.length} tin từ ${result.sourceName || result.source}`);
      }
    }
  } catch (error) {
    //request bị hủy vì đã có request mới => bỏ qua
    if (error.name === 'AbortError') return;

    console.error('RSS loading failed:', error);
    //lưu lỗi vào store, reducer tự quyết giữ tin cũ hay dùng dữ liệu mẫu
    store.dispatch(actions.failRss(error.message, getFallbackArticles()));

    if (!isBackground) {
      showToast(store.getState().rss.isFallback
        ? 'RSS tạm thời không khả dụng, đang dùng dữ liệu mẫu'
        : 'Không làm mới được RSS, đang giữ tin cũ');
    }
  }
}

function renderRssRefreshButton(status) {
  const refreshBtn = document.getElementById('rss-refresh-btn');
  if (!refreshBtn) return;

  //đang tải => khóa nút và cho icon xoay
  const isLoading = status === 'loading';
  refreshBtn.disabled = isLoading;
  refreshBtn.classList.toggle('is-loading', isLoading);
}

function normalizeRssArticle(item) {
  return {
    ...item,
    image: decodeXmlEntities(item.image || ''),
    category: item.category || 'Tin tức',
    publishedAt: item.publishedAt ? new Date(item.publishedAt).toLocaleString('vi-VN') : 'Mới cập nhật',
    readTime: '3 phút đọc',
    author: { name: item.source || 'Nguồn RSS' }
  };
}

function getFallbackArticles() {
  return [NEWS_DATA.mainHero, ...NEWS_DATA.subHeroes, ...NEWS_DATA.businessNews].map(item => ({
    ...item,
    link: item.link || '',
    source: 'Dữ liệu mẫu'
  }));
}

function renderRssNews() {
  //lấy danh sách tin và số tin hiển thị từ store
  const { items: rssArticles, visibleCount: rssVisibleCount } = store.getState().rss;
  const visible = rssArticles.slice(0, rssVisibleCount);
  if (!visible.length) return;

  const hero = visible[0];
  const subHeroes = visible.slice(1, 3);
  const feed = visible.slice(3, 9);
  const heroImg = document.querySelector('.main-hero-media img');
  const heroTitle = document.querySelector('.main-hero-title');
  const heroSapo = document.querySelector('.main-hero-sapo');
  const heroAuthorAvatar = document.querySelector('.hero-actions-row .author-avatar');
  const heroAuthorName = document.querySelector('.hero-actions-row .author-name');
  const heroMeta = document.querySelector('.hero-actions-row .hero-meta');
  const heroBookmarkBtn = document.querySelector('.hero-actions-row .btn-action-icon');
  const heroReadBtn = document.querySelector('.hero-actions-row .btn-read-now');
  if (heroImg) {
    if (hero.image) heroImg.src = imageUrl(hero.image);
    heroImg.alt = hero.title || '';
  }
  if (heroTitle) {
    heroTitle.textContent = hero.title;
    heroTitle.onclick = () => openReaderModal(hero);
  }
  if (heroSapo) heroSapo.textContent = hero.sapo || '';
  if (heroAuthorAvatar) {
    if (hero.author?.avatar) {
      heroAuthorAvatar.src = hero.author.avatar;
      heroAuthorAvatar.alt = hero.author.name || '';
      heroAuthorAvatar.hidden = false;
    } else {
      heroAuthorAvatar.hidden = true;
    }
  }
  if (heroAuthorName) heroAuthorName.textContent = hero.author?.name || hero.source || 'Nguồn RSS';
  if (heroMeta) heroMeta.textContent = [hero.publishedAt, hero.readTime].filter(Boolean).join(' • ');
  if (heroBookmarkBtn) heroBookmarkBtn.onclick = () => toggleBookmark(hero);
  if (heroReadBtn) heroReadBtn.onclick = () => openReaderModal(hero);
  const heroMedia = document.querySelector('.main-hero-media');
  if (heroMedia) heroMedia.onclick = () => openReaderModal(hero);
  const subContainer = document.querySelector('.sub-hero-col');
  if (subContainer) {
    subContainer.innerHTML = subHeroes.map(article => `
      <article class="sub-hero-card" data-rss-id="${escapeAttribute(article.id)}">
        <div class="card-media">
          <span class="category-tag blue">${escapeHtml(article.category)}</span>
          <img src="${escapeAttribute(imageUrl(article.image || fallbackImage(article)))}" alt="${escapeAttribute(article.title)}" loading="lazy" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1504711434969-e33886168f5c?w=800&auto=format&fit=crop&q=80'">
        </div>
        <div class="card-body">
          <h3 class="card-title">${escapeHtml(article.title)}</h3>
          <div class="card-meta"><span class="time-read"><i class="fa-regular fa-clock"></i> ${escapeHtml(article.publishedAt)}</span><span>${escapeHtml(article.source || '')}</span></div>
        </div>
      </article>
    `).join('');
    subContainer.querySelectorAll('[data-rss-id]').forEach(card => card.addEventListener('click', () => openReaderModal(findRssArticle(card.dataset.rssId))));
  }
  const feedContainer = document.getElementById('feed-list-container');
  if (feedContainer) {
    feedContainer.innerHTML = feed.map(article => `
      <div class="feed-item" data-rss-id="${escapeAttribute(article.id)}">
        <span class="feed-item-time">${escapeHtml(article.publishedAt)}</span>
        <p class="feed-item-title">${escapeHtml(article.title)}</p>
      </div>
    `).join('');
    feedContainer.querySelectorAll('[data-rss-id]').forEach(item => item.addEventListener('click', () => openReaderModal(findRssArticle(item.dataset.rssId))));
  }
  const grid = document.getElementById('rss-news-grid');
  if (grid) {
    const gridArticles = filterBySubTag(visible, activeSubTagFilter);
    if (!gridArticles.length) {
      grid.innerHTML = `<p style="grid-column: 1 / -1; color: var(--text-muted); padding: 1.5rem 0;">Không có bài viết nào phù hợp với bộ lọc "${escapeHtml(activeSubTagFilter)}".</p>`;
    } else {
      grid.innerHTML = gridArticles.map(article => `
        <article class="news-card" data-rss-id="${escapeAttribute(article.id)}">
          <div class="card-media"><span class="category-tag blue">${escapeHtml(article.category)}</span><img src="${escapeAttribute(imageUrl(article.image || fallbackImage(article)))}" alt="${escapeAttribute(article.title)}" loading="lazy" onerror="this.onerror=null;this.src='https://images.unsplash.com/photo-1504711434969-e33886168f5c?w=800&auto=format&fit=crop&q=80'"></div>
          <div class="card-body"><h3 class="card-title">${escapeHtml(article.title)}</h3><p class="card-sapo">${escapeHtml(article.sapo || '')}</p><div class="card-meta"><span>${escapeHtml(article.publishedAt)}</span><span>${escapeHtml(article.source || '')}</span></div></div>
        </article>
      `).join('');
      grid.querySelectorAll('[data-rss-id]').forEach(card => card.addEventListener('click', () => openReaderModal(findRssArticle(card.dataset.rssId))));
    }
  }
  const loadMoreBtn = document.getElementById('rss-load-more-btn');
  const statusEl = document.getElementById('load-more-status');
  if (loadMoreBtn) {
    const remaining = Math.max(rssArticles.length - rssVisibleCount, 0);
    loadMoreBtn.hidden = remaining === 0;
    loadMoreBtn.innerHTML = `<i class="fa-solid fa-angles-down"></i> <span>Xem Thêm Nhiều Bài Viết (Còn ${remaining} bài)</span>`;
  }
  if (statusEl) {
    statusEl.textContent = `Đang hiển thị ${Math.min(rssVisibleCount, rssArticles.length)} trên tổng số ${rssArticles.length} bài viết mới nhất`;
  }

  //vẽ lại tin xong => tô nhạt các tin đã đọc
  markReadArticles();
}

//tin đã có trong lịch sử đọc => thêm class is-read (tiêu đề nhạt màu hơn)
//chỉ đổi class chứ không vẽ lại cả danh sách để ảnh không bị tải lại
function markReadArticles() {
  const state = store.getState();
  document.querySelectorAll('[data-rss-id]').forEach(el => {
    el.classList.toggle('is-read', selectors.isRead(state, el.dataset.rssId));
  });
}

function filterBySubTag(articles, tag) {
  if (!tag || tag === 'Tất cả') return articles;
  const keywordMap = {
    'Tài chính': ['tai chinh', 'ngan hang', 'chung khoan', 'vn-index', 'lai suat', 'gia vang', 'usd', 'ty gia', 'tien'],
    'Bất động sản': ['bat dong san', 'nha o', 'chung cu', 'dat đai', 'dat dai', 'du an', 'do thi'],
    'Khởi nghiệp': ['khoi nghiep', 'startup', 'doi moi', 'cong nghe', 'ai', 'doanh nghiep']
  };
  const keywords = keywordMap[tag] || [normalizeSearchText(tag)];
  return articles.filter(item => {
    const text = normalizeSearchText(`${item.title || ''} ${item.sapo || ''} ${item.category || ''}`);
    return keywords.some(kw => text.includes(kw));
  });
}

function findRssArticle(id) {
  const rssArticles = store.getState().rss.items;
  return rssArticles.find(article => article.id === id) || getFallbackArticles().find(article => article.id === id) || rssArticles[0];
}

function fallbackImage(article) {
  const cat = (article?.category || '').toLowerCase();
  if (cat.includes('kinh') || cat.includes('tài')) {
    return 'https://images.unsplash.com/photo-1611974789855-9c2a0a7236a3?w=800&auto=format&fit=crop&q=80';
  }
  if (cat.includes('công') || cat.includes('khoa') || cat.includes('ai')) {
    return 'https://images.unsplash.com/photo-1466611653911-95081537e5b7?w=800&auto=format&fit=crop&q=80';
  }
  if (cat.includes('thao')) {
    return 'https://images.unsplash.com/photo-1508098682722-e99c43a406b2?w=800&auto=format&fit=crop&q=80';
  }
  return 'https://images.unsplash.com/photo-1504711434969-e33886168f5c?w=1200&auto=format&fit=crop&q=80';
}

function imageUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(decodeXmlEntities(url), window.location.href);
    return parsed.hostname.endsWith('vnecdn.net')
      ? `/api/image?url=${encodeURIComponent(parsed.href)}`
      : parsed.href;
  } catch {
    return '';
  }
}

function decodeXmlEntities(value) {
  return String(value).replace(/&amp;/g, '&');
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function escapeAttribute(value = '') {
  return escapeHtml(value);
}

function safeHtml(html = '') {
  if (!window.DOMPurify) return escapeHtml(html); // CDN lỗi thì hiện dạng chữ thường
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'b', 'i', 'h2', 'h3', 'blockquote', 'figure', 'figcaption', 'img'],
    ALLOWED_ATTR: ['src', 'alt', 'title', 'loading']
  });
}


/* ==========================================================================
   1. Live Clock & Calendar
   ========================================================================== */
function initClockAndDate() {
  const dateEl = document.getElementById('current-date');
  const clockEl = document.getElementById('current-time');
  if (!dateEl) return;

  const daysVi = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

  function updateTime() {
    const now = new Date();
    const dayName = daysVi[now.getDay()];
    const dateStr = `${dayName}, ${now.getDate().toString().padStart(2, '0')}/${(now.getMonth() + 1).toString().padStart(2, '0')}/${now.getFullYear()}`;
    const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;

    dateEl.textContent = dateStr;
    if (clockEl) clockEl.textContent = timeStr;
  }

  updateTime();
  setInterval(updateTime, 1000);
}

/* ==========================================================================
   2. Breaking News Ticker
   ========================================================================== */
function initTicker() {
  const tickerText = document.getElementById('ticker-text');
  const btnPrev = document.getElementById('ticker-prev');
  const btnNext = document.getElementById('ticker-next');
  if (!tickerText) return;

  let currentIndex = 0;
  let intervalId = null;

  function getTickerItems() {
    const rssItems = store.getState().rss.items;
    if (rssItems && rssItems.length > 0) {
      return rssItems.slice(0, 8);
    }
    return NEWS_DATA.breakingNews.map((title, idx) => ({
      id: idx === 0 ? 'hero-01' : `sub-0${(idx % 2) + 1}`,
      title
    }));
  }

  function showNews(index) {
    const items = getTickerItems();
    if (!items.length) return;
    const safeIndex = ((index % items.length) + items.length) % items.length;
    currentIndex = safeIndex;
    const item = items[safeIndex];
    tickerText.style.opacity = '0';
    tickerText.style.transform = 'translateY(10px)';
    setTimeout(() => {
      tickerText.textContent = item.title;
      tickerText.dataset.tickerId = item.id || '';
      tickerText.style.opacity = '1';
      tickerText.style.transform = 'translateY(0)';
    }, 180);
  }

  function nextNews() {
    const items = getTickerItems();
    if (!items.length) return;
    showNews((currentIndex + 1) % items.length);
  }

  function prevNews() {
    const items = getTickerItems();
    if (!items.length) return;
    showNews((currentIndex - 1 + items.length) % items.length);
  }

  function startAutoPlay() {
    stopAutoPlay();
    intervalId = setInterval(nextNews, 4500);
  }

  function stopAutoPlay() {
    if (intervalId) clearInterval(intervalId);
  }

  tickerText.addEventListener('click', (e) => {
    e.preventDefault();
    const id = tickerText.dataset.tickerId;
    if (id) openReaderModalById(id);
    else openReaderModalById('hero-01');
  });

  showNews(0);
  startAutoPlay();

  if (btnNext) btnNext.addEventListener('click', () => { nextNews(); startAutoPlay(); });
  if (btnPrev) btnPrev.addEventListener('click', () => { prevNews(); startAutoPlay(); });

  tickerText.parentElement.addEventListener('mouseenter', stopAutoPlay);
  tickerText.parentElement.addEventListener('mouseleave', startAutoPlay);
}

/* ==========================================================================
   3. Dark / Light Theme Toggle
   ========================================================================== */
function initThemeToggle() {
  const themeToggleBtn = document.getElementById('theme-toggle-btn');
  const themeIcon = document.getElementById('theme-icon');
  const themeLabel = document.getElementById('theme-label');

  //vẽ lại theme mỗi khi preferences.theme trong store thay đổi
  let prevTheme = store.getState().preferences.theme;
  store.subscribe(() => {
    const theme = store.getState().preferences.theme;
    if (theme !== prevTheme) applyTheme(getActiveTheme());
    prevTheme = theme;
  });

  applyTheme(getActiveTheme());

  if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
      const newTheme = getActiveTheme() === 'dark' ? 'light' : 'dark';
      //gửi lựa chọn vào store => store tự lưu localStorage, subscribe tự gọi applyTheme
      store.dispatch(actions.setTheme(newTheme));
      showToast(`Đã chuyển sang giao diện ${newTheme === 'dark' ? 'Tối' : 'Sáng'}`);
    });
  }

  function getActiveTheme() {
    return store.getState().preferences.theme || 'light';
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);

    if (themeIcon) {
      themeIcon.className = theme === 'dark' ? 'fa-solid fa-moon' : 'fa-solid fa-sun';
    }

    if (themeLabel) {
      themeLabel.textContent = theme === 'dark' ? 'Chế độ Tối' : 'Chế độ Sáng';
    }
  }
}

/* ==========================================================================
   4. Bookmarks & Offline Reading System
   ========================================================================== */
function initBookmarks() {
  const bookmarkBtn = document.getElementById('bookmark-toggle-btn'); 
  const drawerBackdrop = document.getElementById('drawer-backdrop');
  const drawerCloseBtn = document.getElementById('drawer-close-btn');

  updateBookmarkUI();

  renderHistoryList();

  let prevState = store.getState();
  store.subscribe(() => {
    const state = store.getState();
    if (state.bookmarks !== prevState.bookmarks || state.offline !== prevState.offline) {
      updateBookmarkUI();
      const openedArticle = store.getState().reader.article;
      if (openedArticle) updateOfflineButtonState(openedArticle.id);
    }
    //lịch sử đọc thay đổi => vẽ lại tab 'Đọc gần đây' và tô nhạt tin đã đọc
    if (state.history !== prevState.history) {
      renderHistoryList();
      markReadArticles();
    }
    prevState = state;
  });

  //bấm tab 'Đã lưu' / 'Đọc gần đây' trong ngăn kéo
  document.querySelectorAll('.drawer-tab').forEach(tab => {
    tab.addEventListener('click', () => switchDrawerTab(tab.dataset.tab));
  });

  if (bookmarkBtn) {
    bookmarkBtn.addEventListener('click', openBookmarksDrawer);
  }

  if (drawerCloseBtn) {
    drawerCloseBtn.addEventListener('click', closeBookmarksDrawer);
  }

  if (drawerBackdrop) {
    drawerBackdrop.addEventListener('click', closeBookmarksDrawer);
  }
}

function openBookmarksDrawer() {
  const drawer = document.getElementById('bookmarks-drawer');
  const drawerBackdrop = document.getElementById('drawer-backdrop');

  if (drawer && drawerBackdrop) {
    renderBookmarksList();
    //mở ngăn kéo từ nút Đã lưu => luôn về tab 'Đã lưu'
    switchDrawerTab('bookmarks');
    drawer.classList.add('active');
    drawerBackdrop.classList.add('active');
  }
}

function closeBookmarksDrawer() {
  const drawer = document.getElementById('bookmarks-drawer');
  const drawerBackdrop = document.getElementById('drawer-backdrop');

  if (drawer && drawerBackdrop) {
    drawer.classList.remove('active');
    drawerBackdrop.classList.remove('active');
  }
}

function toggleBookmark(article) {
  const wasBookmarked = selectors.isBookmarked(store.getState(), article.id);
  store.dispatch(actions.toggleBookmark(article));
  showToast(wasBookmarked ? 'Đã xóa khỏi danh sách đọc sau' : 'Đã lưu bài viết vào danh sách đọc sau');
}

function updateBookmarkUI() {
  const badge = document.getElementById('bookmark-count');

  if (badge) {
    badge.textContent = store.getState().bookmarks.length;
  }

  renderBookmarksList();
}

function renderBookmarksList() {
  const { bookmarks, offline: offlineArticles } = store.getState();
  const listEl = document.getElementById('bookmarks-list');
  if (!listEl) return;

  if (bookmarks.length === 0) {
    listEl.innerHTML = `
      <div style="text-align: center; padding: 3rem 1rem; color: var(--text-muted);">
        <i class="fa-regular fa-bookmark" style="font-size: 2.5rem; margin-bottom: 1rem; display: block; opacity: 0.5;"></i>
        <p style="font-weight: 600;">Chưa có bài viết nào được lưu</p>
        <p style="font-size: 0.8125rem; margin-top: 0.35rem;">Bấm biểu tượng lưu tại mỗi bài báo để xem lại sau bất cứ lúc nào.</p>
      </div>
    `;
    return;
  }

    listEl.innerHTML = bookmarks.map(item => {
    const isOffline = offlineArticles.some(off => off.id === item.id);
    return `
    <div class="bookmark-item" style="display: flex; gap: 0.75rem; padding-bottom: 0.75rem; border-bottom: 1px solid var(--border-subtle); align-items: center;">
      <div style="flex: 1;">
        <div style="display: flex; align-items: center; gap: 0.4rem;">
          <span style="font-size: 0.7rem; font-weight: 700; color: var(--accent-crimson); text-transform: uppercase;">${escapeHtml(item.category || 'Tin tức')}</span>
          ${isOffline ? '<span class="offline-status-badge"><i class="fa-solid fa-cloud-arrow-down"></i> Sẵn sàng đọc Offline</span>' : ''}
        </div>
        <h5 class="bookmark-open" data-id="${escapeAttribute(item.id)}" style="font-size: 0.85rem; font-weight: 600; line-height: 1.35; margin: 0.2rem 0; cursor: pointer;">${escapeHtml(item.title)}</h5>
        <span style="font-size: 0.75rem; color: var(--text-muted);">${escapeHtml(item.readTime || '3 phút đọc')}</span>
      </div>
      <button class="bookmark-remove" data-id="${escapeAttribute(item.id)}" style="color: var(--text-muted); padding: 0.4rem; border-radius: 4px;" title="Xóa">
        <i class="fa-solid fa-trash-can"></i>
      </button>
    </div>
  `;
  }).join('');

  // Gán bằng "=" (không dùng addEventListener) để mỗi lần render không bị gắn trùng
  listEl.onclick = (event) => {
    const openEl = event.target.closest('.bookmark-open');
    const removeEl = event.target.closest('.bookmark-remove');
    if (openEl) {
      openReaderModalById(openEl.dataset.id);
      closeBookmarksDrawer();
    } else if (removeEl) {
      toggleBookmark({ id: removeEl.dataset.id });
    }
  };
}

//đổi tab trong ngăn kéo, tab = 'bookmarks' | 'history'
function switchDrawerTab(tab) {
  const bookmarksList = document.getElementById('bookmarks-list');
  const historyList = document.getElementById('history-list');
  const titleEl = document.getElementById('drawer-title-text');

  //đổi trạng thái nút tab
  document.querySelectorAll('.drawer-tab').forEach(btn => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  //hiện danh sách của tab đang chọn
  if (bookmarksList) bookmarksList.hidden = tab !== 'bookmarks';
  if (historyList) historyList.hidden = tab !== 'history';

  //đổi tiêu đề ngăn kéo
  if (titleEl) titleEl.textContent = tab === 'history' ? 'Bài Viết Đọc Gần Đây' : 'Bài Viết Đã Lưu Đọc Sau';
}

function formatReadAt(timestamp) {
  const minutes = Math.floor((Date.now() - timestamp) / 60000);
  if (minutes < 1) return 'Vừa xong';
  if (minutes < 60) return `${minutes} phút trước`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} giờ trước`;

  const date = new Date(timestamp);
  const pad = number => String(number).padStart(2, '0');
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function renderHistoryList() {
  const history = store.getState().history;
  const listEl = document.getElementById('history-list');
  if (!listEl) return;

  //chưa đọc bài nào => hiện hướng dẫn
  if (history.length === 0) {
    listEl.innerHTML = `
      <div style="text-align: center; padding: 3rem 1rem; color: var(--text-muted);">
        <i class="fa-solid fa-clock-rotate-left" style="font-size: 2.5rem; margin-bottom: 1rem; display: block; opacity: 0.5;"></i>
        <p style="font-weight: 600;">Chưa có bài viết nào được đọc</p>
        <p style="font-size: 0.8125rem; margin-top: 0.35rem;">Các bài bạn mở đọc sẽ tự hiện ở đây (tối đa ${HISTORY_MAX} bài gần nhất).</p>
      </div>
    `;
    return;
  }

  //thanh trên cùng: số bài + nút xóa toàn bộ
  const toolbar = `
    <div class="history-toolbar">
      <span>${history.length} bài đọc gần nhất</span>
      <button type="button" class="history-clear-btn">
        <i class="fa-solid fa-trash-can"></i> Xóa lịch sử
      </button>
    </div>
  `;

  listEl.innerHTML = toolbar + history.map(item => `
    <div class="bookmark-item" style="display: flex; gap: 0.75rem; padding-bottom: 0.75rem; border-bottom: 1px solid var(--border-subtle); align-items: center;">
      <div style="flex: 1;">
        <span style="font-size: 0.7rem; font-weight: 700; color: var(--accent-crimson); text-transform: uppercase;">${escapeHtml(item.category || item.source || 'Tin tức')}</span>
        <h5 class="history-open" data-id="${escapeAttribute(item.id)}" style="font-size: 0.85rem; font-weight: 600; line-height: 1.35; margin: 0.2rem 0; cursor: pointer;">${escapeHtml(item.title)}</h5>
        <span style="font-size: 0.75rem; color: var(--text-muted);"><i class="fa-regular fa-clock"></i> Đọc ${escapeHtml(formatReadAt(item.readAt))}</span>
      </div>
      <button class="history-remove" data-id="${escapeAttribute(item.id)}" style="color: var(--text-muted); padding: 0.4rem; border-radius: 4px;" title="Xóa khỏi lịch sử">
        <i class="fa-solid fa-trash-can"></i>
      </button>
    </div>
  `).join('');

  //gán bằng "=" giống danh sách Đã lưu để không bị gắn trùng sự kiện
  listEl.onclick = (event) => {
    const openEl = event.target.closest('.history-open');
    const removeEl = event.target.closest('.history-remove');
    const clearEl = event.target.closest('.history-clear-btn');
    if (openEl) {
      openReaderModalById(openEl.dataset.id);
      closeBookmarksDrawer();
    } else if (removeEl) {
      store.dispatch(actions.removeHistory(removeEl.dataset.id));
    } else if (clearEl) {
      //hỏi lại trước khi xóa hết
      if (confirm('Xóa toàn bộ lịch sử đọc?')) store.dispatch(actions.clearHistory());
    }
  };
}
/* ==========================================================================
   5. Continuous Audio News Playlist (Phát Danh Sách Tin Tức Tự Động)
   ========================================================================== */
//bài đang đọc, đang phát hay dừng nằm trong store.getState().audio
//danh sách phát lấy bằng selectAudioPlaylist(store.getState())
//2 biến dưới đây không phải dữ liệu nên để ngoài store (giống AbortController của RSS)
let audioTimerInterval = null; //đồng hồ 00:12, chỉ chạy khi đang phát
let audioSpeechToken = 0;      //tăng mỗi lần đọc bài mới / dừng => bỏ qua sự kiện onend, onerror của bài cũ

function initAudioPlayer() {
  const playBtn = document.getElementById('audio-play-toggle');
  const prevBtn = document.getElementById('audio-prev-btn');
  const nextBtn = document.getElementById('audio-next-btn');
  const drawerToggle = document.getElementById('playlist-drawer-toggle');
  const dropdown = document.getElementById('playlist-dropdown');
  const container = document.getElementById('playlist-items-container');

  //vẽ lần đầu (chưa có tin RSS thì hiện tin mẫu)
  renderAudioPlayer();

  //vẽ lại khi bài đang đọc / trạng thái phát / tin RSS thay đổi
  let prevAudio = store.getState().audio;
  let prevItems = store.getState().rss.items;
  store.subscribe(() => {
    const state = store.getState();
    if (state.audio !== prevAudio || state.rss.items !== prevItems) renderAudioPlayer();
    //bắt đầu / dừng / sang bài mới => chạy lại đồng hồ
    if (state.audio.isPlaying !== prevAudio.isPlaying || state.audio.startedAt !== prevAudio.startedAt) {
      updateAudioTimer();
    }
    prevAudio = state.audio;
    prevItems = state.rss.items;
  });

  if (playBtn) {
    playBtn.addEventListener('click', toggleAudioPlay);
  }

  if (prevBtn) {
    prevBtn.addEventListener('click', playPrevTrack);
  }

  if (nextBtn) {
    nextBtn.addEventListener('click', playNextTrack);
  }

  //bấm 1 bài trong danh sách => phát bài đó (thay cho onclick viết trong HTML)
  if (container) {
    container.addEventListener('click', (e) => {
      const row = e.target.closest('[data-track-id]');
      if (!row) return;
      const playlist = selectAudioPlaylist(store.getState());
      playTrackAt(playlist.findIndex(track => track.id === row.dataset.trackId));
    });
  }

  if (drawerToggle && dropdown) {
    drawerToggle.addEventListener('click', () => {
      const isOpen = dropdown.classList.toggle('open');
      drawerToggle.classList.toggle('active', isOpen);
    });
  }
}

//vẽ thanh Báo Nói và danh sách phát theo store
function renderAudioPlayer() {
  const state = store.getState();
  const { track, isPlaying } = state.audio;
  const playlist = selectAudioPlaylist(state);
  const index = selectAudioIndex(state);

  //chưa bấm phát => hiện tin 1, đang đọc bài đã trôi khỏi RSS => vẫn hiện bài đang đọc
  const shownTrack = track || playlist[0];
  if (!shownTrack) return;

  const titleEl = document.getElementById('audio-track-title');
  const subEl = document.getElementById('audio-track-sub');
  const badgeEl = document.getElementById('playlist-badge');
  const barEl = document.getElementById('audio-highlight-bar');
  const playIcon = document.getElementById('audio-play-icon');

  if (titleEl) titleEl.textContent = shownTrack.title;
  if (subEl) subEl.textContent = `${shownTrack.category} • ${shownTrack.source} • Tự động chuyển bài tiếp theo`;
  if (badgeEl) {
    badgeEl.textContent = !track || index >= 0
      ? `Tin ${Math.max(index, 0) + 1} / ${playlist.length}`
      : `Tin cũ • ${playlist.length} tin mới`;
  }
  if (barEl) barEl.classList.toggle('audio-playing', isPlaying);
  if (playIcon) playIcon.className = isPlaying ? 'fa-solid fa-pause' : 'fa-solid fa-play';

  renderPlaylistDropdown(playlist, track ? index : 0);
}

function renderPlaylistDropdown(playlist, activeIndex) {
  const container = document.getElementById('playlist-items-container');
  if (!container || playlist.length === 0) return;

  //tiêu đề lấy từ RSS => phải escape
  container.innerHTML = playlist.map((item, idx) => `
    <div class="playlist-track-row ${idx === activeIndex ? 'active' : ''}" data-track-id="${escapeAttribute(item.id)}">
      <div class="playlist-track-left">
        <span class="playlist-track-idx">${String(idx + 1).padStart(2, '0')}</span>
        <span class="playlist-track-name">${escapeHtml(item.title)}</span>
      </div>
      <i class="fa-solid fa-volume-high playlist-track-playing-icon"></i>
    </div>
  `).join('');
}

//đồng hồ đếm giây: tính từ audio.startedAt trong store
function updateAudioTimer() {
  const { isPlaying, startedAt } = store.getState().audio;
  const timeDisplay = document.getElementById('audio-time-display');

  clearInterval(audioTimerInterval);
  audioTimerInterval = null;

  if (!isPlaying || !startedAt) {
    if (timeDisplay) timeDisplay.textContent = '00:00 / 00:00';
    return;
  }

  const renderTime = () => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    const mins = Math.floor(seconds / 60).toString().padStart(2, '0');
    const secs = (seconds % 60).toString().padStart(2, '0');
    if (timeDisplay) timeDisplay.textContent = `${mins}:${secs} / Auto`;
  };
  renderTime();
  audioTimerInterval = setInterval(renderTime, 1000);
}

function playNextTrack() {
  const playlist = selectAudioPlaylist(store.getState());
  if (playlist.length === 0) return;
  const index = selectAudioIndex(store.getState());
  //hết danh sách thì quay lại tin 1, bài đang đọc đã trôi khỏi RSS cũng bắt đầu từ tin 1
  playTrackAt(index < 0 || index >= playlist.length - 1 ? 0 : index + 1);
}

function playPrevTrack() {
  const playlist = selectAudioPlaylist(store.getState());
  if (playlist.length === 0) return;
  const index = selectAudioIndex(store.getState());
  //đang ở tin 1 thì quay về bài cuối
  playTrackAt(index > 0 ? index - 1 : playlist.length - 1);
}

function toggleAudioPlay() {
  const state = store.getState();
  if (state.audio.isPlaying) {
    pauseAudio();
    return;
  }
  //phát tiếp đúng bài vừa dừng, chưa phát lần nào hoặc bài đã trôi khỏi RSS thì phát tin 1
  playTrackAt(Math.max(selectAudioIndex(state), 0));
}

//đọc bài ở vị trí index trong danh sách phát
function playTrackAt(index) {
  if (!('speechSynthesis' in window)) {
    showToast('Trình duyệt không hỗ trợ phát giọng nói');
    return;
  }

  const playlist = selectAudioPlaylist(store.getState());
  const track = playlist[index];
  if (!track) return;

  //đổi token trước khi cancel => onend / onerror của bài cũ bị bỏ qua
  const token = ++audioSpeechToken;
  window.speechSynthesis.cancel();

  //báo store bài đang đọc => subscribe tự đổi tiêu đề, nút, đồng hồ
  store.dispatch(actions.startAudioTrack(track));

  // Nội dung đọc: Giới thiệu tiêu đề và phần tóm tắt
  const utterance = new SpeechSynthesisUtterance(`Tin số ${index + 1}: ${track.title}. ${track.sapo}`);
  utterance.lang = 'vi-VN';
  utterance.rate = 1.0;

  // Khi đọc xong bài này: tự động chuyển sang bài tiếp theo
  utterance.onend = () => {
    if (token !== audioSpeechToken) return;
    handleAudioTrackEnded();
  };

  utterance.onerror = (e) => {
    if (token !== audioSpeechToken) return;
    console.warn('Speech error:', e);
    //chỉ ghi là đã dừng, không gọi cancel() nữa
    //vì lỗi thường do chỗ khác vừa cancel để đọc (vd nút 'Nghe AI đọc'), cancel lại sẽ tắt luôn giọng đó
    audioSpeechToken++;
    store.dispatch(actions.pauseAudio());
  };

  window.speechSynthesis.speak(utterance);
  showToast(`Đang phát bài ${index + 1}/${playlist.length}: ${track.title.slice(0, 40)}...`);
}

//đọc xong 1 bài
async function handleAudioTrackEnded() {
  const playlist = selectAudioPlaylist(store.getState());
  const index = selectAudioIndex(store.getState());

  //chưa hết danh sách => đọc bài tiếp theo (bài đã trôi khỏi RSS => tin 1)
  if (index < playlist.length - 1) {
    playTrackAt(index + 1);
    return;
  }

  //hết danh sách => làm mới RSS ngầm (không hiện khung tải, giữ số tin đã Xem thêm) rồi đọc lại từ tin 1
  showToast('Đã hết danh sách tin, tự động phát lại từ đầu bài mới nhất...');
  const token = audioSpeechToken;
  await loadRssFeed(false, true);

  //trong lúc chờ người dùng đã bấm dừng hoặc chọn bài khác => thôi
  if (token !== audioSpeechToken || !store.getState().audio.isPlaying) return;
  playTrackAt(0);
}

function pauseAudio() {
  //đổi token => sự kiện của bài đang đọc bị bỏ qua sau khi cancel
  audioSpeechToken++;
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  store.dispatch(actions.pauseAudio());
}

/* ==========================================================================
   6. Reader Modal
   6. Reader Modal (Chế Độ Đọc Bài Báo Chi Tiết & Bình Luận & Dịch Thuật)
   ========================================================================== */
//bài đang mở, ngôn ngữ, trạng thái tải / dịch, chế độ tập trung đều nằm trong store.getState().reader

//tên ngôn ngữ hiện trên dòng báo 'Đang dịch sang ...'
const LANG_NAMES = {
  'en': 'English',
  'fr': 'Français',
  'zh-CN': '中文',
  'ja': '日本語',
  'ko': '한국어'
};

const LANG_TTS_MAP = {
  'vi': 'vi-VN',
  'en': 'en-US',
  'fr': 'fr-FR',
  'zh-CN': 'zh-CN',
  'ja': 'ja-JP',
  'ko': 'ko-KR'
};

function initArticleReader() {
  const modal = document.getElementById('reader-modal');
  const closeBtn = document.getElementById('modal-close-btn');
  const fontPlusBtn = document.getElementById('font-plus-btn');
  const fontMinusBtn = document.getElementById('font-minus-btn');
  const commentForm = document.getElementById('modal-comment-form');
  const focusBtn = document.getElementById('focus-mode-btn');
  const readerCard = modal?.querySelector('.reader-modal-card');

  //đổi cỡ chữ mỗi khi preferences.fontSize trong store thay đổi
  let prevFontSize = store.getState().preferences.fontSize;
  store.subscribe(() => {
    const fontSize = store.getState().preferences.fontSize;
    if (fontSize !== prevFontSize) updateArticleFontSize();
    prevFontSize = fontSize;
  });

  //áp dụng cỡ chữ đã lưu ngay khi vào trang
  updateArticleFontSize();

  //vẽ lại cửa sổ đọc bài mỗi khi store.reader thay đổi
  let prevReader = store.getState().reader;
  store.subscribe(() => {
    const reader = store.getState().reader;
    if (reader === prevReader) return;

    //mở / đóng cửa sổ
    if (reader.isOpen !== prevReader.isOpen) renderReaderVisibility(reader.isOpen);

    //bật / tắt chế độ tập trung
    if (reader.focusMode !== prevReader.focusMode) renderFocusMode(reader.focusMode);

    //đổi bài, tải xong toàn văn, đổi ngôn ngữ hoặc dịch xong => vẽ lại nội dung
    if (reader.article !== prevReader.article || reader.contentStatus !== prevReader.contentStatus ||
        reader.lang !== prevReader.lang || reader.translateStatus !== prevReader.translateStatus ||
        reader.translated !== prevReader.translated) {
      renderReaderContent(reader);
      renderReaderStatus(reader);
    }
    prevReader = reader;
  });

  if (closeBtn) {
    closeBtn.addEventListener('click', closeReaderModal);
  }
  const translateSelect = document.getElementById('modal-translate-select');

  //bấm nút 'Thử lại' (dịch lỗi) hoặc 'Tải lại' (tải toàn văn lỗi)
  if (readerCard) {
    readerCard.addEventListener('click', (e) => {
      const retryBtn = e.target.closest('[data-reader-retry]');
      if (!retryBtn) return;
      const { article, lang } = store.getState().reader;
      if (retryBtn.dataset.readerRetry === 'translate') translateModalArticle(lang);
      if (retryBtn.dataset.readerRetry === 'content' && article) loadFullArticle(article);
    });
  }

  if (modal) {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeReaderModal();
    });
  }

  document.addEventListener('keydown', (e) => {
    //chỉ đóng khi cửa sổ đang mở
    if (e.key === 'Escape' && store.getState().reader.isOpen) closeReaderModal();
  });

  // Bật / tắt chế độ đọc tập trung.
  if (focusBtn) {
    focusBtn.addEventListener('click', () => {
      store.dispatch(actions.toggleFocusMode());
    });
  }

  //chọn ngôn ngữ => dịch bài
  if (translateSelect) {
    translateSelect.addEventListener('change', (e) => {
      translateModalArticle(e.target.value);
    });
  }

  // Tăng cỡ chữ.
  if (fontPlusBtn) {
    fontPlusBtn.addEventListener('click', () => {
      //giới hạn 13 - 25px do reducer kiểm tra
      store.dispatch(actions.increaseFontSize());
    });
  }

  // Giảm cỡ chữ.
  if (fontMinusBtn) {
    fontMinusBtn.addEventListener('click', () => {
      store.dispatch(actions.decreaseFontSize());
    });
  }

  // Gửi bình luận.
  if (commentForm) {
    commentForm.addEventListener('submit', (e) => {
      e.preventDefault();

      const input = document.getElementById('comment-input');
      const authorInput = document.getElementById('comment-author-input');
      const content = input ? input.value.trim() : '';
      const author = authorInput && authorInput.value.trim()
        ? authorInput.value.trim()
        : 'Bạn đọc ẩn danh';

      if (!content) return;

      const commentsList = document.getElementById('modal-comments-list');

      if (commentsList) {
        const commentEl = document.createElement('div');
        commentEl.className = 'comment-card';

        commentEl.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span class="comment-author">
              <i class="fa-solid fa-user-circle" style="color:var(--accent-crimson);margin-right:.35rem;"></i>
              ${escapeHtml(author)}
            </span>
            <span style="font-size:.75rem;color:var(--text-muted);">Vừa xong</span>
          </div>
          <p class="comment-text">${escapeHtml(content)}</p>
        `;

        commentsList.prepend(commentEl);
      }

      if (input) input.value = '';
      showToast('Bình luận của bạn đã được đăng thành công!');
    });
  }
}

function updateArticleFontSize() {
  const bodyText = document.querySelector('.article-content-text');

  if (bodyText) {
    //lấy cỡ chữ từ store
    bodyText.style.fontSize = `${store.getState().preferences.fontSize}px`;
  }
}
function openReaderModal(article) {
  if (!article) return;

  //mở bài => ghi vào lịch sử đọc
  if (article.id) store.dispatch(actions.addHistory(article));

  //đưa bài vào store => subscribe trong initArticleReader tự vẽ tiêu đề, ảnh, nội dung, mở cửa sổ
  store.dispatch(actions.openReader(article));

  // Cập nhật trạng thái nút Lưu Offline
  updateOfflineButtonState(article.id);

  // Hiển thị bình luận.
  const commentsList = document.getElementById('modal-comments-list');

  if (commentsList) {
    if (article.comments && article.comments.length) {
      commentsList.innerHTML = article.comments.map(c => `
        <div class="comment-card">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <span class="comment-author">
              <i class="fa-solid fa-user-circle" style="color: var(--accent-crimson); margin-right: 0.35rem;"></i>
              ${escapeHtml(c.user)}
            </span>
            <span style="font-size: 0.75rem; color: var(--text-muted);">${escapeHtml(c.time)}</span>
          </div>
          <p class="comment-text">${escapeHtml(c.text)}</p>
        </div>
      `).join('');
    } else {
      commentsList.innerHTML = `
        <div class="comment-card">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <span class="comment-author">
              <i class="fa-solid fa-user-circle" style="color: var(--accent-crimson); margin-right: 0.35rem;"></i>
              Nguyễn Văn An
            </span>
            <span style="font-size: 0.75rem; color: var(--text-muted);">25 phút trước</span>
          </div>
          <p class="comment-text">Thông tin rất hữu ích và mang tính thời sự cao. Cảm ơn tòa soạn đã đưa tin nhanh chóng!</p>
        </div>
      `;
    }
  }

  //bài RSS chưa có toàn văn (và chưa có trong cache) => gọi /api/article
  const opened = store.getState().reader.article;
  if (opened.link && !opened.content) loadFullArticle(opened);
}

//mở / đóng cửa sổ đọc bài
function renderReaderVisibility(isOpen) {
  const modal = document.getElementById('reader-modal');
  if (modal) modal.classList.toggle('active', isOpen);
  document.body.style.overflow = isOpen ? 'hidden' : '';

  //đóng cửa sổ => dừng giọng đọc AI
  if (!isOpen && 'speechSynthesis' in window) window.speechSynthesis.cancel();
}

//bật / tắt chế độ đọc tập trung
function renderFocusMode(focusMode) {
  const readerCard = document.querySelector('#reader-modal .reader-modal-card');
  const focusBtn = document.getElementById('focus-mode-btn');
  if (readerCard) readerCard.classList.toggle('focus-mode', focusMode);
  if (focusBtn) {
    focusBtn.innerHTML = focusMode
      ? '<i class="fa-solid fa-xmark"></i><span>Thoát chế độ tập trung</span>'
      : '<i class="fa-solid fa-book-open"></i><span>Chế độ đọc tập trung</span>';
  }
}

//nội dung gốc tiếng Việt của bài (chưa có toàn văn => dùng sapo)
function getReaderOriginalContent(article) {
  return article.content ||
    `<p>${escapeHtml(article.sapo || '')}</p><p>Nội dung chi tiết đang được các phóng viên tiếp tục cập nhật...</p>`;
}

//vẽ tiêu đề, thông tin, ảnh, nội dung theo store.reader
function renderReaderContent(reader) {
  const { article, contentStatus, lang, translateStatus, translated } = reader;
  if (!article) return;

  //đã dịch xong => hiện bản dịch, còn lại => hiện bản gốc
  const showTranslated = lang !== 'vi' && translateStatus === 'success' && translated;

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText('modal-cat-tag', article.category || 'Tin Tiêu Điểm');
  setText('modal-title', showTranslated ? translated.title : article.title || '');
  setText('modal-sapo', showTranslated ? translated.sapo : article.sapo || '');
  setText('modal-author', article.author?.name || 'Ban Biên Tập VNews');
  setText('modal-date', article.publishedAt || 'Hôm nay');
  setText('modal-read-time', article.readTime || '4 phút đọc');
  setText('modal-caption', article.imageCaption || article.title || '');

  //có ảnh thì hiện, không có thì ẩn
  const modalImg = document.getElementById('modal-image');
  if (modalImg && article.image) {
    const src = imageUrl(article.image);
    if (modalImg.getAttribute('src') !== src) modalImg.src = src;
    modalImg.style.display = 'block';
  } else if (modalImg) {
    modalImg.style.display = 'none';
  }

  const modalBody = document.getElementById('modal-body-content');
  if (modalBody) {
    if (showTranslated) {
      //bản dịch: các đoạn đã escape + dòng ghi chú dịch tự động
      modalBody.innerHTML = translated.paragraphs.map(text => `<p>${escapeHtml(text)}</p>`).join('') +
        `<div class="translation-indicator"><i class="fa-solid fa-circle-check"></i> Bài viết đã được dịch tự động bởi VNEWS AI Translation</div>`;
    } else if (contentStatus === 'loading') {
      modalBody.innerHTML = '<p>Đang tải toàn văn bài viết...</p>';
    } else if (contentStatus === 'error' && !article.content) {
      //tải toàn văn lỗi => hiện sapo + nút tải lại + link bài gốc
      const link = /^https?:/i.test(article.link || '') ? article.link : '';
      modalBody.innerHTML = `
        <p>${escapeHtml(article.sapo || '')}</p>
        <div class="reader-content-error">
          <p><i class="fa-solid fa-triangle-exclamation"></i> Không tải được toàn văn bài viết.</p>
          <div class="reader-content-error-actions">
            <button type="button" class="reader-retry-btn" data-reader-retry="content">
              <i class="fa-solid fa-rotate-right"></i> Tải lại
            </button>
            ${link ? `<a href="${escapeAttribute(link)}" target="_blank" rel="noopener noreferrer">Đọc trên báo gốc <i class="fa-solid fa-arrow-up-right-from-square"></i></a>` : ''}
          </div>
        </div>
      `;
    } else {
      //nội dung bài luôn đi qua safeHtml (DOMPurify)
      modalBody.innerHTML = safeHtml(getReaderOriginalContent(article));
    }
  }

  //ô chọn ngôn ngữ: đúng ngôn ngữ đang chọn, khóa lại khi đang dịch hoặc đang tải toàn văn
  const translateSelect = document.getElementById('modal-translate-select');
  if (translateSelect) {
    translateSelect.value = lang;
    translateSelect.disabled = translateStatus === 'loading' || contentStatus === 'loading';
  }
}

//dòng báo phía trên tiêu đề: đang dịch / dịch lỗi
function renderReaderStatus(reader) {
  const statusEl = document.getElementById('reader-status');
  if (!statusEl) return;
  const langName = LANG_NAMES[reader.lang] || reader.lang;

  if (reader.translateStatus === 'loading') {
    statusEl.className = 'reader-status is-loading';
    statusEl.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> Đang dịch sang ${escapeHtml(langName)}...`;
    statusEl.hidden = false;
  } else if (reader.translateStatus === 'error') {
    statusEl.className = 'reader-status is-error';
    statusEl.innerHTML = `
      <span><i class="fa-solid fa-triangle-exclamation"></i> Không dịch được bài viết sang ${escapeHtml(langName)}.</span>
      <button type="button" class="reader-retry-btn" data-reader-retry="translate">
        <i class="fa-solid fa-rotate-right"></i> Thử lại
      </button>
    `;
    statusEl.hidden = false;
  } else {
    statusEl.hidden = true;
    statusEl.innerHTML = '';
  }
}

async function loadFullArticle(article) {
  store.dispatch(actions.requestArticleContent(article.id));
  try {
    const response = await fetch(`/api/article?url=${encodeURIComponent(article.link)}`);
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || 'Không thể lấy toàn văn');
    //không sửa trực tiếp object tin RSS nữa, toàn văn được lưu trong store.reader
    store.dispatch(actions.receiveArticleContent(article.id, result.article));
  } catch (error) {
    console.error('Article crawling failed:', error);
    store.dispatch(actions.failArticleContent(article.id, error.message));
  }
}

//dịch 1 đoạn chữ, lỗi thì báo lỗi ra ngoài để hiện nút 'Thử lại'
async function translateText(text, targetLang) {
  if (!text || !text.trim() || targetLang === 'vi') return text;
  const res = await fetch(`/api/translate?text=${encodeURIComponent(text)}&to=${encodeURIComponent(targetLang)}&from=vi`);
  const json = await res.json();
  if (!res.ok || !json.ok) throw new Error(json.error || 'Không dịch được');
  return json.translatedText || text;
}

async function translateModalArticle(targetLang) {
  const { article } = store.getState().reader;
  if (!article) return;

  //đổi ngôn ngữ trong store, tiếng Việt thì dừng ở đây (tự hiện lại bản gốc)
  store.dispatch(actions.changeReaderLang(targetLang));
  if (targetLang === 'vi') return;

  try {
    //lấy các đoạn văn bằng DOMParser: không chạy script / onerror trong nội dung bài
    const doc = new DOMParser().parseFromString(getReaderOriginalContent(article), 'text/html');
    const paragraphs = Array.from(doc.querySelectorAll('p'))
      .map(p => p.textContent.trim())
      .filter(Boolean)
      //giới hạn dịch tối đa 5 đoạn đầu tiên để bảo đảm tốc độ và quota API
      .slice(0, 5);

    //dịch tiêu đề, sapo và các đoạn cùng lúc
    const [title, sapo, ...translatedParagraphs] = await Promise.all([
      translateText(article.title || '', targetLang),
      translateText(article.sapo || '', targetLang),
      ...paragraphs.map(text => translateText(text, targetLang))
    ]);

    //reducer tự bỏ qua nếu người dùng đã đổi bài / đổi ngôn ngữ trong lúc chờ
    store.dispatch(actions.receiveTranslation(article.id, targetLang, { title, sapo, paragraphs: translatedParagraphs }));
  } catch (error) {
    console.error('Translation failed:', error);
    store.dispatch(actions.failTranslation(article.id, targetLang, error.message));
  }
}

function openReaderModalById(id) {
  const { bookmarks, offline: offlineArticles, history } = store.getState();
  const rssArticles = store.getState().rss.items;
  const mockArticles = [
    NEWS_DATA.mainHero,
    NEWS_DATA.eMagazine,
    ...(NEWS_DATA.subHeroes || []),
    ...(NEWS_DATA.businessNews || [])
  ];

  let article =
    offlineArticles.find(item => item.id === id) ||
    rssArticles.find(item => item.id === id) ||
    bookmarks.find(item => item.id === id) ||
    //bài đã trôi khỏi RSS => lấy từ lịch sử (có link nên vẫn tải lại được toàn văn)
    history.find(item => item.id === id) ||
    mockArticles.find(item => item.id === id);

  if (!article) {
    article = {
      id: id,
      title: "Tin cập nhật dòng thời sự",
      sapo: "Nội dung tóm tắt cập nhật các sự kiện quan trọng trong ngày.",
      category: "Thời sự",
      publishedAt: "Hôm nay",
      readTime: "3 phút đọc",
      author: { name: "Ban Thời Sự VNews" }
    };
  }

  openReaderModal(article);
}

function closeReaderModal() {
  //ẩn cửa sổ, tắt chế độ tập trung, dừng giọng đọc => do renderReaderVisibility / renderFocusMode làm
  store.dispatch(actions.closeReader());
}

// Quick modal TTS trigger với hỗ trợ đa ngôn ngữ (đọc tiêu đề, sapo và nội dung bài viết)
function playModalTTS() {
  if (!('speechSynthesis' in window)) {
    return;
  }

  window.speechSynthesis.cancel();

  const title = document.getElementById('modal-title')?.textContent?.trim() || '';
  const sapo = document.getElementById('modal-sapo')?.textContent?.trim() || '';
  const bodyEl = document.getElementById('modal-body-content');
  const bodyText = bodyEl
    ? Array.from(bodyEl.querySelectorAll('p, h2, h3, blockquote'))
        .map(el => el.textContent.trim())
        .filter(Boolean)
        .join('. ')
    : '';

  const fullText = [title, sapo, bodyText].filter(Boolean).join('. ');
  if (!fullText) return;

  const utterance = new SpeechSynthesisUtterance(fullText);
  utterance.lang = LANG_TTS_MAP[store.getState().reader.lang] || 'vi-VN';
  utterance.rate = 1.0;

  window.speechSynthesis.speak(utterance);
}

function shareCurrentArticle() {
  const article = store.getState().reader.article;
  const shareUrl = article?.link || window.location.href;
  const shareBtn = document.getElementById('modal-share-btn');

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(shareUrl).catch(() => {});
  }

  if (shareBtn) {
    shareBtn.innerHTML = '<i class="fa-solid fa-check"></i>';
    setTimeout(() => {
      shareBtn.innerHTML = '<i class="fa-solid fa-share-nodes"></i>';
    }, 1500);
  }
}

/* ==========================================================================
   7. Interactive Poll Widget
   ========================================================================== */
function initPollWidget() {
  const pollContainer = document.getElementById('poll-widget');
  if (!pollContainer) return;

  const buttons = pollContainer.querySelectorAll('.poll-btn');
  let hasVoted = false;

  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      if (hasVoted) {
        showToast('Bạn đã tham gia biểu quyết cho khảo sát này!');
        return;
      }

      hasVoted = true;

      const votes = [64, 26, 10];

      buttons.forEach((b, idx) => {
        const bar = b.querySelector('.poll-bar');
        const percentSpan = b.querySelector('.poll-percent');

        if (bar) bar.style.width = `${votes[idx]}%`;

        if (percentSpan) {
          percentSpan.textContent = `${votes[idx]}%`;
          percentSpan.style.display = 'inline';
        }
      });

      showToast('Cảm ơn bạn đã tham gia khảo sát của Thời Báo!');
    });
  });
}
/* ==========================================================================
   8. Newsletter Subscription (Đăng Ký Nhận Bản Tin)
   ========================================================================== */
function initNewsletter() {
  const form = document.getElementById('newsletter-form');
  if (!form) return;

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const emailInput = form.querySelector('input[type="email"]');
    if (emailInput && emailInput.value) {
      showToast(`Đã đăng ký nhận bản tin thành công với email: ${emailInput.value}`);
      emailInput.value = '';
    }
  });
}

/* ==========================================================================
   9. Live Search Filter (Tìm Kiếm Tin Tức Nhanh)
   ========================================================================== */
function initSearch() {
  const searchInput = document.getElementById('quick-search-input');
  const suggestBox = document.getElementById('search-suggest');
  if (!searchInput || !suggestBox) return;

  //vẽ lại gợi ý khi từ khóa, tin RSS, bài đã lưu hoặc lịch sử đọc thay đổi
  //(vd RSS tự làm mới 5 phút trong lúc đang gõ => gợi ý tự cập nhật)
  let prevState = store.getState();
  store.subscribe(() => {
    const state = store.getState();
    if (state.search !== prevState.search || state.rss.items !== prevState.rss.items ||
        state.bookmarks !== prevState.bookmarks || state.offline !== prevState.offline ||
        state.history !== prevState.history) {
      renderSearchResults();
    }
    prevState = state;
  });

  //gõ tới đâu tìm tới đó
  searchInput.addEventListener('input', () => {
    store.dispatch(actions.changeSearchQuery(searchInput.value));
  });

  //bấm lại vào ô tìm => hiện lại gợi ý của từ khóa đang có
  searchInput.addEventListener('focus', renderSearchResults);

  //bấm ra ngoài => ẩn gợi ý nhưng giữ nguyên từ khóa
  searchInput.addEventListener('blur', () => hideSearchResults());

  searchInput.addEventListener('keydown', (e) => {
    const { items } = selectSearchResults(store.getState());

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      //chặn con trỏ nhảy về đầu / cuối ô
      e.preventDefault();
      store.dispatch(actions.moveSearchActive(e.key === 'ArrowDown' ? 1 : -1, items.length));
    } else if (e.key === 'Enter') {
      //Enter => mở bài đang chọn, chưa chọn thì mở bài đầu tiên
      const target = items[store.getState().search.activeIndex] || items[0];
      if (target) openSearchResult(target.id);
    } else if (e.key === 'Escape') {
      //Esc => xóa từ khóa và đóng gợi ý
      searchInput.value = '';
      store.dispatch(actions.clearSearch());
      searchInput.blur();
    }
  });

  //bấm vào 1 gợi ý => mở bài
  //dùng mousedown thay cho click vì click chạy sau blur, lúc đó gợi ý đã bị ẩn
  suggestBox.addEventListener('mousedown', (e) => {
    const itemEl = e.target.closest('[data-search-id]');
    if (!itemEl) return;
    e.preventDefault();
    openSearchResult(itemEl.dataset.searchId);
  });
}

function openSearchResult(id) {
  const searchInput = document.getElementById('quick-search-input');
  //xóa ô tìm trước rồi mới mở bài
  if (searchInput) {
    searchInput.value = '';
    searchInput.blur();
  }
  store.dispatch(actions.clearSearch());
  openReaderModalById(id);
}

function hideSearchResults() {
  const searchInput = document.getElementById('quick-search-input');
  const suggestBox = document.getElementById('search-suggest');
  if (suggestBox) suggestBox.hidden = true;
  if (searchInput) {
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.removeAttribute('aria-activedescendant');
  }
}

function renderSearchResults() {
  const searchInput = document.getElementById('quick-search-input');
  const suggestBox = document.getElementById('search-suggest');
  if (!searchInput || !suggestBox) return;

  const state = store.getState();
  const { words, items, total } = selectSearchResults(state);

  //ô tìm không được chọn hoặc từ khóa quá ngắn => ẩn gợi ý
  if (document.activeElement !== searchInput || words.join(' ').length < SEARCH_MIN_LENGTH) {
    hideSearchResults();
    return;
  }

  const { activeIndex } = state.search;

  if (!items.length) {
    //không có kết quả => báo ngay trong khung gợi ý (toast đang bị tắt)
    suggestBox.innerHTML = `<div class="search-suggest-empty">Không tìm thấy bài báo nào khớp với "${escapeHtml(state.search.query.trim())}"</div>`;
  } else {
    suggestBox.innerHTML = items.map((item, index) => {
      const isSaved = selectors.isBookmarked(state, item.id) || selectors.isOffline(state, item.id);
      //đã lưu thì hiện nhãn 'Đã lưu', chưa lưu nhưng đã đọc thì hiện 'Đã đọc'
      const isRead = !isSaved && selectors.isRead(state, item.id);
      return `
        <div class="search-suggest-item${index === activeIndex ? ' is-active' : ''}" id="search-option-${index}"
          role="option" aria-selected="${index === activeIndex}" data-search-id="${escapeAttribute(item.id)}">
          <div class="search-suggest-title">${highlightSearchMatch(item.title, words)}</div>
          <div class="search-suggest-meta">
            <span>${escapeHtml(item.source || item.category || 'Tin tức')}</span>
            ${isSaved ? '<span class="search-suggest-badge"><i class="fa-solid fa-bookmark"></i> Đã lưu</span>' : ''}
            ${isRead ? '<span class="search-suggest-badge is-read"><i class="fa-solid fa-clock-rotate-left"></i> Đã đọc</span>' : ''}
          </div>
        </div>
      `;
    }).join('');

    //nhiều hơn 8 kết quả => gợi ý gõ thêm từ
    if (total > items.length) {
      suggestBox.innerHTML += `<div class="search-suggest-more">Đang hiện ${items.length}/${total} kết quả, gõ thêm từ để thu hẹp</div>`;
    }
  }

  suggestBox.hidden = false;
  searchInput.setAttribute('aria-expanded', 'true');

  //có bài đang chọn bằng phím => báo cho trình đọc màn hình và cuộn tới bài đó
  const activeEl = suggestBox.querySelector('.is-active');
  if (activeEl) {
    searchInput.setAttribute('aria-activedescendant', activeEl.id);
    activeEl.scrollIntoView({ block: 'nearest' });
  } else {
    searchInput.removeAttribute('aria-activedescendant');
  }
}

//tô đậm các từ khớp trong tiêu đề, so sánh không dấu nhưng hiển thị chữ gốc có dấu
function highlightSearchMatch(title, words) {
  const chars = Array.from(String(title || '').normalize('NFC'));
  //normalizeSearchText giữ nguyên số ký tự => vị trí trong chuỗi không dấu = vị trí trong tiêu đề gốc
  const plain = normalizeSearchText(chars.join(''));
  const marked = new Array(chars.length).fill(false);

  //đánh dấu mọi chỗ xuất hiện của từng từ
  words.forEach(word => {
    let from = 0;
    let index = plain.indexOf(word, from);
    while (index !== -1) {
      for (let i = index; i < index + word.length; i++) marked[i] = true;
      from = index + word.length;
      index = plain.indexOf(word, from);
    }
  });

  //ghép lại thành HTML, gom các ký tự liền nhau cùng trạng thái vào 1 thẻ <mark>
  let html = '';
  let run = '';
  let runMarked = false;
  chars.forEach((char, i) => {
    if (marked[i] !== runMarked && run) {
      html += runMarked ? `<mark>${escapeHtml(run)}</mark>` : escapeHtml(run);
      run = '';
    }
    runMarked = marked[i];
    run += char;
  });
  if (run) html += runMarked ? `<mark>${escapeHtml(run)}</mark>` : escapeHtml(run);
  return html;
}

/* ==========================================================================
   10. Category Navigation Filter (Lọc Tin Theo Chuyên Mục)
   ========================================================================== */
function initCategoryNavigation() {
  const navItems = document.querySelectorAll('.nav-item');
  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      navItems.forEach(n => n.classList.remove('active'));
      item.classList.add('active');
      const label = item.textContent.trim();
      const category = rssCategoryMap[label];
      if (category) {
        e.preventDefault();
        activeSubTagFilter = 'Tất cả';
        document.querySelectorAll('.sub-tag-btn').forEach(btn => {
          btn.classList.toggle('active', btn.textContent.trim() === 'Tất cả');
        });
        store.dispatch(actions.changeRssCategory(category));
        showRssSkeletonLoading();
        loadRssFeed(false);
      }
    });
  });

  // Lọc nhanh theo tag trong khu vực Tin chính
  const subTagBtns = document.querySelectorAll('.sub-tag-btn');
  subTagBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      subTagBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      activeSubTagFilter = btn.textContent.trim();
      renderRssNews();
    });
  });
}

/* ==========================================================================
   11. Toast Notification Helper
   ========================================================================== */
function showToast(message) {
  // Đã tắt toàn bộ thông báo popup toast theo yêu cầu người dùng
  return;
}

/* ==========================================================================
   12. Hàm gọi thời tiết
   ========================================================================== */
//vị trí mặc định
const DEFAULT_LOCATION = { lat: 10.8231, lon: 106.6297, city: 'TP.HCM' };

function initWeather() {
  //vẽ lại widget mỗi khi phần weather trong store thay đổi
  let prevWeather = store.getState().weather;
  store.subscribe(() => {
    const weather = store.getState().weather;
    if (weather !== prevWeather) renderWeather(weather);
    prevWeather = weather;
  });

  if (!navigator.geolocation) {
    //nếu trình duyệt không hỗ trợ định vị => gọi tới vị trí mặc định
    loadWeather(DEFAULT_LOCATION.lat, DEFAULT_LOCATION.lon, DEFAULT_LOCATION.city);
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      //lấy pos.coords.latitude và pos.coords.longitude rồi gọi loadWeather
      loadWeather(pos.coords.latitude, pos.coords.longitude, 'Vị trí của bạn');
    },
    () => {
      //người dùng từ chối => gọi vị trí mặc định
      loadWeather(DEFAULT_LOCATION.lat, DEFAULT_LOCATION.lon, DEFAULT_LOCATION.city);
    },
    { timeout: 8000 }
  );
}

async function loadWeather(lat, lon, city) {
  //báo cho store biết đang bắt đầu tải
  store.dispatch(actions.requestWeather(city));

  //ghép URL có lat, lon
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
              `&current=temperature_2m,weather_code&timezone=auto`;

  try {
    //gọi API
    const response = await fetch(url);
    if (!response.ok) throw new Error('HTTP' + response.status);
    const data = await response.json();

    //lấy dữ liệu thời tiết
    const temp = data.current.temperature_2m;
    const code = data.current.weather_code;

    console.log('Thời tiết: ', city, temp, code); //kiểm tra trong log xem lấy được local và temp chưa

    //lưu dữ liệu vào store => subscribe ở initWeather sẽ tự gọi renderWeather
    store.dispatch(actions.receiveWeather({ city, temp, code }));
  } catch (error) {
    //báo lỗi
    console.error('Weather failed: ', error);
    //lưu lỗi vào store => renderWeather sẽ hiện 'Không tải được'
    store.dispatch(actions.failWeather(error.message));
  }
}

function getWeatherIcon(code) {
  if (code === 0) return { text: 'Trời quang', icon: 'fa-sun'};
  if (code <= 3) return { text: 'Có mây', icon: 'fa-cloud-sun'};
  if (code === 45 || code === 48) return { text: 'Sương mù', icon: 'fa-smog'};
  if (code >= 51 && code <= 57 ) return { text: 'Mưa phùn', icon: 'fa-cloud-rain'};
  if ( (code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { text: 'Mưa', icon: 'fa-cloud-showers-heavy'};
  if ( code >= 95 && code <= 99 ) return { text: 'Mưa dông', icon: 'fa-cloud-bolt'};

  return { text: 'Không rõ', icon: 'fa-cloud' };
}

function renderWeather(weather) {
  const cityEl = document.getElementById('weather-city');
  const tempEl = document.getElementById('weather-temp');
  const descEl = document.getElementById('weather-desc');
  const iconEl = document.getElementById('weather-icon');

  //đang tải => giữ nguyên giao diện mặc định trong index.html (icon xoay, 'Đang Tải')
  if (weather.status === 'loading') return;

  //lỗi => chỉ báo không tải được
  if (weather.status === 'error') {
    if (descEl) descEl.textContent = 'Không tải được';
    return;
  }

  //thành công => lấy dữ liệu từ store ra để hiển thị
  const info = getWeatherIcon(weather.code);

  if (cityEl) cityEl.textContent = weather.city;
  if (tempEl) tempEl.textContent = Math.round(weather.temp) + '°C';
  if (descEl) descEl.textContent = info.text;
  if (iconEl) iconEl.className = 'fa-solid ' + info.icon;
}


/* ==========================================================================
   TÍNH NĂNG: XUẤT BẢN PDF & LƯU ĐỌC OFFLINE
   ========================================================================== */

function updateOfflineButtonState(articleId) {
  const offlineArticles = store.getState().offline;
  const offlineBtn = document.getElementById('modal-offline-save-btn');
  if (!offlineBtn) return;
  const isSaved = offlineArticles.some(a => a.id === articleId);
  if (isSaved) {
    offlineBtn.classList.add('active');
    offlineBtn.innerHTML = '<i class="fa-solid fa-check"></i> <span>Đã lưu Offline</span>';
    offlineBtn.title = 'Bài viết đã lưu trong bộ nhớ máy. Bấm để xóa';
  } else {
    offlineBtn.classList.remove('active');
    offlineBtn.innerHTML = '<i class="fa-solid fa-cloud-arrow-down"></i> <span>Lưu Offline</span>';
    offlineBtn.title = 'Lưu toàn bộ nội dung để đọc khi không có mạng internet';
  }
}

function saveArticleOffline() {
  //bài đang mở lấy từ store
  const currentArticle = store.getState().reader.article;

  if (!currentArticle) {
    showToast('Chưa có bài viết được chọn');
    return;
  }

  const articleId = currentArticle.id;

  if (selectors.isOffline(store.getState(), articleId)) {
    store.dispatch(actions.removeOffline(articleId));
    showToast('Đã xóa bài viết khỏi bộ nhớ Offline');
    return;
  }

  // Luôn lưu bản gốc tiếng Việt sạch (tránh lưu nhầm bản dịch hoặc trạng thái đang tải)
  const offlineItem = {
    id: articleId,
    title: currentArticle.title || '',
    sapo: currentArticle.sapo || '',
    content: currentArticle.content ? safeHtml(currentArticle.content) : '',
    category: currentArticle.category || 'Tin tức',
    image: currentArticle.image || '',
    link: currentArticle.link || '',
    publishedAt: currentArticle.publishedAt || '',
    readTime: currentArticle.readTime || '3 phút đọc',
    author: { name: currentArticle.author?.name || 'Ban Biên Tập VNews' },
    savedOfflineAt: new Date().toISOString()
  };

  store.dispatch(actions.saveOffline(offlineItem));
  store.dispatch(actions.addBookmark(offlineItem)); //tự bookmark nếu chưa có (reducer tự bỏ qua nếu trùng)
  showToast('Đã lưu bài viết Offline thành công! Bạn có thể đọc bài ngay cả khi mất mạng.');
}

function exportArticleToPDF() {
  //bài đang mở lấy từ store
  const currentArticle = store.getState().reader.article;

  if (!currentArticle) {
    showToast('Không có bài viết nào đang mở');
    return;
  }

  showToast('Đang khởi tạo bản in PDF chuẩn báo chí...');

  // Sử dụng window.print() với CSS @media print đã được tối ưu hóa cho bài báo
  setTimeout(() => {
    window.print();
  }, 250);
}


function initNetworkStatusListener() {
  const pill = document.getElementById('network-offline-pill');

  function updateStatus() {
    if (!navigator.onLine) {
      if (pill) pill.style.display = 'inline-flex';
      showToast('Bạn đang ở chế độ Ngoại Tuyến (Offline). Bạn vẫn có thể đọc các bài báo đã lưu!');
    } else {
      if (pill) pill.style.display = 'none';
    }
  }

  window.addEventListener('online', () => {
    updateStatus();
    showToast('Đã kết nối Internet trở lại!');
  });
  window.addEventListener('offline', updateStatus);

  updateStatus();
}


/* ==========================================================================
   14. Finance & Market Widget Module (Chỉ số tài chính, Giá vàng & Tỷ giá)
   ========================================================================== */
function initFinanceWidget() {
  const tickerEl = document.getElementById('market-ticker');
  const modalEl = document.getElementById('finance-modal');
  const closeBtn = document.getElementById('finance-modal-close');
  const expandBtn = document.getElementById('market-expand-btn');

  if (tickerEl) {
    tickerEl.addEventListener('click', openFinanceModal);
  }
  if (expandBtn) {
    expandBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openFinanceModal();
    });
  }
  if (closeBtn) {
    closeBtn.addEventListener('click', closeFinanceModal);
  }
  if (modalEl) {
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) closeFinanceModal();
    });
  }

  //bấm nút 'Thử lại' khi tải lỗi
  const statusEl = document.getElementById('finance-status');
  if (statusEl) {
    statusEl.addEventListener('click', (e) => {
      if (e.target.closest('[data-finance-retry]')) fetchFinanceData();
    });
  }

  //vẽ lại khi store.finance thay đổi
  let prevFinance = store.getState().finance;
  store.subscribe(() => {
    const finance = store.getState().finance;
    if (finance === prevFinance) return;
    //chỉ vẽ lại số liệu khi có số liệu mới
    if (finance.data && finance.data !== prevFinance.data) renderFinanceUI(finance.data);
    renderFinanceStatus(finance);
    prevFinance = finance;
  });

  // Tải dữ liệu ban đầu và hẹn giờ cập nhật mỗi 5 phút
  fetchFinanceData();
  setInterval(fetchFinanceData, 5 * 60 * 1000);
}

function openFinanceModal() {
  const modal = document.getElementById('finance-modal');
  if (modal) {
    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }
}

function closeFinanceModal() {
  const modal = document.getElementById('finance-modal');
  if (modal) {
    modal.classList.remove('active');
    document.body.style.overflow = '';
  }
}

async function fetchFinanceData() {
  //báo store đang tải => dòng trạng thái hiện 'Đang cập nhật...'
  store.dispatch(actions.requestFinance());
  try {
    const res = await fetch('/api/finance');
    const result = await res.json();
    if (!res.ok || !result.ok || !result.data) throw new Error(result.error || 'HTTP ' + res.status);
    store.dispatch(actions.receiveFinance(result.data));
  } catch (err) {
    console.warn('Finance data load failed:', err);
    store.dispatch(actions.failFinance(err.message));
  }
}

//dòng trạng thái trong bảng chi tiết: giờ cập nhật + nhãn dữ liệu / đang tải / lỗi
function renderFinanceStatus(finance) {
  const statusEl = document.getElementById('finance-status');
  if (!statusEl) return;
  const { status, data } = finance;
  const time = data && data.updatedAt ? escapeHtml(data.updatedAt) : '';

  if (status === 'loading') {
    statusEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Đang cập nhật...';
  } else if (status === 'error') {
    //lỗi => giữ số liệu cũ, báo đang hiện số liệu lúc nào
    const shown = time ? `đang hiện số liệu lúc ${time}` : 'đang hiện số liệu mẫu có sẵn';
    statusEl.innerHTML = `
      <i class="fa-solid fa-triangle-exclamation"></i> Không cập nhật được, ${shown}
      <button type="button" class="reader-retry-btn" data-finance-retry>
        <i class="fa-solid fa-rotate-right"></i> Thử lại
      </button>
    `;
  } else if (status === 'success' && data) {
    //isRealTime = false => server không lấy được nguồn nào, đang trả số liệu mẫu
    const label = data.isRealTime
      ? '<span class="finance-data-label is-live">Dữ liệu trực tuyến</span>'
      : '<span class="finance-data-label is-sample">Dữ liệu mẫu</span>';
    statusEl.innerHTML = `<i class="fa-regular fa-clock"></i> Cập nhật lúc: <span id="finance-update-time">${time || '--:--'}</span> • ${label}`;
  }
  statusEl.classList.toggle('is-error', status === 'error');
}

//đổi class up / down theo status server trả về (trước đây luôn là up)
function setFinanceTrend(el, status) {
  if (!el) return;
  el.classList.toggle('up', status !== 'down');
  el.classList.toggle('down', status === 'down');
}

function renderFinanceUI(data) {
  // 1. Cập nhật thanh ticker ngoài Header
  const valVnindex = document.getElementById('val-vnindex');
  const changeVnindex = document.getElementById('change-vnindex');
  const valGold = document.getElementById('val-gold');
  const valUsd = document.getElementById('val-usd');

  if (valVnindex && data.vnindex) valVnindex.textContent = data.vnindex.value.toLocaleString('vi-VN');
  if (changeVnindex && data.vnindex) {
    changeVnindex.textContent = (data.vnindex.change > 0 ? '+' : '') + data.vnindex.change;
  }
  if (valGold && data.gold_sjc) valGold.textContent = data.gold_sjc.sell;
  if (valUsd && data.usd_vnd) valUsd.textContent = data.usd_vnd.rate;

  //màu và mũi tên tăng / giảm trên ticker
  const tickerVnindex = document.getElementById('ticker-vnindex');
  if (data.vnindex) {
    setFinanceTrend(tickerVnindex, data.vnindex.status);
    const icon = tickerVnindex?.querySelector('i');
    if (icon) icon.className = data.vnindex.status === 'down' ? 'fa-solid fa-arrow-trend-down' : 'fa-solid fa-arrow-trend-up';
  }
  if (data.gold_sjc) setFinanceTrend(document.getElementById('ticker-gold'), data.gold_sjc.status);
  if (data.usd_vnd) setFinanceTrend(document.getElementById('ticker-usd'), data.usd_vnd.status);

  // 2. Cập nhật nội dung Popup chi tiết (giờ cập nhật do renderFinanceStatus vẽ)
  if (data.vnindex) {
    setFinanceTrend(document.getElementById('modal-vnindex-val'), data.vnindex.status);
    setFinanceTrend(document.getElementById('modal-vnindex-change'), data.vnindex.status);
  }
  if (data.vn30) {
    setFinanceTrend(document.getElementById('modal-vn30-val'), data.vn30.status);
    setFinanceTrend(document.getElementById('modal-vn30-change'), data.vn30.status);
  }

  const modalVnindexVal = document.getElementById('modal-vnindex-val');
  const modalVnindexChange = document.getElementById('modal-vnindex-change');
  if (modalVnindexVal && data.vnindex) modalVnindexVal.textContent = data.vnindex.value.toLocaleString('vi-VN');
  if (modalVnindexChange && data.vnindex) {
    modalVnindexChange.textContent = `${data.vnindex.change > 0 ? '+' : ''}${data.vnindex.change} (${data.vnindex.percent})`;
  }

  const modalVn30Val = document.getElementById('modal-vn30-val');
  const modalVn30Change = document.getElementById('modal-vn30-change');
  if (modalVn30Val && data.vn30) modalVn30Val.textContent = data.vn30.value.toLocaleString('vi-VN');
  if (modalVn30Change && data.vn30) {
    modalVn30Change.textContent = `${data.vn30.change > 0 ? '+' : ''}${data.vn30.change} (${data.vn30.percent})`;
  }

  const goldSjcBuy = document.getElementById('modal-gold-sjc-buy');
  const goldSjcSell = document.getElementById('modal-gold-sjc-sell');
  const goldSjcChange = document.getElementById('modal-gold-sjc-change');
  if (goldSjcBuy && data.gold_sjc) goldSjcBuy.textContent = data.gold_sjc.buy;
  if (goldSjcSell && data.gold_sjc) goldSjcSell.textContent = data.gold_sjc.sell;
  if (goldSjcChange && data.gold_sjc && typeof data.gold_sjc.change === 'number') {
    const isDown = data.gold_sjc.status === 'down' || data.gold_sjc.change < 0;
    const sign = data.gold_sjc.change > 0 ? '+' : '';
    goldSjcChange.innerHTML = `<span class="status-tag ${isDown ? 'down' : 'up'}"><i class="fa-solid ${isDown ? 'fa-arrow-down' : 'fa-arrow-up'}"></i> ${sign}${data.gold_sjc.change} tr</span>`;
  }

  const goldRingBuy = document.getElementById('modal-gold-ring-buy');
  const goldRingSell = document.getElementById('modal-gold-ring-sell');
  const goldRingChange = document.getElementById('modal-gold-ring-change');
  if (goldRingBuy && data.gold_ring) goldRingBuy.textContent = data.gold_ring.buy;
  if (goldRingSell && data.gold_ring) goldRingSell.textContent = data.gold_ring.sell;
  if (goldRingChange && data.gold_ring && typeof data.gold_ring.change === 'number') {
    const isDown = data.gold_ring.status === 'down' || data.gold_ring.change < 0;
    const sign = data.gold_ring.change > 0 ? '+' : '';
    goldRingChange.innerHTML = `<span class="status-tag ${isDown ? 'down' : 'up'}"><i class="fa-solid ${isDown ? 'fa-arrow-down' : 'fa-arrow-up'}"></i> ${sign}${data.gold_ring.change} tr</span>`;
  }

  const usdRate = document.getElementById('modal-usd-rate');
  const usdChange = document.getElementById('modal-usd-change');
  const eurRate = document.getElementById('modal-eur-rate');
  const eurChange = document.getElementById('modal-eur-change');
  if (usdRate && data.usd_vnd) usdRate.textContent = data.usd_vnd.rate + ' VND';
  if (usdChange && data.usd_vnd && typeof data.usd_vnd.change === 'number') {
    const isDown = data.usd_vnd.status === 'down' || data.usd_vnd.change < 0;
    const sign = data.usd_vnd.change > 0 ? '+' : '';
    usdChange.innerHTML = `<span class="status-tag ${isDown ? 'down' : 'up'}"><i class="fa-solid ${isDown ? 'fa-arrow-down' : 'fa-arrow-up'}"></i> ${sign}${data.usd_vnd.change} VND</span>`;
  }
  if (eurRate && data.eur_vnd) eurRate.textContent = data.eur_vnd.rate + ' VND';
  if (eurChange && data.eur_vnd && typeof data.eur_vnd.change === 'number') {
    const isDown = data.eur_vnd.status === 'down' || data.eur_vnd.change < 0;
    const sign = data.eur_vnd.change > 0 ? '+' : '';
    eurChange.innerHTML = `<span class="status-tag ${isDown ? 'down' : 'up'}"><i class="fa-solid ${isDown ? 'fa-arrow-down' : 'fa-arrow-up'}"></i> ${sign}${data.eur_vnd.change} VND</span>`;
  }

  // 3. Đồng bộ bảng Nhịp Đập Thị Trường ở Sidebar
  const setSidebarRow = (valId, chgId, valText, chgText, status) => {
    const vEl = document.getElementById(valId);
    const cEl = document.getElementById(chgId);
    if (vEl && valText) vEl.textContent = valText;
    if (cEl && chgText) {
      cEl.textContent = chgText;
      setFinanceTrend(cEl, status);
    }
  };
  if (data.vnindex) {
    const sign = data.vnindex.change > 0 ? '+' : '';
    setSidebarRow('sidebar-vnindex-val', 'sidebar-vnindex-change',
      data.vnindex.value.toLocaleString('vi-VN'),
      `${sign}${data.vnindex.change} (${data.vnindex.percent || ''})`,
      data.vnindex.status);
  }
  if (data.gold_sjc) {
    const sign = data.gold_sjc.change > 0 ? '+' : '';
    setSidebarRow('sidebar-gold-val', 'sidebar-gold-change',
      `${data.gold_sjc.sell} tr`,
      `${sign}${data.gold_sjc.change} tr`,
      data.gold_sjc.status);
  }
  if (data.usd_vnd) {
    const sign = data.usd_vnd.change > 0 ? '+' : '';
    setSidebarRow('sidebar-usd-val', 'sidebar-usd-change',
      data.usd_vnd.rate,
      `${sign}${data.usd_vnd.change} đ`,
      data.usd_vnd.status);
  }
  if (data.eur_vnd) {
    const sign = data.eur_vnd.change > 0 ? '+' : '';
    setSidebarRow('sidebar-eur-val', 'sidebar-eur-change',
      data.eur_vnd.rate,
      `${sign}${data.eur_vnd.change} đ`,
      data.eur_vnd.status);
  }
}


function showRssSkeletonLoading() {
  const subContainer = document.querySelector('.sub-hero-col');
  if (subContainer) {
    subContainer.innerHTML = Array(2).fill(0).map(() => `
      <article class="sub-hero-card is-skeleton">
        <div class="card-media skeleton"></div>
        <div class="card-body">
          <div class="skeleton skeleton-text title"></div>
          <div class="skeleton skeleton-text"></div>
          <div class="skeleton skeleton-text short"></div>
        </div>
      </article>
    `).join('');
  }
}
