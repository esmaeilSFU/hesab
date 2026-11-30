// Hand-drawn SVG charts: crisp, light, offline, and themed by CSS variables.
import { compact, weekdayNarrow, monthShort, esc, catStyle, money } from './format.js';
import { addDays, parseISO, todayISO } from './engine.js';

const f = (n) => Math.round(n * 10) / 10;

export function ring(progress, size = 132, width = 13, normalTone = 'var(--spend)') {
  const r = (size - width) / 2, c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(progress, 1));
  const over = progress > 1;
  const tone = over ? 'var(--bad)' : progress > 0.85 ? 'var(--warn)' : normalTone;
  const extra = over ? Math.min(progress - 1, 1) : 0;
  const r2 = r - width * 1.15, c2 = 2 * Math.PI * r2;
  return `<svg class="ring" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--fill)" stroke-width="${width}"/>
    ${p > 0.001 ? `<circle class="ring-arc" cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${tone}" stroke-width="${width}"
      stroke-linecap="round" stroke-dasharray="${f(c * p)} ${f(c)}" transform="rotate(-90 ${size / 2} ${size / 2})"
      style="--len:${f(c * p)}"/>` : ''}
    ${over ? `<circle cx="${size / 2}" cy="${size / 2}" r="${r2}" fill="none" stroke="var(--bad)" stroke-opacity=".35"
      stroke-width="${width * 0.45}" stroke-linecap="round" stroke-dasharray="${f(c2 * extra)} ${f(c2)}"
      transform="rotate(-90 ${size / 2} ${size / 2})"/>` : ''}
  </svg>`;
}

