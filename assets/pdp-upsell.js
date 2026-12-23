/* Upsell tiles (snippets/product-upsell-tiles.liquid): prices, pickers and
   the add-to-cart hand-off. One instance per product form. */
(function () {
  if (window.__pdpUpsellInit) return;
  window.__pdpUpsellInit = true;

  var states = [];

  function roundHalfEven(x) {
    var f = Math.floor(x), d = x - f;
    /* exactly half a cent: Shopify rounds the discount down (measured: 50% of 19,95 = 9,97 off) */
    if (Math.abs(d - 0.5) < 1e-9) return f;
    return Math.round(x);
  }
  function money(cents, symbol) {
    var v = (Math.round(cents) / 100).toFixed(2).replace('.', ',');
    return (symbol || '€') + v;
  }

  function init(root) {
    var choices = JSON.parse(root.querySelector('[data-upsell-choices]').textContent);
    var hostVariants = JSON.parse(root.querySelector('[data-host-variants]').textContent);
    var form = document.getElementById(root.getAttribute('data-form'));
    if (!form || !choices.length) return;
    var symbol = root.getAttribute('data-money') || '€';
    /* threshold in euro -> the visitor's currency (Shopify's rate) */
    var fxRate = (window.Shopify && Shopify.currency && parseFloat(Shopify.currency.rate)) || 1;
    var shipThreshold = (parseFloat(root.getAttribute('data-ship-threshold')) || 0) * fxRate;
    var tiles = Array.prototype.slice.call(root.querySelectorAll('.pdp-upsell__tile'));
    var isSizeName = function (name) { return /size|maat|größe|groesse|grootte|taille/i.test(name); };
    /* Each choice is an offered variant: it fixes every option except the size,
       so only the variants sharing its non-size options stay, and a size is
       asked only when more than one is available. */
    choices.forEach(function (c) {
      c.fixed = c.variants.find(function (v) { return v.id === c.id; }) || c.variants[0];
      c.variants = c.variants.filter(function (v) {
        return c.options.every(function (o, i) { return isSizeName(o.name) || v.options[i] === c.fixed.options[i]; });
      });
      if (!c.variants.length) c.variants = [c.fixed];
      /* Per-size fallback: a size that is sold out here comes from the first
         backup (same colour as that backup's offered variant) that has it in
         stock. Its own id and price go to the cart and the totals; the size row
         names it ("L: Winter Gloves High Performance"). */
      (c.fallbacks || []).forEach(function (f) {
        var fIdx = f.options.findIndex(function (o) { return isSizeName(o.name); });
        var fFixed = f.variants.find(function (v) { return v.id === f.id; }) || f.variants[0];
        if (fIdx < 0 || !fFixed) return;
        c.options.forEach(function (o, i) {
          if (!isSizeName(o.name)) return;
          f.variants.forEach(function (fv) {
            if (!fv.available) return;
            var sameColour = f.options.every(function (fo, k) { return k === fIdx || fv.options[k] === fFixed.options[k]; });
            if (!sameColour) return;
            var size = fv.options[fIdx];
            if (o.values.indexOf(size) === -1) return;
            if (c.variants.some(function (v) { return v.available && v.options[i] === size; })) return;
            var opts = c.fixed.options.slice();
            opts[i] = size;
            c.variants = c.variants.filter(function (v) { return v.options[i] !== size; });
            c.variants.push({ id: fv.id, price: fv.price, available: true, options: opts, fallbackLabel: f.label });
          });
        });
      });
      c.sizeOptions = c.options.filter(function (o, i) {
        if (!isSizeName(o.name)) return false;
        var values = {};
        c.variants.forEach(function (v) { if (v.available) values[v.options[i]] = true; });
        return Object.keys(values).length > 1;
      });
    });
    var askChoice = choices.length > 1;
    /* Own-colours mode: the choices are the main product's own colours. Piece i is
       the next colour after the one chosen for the main product (then round again),
       in the main product's size, without size pickers. */
    var selfMode = root.getAttribute('data-self') === 'true';
    function hostChoiceIndex() {
      var v = hostVariant();
      if (!v || !v.options) return -1;
      return choices.findIndex(function (c) {
        return c.options.every(function (o, i) { return isSizeName(o.name) || c.fixed.options[i] === v.options[i]; });
      });
    }
    function choiceInStock(c) {
      var sizes = defaultSizes(c);
      return c.variants.some(function (v) {
        return v.available && c.sizeOptions.every(function (o) { return v.options[c.options.indexOf(o)] === sizes[o.name]; });
      });
    }
    var state = { root: root, form: form, qty: 0, picks: [], choices: choices };
    states.push(state);

    /* Letter sizes (gloves, base layers, arm covers) as a rough EU shoe-size range, so a glove or
       base layer M gets socks 43-48 and arm covers Medium: XS/S -> 36-42, M/L/XL -> 43-48. */
    var LETTER_RANGES = { xs: [35, 38], s: [38, 41], m: [42, 45], l: [44, 47], xl: [46, 49], xxl: [47, 50] };
    function letterKey(label) {
      var s = String(label || '').trim().toLowerCase().replace(/[\s_]+/g, '-');
      var map = { 'x-small': 'xs', 'extra-small': 'xs', 'small': 's', 'medium': 'm', 'large': 'l',
        'x-large': 'xl', 'extra-large': 'xl', 'xx-large': 'xxl' };
      return LETTER_RANGES[s] ? s : (map[s] || null);
    }
    /* "39-41" -> [39, 41]; "L" -> [44, 47]; "One size" -> null */
    function range(label) {
      var m = String(label || '').match(/(\d+)\s*[-–\/]\s*(\d+)/);
      if (m) return [parseInt(m[1], 10), parseInt(m[2], 10)];
      var n = String(label || '').match(/^\s*(\d+)\s*$/);
      if (n) return [parseInt(n[1], 10), parseInt(n[1], 10)];
      var k = letterKey(label);
      return k ? LETTER_RANGES[k] : null;
    }
    /* the add-on size that overlaps most with the main product's size */
    function matchingSize(choice, option) {
      var idx = choice.options.indexOf(option);
      var hostLabel = currentHostSize();
      var host = range(hostLabel);
      var best = null, bestScore = -1;
      option.values.forEach(function (value) {
        var ok = choice.variants.some(function (v) { return v.available && v.options[idx] === value; });
        if (!ok) return;
        var score = 0;
        if (hostLabel && value === hostLabel) score = 1000;
        else if (host) {
          var r = range(value);
          if (r) score = Math.max(0, Math.min(host[1], r[1]) - Math.max(host[0], r[0]) + 1);
        }
        if (score > bestScore) { bestScore = score; best = value; }
      });
      return best;
    }
    function currentHostSize() {
      var idInput = form.querySelector('[name="id"]');
      var id = idInput ? parseInt(idInput.value, 10) : 0;
      var v = hostVariants.find(function (h) { return h.id === id; });
      if (!v || !v.options) return root.getAttribute('data-host-size') || '';
      var hostOptions = JSON.parse(root.getAttribute('data-host-options') || 'null');
      if (!hostOptions) return root.getAttribute('data-host-size') || '';
      for (var i = 0; i < hostOptions.length; i++) if (isSizeName(hostOptions[i])) return v.options[i];
      return root.getAttribute('data-host-size') || '';
    }

    function hostVariant() {
      var idInput = form.querySelector('[name="id"]');
      var id = idInput ? parseInt(idInput.value, 10) : 0;
      return hostVariants.find(function (h) { return h.id === id; }) || hostVariants[0];
    }
    function hostPrice() {
      var v = hostVariant();
      return v ? v.price : 0;
    }
    /* the main product's own saving (compare-at price minus price), 0 when not on sale */
    function hostSaving() {
      var v = hostVariant();
      return v && v.compare > v.price ? v.compare - v.price : 0;
    }
    /* a pick = { choice: index, sizes: { optionName: value } } */
    function variantFor(pick) {
      var c = choices[pick.choice] || choices[0];
      return c.variants.find(function (v) {
        return v.available && c.sizeOptions.every(function (o) {
          var idx = c.options.indexOf(o);
          return v.options[idx] === pick.sizes[o.name];
        });
      }) || (c.sizeOptions.length ? null : (c.fixed.available ? c.fixed : c.variants.find(function (v) { return v.available; })));
    }
    /* piece i starts on choice i (two pieces = two different products when offered) */
    function defaultPick(i) {
      if (selfMode) {
        var start = hostChoiceIndex() + 1 + (i || 0);
        /* a colour that is sold out in this size is skipped for the next one */
        for (var k = 0; k < choices.length; k++) {
          var si = (start + k) % choices.length;
          if (choiceInStock(choices[si])) return { choice: si, sizes: defaultSizes(choices[si]) };
        }
      }
      var ci = Math.min(i || 0, choices.length - 1);
      if (!choices[ci].variants.some(function (v) { return v.available; })) {
        ci = Math.max(0, choices.findIndex(function (c) { return c.variants.some(function (v) { return v.available; }); }));
      }
      return { choice: ci, sizes: defaultSizes(choices[ci]) };
    }
    function defaultSizes(c) {
      var sizes = {};
      c.sizeOptions.forEach(function (o) {
        sizes[o.name] = matchingSize(c, o) || c.fixed.options[c.options.indexOf(o)];
      });
      return sizes;
    }
    function pieceVariant(i) {
      return variantFor(state.picks[i] || defaultPick(i));
    }

    function renderPieceImages() {
      tiles.forEach(function (tile) {
        tile.querySelectorAll('[data-upsell-piece-img]').forEach(function (img) {
          var i = parseInt(img.getAttribute('data-upsell-piece-img'), 10);
          var pick = state.picks[i] || defaultPick(i);
          var c = choices[pick.choice] || choices[0];
          if (c.image && img.getAttribute('src') !== c.image) img.setAttribute('src', c.image);
        });
      });
    }
    /* the tile shows the first photo of the selected colour (not the photo
       the visitor happens to be looking at) */
    function renderHostImage() {
      var variantFirst = window.sockeloenVariantFirstImage && window.sockeloenVariantFirstImage();
      if (variantFirst) {
        var vsrc = variantFirst.replace(/width=\d+/, 'width=96');
        root.querySelectorAll('[data-upsell-host-img]').forEach(function (img) { if (img.src !== vsrc) img.src = vsrc; });
        return;
      }
      var first = Array.prototype.find.call(document.querySelectorAll('.product-v2 .product__media-item:not(.pdp-clone)'), function (li) {
        return li.style.display !== 'none' && li.querySelector('img');
      });
      var active = first ? first.querySelector('img') : null;
      if (!active) return;
      var src = active.currentSrc || active.src;
      if (!src) return;
      src = src.indexOf('width=') !== -1 ? src.replace(/width=\d+/, 'width=96') : src;
      root.querySelectorAll('[data-upsell-host-img]').forEach(function (img) { if (img.src !== src) img.src = src; });
    }
    function renderPrices() {
      renderHostImage();
      renderPieceImages();
      var host = hostPrice();
      var hostSave = hostSaving();
      tiles.forEach(function (tile) {
        var qty = parseInt(tile.getAttribute('data-qty'), 10);
        var pieces = 0;
        var pct = parseFloat(tile.getAttribute('data-pct')) || 0;
        /* the discount is applied per cart line, rounded to the cent (half to
           even, like Shopify), so the saving is summed per piece the same way */
        var bundleSave = 0;
        for (var i = 0; i < qty; i++) {
          var v = pieceVariant(i);
          var price = v ? v.price : (choices[0].fixed.price || 0);
          pieces += price;
          bundleSave += roundHalfEven(price * pct / 100);
        }
        var total = host + pieces - bundleSave;
        /* Maximum saving on every tile: the main product's own sale saving
           (compare-at price) plus the bundle discount on the add-ons. */
        var saving = hostSave + bundleSave;
        var cmp = tile.querySelector('[data-upsell-compare]');
        if (cmp) cmp.textContent = saving > 0 ? money(total + saving, symbol) : '';
        var sv = tile.querySelector('[data-upsell-saving-text]');
        if (sv) {
          if (!sv.dataset.template) sv.dataset.template = sv.textContent;
          sv.textContent = saving > 0 ? sv.dataset.template.replace('__AMOUNT__', money(saving, symbol)) : '';
        }
        tile.querySelector('[data-upsell-total]').textContent = money(total, symbol);
        /* "Free shipping" when this tile's total reaches the market's threshold */
        var ship = tile.querySelector('[data-upsell-ship]');
        if (ship) ship.hidden = !(shipThreshold > 0 && total >= shipThreshold * 100);
      });
    }

    /* Size pills for a sized add-on (e.g. gloves): shown under the selected tile, one row per piece
       that has sizes. Preselected: the main product's own size when the labels match (glove host ->
       glove add-on), else the size that overlaps the main product's size most, else the shop's default
       size (data-default-size, marked "Most chosen"). One tap changes it; prices follow. */
    var sizeLabelTpl = root.getAttribute('data-size-label') || '__LABEL__ size';
    var mostChosenText = root.getAttribute('data-most-chosen') || '';
    var sizeGuideText = root.getAttribute('data-size-guide') || '';
    var defaultSize = (root.getAttribute('data-default-size') || '').trim();
    var guideIds = [];
    try { guideIds = JSON.parse(root.getAttribute('data-guide-ids') || '[]'); } catch (e) {}
    /* open an add-on's size guide: moved to <body> (a tile's backdrop-filter would otherwise pin the
       fixed overlay to the tile), closed by its X, a click on the backdrop or Escape */
    function openGuide(id) {
      var overlay = document.getElementById(id);
      if (!overlay) return;
      if (overlay.parentElement !== document.body) document.body.appendChild(overlay);
      overlay.style.display = 'flex';
      document.body.classList.add('noscroll');
      if (!overlay.dataset.upsellWired) {
        overlay.dataset.upsellWired = '1';
        overlay.addEventListener('click', function (e) { if (e.target === overlay) { overlay.style.display = 'none'; document.body.classList.remove('noscroll'); } });
        document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && overlay.style.display !== 'none') { overlay.style.display = 'none'; document.body.classList.remove('noscroll'); } });
      }
    }
    function pieceLabel(i) {
      var labels = [];
      try { labels = JSON.parse(root.getAttribute('data-piece-labels') || '[]'); } catch (e) {}
      var c = choices[Math.min(i, choices.length - 1)];
      return labels[i] || (c && c.label) || '';
    }
    function removePickers() {
      root.querySelectorAll('.pdp-upsell__sizes').forEach(function (el) { el.parentNode.removeChild(el); });
    }
    function renderPickers() {
      removePickers();
      if (!state.qty || selfMode) return;
      var tile = tiles.find(function (t) { return parseInt(t.getAttribute('data-qty'), 10) === state.qty; });
      if (!tile) return;
      var rows = [];
      for (var i = 0; i < state.qty; i++) {
        var pick = state.picks[i] || defaultPick(i);
        var c = choices[pick.choice] || choices[0];
        if (!c.sizeOptions.length) continue;
        /* Socks (shoe-size ranges such as 36-42 / 43-48): no picker. The size is predicted
           from the main product's size (matchingSize) and follows it when that changes.
           Letter sizes (gloves, base layers) keep their picker. */
        if (c.sizeOptions.every(function (o) { return o.values.every(function (val) { return /^\s*\d+\s*[-–\/]\s*\d+\s*$|one size/i.test(val); }); })) continue;
        c.sizeOptions.forEach(function (o) {
          var idx = c.options.indexOf(o);
          var hostLabel = currentHostSize();
          var hostMatch = hostLabel && c.variants.some(function (v) { return v.available && v.options[idx] === hostLabel; });
          var current = pick.sizes[o.name];
          /* no host match: the shop's default size wins over the overlap guess when it is in stock */
          if (!hostMatch && defaultSize && !state.picks[i]) {
            var def = o.values.find(function (val) { return val.toLowerCase() === defaultSize.toLowerCase() && c.variants.some(function (v) { return v.available && v.options[idx] === val; }); });
            if (def) { current = def; pick.sizes[o.name] = def; state.picks[i] = pick; }
          }
          var row = document.createElement('div');
          row.className = 'pdp-upsell__sizes';
          row.setAttribute('role', 'radiogroup');
          var head = document.createElement('div');
          head.className = 'pdp-upsell__sizes-head';
          var lab = document.createElement('span');
          lab.className = 'pdp-upsell__sizes-label';
          lab.textContent = sizeLabelTpl.replace('__LABEL__', pieceLabel(i));
          head.appendChild(lab);
          /* the add-on's own size guide (rendered by the tiles snippet per sized add-on, data-guide-ids) */
          var guideId = guideIds[pick.choice] || '';
          if (sizeGuideText && guideId && document.getElementById(guideId)) {
            var guide = document.createElement('a');
            guide.href = '#';
            guide.className = 'pdp-upsell__sizes-guide';
            guide.textContent = sizeGuideText;
            (function (id) {
              guide.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                openGuide(id);
              });
            })(guideId);
            head.appendChild(guide);
          }
          row.appendChild(head);
          var list = document.createElement('div');
          list.className = 'pdp-upsell__pills';
          o.values.forEach(function (val) {
            var inStock = c.variants.some(function (v) { return v.available && v.options[idx] === val; });
            var pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'pdp-upsell__pill' + (val === current ? ' is-selected' : '') + (inStock ? '' : ' is-soldout');
            pill.setAttribute('role', 'radio');
            pill.setAttribute('aria-checked', val === current ? 'true' : 'false');
            pill.disabled = !inStock;
            pill.textContent = val;
            if (mostChosenText && !hostMatch && defaultSize && val.toLowerCase() === defaultSize.toLowerCase() && inStock) {
              var tag = document.createElement('span');
              tag.className = 'pdp-upsell__pill-tag';
              tag.textContent = mostChosenText;
              pill.appendChild(tag);
            }
            (function (value, pieceIndex, optionName, choiceIndex) {
              pill.addEventListener('click', function (e) {
                e.stopPropagation();
                var p = state.picks[pieceIndex] || defaultPick(pieceIndex);
                p.choice = choiceIndex;
                p.sizes[optionName] = value;
                state.picks[pieceIndex] = p;
                renderPickers();
                renderPrices();
              });
            })(val, i, o.name, pick.choice);
            list.appendChild(pill);
          });
          row.appendChild(list);
          /* the chosen size comes from a backup product: say which one */
          var chosen = c.variants.find(function (v) { return v.available && v.options[idx] === current; });
          if (chosen && chosen.fallbackLabel) {
            var note = document.createElement('p');
            note.className = 'pdp-upsell__sizes-note';
            note.textContent = current + ': ' + chosen.fallbackLabel;
            row.appendChild(note);
          }
          rows.push(row);
        });
      }
      /* the rows sit right under the selected tile */
      var anchor = tile;
      rows.forEach(function (r) { anchor.parentNode.insertBefore(r, anchor.nextSibling); anchor = r; });
    }

    tiles.forEach(function (tile) {
      tile.addEventListener('click', function () {
        state.qty = parseInt(tile.getAttribute('data-qty'), 10);
        tiles.forEach(function (t) {
          var on = t === tile;
          t.classList.toggle('is-selected', on);
          t.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        renderPickers();
        renderPrices();
      });
    });

    /* the main product's variant changes: prices follow */
    var idInput = form.querySelector('[name="id"]');
    if (idInput && window.MutationObserver) {
      new MutationObserver(renderPrices).observe(idInput, { attributes: true, attributeFilter: ['value'] });
    }
    form.addEventListener('change', function () {
      /* a new size on the main product: the add-on size follows again */
      state.picks = [];
      if (state.qty) renderPickers();
      renderPrices();
    });
    document.addEventListener('variant:change', renderPrices);
    /* the colour filter shows/hides photos a moment after the form change: follow it */
    var mediaList = document.querySelector('.product-v2 .product__media-list');
    if (mediaList && window.MutationObserver) {
      var hostImgTimer = null;
      new MutationObserver(function () {
        clearTimeout(hostImgTimer);
        hostImgTimer = setTimeout(renderHostImage, 60);
      }).observe(mediaList, { attributes: true, attributeFilter: ['style', 'class'], subtree: true, childList: true });
    }
    /* the tile preselected in the markup (custom.upsell_default_qty) */
    var preselected = tiles.find(function (t) { return t.classList.contains('is-selected'); });
    if (preselected) {
      state.qty = parseInt(preselected.getAttribute('data-qty'), 10) || 0;
      if (state.qty) renderPickers();
    }
    renderPrices();

    state.items = function () {
      var items = [];
      for (var i = 0; i < state.qty; i++) {
        var v = pieceVariant(i);
        if (!v) continue;
        var existing = items.find(function (it) { return it.id === v.id; });
        if (existing) existing.quantity += 1;
        else items.push({ id: v.id, quantity: 1, properties: { _upsell_for: root.getAttribute('data-host-gid') } });
      }
      return items;
    };
  }

  document.querySelectorAll('[data-pdp-upsell]').forEach(init);

  /* Add to Cart: the add-on pieces go in first, then the main product
     through the theme's own handler (which also refreshes the cart drawer).
     The theme binds its handler on the form at construction, so a capture
     listener on the document runs before it and can hold it back. */
  document.addEventListener('submit', function (evt) {
    var form = evt.target;
    var state = states.find(function (s) { return s.form === form; });
    var items = state && state.qty ? state.items() : [];
    if (!items.length) return;
    var productForm = form.closest('product-form');
    if (!productForm || typeof productForm.onSubmitHandler !== 'function') return;
    var button = productForm.querySelector('[type="submit"]');
    if (button && button.getAttribute('aria-disabled') === 'true') { evt.preventDefault(); evt.stopImmediatePropagation(); return; }
    evt.preventDefault();
    evt.stopImmediatePropagation();
    if (button) button.classList.add('loading');
    fetch('/cart/add.js', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ items: items }),
    })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (res.status) throw new Error(res.description || 'add-on failed');
        productForm.onSubmitHandler(evt);
      })
      .catch(function (err) {
        if (button) button.classList.remove('loading');
        if (productForm.handleErrorMessage) productForm.handleErrorMessage(err.message);
      });
  }, true);
})();
