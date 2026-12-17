// Website editor for Blaine Wood | Photo.
// Edits content/site.json (galleries, commissions, print sets, single prints
// and page text) and adds new photos. Publishing either saves to this computer
// (when run with tools/editor_server.py) or commits to GitHub, where a workflow
// rebuilds the pages.
(function () {
  'use strict';

  var REPO = { owner: 'blainewood1-alt', repo: 'people-places-things-', branch: 'main' };
  var API = 'https://api.github.com/repos/' + REPO.owner + '/' + REPO.repo;
  var RAW = 'https://raw.githubusercontent.com/' + REPO.owner + '/' + REPO.repo + '/' + REPO.branch + '/images/';
  var TOKEN_KEY = 'bwp-editor-token';
  var MAX_EDGE = 1600; // long edge of photos on the site
  var FIXED = { 'hero.jpg': { label: 'Home page photo', max: 2400 }, 'portrait.jpg': { label: 'About page portrait', max: 1600 } };

  var C = null;            // the content being edited
  var original = '';       // JSON as loaded or last published
  var jsonSha = null;      // GitHub blob sha of site.json as loaded
  var mode = 'github';     // 'local' or 'github'
  var pending = {};        // new photos not yet published: path -> {blob, url}
  var shown = {};          // object URLs for photos published this session
  var undoStack = [];
  var lastEdit = null;
  var view = { section: 'galleries', group: 0, photo: -1 };

  var $ = function (s, r) { return (r || document).querySelector(s); };
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (c) { if (c != null) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return el;
  }
  function slugify(s) { return String(s).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); }

  // ---------- sections ----------
  var SECTIONS = {
    galleries: { title: 'Portfolio', noun: 'gallery', list: function () { return C.galleries; }, name: function (g) { return g.name; },
      folder: 'portfolio', fields: [['name', 'Tab name'], ['blurb', 'Line under the heading', true]],
      make: function () { return { id: '', name: 'New gallery', blurb: '', photos: [] }; },
      link: function (g) { return '../portfolio.html#' + (g.id || slugify(g.name)); },
      help: 'The People, Places and Things tabs on the Portfolio page. Photos show in this order, left to right.' },
    commissions: { title: 'Commissions', noun: 'shoot', list: function () { return C.commissions; }, name: function (g) { return g.title; },
      folder: 'commissions', fields: [['title', 'Shoot name'], ['line', 'One line about the shoot', true]],
      make: function () { return { slug: '', title: 'New shoot', line: '', cover: '', photos: [] }; },
      link: function (g) { return '../portfolio.html#shoot-' + (g.slug || slugify(g.title)); },
      help: 'Client shoots, shown first on the Portfolio page. The order here is the order of the shoot cards. Pick a cover with "Use as cover".' },
    sets: { title: 'Print sets', noun: 'set', list: function () { return C.sets; }, name: function (g) { return g.name; },
      folder: 'portfolio', fields: [['name', 'Set name'], ['place', 'Where it was shot (leave empty for none)'], ['blurb', 'Description', true]],
      make: function () { return { name: 'New set', place: '', blurb: '', photos: [] }; },
      link: function () { return '../prints.html#sets'; },
      help: 'Sets of three (or four) prints sold together. Four-photo sets show as a 2 by 2 block.' },
    prints: { title: 'Single prints', single: true, folder: 'prints',
      list: function () { return [{ name: 'Single prints', photos: C.prints }]; }, name: function (g) { return g.name; },
      link: function () { return '../prints.html#singles'; },
      help: 'Photos for sale one at a time on the Prints page, in this order.' },
    text: { title: 'Page text' }
  };
  function sec() { return SECTIONS[view.section]; }
  function groups() { return sec().list(); }
  function group() { return groups()[view.group]; }
  function photos() { var g = group(); return g ? g.photos : []; }

  // ---------- state changes ----------
  function snapshot() { undoStack.push(JSON.stringify({ C: C, pending: Object.keys(pending) })); if (undoStack.length > 200) undoStack.shift(); }
  function change(fn) { snapshot(); lastEdit = null; fn(); render(); }
  function typed(key, fn) { if (lastEdit !== key) { snapshot(); lastEdit = key; } fn(); refreshStatus(); }
  function undo() {
    var s = undoStack.pop();
    if (!s) return;
    s = JSON.parse(s);
    C = s.C;
    Object.keys(pending).forEach(function (p) { if (s.pending.indexOf(p) < 0) delete pending[p]; });
    lastEdit = null;
    var n = photos().length;
    if (view.photo >= n) view.photo = n - 1;
    if (view.section !== 'text' && view.group >= groups().length) view.group = 0;
    render();
  }
  function dirty() { return JSON.stringify(C) !== original || Object.keys(pending).length > 0; }

  function refreshStatus() {
    var d = dirty();
    var st = $('#status');
    st.textContent = d ? 'Unpublished changes' : (mode === 'local' ? 'Saved' : 'Up to date');
    st.className = 'status' + (d ? ' dirty' : '');
    $('#publish').disabled = !d;
    $('#undo').disabled = !undoStack.length;
  }

  function toast(msg, err, ms) {
    var t = $('#toast');
    t.innerHTML = '';
    t.appendChild(typeof msg === 'string' ? document.createTextNode(msg) : msg);
    t.className = 'toast show' + (err ? ' err' : '');
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { t.className = 'toast'; }, ms || (err ? 8000 : 3500));
  }

  function imgSrc(path) {
    if (pending[path]) return pending[path].url;
    if (shown[path]) return shown[path];
    return '../images/' + path;
  }
  function imgEl(path, cls) {
    return h('img', { src: imgSrc(path), alt: '', loading: 'lazy', 'class': cls, onerror: function () {
      // Just published: the live site may not have the file yet, GitHub does.
      if (mode === 'github' && this.src.indexOf(RAW) !== 0) this.src = RAW + path;
    } });
  }

  // ---------- rendering ----------
  function render() {
    document.querySelectorAll('.sections button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-section') === view.section); });
    if (view.section === 'text') { renderText(); } else { renderGroups(); renderMain(); renderDetail(); }
    refreshStatus();
  }

  function renderGroups() {
    var box = $('#groups');
    box.innerHTML = '';
    var s = sec();
    if (s.single) { box.appendChild(h('p', { 'class': 'hint', text: s.help })); return; }
    box.appendChild(h('h3', { text: s.title }));
    var ul = h('ul', { 'class': 'group-list' });
    groups().forEach(function (g, i) {
      var li = h('li', { 'class': i === view.group ? 'on' : '', draggable: 'true',
        onclick: function () { view.group = i; view.photo = -1; render(); } },
        [h('span', { text: s.name(g) || '(no name)' }), h('span', { 'class': 'n', text: String(g.photos.length) })]);
      li.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/x-group', String(i)); });
      li.addEventListener('dragover', function (e) { e.preventDefault(); li.classList.add('drag-over'); });
      li.addEventListener('dragleave', function () { li.classList.remove('drag-over'); });
      li.addEventListener('drop', function (e) {
        e.preventDefault(); li.classList.remove('drag-over');
        var gi = e.dataTransfer.getData('text/x-group'), pi = e.dataTransfer.getData('text/x-photo');
        if (gi !== '') moveGroup(+gi, i);
        else if (pi !== '' && i !== view.group) sendPhoto(+pi, view.section, i, true);
      });
      ul.appendChild(li);
    });
    box.appendChild(ul);
    box.appendChild(h('button', { text: '+ New ' + s.noun, onclick: function () {
      change(function () { groups().unshift(s.make()); view.group = 0; view.photo = -1; });
    } }));
    box.appendChild(h('p', { 'class': 'hint', text: 'Drag to reorder. Drop a photo on a name to move it there.' }));
  }

  function moveGroup(from, to) {
    if (from === to) return;
    change(function () {
      var list = groups(), g = list.splice(from, 1)[0];
      list.splice(to, 0, g);
      view.group = to;
    });
  }

  function renderMain() {
    var main = $('#main'), s = sec(), g = group();
    main.innerHTML = '';
    if (!g) { main.appendChild(h('p', { 'class': 'empty', text: 'Nothing here yet.' })); return; }
    if (!s.single) {
      var head = h('div', { 'class': 'text-page' });
      s.fields.forEach(function (f) {
        var key = view.section + view.group + f[0];
        var input = h(f[2] ? 'textarea' : 'input', { type: f[2] ? null : 'text', value: g[f[0]] || '', rows: f[2] ? 2 : null,
          oninput: function () { var v = this.value; typed(key, function () { g[f[0]] = v; }); var li = document.querySelectorAll('.group-list li')[view.group]; if (li) li.firstChild.textContent = s.name(g); } });
        head.appendChild(h('label', null, [f[1], input]));
      });
      main.appendChild(head);
    } else {
      main.appendChild(h('h2', { text: s.title }));
    }
    var n = g.photos.length;
    var bar = h('div', { 'class': 'toolbar' }, [
      h('button', { 'class': 'primary', text: '+ Add new photos', onclick: function () { $('#file-input').click(); } }),
      h('button', { text: '+ Add a photo from the site', onclick: openPicker }),
      h('span', { 'class': 'grow' }),
      h('span', { 'class': 'hint', text: n + ' photo' + (n === 1 ? '' : 's') }),
      h('a', { href: s.link(g), target: '_blank', rel: 'noopener', text: 'View on site' })
    ]);
    if (!s.single) {
      bar.appendChild(h('button', { 'class': 'danger', text: 'Delete ' + s.noun, onclick: function () {
        if (!confirm('Delete the ' + s.noun + ' "' + s.name(g) + '"? Its photos stay on the site wherever else they are used.')) return;
        change(function () { groups().splice(view.group, 1); view.group = 0; view.photo = -1; });
      } }));
    }
    main.appendChild(bar);
    main.appendChild(h('p', { 'class': 'hint', text: s.help + ' Drag photos to reorder, or select one and use the buttons on the right.' }));

    if (!n) { main.appendChild(h('div', { 'class': 'empty', text: 'No photos yet. Add new photos or drop image files here.' })); return; }
    var grid = h('div', { 'class': 'grid' });
    g.photos.forEach(function (p, i) {
      var card = h('div', { 'class': 'card' + (i === view.photo ? ' sel' : '') + (p.title ? '' : ' missing'), draggable: 'true', 'data-i': i,
        onclick: function () { view.photo = i; renderMain(); renderDetail(); if (window.innerWidth <= 900) $('#detail').scrollIntoView({ behavior: 'smooth' }); } }, [
        imgEl(p.src),
        h('span', { 'class': 'num', text: String(i + 1) }),
        view.section === 'commissions' && g.cover === p.src ? h('span', { 'class': 'badge', text: 'Cover' }) : null,
        pending[p.src] ? h('span', { 'class': 'badge', text: 'New' }) : null,
        h('div', { 'class': 't', text: p.title || 'Needs a title' })
      ]);
      card.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/x-photo', String(i)); e.dataTransfer.effectAllowed = 'move'; card.classList.add('dragging'); });
      card.addEventListener('dragend', function () { card.classList.remove('dragging'); });
      card.addEventListener('dragover', function (e) {
        if (e.dataTransfer.types.indexOf('text/x-photo') < 0) return;
        e.preventDefault();
        var r = card.getBoundingClientRect(), after = e.clientX > r.left + r.width / 2;
        card.classList.toggle('drop-after', after); card.classList.toggle('drop-before', !after);
      });
      card.addEventListener('dragleave', function () { card.classList.remove('drop-after', 'drop-before'); });
      card.addEventListener('drop', function (e) {
        var from = e.dataTransfer.getData('text/x-photo');
        if (from === '') return;
        e.preventDefault(); e.stopPropagation();
        var after = card.classList.contains('drop-after');
        card.classList.remove('drop-after', 'drop-before');
        movePhoto(+from, i + (after ? 1 : 0));
      });
      grid.appendChild(card);
    });
    main.appendChild(grid);
  }

  // Move a photo within the current list; `to` is the slot before which it lands.
  function movePhoto(from, to) {
    if (to > from) to--;
    if (to === from) return;
    change(function () {
      var list = photos(), p = list.splice(from, 1)[0];
      list.splice(to, 0, p);
      view.photo = to;
    });
  }

  function destinations() {
    var out = [];
    C.galleries.forEach(function (g, i) { out.push(['galleries', i, 'Portfolio: ' + g.name]); });
    C.commissions.forEach(function (g, i) { out.push(['commissions', i, 'Shoot: ' + g.title]); });
    out.push(['prints', 0, 'Single prints']);
    C.sets.forEach(function (g, i) { out.push(['sets', i, 'Print set: ' + g.name]); });
    return out.filter(function (d) { return !(d[0] === view.section && d[1] === view.group); });
  }

  function copyFor(section, p) {
    var q = { src: p.src, alt: p.alt || '', title: p.title };
    if (section === 'prints') q.place = p.place || '';
    return q;
  }

  // Copy (or move) photo i of the current list to another list.
  function sendPhoto(i, section, gi, move) {
    var p = photos()[i], target = SECTIONS[section].list()[gi];
    if (target.photos.some(function (q) { return q.src === p.src; })) { toast('That photo is already in ' + SECTIONS[section].name(target) + '.', true); return; }
    change(function () {
      target.photos.push(copyFor(section, p));
      if (move) { removeAt(i); }
    });
    toast((move ? 'Moved to ' : 'Copied to ') + SECTIONS[section].name(target) + ' (at the end).');
  }

  function removeAt(i) {
    var g = group(), p = g.photos.splice(i, 1)[0];
    if (g.cover === p.src) g.cover = g.photos.length ? g.photos[0].src : '';
    if (pending[p.src] && !used(p.src)) delete pending[p.src];
    view.photo = Math.min(i, g.photos.length - 1);
  }

  function allPhotos() {
    var seen = {}, out = [];
    function add(p) { if (!seen[p.src]) { seen[p.src] = 1; out.push(p); } }
    C.galleries.forEach(function (g) { g.photos.forEach(add); });
    C.commissions.forEach(function (g) { g.photos.forEach(add); });
    C.prints.forEach(add);
    C.sets.forEach(function (g) { g.photos.forEach(add); });
    return out;
  }
  function used(src) { return allPhotos().some(function (p) { return p.src === src; }); }
  function usedIn(src) {
    var out = [];
    C.galleries.forEach(function (g) { if (g.photos.some(function (p) { return p.src === src; })) out.push('Portfolio: ' + g.name); });
    C.commissions.forEach(function (g) { if (g.photos.some(function (p) { return p.src === src; })) out.push('Shoot: ' + g.title); });
    if (C.prints.some(function (p) { return p.src === src; })) out.push('Single prints');
    C.sets.forEach(function (g) { if (g.photos.some(function (p) { return p.src === src; })) out.push('Print set: ' + g.name); });
    return out;
  }

  function renderDetail() {
    var box = $('#detail'), g = group(), p = g && g.photos[view.photo];
    box.innerHTML = '';
    if (!p) {
      box.appendChild(h('p', { 'class': 'hint', text: 'Select a photo to change its title or description, move it, or copy it to another gallery, shoot, set or the single prints.' }));
      return;
    }
    var i = view.photo, n = g.photos.length;
    box.appendChild(imgEl(p.src, 'big'));
    var key = view.section + view.group + ':' + p.src;
    function field(name, label, area, hint) {
      var input = h(area ? 'textarea' : 'input', { type: area ? null : 'text', value: p[name] || '', rows: area ? 3 : null,
        oninput: function () {
          var v = this.value; typed(key + name, function () { p[name] = v; });
          if (name === 'title') { var c = document.querySelector('.card[data-i="' + i + '"]'); if (c) { c.querySelector('.t').textContent = this.value || 'Needs a title'; c.classList.toggle('missing', !this.value); } }
        } });
      box.appendChild(h('label', null, [label, input, hint ? h('span', { 'class': 'hint', text: hint }) : null]));
      return input;
    }
    var t = field('title', 'Title');
    field('alt', 'Description', true, 'What the photo shows, for people using screen readers and for search engines.');
    if (view.section === 'prints') field('place', 'Where it was shot');
    if (!p.title) setTimeout(function () { t.focus(); }, 0);

    box.appendChild(h('h3', { text: 'Position' }));
    box.appendChild(h('div', { 'class': 'move' }, [
      h('button', { text: '⇤ First', disabled: i === 0, onclick: function () { movePhoto(i, 0); } }),
      h('button', { text: 'Last ⇥', disabled: i === n - 1, onclick: function () { movePhoto(i, n); } }),
      h('button', { text: '← Earlier', disabled: i === 0, onclick: function () { movePhoto(i, i - 1); } }),
      h('button', { text: 'Later →', disabled: i === n - 1, onclick: function () { movePhoto(i, i + 2); } })
    ]));
    if (view.section === 'commissions') {
      box.appendChild(h('button', { text: g.cover === p.src ? 'This is the cover' : 'Use as cover', disabled: g.cover === p.src,
        onclick: function () { change(function () { g.cover = p.src; }); } }));
    }

    box.appendChild(h('h3', { text: 'Copy or move' }));
    var sel = h('select', null, destinations().map(function (d, k) { return h('option', { value: k, text: d[2] }); }));
    box.appendChild(sel);
    box.appendChild(h('div', { 'class': 'row', style: 'margin-top:6px' }, [
      h('button', { text: 'Copy there', onclick: function () { var d = destinations()[sel.value]; sendPhoto(i, d[0], d[1], false); } }),
      h('button', { text: 'Move there', onclick: function () { var d = destinations()[sel.value]; sendPhoto(i, d[0], d[1], true); } })
    ]));

    box.appendChild(h('h3', { text: 'Remove' }));
    box.appendChild(h('button', { 'class': 'danger', text: 'Remove from ' + sec().name(g), onclick: function () { change(function () { removeAt(i); }); } }));
    var here = { galleries: 'Portfolio: ', commissions: 'Shoot: ', sets: 'Print set: ', prints: '' }[view.section] + sec().name(g);
    var where = usedIn(p.src).filter(function (w) { return w !== here; });
    box.appendChild(h('p', { 'class': 'hint', text: 'Also used in: ' + (where.join(', ') || 'nowhere else') + '.' }));
    box.appendChild(h('p', { 'class': 'path', text: 'images/' + p.src + (pending[p.src] ? ' (new, not yet published)' : '') }));
  }

  // ---------- page text ----------
  function renderText() {
    $('#groups').innerHTML = '';
    $('#groups').appendChild(h('p', { 'class': 'hint', text: 'Words on the Home and About pages, and the two big photos.' }));
    $('#detail').innerHTML = '';
    var main = $('#main');
    main.innerHTML = '';
    var box = h('div', { 'class': 'text-page' });
    function area(label, get, set, key, single) {
      var el = h(single ? 'input' : 'textarea', { type: single ? 'text' : null, value: get(), oninput: function () { var v = this.value; typed(key, function () { set(v); }); } });
      box.appendChild(h('label', null, [label, el]));
    }
    box.appendChild(h('h2', { text: 'Home page' }));
    area('Line under the name on the big photo', function () { return C.text.hero_line; }, function (v) { C.text.hero_line = v; }, 'hero', true);
    area('Welcome paragraph', function () { return C.text.home_intro; }, function (v) { C.text.home_intro = v; }, 'intro');
    box.appendChild(fixedPhoto('hero.jpg'));
    box.appendChild(h('h2', { text: 'About page', style: 'margin-top:28px' }));
    C.text.about.forEach(function (_, k) {
      area('Paragraph ' + (k + 1), function () { return C.text.about[k]; }, function (v) { C.text.about[k] = v; }, 'about' + k);
    });
    box.appendChild(h('div', { 'class': 'row' }, [
      h('button', { text: '+ Add a paragraph', onclick: function () { change(function () { C.text.about.push(''); }); } }),
      C.text.about.length > 1 ? h('button', { 'class': 'danger', text: 'Remove the last paragraph', onclick: function () { change(function () { C.text.about.pop(); }); } }) : null
    ]));
    box.appendChild(fixedPhoto('portrait.jpg'));
    main.appendChild(box);
  }

  function fixedPhoto(path) {
    var f = FIXED[path];
    var input = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: function () {
      var file = this.files[0];
      if (!file) return;
      resize(file, f.max).then(function (blob) {
        change(function () { if (pending[path]) URL.revokeObjectURL(pending[path].url); pending[path] = { blob: blob, url: URL.createObjectURL(blob) }; });
      }).catch(function (e) { toast(e.message, true); });
    } });
    return h('div', { style: 'margin:8px 0 12px' }, [
      h('label', { style: 'margin:0', text: f.label + (pending[path] ? ' (new, not yet published)' : '') }),
      imgEl(path, 'thumb'),
      h('button', { text: 'Replace photo', onclick: function () { input.click(); } }),
      input
    ]);
  }

  // ---------- adding photos ----------
  function resize(file, max) {
    function load() {
      if (window.createImageBitmap) {
        return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(loadImg);
      }
      return loadImg();
    }
    function loadImg() {
      return new Promise(function (res, rej) {
        var im = new Image();
        im.onload = function () { res(im); };
        im.onerror = function () { rej(new Error('Could not read ' + file.name + '. Try exporting it as a JPEG.')); };
        im.src = URL.createObjectURL(file);
      });
    }
    return load().then(function (src) {
      var w = src.naturalWidth || src.width, ht = src.naturalHeight || src.height;
      var k = Math.min(1, max / Math.max(w, ht));
      var tw = Math.round(w * k), th = Math.round(ht * k);
      // Halve in steps for a sharper result from very large originals.
      var cur = src, cw = w, ch = ht;
      while (cw / 2 > tw) {
        cw = Math.round(cw / 2); ch = Math.round(ch / 2);
        var step = document.createElement('canvas'); step.width = cw; step.height = ch;
        var sx = step.getContext('2d'); sx.imageSmoothingQuality = 'high'; sx.drawImage(cur, 0, 0, cw, ch);
        cur = step;
      }
      var c = document.createElement('canvas'); c.width = tw; c.height = th;
      var x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(cur, 0, 0, tw, th);
      return new Promise(function (res) { c.toBlob(res, 'image/jpeg', 0.86); });
    });
  }

  function newPath(file) {
    var s = sec(), base = slugify(file.name.replace(/\.[^.]+$/, '')) || 'photo';
    if (view.section === 'commissions') {
      var g = group(), shoot = g.slug || slugify(g.title) || 'shoot';
      base = shoot + '-' + base;
    }
    var taken = {};
    allPhotos().forEach(function (p) { taken[p.src] = 1; });
    Object.keys(pending).forEach(function (p) { taken[p] = 1; });
    var path = s.folder + '/' + base + '.jpg', k = 2;
    while (taken[path]) path = s.folder + '/' + base + '-' + (k++) + '.jpg';
    return path;
  }

  function addFiles(files) {
    files = Array.prototype.filter.call(files, function (f) { return /^image\//.test(f.type) || /\.(jpe?g|png|heic|webp|tiff?)$/i.test(f.name); });
    if (!files.length || view.section === 'text' || !group()) return;
    toast('Preparing ' + files.length + ' photo' + (files.length > 1 ? 's' : '') + '…', false, 60000);
    var g = group(), section = view.section, done = [];
    files.reduce(function (chain, file) {
      return chain.then(function () {
        return resize(file, MAX_EDGE).then(function (blob) { done.push({ path: newPath(file), blob: blob }); });
      });
    }, Promise.resolve()).then(function () {
      change(function () {
        done.forEach(function (d) {
          pending[d.path] = { blob: d.blob, url: URL.createObjectURL(d.blob) };
          g.photos.push(copyFor(section, { src: d.path, alt: '', title: '' }));
          if (section === 'commissions' && !g.cover) g.cover = d.path;
        });
        view.photo = g.photos.length - done.length;
      });
      toast('Added ' + done.length + ' photo' + (done.length > 1 ? 's' : '') + ' at the end. Give each one a title.');
    }).catch(function (e) { toast(e.message, true); });
  }

  function openPicker() {
    var dlg = $('#picker'), grid = $('#picker-grid'), search = $('#picker-search');
    function draw() {
      var q = search.value.toLowerCase(), here = {};
      photos().forEach(function (p) { here[p.src] = 1; });
      grid.innerHTML = '';
      allPhotos().filter(function (p) { return !q || (p.title + ' ' + p.alt).toLowerCase().indexOf(q) > -1; }).forEach(function (p) {
        grid.appendChild(h('button', { type: 'button', 'class': here[p.src] ? 'added' : '', title: here[p.src] ? 'Already here' : 'Add',
          onclick: function () {
            if (here[p.src]) return;
            change(function () { photos().push(copyFor(view.section, p)); view.photo = photos().length - 1; });
            draw();
          } }, [imgEl(p.src), p.title]));
      });
    }
    search.value = '';
    search.oninput = draw;
    draw();
    dlg.showModal();
  }

  // ---------- loading and publishing ----------
  function token() { return localStorage.getItem(TOKEN_KEY) || ''; }
  function gh(path, opts) {
    opts = opts || {};
    var headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token()) headers.Authorization = 'Bearer ' + token();
    if (opts.body) headers['Content-Type'] = 'application/json';
    return fetch(API + path, { method: opts.method || 'GET', headers: headers, cache: 'no-store',
      body: opts.body ? JSON.stringify(opts.body) : undefined }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) { var e = new Error((j && j.message) || ('GitHub error ' + r.status)); e.status = r.status; throw e; }
        return j;
      });
    });
  }
  function b64ToText(b64) {
    var bin = atob(b64.replace(/\s/g, '')), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }
  function blobToB64(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(String(r.result).split(',')[1]); };
      r.onerror = rej;
      r.readAsDataURL(blob);
    });
  }
  function serialize() { return JSON.stringify(C, null, 1) + '\n'; }

  function load() {
    return fetch('../api/status', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
      .then(function (st) {
        mode = st && st.mode === 'local' ? 'local' : 'github';
        $('#mode').textContent = mode === 'local' ? '· on this computer' : '· publishes to the live site';
        if (mode === 'local') return fetch('../content/site.json', { cache: 'no-store' }).then(function (r) { return r.json(); });
        return gh('/contents/content/site.json?ref=' + REPO.branch).then(function (j) { jsonSha = j.sha; return JSON.parse(b64ToText(j.content)); })
          .catch(function () { return fetch('../content/site.json', { cache: 'no-store' }).then(function (r) { return r.json(); }); });
      }).then(function (data) {
        C = data;
        original = JSON.stringify(C);
        render();
        if (mode === 'github' && !token()) showTokenBanner();
        if (location.hash === '#settings') openSettings();
      }).catch(function (e) {
        $('#main').innerHTML = '';
        $('#main').appendChild(h('p', { 'class': 'empty', text: 'Could not load the site content: ' + e.message }));
      });
  }

  function validate() {
    var errs = [];
    function where(sKey, gi, pi) { return function () { view.section = sKey; view.group = gi; view.photo = pi; render(); }; }
    var ids = { commissions: 1 };
    C.galleries.forEach(function (g, gi) {
      if (!g.name.trim()) errs.push(['A gallery has no name.', where('galleries', gi, -1)]);
      g.id = g.id || slugify(g.name);
      if (ids[g.id]) errs.push(['Two galleries have the same name: ' + g.name, where('galleries', gi, -1)]);
      ids[g.id] = 1;
    });
    var slugs = {};
    C.commissions.forEach(function (g, gi) {
      if (!g.title.trim()) errs.push(['A shoot has no name.', where('commissions', gi, -1)]);
      if (!g.photos.length) errs.push(['The shoot "' + g.title + '" has no photos.', where('commissions', gi, -1)]);
      g.slug = g.slug || slugify(g.title);
      if (slugs[g.slug]) errs.push(['Two shoots have the same name: ' + g.title, where('commissions', gi, -1)]);
      slugs[g.slug] = 1;
      if (!g.photos.some(function (p) { return p.src === g.cover; }) && g.photos.length) g.cover = g.photos[0].src;
    });
    C.sets.forEach(function (g, gi) {
      if (!g.name.trim()) errs.push(['A print set has no name.', where('sets', gi, -1)]);
      if (!g.photos.length) errs.push(['The print set "' + g.name + '" has no photos.', where('sets', gi, -1)]);
    });
    [['galleries', C.galleries], ['commissions', C.commissions], ['sets', C.sets], ['prints', [{ photos: C.prints }]]].forEach(function (s) {
      s[1].forEach(function (g, gi) {
        g.photos.forEach(function (p, pi) {
          p.title = p.title.trim();
          if (!p.title) errs.push(['A photo needs a title.', where(s[0], gi, pi)]);
        });
      });
    });
    return errs;
  }

  function summary() {
    var was = JSON.parse(original), parts = [];
    function cmp(a, b) { return JSON.stringify(a) !== JSON.stringify(b); }
    C.galleries.forEach(function (g) { var o = was.galleries.filter(function (x) { return x.id === g.id; })[0]; if (!o || cmp(o, g)) parts.push(g.name); });
    if (cmp(was.galleries.map(function (g) { return g.id; }), C.galleries.map(function (g) { return g.id; }))) parts.push('gallery order');
    if (cmp(was.commissions, C.commissions)) parts.push('Commissions');
    if (cmp(was.prints, C.prints)) parts.push('Single prints');
    if (cmp(was.sets, C.sets)) parts.push('Print sets');
    if (cmp(was.text, C.text) || pending['hero.jpg'] || pending['portrait.jpg']) parts.push('page text and photos');
    var n = Object.keys(pending).length;
    return 'Site editor: update ' + (parts.join(', ') || 'site') + (n ? ' (' + n + ' new photo' + (n > 1 ? 's' : '') + ')' : '');
  }

  function publish() {
    var errs = validate();
    if (errs.length) { errs[0][1](); toast(errs[0][0] + (errs.length > 1 ? ' (and ' + (errs.length - 1) + ' more)' : ''), true); return; }
    if (mode === 'github' && !token()) { openSettings(); return; }
    var btn = $('#publish');
    btn.disabled = true; btn.textContent = 'Publishing…';
    var paths = Object.keys(pending), message = summary();
    var job = mode === 'local' ? publishLocal(paths) : publishGitHub(paths, message, 0);
    job.then(function () {
      paths.forEach(function (p) { shown[p] = pending[p].url; delete pending[p]; });
      original = JSON.stringify(C);
      undoStack = [];
      render();
      var msg = h('span', null, mode === 'local'
        ? ['Saved and rebuilt. ', h('a', { href: '../portfolio.html', target: '_blank', text: 'Open the site' })]
        : ['Published. The live site updates in a minute or two. ', h('a', { href: '../', target: '_blank', text: 'Open the site' })]);
      toast(msg, false, 9000);
    }).catch(function (e) {
      toast('Could not publish: ' + e.message, true, 12000);
    }).then(function () { btn.textContent = 'Publish'; refreshStatus(); });
  }

  function publishLocal(paths) {
    return Promise.all(paths.map(function (p) { return blobToB64(pending[p].blob).then(function (d) { return { path: p, data: d }; }); }))
      .then(function (uploads) {
        return fetch('../api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: C, uploads: uploads }) });
      }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); });
  }

  // One commit with site.json and the new photos. The GitHub workflow then
  // rebuilds the pages. Stops if someone else changed site.json meanwhile.
  function publishGitHub(paths, message, attempt) {
    var head, tree = [];
    return gh('/git/ref/heads/' + REPO.branch).then(function (ref) {
      head = ref.object.sha;
      return gh('/contents/content/site.json?ref=' + head);
    }).then(function (cur) {
      if (jsonSha && cur.sha !== jsonSha) throw new Error('the site was changed somewhere else since you opened the editor. Reload the page to get the latest, then make your changes again.');
      return gh('/git/commits/' + head);
    }).then(function (commit) {
      var base = commit.tree.sha;
      return paths.reduce(function (chain, p) {
        return chain.then(function () { return blobToB64(pending[p].blob); }).then(function (d) {
          return gh('/git/blobs', { method: 'POST', body: { content: d, encoding: 'base64' } });
        }).then(function (b) { tree.push({ path: 'images/' + p, mode: '100644', type: 'blob', sha: b.sha }); });
      }, Promise.resolve()).then(function () {
        return gh('/git/blobs', { method: 'POST', body: { content: serialize(), encoding: 'utf-8' } });
      }).then(function (b) {
        tree.push({ path: 'content/site.json', mode: '100644', type: 'blob', sha: b.sha });
        tree.newJsonSha = b.sha;
        return gh('/git/trees', { method: 'POST', body: { base_tree: base, tree: tree.slice() } });
      });
    }).then(function (t) {
      return gh('/git/commits', { method: 'POST', body: { message: message, tree: t.sha, parents: [head] } });
    }).then(function (c) {
      return gh('/git/refs/heads/' + REPO.branch, { method: 'PATCH', body: { sha: c.sha, force: false } });
    }).then(function () {
      jsonSha = tree.newJsonSha;
    }).catch(function (e) {
      // The site's own rebuild may have landed a moment ago; try once more.
      if (e.status === 422 && attempt < 2) return publishGitHub(paths, message, attempt + 1);
      if (e.status === 401) throw new Error('GitHub did not accept the token. Check it in Settings.');
      if (e.status === 403 || e.status === 404) throw new Error('the token cannot change this repository. In Settings, make sure it has Contents: Read and write for people-places-things-.');
      throw e;
    });
  }

  // ---------- settings ----------
  function checkToken() {
    var out = $('#token-check');
    if (!token()) { out.textContent = 'No token saved.'; return; }
    out.textContent = 'Checking…';
    gh('').then(function (r) {
      out.textContent = r.permissions && r.permissions.push ? 'The token works and can publish.' : 'The token works but cannot change the repository. Give it Contents: Read and write.';
    }).catch(function (e) { out.textContent = 'That token did not work: ' + e.message; });
  }

  // ---------- wiring ----------
  document.querySelectorAll('.sections button').forEach(function (b) {
    b.addEventListener('click', function () { view = { section: b.getAttribute('data-section'), group: 0, photo: -1 }; lastEdit = null; render(); });
  });
  $('#undo').addEventListener('click', undo);
  $('#publish').addEventListener('click', publish);
  function openSettings() { $('#token').value = token(); checkToken(); if (!$('#settings').open) $('#settings').showModal(); }
  // Before a token is saved, a bar at the top points to Settings (easy to find on a phone).
  function showTokenBanner() {
    if ($('#token-banner')) return;
    var bar = h('div', { id: 'token-banner', 'class': 'banner' }, [
      h('span', { text: 'To publish changes, add your GitHub token first.' }),
      h('button', { 'class': 'primary', text: 'Add token', onclick: openSettings })
    ]);
    document.body.insertBefore(bar, $('.layout'));
  }
  $('#settings-btn').addEventListener('click', openSettings);
  $('#token-save').addEventListener('click', function () { var v = $('#token').value.trim(); if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); var bn = $('#token-banner'); if (v && bn) bn.remove(); checkToken(); });
  $('#token-forget').addEventListener('click', function () { localStorage.removeItem(TOKEN_KEY); $('#token').value = ''; checkToken(); });
  $('#file-input').addEventListener('change', function () { addFiles(this.files); this.value = ''; });
  var main = $('#main');
  main.addEventListener('dragover', function (e) { if (e.dataTransfer.types.indexOf('Files') > -1) { e.preventDefault(); main.classList.add('drop-files'); } });
  main.addEventListener('dragleave', function (e) { if (e.target === main) main.classList.remove('drop-files'); });
  main.addEventListener('drop', function (e) { main.classList.remove('drop-files'); if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
  document.addEventListener('keydown', function (e) {
    var inField = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey && !inField) { e.preventDefault(); undo(); }
  });
  window.addEventListener('beforeunload', function (e) { if (C && dirty()) { e.preventDefault(); e.returnValue = ''; } });

  window.__editor = { get content() { return C; }, get mode() { return mode; } }; // for tests
  load();
})();