/** Cumulative spending and budget pace within the selected period. */
export function paceChart(points, options = {}) {
  const { w = 340, h: baseH = 128, monthly = false, forecast: suppliedForecast, markers = [], entryRange = [] } = options;
  let h = baseH;
  const pad = { l: 8, r: 8, t: 19, b: 22 };
  const iw = w - pad.l - pad.r;
  const lastIndex = points.length - 1;
  const x = (i) => pad.l + (iw * i) / Math.max(1, lastIndex);

  // Group markers by category and place each label above its own marked dates.
  const markerGroups = new Map();
  for (const marker of markers) {
    const pointIndex = points.findIndex((p) => p.day === marker.day);
    const point = points[pointIndex];
    if (!point || point.future) continue;
    if (!markerGroups.has(marker.category)) markerGroups.set(marker.category, []);
    markerGroups.get(marker.category).push({ marker, point, pointIndex });
  }
  const groups = [...markerGroups.entries()].map(([categoryName, items]) => {
    const targetX = items.reduce((sum, item) => sum + x(item.pointIndex), 0) / items.length;
    const label = categoryName.replace(/\s*[&/]\s*.*/, '').trim();
    const shortLabel = label.length > 9 ? `${label.slice(0, 8)}.` : label;
    const overAmount = Math.max(0, ...items.map(({ marker }) => Number(marker.overAmount) || 0));
    return { categoryName, items, targetX, shortLabel, overAmount };
  }).sort((a, b) => a.targetX - b.targetX);
  groups.forEach((group, index) => {
    group.colorIndex = index % 7 + 1;
    group.text = `${group.shortLabel} ${compact(group.overAmount)}`;
    group.labelWidth = Math.min(iw, Math.max(42, group.text.length * 5.2 + 8));
    group.centerX = Math.max(pad.l + group.labelWidth / 2,
      Math.min(w - pad.r - group.labelWidth / 2, group.targetX));
    group.left = group.centerX - group.labelWidth / 2;
    group.right = group.centerX + group.labelWidth / 2;
  });

  // Keep clustered labels on separate rows, with category-colored links to every over-budget day.
  const rowIntervals = [];
  for (const group of groups) {
    let row = rowIntervals.findIndex((intervals) => intervals.every(([left, right]) => group.right + 5 < left || group.left - 5 > right));
    if (row < 0) row = rowIntervals.length;
    if (!rowIntervals[row]) rowIntervals[row] = [];
    rowIntervals[row].push([group.left, group.right]);
    group.labelY = 13 + row * 16;
  }
  if (groups.length) {
    pad.t = 13 + rowIntervals.length * 16 + 5;
    h = baseH + pad.t - 19;
  }

  const past = points.filter((p) => !p.future);
  const last = past.at(-1);
  const forecast = suppliedForecast === undefined
    ? (last && past.length < points.length ? last.cumulative * points.length / past.length : null)
    : suppliedForecast;
  const max = Math.max(1, forecast ?? 0, ...points.map((p) => Math.max(p.cumulative, p.ideal))) * 1.08;
  const ih = h - pad.t - pad.b;
  const y = (v) => pad.t + ih - (ih * v) / max;
  const line = past.map((p, i) => `${i ? 'L' : 'M'}${f(x(i))},${f(y(p.cumulative))}`).join('');
  const area = past.length ? `${line}L${f(x(past.length - 1))},${f(y(0))}L${f(x(0))},${f(y(0))}Z` : '';
  const ideal = points.map((p, i) => `${i ? 'L' : 'M'}${f(x(i))},${f(y(p.ideal))}`).join('');
  const overPace = last && last.cumulative > last.ideal;
  const tone = !monthly && !markers.length && overPace ? 'var(--bad)' : 'var(--spend)';
  const ticks = points.map((p, i) => {
    if (monthly && i !== 0 && i !== lastIndex && ((i + 1) % 5 !== 0 || lastIndex - i < 3)) return '';
    const label = monthly ? Number(p.day.slice(8)) : weekdayNarrow(p.day);
    const anchor = i === 0 ? 'start' : i === lastIndex ? 'end' : 'middle';
    return `<text x="${f(x(i))}" y="${h - 5}" class="tick ${p.day === todayISO() ? 'strong' : ''}" text-anchor="${anchor}">${label}</text>`;
  }).join('');

  const leaderPaths = [], markerDots = [], categoryLabels = [];
  for (const group of groups) {
    const days = [...new Set(group.items.map(({ marker }) => marker.day))];
    const colorStyle = `style="--pace-category:var(--pace-link-${group.colorIndex})"`;
    for (const { point, pointIndex } of group.items) {
      const pointX = f(x(pointIndex)), pointY = f(y(point.cumulative));
      const controlY = f((group.labelY + pointY) / 2);
      leaderPaths.push(`<path ${colorStyle} d="M${f(group.centerX)},${group.labelY + 4}C${f(group.centerX)},${controlY} ${pointX},${controlY} ${pointX},${pointY - 5}"/>`);
    }
    categoryLabels.push(`<g class="pace-category-label" ${colorStyle} data-act="paceCategory" data-cat="${esc(group.categoryName)}" data-days="${days.join(',')}" role="button" tabindex="0" aria-label="${esc(group.categoryName)}, over by ${money(group.overAmount)}. Show overspending purchases">
      <title>${esc(group.categoryName)} — over by ${money(group.overAmount)}</title>
      <text x="${f(group.centerX)}" y="${group.labelY}" text-anchor="middle">${esc(group.text)}</text>
    </g>`);
    for (const { marker, point, pointIndex } of group.items) {
      const pointX = f(x(pointIndex)), pointY = f(y(point.cumulative));
      markerDots.push(`<g class="pace-over" ${colorStyle} data-act="paceDay" data-cat="${esc(marker.category)}" data-day="${esc(marker.day)}" role="button" tabindex="0" aria-label="Show ${esc(marker.category)} purchases on ${esc(marker.day)}">
        <title>${esc(marker.category)}: ${money(marker.amount)} spent on ${point.day}. Click to view purchases.</title>
        <circle cx="${pointX}" cy="${pointY}" r="5"/>
      </g>`);
    }
  }
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" role="img" aria-label="Cumulative spending and target for the selected ${monthly ? 'month' : 'week'}">
    <line x1="${pad.l}" x2="${w - pad.r}" y1="${f(y(0))}" y2="${f(y(0))}" class="axis"/>
    <path d="${ideal}" class="ideal"/>
    ${forecast !== null ? `<path d="M${f(x(past.length - 1))},${f(y(last.cumulative))}L${f(x(lastIndex))},${f(y(forecast))}" class="forecast"/>` : ''}
    ${area ? `<path d="${area}" fill="${tone}" fill-opacity=".09"/>` : ''}
    ${line ? `<path d="${line}" fill="none" stroke="${tone}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" class="draw"/>` : ''}
    ${last ? `<circle cx="${f(x(past.length - 1))}" cy="${f(y(last.cumulative))}" r="4.5" fill="var(--card)" stroke="${tone}" stroke-width="2.6"/>` : ''}
    ${last ? `<text x="${f(x(past.length - 1))}" y="${f(y(last.cumulative) - 9)}" class="tick strong" text-anchor="${past.length <= points.length / 4 ? 'start' : past.length >= points.length * .75 ? 'end' : 'middle'}">${compact(last.cumulative)}</text>` : ''}
    <g class="pace-leaders" aria-hidden="true">${leaderPaths.join('')}</g>
    ${categoryLabels.join('')}
    ${markerDots.join('')}
    ${ticks}
  </svg>`;
}

export function weekCategories(lines, { from = '', to = '' } = {}) {
  const visible = lines.filter((line) => line.spent || line.target || line.carried);
  if (!visible.length) return '<p class="empty">No spending or targets for this week.</p>';
  const max = Math.max(1, ...visible.map((line) => Math.max(line.spent, line.target, line.available)));
  return `<div class="category-chart" style="--columns:${visible.length}">
    ${visible.map((line) => {
      const target = Math.max(0, line.available);
      const spent = Math.max(0, line.spent);
      const withinTarget = Math.min(spent, target);
      const overTarget = Math.max(0, spent - target);
      const label = line.category.name;
      const adjusted = line.carried < -0.005;
      const tone = line.remaining < -0.005 ? 'over' : '';
      const details = `${money(line.spent)} spent, ${money(line.target)} weekly target${adjusted ? `, ${money(target)} adjusted target` : ''}`;
      return `<button type="button" class="category-column" data-act="catTx" data-cat="${esc(label)}" data-from="${esc(from)}" data-to="${esc(to)}" title="${esc(label)}: ${details}" aria-label="Show ${esc(label)} transactions, ${details}">
        <div class="category-track" aria-hidden="true">
          <i class="category-target" style="--height:${100 * Math.max(0, line.target) / max}%"></i>
          <b class="category-target-label" style="--height:${100 * Math.max(0, line.target) / max}%">${compact(line.target)}</b>
          ${adjusted ? `<i class="category-target adjusted" style="--height:${100 * target / max}%"></i>` : ''}
          ${adjusted ? `<b class="category-target-label adjusted" style="--height:${100 * target / max}%">${compact(target)}</b>` : ''}
          ${withinTarget > 0 ? `<i class="category-spent" style="--height:${100 * withinTarget / max}%"></i>` : ''}
          ${overTarget > 0 ? `<i class="category-spent-over" style="--bottom:${100 * withinTarget / max}%;--height:${100 * overTarget / max}%"></i>` : ''}
          <b class="category-amount ${tone}" style="--height:${100 * spent / max}%">${compact(line.spent)}</b>
        </div>
        <span>${esc(label)}<small>of ${compact(line.target)}${adjusted ? `<br>Adj. ${compact(target)}` : ''}</small></span>
        <span class="chart-sr">${details}</span>
      </button>`;
    }).join('')}
  </div>`;
}

/** Weekly spending bars with the weekly budget as a dashed line. Bars carry data-week for taps. */
export function weekBars(bars, selected, { w = 340, h = 170 } = {}) {
  const pad = { l: 4, r: 30, t: 18, b: 22 };
  const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
  const target = bars[0]?.target || 0;
  const max = Math.max(target, ...bars.map((b) => b.spent)) * 1.12 || 1;
  const slot = iw / bars.length, bw = Math.min(18, slot * 0.62);
  const y = (v) => pad.t + ih - (ih * v) / max;
  const sel = bars.find((b) => b.week === selected);
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" aria-label="Weekly spending">
    ${bars.map((b, i) => {
      const cx = pad.l + slot * i + slot / 2;
      const top = y(b.spent), hh = Math.max(2, y(0) - top);
      const cls = b.week === selected ? 'sel' : '';
      const tone = b.spent > b.target ? 'var(--bad)' : 'var(--spend)';
      return `<g class="wbar ${cls}" data-week="${b.week}">
        <rect x="${f(cx - slot / 2)}" y="${pad.t}" width="${f(slot)}" height="${ih}" fill="transparent"/>
        <rect x="${f(cx - bw / 2)}" y="${f(y(0) - hh)}" width="${f(bw)}" height="${f(hh)}" rx="${f(Math.min(6, bw / 2))}" fill="${tone}" opacity="${b.week === selected ? 1 : 0.55}"/>
        ${i % 2 === bars.length % 2 || b.week === selected ? `<text x="${f(cx)}" y="${h - 5}" class="tick ${b.week === selected ? 'strong' : ''}" text-anchor="middle">${b.week}</text>` : ''}
      </g>`;
    }).join('')}
    <line x1="${pad.l}" x2="${w - pad.r + 2}" y1="${f(y(target))}" y2="${f(y(target))}" class="target"/>
    <text x="${w - 2}" y="${f(y(target)) + 4}" class="tick" text-anchor="end">${compact(target)}</text>
    ${sel ? `<text x="${f(pad.l + slot * bars.indexOf(sel) + slot / 2)}" y="${f(y(sel.spent)) - 6}" class="tick strong" text-anchor="middle">${compact(sel.spent)}</text>` : ''}
  </svg>`;
}

