const $ = id => document.getElementById(id);
const chart = $('chart');
const ranges = [...document.querySelectorAll('[data-months]')];
const number = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
const state = {
  stock: null, rows: [], request: null, frame: 0, cursor: 0, hover: null, exporting: false,
  view: 'market', story: null, storyTime: 0,
};
const videoSizes = {'9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080]};
const videoDuration = () => Number($('duration').value);
const priceBasis = stock => stock.price_basis || (stock.adjusted ? '前复权' : '不复权');

async function api(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : '请求失败，请重试。');
  return result;
}

function request() {
  state.request?.abort();
  state.request = new AbortController();
  return state.request.signal;
}

function showCandidates(matches) {
  $('matches').replaceChildren(...matches.map(stock => {
    const button = document.createElement('button');
    const details = document.createElement('small');
    button.type = 'button';
    button.textContent = stock.name;
    details.textContent = `${stock.exchange} · ${stock.code}`;
    button.dataset.stockId = stock.id;
    button.setAttribute('aria-pressed', String(stock.id === state.stock?.id));
    button.append(details);
    button.onclick = () => loadStock(stock, request(), false);
    return button;
  }));
}

async function searchStocks() {
  const query = $('query').value.trim();
  if (!query) return;
  const signal = request();
  $('search-status').textContent = '正在搜索股票…';
  $('matches').replaceChildren();
  try {
    const result = await api('/api/stocks/search?q=' + encodeURIComponent(query), {signal});
    if (signal.aborted) return;
    if (result.automatic) {
      await loadStock(result.automatic, signal, false);
    } else {
      showCandidates(result.matches);
      $('search-status').textContent = result.matches.length
        ? '找到多只股票，请选择对应市场。'
        : '没有找到匹配的股票，请试试简称或股票代码。';
      if (!state.stock) $('empty').textContent = '搜索股票名称或代码以加载行情';
    }
  } catch (error) {
    if (!signal.aborted) showError(error);
  }
}

function showError(error) {
  $('search-status').textContent = error.message;
  if (!state.stock) $('empty').textContent = '行情读取失败，可重新搜索。';
}

async function loadStock(selection, signal, adjusted) {
  const {id} = selection;
  $('search-status').textContent = '正在读取完整历史日线…';
  try {
    const stock = await api(`/api/stocks/history/${encodeURIComponent(id)}?adjusted=${adjusted}`, {signal});
    if (signal.aborted) return;
    const newStock = state.stock?.id !== id;
    state.stock = {...stock, name: selection.name || stock.name, exchange: selection.exchange || stock.exchange};
    $('adjusted').value = String(stock.adjusted);
    $('adjusted').options[0].textContent = stock.adjustment_available ? '不复权' : priceBasis(stock);
    $('symbol').textContent = `${state.stock.exchange} · ${stock.code}`;
    $('basis-badge').textContent = priceBasis(stock);
    $('basis-badge').hidden = false;
    $('name').textContent = state.stock.name;
    $('currency').textContent = stock.currency;
    document.querySelectorAll('[data-stock-id]').forEach(button =>
      button.setAttribute('aria-pressed', String(button.dataset.stockId === id)));
    $('search-status').textContent = `已读取 ${number.format(stock.rows.length)} 个交易日。`;
    const first = stock.rows[0][0], last = stock.rows.at(-1)[0];
    for (const input of [$('start'), $('end')]) {
      input.min = first;
      input.max = last;
    }
    $('adjusted').disabled = !stock.adjustment_available;
    $('start').disabled = $('end').disabled = false;
    ranges.forEach(button => { button.disabled = false; });
    $('coverage-note').textContent = stock.coverage_note || '';
    $('source-link').textContent = `行情来源 · ${stock.source || '腾讯财经'} ↗`;
    $('source-link').href = stock.source_url || 'https://gu.qq.com/';
    if (newStock) setRange('all');
    else {
      $('start').value = $('start').value < first ? first : $('start').value;
      $('end').value = $('end').value > last ? last : $('end').value;
      applyDates();
    }
  } catch (error) {
    if (!signal.aborted) {
      $('adjusted').value = String(state.stock?.adjusted ?? false);
      showError(error);
    }
  }
}

