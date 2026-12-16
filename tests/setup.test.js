import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { num, emptyAnswers, billNames, suggestSpending, spending, totals, monthlyIncome, buildSnapshot } from '../setup.js';
import { Engine } from '../engine.js';

const answers = (o = {}) => { const e = emptyAnswers(); return { ...e, ...o, pay: { ...e.pay, ...o.pay }, savings: { ...e.savings, ...o.savings } }; };
const plan = (s, name) => s.budget.find((b) => b.category === name);
const names = (s) => s.categories.map((c) => c.name);

describe('setup: reading the answers', () => {
  test('amounts in the ways people type them', () => {
    assert.equal(num('$1,200.50'), 1200.5);
    assert.equal(num('۱۲۰۰'), 1200);
    assert.equal(num('٣٥٠'), 350);
    for (const v of ['', null, 'abc', '-5']) assert.equal(num(v), 0);
  });
  test('pay is turned into a monthly amount', () => {
    const m = (every) => Math.round(monthlyIncome(answers({ pay: { amount: '1200', every } })));
    assert.deepEqual(['w1', 'w2', 'half', 'month', 'varies'].map(m), [5200, 2600, 2400, 1200, 1200]);
  });
  test('only asks about what applies', () => {
    const b = billNames(answers({ home: 'own', travel: 'transit', kids: 'yes' }));
    assert.ok(b.includes('Mortgage') && b.includes('Childcare'));
    assert.ok(!b.includes('Rent') && !b.includes('Car Payment'));
    assert.ok(!('Gas' in suggestSpending(answers({ travel: 'transit' }))));
  });
});

describe('setup: suggestions', () => {
  test('fit inside what is left after bills and savings', () => {
    const a = answers({ pay: { amount: '3000', every: 'month' }, bills: { Rent: { amount: '1500' } }, savings: { amount: '200' } });
    assert.ok(totals(a).left >= 0);
  });
  test('a typed amount wins over the suggestion, including zero', () => {
    const s = spending(answers({ spend: { Grocery: '210', Gifts: '0' } }));
    assert.equal(s.Grocery, 210);
    assert.equal(s.Gifts, 0);
  });
});

describe('setup: the finished budget', () => {
  const today = '2026-12-16';
  test('uses the answers for targets, bills, savings and income', () => {
    const s = buildSnapshot(answers({
      pay: { amount: '2000', every: 'w2', date: '2026-12-18' }, other: '100', savings: { amount: '400', day: '1' },
      bills: { Rent: { amount: '1800', day: '1' }, Phone: { amount: '50' } }, spend: { Grocery: '180' },
      moreBills: [{ name: 'Gym', amount: '40', day: '5' }], moreSpend: [{ name: 'Pets', amount: '20' }],
    }), today);
    assert.equal(plan(s, 'Grocery').weeklyTarget, 180);
    assert.deepEqual(plan(s, 'Rent'), { category: 'Rent', weeklyTarget: 0, monthlyPlan: 1800, repeat: '1 since 2026-12' });
    assert.equal(plan(s, 'Phone').repeat, '');
    assert.equal(plan(s, 'Salary').repeat, '2w from 2026-12-18');
    assert.ok(names(s).includes('Gym') && names(s).includes('Pets') && !names(s).includes('Internet'));
    const month = new Engine(s).monthVsPlan('2027-02'); // paydays on the 12th and 26th
    assert.equal(month.income.plan, 4100);
    assert.equal(month.fixed.plan, 1890);
    assert.equal(month.invest.plan, 400);
  });
  test('a payday in the past moves to the next one', () => {
    const repeat = (every, date) => plan(buildSnapshot(answers({ pay: { amount: '900', every, date } }), today), 'Salary').repeat;
    assert.equal(repeat('w2', '2026-12-04'), '2w from 2026-12-18');
    assert.equal(repeat('w1', today), '1w from 2026-12-16');
  });
  test('no payday: the plan is the monthly equivalent', () => {
    const p = plan(buildSnapshot(answers({ pay: { amount: '1200', every: 'w2' } }), today), 'Salary');
    assert.equal(p.monthlyPlan, 2600);
    assert.equal(p.repeat, '');
  });
  test('twice a month is two pays', () => {
    const s = buildSnapshot(answers({ pay: { amount: '1500', every: 'half' } }), today);
    assert.equal(new Engine(s).monthVsPlan('2027-01').income.plan, 3000);
  });
  test('with no answers it is still a usable budget, with no repeated names', () => {
    const s = buildSnapshot(answers({ moreSpend: [{ name: 'grocery', amount: '10' }] }), today);
    const lower = names(s).map((n) => n.toLowerCase());
    assert.equal(new Set(lower).size, lower.length);
    assert.ok(names(s).includes('Rent') && names(s).includes('Salary'));
    assert.ok(new Engine(s).weeklyTargetTotal > 0);
  });
});
