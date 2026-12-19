const CANONICAL_HOST = "cluesbysam.net";

const LEGACY_ADSENSE_LOADER_RE =
  /<script>\s*window\.addEventListener\('load',\s*function\s*\(\)\s*\{[\s\S]*?ca-pub-6428701926694635[\s\S]*?<\/script>/;

const KNOWN_GOOD_BOT_UA_RE =
  /bot|crawl|spider|google|bing|applebot|mediapartners|adsbot|facebookexternalhit|twitterbot|slurp|yandex|duckduck|lighthouse|pagespeed/i;
const MODERN_CHROME_UA_RE = /\bChrome\/(\d+)\./i;

const HARDENED_ADSENSE_LOADER_SCRIPT = `<script>
    (function () {
      var CANONICAL_HOST = 'cluesbysam.net';
      var MIN_VISIBLE_MS_FOR_ADS = 4000;
      var MIN_SCROLL_PX_FOR_INTERACTION = 150;

      function isAutomatedBrowser() {
        var ua = navigator.userAgent || '';
        if (navigator.webdriver) return true;
        if (window.__nightmare || window._phantom || window.callPhantom) return true;
        if (/HeadlessChrome|PhantomJS|Playwright|Puppeteer/i.test(ua)) return true;
        return false;
      }

      function isAndroidWebView() {
        var ua = navigator.userAgent || '';
        return /Android/i.test(ua) && (
          ua.indexOf('; wv)') !== -1 ||
          ua.indexOf(' wv)') !== -1 ||
          (ua.indexOf('Version/4.0') !== -1 && ua.indexOf('Chrome/') !== -1)
        );
      }

      function isAdsPermanentlyBlocked() {
        if (window.location.hostname !== CANONICAL_HOST) return true;
        if (document.body && document.body.dataset.adsense === 'off') return true;
        if (document.body && document.body.dataset.cbsBotGate === '1') return true;
        if (isAutomatedBrowser() || isAndroidWebView()) return true;
        return false;
      }

      window.addEventListener('load', function () {
        if (isAdsPermanentlyBlocked()) return;

        var loaded = false;
        var initialScrollY = window.scrollY || 0;
        var visibleMs = 0;
        var lastVisibleAt = document.visibilityState === 'visible' ? Date.now() : null;
        var hasMeaningfulInteraction = false;

        function currentVisibleMs() {
          if (lastVisibleAt === null) return visibleMs;
          return visibleMs + Math.max(0, Date.now() - lastVisibleAt);
        }

        function loadAds() {
          if (loaded) return;
          if (isAdsPermanentlyBlocked()) return;
          if (document.visibilityState && document.visibilityState !== 'visible') return;
          loaded = true;
          var script = document.createElement('script');
          script.async = true;
          script.crossOrigin = 'anonymous';
          script.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-6428701926694635';
          document.head.appendChild(script);
        }

        function evaluate() {
          if (loaded || isAdsPermanentlyBlocked()) {
            clearInterval(ticker);
            return;
          }
          if (hasMeaningfulInteraction && currentVisibleMs() >= MIN_VISIBLE_MS_FOR_ADS) {
            loadAds();
            clearInterval(ticker);
          }
        }

        function onRealInteraction() {
          hasMeaningfulInteraction = true;
          evaluate();
        }

        function onScroll() {
          if (Math.abs((window.scrollY || 0) - initialScrollY) >= MIN_SCROLL_PX_FOR_INTERACTION) {
            hasMeaningfulInteraction = true;
            window.removeEventListener('scroll', onScroll);
            evaluate();
          }
        }

        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') {
            if (lastVisibleAt === null) lastVisibleAt = Date.now();
            evaluate();
          } else if (lastVisibleAt !== null) {
            visibleMs += Math.max(0, Date.now() - lastVisibleAt);
            lastVisibleAt = null;
          }
        });

        window.addEventListener('pointerdown', onRealInteraction, { once: true, passive: true });
        window.addEventListener('keydown', onRealInteraction, { once: true, passive: true });
        window.addEventListener('scroll', onScroll, { passive: true });

        var ticker = window.setInterval(evaluate, 500);
      });
    })();
  </script>`;

function redirect(url) {
  return Response.redirect(url.toString(), 308);
}

function withHeaders(response, hostname) {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (hostname.endsWith(".workers.dev")) {
    headers.set("X-Robots-Tag", "noindex");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function assetRequest(request, pathname) {
  const url = new URL(request.url);
  url.pathname = pathname;
  return new Request(url, request);
}

function isSuspiciousSpoofedChrome(request) {
  const ua = request.headers?.get?.("user-agent") || "";
  if (!ua || KNOWN_GOOD_BOT_UA_RE.test(ua)) {
    return false;
  }
  const match = ua.match(MODERN_CHROME_UA_RE);
  if (!match) return false;
  const majorVersion = Number.parseInt(match[1], 10);
  if (Number.isNaN(majorVersion) || majorVersion < 120) {
    return false;
  }
  const secFetchDest = request.headers?.get?.("sec-fetch-dest");
  const secFetchMode = request.headers?.get?.("sec-fetch-mode");
  return !secFetchDest && !secFetchMode;
}

function isHtmlResponse(response) {
  const contentType = response.headers.get("content-type") || "";
  return contentType.toLowerCase().includes("text/html");
}

async function applyHardenedAdsenseLoader(request, response) {
  if (request.method === "HEAD" || !isHtmlResponse(response)) {
    return response;
  }

  const html = await response.text();
  if (!LEGACY_ADSENSE_LOADER_RE.test(html)) {
    return new Response(html, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  const spoofedChrome = isSuspiciousSpoofedChrome(request);
  let updatedHtml = html.replace(LEGACY_ADSENSE_LOADER_RE, HARDENED_ADSENSE_LOADER_SCRIPT);
  if ((response.status === 404 || spoofedChrome) && !/data-adsense=["']off["']/i.test(updatedHtml)) {
    updatedHtml = updatedHtml.replace(/<body(\b[^>]*)>/i, '<body$1 data-adsense="off">');
  }
  if (spoofedChrome && !/data-cbs-bot-gate=["']1["']/i.test(updatedHtml)) {
    updatedHtml = updatedHtml.replace(/<body(\b[^>]*)>/i, '<body$1 data-cbs-bot-gate="1">');
  }

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("etag");
  if (spoofedChrome) {
    headers.set("X-CBS-Bot-Gate", "missing-sec-fetch");
  }

  return new Response(updatedHtml, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.hostname === `www.${CANONICAL_HOST}`) {
      url.hostname = CANONICAL_HOST;
      return redirect(url);
    }

    if (url.pathname === "/index.html") {
      url.pathname = "/";
      return redirect(url);
    }

    const levelIndex = url.pathname.match(/^\/level\/([^/]+)\/index\.html$/);
    if (levelIndex) {
      url.pathname = `/level/${levelIndex[1]}/`;
      return redirect(url);
    }

    const levelWithoutSlash = url.pathname.match(/^\/level\/([^/]+)$/);
    if (levelWithoutSlash) {
      url.pathname = `/level/${levelWithoutSlash[1]}/`;
      return redirect(url);
    }

    const assetPath = url.pathname.endsWith("/")
      ? `${url.pathname}index.html`
      : url.pathname;
    let response = await env.ASSETS.fetch(assetRequest(request, assetPath));

    if (response.status === 404 && url.pathname !== "/404.html") {
      const fallback = await env.ASSETS.fetch(assetRequest(request, "/404.html"));
      response = new Response(fallback.body, {
        status: 404,
        headers: fallback.headers,
      });
    }

    response = await applyHardenedAdsenseLoader(request, response);
    return withHeaders(response, url.hostname);
  },
};
