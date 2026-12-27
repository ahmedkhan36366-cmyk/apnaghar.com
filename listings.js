(function () {
  const categories = ["All", "Bungalow", "Plot", "Apartment", "Portion", "Commercial for Sale", "Office", "Shop", "Mezzanine", "Requirement"];
  const PAGE_SIZE = 60;

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Admin Panel / Post My Ad ki category ko hamare tabs se match karna
  function normalizeCategory(cat) {
    const c = String(cat || "").trim().toLowerCase();
    if (c.includes("portion")) return "Portion";
    if (c.includes("commercial")) return "Commercial for Sale";
    if (c.includes("bungalow") || c.includes("banglow") || c.includes("house") || c.includes("villa")) return "Bungalow";
    if (c.includes("plot")) return "Plot";
    if (c.includes("apartment") || c.includes("flat") || c.includes("penthouse")) return "Apartment";
    if (c.includes("office")) return "Office";
    if (c.includes("shop") || c.includes("showroom")) return "Shop";
    if (c.includes("mezzanine")) return "Mezzanine";
    if (c.includes("req")) return "Requirement";
    return "Plot";
  }

  // Exact timestamp nikalna (SQLite UTC datetime ya WhatsApp M/D/YY date)
  function getTimestamp(item) {
    if (item.created_at) {
      const iso = String(item.created_at).includes("T")
        ? item.created_at
        : String(item.created_at).replace(" ", "T") + "Z";
      const d = new Date(iso);
      if (!isNaN(d.getTime())) return d.getTime();
    }
    if (item.date) {
      const parts = String(item.date).split("/");
      if (parts.length === 3) {
        const month = parseInt(parts[0], 10) - 1;
        const day = parseInt(parts[1], 10);
        let year = parseInt(parts[2], 10);
        if (year < 100) year += 2000;
        return new Date(year, month, day, 12, 0, 0).getTime();
      }
    }
    return 0;
  }

  // Exact relative time ("Just now", "10 mins ago", "2 hours ago", "Yesterday", "2 weeks ago")
  function getTimeAgo(item) {
    const ts = getTimestamp(item);
    if (!ts) return "";
    const diffSec = Math.floor((Date.now() - ts) / 1000);

    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return diffMin === 1 ? "1 min ago" : `${diffMin} mins ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr === 1 ? "1 hour ago" : `${diffHr} hours ago`;
    const diffDays = Math.floor(diffHr / 24);
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 7) return `${diffDays} days ago`;
    if (diffDays < 30) {
      const weeks = Math.floor(diffDays / 7);
      return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`;
    }
    if (diffDays < 365) {
      const months = Math.floor(diffDays / 30);
      return months === 1 ? "1 month ago" : `${months} months ago`;
    }
    const years = Math.floor(diffDays / 365);
    return years === 1 ? "1 year ago" : `${years} years ago`;
  }

  function renderVideoHtml(url, heightPx) {
    let raw = String(url || "").trim();
    if (!raw) return "";
    if (raw.includes("<")) {
      const m = raw.match(/src=["']([^"']+)["']/i);
      if (m && m[1]) raw = m[1].trim();
    }
    const h = heightPx || 320;
    if (/^\/?images\//i.test(raw) || /\.(mp4|webm|mov|m4v|ogg|mkv)(\?|$)/i.test(raw)) {
      const src = raw.startsWith("images/") ? "/" + raw : raw;
      return `<video controls playsinline preload="metadata" style="width:100%;max-height:${h + 80}px;border-radius:8px;background:#000;display:block;margin-top:10px;"><source src="${esc(src)}"></video>`;
    }
    const yt = raw.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    if (yt) {
      return `<iframe src="https://www.youtube.com/embed/${yt[1]}" style="width:100%;height:${h}px;border:0;border-radius:8px;display:block;background:#000;margin-top:10px;" allowfullscreen></iframe>`;
    }
    if (/facebook\.com|fb\.watch/i.test(raw)) {
      return `
        <div style="margin-top:10px;">
          <iframe src="https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(raw)}&show_text=false&width=560" style="width:100%;height:${h}px;border:0;border-radius:8px;display:block;background:#000;" scrolling="no" frameborder="0" allowfullscreen></iframe>
          <a href="${esc(raw)}" target="_blank" rel="noopener" style="display:inline-block;margin-top:6px;font-size:13px;font-weight:700;color:#1877f2;">Open Video on Facebook &rarr;</a>
        </div>`;
    }
    const ig = raw.match(/instagram\.com\/(reel|p|tv)\/([^/?#]+)/i);
    if (ig) {
      return `
        <div style="margin-top:10px;">
          <iframe src="https://www.instagram.com/${ig[1].toLowerCase()}/${ig[2]}/embed/" style="width:100%;height:${h + 80}px;border:0;border-radius:8px;display:block;background:#fff;" scrolling="no" frameborder="0" allowfullscreen></iframe>
          <a href="${esc(raw)}" target="_blank" rel="noopener" style="display:inline-block;margin-top:6px;font-size:13px;font-weight:700;color:#e1306c;">Open Video on Instagram &rarr;</a>
        </div>`;
    }
    return `<a href="${esc(raw)}" target="_blank" rel="noopener" style="display:inline-block;margin-top:10px;padding:10px 16px;background:darkblue;color:#fff;border-radius:6px;font-weight:bold;">&#9654; Watch Property Video</a>`;
  }

  // ==================== OLX-STYLE GALLERY MODAL ====================
  function ensureGalleryModal() {
    if (document.getElementById("olxGalleryModal")) return;

    const style = document.createElement("style");
    style.textContent = `
      .card-img-box { position: relative; cursor: pointer; margin-top: 10px; border-radius: 8px; overflow: hidden; background: #111; }
      .card-img-box img { width: 100%; max-height: 240px; object-fit: cover; display: block; transition: transform 0.2s; }
      .card-img-box:hover img { transform: scale(1.02); }
      .card-media-badges { position: absolute; bottom: 8px; left: 8px; display: flex; gap: 6px; flex-wrap: wrap; }
      .card-media-badge { background: rgba(0,0,0,0.78); color: #fff; font-size: 12px; font-weight: 700; padding: 4px 9px; border-radius: 5px; }
      .card-clickable-title { cursor: pointer; }
      .card-clickable-title:hover { text-decoration: underline; }

      #olxGalleryModal {
        display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.82);
        z-index: 10000; align-items: center; justify-content: center; padding: 14px; overflow-y: auto;
      }
      #olxGalleryModal.open { display: flex; }
      .olx-modal-box {
        background: #fff; color: #141414; width: 100%; max-width: 860px; border-radius: 12px;
        padding: 20px; position: relative; max-height: 92vh; overflow-y: auto;
        box-shadow: 0 20px 60px rgba(0,0,0,0.45);
      }
      .olx-close-btn {
        position: absolute; top: 12px; right: 12px; width: 36px; height: 36px; border-radius: 50%;
        border: none; background: #eee; color: #111; font-size: 22px; font-weight: bold; cursor: pointer; z-index: 5;
      }
      .olx-close-btn:hover { background: #ddd; }
      .olx-slider-wrap {
        position: relative; background: #000; border-radius: 10px; overflow: hidden;
        display: flex; align-items: center; justify-content: center; min-height: 260px; margin-top: 8px;
      }
      .olx-slider-wrap img {
        width: 100%; max-height: 62vh; object-fit: contain; display: block;
      }
      .olx-nav-arrow {
        position: absolute; top: 50%; transform: translateY(-50%);
        background: rgba(0,0,0,0.65); color: #fff; border: none; width: 42px; height: 42px;
        border-radius: 50%; font-size: 20px; cursor: pointer; display: flex; align-items: center; justify-content: center;
      }
      .olx-nav-arrow:hover { background: rgba(0,0,0,0.9); }
      .olx-prev { left: 10px; }
      .olx-next { right: 10px; }
      .olx-counter {
        position: absolute; bottom: 10px; right: 12px; background: rgba(0,0,0,0.72);
        color: #fff; font-size: 12.5px; font-weight: 700; padding: 4px 10px; border-radius: 14px;
      }
      .olx-thumbs {
        display: flex; gap: 8px; overflow-x: auto; padding: 10px 2px 4px;
      }
      .olx-thumbs img {
        width: 78px; height: 58px; object-fit: cover; border-radius: 6px; cursor: pointer;
        border: 3px solid transparent; flex-shrink: 0; opacity: 0.72; transition: 0.15s;
      }
      .olx-thumbs img.active, .olx-thumbs img:hover {
        border-color: darkblue; opacity: 1;
      }
      .olx-details-box {
        margin-top: 14px; padding-top: 12px; border-top: 1px solid #e5e7eb;
      }
      .olx-details-box h2 { color: darkblue; font-size: 20px; margin-bottom: 10px; }
      .olx-details-box ul { padding-left: 18px; line-height: 1.7; font-size: 14.5px; color: #222; }
    `;
    document.head.appendChild(style);

    const modal = document.createElement("div");
    modal.id = "olxGalleryModal";
    modal.innerHTML = `
      <div class="olx-modal-box">
        <button type="button" class="olx-close-btn" id="olxCloseBtn">&times;</button>
        <div id="olxModalContent"></div>
      </div>
    `;
    document.body.appendChild(modal);

    document.getElementById("olxCloseBtn").onclick = () => modal.classList.remove("open");
    modal.addEventListener("click", e => {
      if (e.target.id === "olxGalleryModal") modal.classList.remove("open");
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") modal.classList.remove("open");
    });
  }

  let currentModalImages = [];
  let currentModalIndex = 0;

  function updateModalImage(idx) {
    if (!currentModalImages.length) return;
    currentModalIndex = (idx + currentModalImages.length) % currentModalImages.length;
    const mainImg = document.getElementById("olxMainImg");
    const counter = document.getElementById("olxCounter");
    if (mainImg) mainImg.src = currentModalImages[currentModalIndex];
    if (counter) counter.textContent = `${currentModalIndex + 1} / ${currentModalImages.length}`;
    document.querySelectorAll(".olx-thumbs img").forEach((t, i) => {
      t.classList.toggle("active", i === currentModalIndex);
    });
  }

  function openGalleryModal(item) {
    ensureGalleryModal();
    const imgs = (Array.isArray(item.images) && item.images.length)
      ? item.images
      : (item.image_url ? [item.image_url] : []);
    currentModalImages = imgs;
    currentModalIndex = 0;

    const cleanPhone = (item.contact || "").replace(/[^0-9]/g, "");
    const waLink = item.wa_link || (cleanPhone.length >= 10 ? `https://wa.me/92${cleanPhone.slice(-10)}` : "#");
    const timeAgo = getTimeAgo(item);
    const dateStr = item.created_at
      ? new Date(String(item.created_at).replace(" ", "T") + "Z").toLocaleString()
      : (item.date || "");

    const sliderHtml = imgs.length ? `
      <div class="olx-slider-wrap">
        <img id="olxMainImg" src="${esc(imgs[0])}" alt="${esc(item.title)}" />
        ${imgs.length > 1 ? `<button type="button" class="olx-nav-arrow olx-prev" id="olxPrevBtn">&#10094;</button>` : ""}
        ${imgs.length > 1 ? `<button type="button" class="olx-nav-arrow olx-next" id="olxNextBtn">&#10095;</button>` : ""}
        ${imgs.length > 1 ? `<div class="olx-counter" id="olxCounter">1 / ${imgs.length}</div>` : ""}
      </div>
      ${imgs.length > 1 ? `
        <div class="olx-thumbs">
          ${imgs.map((u, i) => `<img src="${esc(u)}" class="${i === 0 ? "active" : ""}" data-olx-idx="${i}" alt="" />`).join("")}
        </div>
      ` : ""}
    ` : "";

    const videoHtml = item.video_url ? `
      <div style="margin-top:14px;">
        <strong style="display:block;margin-bottom:4px;color:darkblue;">&#9654; Property Video:</strong>
        ${renderVideoHtml(item.video_url, 340)}
      </div>
    ` : "";

    document.getElementById("olxModalContent").innerHTML = `
      <div style="margin-bottom:6px;">
        <span class="prop-tag">${esc(item.area)} • ${esc(item.category)} (${esc(item.purpose)})</span>
      </div>
      ${sliderHtml}
      ${videoHtml}
      <div class="olx-details-box">
        <h2>${esc(item.title)}</h2>
        <ul>
          <li><strong>Details:</strong> ${esc(item.details)}</li>
          <li><strong>Contact:</strong> ${esc(item.contact)}</li>
        </ul>
        ${timeAgo ? `<div style="margin-top:10px;font-size:13px;color:#555;font-weight:600;">🕒 Posted: ${esc(timeAgo)}${dateStr ? ` (${esc(dateStr)})` : ""}</div>` : ""}
        <a href="${esc(waLink)}" target="_blank" class="buy-btn" style="margin-top:12px;">WhatsApp / Contact</a>
      </div>
    `;

    const prevBtn = document.getElementById("olxPrevBtn");
    const nextBtn = document.getElementById("olxNextBtn");
    if (prevBtn) prevBtn.onclick = () => updateModalImage(currentModalIndex - 1);
    if (nextBtn) nextBtn.onclick = () => updateModalImage(currentModalIndex + 1);
    document.querySelectorAll("[data-olx-idx]").forEach(t => {
      t.onclick = () => updateModalImage(Number(t.getAttribute("data-olx-idx")));
    });

    document.getElementById("olxGalleryModal").classList.add("open");
  }

  // ==================== MAIN LISTINGS LOGIC ====================
  const staticAreaData = (typeof propertiesData !== "undefined" ? propertiesData : [])
    .filter(item => item.area === PAGE_AREA)
    .map(item => ({ ...item, isLiveAd: false, images: (Array.isArray(item.images) && item.images.length) ? item.images : (item.image_url ? [item.image_url] : []) }));

  let allSponsored = typeof sponsoredAds !== "undefined" ? [...sponsoredAds] : [];

  const tabsDiv = document.getElementById("category-tabs");
  const sponsoredSection = document.getElementById("sponsored-section");
  const sponsoredGrid = document.getElementById("sponsored-list");
  const container = document.getElementById("property-list");
  const searchInput = document.getElementById("search-input");
  const loadMoreBtn = document.getElementById("load-more-btn");

  const urlCat = new URLSearchParams(window.location.search).get("category");
  let currentCat = urlCat ? normalizeCategory(urlCat) : "All";
  let currentSearch = "";
  let combinedData = [...staticAreaData];
  let filteredList = [];
  let shownCount = 0;

  function renderSponsoredAds() {
    if (!sponsoredGrid || !sponsoredSection) return;
    const ads = allSponsored
      .filter(ad =>
        ad.area === PAGE_AREA &&
        ad.category === currentCat &&
        ad.image &&
        ad.image.trim() !== ""
      )
      .slice(0, 4);

    if (ads.length === 0) {
      sponsoredSection.style.display = "none";
      sponsoredGrid.innerHTML = "";
      return;
    }

    sponsoredSection.style.display = "block";
    sponsoredGrid.innerHTML = "";

    ads.forEach(ad => {
      sponsoredGrid.innerHTML += `
        <div class="card sponsored-card" style="padding: 8px;">
          <div class="sponsored-img-wrap">
            <img src="${ad.image}" alt="" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
            <div class="sponsored-placeholder" style="display:none;">
              <span><small>Image not found: ${ad.image}</small></span>
            </div>
          </div>
        </div>
      `;
    });
  }

  function renderTabs() {
    tabsDiv.innerHTML = "";
    categories.forEach(cat => {
      const count = cat === "All"
        ? combinedData.length
        : combinedData.filter(i => i.category === cat).length;

      const btn = document.createElement("button");
      btn.className = "cat-btn" + (cat === currentCat ? " active" : "");
      btn.innerText = `${cat} (${count})`;
      btn.onclick = () => {
        currentCat = cat;
        document.querySelectorAll(".cat-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        renderBatch(true);
      };
      tabsDiv.appendChild(btn);
    });
  }

  function getFiltered() {
    return combinedData.filter(item => {
      const matchCat = currentCat === "All" || item.category === currentCat;
      if (!matchCat) return false;
      if (!currentSearch) return true;
      const hay = `${item.title} ${item.location} ${item.size} ${item.details} ${item.price} ${item.contact} ${item.purpose} ${item.date || ""}`.toLowerCase();
      return hay.includes(currentSearch);
    });
  }

  function renderBatch(reset) {
    if (reset) {
      renderSponsoredAds();
      container.innerHTML = "";
      shownCount = 0;
      filteredList = getFiltered();
    }

    if (filteredList.length === 0) {
      container.innerHTML = `<h3 style="color:white; text-align:center; grid-column: 1 / -1; padding: 30px;">Is category mein abhi koi ad nahi hai.</h3>`;
      loadMoreBtn.style.display = "none";
      return;
    }

    const startIdx = shownCount;
    const nextItems = filteredList.slice(shownCount, shownCount + PAGE_SIZE);
    let html = "";

    nextItems.forEach((item, i) => {
      const itemIdx = startIdx + i;
      const cleanPhone = (item.contact || "").replace(/[^0-9]/g, "");
      const waLink = item.wa_link || (cleanPhone.length >= 10 ? `https://wa.me/92${cleanPhone.slice(-10)}` : "#");
      const timeAgo = getTimeAgo(item);
      const dateStr = item.created_at
        ? new Date(String(item.created_at).replace(" ", "T") + "Z").toLocaleString()
        : (item.date || "");
      const dateBadge = timeAgo
        ? `<div style="margin-top: 10px; font-size: 12.5px; color: #555; font-weight: 600;">🕒 Posted: ${esc(timeAgo)}${dateStr ? ` (${esc(dateStr)})` : ""}</div>`
        : "";

      const imgs = (Array.isArray(item.images) && item.images.length)
        ? item.images
        : (item.image_url ? [item.image_url] : []);
      const hasMedia = imgs.length > 0 || Boolean(item.video_url);

      let mediaHtml = "";
      if (imgs.length > 0) {
        const photoBadge = imgs.length > 1 ? `<span class="card-media-badge">📷 ${imgs.length} Photos</span>` : "";
        const vidBadge = item.video_url ? `<span class="card-media-badge">▶ Video</span>` : "";
        mediaHtml = `
          <div class="card-img-box" data-open-idx="${itemIdx}">
            <img src="${esc(imgs[0])}" alt="${esc(item.title)}" loading="lazy" />
            ${(photoBadge || vidBadge) ? `<div class="card-media-badges">${photoBadge}${vidBadge}</div>` : ""}
          </div>`;
      } else if (item.video_url) {
        mediaHtml = renderVideoHtml(item.video_url, 220);
      }

      const liveBadge = item.isLiveAd
        ? `<span style="background:#25D366; color:#fff; font-size:11px; font-weight:bold; padding:2px 8px; border-radius:12px; margin-left:6px;">NEW</span>`
        : "";

      const viewGalleryBtn = (imgs.length > 1 || item.video_url)
        ? `<button type="button" data-open-idx="${itemIdx}" style="width:100%;margin-top:8px;padding:9px;background:darkblue;color:#fff;border:none;border-radius:6px;font-weight:bold;cursor:pointer;">View All ${imgs.length > 1 ? imgs.length + " Photos" : ""}${imgs.length > 1 && item.video_url ? " & Video" : (item.video_url ? "Video & Details" : "")}</button>`
        : "";

      html += `
        <div class="card">
          <div>
            <div>
              <span class="prop-tag">${esc(item.area)} • ${esc(item.category)} (${esc(item.purpose)})</span>${liveBadge}
            </div>
            ${mediaHtml}
            <h2 class="${hasMedia ? "card-clickable-title" : ""}" ${hasMedia ? `data-open-idx="${itemIdx}"` : ""}>${esc(item.title)}</h2>
            <ul>
              <li><strong>Details:</strong> ${esc(item.details)}</li>
              <li><strong>Contact:</strong> ${esc(item.contact)}</li>
            </ul>
          </div>
          <div>
            ${dateBadge}
            ${viewGalleryBtn}
            <a href="${esc(waLink)}" target="_blank" class="buy-btn" style="margin-top: 8px;">WhatsApp / Contact</a>
          </div>
        </div>
      `;
    });

    container.insertAdjacentHTML("beforeend", html);
    shownCount += nextItems.length;

    container.querySelectorAll("[data-open-idx]").forEach(el => {
      el.onclick = () => {
        const idx = Number(el.getAttribute("data-open-idx"));
        if (filteredList[idx]) openGalleryModal(filteredList[idx]);
      };
    });

    if (shownCount < filteredList.length) {
      loadMoreBtn.style.display = "inline-block";
      loadMoreBtn.innerText = `Load More (${filteredList.length - shownCount} remaining)`;
    } else {
      loadMoreBtn.style.display = "none";
    }
  }

  async function loadAllData(switchToCat) {
    if (switchToCat) currentCat = normalizeCategory(switchToCat);
    let liveAds = [];
    try {
      const res = await fetch(`/api/ads?area=${encodeURIComponent(PAGE_AREA)}`);
      if (res.ok) {
        const rows = await res.json();
        liveAds = (Array.isArray(rows) ? rows : []).map(a => {
          const imgs = (Array.isArray(a.images) && a.images.length)
            ? a.images
            : (a.image_url ? [a.image_url] : []);
          return {
            isLiveAd: true,
            area: PAGE_AREA,
            category: normalizeCategory(a.category),
            purpose: (a.purpose || "Sale").replace(/^For\s+/i, ""),
            title: a.title || `${PAGE_AREA} Property`,
            location: a.location_detail || `${PAGE_AREA}, Karachi`,
            size: a.size ? `${a.size} ${a.size_unit || ""}`.trim() : "Check Details",
            details: a.description || "Contact for details",
            price: a.display_price || a.price || "Demand on Call",
            contact: a.phone || a.agency_name || a.seller_name || "Contact Dealer",
            wa_link: a.wa_link || "",
            image_url: imgs[0] || "",
            images: imgs,
            video_url: a.video_url || "",
            created_at: a.created_at || ""
          };
        });
      }
    } catch (e) {}

    // Admin Panel se add kiye gaye live Sponsored Ads fetch karna
    try {
      const spRes = await fetch(`/api/sponsored?area=${encodeURIComponent(PAGE_AREA)}`);
      if (spRes.ok) {
        const liveSp = await spRes.json();
        const staticSp = typeof sponsoredAds !== "undefined" ? sponsoredAds : [];
        allSponsored = [...(Array.isArray(liveSp) ? liveSp : []), ...staticSp];
      }
    } catch (e) {}

    combinedData = [...liveAds, ...staticAreaData].sort((a, b) => getTimestamp(b) - getTimestamp(a));
    renderTabs();
    renderBatch(true);
  }

  window.refreshListings = loadAllData;

  if (searchInput) {
    searchInput.addEventListener("input", e => {
      currentSearch = e.target.value.trim().toLowerCase();
      renderBatch(true);
    });
  }

  if (loadMoreBtn) {
    loadMoreBtn.addEventListener("click", () => renderBatch(false));
  }

  ensureGalleryModal();
  loadAllData();
})();
