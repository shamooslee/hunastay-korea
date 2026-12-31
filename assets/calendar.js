/* HunaStay availability calendar. Reads /api/calendar.json (built from Notion).
   Markup: <div class="hs-cal-mount" data-home="slug" data-inquiry-home="Yeongdo Oceanview"></div> */
(function () {
  'use strict';
  var MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
  var WD = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  var DAY = 86400000;

  function iso(d) { return d.toISOString().slice(0, 10); }
  function parse(s) { var p = String(s).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); }
  function add(d, n) { return new Date(d.getTime() + n * DAY); }
  function nights(a, b) { return Math.round((b - a) / DAY); }
  function pretty(d) { return WD[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()].slice(0, 3) + ' ' + d.getUTCFullYear(); }
  function todayKST() { var n = new Date(Date.now() + 9 * 3600000); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate())); }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, attrs[k]); }
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function Calendar(mount, data) {
    var home = data.homes[mount.getAttribute('data-home')] || { blocked: [] };
    this.mount = mount;
    this.inquiryHome = mount.getAttribute('data-inquiry-home') || '';
    this.min = home.minNights || data.defaultMinNights || 7;
    this.blocks = (home.blocked || []).map(function (b) { return [parse(b.from), parse(b.to)]; });
    this.today = todayKST();
    this.end = data.windowEnd ? parse(data.windowEnd) : add(this.today, 365);
    this.view = new Date(Date.UTC(this.today.getUTCFullYear(), this.today.getUTCMonth(), 1));
    this.start = null; this.out = null;
    this.render();
  }
  Calendar.prototype.blockedNight = function (d) {
    for (var i = 0; i < this.blocks.length; i++) if (d >= this.blocks[i][0] && d < this.blocks[i][1]) return true;
    return false;
  };
  // first blocked night on/after d (null if none in window)
  Calendar.prototype.nextBlock = function (d) {
    var best = null;
    for (var i = 0; i < this.blocks.length; i++) {
      var a = this.blocks[i][0], b = this.blocks[i][1];
      if (b > d) { var s = a > d ? a : d; if (!best || s < best) best = s; }
    }
    return best;
  };
  Calendar.prototype.canMoveIn = function (d) {
    // any free night can start a stay; stays shorter than minNights go to an enquiry
    return !(d < this.today || d >= this.end || this.blockedNight(d));
  };
  Calendar.prototype.canMoveOut = function (d) {
    if (!this.start || d <= this.start || d > this.end) return false;
    var nb = this.nextBlock(this.start);
    return !nb || d <= nb;
  };
  Calendar.prototype.pick = function (d) {
    if (this.start && !this.out && this.canMoveOut(d)) { this.out = d; }
    else if (this.canMoveIn(d)) { this.start = d; this.out = null; }
    this.render();
    var b = this.mount.querySelector('[data-date="' + iso(d) + '"]');
    if (b) b.focus();
  };
  Calendar.prototype.stateOf = function (d) {
    var s = this.start, o = this.out;
    if (s && +d === +s) return { cls: 'is-edge', label: 'move-in', ok: true };
    if (o && +d === +o) return { cls: 'is-edge', label: 'move-out', ok: true };
    if (s && o && d > s && d < o) return { cls: 'is-in', label: 'in your stay', ok: true };
    if (d < this.today) return { cls: 'is-past', label: 'past', ok: false };
    if (d >= this.end) return { cls: 'is-beyond', label: 'not open yet', ok: false };
    if (s && !o) {
      if (this.canMoveOut(d)) {
        if (nights(s, d) < this.min) return { cls: 'is-short', label: 'shorter than ' + this.min + ' nights, ask us', ok: true };
        return { cls: '', label: 'choose as move-out', ok: true };
      }
      var nb = this.nextBlock(s);
      if (nb && d > nb && !this.blockedNight(d)) return { cls: 'is-beyond', label: 'after an unavailable date, clear dates to start again', ok: false };
    }
    if (this.blockedNight(d)) return { cls: 'is-blocked', label: 'unavailable', ok: false };
    if (this.canMoveIn(d)) return { cls: '', label: 'open', ok: true };
    return { cls: 'is-short', label: 'not enough free nights after this day', ok: false };
  };
  Calendar.prototype.monthEl = function (first) {
    var self = this, y = first.getUTCFullYear(), m = first.getUTCMonth();
    var box = el('div', { 'class': 'hs-cal-month' });
    box.appendChild(el('h3', null, MONTHS[m] + ' ' + y));
    var wd = el('div', { 'class': 'hs-cal-wd', 'aria-hidden': 'true' });
    WD.forEach(function (w) { wd.appendChild(el('span', null, w.toUpperCase())); });
    box.appendChild(wd);
    var grid = el('div', { 'class': 'hs-cal-days' });
    for (var i = 0; i < first.getUTCDay(); i++) grid.appendChild(el('span', { 'aria-hidden': 'true' }));
    var n = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    for (var dd = 1; dd <= n; dd++) {
      (function (d) {
        var st = self.stateOf(d);
        var b = el('button', { type: 'button', 'class': st.cls || null, 'data-date': iso(d),
          'aria-label': pretty(d) + ', ' + st.label, 'aria-pressed': st.cls === 'is-edge' ? 'true' : 'false' }, String(d.getUTCDate()));
        if (!st.ok) b.disabled = true;
        b.addEventListener('click', function () { self.pick(d); });
        grid.appendChild(b);
      })(new Date(Date.UTC(y, m, dd)));
    }
    box.appendChild(grid);
    return box;
  };
  Calendar.prototype.render = function () {
    var self = this, mt = this.mount;
    mt.textContent = '';
    var g = el('div', { 'class': 'hs-cal-grid' });
    var left = el('div');
    var head = el('div', { 'class': 'hs-cal-head' });
    head.appendChild(el('p', null, 'Usual minimum stay ' + this.min + ' nights. Shorter dates can still be picked and sent as an enquiry.'));
    var nav = el('div', { 'class': 'hs-cal-nav' });
    var prev = el('button', { type: 'button', 'aria-label': 'Previous month' }, '\u2039');
    var next = el('button', { type: 'button', 'aria-label': 'Next month' }, '\u203A');
    var floor = new Date(Date.UTC(this.today.getUTCFullYear(), this.today.getUTCMonth(), 1));
    var ceil = new Date(Date.UTC(this.end.getUTCFullYear(), this.end.getUTCMonth() - 1, 1));
    prev.disabled = this.view <= floor; next.disabled = this.view >= ceil;
    prev.addEventListener('click', function () { self.view = new Date(Date.UTC(self.view.getUTCFullYear(), self.view.getUTCMonth() - 1, 1)); self.render(); });
    next.addEventListener('click', function () { self.view = new Date(Date.UTC(self.view.getUTCFullYear(), self.view.getUTCMonth() + 1, 1)); self.render(); });
    nav.appendChild(prev); nav.appendChild(next); head.appendChild(nav); left.appendChild(head);
    var months = el('div', { 'class': 'hs-cal-months' });
    months.appendChild(this.monthEl(this.view));
    months.appendChild(this.monthEl(new Date(Date.UTC(this.view.getUTCFullYear(), this.view.getUTCMonth() + 1, 1))));
    left.appendChild(months);
    var lg = el('div', { 'class': 'hs-cal-legend' });
    [['', 'Open'], ['lg-blk', 'Unavailable'], ['lg-sel', 'Your dates'], ['lg-short', 'Shorter than usual: ask us']].forEach(function (x) {
      var s = el('span'); s.appendChild(el('i', { 'class': x[0] || null, 'aria-hidden': 'true' })); s.appendChild(document.createTextNode(x[1])); lg.appendChild(s);
    });
    lg.appendChild(el('span', null, 'A move-out day can be the next move-in day.'));
    left.appendChild(lg);

    var side = el('aside', { 'class': 'hs-cal-side', 'aria-live': 'polite' });
    side.appendChild(el('p', { 'class': 'k' }, 'Your dates'));
    var dl = el('dl');
    function row(k, v) { dl.appendChild(el('dt', null, k)); dl.appendChild(el('dd', null, v)); }
    row('Move-in', this.start ? pretty(this.start) : '—');
    row('Move-out', this.out ? pretty(this.out) : (this.start ? pretty(add(this.start, this.min)) + ' or later' : '—'));
    row('Length', this.start && this.out ? nights(this.start, this.out) + ' nights' : '—');
    side.appendChild(dl);
    var shortStay = !!(this.start && this.out && nights(this.start, this.out) < this.min);
    var href = '/?home=' + encodeURIComponent(this.inquiryHome) + '&lease=' + (shortStay ? 'shortstay' : 'short');
    if (this.start && this.out) href += '&movein=' + iso(this.start) + '&moveout=' + iso(this.out);
    var cta = el('a', { 'class': 'btn', href: href + '#inquiry', 'aria-disabled': this.start && this.out ? 'false' : 'true' },
      !(this.start && this.out) ? 'Pick your dates to enquire' : (shortStay ? 'Ask about a shorter stay' : 'Send an enquiry with these dates'));
    side.appendChild(cta);
    var clear = el('button', { type: 'button', 'class': 'hs-cal-clear' }, 'Clear dates');
    clear.addEventListener('click', function () { self.start = null; self.out = null; self.render(); });
    side.appendChild(clear);
    side.appendChild(el('p', { 'class': 'hs-cal-hint' }, this.start && !this.out ? 'Now pick a move-out day.' :
      (shortStay ? 'This is shorter than our usual ' + this.min + ' nights. Send the dates and we will check whether a short stay works.' : '')));
    side.appendChild(el('p', { 'class': 'hs-cal-note' }, 'Updated about every 30 minutes from our booking records. Not a real-time guarantee: we confirm availability and the full price in writing before you pay.'));
    g.appendChild(left); g.appendChild(side);
    mt.appendChild(g);
  };

  function boot() {
    var mounts = document.querySelectorAll('.hs-cal-mount');
    if (!mounts.length) return;
    fetch('/api/calendar.json', { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (data) { for (var i = 0; i < mounts.length; i++) new Calendar(mounts[i], data); })
      .catch(function () {
        for (var i = 0; i < mounts.length; i++) {
          mounts[i].textContent = '';
          var p = el('p', null, 'The calendar could not load right now. Send us your dates through the ');
          p.appendChild(el('a', { href: '/#inquiry' }, 'inquiry form'));
          p.appendChild(document.createTextNode(' and we will confirm availability.'));
          mounts[i].appendChild(p);
        }
      });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
