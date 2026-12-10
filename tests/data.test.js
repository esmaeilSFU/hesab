import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { starterSnapshot, toCSV, importCSV, toBackup, fromBackup } from '../data.js';
import { esc } from '../format.js';

const empty = () => ({ year: 2026, categories: [{ name: 'Grocery', type: 'Expense', expenseType: 'Variable', order: 1 }], budget: [], transactions: [] });

describe('starter budget', () => {
  test('every weekly budget belongs to a spending category', () => {
    const s = starterSnapshot();
    const names = new Set(s.categories.filter((c) => c.expenseType === 'Variable').map((c) => c.name));
    for (const b of s.budget) assert.ok(names.has(b.category), b.category);
    assert.equal(new Set(s.categories.map((c) => c.name)).size, s.categories.length, 'category names are unique');
  });
});

describe('CSV', () => {
  test('export quotes commas, quotes and new lines', () => {
    const s = empty();
    s.transactions.push({ date: '2026-01-02', amount: 5, category: 'Grocery', type: 'Expense', expenseType: 'Variable', note: 'milk, "2%"\nand eggs' });
    assert.equal(toCSV(s).split('\n')[1], '2026-01-02,5,Grocery,Expense,Variable,"milk, ""2%""');
  });

  test('export then import gives the same entries', () => {
    const a = empty();
    a.transactions.push(
      { date: '2026-01-02', amount: 12.5, category: 'Grocery', type: 'Expense', expenseType: 'Variable', note: 'a, b' },
      { date: '2026-01-03', amount: 2000, category: 'Salary', type: 'Income', expenseType: '', note: '' },
    );
    const b = empty();
    assert.equal(importCSV(b, toCSV(a)), 2);
    assert.deepEqual(b.transactions.map(({ date, amount, category, note }) => [date, amount, category, note]),
      [['2026-01-02', 12.5, 'Grocery', 'a, b'], ['2026-01-03', 2000, 'Salary', '']]);
    assert.equal(b.categories.find((c) => c.name === 'Salary').type, 'Income');
  });

  test('importing the same file twice adds nothing the second time', () => {
    const s = empty(), csv = 'Date,Amount,Category\n2026-01-02,5,Grocery\n';
    assert.equal(importCSV(s, csv), 1);
    assert.equal(importCSV(s, csv), 0);
  });

  test('accepts US dates, dollar signs, CRLF and any column order', () => {
    const s = empty();
    assert.equal(importCSV(s, 'Note,Category,Amount,Date\r\nx,grocery,"$1,234.50",1/5/2026\r\n'), 1);
    assert.deepEqual(s.transactions[0].date, '2026-01-05');
    assert.equal(s.transactions[0].amount, 1234.5);
    assert.equal(s.transactions[0].category, 'Grocery', 'matches an existing category case-insensitively');
  });

  test('new categories get Fixed, Invest or Variable from the Expense Type column', () => {
    const s = empty();
    importCSV(s, 'Date,Amount,Category,Type,Expense Type\n2026-01-01,1,Rent,Expense,Fixed\n2026-01-01,1,TFSA,Expense,Invest\n2026-01-01,1,Books,Expense,\n');
    const kind = (n) => s.categories.find((c) => c.name === n).expenseType;
    assert.deepEqual([kind('Rent'), kind('TFSA'), kind('Books')], ['Fixed', 'Invest', 'Variable']);
  });

  test('skips rows with no date, no category or an amount of zero', () => {
    const s = empty();
    assert.equal(importCSV(s, 'Date,Amount,Category\n,5,Grocery\n2026-01-01,0,Grocery\n2026-01-01,5,\nbad,5,Grocery\n'), 0);
  });

  test('rejects files without the needed columns', () => {
    assert.throws(() => importCSV(empty(), 'Date,Amount\n2026-01-01,5\n'), /Date, Amount and Category/);
    assert.throws(() => importCSV(empty(), 'Date,Amount,Category\n'), /no rows/);
  });
});

describe('full backup', () => {
  test('backup then restore keeps categories, budgets and entries', () => {
    const s = empty();
    s.budget.push({ category: 'Grocery', weeklyTarget: 100, monthlyPlan: 0, repeat: '' });
    s.transactions.push({ row: 7, id: 'abc', timestamp: '2026-01-02T10:00:00.000Z', date: '2026-01-02', amount: 5, category: 'Grocery', type: 'Expense', expenseType: 'Variable', note: 'n' });
    const back = fromBackup(toBackup(s));
    assert.deepEqual(back.categories, s.categories);
    assert.deepEqual(back.budget, s.budget);
    assert.equal(back.transactions.length, 1);
    assert.equal(back.transactions[0].id, 'abc');
    assert.equal(back.transactions[0].amount, 5);
  });

  test('a backup keeps shopping lists', () => {
    assert.deepEqual(JSON.parse(toBackup(empty(), [{ name: 'Costco' }])).data.lists, [{ name: 'Costco' }]);
  });

  test('rejects files that are not Hesab backups', () => {
    assert.throws(() => fromBackup('not json'), /not a Hesab backup/);
    assert.throws(() => fromBackup('{"app":"other","data":{}}'), /not a Hesab backup/);
    assert.throws(() => fromBackup('{"app":"hesab","data":{"categories":[]}}'), /not a Hesab backup/);
  });

  test('drops broken entries and negative budgets', () => {
    const text = JSON.stringify({ app: 'hesab', data: {
      categories: [{ name: 'Grocery' }], budget: [{ category: 'Grocery', weeklyTarget: -5 }],
      transactions: [null, { date: '2026-01-01', amount: -3 }, { date: '', amount: 3 }, { date: '2026-01-01', amount: '4' }],
    } });
    const back = fromBackup(text);
    assert.equal(back.budget[0].weeklyTarget, 0);
    assert.equal(back.transactions.length, 1);
    assert.equal(back.transactions[0].amount, 4);
  });
});

describe('HTML escaping', () => {
  test('esc makes text safe to put in HTML', () => {
    assert.equal(esc('<img src=x onerror="a">&\''), '&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;');
    assert.equal(esc(null), '');
  });
});
