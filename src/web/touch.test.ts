// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../shared/constants';
import { PlayerUI } from '../ui/player-ui';
import { enhanceControls } from './touch';
import { appendMessage } from './shell';

let ui: PlayerUI | undefined;
afterEach(() => {
  ui?.destroy();
  ui = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

function mount() {
  const host = document.createElement('div');
  document.body.append(host);
  const seek = vi.fn(), play = vi.fn(), minimize = vi.fn(), setPlaybackRate = vi.fn();
  ui = new PlayerUI(host, {
    onTogglePlay: play, onSeekEpoch: vi.fn(), onSeekRelative: seek,
    onGoLive: vi.fn(), onVolumeChange: vi.fn(), onMuteToggle: vi.fn(),
    onSpeedChange: vi.fn(), onQualityChange: vi.fn(), onBufferProfileChange: vi.fn(),
    onStatsToggle: vi.fn(), onPipToggle: vi.fn(), onSettingsPatch: vi.fn(),
    onTheaterToggle: vi.fn(), onRetry: vi.fn()
  }, {...DEFAULT_SETTINGS});
  const shadow = host.shadowRoot!;
  const video = ui.getVideoElement();
  enhanceControls(shadow,{setPlaybackRate},video,minimize);
  const surface = shadow.querySelector<HTMLElement>('.btp-click-surface')!;
  vi.spyOn(surface,'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,390,220));
  function down(x: number) {
    surface.dispatchEvent(Object.assign(new MouseEvent('pointerdown', {
      clientX:x,clientY:20,bubbles:true
    }), {pointerType:'touch'}));
  }
  function up(y = 20) {
    // jsdom does not dispatch the onpointerup property.
    surface.onpointerup!.call(surface,new MouseEvent('pointerup',{clientY:y}) as PointerEvent);
    surface.click();
  }
  return {down,up,seek,play,minimize,setPlaybackRate,shadow,video};
}

it('routes double taps to the existing seek buttons without pausing', () => {
  const {down,up,seek,play} = mount();
  for (const x of [30,30,330,330]) { down(x); up(); }
  expect(seek.mock.calls).toEqual([[-10],[10]]);
  expect(play).not.toHaveBeenCalled();
});

it('restores speed after a hold and distinguishes a downward swipe', () => {
  vi.useFakeTimers();
  const {down,up,setPlaybackRate,minimize,video} = mount();
  Object.defineProperty(video,'paused',{value:false});
  video.playbackRate = 1.25;
  down(90);
  vi.advanceTimersByTime(500);
  up();
  expect(setPlaybackRate.mock.calls).toEqual([[2],[1.25]]);
  down(90);
  up(140);
  expect(minimize).toHaveBeenCalledTimes(1);
});

it('renders chat as text and bounds the sidebar history', () => {
  const log = document.createElement('div');
  log.id = 'messages';
  document.body.append(log);
  for (let i=0;i<155;i++) appendMessage({
    id:String(i),timestampMs:i,author:'Viewer',authorColor:'#ffffff',badges:[],
    fragments:[{type:'text',text:'<script>hello</script>'}]
  });
  expect(log.children).toHaveLength(150);
  expect(log.querySelector('script')).toBeNull();
  expect(log.textContent).toContain('<script>hello</script>');
});

it('inserts resolved badges before the author only in the chat log',async () => {
  const log = document.createElement('div');
  log.id = 'messages';
  document.body.append(log);
  appendMessage({id:'m',timestampMs:1,author:'Viewer',authorColor:'#fff',badges:[],
    badgeKeys:['missing/2','moderator/1'],fragments:[{type:'text',text:'Hi'}]},
    Promise.resolve({'moderator/1':{src:'https://example.test/mod',alt:'Moderatore'}}));
  await Promise.resolve();
  await Promise.resolve();
  expect(log.querySelector('img + b')?.textContent?.trim()).toBe('Viewer');
  expect(log.querySelector('img')?.alt).toBe('Moderatore');
});
