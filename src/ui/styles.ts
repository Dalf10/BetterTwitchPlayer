/**
 * Self-contained CSS for the Better Twitch Player Shadow DOM UI.
 */
export const PLAYER_STYLES = `
:host {
  display: block;
  width: 100%;
  height: 100%;
}

:host(:fullscreen) {
  position: fixed !important;
  inset: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  max-width: none !important;
  max-height: none !important;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

.btp-root {
  --btp-accent: #9147ff;
  --btp-accent-hover: #772ce8;
  --btp-accent-soft: rgba(145, 71, 255, 0.25);
  --btp-accent-glow: rgba(145, 71, 255, 0.45);
  --btp-surface: #0e0e10;
  --btp-card: #18181b;
  width: 100%;
  height: 100%;
  background: #000;
  color: #efeff1;
  position: relative;
  overflow: hidden;
  user-select: none;
  -webkit-user-select: none;
  font-family: Inter, Roobert, "Helvetica Neue", Helvetica, Arial, sans-serif;
  font-size: 13px;
  line-height: 1.4;
}

.btp-root.btp-overlay-controls {
  background: transparent;
}

.btp-root.btp-overlay-controls * {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.btp-root.btp-fullscreen {
  width: 100%;
  height: 100%;
}

.btp-root.btp-fullscreen .btp-controls-bar {
  padding-left: max(14px, env(safe-area-inset-left));
  padding-right: max(14px, env(safe-area-inset-right));
  padding-bottom: max(10px, env(safe-area-inset-bottom));
}

.btp-root.btp-idle {
  cursor: none;
}

.btp-video-slot {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  z-index: 0;
}

::slotted(video),
.btp-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  display: block;
  object-fit: contain;
  background: #000;
  z-index: 0;
}

.btp-click-surface {
  position: absolute;
  inset: 0;
  z-index: 1;
}

/* Chat overlay layer */
.btp-chat-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 3;
  overflow: hidden;
}

.btp-chat-overlay {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 6px;
  pointer-events: none;
  max-width: calc(100% - 32px);
  overflow: hidden;
}

.btp-chat-overlay.btp-chat-hidden,
.btp-chat-overlay.btp-chat-style-off {
  display: none;
}

/* Anchored chat follows the same visibility state as the controls. */
.btp-root:is(.btp-idle, .locked) {
  --btp-chat-bottom: 0px;
}

.btp-chat-pos-bottom-right,
.btp-chat-pos-bottom-left,
.btp-chat-pos-right-column,
.btp-chat-pos-left-column {
  bottom: var(--btp-chat-bottom, 72px);
  transition: bottom 0.2s ease, max-height 0.2s ease;
}

.btp-chat-pos-bottom-right,
.btp-chat-pos-bottom-left {
  height: var(--btp-chat-height, 320px);
  max-height: calc(100% - 16px - var(--btp-chat-bottom, 72px));
}

.btp-chat-pos-bottom-right {
  top: auto;
  left: auto;
  right: 16px;
  width: min(var(--btp-chat-width, 340px), calc(100% - 32px));
  justify-content: flex-end;
  box-sizing: border-box;
}

.btp-chat-pos-bottom-left {
  top: auto;
  right: auto;
  left: 16px;
  width: min(var(--btp-chat-width, 340px), calc(100% - 32px));
  justify-content: flex-end;
  box-sizing: border-box;
}

.btp-chat-pos-top-right {
  bottom: auto;
  left: auto;
  right: 16px;
  top: 16px;
  width: min(var(--btp-chat-width, 340px), calc(100% - 32px));
  height: min(var(--btp-chat-height, 320px), calc(100% - 88px));
  max-height: calc(100% - 88px);
  box-sizing: border-box;
}

.btp-chat-pos-top-left {
  bottom: auto;
  right: auto;
  left: 16px;
  top: 16px;
  width: min(var(--btp-chat-width, 340px), calc(100% - 32px));
  height: min(var(--btp-chat-height, 320px), calc(100% - 88px));
  max-height: calc(100% - 88px);
  box-sizing: border-box;
}

.btp-chat-pos-right-column {
  left: auto;
  right: 12px;
  top: 12px;
  width: min(var(--btp-chat-width, 340px), calc(100% - 24px));
  max-width: calc(100% - 24px);
  height: auto;
  max-height: none;
  justify-content: flex-end;
  box-sizing: border-box;
}

.btp-chat-pos-left-column {
  right: auto;
  left: 12px;
  top: 12px;
  width: min(var(--btp-chat-width, 340px), calc(100% - 24px));
  max-width: calc(100% - 24px);
  height: auto;
  max-height: none;
  justify-content: flex-end;
  box-sizing: border-box;
}

.btp-chat-pos-free {
  left: min(
    var(--btp-chat-x, 68%),
    max(12px, calc(100% - var(--btp-chat-width, 340px) - 12px))
  );
  top: min(
    var(--btp-chat-y, 28%),
    max(0px, calc(100% - var(--btp-chat-height, 320px) - var(--btp-chat-bottom, 72px)))
  );
  width: min(var(--btp-chat-width, 340px), calc(100% - 24px));
  height: min(var(--btp-chat-height, 320px), 100%);
  max-height: max(0px, calc(100% - var(--btp-chat-bottom, 72px)));
  transition: top 0.2s ease, max-height 0.2s ease;
  max-width: calc(100% - 24px);
  justify-content: flex-end;
  pointer-events: auto;
  cursor: grab;
  border-radius: 10px;
  box-sizing: border-box;
  touch-action: none;
}

.btp-chat-pos-free.btp-chat-moving {
  --btp-chat-bottom: 0px;
  transition: none;
}

.btp-chat-pos-free:hover {
  outline: 1px dashed var(--btp-accent, #9147ff);
  outline-offset: 2px;
}

.btp-chat-overlay.btp-chat-dragging {
  user-select: none;
  outline: 1px solid var(--btp-accent, #9147ff);
  outline-offset: 2px;
}

.btp-chat-pos-free.btp-chat-dragging {
  cursor: grabbing;
}

.btp-chat-resize-handle {
  --btp-resize-angle: 135deg;
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 18px;
  height: 18px;
  cursor: nwse-resize;
  z-index: 2;
  pointer-events: auto;
  opacity: 0.45;
  border-radius: 3px;
  touch-action: none;
  background: linear-gradient(
    var(--btp-resize-angle),
    transparent 40%,
    rgba(255, 255, 255, 0.45) 40%,
    rgba(255, 255, 255, 0.45) 52%,
    transparent 52%,
    transparent 68%,
    rgba(255, 255, 255, 0.65) 68%,
    rgba(255, 255, 255, 0.65) 80%,
    transparent 80%
  );
  transition: opacity 0.15s ease;
}

.btp-chat-pos-bottom-right .btp-chat-resize-handle {
  --btp-resize-angle: 315deg;
  left: 2px;
  top: 2px;
  right: auto;
  bottom: auto;
  cursor: nwse-resize;
}

.btp-chat-pos-bottom-left .btp-chat-resize-handle {
  --btp-resize-angle: 45deg;
  right: 2px;
  top: 2px;
  left: auto;
  bottom: auto;
  cursor: nesw-resize;
}

.btp-chat-pos-top-right .btp-chat-resize-handle {
  --btp-resize-angle: 225deg;
  left: 2px;
  bottom: 2px;
  right: auto;
  top: auto;
  cursor: nesw-resize;
}

.btp-chat-pos-right-column .btp-chat-resize-handle {
  left: 0;
  top: 50%;
  right: auto;
  bottom: auto;
  transform: translateY(-50%);
  width: 10px;
  height: 48px;
  cursor: ew-resize;
  background: linear-gradient(
    90deg,
    transparent 20%,
    rgba(255, 255, 255, 0.45) 20%,
    rgba(255, 255, 255, 0.45) 38%,
    transparent 38%,
    transparent 62%,
    rgba(255, 255, 255, 0.65) 62%,
    rgba(255, 255, 255, 0.65) 80%,
    transparent 80%
  );
}

.btp-chat-pos-left-column .btp-chat-resize-handle {
  right: 0;
  top: 50%;
  left: auto;
  bottom: auto;
  transform: translateY(-50%);
  width: 10px;
  height: 48px;
  cursor: ew-resize;
  background: linear-gradient(
    90deg,
    transparent 20%,
    rgba(255, 255, 255, 0.45) 20%,
    rgba(255, 255, 255, 0.45) 38%,
    transparent 38%,
    transparent 62%,
    rgba(255, 255, 255, 0.65) 62%,
    rgba(255, 255, 255, 0.65) 80%,
    transparent 80%
  );
}

.btp-chat-pos-free:hover .btp-chat-resize-handle,
.btp-chat-overlay.btp-chat-dragging .btp-chat-resize-handle,
.btp-chat-resize-handle:hover {
  opacity: 1;
  background: linear-gradient(
    var(--btp-resize-angle),
    transparent 40%,
    var(--btp-accent, #9147ff) 40%,
    var(--btp-accent, #9147ff) 52%,
    transparent 52%,
    transparent 68%,
    var(--btp-accent, #9147ff) 68%,
    var(--btp-accent, #9147ff) 80%,
    transparent 80%
  );
}

.btp-chat-pos-right-column.btp-chat-dragging .btp-chat-resize-handle,
.btp-chat-pos-right-column .btp-chat-resize-handle:hover,
.btp-chat-pos-left-column.btp-chat-dragging .btp-chat-resize-handle,
.btp-chat-pos-left-column .btp-chat-resize-handle:hover {
  opacity: 1;
  background: linear-gradient(
    90deg,
    transparent 20%,
    var(--btp-accent, #9147ff) 20%,
    var(--btp-accent, #9147ff) 38%,
    transparent 38%,
    transparent 62%,
    var(--btp-accent, #9147ff) 62%,
    var(--btp-accent, #9147ff) 80%,
    transparent 80%
  );
}

/* Chat visual styles */
.btp-chat-style-fade {
  background: transparent;
  justify-content: flex-end;
  overflow: hidden;
}

.btp-chat-style-fade .btp-chat-msg {
  background: rgba(14, 14, 16, var(--btp-chat-opacity, 0.45));
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.95);
  border-radius: 6px;
  padding: 4px 8px;
  transition: opacity 400ms ease, transform 400ms ease;
}

.btp-chat-msg-fading {
  opacity: 0;
  transform: translateY(-4px);
}

.btp-chat-style-transparent {
  background: rgba(14, 14, 16, calc(var(--btp-chat-opacity, 0.45) * 0.45));
  justify-content: flex-end;
  overflow: hidden;
  border-radius: 8px;
  padding: 6px 8px;
}

.btp-chat-style-transparent .btp-chat-msg {
  text-shadow: 0 1px 3px rgba(0, 0, 0, 0.98), 0 0 6px rgba(0, 0, 0, 0.9);
}

.btp-chat-style-glass {
  background: rgba(18, 18, 22, var(--btp-chat-opacity, 0.45));
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 10px;
  padding: 8px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  justify-content: flex-end;
  overflow: hidden;
}

.btp-chat-style-glass .btp-chat-msg {
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.75);
}

.btp-chat-overlay.btp-chat-style-marquee {
  inset: 0;
  left: 0;
  right: 0;
  top: 0;
  bottom: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  overflow: hidden;
}

.btp-chat-msg-marquee {
  position: absolute;
  left: 100%;
  white-space: nowrap;
  width: max-content;
  text-shadow: 0 2px 4px rgba(0, 0, 0, 0.95);
  background: rgba(14, 14, 16, calc(var(--btp-chat-opacity, 0.45) * 0.6));
  border-radius: 999px;
  padding: 3px 10px;
  animation: btp-marquee-slide 8.5s linear forwards;
}

@keyframes btp-marquee-slide {
  from {
    transform: translateX(0);
  }
  to {
    transform: translateX(calc(-100vw - 100%));
  }
}

.btp-chat-msg {
  font-size: var(--btp-chat-font-size, 14px);
  line-height: 1.38;
  color: #efeff1;
  word-break: break-word;
}

.btp-chat-action {
  font-style: italic;
}

.btp-chat-badge {
  width: 16px;
  height: 16px;
  vertical-align: middle;
  margin-right: 4px;
  border-radius: 2px;
}

.btp-chat-emote {
  height: 1.35em;
  width: auto;
  vertical-align: middle;
  margin: 0 2px;
}

.btp-chat-author {
  font-weight: 700;
}

.btp-chat-text {
  vertical-align: baseline;
}

/* Center HUD flash (play/pause) */
.btp-center-hud {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%) scale(0.85);
  width: 68px;
  height: 68px;
  border-radius: 50%;
  background: rgba(14, 14, 16, 0.72);
  backdrop-filter: blur(6px);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  pointer-events: none;
  opacity: 0;
  z-index: 4;
  transition: opacity 0.22s ease, transform 0.22s ease;
}

.btp-center-hud.btp-visible {
  opacity: 1;
  transform: translate(-50%, -50%) scale(1);
}

.btp-center-hud svg {
  width: 34px;
  height: 34px;
  fill: currentColor;
}

/* Loading spinner */
.btp-spinner-wrap {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 5;
  pointer-events: none;
  display: none;
}

.btp-spinner-wrap.btp-visible {
  display: flex;
  align-items: center;
  justify-content: center;
}

.btp-spinner {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  border: 3.5px solid rgba(255, 255, 255, 0.2);
  border-top-color: var(--btp-accent);
  animation: btp-spin 0.8s linear infinite;
}

@keyframes btp-spin {
  to {
    transform: rotate(360deg);
  }
}

/* Error banner */
.btp-error-overlay {
  position: absolute;
  inset: 0;
  z-index: 8;
  background: rgba(10, 10, 12, 0.88);
  backdrop-filter: blur(8px);
  display: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  text-align: center;
}

.btp-error-overlay.btp-visible {
  display: flex;
}

.btp-error-card {
  max-width: 420px;
  width: 100%;
  background: var(--btp-card);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 10px;
  padding: 20px 24px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
}

.btp-error-title {
  font-size: 15px;
  font-weight: 700;
  color: #fff;
  margin-bottom: 8px;
}

.btp-error-message {
  font-size: 13px;
  color: #adadb8;
  margin-bottom: 18px;
  word-break: break-word;
}

.btp-error-actions {
  display: flex;
  gap: 10px;
  justify-content: center;
  flex-wrap: wrap;
}

.btp-btn-primary,
.btp-btn-secondary {
  border: none;
  border-radius: 6px;
  padding: 8px 16px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
  transition: background 0.15s ease, transform 0.1s ease;
}

.btp-btn-primary {
  background: var(--btp-accent);
  color: #fff;
}

.btp-btn-primary:hover {
  background: var(--btp-accent-hover);
}

.btp-btn-secondary {
  background: rgba(255, 255, 255, 0.12);
  color: #efeff1;
}

.btp-btn-secondary:hover {
  background: rgba(255, 255, 255, 0.2);
}

/* Top-left stats overlay */
.btp-stats-panel {
  position: absolute;
  top: 14px;
  left: 14px;
  z-index: 6;
  background: rgba(14, 14, 16, 0.82);
  backdrop-filter: blur(8px);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 8px;
  padding: 10px 14px;
  min-width: 245px;
  font-size: 12px;
  color: #efeff1;
  display: none;
  pointer-events: none;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
}

.btp-stats-panel.btp-visible {
  display: block;
}

.btp-stats-header {
  font-weight: 700;
  font-size: 12px;
  color: var(--btp-accent);
  margin-bottom: 6px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.btp-stats-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  column-gap: 14px;
  row-gap: 3px;
}

.btp-stats-label {
  color: #adadb8;
}

.btp-stats-value {
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: #fff;
}

/* Top-right Ad-Swap active mini toast */
.btp-adswap-toast {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 7;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: rgba(14, 14, 16, 0.84);
  backdrop-filter: blur(8px);
  border: 1px solid var(--btp-accent-glow);
  border-radius: 999px;
  padding: 6px 11px;
  font-size: 11.5px;
  font-weight: 600;
  color: #efeff1;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
  opacity: 0;
  transform: translateY(-6px);
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.btp-adswap-toast.btp-visible {
  opacity: 1;
  transform: translateY(0);
}

.btp-adswap-countdown {
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}

.btp-adswap-countdown:empty {
  display: none;
}

.btp-adswap-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--btp-accent);
  box-shadow: 0 0 8px var(--btp-accent-glow);
  flex: 0 0 auto;
  animation: btp-adswap-pulse 1.4s ease-in-out infinite;
}

@keyframes btp-adswap-pulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.8);
  }
}

/* Bottom control bar */
.btp-controls-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 6;
  padding: 28px 14px 10px;
  background: linear-gradient(
    to top,
    rgba(0, 0, 0, 0.9) 0%,
    rgba(0, 0, 0, 0.55) 55%,
    rgba(0, 0, 0, 0) 100%
  );
  display: flex;
  flex-direction: column;
  gap: 8px;
  opacity: 1;
  transform: translateY(0);
  transition: opacity 0.2s ease, transform 0.2s ease;
}

.btp-root.btp-idle .btp-controls-bar {
  opacity: 0;
  pointer-events: none;
  transform: translateY(6px);
}

/* Hybrid Timeline Scrubber */
.btp-timeline-host {
  width: 100%;
  position: relative;
}

.btp-timeline {
  position: relative;
  width: 100%;
  height: 18px;
  display: flex;
  align-items: center;
  cursor: pointer;
  touch-action: none;
}

.btp-timeline-track {
  position: relative;
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: rgba(140, 128, 168, 0.35);
  overflow: visible;
  transition: height 0.12s ease;
}

.btp-timeline:hover .btp-timeline-track,
.btp-timeline.btp-dragging .btp-timeline-track {
  height: 6px;
}

.btp-timeline-vod-range {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: rgba(130, 118, 162, 0.45);
  pointer-events: none;
}

.btp-timeline-local-dvr {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 0%;
  border-radius: 999px;
  background: var(--btp-accent-glow);
  box-shadow: 0 0 6px var(--btp-accent-glow);
  pointer-events: none;
}

.btp-timeline-played {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 0%;
  border-radius: 999px;
  background: var(--btp-accent);
  pointer-events: none;
}

.btp-timeline-thumb {
  position: absolute;
  top: 50%;
  left: 0%;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--btp-accent);
  border: 2px solid #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.6);
  transform: translate(-50%, -50%) scale(0);
  transition: transform 0.12s ease;
  pointer-events: none;
}

.btp-timeline:hover .btp-timeline-thumb,
.btp-timeline.btp-dragging .btp-timeline-thumb {
  transform: translate(-50%, -50%) scale(1.1);
}

.btp-timeline-tooltip {
  position: absolute;
  bottom: 24px;
  left: 0;
  transform: translateX(-50%);
  background: rgba(14, 14, 16, 0.94);
  border: 1px solid rgba(255, 255, 255, 0.15);
  border-radius: 6px;
  padding: 5px 8px;
  display: none;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  white-space: nowrap;
  pointer-events: none;
  z-index: 10;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.55);
}

.btp-timeline-tooltip.btp-visible {
  display: flex;
}

.btp-tooltip-preview {
  width: 160px;
  height: 90px;
  border-radius: 5px;
  overflow: hidden;
  background-color: #000;
  background-repeat: no-repeat;
  margin-bottom: 5px;
  display: none;
}

.btp-tooltip-preview.btp-visible {
  display: block;
}

.btp-tooltip-preview.btp-loading {
  background: linear-gradient(
    90deg,
    rgba(255, 255, 255, 0.05) 25%,
    rgba(255, 255, 255, 0.13) 50%,
    rgba(255, 255, 255, 0.05) 75%
  );
  background-size: 200% 100%;
  animation: btp-preview-shimmer 1.1s linear infinite;
}

@keyframes btp-preview-shimmer {
  0% {
    background-position: 200% 0;
  }
  100% {
    background-position: -200% 0;
  }
}

.btp-tooltip-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.btp-tooltip-offset {
  font-weight: 700;
  color: #fff;
}

.btp-tooltip-elapsed {
  color: #adadb8;
  font-size: 11px;
}

.btp-tooltip-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.btp-tooltip-badge.btp-badge-live {
  background: #eb0400;
  color: #fff;
}

.btp-tooltip-badge.btp-badge-local {
  background: var(--btp-accent-soft);
  color: #efeff1;
  border: 1px solid var(--btp-accent-glow);
}

.btp-tooltip-badge.btp-badge-vod {
  background: rgba(255, 255, 255, 0.14);
  color: #dedee3;
}

/* Bottom buttons row */
.btp-controls-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 34px;
}

.btp-controls-left,
.btp-controls-right {
  display: flex;
  align-items: center;
  gap: 4px;
}

.btp-icon-btn {
  background: transparent;
  border: none;
  color: #efeff1;
  width: 34px;
  height: 34px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  position: relative;
  font-family: inherit;
  transition: background 0.12s ease, color 0.12s ease;
}

.btp-icon-btn:hover {
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
}

.btp-icon-btn:focus-visible,
.btp-live-pill:focus-visible,
.btp-text-btn:focus-visible,
.btp-menu-item:focus-visible {
  outline: 2px solid var(--btp-accent);
  outline-offset: 1px;
}

.btp-icon-btn.btp-active {
  color: var(--btp-accent);
}

.btp-icon-btn svg {
  width: 20px;
  height: 20px;
  fill: currentColor;
}

.btp-seek-btn {
  width: auto;
  min-width: 34px;
  padding: 0 7px;
  font-size: 11px;
  font-weight: 700;
  gap: 2px;
  font-variant-numeric: tabular-nums;
}

.btp-text-btn {
  background: transparent;
  border: none;
  color: #efeff1;
  height: 32px;
  padding: 0 8px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  transition: background 0.12s ease, color 0.12s ease;
}

.btp-text-btn:hover {
  background: rgba(255, 255, 255, 0.15);
  color: #fff;
}

.btp-text-btn.btp-active {
  color: var(--btp-accent);
  background: var(--btp-accent-soft);
}

.btp-text-btn svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
}

/* Volume cluster */
.btp-volume-group {
  display: flex;
  align-items: center;
  gap: 4px;
}

.btp-volume-slider {
  -webkit-appearance: none;
  appearance: none;
  width: 72px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.3);
  outline: none;
  cursor: pointer;
}

.btp-volume-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--btp-accent);
  border: 1.5px solid #fff;
  cursor: pointer;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.5);
}

.btp-volume-slider::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border: 1.5px solid #fff;
  border-radius: 50%;
  background: var(--btp-accent);
  cursor: pointer;
}

/* Live pill */
.btp-live-pill {
  border: none;
  border-radius: 999px;
  height: 26px;
  padding: 0 10px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: inherit;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.1s ease;
  font-variant-numeric: tabular-nums;
}

.btp-live-pill.btp-is-live {
  background: rgba(255, 255, 255, 0.12);
  color: #fff;
}

.btp-live-pill.btp-is-behind {
  background: linear-gradient(135deg, var(--btp-accent), var(--btp-accent-hover));
  color: #fff;
}

.btp-live-pill.btp-is-behind:hover {
  filter: brightness(1.08);
}

.btp-live-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #eb0400;
  box-shadow: 0 0 6px rgba(235, 4, 0, 0.8);
}

.btp-live-pill.btp-is-behind .btp-live-dot {
  background: #fff;
  box-shadow: none;
}

.btp-live-pill.btp-vod-pill {
  background: var(--btp-accent-soft);
  border: 1px solid var(--btp-accent-glow);
  color: #efeff1;
  cursor: default;
}

.btp-live-pill.btp-vod-pill .btp-live-dot {
  background: var(--btp-accent);
  box-shadow: none;
}

.btp-time-display {
  font-size: 12px;
  color: #dedee3;
  font-variant-numeric: tabular-nums;
  padding: 0 4px;
}

/* Popover menus */
.btp-menu-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
}

.btp-popover {
  position: absolute;
  bottom: calc(100% + 10px);
  right: 0;
  min-width: 185px;
  max-height: 280px;
  overflow-y: auto;
  background: rgba(24, 24, 27, 0.96);
  backdrop-filter: blur(10px);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 8px;
  padding: 6px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.65);
  display: none;
  flex-direction: column;
  gap: 2px;
  z-index: 12;
}

.btp-popover.btp-open {
  display: flex;
}

.btp-popover-title {
  font-size: 11px;
  font-weight: 700;
  color: #adadb8;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 4px 8px 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  margin-bottom: 2px;
}

.btp-menu-item {
  background: transparent;
  border: none;
  border-radius: 5px;
  padding: 7px 9px;
  text-align: left;
  color: #efeff1;
  font-family: inherit;
  font-size: 12px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
}

.btp-menu-item:hover {
  background: rgba(255, 255, 255, 0.1);
}

.btp-menu-item.btp-selected {
  background: var(--btp-accent-soft);
  color: var(--btp-accent);
  font-weight: 600;
}

.btp-menu-item-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 8px;
}

.btp-menu-item-desc {
  font-size: 11px;
  color: #adadb8;
  font-weight: 400;
}

/* Chat popover form */
.btp-chat-popover {
  min-width: 260px;
  max-height: 360px;
  padding: 8px;
}

.btp-popover-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 2px 2px;
}

.btp-form-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.btp-form-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: #dedee3;
}

.btp-form-label {
  font-weight: 600;
}

.btp-form-value {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--btp-accent);
}

.btp-form-select {
  width: 100%;
  background: #101014;
  color: #efeff1;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 6px;
  padding: 5px 8px;
  font-family: inherit;
  font-size: 12px;
  outline: none;
  cursor: pointer;
}

.btp-form-select:focus-visible {
  border-color: var(--btp-accent);
  outline: 2px solid var(--btp-accent-glow);
  outline-offset: 1px;
}

.btp-form-range {
  -webkit-appearance: none;
  appearance: none;
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
  outline: none;
  cursor: pointer;
}

.btp-form-range::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--btp-accent);
  border: 1.5px solid #fff;
  cursor: pointer;
}

.btp-form-range::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--btp-accent);
  border: 1.5px solid #fff;
  cursor: pointer;
}

.btp-form-check-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: #efeff1;
  cursor: pointer;
  padding: 4px 2px 2px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}

.btp-form-checkbox {
  width: 15px;
  height: 15px;
  accent-color: var(--btp-accent);
  cursor: pointer;
}

/* Unified Gear Settings Popover */
.btp-gear-popover {
  min-width: 268px;
  max-width: 300px;
  max-height: min(400px, calc(100vh - 120px));
  padding: 6px;
}

.btp-gear-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 700;
  color: #adadb8;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: 4px 6px 6px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  margin-bottom: 2px;
}

.btp-gear-back-btn {
  background: transparent;
  border: none;
  color: #efeff1;
  width: 24px;
  height: 24px;
  border-radius: 5px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  flex: 0 0 auto;
}

.btp-gear-back-btn:hover {
  background: rgba(255, 255, 255, 0.12);
}

.btp-gear-back-btn svg {
  width: 16px;
  height: 16px;
  fill: currentColor;
}

.btp-gear-row {
  background: transparent;
  border: none;
  border-radius: 6px;
  padding: 8px 9px;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: #efeff1;
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
  transition: background 0.12s ease;
}

.btp-gear-row:hover {
  background: rgba(255, 255, 255, 0.1);
}

.btp-gear-row-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-weight: 500;
}

.btp-gear-row-left svg {
  width: 16px;
  height: 16px;
  fill: #adadb8;
  flex: 0 0 auto;
}

.btp-gear-row:hover .btp-gear-row-left svg {
  fill: #efeff1;
}

.btp-gear-row-right {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #adadb8;
  font-size: 11.5px;
  font-weight: 600;
  flex: 0 0 auto;
  font-variant-numeric: tabular-nums;
}

.btp-gear-row-right.btp-accent-val {
  color: var(--btp-accent);
}

.btp-gear-row-right svg {
  width: 15px;
  height: 15px;
  fill: currentColor;
  opacity: 0.75;
}

.btp-gear-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.08);
  margin: 3px 4px;
}

/* Picture-in-Picture active placeholder banner */
.btp-pip-banner {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  background: rgba(10, 10, 14, 0.78);
  color: #dedee3;
  font-size: 13px;
  font-weight: 600;
  pointer-events: none;
}

.btp-pip-banner.btp-visible {
  display: flex;
}

.btp-pip-banner-btn {
  pointer-events: auto;
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  border-radius: 6px;
  padding: 6px 12px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.btp-pip-banner-btn:hover {
  background: var(--btp-accent);
  border-color: var(--btp-accent);
}

@media (max-width: 680px) {
  .btp-volume-slider {
    width: 48px;
  }
  .btp-time-display {
    display: none;
  }
  .btp-text-btn .btp-btn-label {
    display: none;
  }
}

@media (max-width: 480px) {
  .btp-controls-bar {
    padding: 20px 8px 8px;
    gap: 6px;
  }
  .btp-controls-left,
  .btp-controls-right {
    gap: 2px;
  }
  .btp-volume-slider {
    display: none;
  }
  .btp-icon-btn {
    width: 30px;
    height: 30px;
  }
  .btp-seek-btn {
    padding: 0 5px;
    font-size: 10.5px;
  }
  .btp-live-pill {
    height: 24px;
    padding: 0 8px;
    font-size: 10.5px;
  }
}
`;
