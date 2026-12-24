"""Builds the Blaine Wood | Photo pages from the lists below.

Run:  python3 tools/build_site.py            (writes the site to the repo root)
      python3 tools/build_site.py preview    (writes a preview copy to preview/)

All photos, galleries, shoots, sets, prints and page text live in
content/site.json. Edit that file (by hand or with the website editor in
editor/, see tools/editor_server.py), then run this again.
"""
import html
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PREVIEW = len(sys.argv) > 1 and sys.argv[1] == "preview"
OUT = os.path.join(ROOT, "preview") if PREVIEW else ROOT
UP = "../" if PREVIEW else ""  # path from the pages to the shared images folder
EMAIL = "blainewood1@gmail.com"
SIZES = ["8 × 12 in", "12 × 18 in", "16 × 24 in", "20 × 30 in", "24 × 36 in"]
YEAR = 2026
INSTAGRAM = "https://www.instagram.com/blaine_would/"
FOTO = "https://the.fotoapp.co/blaine_wood"
# Instagram glyph from Simple Icons (CC0)
IG_PATH = "M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077"

CONTENT = json.load(open(os.path.join(ROOT, "content", "site.json"), encoding="utf-8"))
TEXT = CONTENT["text"]


def ph(p):
    """A photo entry from site.json as (path under images/, alt text, title)."""
    return (p["src"], p.get("alt", ""), p["title"])


GALLERIES = [(g["id"], g["name"], g["blurb"], [ph(p) for p in g["photos"]]) for g in CONTENT["galleries"]]
COMMISSIONS = [(c["slug"], c["title"], c["line"], c["cover"], [ph(p) for p in c["photos"]]) for c in CONTENT["commissions"]]
SETS = [(s["name"], s.get("place", ""), s["blurb"], [ph(p) for p in s["photos"]]) for s in CONTENT["sets"]]
PRINTS = [(p["src"], p.get("alt", ""), p["title"], p.get("place", "")) for p in CONTENT["prints"]]


def t(text):
    """Page text from site.json: escape <, > and &, keep quotes as typed."""
    return html.escape(text, quote=False)


# ---------- helpers ----------
e = html.escape


_SIZES = {}


def size_attrs(src):
    """width/height attributes, so the browser (and the gallery script) know each photo's shape."""
    if src not in _SIZES:
        from PIL import Image
        with Image.open(os.path.join(ROOT, "images", src)) as im:
            _SIZES[src] = im.size
    return ' width="%d" height="%d"' % _SIZES[src]


def _shape(src):
    size_attrs(src)
    w, h = _SIZES[src]
    return w / h


def img(photo, cls="", lazy=True, zoom=False):
    src, alt, title = photo
    c = (cls + (" zoom" if zoom else "")).strip()
    return '<img src="%simages/%s" alt="%s"%s%s%s%s>' % (
        UP, src, e(alt or title), size_attrs(src), ' class="%s"' % c if c else "", ' loading="lazy"' if lazy else "",
        ' data-title="%s"' % e(title) if zoom else "")


NAV = [("index.html", "Home"), ("portfolio.html", "Portfolio"), ("prints.html", "Prints"),
       ("about.html", "About"), ("contact.html", "Contact")]


def page(fname, title, body, desc, lightbox=False, extra_js=""):
    nav = "\n".join('    <a href="%s"%s>%s</a>' % (h, ' class="active" aria-current="page"' if h == fname else "", t)
                    for h, t in NAV)
    lb = """
<div class="lightbox" id="lightbox" role="dialog" aria-modal="true" aria-label="Full screen photo">
  <button class="lb-close" aria-label="Close">&times;</button>
  <button class="lb-prev" aria-label="Previous photo">&#8249;</button>
  <img alt="">
  <p></p>
  <button class="lb-next" aria-label="Next photo">&#8250;</button>
</div>
<script src="site.js"></script>""" if lightbox else ""
    doc = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>%s</title>
<meta name="description" content="%s">
<link rel="stylesheet" href="site.css">
</head>
<body id="top">
<header class="site-header">
  <a class="logo" href="index.html"><span class="logo-text">Blaine Wood | Photo<span>People + Places + Things</span></span></a>
  <nav aria-label="Main">
%s
  </nav>
</header>
%s
<footer class="site-footer">
  <div class="socials">
    <a href="%s" target="_blank" rel="noopener" aria-label="Blaine on Instagram"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="%s"/></svg><span>Instagram</span></a>
    <a href="%s" target="_blank" rel="noopener" aria-label="Blaine on Foto"><svg viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 8a2 2 0 0 1 2-2h2.5l1.5-2h6l1.5 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="4"/></g></svg><span>Foto</span></a>
  </div>
  <p>&copy; %d Blaine Wood | Photo &middot; Atlanta, GA &middot; <a href="mailto:%s">%s</a></p>