function setRange(months) {
  const first = state.stock.rows[0][0], last = state.stock.rows.at(-1)[0];
  let start = first;
  if (months !== 'all') {
    const date = new Date(last + 'T00:00:00Z');
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() - Number(months));
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, lastDay));
    start = [first, date.toISOString().slice(0, 10)].sort()[1];
  }
  $('start').value = start;
  $('end').value = last;
  applyDates(months);
}

function applyDates(months) {
  stop();
  state.hover = null;
  const start = $('start').value, end = $('end').value;
  state.rows = state.stock.rows.filter(row => row[0] >= start && row[0] <= end);
  state.storyTime = 0;
  refreshStory();
  state.cursor = Math.max(0, state.rows.length - 1);
  ranges.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.months === months)));
  $('empty').hidden = state.rows.length > 0;
  $('empty').textContent = start > end ? '起始日期应早于或等于结束日期。' : '所选日期没有交易数据。';
  $('coverage').textContent = state.rows.length
    ? `${state.rows[0][0]} 至 ${state.rows.at(-1)[0]} · ${number.format(state.rows.length)} 个交易日`
    : '';
  updateControls();
  render();
}

const SLIDER_MAX = 1000;
const DAYS_PER_MONTH = 365.2425 / 12;

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value));
}

function tradingDensity(rows) {
  if (rows.length < 2) return 250 / 365.2425;
  const startMs = Date.parse(rows[0][0] + 'T00:00:00Z');
  const endMs = Date.parse(rows.at(-1)[0] + 'T00:00:00Z');
  const calendarDays = Math.max(1, (endMs - startMs) / 86400000);
  return clamp((rows.length - 1) / calendarDays, 0.2, 1);
}

function windowSliderExponent(totalDays) {
  return totalDays > 300 ? 2.2 : 1;
}

function daysToSlider(days, totalDays) {
  if (totalDays <= 2) return SLIDER_MAX;
  const ratio = clamp((days - 2) / (totalDays - 2), 0, 1);
  return Math.round(Math.pow(ratio, 1 / windowSliderExponent(totalDays)) * SLIDER_MAX);
}

function sliderToDays(position, totalDays) {
  if (totalDays <= 2) return totalDays;
  const ratio = clamp(position / SLIDER_MAX, 0, 1);
  return clamp(Math.round(2 + (totalDays - 2) * Math.pow(ratio, windowSliderExponent(totalDays))), 2, totalDays);
}

function formatApproxSpan(span, totalDays, density) {
  if (span + 1 >= totalDays) return '全部区间';
  const approxDays = span / density;
  if (approxDays >= 330) return `约 ${(approxDays / 365.2425).toFixed(1).replace(/\.0$/, '')} 年`;
  if (approxDays >= 28) return `约 ${(approxDays / DAYS_PER_MONTH).toFixed(1).replace(/\.0$/, '')} 个月`;
  return `约 ${Math.max(1, Math.round(approxDays))} 天`;
}

function resolveWindowDays(choice, rows) {
  const total = rows.length;
  if (choice === 'all') return 'all';
  if (choice === 'auto') return NaN;
  if (choice === 'custom') {
    const windowInput = $('story-window-days');
    return clamp(Math.trunc(Number(windowInput.value) || 250), 2, Math.max(2, total));
  }
  const monthsMatch = /^(\d+)m$/.exec(choice);
  if (monthsMatch) {
    const months = Number(monthsMatch[1]);
    const estimated = Math.round(months * DAYS_PER_MONTH * tradingDensity(rows)) + 1;
    return clamp(estimated, 2, Math.max(2, total));
  }
  return Number(choice);
}

function syncWindowControls() {
  const total = state.rows.length;
  const slider = $('story-window-slider');
  const summary = $('story-window-summary');
  const customInput = $('story-window-days');
  const choice = $('story-window').value;
  $('story-window-field').hidden = choice !== 'custom';
  if (total < 2 || !state.story) {
    slider.disabled = true;
    slider.value = 0;
    summary.textContent = '—';
    return;
  }
  slider.disabled = false;
  customInput.max = String(total);
  const activeDays = state.story.span + 1;
  slider.value = String(daysToSlider(activeDays, total));
  customInput.value = choice === 'custom'
    ? String(clamp(Math.trunc(Number(customInput.value) || activeDays), 2, total))
    : String(activeDays);
  summary.textContent = `${number.format(activeDays)} 交易日 · ${formatApproxSpan(state.story.span, total, tradingDensity(state.rows))}`;
}

