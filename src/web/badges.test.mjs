// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { parseIrcPrivmsg } from '../content/twitch-irc-chat';

it('keeps IRC badge keys in both the extension and the built web sidebar', async () => {
  // Use the real --web build with an isolated entry point so tests never replace dist-web.
  const cwd = mkdtempSync(join(tmpdir(), 'btp-badges-'));
  const log = document.createElement('div');
  log.id = 'messages';
  document.body.append(log);
  try {
    const dir = join(cwd, 'src/web');
    mkdirSync(dir, {recursive:true});
    for (const asset of ['index.html','web.css','profile.css','categories.css','design-system.css','manifest.webmanifest','sw.js']) {
      writeFileSync(join(dir,asset), '');
    }
    const source = file => JSON.stringify(resolve('src',file));
    writeFileSync(join(dir,'main.ts'), `
      import { parseIrcPrivmsg } from ${source('content/twitch-irc-chat.ts')};
      import { ChatHistorySync } from ${source('content/chat-history.ts')};
      import { appendMessage } from ${source('web/shell.ts')};
      const history = new ChatHistorySync({
        onEmit(message) {
          appendMessage(message, catalog);
          globalThis.overlayBadges = message.badges;
        },
        onClear() {}
      });
      history.recordLiveMessage(parseIrcPrivmsg(line));
    `);
    execFileSync(process.execPath, [resolve('build.mjs'),'--web'], {cwd});
    const line = '@badges=moderator/1,subscriber/6;display-name=Ada :ada!ada@host PRIVMSG #demo :Ciao';
    const catalog = Promise.resolve({
      'moderator/1': {alt:'Mod',src:'https://example.test/mod'},
      'subscriber/6': {alt:'6 mesi',src:'https://example.test/sub'},
    });
    const context = {document,Image,line,catalog};
    runInNewContext(readFileSync(join(cwd,'dist-web/app.js'),'utf8'), context);
    await catalog;
    await Promise.resolve();
    expect([...log.querySelectorAll('img')].map(img => img.alt)).toEqual(['Mod','6 mesi']);
    expect(log.querySelector('img + img + b')?.textContent.trim()).toBe('Ada');
    expect(context.overlayBadges).toEqual([]);
    expect(parseIrcPrivmsg(line).badgeKeys).toEqual(['moderator/1','subscriber/6']);
  } finally {
    log.remove();
    rmSync(cwd,{recursive:true,force:true});
  }
});
