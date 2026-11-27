const StockReveal = (() => {
  const up = '#fb617e', down = '#58d6ae', gold = '#f1c96e';
  const pale = '#edf3fa', gray = '#9aafbe', muted = '#71869b';
  const formatter = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const smooth = value => value * value * (3 - 2 * value);

  function compact(value) {
    const absolute = Math.abs(value);
    if (absolute >= 1e8) return formatter.format(value / 1e8) + '亿';
    if (absolute >= 1e4) return formatter.format(value / 1e4) + '万';
    return formatter.format(value);
  }

  function axisTick(value, step) {
    const absolute = Math.abs(value);
    if (absolute >= 1e4) return compact(value);
    const digits = step >= 100 ? 0 : step >= 10 ? 1 : step >= 1 ? 2 : step >= 0.1 ? 3 : 4;
    return value.toLocaleString('zh-CN', {minimumFractionDigits: digits, maximumFractionDigits: digits});
  }

  function signed(value, format = compact) {
    return (value > 0 ? '+' : '') + format(value);
  }

  function movement(time, duration, last) {
    const intro = .8, ending = duration - 4;
    return {
      cursor: clamp((time - intro) / (ending - intro), 0, 1) * last,
      intro: smooth(clamp(time / intro, 0, 1)),
      final: smooth(clamp((time - ending) / .65, 0, 1)),
    };
  }

  function text(ctx, value, x, y, options = {}) {
    const {size = 19, color = pale, align = 'left', bold = false, weight, max} = options;
    const fontWeight = weight || (bold ? '700' : '400');
    ctx.font = `${fontWeight} ${size}px "PingFang SC","Microsoft YaHei","Segoe UI",sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    if (max) ctx.fillText(value, x, y, max);
    else ctx.fillText(value, x, y);
  }

  function prepare(rows, stock, settings) {
    const closes = rows.map(row => row[2]);
    const last = closes.length - 1;
    const requestedDays = settings.windowDays;
    const span = requestedDays === 'all' ? last : Math.min(last,
      requestedDays ? requestedDays - 1 : Math.max(32, Math.round(last * .27)));
    const stride = Math.max(1, Math.floor(span / 110));
    const domains = [];
    for (let end = 0; ; end = Math.min(last, end + stride)) {
      const left = Math.max(0, Math.min(end - span * .81, last - span));
      const right = Math.min(last, Math.ceil(end + span * .06));
      let low = Infinity, high = -Infinity;
      for (let i = Math.floor(left); i <= right; i++) {
        low = Math.min(low, closes[i]);
        high = Math.max(high, closes[i]);
      }
      const padding = Math.max((high - low) * .13, Math.abs(high) * .035, .005);
      const floor = low >= 0 ? Math.max(0, low - padding) : low - padding;
      domains.push({end, low: floor, high: high + padding});
      if (end === last) break;
    }
    return {rows, closes, stock, settings, last, span, stride, domains};
  }

  function draw(ctx, width, height, story, motion) {
    const {rows, stock, settings, last, span, stride, domains, closes} = story;
    const portrait = height > width;
    const widthUnits = portrait ? 720 : 1100;
    const scale = width / widthUnits;
    const w = widthUnits, h = height / scale;
    const shares = settings.shares;
    const index = Math.floor(motion.cursor);
    const prior = Math.max(0, index - 1);
    const fraction = motion.cursor - index;
    const value = closes[index];
    const lineValue = value + ((closes[index + 1] ?? value) - value) * fraction;
    const base = closes[0];
    const percent = base > 0 ? (value / base - 1) * 100 : null;
    const direction = value >= base ? up : down;
    const latest = rows[index][0], initial = rows[0][0];
    const mid = w / 2;
    const start = Math.max(0, Math.min(motion.cursor - span * .81, last - span));
    const rightIndex = start + span;
    const domainIndex = Math.floor(motion.cursor / stride);
    const domain = domains[domainIndex], next = domains[domainIndex + 1] || domain;
    const mix = smooth(clamp((motion.cursor - domain.end) / (next.end - domain.end || 1), 0, 1));
    const min = domain.low + (next.low - domain.low) * mix;
    const max = domain.high + (next.high - domain.high) * mix;
    const plot = {left: portrait ? 86 : 98, right: w - (portrait ? 54 : 74),
      top: h * (portrait ? .248 : .305), bottom: h * .848};
    const xFor = position => plot.left + (position - start) / (span || 1) * (plot.right - plot.left);
    const yFor = close => plot.bottom - (close - min) / (max - min) * (plot.bottom - plot.top);

    ctx.save();
    ctx.scale(scale, scale);
    const background = ctx.createRadialGradient(mid, h * .34, 24, mid, h * .42, h * .82);
    background.addColorStop(0, '#162230');
    background.addColorStop(.52, '#0e1621');
    background.addColorStop(1, '#080d14');
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);

    // Subtle ambient horizon wash
    const topGlow = ctx.createLinearGradient(0, 0, 0, h * .28);
    topGlow.addColorStop(0, value >= base ? 'rgba(251,97,126,0.06)' : 'rgba(88,214,174,0.06)');
    topGlow.addColorStop(1, 'rgba(8,13,20,0)');
    ctx.fillStyle = topGlow;
    ctx.fillRect(0, 0, w, h * .28);

    ctx.globalAlpha = motion.intro;
    const title = settings.title || `如果在 ${initial.slice(0, 4)} 年买入${stock.name}`;
    text(ctx, title, mid, h * .078, {size: portrait ? 32 : 36, align: 'center', bold: true, max: w - 76});
    const basisLabel = `${stock.exchange ? stock.exchange + ' · ' : ''}${stock.code}  ·  ${stock.price_basis || (stock.adjusted ? '前复权' : '不复权')}日线  ·  ${stock.currency}`;
    ctx.font = '600 14px "PingFang SC","Microsoft YaHei","Segoe UI",sans-serif';
    const badgeW = Math.min(w - 80, ctx.measureText(basisLabel).width + 28);
    ctx.fillStyle = '#152230';
    ctx.strokeStyle = '#334a5e88';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(mid - badgeW / 2, h * .109, badgeW, 26, 13);
    ctx.fill();
    ctx.stroke();
    text(ctx, basisLabel, mid, h * .109 + 13, {size: 14, align: 'center', color: down, weight: '600', max: badgeW - 18});

    const metricX = plot.right, metricY = h * (portrait ? .166 : .168);
    text(ctx, percent === null ? `${compact(value)} ${stock.currency}` : signed(percent, n => n.toFixed(2) + '%'),
      metricX, metricY, {align: 'right', size: portrait ? 39 : 40, bold: true, color: direction});
    if (percent !== null) text(ctx, `${signed((value - base) * shares)} ${stock.currency}`, metricX, metricY + 33,
      {align: 'right', size: 18, color: direction, weight: '600'});
    text(ctx, latest, metricX, metricY + (percent === null ? 32 : 57), {align: 'right', size: 15, color: gray});

    const subCaption = shares > 1 ? `每股收盘价 (${stock.currency}) · ${formatter.format(shares)} 股` : `每股收盘价 (${stock.currency})`;
    text(ctx, subCaption, plot.left, plot.top - 22, {size: 14, color: gray, max: w * .45});

    const tickStep = (max - min) / 5;
    for (let tick = 0; tick < 6; tick++) {
      const ratio = tick / 5;
      const y = plot.top + ratio * (plot.bottom - plot.top);
      ctx.fillStyle = tick === 5 ? '#8ca6ba38' : '#8ca6ba1c';
      ctx.fillRect(plot.left, y, plot.right - plot.left, 1);
      text(ctx, axisTick(max + (min - max) * ratio, tickStep), plot.left - 10, y,
        {align: 'right', size: 14, color: muted, max: plot.left - 16});
    }

    // Entry baseline ("买入起点") when visible within current domain
    if (base >= min && base <= max) {
      const baseY = yFor(base);
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = 'rgba(241,201,110,0.42)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(plot.left, baseY);
      ctx.lineTo(plot.right, baseY);
      ctx.stroke();
      ctx.restore();
      const baseTag = `起点 ${axisTick(base, tickStep)}`;
      ctx.font = '600 12px "PingFang SC","Microsoft YaHei","Segoe UI",sans-serif';
      const tagW = Math.min(124, ctx.measureText(baseTag).width + 14);
      const tagY = clamp(baseY - 12, plot.top + 10, plot.bottom - 12);
      ctx.fillStyle = 'rgba(14,22,33,0.86)';
      ctx.beginPath();
      ctx.roundRect(plot.left + 6, tagY - 10, tagW, 20, 4);
      ctx.fill();
      text(ctx, baseTag, plot.left + 13, tagY, {size: 12, color: '#f1c96ed0', weight: '600', max: tagW - 10});
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.left - 1, plot.top - 1, plot.right - plot.left + 2, plot.bottom - plot.top + 2);
    ctx.clip();
    const first = Math.floor(start);
    const headColor = lineValue >= closes[fraction ? index : prior] ? up : down;
    const headX = xFor(motion.cursor), headY = yFor(lineValue);

    // Subtle gradient area fill beneath the price curve
    if (motion.cursor > first) {
      const areaGrad = ctx.createLinearGradient(0, plot.top, 0, plot.bottom);
      areaGrad.addColorStop(0, value >= base ? 'rgba(251,97,126,0.20)' : 'rgba(88,214,174,0.20)');
      areaGrad.addColorStop(.78, value >= base ? 'rgba(251,97,126,0.03)' : 'rgba(88,214,174,0.03)');
      areaGrad.addColorStop(1, 'rgba(8,13,20,0)');
      ctx.fillStyle = areaGrad;
      ctx.beginPath();
      ctx.moveTo(xFor(first), plot.bottom);
      for (let i = first; i <= index; i++) ctx.lineTo(xFor(i), yFor(closes[i]));
      if (fraction > 0) ctx.lineTo(headX, headY);
      ctx.lineTo(headX, plot.bottom);
      ctx.closePath();
      ctx.fill();
    }

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.7;
    for (const rising of [true, false]) {
      ctx.strokeStyle = rising ? up : down;
      ctx.beginPath();
      let previousEnd = null;
      for (let i = first + 1; i <= index; i++) {
        if ((closes[i] >= closes[i - 1]) !== rising) continue;
        if (previousEnd !== i - 1) ctx.moveTo(xFor(i - 1), yFor(closes[i - 1]));
        ctx.lineTo(xFor(i), yFor(closes[i]));
        previousEnd = i;
      }
      ctx.stroke();
    }
    if (fraction > 0) {
      ctx.strokeStyle = headColor;
      ctx.beginPath();
      ctx.moveTo(xFor(index), yFor(closes[index]));
      ctx.lineTo(headX, headY);
      ctx.stroke();
    }
    ctx.restore();

    ctx.globalAlpha = motion.intro * (1 - motion.final);
    ctx.fillStyle = headColor;
    ctx.globalAlpha = motion.intro * (1 - motion.final) * .25;
    ctx.beginPath();
    ctx.arc(headX, headY, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = motion.intro * (1 - motion.final);
    ctx.shadowColor = headColor;
    ctx.shadowBlur = 16;
    ctx.beginPath();
    ctx.arc(headX, headY, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;

    const flag = `${compact(value)} ${stock.currency}`;
    ctx.font = '700 19px "PingFang SC","Microsoft YaHei","Segoe UI",sans-serif';
    const flagW = Math.min(180, Math.max(92, ctx.measureText(flag).width + 22));
    const labelX = clamp(headX + 14, plot.left + 6, w - flagW - 14);
    const labelY = clamp(headY - 18, plot.top + 18, plot.bottom - 18);
    ctx.fillStyle = '#0e1724ee';
    ctx.strokeStyle = headColor + '70';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(labelX - 8, labelY - 16, flagW, 32, 7);
    ctx.fill();
    ctx.stroke();
    text(ctx, flag, labelX + 3, labelY, {size: 19, color: headColor, bold: true, max: flagW - 16});

    ctx.globalAlpha = motion.intro;
    const tickCount = Math.min(5, span + 1);
    for (let i = 0; i < tickCount; i++) {
      const at = start + (rightIndex - start) * i / (tickCount - 1 || 1);
      const date = rows[Math.min(last, Math.round(at))][0];
      text(ctx, rightIndex - start > 180 ? date.slice(0, 7) : date, xFor(at), plot.bottom + 25,
        {align: 'center', size: 14, color: muted, max: 96});
    }

    // Subtle timeline progress bar above footer
    const barY = h * .934, barW = plot.right - plot.left;
    ctx.fillStyle = '#1b2938';
    ctx.beginPath();
    ctx.roundRect(plot.left, barY, barW, 3, 1.5);
    ctx.fill();
    ctx.fillStyle = direction;
    ctx.beginPath();
    ctx.roundRect(plot.left, barY, Math.max(4, barW * (motion.cursor / (last || 1))), 3, 1.5);
    ctx.fill();

    text(ctx, `行情来源 · ${stock.source || '腾讯财经'}    ${initial} 至 ${rows[last][0]}    ${formatter.format(rows.length)} 个交易日`,
      plot.left, h * .966, {size: 14, color: gray, max: w - plot.left - 26});

    if (motion.final > 0) {
      const panelW = w * (portrait ? .85 : .66), panelH = h * (portrait ? .42 : .48);
      const panelY = h * (portrait ? .315 : .3), panelX = (w - panelW) / 2;
      ctx.globalAlpha = motion.final;
      ctx.fillStyle = '#0b121cf2';
      ctx.strokeStyle = '#5f7a944d';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(panelX, panelY, panelW, panelH, 18);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = gold;
      ctx.fillRect(mid - 32, panelY + 18, 64, 2.5);
      const hasCost = base > 0 && value >= 0;
      text(ctx, `${stock.name} · ${formatter.format(shares)} 股`, mid, panelY + panelH * .19,
        {size: 28, align: 'center', bold: true, max: panelW - 36});
      if (hasCost) text(ctx, `起始成本  ${formatter.format(base * shares)} ${stock.currency}`,
        mid, panelY + panelH * .32, {size: 19, align: 'center', color: gray, max: panelW - 36});
      text(ctx, hasCost ? '区间末估算价值' : '区间末收盘价', mid, panelY + panelH * .455,
        {size: 23, align: 'center', color: gold, bold: true});
      text(ctx, `${compact(hasCost ? value * shares : value)} ${stock.currency}`, mid, panelY + panelH * .615,
        {size: portrait ? 66 : 62, align: 'center', color: direction, bold: true, max: panelW - 38});
      if (hasCost) text(ctx, `${signed(percent, n => n.toFixed(2) + '%')}    ${(value / base).toFixed(2)}×`,
        mid, panelY + panelH * .775, {size: 26, align: 'center', color: direction, bold: true, max: panelW - 36});
      text(ctx, hasCost ? '按所选价格口径估算 · 未计实际股数变化、分红和费用' : '区间起始价格无法用于计算收益',
        mid, panelY + panelH * .895, {size: 14, align: 'center', color: gray, max: panelW - 32});
    }
    ctx.restore();
  }

  return {prepare, draw, movement};
})();
