const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const chrome = process.env.CHROME_BIN;

test('Orders screen handles rapid input, pagination, export, refresh, walk-in and a real 429 response', { skip: !chrome && 'Set CHROME_BIN to run the browser fixture' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'varataaa-admin-'));
  try {
    const script = await require('esbuild').build({
      stdin: { contents: fixture, resolveDir: path.resolve(__dirname, '..'), loader: 'jsx' },
      bundle: true, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"development"' },
      plugins: [{ name: 'fixture-auth', setup(build) {
        build.onResolve({ filter: /^\.\/firebase$/ }, () => ({path:'auth', namespace:'fixture'}));
        build.onLoad({filter:/.*/, namespace:'fixture'}, () => ({contents:"export const auth={currentUser:{getIdToken:async()=> 'fixture'}}"}));
      }}],
    });
    const file = path.join(dir, 'screen.html');
    fs.writeFileSync(file, '<div id="root"></div><output></output><script>' + script.outputFiles[0].text.replaceAll('</script', '<\\/script') + '</script>');
    const { stdout } = await promisify(execFile)(chrome, ['--headless', '--disable-gpu', '--disable-background-networking',
      '--no-first-run', '--user-data-dir=' + path.join(dir,'profile'), '--virtual-time-budget=12000', '--dump-dom',pathToFileURL(file).href],
      { timeout: 35000, maxBuffer: 8000000, windowsHide: true });
    assert.equal(stdout.match(/<output[^>]*>([^<]*)<\/output>/)?.[1], 'passed', stdout.slice(-1000));
  } finally {
    fs.rmSync(dir, {recursive:true, force:true, maxRetries:5});
  }
});

