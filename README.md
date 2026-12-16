# Better Twitch Player

Estensione **Manifest V3** per **Google Chrome** e **Opera GX** che sostituisce il player pesante di Twitch con un player HLS leggero basato su `hls.js` + `<video>` nativo, pensato per live e VOD con zero lag, rewind istantaneo, anti-ad backup stream, chat su schermo con emote 7TV sincronizzata col rewind e temi colore personalizzabili.

---

## Player condiviso

Il player di questo repository è la fonte di verità per l'estensione Chrome/Opera GX e per la web app. Entrambe le applicazioni istanziano lo stesso motore `HlsDvrEngine` e la stessa interfaccia `PlayerUI`. Le modifiche alla riproduzione e alla diagnostica vanno implementate una sola volta nel codice condiviso e verificate su entrambe le piattaforme.

I punti di ingresso sono `src/content/index.ts` e `src/web/main.ts`. Gli adattamenti di piattaforma, come storage e proxy CORS, passano per `src/platform/bridge.ts`. Il motore contiene anche accorgimenti specifici per l'avvio sul web. Per compilare entrambe le versioni usare `npm run build:all` (cartelle `dist` e `dist-web`).

### Diagnostica live

Con **S** si confrontano il buffer contiguo di `video.buffered` e quello stimato da hls.js. La latenza PDT è la differenza in secondi tra orologio locale e `hls.playingDate`. Un valore negativo indica un timestamp futuro rispetto al PC. La latenza HLS è la stima di hls.js rispetto alla playlist. Δ sync positivo indica che la riproduzione è avanti rispetto a `liveSyncPosition`. Il trattino indica un dato assente o non applicabile.

All'avvio di una live il motore raccoglie campioni ogni 250 ms ed eventi per 30 secondi, anche a pannello chiuso. Nella console della pagina filtrare per `[BTP startup]` e copiare il JSON emesso alla fine o alla chiusura anticipata. I tempi `ms` sono relativi all'avvio HLS, gli altri tempi sono in secondi. `seek` misura lo spostamento richiesto dall'allineamento Ultra-Low. I contatori `waiting` e `stalled` includono il caricamento iniziale e da soli non dimostrano un'interruzione visibile. Il riepilogo distingue le attese dopo il primo playing (rebufferMs) da una eventuale attesa ancora in corso (openWaitMs). Ogni campione indica lo stato di Ad Swap e della disattivazione del prefetch. I dati restano locali.

In Ultra-Low il player attende 1,5 s di buffer contiguo anche durante Ad Swap. Dopo 2,5 s dal primo segnale di disponibilità può partire con meno buffer (startup-timeout). Il seek iniziale lascia almeno 1,25 s di riserva.

In Ultra-Low il recupero del ritardo è affidato allo snap di sicurezza del player (`safety-snap`). La stima della latenza HLS non fa scattare un salto automatico. Se la posizione esce dalla finestra live, hls.js può riallinearsi su dati già disponibili. La protezione a buffer vuoto dipende dal metodo interno `synchronizeToLiveEdge` e va verificata agli aggiornamenti di hls.js.

Nel riepilogo dei 30 secondi `seekRebufferMs` è il sottoinsieme di `rebufferMs` relativo alle attese durante un seek, anche manuale. `openWaitDuringSeek` segnala se l'attesa ancora in corso ha coinvolto un seek.

Le righe `playlist` includono `startSN`, `endSN` e il numero di prefetch promossi. `prefetch-transition` identifica il segmento tramite livello e numero di sequenza, senza URL. `reconciled: true` indica che il player ha riconciliato un cambio di URI di un prefetch durante il confronto tra playlist. I download usano gli URL reali. In caso di errore, `prefetch-paused` segnala la sospensione temporanea. Dopo tre aggiornamenti validi con sequenza finale crescente, `prefetch-retry` indica che il prossimo aggiornamento idoneo potrà usare di nuovo i prefetch.

Al ritorno dall'Ad Swap, `ad-return-align` registra il segmento originale scelto (`targetSN`), la fine del buffer (`boundary`), lo spostamento in secondi (`shift`) e la corrispondenza temporale (`matchedPdt`). `ad-return-buffered` indica dopo quanti millisecondi il segmento è entrato nel buffer. Dopo i primi 30 secondi gli eventi di passaggio compaiono separatamente in console con il filtro `[BTP ad-swap]`.

