import assert from 'node:assert/strict';
import test from 'node:test';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { websiteHost, homepageText, readPublicHomepage, downloadHomepage } from './homepage.js';

test('homepage import keeps just the public domain',()=>{
  assert.equal(websiteHost(' https://WWw.Daybreak.Coffee/store?customer=secret#email '),'www.daybreak.coffee');
  assert.equal(websiteHost('daybreak.coffee'),'daybreak.coffee');
  assert.equal(websiteHost('http://roast.co.uk/'),'roast.co.uk');
  for (const bad of [null,'',{},['studio.com'],'/studio.com','ftp://studio.com','user@daybreak.coffee','https://foo:bar@studio.com',
    'https://studio.com:9977','127.0.0.1','[::1]','localhost','store.internal','name.local','bad-.company','invalid.\ncom']) {
    assert.equal(websiteHost(bad),undefined,String(bad));
  }
});

test('visible page text keeps offer terms and drops scripts, navigation, forms and hidden content',()=>{
  const result=homepageText(`<!doctype html><html><head><title>Daybreak</title>
    <meta name="description" content="Coffee &amp; buns."><meta property="og:description" content="Coffee &amp; buns.">
    <script>window.offer="Free"</script><style>Private</style></head>
    <body><nav>Order here</nav><div aria-hidden="true">Wrong <b>offer</b></div>
    <p>Get <strong>one</strong> bun for &dollar;1. <span>One per guest.</span></p>
    <div hidden>Old prices</div><form>Subscribe <input value="example"></form>
    <footer>Open daily at six.</footer></body></html>`);
  assert.equal(result,'Daybreak\nCoffee & buns.\nGet one bun for $1. One per guest.\nOpen daily at six.');
  const big=homepageText(Array.from({length:30},(_,i)=>'<p>'+i+' '+'x'.repeat(600)+' terms.</p>').join(''));
  assert.ok(big.length<=12000 && big.endsWith('terms.'));
  assert.throws(()=>homepageText('<div>'.repeat(260)));
});

test('public import checks all DNS results and revalidates the one permitted www alias',async()=>{
  const calls=[];
  const lookup=async host=>{calls.push(host);return ['93.184.216.34'];};
  const download=async(host,address,signal)=>{
    assert.equal(address,'93.184.216.34');
    assert.ok(signal instanceof AbortSignal);
    return host==='shop.com'?{redirect:'https://www.shop.com/'}:{html:'<p>Open 7 days.</p>'};
  };
  assert.deepEqual(await readPublicHomepage('shop.com',{lookup,download}),{text:'Open 7 days.',url:'https://www.shop.com/'});
  assert.deepEqual(calls,['shop.com','www.shop.com']);
  for (const redirect of ['http://www.shop.com/','https://elsewhere.com/','https://www.shop.com/other','https://www.shop.com/?email=user','https://www.shop.com:80/']) {
    await assert.rejects(readPublicHomepage('shop.com',{lookup,download:async()=>({redirect})}));
  }
  for (const value of ['::1','10.1.1.1','172.16.1.1','127.0.0.1','169.254.169.254','192.168.1.1','198.18.0.1','192.0.2.4','100.64.0.1','0.0.0.0','255.255.255.255']) {
    let connections=0;
    await assert.rejects(readPublicHomepage('shop.com',{lookup:async()=>['93.184.216.34',value],download:async()=>{connections++;}}));
    assert.equal(connections,0);
  }
  let hits=0;
  await assert.rejects(readPublicHomepage('shop.com',{
    lookup:async host=>[host==='shop.com'?'93.184.216.34':'10.0.0.1'],
    download:async()=>{ hits++; return {redirect:'https://www.shop.com/'}; }
  }));
  assert.equal(hits,1);
});

test('HTTPS download pins the IP, sends a clean domain and bounds streamed HTML',async()=>{
  function mock(headers,parts,statusCode=200) {
    return downloadHomepage('shop.com','93.184.216.34',AbortSignal.timeout(1000),(options,respond)=>{
      assert.equal(options.servername,'shop.com');
      assert.equal(options.hostname,'93.184.216.34');
      assert.equal(options.headers.Host,'shop.com');
      assert.equal(options.agent,false);
      assert.equal(options.path,'/');
      assert.deepEqual(Object.keys(options.headers).sort(),['Accept','Accept-Encoding','Host','User-Agent']);
      const stream=Readable.from(parts);
      stream.headers={'content-type':'text/html; charset=utf-8',...headers};
      stream.statusCode=statusCode;
      queueMicrotask(()=>respond(stream));
      return new EventEmitter();
    });
  }
  assert.deepEqual(await mock({},[Buffer.from('Hello')]),{html:'Hello'});
  assert.deepEqual(await mock({location:'https://www.shop.com/'},[],301),{redirect:'https://www.shop.com/'});
  await assert.rejects(mock({'content-type':'image/png'},[]));
  await assert.rejects(mock({'content-length':'1048577'},[]));
  await assert.rejects(mock({'content-encoding':'gzip'},[]));
  await assert.rejects(mock({},[Buffer.alloc(900000),Buffer.alloc(150000)]));
  await assert.rejects(mock({},[],403));
});
