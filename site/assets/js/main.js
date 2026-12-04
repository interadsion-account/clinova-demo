(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isDesktop = function () { return window.innerWidth > 900; };
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
  var ease = function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };

  document.querySelectorAll('[data-year]').forEach(function (el) { el.textContent = new Date().getFullYear(); });

  // ---------- smooth scrolling ----------
  var lenis = null;
  if (!reduce && window.Lenis) {
    lenis = new window.Lenis({ lerp: 0.1, wheelMultiplier: 1, smoothWheel: true });
    var raf = function (t) { lenis.raf(t); requestAnimationFrame(raf); };
    requestAnimationFrame(raf);
  }
  // In-page links go through the smooth scroller
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a[href*="#"]');
    if (!a) return;
    var url = new URL(a.href, location.href);
    if (url.pathname !== location.pathname || !url.hash) return;
    var target = document.querySelector(url.hash);
    if (!target) return;
    e.preventDefault();
    if (lenis) lenis.scrollTo(target, { offset: -20 }); else target.scrollIntoView({ behavior: 'smooth' });
  });

  // ---------- menu ----------
  var nav = document.querySelector('.nav');
  var toggle = document.querySelector('.nav__toggle');
  if (nav && toggle) {
    var setOpen = function (open) { nav.classList.toggle('is-open', open); toggle.setAttribute('aria-expanded', open ? 'true' : 'false'); };
    toggle.addEventListener('click', function (e) { e.stopPropagation(); setOpen(!nav.classList.contains('is-open')); });
    nav.querySelectorAll('.menu a').forEach(function (a) { a.addEventListener('click', function () { setOpen(false); }); });
    document.addEventListener('click', function (e) { if (!nav.contains(e.target)) setOpen(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });
  }

  // ---------- marquee ----------
  document.querySelectorAll('.marquee__track').forEach(function (mt) {
    if (!mt.children.length) return;
    var item = mt.children[0];
    for (var m = 0; m < 7; m++) mt.appendChild(item.cloneNode(true));
  });

  // ---------- filters (blog and services) ----------
  document.querySelectorAll('[data-filters]').forEach(function (bar) {
    var list = document.querySelector(bar.getAttribute('data-filters'));
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || !list) return;
      bar.querySelectorAll('button').forEach(function (x) { x.classList.toggle('is-active', x === b); });
      var cat = b.getAttribute('data-cat');
      list.querySelectorAll('[data-cat]').forEach(function (c) {
        c.classList.toggle('is-hidden', cat !== 'all' && c.getAttribute('data-cat').split(',').indexOf(cat) === -1);
      });
      if (lenis) lenis.resize();
    });
  });

  // ---------- demo forms ----------
  document.querySelectorAll('form[data-demo]').forEach(function (f) {
    f.addEventListener('submit', function (e) { e.preventDefault(); f.classList.add('is-sent'); });
  });

  // ---------- reveal on scroll ----------
  var reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !reduce) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); } });
    }, { threshold: 0, rootMargin: '0px 0px -8% 0px' });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add('is-in'); });
  }

  // ---------- count up ----------
  var counters = document.querySelectorAll('[data-count]');
  if ('IntersectionObserver' in window) {
    var co = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        co.unobserve(en.target);
        var el = en.target, txt = el.textContent.trim();
        var m = txt.match(/^([^\d]*)([\d,.]+)(.*)$/);
        if (!m || reduce) return;
        var target = parseFloat(m[2].replace(/,/g, '')), dec = (m[2].split('.')[1] || '').length, comma = m[2].indexOf(',') > -1;
        var start = performance.now(), dur = 1600;
        (function step(now) {
          var p = clamp((now - start) / dur, 0, 1), v = target * ease(p);
          var s = v.toFixed(dec); if (comma) s = Number(s).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
          el.textContent = m[1] + s + m[3];
          if (p < 1) requestAnimationFrame(step);
        })(start);
      });
    }, { threshold: 0.4 });
    counters.forEach(function (el) { co.observe(el); });
  }

  // ---------- hero slider ----------
  var slides = document.querySelectorAll('.hero__slides img');
  if (slides.length > 1 && !reduce) {
    var si = 0;
    setInterval(function () {
      slides[si].classList.remove('is-active');
      si = (si + 1) % slides.length;
      slides[si].classList.add('is-active');
    }, 5000);
  }

  if (reduce) return;

  // ---------- scroll linked sections (desktop) ----------
  var services = document.querySelector('.services');
  var track = document.querySelector('.services__track');
  var bar = document.querySelector('.services__progress span');
  var feature = document.querySelector('.feature');
  var words = document.querySelectorAll('.feature__words span');
  var media = document.querySelector('.feature__media');
  var team = document.querySelector('.team');
  var docs = document.querySelectorAll('.team .doc-card');
  var cards = document.querySelectorAll('.quote-card');
  var trackShift = 0;

  function measure() {
    if (!track) return;
    track.style.transform = 'translate3d(0,0,0)';
    var last = track.lastElementChild;
    var pad = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--pad')) || 40;
    var lastRight = last.getBoundingClientRect().right;
    trackShift = Math.max(0, lastRight - (window.innerWidth - pad));
  }

  function progress(el) {
    var r = el.getBoundingClientRect();
    var total = el.offsetHeight - window.innerHeight;
    return total > 0 ? clamp(-r.top / total, 0, 1) : 0;
  }
  function inView(el) { var r = el.getBoundingClientRect(); return r.bottom > -200 && r.top < window.innerHeight + 200; }

  function frame() {
    if (!isDesktop()) return;
    if (services && track && inView(services)) {
      var p = progress(services);
      track.style.transform = 'translate3d(' + (-p * trackShift).toFixed(1) + 'px,0,0)';
      if (bar) bar.style.transform = 'scaleX(' + (0.15 + p * 0.85).toFixed(3) + ')';
    }
    if (feature && inView(feature)) {
      var f = progress(feature), wordsEnd = 0.55, steps = words.length;
      var idx = f < wordsEnd ? Math.min(steps - 1, Math.floor(f / wordsEnd * steps)) : -1;
      words.forEach(function (w, k) { w.classList.toggle('is-on', k === idx); });
      if (media) {
        var g = ease(clamp((f - wordsEnd) / (0.95 - wordsEnd), 0, 1));
        var s = 0.35 + g * 0.65;
        media.style.opacity = f >= wordsEnd - 0.03 ? 1 : 0;
        media.style.transform = 'scale(' + s.toFixed(4) + ')';
        media.style.borderRadius = (24 / s).toFixed(1) + 'px';
      }
    }
    if (team && docs.length && inView(team)) {
      var t = progress(team), h = window.innerHeight;
      docs.forEach(function (d) {
        var speed = parseFloat(d.getAttribute('data-speed')) || 1;
        d.style.transform = 'translate3d(0,' + (-t * h * speed).toFixed(1) + 'px,0)';
      });
    }
    cards.forEach(function (c, k) {
      var next = cards[k + 1];
      if (!next) return;
      var gap = next.getBoundingClientRect().top - c.getBoundingClientRect().top;
      var cover = clamp(1 - gap / c.offsetHeight, 0, 1);
      c.style.transform = 'scale(' + (1 - cover * 0.05).toFixed(4) + ')';
    });
  }

  function reset() {
    if (isDesktop()) return;
    if (track) track.style.transform = '';
    if (media) { media.style.transform = ''; media.style.opacity = ''; media.style.borderRadius = ''; }
    docs.forEach(function (d) { d.style.transform = ''; });
    cards.forEach(function (c) { c.style.transform = ''; });
  }

  measure();
  if (lenis) lenis.on('scroll', frame); else window.addEventListener('scroll', function () { requestAnimationFrame(frame); }, { passive: true });
  window.addEventListener('resize', function () { measure(); reset(); frame(); });
  window.addEventListener('load', function () { measure(); frame(); });
  frame();
})();