</footer>%s%s
</body>
</html>
""" % (e(title), e(desc), nav, body, INSTAGRAM, IG_PATH, FOTO, YEAR, EMAIL, EMAIL, lb, extra_js)
    with open(os.path.join(OUT, fname), "w") as fh:
        fh.write(doc)


def size_select(label):
    return '<select aria-label="%s">%s</select>' % (e(label), "".join("<option>%s</option>" % s for s in SIZES))


# ---------- Home ----------
def build_home():
    body = """<section class="hero intro-playing" id="hero" style="background-image:url('%simages/hero.jpg')">
  <div class="intro-layer" id="intro" aria-hidden="true"></div>
  <div class="hero-text">
    <h1>Blaine Wood | Photo</h1>
    <p>%s</p>
  </div>
</section>
<main>
  <section class="intro">
    <p>%s</p>
  </section>
  <section class="split">
    <div>
      <h2>Portfolio</h2>
      <p>Galleries showcasing my photos: commissions, people, places and things.</p>
      <a class="btn" href="portfolio.html">See the portfolio</a>
    </div>
    <div>
      <h2>Prints For Purchase</h2>
      <p>The images are thoughtfully printed on premium papers with pigment inks from 8 &times; 12 up to 24 &times; 36 inches, on their own or as a set of related images.</p>
      <a class="btn" href="prints.html">Browse prints and sets</a>
    </div>
    <div>
      <h2>Working together</h2>
      <p>Beyond my personal work, I take on a small number of portrait, event, and project commissions. If you have a vision, or a story that deserves to be photographed well, get in touch and tell me what you have in mind.</p>
      <a class="btn" href="mailto:%s?subject=Working%%20together&amp;body=Hi%%20Blaine%%2C%%0A%%0AI%%27d%%20like%%20to%%20talk%%20about%%3A%%20">Get in touch</a>
    </div>
  </section>