function updateControls() {
  $('play').disabled = $('progress').disabled = $('reveal-view').disabled = state.rows.length < 2;
  $('png').disabled = $('csv').disabled = !state.rows.length;
  $('video').disabled = state.rows.length < 2 || state.exporting;
}

function refreshStory() {
  const sharesInput = $('shares');
  const shares = Math.min(Number(sharesInput.max), Math.max(1, Math.trunc(Number(sharesInput.value) || 1)));
  const windowDays = resolveWindowDays($('story-window').value, state.rows);
  state.story = state.rows.length ? StockReveal.prepare(state.rows, state.stock, {
    shares, title: $('story-title').value.trim(), windowDays,
  }) : null;
  syncWindowControls();
}

function setView(view) {
  if (view === 'reveal' && !state.story) return;
  if (view === 'market') {
    stop();
    state.cursor = Math.max(0, state.rows.length - 1);
  }
  state.view = view;
  state.hover = null;
  $('plot').classList.toggle('reveal', view === 'reveal');
  $('stage-viewport').classList.toggle('reveal-mode', view === 'reveal');
  $('market-view').setAttribute('aria-pressed', String(view === 'market'));
  $('reveal-view').setAttribute('aria-pressed', String(view === 'reveal'));
  $('story-meta').hidden = view !== 'reveal';
  $('ranges').hidden = view === 'reveal';
  $('plot-label').hidden = view === 'reveal';
  render();
}

function price(value, stock = state.stock) {
  return value.toLocaleString('zh-CN', {minimumFractionDigits: stock.precision, maximumFractionDigits: stock.precision});
}

function sign(value) { return value > 0 ? '+' : ''; }

function readout() {
  const index = state.hover ?? Math.floor(state.cursor);
  const row = state.rows[index];
  if (state.view === 'reveal') {
    const duration = videoDuration();
    const time = Math.min(duration, state.storyTime);
    $('progress').max = duration * 1000;
    $('progress').value = Math.round(time * 1000);
    const seconds = Math.floor(time);
    $('story-time').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')} / ${duration} 秒`;
  } else {
    $('progress').max = Math.max(0, state.rows.length - 1);
    $('progress').value = Math.floor(state.cursor);
  }
  if (!row) {
    $('price').textContent = $('as-of').textContent = '—';
    $('change').textContent = $('inspection').textContent = '';
    return;
  }
  const [date, open, close, high, low, volume] = row;
  const base = state.rows[0][2];
  const change = base !== 0 ? (close - base) / Math.abs(base) * 100 : null;
  $('price').textContent = price(close);
  $('as-of').textContent = date;
  $('change').className = change > 0 ? 'up' : change < 0 ? 'down' : '';
  $('change').textContent = change === null ? '' : `较区间起点 ${sign(change)}${change.toFixed(2)}%`;
  $('inspection').textContent = `${date}　开 ${price(open)}　高 ${price(high)}　低 ${price(low)}　收 ${price(close)}　成交量 ${number.format(volume)}`;
}

function plotBox(width, height) {
  const left = width < 480 ? 64 : 82;
  const right = Math.max(left + 1, width - 18);
  const top = 22, bottom = Math.max(top + 1, height * .72);
  return {left, right, top, bottom, volumeTop: bottom + 14, volumeBottom: height - 28};
}

function bucketRows(rows, size) {
  const groups = [];
  for (let start = 0; start < rows.length; start += size) {
    const group = rows.slice(start, start + size);
    groups.push({
      index: start + group.length - 1,
      open: group[0][1], close: group.at(-1)[2],
      high: Math.max(...group.map(row => row[3])), low: Math.min(...group.map(row => row[4])),
      volume: group.reduce((sum, row) => sum + row[5], 0),
    });
  }
  return groups;
}