## Funzionalità principali

1. **Riproduzione Live & VOD Diretti Anti-Lag (`2K / 1440p` nativa inclusa)**
   - Sostituisce e neutralizza il `<video>` nativo di Twitch sia sulle **live** che direttamente sulle pagine **VOD** (`/videos/<id>` e `/<canale>/video/<id>`, incluso `?t=`).
   - Supporta codec `AV1`, `HEVC (h265)` e `H.264` per sbloccare la qualità nativa **2K (1440p)** dove disponibile.
   - 3 profili di buffer configurabili: **Ultra-Low Latency (~2s)**, **Bilanciato (~4s)** e **Smooth Anti-Lag (~6–8s, consigliato)**.

2. **Rewind Locale Istantaneo (Ring Buffer) + Timeline Ibrida Live-to-VOD**
   - Salva in RAM i segmenti HLS live (durata configurabile: **2 / 5 / 10 / 20 minuti**) per mettere in pausa, tornare indietro (`-10s` / `+10s` o drag sulla barra) e restare indietro senza salti al LIVE.
   - Se disponibile, aggancia automaticamente il VOD in registrazione per tornare indietro di ore a zero RAM, mantenendo sempre pronto il pulsante **TORNA LIVE**.

3. **Backup Stream Anti-Ad (stile TwitchAdSolutions)**
   - Toggle configurabile (**Backup stream anti-ad**): rileva le pubblicità cucite nel flusso HLS (`stitched-ad`) e passa automaticamente a uno stream pulito (`embed` / `popout` / `autoplay`) per la durata dello stacco.
   - Compatibile anche se hai già installato *TwitchAdSolutions* (Tampermonkey/uBlock).

4. **Chat su Schermo con Emote 7TV & Sincronizzazione Rewind**
   - Riceve i messaggi in tempo reale via IRC WebSocket + DOM Twitch (incluse emote Twitch e **7TV globali + del canale** tramite API 7TV v3).
   - **Sincronizzata col Rewind**: quando torni indietro nella live (o guardi un VOD), la chat live si ferma e sullo schermo scorrono esattamente i messaggi di quel preciso istante (recuperando automaticamente anche i commenti storici dal VOD se vai molto indietro).
   - **4 stili configurabili** (`Dissolvenza`, `Trasparente`, `Vetro / Glass`, `Scorrimento / Danmaku`) + posizione, opacità, dimensione testo, larghezza, durata dissolvenza e *Solo a schermo intero*.

5. **Combinazioni di Colore Personalizzabili**
   - Dal popup puoi scegliere tra 6 preset (`Twitch Viola`, `Cyber Neon`, `Crimson`, `Emerald`, `Amber Gold`, `Minimal Mono`) oppure un colore **Personalizzato** con color picker applicato in tempo reale sia al popup che ai controlli del player.

---

## Installazione su Chrome e Opera GX

1. Compila l'estensione (se non hai già la cartella `dist/`):
   ```powershell
   npm install
   npm run build
   ```
2. Apri `chrome://extensions` (Chrome) o `opera://extensions` (Opera GX).
3. Attiva la **Modalità sviluppatore** (*Developer mode*).
4. Clicca **Carica estensione non pacchettizzata** (*Load unpacked*) e seleziona `d:\RandomDev\better-twitch-player\dist`.

---

## Scorciatoie da tastiera

*(Disabilitate automaticamente quando stai scrivendo nella chat di Twitch.)*

| Tasto | Azione |
| :--- | :--- |
| `Spazio` / `K` | Play / Pausa |
| `←` / `J` | Indietro di 10 secondi |
| `→` / `L` | Avanti di 10 secondi |
| `↑` / `↓` | Volume ±5% |
| `,` / `.` | Velocità riproduzione |
| `M` | Muto / Riattiva audio |
| `C` | Mostra / Nascondi chat su schermo |
| `P` | Picture-in-Picture persistente |
| `F` | Schermo intero |
| `T` | Modalità Teatro |
| `S` | Mostra / Nascondi statistiche player |