const fixture = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {AdminOrders} from './src/components/AdminOrders';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let calls=0, limited=false, exported=false, paginate=false, created=0;
let deleted = false, pendingDismissed = false;
HTMLAnchorElement.prototype.click = () => { exported=true; };
window.fetch = async (url,init) => {
  if(init?.method === 'DELETE'){
    if(String(url).endsWith('/pending-fulfillment/fixture-pending')) pendingDismissed=true;
    else {check(String(url).endsWith('/orders/fixture-production'),'delete target');deleted=true;}
    return Response.json({success:true});
  }
  if(String(url).includes('/inventory')) return Response.json({success:true, products:[{productId:'fixture-product',name:'Fixture shirt',price:10,flags:{couple:false},sizes:{M:2}}]});
  if(String(url).includes('/walk-in')){
    const draft=JSON.parse(init.body);
    check(draft.items[0].quantity===1 && draft.payment.received,'walk-in payload');
    created++;
    return Response.json({success:true,orderId:'walk-fixture',order:{orderId:'walk-fixture',createdAt:'2025-01-01',items:[],pricing:{total:10},customer:draft.customer,shipping:draft.shipping,payment:draft.payment}});
  }
  calls++;
  if(limited) return Response.json({code:'rate_limited'}, {status:429,headers:{'Retry-After':'2'}});
  const status = new URL(url,'https://fixture.invalid').searchParams.get('status');
  const row = {orderId:'fixture-'+status,isPending:status==='pending',paymentStatus:'captured',customer:{name:'Fixture Customer',email:'person@example.invalid',phone:'5550001'},items:[],payment:{},pricing:{total:10},shipping:{},fulfillmentStatus:status};
  return Response.json({success:true,orders:(deleted && status==='production') || (pendingDismissed && status==='pending')?[]:[row],nextCursor:paginate && !String(url).includes('cursor=')?'fixture-next':null});
};
createRoot(document.querySelector('#root')).render(<React.StrictMode><AdminOrders /></React.StrictMode>);
function check(ok,msg){if(!ok) throw Error(msg);}
const button = name => { const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes(name) || b.getAttribute('aria-label')===name); check(b,'Missing button '+name); return b; };
async function run(){
  await sleep(600);
  check(calls===1 && document.body.innerText.includes('fixture-production'),'initial load '+calls);
  const select=document.querySelector('select');
  const choose=value=>{select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));};
  choose('out_for_delivery'); await sleep(250);
  check(document.body.innerText.includes('fixture-out_for_delivery'),'delivery filter');
  choose('production');choose('delivered'); await sleep(300);
  check(calls===3 && document.body.innerText.includes('fixture-delivered'),'rapid filters '+calls);
  check(!document.querySelector('[aria-label^="Delete order"]'),'delivered cannot be deleted');
  const search=document.querySelector('input[aria-label="Search orders"]');
  for(const value of ['fixture','person@','5550001']){
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(search,value);
    search.dispatchEvent(new Event('input',{bubbles:true}));await sleep(10);
    check(document.body.innerText.includes('fixture-delivered'),'local search');
  }
  button('Export as CSV').click(); await sleep(50);check(exported && calls===3,'reuse export');
  button('Create Order').click(); await sleep(50); check(document.querySelector('[role=dialog]'),'walk-in dialog');
  button('Close').click();await sleep(250);check(calls===3,'cancel refetched list');
  limited=true;button('Refresh').click();button('Refresh').click();await sleep(250);
  check(calls===4 && button('Refresh').disabled && document.body.innerText.includes('fixture-delivered'),'429 handling');
  await sleep(2500);check(calls===4 && !button('Refresh').disabled,'cooldown');
  limited=false;button('Refresh').click();await sleep(250);
  check(calls===5 && select.value==='delivered' && search.value==='5550001','retry preserves view');
  paginate=true;button('Refresh').click();await sleep(1100);
  check(calls===7,'search includes additional page');
  button('Create Order').click();await sleep(50);button('Fixture shirt').click();await sleep(30);
  const modal=document.querySelector('[role=dialog]');
  const size=modal.querySelector('select');size.value='M';size.dispatchEvent(new Event('change',{bubbles:true}));
  await sleep(20);button('Add item').click();await sleep(20);
  for(const [el,value] of [[[...modal.querySelectorAll('label')].find(l=>l.textContent.includes('Customer name')).querySelector('input'),'Fixture'],[modal.querySelector('textarea'),'Fixture address']]){
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
    el.dispatchEvent(new Event('input',{bubbles:true}));
  }
  modal.querySelector('input[type=checkbox]').click(); await sleep(30);button('Create walk-in order').click();await sleep(100);
  check(created===1 && document.body.innerText.includes('walk-fixture'),'walk-in receipt');
  button('Close').click();paginate=false;choose('production');await sleep(350);
  let confirmDelete=false;
  window.confirm=message=>{
    for(const detail of ['Fixture Customer','fixture-production','10','captured','cannot be undone']) check(message.includes(detail),'confirmation missing '+detail);
    return confirmDelete;
  };
  button('Delete order fixture-production').click();await sleep(30);check(!deleted,'cancelled deletion');
  confirmDelete=true;button('Delete order fixture-production').click();await sleep(350);
  check(deleted && !document.querySelector('[aria-label^="Delete order"]') && document.body.innerText.includes('permanently deleted'),'confirmed deletion');
  choose('pending');await sleep(350);
  check(button('Verify & Recover') && button('Delete pending order fixture-pending'),'pending actions visible');
  button('Delete pending order fixture-pending').click();await sleep(30);
  check(document.body.innerText.includes('Fixture Customer') && document.body.innerText.includes('Payment recovery continues'),'pending confirmation');
  button('Cancel').click();await sleep(30);check(!pendingDismissed,'pending cancel');
  button('Delete pending order fixture-pending').click();await sleep(30);button('Confirm Delete').click();await sleep(350);
  check(pendingDismissed && !document.querySelector('[aria-label="Delete pending order fixture-pending"]'),'pending dismissal');


}
run().then(()=>document.querySelector('output').textContent='passed').catch(e=>document.querySelector('output').textContent=e.message);
`;
