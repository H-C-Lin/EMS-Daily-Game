/**
 * 《救護小日常》輕量 Web Audio API 合成音效引擎（零外部音檔、支援靜音切換）
 */

const MUTE_KEY = 'ems_daily_muted_v1';

class SoundManager {
  constructor() {
    this.ctx = null;
    this.muted = this._loadMuted();
  }

  _loadMuted() {
    try {
      return localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      return false;
    }
  }

  _ensureContext() {
    if (this.muted) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  isMuted() {
    return this.muted;
  }

  toggleMute() {
    this.muted = !this.muted;
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    } catch {
      // ignore storage errors
    }
    if (!this.muted) {
      this.play('click');
    }
    return this.muted;
  }

  _tone(freq, startOffset, duration, type = 'sine', gainVal = 0.08) {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainVal, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  play(name) {
    if (this.muted) return;
    switch (name) {
      case 'click':
        this._tone(660, 0, 0.06, 'sine', 0.06);
        break;
      case 'action':
        this._tone(523.25, 0, 0.08, 'triangle', 0.08);
        this._tone(659.25, 0.06, 0.11, 'triangle', 0.08);
        break;
      case 'locked':
        this._tone(220, 0, 0.09, 'sawtooth', 0.05);
        this._tone(185, 0.08, 0.12, 'sawtooth', 0.05);
        break;
      case 'warning':
        this._tone(880, 0, 0.1, 'square', 0.05);
        this._tone(620, 0.12, 0.14, 'square', 0.05);
        break;
      case 'defib':
        this._tone(440, 0, 0.08, 'sine', 0.07);
        this._tone(880, 0.08, 0.09, 'sine', 0.08);
        this._tone(1320, 0.17, 0.14, 'triangle', 0.09);
        break;
      case 'siren':
        this._tone(680, 0, 0.16, 'sine', 0.06);
        this._tone(520, 0.17, 0.18, 'sine', 0.06);
        break;
      case 'phase':
        this._tone(523.25, 0, 0.09, 'triangle', 0.08);
        this._tone(659.25, 0.09, 0.09, 'triangle', 0.08);
        this._tone(783.99, 0.18, 0.16, 'triangle', 0.09);
        break;
      case 'complete':
        this._tone(523.25, 0, 0.1, 'triangle', 0.08);
        this._tone(659.25, 0.1, 0.1, 'triangle', 0.08);
        this._tone(783.99, 0.2, 0.1, 'triangle', 0.08);
        this._tone(1046.5, 0.3, 0.26, 'triangle', 0.1);
        break;
      default:
        this._tone(587.33, 0, 0.07, 'sine', 0.06);
        break;
    }
  }
}

export const soundManager = new SoundManager();