function drawPlot(ctx, width, height, view) {
  const {rows, stock, cursor, hover, mode} = view;
  ctx.fillStyle = '#0d171f';
  ctx.fillRect(0, 0, width, height);
  if (!rows.length) return;
  const {left, right, top, bottom, volumeTop, volumeBottom} = plotBox(width, height);
  const span = right - left;
  const size = Math.max(1, Math.ceil(rows.length / (span / (mode === 'candles' ? 4 : 2))));
  const groups = bucketRows(rows, size);
  const maxVolume = Math.max(1, ...groups.map(group => group.volume));
  const high = Math.max(...rows.map(row => row[mode === 'candles' ? 3 : 2]));
  const low = Math.min(...rows.map(row => row[mode === 'candles' ? 4 : 2]));
  const margin = (high - low) * .07 || Math.max(Math.abs(high) * .02, .01);
  const min = low - margin, max = high + margin;
  const x = index => left + (index + .5) / rows.length * span;
  const y = value => bottom - (value - min) / (max - min) * (bottom - top);
  const barWidth = Math.min(10, Math.max(1, span / groups.length * .65));
  const color = (a, b) => a >= b ? '#ff7889' : '#59d4ab';
  const segment = (x1, y1, x2, y2, stroke, weight = 1) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = weight;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };
  ctx.font = '11px "Segoe UI", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#9aafb9';
  for (let i = 0; i <= 4; i++) {
    const value = max - (max - min) * i / 4;
    segment(left, y(value), right, y(value), '#21323d');
    ctx.fillText(price(value, stock), left - 7, y(value), left - 10);
  }
  segment(left, volumeBottom, right, volumeBottom, '#21323d');
  ctx.fillText('成交量', left - 7, volumeTop + 9);
  if (size > 1) ctx.fillText(`每柱≤${size}日`, left - 7, volumeTop + 25, left - 10);

  const visible = groups.filter(group => group.index <= cursor);
  let previous;
  for (const group of visible) {
    const at = x(group.index);
    ctx.fillStyle = color(group.close, group.open);
    if (mode === 'candles') {
      segment(at, y(group.high), at, y(group.low), ctx.fillStyle);
      ctx.fillRect(at - barWidth / 2, Math.min(y(group.close), y(group.open)),
        barWidth, Math.max(1, Math.abs(y(group.close) - y(group.open))));
    } else if (previous) {
      segment(x(previous.index), y(previous.close), at, y(group.close), color(group.close, previous.close), 1.8);
    }
    const bar = group.volume / maxVolume * Math.max(0, volumeBottom - volumeTop);
    ctx.globalAlpha = .48;
    ctx.fillRect(at - barWidth / 2, volumeBottom - bar, barWidth, bar);
    ctx.globalAlpha = 1;
    previous = group;
  }
  const lastIndex = Math.min(rows.length - 1, Math.floor(cursor));
  if (mode === 'line') {
    const end = rows[lastIndex][2];
    const head = color(end, rows[Math.max(0, lastIndex - 1)][2]);
    if (previous && lastIndex > previous.index) {
      segment(x(previous.index), y(previous.close), x(lastIndex), y(end), head, 1.8);
    }
    ctx.fillStyle = head;
    ctx.beginPath();
    ctx.arc(x(lastIndex), y(end), 3.6, 0, Math.PI * 2);
    ctx.fill();
  }
  if (hover !== null) {
    ctx.setLineDash([4, 4]);
    segment(x(hover), top, x(hover), volumeBottom, '#9aafb9');
    ctx.setLineDash([]);
  }
  ctx.fillStyle = '#9aafb9';
  const ticks = Math.min(Math.max(2, Math.floor(span / 105)), rows.length);
  for (let i = 0; i < ticks; i++) {
    const fraction = i / (ticks - 1 || 1);
    const index = Math.round(fraction * (rows.length - 1));
    ctx.textAlign = i === 0 ? 'left' : i === ticks - 1 ? 'right' : 'center';
    ctx.fillText(rows[index][0], left + fraction * span, height - 13);
  }
}

function currentView() {
  return {...state, mode: $('mode').value};
}

function render() {
  const width = chart.clientWidth, height = chart.clientHeight;
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
  if (chart.width !== pixelWidth || chart.height !== pixelHeight) {
    chart.width = pixelWidth;
    chart.height = pixelHeight;
  }
  const ctx = chart.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  if (state.view === 'reveal' && state.story) {
    const motion = StockReveal.movement(state.storyTime, videoDuration(), state.story.last);
    state.cursor = motion.cursor;
    StockReveal.draw(ctx, width, height, state.story, motion);
  } else {
    drawPlot(ctx, width, height, currentView());
  }
  readout();
}

