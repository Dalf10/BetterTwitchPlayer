# Better Twitch Player

Estensione **Manifest V3** per **Google Chrome** e **Opera GX** che sostituisce il player pesante di Twitch con un player HLS leggero basato su `hls.js` + `<video>` nativo, pensato per live e VOD con zero lag, rewind istantaneo, anti-ad backup stream, chat su schermo con emote 7TV sincronizzata col rewind e temi colore personalizzabili.

---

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