/** Donut of spending by category with a total in the middle. */
export function donut(items, { size = 168, width = 22, label = 'Spent', from = '', to = '' } = {}) {
  const total = items.reduce((s, i) => s + i.amount, 0);
  const r = (size - width) / 2, c = 2 * Math.PI * r, cx = size / 2;
  let offset = 0;
  const gap = items.length > 1 ? 2.5 : 0;
  const arcs = total > 0 ? items.filter((i) => i.amount > 0).map((i) => {
    const len = (c * i.amount) / total;
    const seg = `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${catStyle(i.category).color}" stroke-width="${width}"
      stroke-dasharray="${f(Math.max(0.5, len - gap))} ${f(c)}" stroke-dashoffset="${f(-offset)}" transform="rotate(-90 ${cx} ${cx})"
      data-act="catTx" data-cat="${esc(i.category)}" data-from="${esc(from)}" data-to="${esc(to)}" role="button" tabindex="0" aria-label="Show ${esc(i.category)} transactions"/>`;
    offset += len;
    return seg;
  }).join('') : `<circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="var(--fill)" stroke-width="${width}"/>`;
  return `<svg class="donut" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-label="Spending by category">
    ${arcs}
    <text x="${cx}" y="${cx - 4}" text-anchor="middle" class="donut-v">${compact(total)}</text>
    <text x="${cx}" y="${cx + 15}" text-anchor="middle" class="tick">${esc(label)}</text>
  </svg>`;
}