function stop(label = '▶') {
  cancelAnimationFrame(state.frame);
  state.frame = 0;
  $('play').textContent = label;
  $('play').setAttribute('aria-label', '播放走势');
}

function play() {
  if (state.frame) return stop();
  if (!state.story) return;
  const duration = videoDuration();
  if (state.storyTime >= duration) state.storyTime = 0;
  setView('reveal');
  let previous = performance.now();
  function tick(now) {
    state.storyTime = Math.min(duration, state.storyTime + (now - previous) / 1000 * Number($('speed').value));
    previous = now;
    render();
    if (state.storyTime >= duration) stop('↺');
    else state.frame = requestAnimationFrame(tick);
  }
  $('play').textContent = 'Ⅱ';
  $('play').setAttribute('aria-label', '暂停走势');
  state.frame = requestAnimationFrame(tick);
}

function download(blob, filename) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function renderExport(canvas, view) {
  const ctx = canvas.getContext('2d'), {width, height} = canvas;
  const {stock, rows, cursor, mode} = view;
  const [date, , close] = rows[Math.floor(cursor)];
  const scale = width / 900;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const w = width / scale, h = height / scale;
  ctx.fillStyle = '#111b24';
  ctx.fillRect(0, 0, w, h);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 34px "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#edf4f6';
  ctx.fillText(stock.name, 45, 49, 570);
  ctx.font = '17px "Microsoft YaHei", sans-serif';
  ctx.fillStyle = '#9aafb9';
  ctx.fillText(`${stock.exchange} · ${stock.code}   ${date}   ${priceBasis(stock)}`, 45, 86);
  ctx.textAlign = 'right';
  ctx.font = 'bold 28px "Segoe UI", sans-serif';
  ctx.fillStyle = '#66e1c2';
  ctx.fillText(`${price(close, stock)} ${stock.currency}`, w - 45, 49);
  ctx.save();
  ctx.translate(29, 110);
  drawPlot(ctx, w - 58, h - 161, {...view, mode, hover: null});
  ctx.restore();
  ctx.font = '14px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#9aafb9';
  ctx.fillText(`行情来源 · ${stock.source || '腾讯财经'}`, 45, h - 25);
}

function toBlob(canvas, format, quality) {
  return new Promise((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error('画面编码失败。')), format, quality));
}