</main>""" % (UP, t(TEXT["hero_line"]), t(TEXT["home_intro"]), EMAIL)
    page("index.html", "Blaine Wood | Photo · Atlanta photography", body,
         "Street, places and portrait photography by Blaine Wood in Atlanta, GA, with fine art prints for sale.",
         extra_js=HOME_INTRO_JS % ", ".join("'%simages/intro/%s'" % (UP, c) for c in INTRO_CLIPS))


# Video intro on the home photo: four vertical clips, 2 seconds each, then the
# home photo stays. Wide screens (computer, phone held sideways): the clips fill
# in from the left as four panels. Tall screens (phone held upright): one clip at
# a time, full screen. Clips live in images/intro/ (720x1280, muted H.264).
INTRO_CLIPS = ["clip1-storefront.mp4", "clip2-wall.mp4", "clip3-coast.mp4", "clip4-hillside.mp4"]
HOME_INTRO_JS = """
<script>
(function () {
  var CLIPS = [%s], EACH = 2000;
  var hero = document.getElementById('hero'), layer = document.getElementById('intro');
  var timers = [], ended = false;
  function finish() {
    if (ended) return; ended = true;
    timers.forEach(clearTimeout);
    layer.classList.add('done'); hero.classList.remove('intro-playing');
    setTimeout(function () { layer.innerHTML = ''; }, 1600);
  }
  if (!layer || matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
  var mode = matchMedia('(min-aspect-ratio: 1/1)').matches ? 'panels' : 'seq';
  layer.className = 'intro-layer ' + mode;
  layer.onclick = finish;  // tap or click skips straight to the photo
  var clips = CLIPS.map(function (src) {
    var c = document.createElement('div'); c.className = 'clip';
    (mode === 'seq' ? ['fill', 'main'] : ['main']).forEach(function (cls) {
      var v = document.createElement('video');
      v.src = src; v.className = cls; v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.setAttribute('muted', ''); v.setAttribute('playsinline', '');
      c.appendChild(v);
    });
    layer.appendChild(c); return c;
  });
  function show(c, i) {
    c.querySelectorAll('video').forEach(function (v) {
      var p = v.play();
      // If the browser won't autoplay (for example iPhone low power mode), go straight to the photo.
      if (p && i === 0) p.catch(finish);
    });
    c.classList.add('on');
    if (mode === 'seq' && i) clips[i - 1].classList.remove('on');
  }
  clips.forEach(function (c, i) { timers.push(setTimeout(function () { show(c, i); }, i * EACH)); });
  timers.push(setTimeout(finish, clips.length * EACH));
})();
</script>"""


# ---------- Portfolio ----------
def build_commissions():
    cards, shoots = [], []
    for slug, title, line, cover, photos in COMMISSIONS:
        cards.append("""      <a class="gallery-card shoot-card" href="#shoot-%s" data-shoot="%s">
        %s
        <h3>%s</h3>
        <p>%s &middot; %d photos</p>
      </a>""" % (slug, slug, img((cover, title, title)), e(title), e(line), len(photos)))
        figs = "\n".join("      <figure>%s</figure>" % img(p, zoom=True) for p in photos)
        shoots.append("""    <article class="shoot" id="shoot-%s" data-gallery hidden>
      <p><a class="back-to-shoots" href="#commissions">&larr; All shoots</a></p>
      <h3>%s</h3>
      <p class="note">%s</p>
      <div class="masonry">
%s
      </div>
    </article>""" % (slug, e(title), e(line), figs))
    return """  <section class="gallery tab-panel" id="commissions">
    <h2>Commissions</h2>
    <p class="note">Portrait sessions and other work made for clients. Pick a shoot to see the full set.</p>
    <div class="gallery-cards shoot-list">
%s
    </div>
%s
  </section>""" % ("\n".join(cards), "\n".join(shoots))


def build_portfolio():
    chips = '    <a href="#commissions" data-view="commissions" class="active">Commissions</a>\n'
    chips += "\n".join('    <a href="#%s" data-view="%s">%s</a>' % (gid, gid, e(name))
                        for gid, name, _, _ in GALLERIES)
    secs = []
    for gid, name, blurb, photos in GALLERIES:
        figs = "\n".join("      <figure>%s</figure>" % img(p, zoom=True) for p in photos)
        secs.append("""  <section class="gallery tab-panel" id="%s" data-gallery>
    <h2>%s</h2>
    <p class="note">%s</p>
    <div class="masonry">
%s
    </div>
  </section>""" % (gid, e(name), e(blurb), figs))
    secs.append(build_commissions())
    body = """<main>
  <h1 class="page-title">Portfolio</h1>
  <nav class="chips view-tabs" aria-label="Galleries">
%s
  </nav>
%s
  <p class="cta" id="prints-cta">Like something you see? <a href="prints.html">Most of these are available as prints.</a></p>
  <p class="to-top"><a class="btn" href="#top">Back to top &uarr;</a></p>
</main>""" % (chips, "\n".join(secs))
    page("portfolio.html", "Portfolio · Blaine Wood | Photo", body,
         "Galleries of street, signs and neon, places, silhouettes, faces and film photography by Blaine Wood.",
         lightbox=True)


# ---------- Prints ----------
def build_prints():
    sets = []
    for name, place, blurb, photos in SETS:
        n = len(photos)
        thumbs = "\n".join("        %s" % img(p, zoom=True) for p in photos)
        names = ", ".join(p[2] for p in photos)
        count = '<select aria-label="How many prints for %s"><option>All %d prints</option>%s</select>' % (
            e(name), n, "<option>Any 3 (tell me which)</option>" if n > 3 else "")
        # Wide sets keep their landscape shape instead of the usual tall crop.
        wide = sum(1 for p in photos if _shape(p[0]) > 1) > n / 2
        sets.append("""    <article class="set" data-gallery>
      <div class="set-strip%s" style="--n:%d%s">
%s
      </div>
      <div class="set-info">
        <h3>%s</h3>%s
        <p>%s</p>
        <p class="meta">%s</p>
        <div class="buy">%s %s <a class="btn" href="mailto:%s">Buy set</a></div>
      </div>
    </article>""" % (" two" if n == 4 else "", 2 if n == 4 else n, ";--ar:3/2" if wide else "", thumbs, e(name), ('\n        <p class="place">%s</p>' % e(place)) if place else "", e(blurb), e(names), count, size_select("Size for " + name), EMAIL))
    singles = []
    for f, alt, title, place in PRINTS:
        singles.append("""    <article class="print">
      %s
      <h3>%s</h3>
      <p class="place">%s</p>
      <div class="buy">%s <a class="btn" href="mailto:%s">Buy</a></div>
    </article>""" % (img((f, alt, title), zoom=True), e(title), e(place), size_select("Size for " + title), EMAIL))
    body = """<main>
  <h1 class="page-title">Prints</h1>
  <p class="note">Every print is made to order on premium papers with pigment inks. Choose a size and click Buy to send me an order request, and I'll reply with the price and details.</p>
  <nav class="chips view-tabs" aria-label="Print sections">
    <a href="#singles" data-view="singles" class="active" aria-current="true">Single prints</a>
    <a href="#sets" data-view="sets">Sets</a>
  </nav>
  <section id="sets" class="tab-panel">
    <h2>Sets</h2>
    <p class="note">Related photos made to hang together. Buy the whole set, or pick any three.</p>
%s
  </section>
  <section id="singles" class="tab-panel" data-gallery>
    <h2>Single prints</h2>
    <div class="grid">
%s
    </div>
  </section>
  <p class="to-top"><a class="btn" href="#top">Back to top &uarr;</a></p>
</main>""" % ("\n".join(sets), "\n".join(singles))
    js = """
<script>
document.querySelectorAll('.set, .print').forEach(function (card) {
  var btn = card.querySelector('.btn');
  btn.addEventListener('click', function () {
    var title = card.querySelector('h3').textContent;
    var sel = card.querySelectorAll('select');
    var size = sel[sel.length - 1].value;
    var isSet = card.classList.contains('set');
    var what = isSet ? 'the "' + title + '" set (' + sel[0].value + ')' : 'a print of "' + title + '"';
    var body = 'Hi Blaine,\\n\\nI would like to order ' + what + ' in ' + size + '.\\n\\n';
    var subject = (isSet ? 'Set order: ' : 'Print order: ') + title + ' (' + size + ')';
    btn.href = 'mailto:%s?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  });
});
</script>""" % EMAIL
    page("prints.html", "Prints · Blaine Wood | Photo", body,
         "Fine art prints and print sets by Atlanta photographer Blaine Wood, from 8 x 12 to 24 x 36 inches.",
         lightbox=True, extra_js=js)


# ---------- About ----------
def build_about():
    body = """<main>
  <div class="about">
    <img src="%simages/portrait.jpg" alt="Black and white portrait of Blaine Wood">
    <div>
      <h1 class="page-title">About me</h1>
%s
      <section class="split two">
        <div>
          <h2>Prints</h2>
          <p>Every print is made to order on archival paper with pigment inks so it will last for decades.</p>
          <a class="btn" href="prints.html">Browse prints and sets</a>
        </div>
        <div>
          <h2>Working together</h2>
          <p>I'm a hobbyist, so I don't advertise sessions. But I do take on the occasional portrait, event or creative project when it's a good fit. If you have something in mind, tell me about it.</p>
          <a class="btn" href="mailto:%s?subject=Working%%20together&amp;body=Hi%%20Blaine%%2C%%0A%%0AI%%27d%%20like%%20to%%20talk%%20about%%3A%%20">Get in touch</a>
        </div>
      </section>
    </div>
  </div>
</main>""" % (UP, "\n".join("      <p>%s</p>" % t(p) for p in TEXT["about"]), EMAIL)
    page("about.html", "About · Blaine Wood | Photo", body,
         "About Blaine Wood, a hobbyist photographer in Atlanta, GA shooting with a Leica M11.")


# ---------- Contact ----------
def build_contact():
    body = """<main class="narrow">
  <h1 class="page-title">Contact</h1>
  <div class="email-box">
    <p class="lead">The easiest way to reach me is email:</p>
    <p class="email"><a href="mailto:%s">%s</a></p>
    <a class="btn" href="mailto:%s?subject=Hello%%20Blaine">Email me</a>
  </div>
  <div class="contact-cols">
    <div>
      <h2>Prints</h2>
      <p>See an image or set not listed for purchase? Tell me which photos or sets you'd like, the size and I'll reply with the purchase details.</p>
      <a class="btn" href="mailto:%s?subject=Print%%20request&amp;body=Hi%%20Blaine%%2C%%0A%%0AI%%27d%%20like%%20to%%20order%%3A%%20%%0ASize%%3A%%20">Send an inquiry</a>
    </div>
    <div>
      <h2>Portraits, events and projects</h2>
      <p>I take on a small amount of work when the timing and the idea are right. Share the date, the place and what you have in mind, and I'll let you know if I can help.</p>
      <a class="btn" href="mailto:%s?subject=Photography%%20inquiry">Send an inquiry</a>
    </div>
  </div>
</main>""" % (EMAIL, EMAIL, EMAIL, EMAIL, EMAIL)
    page("contact.html", "Contact · Blaine Wood | Photo", body,
         "Get in touch with Blaine Wood about prints, portraits, events or projects.")


os.makedirs(OUT, exist_ok=True)
import shutil
for asset in ("site.css", "site.js"):
    shutil.copy(os.path.join(ROOT, "tools", asset), os.path.join(OUT, asset))
build_home()
build_portfolio()
build_prints()
build_about()
build_contact()
print("wrote site to", OUT)