/** GitHub-style calendar of daily variable spending. */
export function heatmap(daily, { weeks = 18, end = todayISO(), cell = 15, gap = 3.5 } = {}) {
  const endDate = parseISO(end);
  const endOfWeek = addDays(end, 6 - ((endDate.getDay() + 6) % 7)); // Sunday of this Mon-based week
  const start = addDays(endOfWeek, -(weeks * 7 - 1));
  const values = [];
  for (let d = start; d <= endOfWeek; d = addDays(d, 1)) values.push(daily[d] || 0);
  const nz = values.filter((v) => v > 0).sort((a, b) => a - b);
  const q = (p) => nz[Math.min(nz.length - 1, Math.floor(nz.length * p))] || 1;
  const steps = [q(0.25), q(0.5), q(0.75), q(0.92)];
  const level = (v) => (v <= 0 ? 0 : 1 + steps.filter((s) => v > s).length);
  const w = weeks * (cell + gap) + 18, h = 7 * (cell + gap) + 18;
  let out = '', d = start, months = '', lastMonth = -1;
  for (let col = 0; col < weeks; col++) {
    for (let row = 0; row < 7; row++) {
      const v = daily[d] || 0, lv = d > end ? -1 : level(v);
      const x = 18 + col * (cell + gap), y = 16 + row * (cell + gap);
      out += `<rect x="${f(x)}" y="${f(y)}" width="${cell}" height="${cell}" rx="4" class="hm l${lv}" data-day="${d}" data-v="${f(v)}"/>`;
      if (row === 0) {
        const m = parseISO(d).getMonth();
        if (m !== lastMonth) { months += `<text x="${f(x)}" y="10" class="tick">${monthShort(m + 1)}</text>`; lastMonth = m; }
      }
      d = addDays(d, 1);
    }
  }
  const labels = ['M', '', 'W', '', 'F', '', ''].map((l, i) => l ? `<text x="1" y="${f(16 + i * (cell + gap) + cell - 3)}" class="tick">${l}</text>` : '').join('');
  return `<svg class="chart heat" viewBox="0 0 ${f(w)} ${f(h)}" aria-label="Daily spending calendar">${months}${labels}${out}</svg>`;
}