async function exportVideo() {
  if (state.exporting || state.rows.length < 2) return;
  state.exporting = true;
  updateControls();
  const story = state.story;
  const duration = videoDuration();
  const [width, height] = videoSizes[$('ratio').value];
  const canvas = Object.assign(document.createElement('canvas'), {width, height});
  const ctx = canvas.getContext('2d');
  const fps = 24, frames = fps * duration;
  const post = (path, body) => api(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  $('download').hidden = true;
  $('export-progress').hidden = false;
  $('export-progress-fill').style.width = '0%';
  $('export-status').textContent = '正在准备视频…';
  try {
    const job = await post('/api/export/start', {format: 'mp4', fps, frames, kind: 'stock'});
    for (let start = 0; start < frames; start += 12) {
      const parts = [];
      const end = Math.min(frames, start + 12);
      for (let index = start; index < end; index++) {
        StockReveal.draw(ctx, width, height, story, StockReveal.movement(index / fps, duration, story.last));
        const frame = await toBlob(canvas, 'image/jpeg', .86);
        const size = new DataView(new ArrayBuffer(4));
        size.setUint32(0, frame.size, true);
        parts.push(size.buffer, frame);
      }
      await api(`/api/export/${job.id}/batch?start=${start}`, {
        method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: new Blob(parts),
      });
      const pct = Math.round(end / frames * 100);
      $('export-progress-fill').style.width = `${pct * 0.9}%`;
      $('export-status').textContent = `正在绘制视频 ${pct}%`;
    }
    $('export-progress-fill').style.width = '95%';
    $('export-status').textContent = '正在合成 MP4…';
    const result = await post(`/api/export/${job.id}/finish`, {});
    $('export-progress-fill').style.width = '100%';
    $('download').href = result.url;
    $('download').download = `股票揭晓-${story.stock.code}.mp4`;
    $('download').hidden = false;
    $('export-status').textContent = '视频已生成。';
  } catch (error) {
    $('export-progress').hidden = true;
    $('export-status').textContent = error.message;
  } finally {
    state.exporting = false;
    updateControls();
  }
}

$('search').onsubmit = event => { event.preventDefault(); searchStocks(); };
document.querySelectorAll('[data-query]').forEach(button => {
  button.onclick = () => { $('query').value = button.dataset.query; searchStocks(); };
});
ranges.forEach(button => { button.onclick = () => setRange(button.dataset.months); });
$('start').onchange = $('end').onchange = () => applyDates();
$('adjusted').onchange = () => loadStock(state.stock, request(), $('adjusted').value === 'true');
$('mode').onchange = () => {
  $('plot-label').textContent = $('mode').value === 'candles' ? 'K 线 / 成交量' : '收盘价 / 成交量';
  render();
};
$('play').onclick = play;
$('market-view').onclick = () => setView('market');
$('reveal-view').onclick = () => setView('reveal');
$('duration').onchange = () => { stop(); state.storyTime = Math.min(state.storyTime, videoDuration()); render(); };
for (const id of ['shares', 'story-title']) {
  $(id).addEventListener('input', () => { refreshStory(); render(); });
}
$('story-window-days').addEventListener('input', () => {
  $('story-window').value = 'custom';
  refreshStory();
  render();
});
$('story-window-slider').addEventListener('input', event => {
  if (state.rows.length < 2) return;
  $('story-window').value = 'custom';
  $('story-window-days').value = String(sliderToDays(Number(event.target.value), state.rows.length));
  refreshStory();
  render();
});
$('story-window').onchange = () => {
  refreshStory();
  render();
};
function syncRatio() {
  const ratioValue = $('ratio').value;
  const [width, height] = videoSizes[ratioValue];
  $('plot').style.setProperty('--video-aspect', width / height);
  $('video-spec').textContent = `${ratioValue} · ${width}×${height}`;
  render();
}
$('ratio').onchange = syncRatio;
$('progress').oninput = event => {
  stop();
  state.hover = null;
  const position = Number(event.target.value);
  if (state.view === 'reveal') state.storyTime = position / 1000;
  else state.cursor = position;
  render();
};
chart.onpointermove = event => {
  if (!state.rows.length || state.frame || state.view === 'reveal') return;
  const {left, right} = plotBox(chart.clientWidth, chart.clientHeight);
  const x = event.clientX - chart.getBoundingClientRect().left;
  state.hover = x < left || x > right ? null
    : Math.min(Math.floor(state.cursor), Math.floor((x - left) / (right - left) * state.rows.length));
  render();
};
chart.onpointerleave = () => { state.hover = null; render(); };
$('csv').onclick = () => {
  const title = `日期,开盘价(${state.stock.currency}),收盘价(${state.stock.currency}),最高价,最低价,成交量,价格口径`;
  const rows = state.rows.map(row => row.concat(priceBasis(state.stock)).join(','));
  download(new Blob(['\ufeff', [title, ...rows].join('\r\n')], {type: 'text/csv;charset=utf-8'}), `${state.stock.code}-日线.csv`);
};
$('png').onclick = async () => {
  const view = currentView();
  const reveal = state.view === 'reveal' && state.story;
  const [width, height] = reveal ? videoSizes[$('ratio').value] : [1280, 720];
  const canvas = Object.assign(document.createElement('canvas'), {width, height});
  if (reveal) StockReveal.draw(canvas.getContext('2d'), width, height, reveal,
    StockReveal.movement(state.storyTime, videoDuration(), reveal.last));
  else renderExport(canvas, view);
  try {
    download(await toBlob(canvas, 'image/png'), `${view.stock.code}-走势.png`);
  } catch (error) {
    $('export-status').textContent = error.message;
  }
};
$('video').onclick = exportVideo;
if (location.search.startsWith('?v=')) history.replaceState(null, '', location.pathname);
new ResizeObserver(render).observe(chart);
syncRatio();
searchStocks();
