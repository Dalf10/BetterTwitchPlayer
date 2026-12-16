// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import chat from '../../api/chat';
import helix from '../../api/helix';
import login from '../../api/auth/login';
import callback from '../../api/auth/callback';
import me from '../../api/auth/me';
import { encryptSession, SESSION_COOKIE_NAME, OAUTH_STATE_COOKIE_NAME } from '../../api/_lib/twitch-helix';

const user = { id: '17', login:'viewer' };
const mock = vi.fn();
const response = data => new Response(JSON.stringify(data));
function res() {
  return {
    headers:{}, setHeader(k,v){this.headers[k]=v;},
    status(n){this.code=n;return this;}, json(data){this.payload=data;}, end(){}
  };
}
function request(canChat = true) {
  const token = encryptSession({canChat, user, accessToken:'stub',expiresAt:Date.now()+3600000});
  return {
    method:'POST',
    headers:{host:'example.test',origin:'https://example.test','content-type':'application/json',
      'x-btp-chat':'1', cookie:SESSION_COOKIE_NAME+'='+token},
    body:{broadcasterId:'81',message:'  ciao  ',sender_id:'99'}
  };
}
beforeEach(()=>{
  vi.stubEnv('TWITCH_CLIENT_ID','fixture');
  vi.stubEnv('TWITCH_CLIENT_SECRET','fixture-secret');
  vi.stubGlobal('fetch',mock.mockReset());
});
afterEach(()=>{ vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('requests chat permission on demand, returns to channel and keeps tokens on server',async()=>{
  const base = {method:'GET',headers:{host:'example.test'}};
  const normal=res(), write=res();
  login(base,normal);
  login({...base,query:{chat:'vega'}},write);
  expect(new URL(normal.headers.Location).searchParams.get('scope')).not.toContain('user:write:chat');
  const params=new URL(write.headers.Location).searchParams;
  expect(params.get('scope')).toContain('user:write:chat');
  const state=params.get('state');
  mock.mockResolvedValueOnce(response({access_token:'stub',scope:['user:write:chat']}))
    .mockResolvedValueOnce(response({data:[user]}));
  const result=res();
  await callback({...base,headers:{...base.headers,cookie:OAUTH_STATE_COOKIE_NAME+'='+state},query:{state,code:'fake'}},result);
  expect(result.headers.Location).toBe('/vega');
  const profile=res();
  await me({...base,headers:{cookie:result.headers['Set-Cookie'][0].split(';')[0]}},profile);
  expect(profile.payload.canChat).toBe(true);
  expect(JSON.stringify(profile.payload)).not.toContain('stub');
});

it('posts with authenticated sender and checks Twitch acceptance', async()=>{
  const result=res();
  mock.mockResolvedValueOnce(response({data:[{is_sent:true}]}));
  await chat(request(),result);
  expect(mock.mock.calls[0][0]).toBe('https://api.twitch.tv/helix/chat/messages');
  const options=mock.mock.calls[0][1];
  expect(options.method).toBe('POST');
  expect(JSON.parse(options.body)).toEqual({broadcaster_id:'81',sender_id:'17',message:'ciao'});
  expect(result.payload).toEqual({sent:true});
  mock.mockResolvedValueOnce(response({data:[{is_sent:false,drop_reason:{message:'Slow mode'}}]}));
  await chat(request(),result);
  expect(result.code).toBe(422);
  expect(result.payload.error).toBe('Slow mode');
});

it('rejects unauthorized, cross-origin or invalid sends before contacting Twitch',async()=>{
  const result=res(),req=request();
  await chat(request(false),result);
  expect(result.code).toBe(401);
  await chat({...req,headers:{...req.headers,origin:'https://elsewhere.test'}},result);
  expect(result.code).toBe(403);
  for(const message of ['   ','x'.repeat(501),'a\nb']){
    await chat({...req,body:{...req.body,message}},result);
    expect(result.code).toBe(400);
  }
  expect(mock).not.toHaveBeenCalled();
});

it('batches profile images and matches by user id',async()=>{
  mock.mockResolvedValueOnce(response({data:[{user_id:'1'},{user_id:'2'}]}))
    .mockResolvedValueOnce(response({data:[{id:'2',profile_image_url:'https://example.test/a'}]}));
  const result=res();
  await helix({...request(),method:'GET',query:{action:'followed-streams'}},result);
  expect(new URL(mock.mock.calls[1][0]).searchParams.getAll('id')).toEqual(['1','2']);
  expect(result.payload.streams.map(s=>s.profileImageUrl)).toEqual(['','https://example.test/a']);
});

it('uses channel badge artwork in preference to global artwork', async () => {
  const result = res();
  for (const scope of ['global','channel']) {
    mock.mockResolvedValueOnce(response({data:[{set_id:'subscriber',versions:[
      {id:'6',title:'6 mesi',image_url_2x:'https://example.test/'+scope}
    ]}]}));
  }
  await helix({...request(),method:'GET',query:{action:'badges',id:'81'}},result);
  expect(result.payload.badges['subscriber/6'].src).toBe('https://example.test/channel');
  expect(String(mock.mock.calls[1][0])).toContain('broadcaster_id=81');
});

it('matches profiles and categories by broadcaster id', async () => {
  const result = res();
  mock.mockResolvedValueOnce(response({data:[{id:'81',login:'a'},{id:'82',login:'b'}]}))
    .mockResolvedValueOnce(response({data:[{broadcaster_id:'82',game_name:'Adventure'}]}));
  await helix({...request(),method:'GET',query:{action:'profiles',logins:'a,b'}},result);
  expect(result.payload.profiles[1].game).toBe('Adventure');
  expect(result.payload.profiles[0].game).toBeUndefined();
});

it('batches viewer counts for live suggestions and preserves the channel order', async () => {
  const result = res();
  mock.mockResolvedValueOnce(response({data:[{id:'12',is_live:false},{id:'81',is_live:true}]}))
    .mockResolvedValueOnce(response({data:[]}))
    .mockResolvedValueOnce(response({data:[{user_id:'81',viewer_count:19,thumbnail_url:'https://demo.test/{width}'}]}));
  await helix({...request(),method:'GET',query:{action:'search',q:'vega',preview:'1'}},result);
  expect(result.payload.channels[1].viewerCount).toBe(19);
  expect(result.payload.channels[1].previewUrl).toBe('https://demo.test/440');
  expect(result.payload.channels[0].viewerCount).toBeUndefined();
  expect(new URL(mock.mock.calls[2][0]).searchParams.getAll('user_id')).toEqual(['81']);
});
