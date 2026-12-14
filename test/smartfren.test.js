'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sf = require('../smartfren');

test('normalizePackage membersihkan deskripsi dan benefit detail live', () => {
  const benefits = [
    { benefitName: 'Internet', benefitValue: '10GB' },
    { benefitName: ' internet ', benefitValue: '10GB' },
    { benefitName: '', benefitValue: 'Kosong' },
    { benefitName: 'Nelpon', benefitValue: '' },
    ...Array.from({ length: 7 }, (_, i) => ({
      benefitName: `Benefit ${i + 1}`,
      benefitValue: `<b>Nilai ${i + 1}</b>`,
    })),
  ];
  const pkg = sf.normalizePackage(
    {
      PackID: 'DETAIL1',
      PackName: 'Paket Detail',
      price: 40000,
      desc: '<p>Kuota &amp; nelpon&nbsp;<strong>sepuasnya</strong>.</p><script>jahat()</script>',
      benefits,
      tncPackage: 'javascript:alert(1)',
      tnc: [{ url: 'https://example.com/syarat' }],
      isRecurringPaggr: 'true',
    },
    'Internet',
    'Unlimited',
  );

  assert.equal(pkg.description, 'Kuota & nelpon sepuasnya.');
  assert.equal(pkg.benefits.length, 6);
  assert.deepEqual(pkg.benefits[0], { label: 'Internet', value: '10GB' });
  assert.deepEqual(pkg.benefits[1], { label: 'Benefit 1', value: 'Nilai 1' });
  assert.equal(pkg.tncUrl, 'https://example.com/syarat');
  assert.equal(pkg.recurring, true);

  const fallback = sf.normalizePackage({
    PackID: 'DETAIL2',
    PackName: 'Paket HTML',
    price: 10000,
    descHtml: '<div>Baris satu<br>Baris &quot;dua&quot; &#8212; selesai</div>',
    isRecurringPaggr: false,
  });
  assert.equal(fallback.description, 'Baris satu Baris "dua" — selesai');
  assert.deepEqual(fallback.benefits, []);
  assert.equal(fallback.tncUrl, null);
  assert.equal(fallback.recurring, false);

  const long = sf.normalizePackage({
    PackID: 'DETAIL3',
    PackName: 'Paket Panjang',
    price: 10000,
    desc: 'a'.repeat(700),
  });
  assert.equal(long.description.length, 600);
});
