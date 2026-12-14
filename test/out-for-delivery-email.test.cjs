const assert = require('node:assert/strict');
const test = require('node:test');
const { outForDeliveryMessage } = require('../server.cjs');

test('out-for-delivery message includes tracking and every available product image', () => {
  const message = outForDeliveryMessage('order-1', {
    customer: { name: 'A Buyer' }, trackingId: '  TRACK-A9  ', pricing: { total: 1500 },
    items: [
      { name: 'First Tee', image: 'https://images.example/first.jpg', quantity: 1, price: 700 },
      { name: 'Second Tee', image: 'https://images.example/second.jpg', quantity: 2, price: 400 },
      { name: 'No Image Item', quantity: 1, price: 0 },
    ],
  }, 'https://images.example/logo.png');
  assert.equal(message.subject, 'Your VARATAAA Order Is Out for Delivery! 🚚');
  assert.match(message.html, /<img src="https:\/\/images\.example\/logo\.png" alt="VARATAAA"/);
  assert.match(message.html, /TRACK-A9/);
  assert.match(message.html, /https:\/\/images\.example\/first\.jpg/);
  assert.match(message.html, /https:\/\/images\.example\/second\.jpg/);
  assert.match(message.html, /alt="First Tee"/);
  assert.match(message.html, /No Image Item/);
  assert.match(message.html, /href="https:\/\/franchexpress\.com\/courier-tracking\/" target="_blank"/);
  assert.match(message.html, />Track Order<\/a>/);
  assert.match(message.text, /Courier Partner: FranchExpress/);
});

test('out-for-delivery tracking ID is selectable and has no copy control', () => {
  const message = outForDeliveryMessage('order-2', {
    customer: { name: 'A Buyer' }, trackingId: '  TRACK-A9  ', pricing: { total: 1500 }, items: [],
  });
  assert.match(message.html, /user-select:all/);
  assert.match(message.html, />  TRACK-A9  <\/p>/);
  assert.doesNotMatch(message.html, />COPY<\/a>/);
  assert.doesNotMatch(message.html, /copy-tracking/);
  assert.doesNotMatch(message.html, /onclick=/i);
  assert.doesNotMatch(message.html, /javascript:/i);
});

test('out-for-delivery tracking ID is HTML-escaped without changing the saved value', () => {
  const message = outForDeliveryMessage('order-4', {
    customer: { name: 'A Buyer' }, trackingId: 'A&B<C>', pricing: { total: 1500 }, items: [],
  });
  assert.match(message.html, /A&amp;B&lt;C&gt;/);
  assert.doesNotMatch(message.html, /A&B<C>/);
  assert.match(message.text, /Tracking ID: A&B<C>/);
});
