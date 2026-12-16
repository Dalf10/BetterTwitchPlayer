import {it,expect} from 'vitest';
import {ordered} from './search-order';
import type {HelixSearchChannelItem} from './twitch-client';

it('keeps offline channels last and missing viewers distinct from zero', () => {
  const channels = [
    {displayName:'Ada',isLive:false},
    {displayName:'Bea',isLive:true,startedAt:'2026-03-01'},
    {displayName:'Zoe',isLive:true,viewerCount:0,startedAt:'2026-03-02'},
    {displayName:'Eva',isLive:true,viewerCount:100,startedAt:'2026-03-03'},
  ] as HelixSearchChannelItem[];
  const names = (order:string) => ordered(channels,order).map(ch => ch.displayName).join();
  expect(names('high')).toBe('Eva,Zoe,Bea,Ada');
  expect(names('low')).toBe('Zoe,Eva,Bea,Ada');
  expect(names('name')).toBe('Ada,Bea,Eva,Zoe');
  expect(names('new')).toBe('Eva,Zoe,Bea,Ada');
  expect(names('old')).toBe('Bea,Zoe,Eva,Ada');
  expect(names('default')).toBe('Ada,Bea,Zoe,Eva');
});
