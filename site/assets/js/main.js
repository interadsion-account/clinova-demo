(function () {
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var desktop = function () { return window.innerWidth > 900; };
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };

  // Year in footer
  document.querySelectorAll('[data-year]').forEach(function (el) { el.textContent = new Date().getFullYear(); });

  // Menu toggle
  var nav = document.querySelector('.nav');
  var toggle = document.querySelector('.nav__toggle');
  if (nav && toggle) {
    toggle.addEventListener('click', function () {
      var open = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    nav.querySelectorAll('.menu a').forEach(function (a) {
      a.addEventListener('click', function () { nav.classList.remove('is-open'); toggle.setAttribute('aria-expanded', 'false'); });
    });
    document.addEventListener('click', function (e) { if (!nav.contains(e.target)) nav.classList.remove('is-open'); });
  }

  // Marquee: repeat the phrase so the loop is seamless
  var mt = document.querySelector('.marquee__track');
  if (mt && mt.children.length) {
    var item = mt.children[0];
    for (var m = 0; m < 7; m++) mt.appendChild(item.cloneNode(true));
  }

  // Reveal on scroll
  var reveals = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !reduce) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); } });
    }, { threshold: 0.15 });
    reveals.forEach(function (el) { io.observe(el); });
  } else {
    reveals.forEach(function (el) { el.classList.add('is-in'); });
  }

  // Hero slider
  var slides = document.querySelectorAll('.hero__slides img');
  if (slides.length > 1 && !reduce) {
    var i = 0;
    setInterval(function () {
      slides[i].classList.remove('is-active');
      i = (i + 1) % slides.length;
      slides[i].classList.add('is-active');
    }, 4500);
  }

  // Blog filters
  var filters = document.querySelector('[data-blog-filters]');
  if (filters) {
    filters.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      filters.querySelectorAll('button').forEach(function (x) { x.classList.toggle('is-active', x === b); });
      var cat = b.getAttribute('data-cat');
      document.querySelectorAll('[data-blog-all] .blog-card').forEach(function (c) {
        c.classList.toggle('is-hidden', cat !== 'all' && c.getAttribute('data-cat') !== cat);
      });
    });
  }

  if (reduce) return;

  // Scroll driven sections
  var services = document.querySelector('.services');
  var track = document.querySelector('.services__track');
  var bar = document.querySelector('.services__progress span');
  var feature = document.querySelector('.feature');
  var words = document.querySelectorAll('.feature__words span');
  var media = document.querySelector('.feature__media');
  var team = document.querySelector('.team');
  var docs = document.querySelectorAll('.doc-card');
  var cards = document.querySelectorAll('.quote-card');

  function progress(el) {
    var r = el.getBoundingClientRect();
    var total = el.offsetHeight - window.innerHeight;
    return total > 0 ? clamp(-r.top / total, 0, 1) : 0;
  }

  function frame() {
    if (!desktop()) {
      if (track) track.style.transform = '';
      if (media) { media.style.width = ''; media.style.opacity = ''; }
      return;
    }
    // Services horizontal scroll
    if (services && track) {
      var p = progress(services);
      var max = track.scrollWidth - track.parentElement.clientWidth + 80;
      track.style.transform = 'translateX(' + (-p * Math.max(0, max)) + 'px)';
      if (bar) { bar.style.width = (30 + p * 70) + '%'; bar.style.transform = 'none'; }
    }
    // Feature words then growing image
    if (feature && words.length) {
      var f = progress(feature);
      var steps = words.length;
      var wordsEnd = 0.6;
      var idx = f < wordsEnd ? Math.min(steps - 1, Math.floor(f / wordsEnd * steps)) : -1;
      words.forEach(function (w, k) { w.classList.toggle('is-on', k === idx); });
      if (media) {
        var g = clamp((f - wordsEnd) / (1 - wordsEnd - 0.05), 0, 1);
        media.style.opacity = f < wordsEnd - 0.02 ? 0 : 1;
        var w = 34 + g * 64;
        media.style.width = w + 'vw';
        media.style.aspectRatio = (1.8 - g * (1.8 - window.innerWidth / (window.innerHeight * 0.92))).toString();
      }
    }
    // Team floating cards
    if (team && docs.length) {
      var t = progress(team);
      var h = window.innerHeight;
      docs.forEach(function (d) {
        var speed = parseFloat(d.getAttribute('data-speed')) || -0.4;
        d.style.transform = 'translateY(' + (t * h * (2.2 + speed * 2) * -1) + 'px)';
      });
    }
    // Testimonial stack: shrink cards that are covered
    cards.forEach(function (c, k) {
      var next = cards[k + 1];
      if (!next) { c.style.transform = ''; return; }
      var gap = next.getBoundingClientRect().top - c.getBoundingClientRect().top;
      var cover = clamp(1 - gap / c.offsetHeight, 0, 1);
      c.style.transform = 'scale(' + (1 - cover * 0.06) + ')';
    });
  }

  var ticking = false;
  function onScroll() { if (!ticking) { ticking = true; requestAnimationFrame(function () { ticking = false; frame(); }); } }
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll);
  frame();
})();
