import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isoWeek, weekOneMonday, weeksInYear, addDays, parseRepeat, repeatValue, repeatDates, repeatLabel, ordinal,
  kindOf, Engine,
} from '../engine.js';

const tx = (date, amount, category, expenseType = 'Variable', type = 'Expense') => ({ date, amount, category, type, expenseType, note: '' });
const cat = (name, expenseType = 'Variable', order = 1, type = 'Expense') => ({ name, type, expenseType, order });

describe('weeks (ISO 8601, Monday to Sunday)', () => {
  test('week 1 is the week with the first Thursday of the year', () => {
    assert.equal(weekOneMonday(2026), '2025-12-29');
    assert.deepEqual(isoWeek('2026-01-01'), { year: 2026, week: 1 });
    assert.deepEqual(isoWeek('2026-01-04'), { year: 2026, week: 1 });
    assert.deepEqual(isoWeek('2026-01-05'), { year: 2026, week: 2 });
  });

  test('late December can belong to week 1 of the next year', () => {
    assert.deepEqual(isoWeek('2025-12-29'), { year: 2026, week: 1 });
    assert.deepEqual(isoWeek('2024-12-30'), { year: 2025, week: 1 });
  });

  test('early January can belong to the last week of the previous year', () => {
    assert.deepEqual(isoWeek('2027-01-01'), { year: 2026, week: 53 });
  });

  test('a year has 52 or 53 weeks', () => {
    assert.equal(weeksInYear(2025), 52);
    assert.equal(weeksInYear(2026), 53);
  });

  test('addDays crosses months, years and leap days', () => {
    assert.equal(addDays('2026-01-31', 1), '2026-02-01');
    assert.equal(addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(addDays('2028-02-28', 1), '2028-02-29');
    assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  });
});

describe('repeating bills and income', () => {
  test('a day number means every month on that day', () => {
    assert.deepEqual(parseRepeat(15), { kind: 'month', day: 15, varies: false });
    assert.deepEqual(parseRepeat('15'), { kind: 'month', day: 15, varies: false });
  });

  test('days outside 1 to 28 and empty values are not repeats', () => {
    assert.equal(parseRepeat(29), null);
    assert.equal(parseRepeat(0), null);
    assert.equal(parseRepeat(''), null);
    assert.equal(parseRepeat(null), null);
    assert.equal(parseRepeat('nonsense'), null);
  });

  test('every N weeks from a date', () => {
    assert.deepEqual(parseRepeat('2w from 2026-11-06'), { kind: 'weeks', every: 2, from: '2026-11-06', varies: false, since: '2026-11' });
  });

  test('"varies" and "since" are kept', () => {
    assert.deepEqual(parseRepeat('5 varies since 2026-03'), { kind: 'month', day: 5, varies: true, since: '2026-03' });
    assert.deepEqual(parseRepeat('varies'), { kind: 'none', varies: true, since: '' });
  });

  test('repeatValue writes back what parseRepeat reads', () => {
    for (const v of [15, '2w from 2026-11-06', '5 varies since 2026-03', '1w from 2026-01-02 varies']) {
      assert.deepEqual(parseRepeat(repeatValue(parseRepeat(v))), parseRepeat(v), String(v));
    }
    assert.equal(repeatValue(parseRepeat(15)), 15);
    assert.equal(repeatValue(null), '');
  });

  test('monthly dates', () => {
    assert.deepEqual(repeatDates(parseRepeat(28), '2026-02'), ['2026-02-28']);
    assert.deepEqual(repeatDates(parseRepeat(1), '2026-07'), ['2026-07-01']);
  });

  test('every-2-weeks dates continue across months', () => {
    const r = parseRepeat('2w from 2026-11-06');
    assert.deepEqual(repeatDates(r, '2026-11'), ['2026-11-06', '2026-11-20']);
    assert.deepEqual(repeatDates(r, '2026-12'), ['2026-12-04', '2026-12-18']);
    assert.deepEqual(repeatDates(r, '2026-10'), []);
  });

  test('a month can have three biweekly paydays', () => {
    assert.deepEqual(repeatDates(parseRepeat('2w from 2026-01-02'), '2026-01'), ['2026-01-02', '2026-01-16', '2026-01-30']);
  });

  test('labels and ordinals', () => {
    assert.equal(repeatLabel(parseRepeat(1)), 'Every month on the 1st');
    assert.equal(repeatLabel(parseRepeat('1w from 2026-01-01')), 'Every week');
    assert.equal(repeatLabel(parseRepeat('3w from 2026-01-01')), 'Every 3 weeks');
    assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd']);
  });
});

describe('kinds of entries', () => {
  test('kindOf', () => {
    assert.equal(kindOf(tx('2026-01-01', 1, 'x', 'Variable')), 'variable');
    assert.equal(kindOf(tx('2026-01-01', 1, 'x', 'fixed')), 'fixed');
    assert.equal(kindOf(tx('2026-01-01', 1, 'x', 'Invest')), 'invest');
    assert.equal(kindOf(tx('2026-01-01', 1, 'x', '', 'Income')), 'income');
  });
});

describe('weekly budget with carry-over', () => {
  // Grocery has $100 a week. Week 2 overspends by $50, which comes off week 3.
  const engine = new Engine({
    year: 2026,
    categories: [cat('Grocery')],
    budget: [{ category: 'Grocery', weeklyTarget: 100 }],
    transactions: [tx('2026-01-05', 150, 'Grocery'), tx('2026-01-12', 30, 'Grocery'), tx('2026-01-19', 50, 'Grocery')],
  });

  test('remaining per week', () => {
    assert.deepEqual(engine.remaining.Grocery.slice(0, 5), [100, -50, 20, 50, 100]);
  });

  test('overspending carries into the next week only', () => {
    const [line] = engine.lines(3);
    assert.deepEqual({ spent: line.spent, target: line.target, carried: line.carried, available: line.available, remaining: line.remaining },
      { spent: 30, target: 100, carried: -50, available: 50, remaining: 20 });
    assert.equal(engine.lines(4)[0].carried, 0);
  });

  test('savings count only weeks that have entries', () => {
    assert.equal(engine.trackedWeeks(4), 3);
    assert.equal(engine.savings(3)[0].amount, 20);
    assert.equal(engine.savings(4)[0].amount, 70);
  });

  test('summary adds up the lines', () => {
    assert.deepEqual(engine.summary(2), { week: 2, spent: 150, target: 100, available: 100, remaining: -50 });
    assert.equal(engine.weeklyTargetTotal, 100);
  });

  test('a December date in week 1 counts for the new year', () => {
    const e = new Engine({ year: 2026, categories: [cat('Grocery')], budget: [{ category: 'Grocery', weeklyTarget: 100 }], transactions: [tx('2025-12-30', 40, 'Grocery')] });
    assert.equal(e.spent.Grocery[0], 40);
    assert.equal(e.remaining.Grocery[0], 60);
  });

  test('entries from other years are ignored', () => {
    const e = new Engine({ year: 2026, categories: [cat('Grocery')], budget: [{ category: 'Grocery', weeklyTarget: 100 }], transactions: [tx('2025-06-01', 40, 'Grocery')] });
    assert.equal(e.spent.Grocery.reduce((a, b) => a + b, 0), 0);
  });

  test('week days run Monday to Sunday', () => {
    assert.deepEqual(engine.daysOf(2), ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-10', '2026-01-11']);
  });
});

describe('months, plans and totals', () => {
  const engine = new Engine({
    year: 2026,
    categories: [cat('Grocery', 'Variable', 1), cat('Rent', 'Fixed', 2), cat('TFSA', 'Invest', 3), cat('Salary', '', 4, 'Income'), cat('Hydro', 'Fixed', 5)],
    budget: [
      { category: 'Grocery', weeklyTarget: 70 },
      { category: 'Rent', monthlyPlan: 1000, repeat: 1 },
      { category: 'Salary', monthlyPlan: 2000, repeat: '2w from 2026-01-02' },
      { category: 'Hydro', repeat: '10 varies' },
    ],
    transactions: [
      tx('2026-01-01', 1000, 'Rent', 'Fixed'),
      tx('2026-01-02', 200, 'TFSA', 'Invest'),
      tx('2026-01-05', 150, 'Grocery'),
      tx('2026-01-12', 30, 'Grocery'),
      tx('2026-01-16', 2000, 'Salary', '', 'Income'),
      tx('2026-01-19', 50, 'Grocery'),
      tx('2026-02-02', 25, 'Grocery'),
      tx('2025-10-10', 60, 'Hydro', 'Fixed'), tx('2025-11-10', 90, 'Hydro', 'Fixed'), tx('2025-12-10', 120, 'Hydro', 'Fixed'),
    ],
  });

  test('a calendar month adds up spending, bills, investing and income', () => {
    const m = engine.month(1);
    assert.equal(m.days, 31);
    assert.equal(m.variableSpent, 230);
    assert.equal(m.variableTarget, 70 * 31 / 7);
    assert.equal(m.income, 2000);
    assert.equal(m.fixed, 1000);
    assert.equal(m.invest, 200);
    assert.equal(m.net, 2000 - 230 - 1000 - 200);
    assert.equal(m.count, 6);
    assert.equal(m.daily[4], 150);
  });

  test('a month can stop at a day', () => {
    const m = engine.month(1, 2026, '2026-01-12');
    assert.equal(m.variableSpent, 180);
    assert.equal(m.count, 5);
  });

  test('monthly cash flow', () => {
    const [jan, feb] = engine.monthly();
    assert.deepEqual(jan, { month: 1, income: 2000, variable: 230, fixed: 1000, invest: 200 });
    assert.equal(feb.variable, 25);
  });

  test('plans: biweekly income is counted once per payday', () => {
    const p = engine.monthVsPlan('2026-01');
    assert.deepEqual(p.income, { plan: 6000, actual: 2000 });
    assert.deepEqual(p.fixed, { plan: 1000 + 90, actual: 1000 });
  });

  test('a bill that varies uses the average of its last 3 months', () => {
    assert.equal(engine.typical('Hydro', '2026-01'), 90);
    assert.equal(engine.typical('Hydro', '2025-10'), 0);
  });

  test('totals by category, largest first', () => {
    assert.deepEqual(engine.totalsBy((t) => t.expenseType === 'Variable'), [{ category: 'Grocery', amount: 255 }]);
  });
});
