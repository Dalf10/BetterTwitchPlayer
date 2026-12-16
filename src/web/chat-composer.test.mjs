// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { ChatComposer } from './chat-composer';

const mock = vi.fn();
const user = {id:'1',login:'user'};
let composer,form,input;
function type(value) {
  input.value=value;
  input.dispatchEvent(new Event('input'));
}
function submit() {
  form.dispatchEvent(new Event('submit',{cancelable:true}));
}

beforeEach(()=>{
  vi.stubGlobal('fetch', mock.mockReset());
  const html = readFileSync('src/web/index.html','utf8');
  document.body.innerHTML = new DOMParser().parseFromString(html,'text/html')
    .querySelector('#chat-footer').outerHTML;
  composer=new ChatComposer();
  form=document.querySelector('#chat-form');
  input=document.querySelector('#chat-input');
});
afterEach(()=>{vi.unstubAllGlobals();document.body.replaceChildren();});

it('offers opt-in on a live channel, hides writing on VOD and without permission',()=>{
  expect(form.parentElement.hidden).toBe(true);
  composer.setLive('vega','81');
  expect(document.querySelector('#chat-login').getAttribute('href')).toBe('/api/auth/login?chat=vega');
  composer.setAuth({authenticated:true,user});
  expect(form.hidden).toBe(true);
  type('Ciao');
  submit();
  composer.setAuth({authenticated:true,user,canChat:true});
  expect(form.hidden).toBe(false);
  composer.setLive();
  type('Ciao');
  submit();
  expect(form.parentElement.hidden).toBe(true);
  expect(mock).not.toHaveBeenCalled();
});

it('does not send twice or clear a different channel draft',async()=>{
  let resolve;
  mock.mockReturnValueOnce(new Promise(done=>{resolve=done;}));
  composer.setAuth({authenticated:true,user,canChat:true});
  composer.setLive('vega','81');
  type(' Ciao ');
  submit();
  submit();
  expect(mock).toHaveBeenCalledTimes(1);
  const [url, options]=mock.mock.calls[0];
  expect(url).toBe('/api/chat');
  expect(options.method).toBe('POST');
  expect(JSON.parse(options.body)).toEqual({message:'Ciao',broadcasterId:'81'});
  composer.setLive('nova','222');
  expect(input.value).toBe('');
  type('Secondo');
  resolve(new Response(JSON.stringify({sent:true})));
  await new Promise(done=>setTimeout(done,10));
  expect(input.value).toBe('Secondo');
  expect(document.querySelector('#chat-status').textContent).toBe('');
});

it('retains the draft on rejection and clears it on a confirmed send',async()=>{
  composer.setAuth({authenticated:true,user,canChat:true});
  composer.setLive('vega','81');
  mock.mockResolvedValueOnce(new Response(JSON.stringify({error:'Slow mode'}),{status:422}))
    .mockResolvedValueOnce(new Response(JSON.stringify({sent:true})));
  type('Ciao');
  submit();
  await vi.waitFor(()=>expect(document.querySelector('#chat-status').textContent).toBe('Slow mode'));
  expect(input.value).toBe('Ciao');
  submit();
  await vi.waitFor(()=>expect(input.value).toBe(''));
});