/** Monthly income vs spending (variable + fixed stacked). */
export function monthBars(months, { w = 340, h = 180 } = {}) {
  const pad = { l: 4, r: 4, t: 12, b: 22 };
  const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
  const max = Math.max(1, ...months.map((m) => Math.max(m.income, m.variable + m.fixed))) * 1.08;
  const slot = iw / 12, bw = Math.min(9, slot * 0.32);
  const y = (v) => pad.t + ih - (ih * v) / max;
  const thisMonth = new Date().getMonth() + 1;
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" aria-label="Monthly income and spending">
    <line x1="${pad.l}" x2="${w - pad.r}" y1="${f(y(0))}" y2="${f(y(0))}" class="axis"/>
    ${months.map((m, i) => {
      const x = pad.l + slot * i + slot / 2;
      const inc = y(0) - y(m.income), fx = y(0) - y(m.fixed), va = y(0) - y(m.variable);
      return `<g>
        <rect x="${f(x - bw - 1)}" y="${f(y(m.income))}" width="${f(bw)}" height="${f(Math.max(0, inc))}" rx="3" fill="var(--income)"/>
        <rect x="${f(x + 1)}" y="${f(y(m.fixed))}" width="${f(bw)}" height="${f(Math.max(0, fx))}" rx="3" fill="var(--fixed)"/>
        <rect x="${f(x + 1)}" y="${f(y(m.fixed) - va)}" width="${f(bw)}" height="${f(Math.max(0, va))}" rx="3" fill="var(--spend)"/>
        <text x="${f(x)}" y="${h - 5}" class="tick ${m.month === thisMonth ? 'strong' : ''}" text-anchor="middle">${monthShort(m.month).slice(0, 1)}</text>
      </g>`;
    }).join('')}
  </svg>`;
}

/** Horizontal bars, e.g. savings per category. */
export function hbars(items) {
  const max = Math.max(1, ...items.map((i) => Math.abs(i.amount)));
  return `<div class="hbars">${items.map((i) => {
    const st = catStyle(i.category);
    return `<div class="hbar">
      <span class="hbar-l">${esc(i.category)}</span>
      <span class="hbar-t"><i style="width:${f((100 * Math.abs(i.amount)) / max)}%;background:${st.color}"></i></span>
      <span class="hbar-v">${money(i.amount, { cents: false })}</span>
    </div>`;
  }).join('')}</div>`;
}

/** One bar per day of a calendar month, with the daily spending budget as a dashed line. */
export function dayBars(daily, perDay, first, { w = 340, h = 150 } = {}) {
  const pad = { l: 4, r: 30, t: 14, b: 20 };
  const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
  const n = daily.length;
  const max = Math.max(perDay, ...daily) * 1.12 || 1;
  const slot = iw / n, bw = Math.max(2, slot * 0.64);
  const y = (v) => pad.t + ih - (ih * v) / max;
  const today = todayISO(), ym = first.slice(0, 7);
  const todayN = today.slice(0, 7) === ym ? Number(today.slice(8, 10)) : 0;
  return `<svg class="chart" viewBox="0 0 ${w} ${h}" aria-label="Spending each day of the month">
    <line x1="${pad.l}" x2="${w - pad.r}" y1="${f(y(0))}" y2="${f(y(0))}" class="axis"/>
    ${daily.map((v, i) => {
      const x = pad.l + slot * i + (slot - bw) / 2, hh = v > 0 ? Math.max(2, y(0) - y(v)) : 0;
      const d = i + 1, tone = v > perDay + 0.005 ? 'var(--bad)' : 'var(--spend)';
      const label = d === 1 || d % 5 === 0 || d === todayN;
      return `${hh ? `<rect x="${f(x)}" y="${f(y(0) - hh)}" width="${f(bw)}" height="${f(hh)}" rx="${f(Math.min(3, bw / 2))}" fill="${tone}" opacity="${todayN && d > todayN ? 0.3 : d === todayN ? 1 : 0.7}"><title>${d}: ${compact(v)}</title></rect>` : ''}
        ${label ? `<text x="${f(x + bw / 2)}" y="${h - 5}" class="tick ${d === todayN ? 'strong' : ''}" text-anchor="middle">${d}</text>` : ''}`;
    }).join('')}
    ${perDay > 0 ? `<line x1="${pad.l}" x2="${w - pad.r + 2}" y1="${f(y(perDay))}" y2="${f(y(perDay))}" class="target"/>
    <text x="${w - 2}" y="${f(y(perDay)) + 4}" class="tick" text-anchor="end">${compact(perDay)}</text>` : ''}
  </svg>`;
}
